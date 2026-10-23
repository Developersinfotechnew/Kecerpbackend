import { Types } from 'mongoose';

import { DataRecord } from './record.model.js';

/**
 * Critical path method for one project's WBS.
 *
 * Reads the project's WBS activities, builds a predecessor graph from the
 * `predecessor`, `relType` and `lagDays` fields, and runs the forward and
 * backward pass. Returns every activity with its early/late start/finish,
 * total float, and whether it is on the critical path.
 *
 * Relationship types:
 *   FS  finish-to-start   successor ES = max(pred EF + lag)
 *   SS  start-to-start   successor ES = max(pred ES + lag)
 *   FF  finish-to-finish successor EF = min(pred EF - lag)   (lag = lead)
 *   SF  start-to-finish successor EF = min(pred ES + lag)
 *
 * `lagDays` is a positive number for a lag and a negative number for a lead.
 * Activities with no predecessor start on day 0.
 */

export interface CpmActivity {
  wbsCode: string;
  description: string;
  owner: string;
  duration: number;
  predecessor: string;
  relType: string;
  lagDays: number;
  earlyStart: number;
  earlyFinish: number;
  lateStart: number;
  lateFinish: number;
  totalFloat: number;
  isCritical: boolean;
  progress: number;
  status: string;
  /** Calendar dates, derived from the project baseline start + day offsets. */
  earlyStartISO: string;
  earlyFinishISO: string;
  lateFinishISO: string;
}

export interface CpmResult {
  activities: CpmActivity[];
  criticalPath: CpmActivity[];
  /** Day-offset of the project start (anchored to the earliest baseline start). */
  projectStart: number;
  /** Day-offset of the project finish. */
  projectFinish: number;
  /** ISO date of the project baseline start (anchor for day offsets). */
  projectStartISO: string;
  /** ISO date of the project finish. */
  projectFinishISO: string;
  issues: string[];
}

const DAY_MS = 86_400_000;

function parseDate(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const d = new Date(String(value));
  return Number.isNaN(d.getTime()) ? null : d.getTime();
}

function durationDays(start: number | null, finish: number | null, fallback: number): number {
  if (start === null || finish === null) return fallback;
  const days = Math.max(1, Math.round((finish - start) / DAY_MS));
  return days;
}

export async function computeCpm(projectId: string): Promise<CpmResult> {
  const records = await DataRecord.find({
    typeKey: 'wbs_register',
    projectId: new Types.ObjectId(projectId),
    deletedAt: null,
    isActive: true,
  }).exec();

  // Only leaf-level activities (those with a predecessor or a base date)
  // participate in the CPM pass. Phase-level rollups are informational.
  const rows = records
    .filter((r) => r.data.baseStart || r.data.baseFinish || r.data.predecessor)
    .map((r) => {
      const wbsCode = String(r.data.wbsCode ?? r.ref);
      const start = parseDate(r.data.baseStart);
      const finish = parseDate(r.data.baseFinish);
      const forecast = parseDate(r.data.forecastFinish);
      const fallbackDuration = 30;
      const dur = durationDays(start, finish ?? forecast, fallbackDuration);
      return {
        wbsCode,
        description: String(r.data.description ?? ''),
        owner: String(r.data.owner ?? ''),
        duration: dur,
        baselineStart: start,
        predecessor: String(r.data.predecessor ?? '').trim(),
        relType: (String(r.data.relType ?? 'FS') as string).toUpperCase(),
        lagDays: Number(r.data.lagDays ?? 0) || 0,
        progress: Number(r.data.progress ?? 0) || 0,
        status: String(r.data.status ?? 'Baseline'),
      };
    });

  // Day 0 of the network is the earliest baseline start across all activities,
  // so every offset can be turned back into a calendar date.
  const baselineStarts = rows
    .map((r) => r.baselineStart)
    .filter((d): d is number => d !== null);
  const anchorMs = baselineStarts.length > 0 ? Math.min(...baselineStarts) : null;

  const issues: string[] = [];
  const byCode = new Map(rows.map((r) => [r.wbsCode, r]));

  // Validate predecessor references.
  for (const r of rows) {
    if (r.predecessor && !byCode.has(r.predecessor)) {
      issues.push(`${r.wbsCode}: predecessor "${r.predecessor}" not found in WBS`);
      // Remove the broken link so the graph stays acyclic.
      (r as { predecessor?: string }).predecessor = '';
    }
  }

  // Build the graph. Each edge carries the relationship type and lag.
  interface Edge {
    from: string;
    to: string;
    rel: string;
    lag: number;
  }
  const edges: Edge[] = [];
  for (const r of rows) {
    if (r.predecessor) {
      edges.push({ from: r.predecessor, to: r.wbsCode, rel: r.relType, lag: r.lagDays });
    }
  }

  // Topological sort via Kahn's algorithm. Cycle detection included.
  const inDegree = new Map<string, number>(rows.map((r) => [r.wbsCode, 0]));
  const successors = new Map<string, Edge[]>();
  for (const e of edges) {
    successors.set(e.from, [...(successors.get(e.from) ?? []), e]);
    inDegree.set(e.to, (inDegree.get(e.to) ?? 0) + 1);
  }

  const queue = rows.filter((r) => (inDegree.get(r.wbsCode) ?? 0) === 0).map((r) => r.wbsCode);
  const order: string[] = [];
  while (queue.length > 0) {
    const node = queue.shift()!;
    order.push(node);
    for (const e of successors.get(node) ?? []) {
      inDegree.set(e.to, (inDegree.get(e.to) ?? 1) - 1);
      if (inDegree.get(e.to) === 0) queue.push(e.to);
    }
  }

  if (order.length < rows.length) {
    const cycled = rows.filter((r) => !order.includes(r.wbsCode)).map((r) => r.wbsCode);
    issues.push(`Circular dependency detected: ${cycled.join(', ')}`);
  }

  // Forward pass.
  const es = new Map<string, number>();
  const ef = new Map<string, number>();
  for (const code of order) {
    const row = byCode.get(code)!;
    const startEdges = edges.filter((e) => e.to === code);
    let earlyStart = 0;
    let earlyFinish = row.duration;

    for (const e of startEdges) {
      const pred = byCode.get(e.from)!;
      const predES = es.get(e.from) ?? 0;
      const predEF = ef.get(e.from) ?? pred.duration;
      switch (e.rel) {
        case 'FS':
          earlyStart = Math.max(earlyStart, predEF + e.lag);
          break;
        case 'SS':
          earlyStart = Math.max(earlyStart, predES + e.lag);
          break;
        case 'FF':
          earlyFinish = Math.max(earlyFinish, predEF + e.lag);
          break;
        case 'SF':
          earlyFinish = Math.max(earlyFinish, predES + e.lag);
          break;
      }
    }

    // SF and FF can push the finish later; recompute start from finish.
    if (earlyFinish > earlyStart + row.duration) {
      earlyStart = earlyFinish - row.duration;
    }
    es.set(code, earlyStart);
    ef.set(code, earlyFinish);
  }

  const projectFinish = Math.max(0, ...rows.map((r) => ef.get(r.wbsCode) ?? 0));
  const projectStart = Math.min(0, ...rows.map((r) => es.get(r.wbsCode) ?? 0));

  // Backward pass.
  const predecessorsOf = (code: string) => edges.filter((e) => e.from === code && e.to);
  const lf = new Map<string, number>();
  const ls = new Map<string, number>();
  for (const code of [...order].reverse()) {
    const row = byCode.get(code)!;
    const endEdges = predecessorsOf(code);
    let lateFinish = projectFinish;
    let lateStart = projectFinish - row.duration;

    for (const e of endEdges) {
      const succLF = lf.get(e.to) ?? projectFinish;
      const succLS = ls.get(e.to) ?? projectFinish;
      switch (e.rel) {
        case 'FS':
          lateFinish = Math.min(lateFinish, succLS - e.lag);
          break;
        case 'SS':
          lateStart = Math.min(lateStart, succLS - e.lag);
          break;
        case 'FF':
          lateFinish = Math.min(lateFinish, succLF - e.lag);
          break;
        case 'SF':
          lateStart = Math.min(lateStart, succLF - e.lag);
          break;
      }
    }

    if (lateStart > lateFinish - row.duration) {
      lateStart = lateFinish - row.duration;
    }
    lf.set(code, lateFinish);
    ls.set(code, lateStart);
  }

  const toISO = (dayOffset: number): string => (anchorMs === null ? '' : dayToISO(dayOffset, anchorMs));

  const activities: CpmActivity[] = rows.map((r) => {
    const rES = es.get(r.wbsCode) ?? 0;
    const rEF = ef.get(r.wbsCode) ?? 0;
    const rLS = ls.get(r.wbsCode) ?? 0;
    const rLF = lf.get(r.wbsCode) ?? 0;
    const totalFloat = rLF - rEF;
    return {
      wbsCode: r.wbsCode,
      description: r.description,
      owner: r.owner,
      duration: r.duration,
      predecessor: r.predecessor,
      relType: r.relType,
      lagDays: r.lagDays,
      earlyStart: rES,
      earlyFinish: rEF,
      lateStart: rLS,
      lateFinish: rLF,
      totalFloat,
      isCritical: totalFloat <= 0,
      progress: r.progress,
      status: r.status,
      earlyStartISO: toISO(rES),
      earlyFinishISO: toISO(rEF),
      lateFinishISO: toISO(rLF),
    };
  });

  const criticalPath = activities.filter((a) => a.isCritical);

  return {
    activities,
    criticalPath,
    projectFinish,
    projectStart,
    projectStartISO: anchorMs === null ? '' : dayToISO(projectStart, anchorMs),
    projectFinishISO: anchorMs === null ? '' : dayToISO(projectFinish, anchorMs),
    issues,
  };
}

/** Convert a day offset from project start to an ISO date string. */
export function dayToISO(dayOffset: number, projectStartMs: number | null): string {
  if (projectStartMs === null) return '';
  const d = new Date(projectStartMs + dayOffset * DAY_MS);
  return d.toISOString().slice(0, 10);
}
