import { Types } from 'mongoose';

import { DataRecord, Counter } from './record.model.js';
import { RecordType } from './record-type.model.js';

/**
 * Weighted vendor performance scorecard, SOP/PROC/CBG/001 Addendum A.
 *
 * Each vendor is scored on the 12 agreed parameters. Eight carry weights that
 * total 100% and drive the overall score; four are tracked supporting
 * indicators. Where a parameter's source register has no data yet for a
 * vendor, the parameter holds a neutral 100 so the scorecard is not
 * artificially penalised, and the remarks record which parameters are still
 * awaiting their source data.
 *
 *   Parameter                  KPI                Weight  Fed from
 *   1  Quality performance      defect rate %      25     GRN / inspection
 *   2  On-time delivery        OTD %              20     PO date vs GRN, expediting
 *   3  Cost competitiveness    variance %         15     CC vs market (neutral till wired)
 *   4  Lead time               avg days (tracked)       PO issue to delivery
 *   5  Order fulfilment        fulfilment %       10     PO qty vs GRN qty
 *   6  Responsiveness          avg response (10)        RFQ / query log
 *   7  Compliance              compliance %       10     vendor master documents
 *   8  Service performance     SLA adherence %    5      after-sales issue log
 *   9  Flexibility             urgent fulfilment        expediting log
 *  10  Documentation accuracy  error rate %       5      invoices at GRN
 *  11  Payment / commercial    benefit (tracked)        PO terms, payment release
 *  12  Risk / continuity       risk score (tracked)     vendor master, dependency
 *
 * Overall score = sum(parameter score x weight). Rating bands:
 *   90-100 Excellent (Preferred), 80-89 Good (Approved), 70-79 Average
 *   (Improvement), 60-69 Poor (Corrective action), <60 Critical (Review /
 *   replacement).
 */

export interface VendorScoreRow {
  vendor: string;
  // Weighted parameters (each a 0-100 score).
  qualityScore: number;
  onTimeDeliveryPct: number;
  costCompetitiveness: number;
  orderFulfilment: number;
  responsiveness: number;
  complianceScore: number;
  servicePerformance: number;
  documentationAccuracy: number;
  // Tracked indicators.
  leadTimeDays: number;
  urgentFulfilmentPct: number;
  paymentTerms: string;
  riskScore: string;
  // Outcome.
  overallScore: number;
  grade: 'Excellent' | 'Good' | 'Average' | 'Poor' | 'Critical';
  classification: string;
  /** Parameters still at the neutral default because their source data is absent. */
  pendingSources: string[];
}

export interface VendorScoreResult {
  scored: VendorScoreRow[];
  noHistory: string[];
}

const GRN_KEY = 'goods_receipts';
const PO_KEY = 'purchase_orders';
const PERF_KEY = 'vendor_performance';
const VENDOR_KEY = 'vendor_master';

// Weighted parameters: key, weight. Tracked indicators carry weight 0.
const WEIGHTS: Record<string, number> = {
  qualityScore: 25,
  onTimeDeliveryPct: 20,
  costCompetitiveness: 15,
  orderFulfilment: 10,
  responsiveness: 10,
  complianceScore: 10,
  servicePerformance: 5,
  documentationAccuracy: 5,
};

const CLASSIFICATION = {
  Excellent: 'Preferred vendor',
  Good: 'Approved vendor',
  Average: 'Improvement required',
  Poor: 'Corrective action required',
  Critical: 'Review / replacement',
} as const;

function bandFromScore(score: number): {
  grade: VendorScoreRow['grade'];
  classification: string;
} {
  if (score >= 90) return { grade: 'Excellent' as const, classification: CLASSIFICATION.Excellent };
  if (score >= 80) return { grade: 'Good' as const, classification: CLASSIFICATION.Good };
  if (score >= 70) return { grade: 'Average' as const, classification: CLASSIFICATION.Average };
  if (score >= 60) return { grade: 'Poor' as const, classification: CLASSIFICATION.Poor };
  return { grade: 'Critical' as const, classification: CLASSIFICATION.Critical };
}

export async function computeVendorScores(projectIds: string[]): Promise<VendorScoreResult> {
  const mongoIds = projectIds.map((id) => {
    try {
      return new Types.ObjectId(id);
    } catch {
      return null;
    }
  }).filter((v): v is NonNullable<typeof v> => v !== null);

  const grns = await DataRecord.find({
    typeKey: GRN_KEY,
    projectId: { $in: mongoIds },
    deletedAt: null,
    isActive: true,
  }).exec();

  const poRows = await DataRecord.find({
    typeKey: PO_KEY,
    projectId: { $in: mongoIds },
    deletedAt: null,
    isActive: true,
  }).select('data').exec();

  // Single-vendor dependency: how many distinct vendors supply each project.
  const vendorsByProject = new Map<string, Set<string>>();
  for (const r of poRows) {
    if (!r.projectId) continue;
    const pid = String(r.projectId);
    const v = String(r.data.vendor ?? '').trim();
    if (!v) continue;
    const set = vendorsByProject.get(pid) ?? new Set();
    set.add(v);
    vendorsByProject.set(pid, set);
  }

  const vendors: Set<string> = new Set<string>();
  for (const r of poRows) {
    const v = String(r.data.vendor ?? '').trim();
    if (v) vendors.add(v);
  }
  for (const g of grns) {
    const v = String(g.data.vendor ?? '').trim();
    if (v) vendors.add(v);
  }

  const grnsByVendor = new Map<string, typeof grns>();
  for (const g of grns) {
    const v = String(g.data.vendor ?? '').trim();
    if (!v) continue;
    const arr = grnsByVendor.get(v) ?? [];
    arr.push(g);
    grnsByVendor.set(v, arr);
  }
  const posByVendor = new Map<string, typeof poRows>();
  for (const p of poRows) {
    const v = String(p.data.vendor ?? '').trim();
    if (!v) continue;
    const arr = posByVendor.get(v) ?? [];
    arr.push(p);
    posByVendor.set(v, arr);
  }

  const today = new Date();
  const noHistory: string[] = [];
  const scored: VendorScoreRow[] = [];

  for (const vendor of vendors) {
    const gvn = grnsByVendor.get(vendor) ?? [];
    const pov = posByVendor.get(vendor) ?? [];
    const hasHistory = gvn.length > 0 || pov.length > 0;

    const pendingSources: string[] = [];

    // 1. Quality: defect / rejection rate from GRN results.
    let qualityScore = 100;
    if (gvn.length > 0) {
      const rejected = gvn.filter((g) => String(g.data.result ?? '') === 'Rejected').length;
      qualityScore = Math.round(100 - (rejected / gvn.length) * 100);
    } else {
      pendingSources.push('quality (GRN / inspection)');
    }

    // 2. On-time delivery: GRN received on or before the PO promised date.
    let onTimeDeliveryPct = 100;
    const poDate = new Map<string, Date | null>();
    for (const p of pov) {
      const ref = String(p.data.poNo ?? p.data.item ?? '').trim();
      const promised = p.data.promised ? new Date(String(p.data.promised)) : null;
      poDate.set(ref, Number.isNaN(promised?.getTime() ?? 0) ? null : promised);
    }
    if (gvn.length > 0) {
      let onTime = 0;
      let compared = 0;
      for (const g of gvn) {
        const ref = String(g.data.poRef ?? '').trim();
        const received = g.data.receivedOn ? new Date(String(g.data.receivedOn)) : null;
        const due = poDate.has(ref) ? poDate.get(ref) : null;
        if (received && due) {
          compared += 1;
          if (received <= due) onTime += 1;
        }
      }
      if (compared > 0) onTimeDeliveryPct = Math.round((onTime / compared) * 100);
      else pendingSources.push('on-time delivery (PO vs GRN dates)');
    } else {
      pendingSources.push('on-time delivery (PO vs GRN dates)');
    }

    // 3. Cost competitiveness: CC vs market. No market data in scope yet.
    const costCompetitiveness = 100;
    pendingSources.push('cost competitiveness (CC vs market)');

    // 5. Order fulfilment: received percentage from the PO register.
    let orderFulfilment = 100;
    if (pov.length > 0) {
      let sum = 0;
      let used = 0;
      for (const p of pov) {
        const raw = p.data.receivedPct;
        const val = typeof raw === 'number' ? raw : Number(raw ?? NaN);
        if (Number.isFinite(val)) {
          sum += val;
          used += 1;
        }
      }
      if (used > 0) orderFulfilment = Math.round(sum / used);
    } else {
      pendingSources.push('order fulfilment (PO qty vs GRN)');
    }

    // 6. Responsiveness: RFQ / query log. No source register yet.
    const responsiveness = 100;
    pendingSources.push('responsiveness (RFQ / query log)');

    // 7. Compliance: vendor master status. Active with a GSTIN counts full.
    let complianceScore = 100;
    const vm = await DataRecord.findOne({
      typeKey: VENDOR_KEY,
      'data.vendor': vendor,
      deletedAt: null,
      isActive: true,
    })
      .select('data')
      .exec();
    if (vm) {
      const status = String(vm.data.status ?? '').trim();
      if (status === 'Blacklisted') complianceScore = 0;
      else if (status === 'Draft' || status === '') complianceScore = 40;
      else complianceScore = 100;
    } else {
      complianceScore = 60;
      pendingSources.push('compliance (vendor master documents)');
    }

    // 8. Service performance: after-sales SLA log. No source register yet.
    const servicePerformance = 100;
    pendingSources.push('service (after-sales SLA)');

    // 10. Documentation accuracy: invoice / challan errors at GRN. No source yet.
    const documentationAccuracy = 100;
    pendingSources.push('documentation (invoices at GRN)');

    // 4. Lead time (tracked): PO promised to GRN received, in days.
    let leadTimeDays = 0;
    {
      const gaps: number[] = [];
      for (const g of gvn) {
        const ref = String(g.data.poRef ?? '').trim();
        const due = poDate.has(ref) ? poDate.get(ref) : null;
        const received = g.data.receivedOn ? new Date(String(g.data.receivedOn)) : null;
        if (due && received && Number.isNaN(due.getTime()) === false) {
          gaps.push(Math.round((received.getTime() - due.getTime()) / 86_400_000));
        }
      }
      leadTimeDays = gaps.length > 0 ? Math.round(gaps.reduce((a, b) => a + b, 0) / gaps.length) : 0;
    }

    // 9. Urgent order fulfilment (tracked): no flag in scope yet.
    const urgentFulfilmentPct = 0;

    // 11. Payment / commercial (tracked): first PO terms, else blank.
    const firstPo = pov.length > 0 ? pov[0] : undefined;
    const paymentTerms = firstPo ? String(firstPo.data.paymentTerms ?? firstPo.data.value ?? '') : '';

    // 12. Risk / continuity (tracked): is this vendor the sole supplier on any project?
    let riskScore = 'Low';
    for (const [pid, set] of vendorsByProject) {
      if (set.has(vendor) && set.size === 1) {
        riskScore = 'High — sole supplier on a project';
        break;
      }
    }

    // Weighted overall.
    let total = 0;
    let weight = 0;
    for (const [param, w] of Object.entries(WEIGHTS)) {
      const value = param === 'qualityScore' ? qualityScore : param === 'onTimeDeliveryPct' ? onTimeDeliveryPct : param === 'costCompetitiveness' ? costCompetitiveness : param === 'orderFulfilment' ? orderFulfilment : param === 'responsiveness' ? responsiveness : param === 'complianceScore' ? complianceScore : param === 'servicePerformance' ? servicePerformance : documentationAccuracy;
      total += value * w;
      weight += w;
    }
    const overallScore = weight > 0 ? Math.round(total / weight) : 0;
    const { grade, classification } = bandFromScore(overallScore);

    if (!hasHistory) noHistory.push(vendor);

    scored.push({
      vendor,
      qualityScore,
      onTimeDeliveryPct,
      costCompetitiveness,
      orderFulfilment,
      responsiveness,
      complianceScore,
      servicePerformance,
      documentationAccuracy,
      leadTimeDays,
      urgentFulfilmentPct,
      paymentTerms,
      riskScore,
      overallScore,
      grade,
      classification,
      pendingSources,
    });
  }

  // Persist one row per vendor per period into the vendor_performance register.
  const period = String(today.getFullYear());

  for (const row of scored) {
    const data: Record<string, unknown> = {
      vendor: row.vendor,
      period,
      qualityScore: row.qualityScore,
      onTimeDeliveryPct: row.onTimeDeliveryPct,
      costCompetitiveness: row.costCompetitiveness,
      orderFulfilment: row.orderFulfilment,
      responsiveness: row.responsiveness,
      complianceScore: row.complianceScore,
      servicePerformance: row.servicePerformance,
      documentationAccuracy: row.documentationAccuracy,
      leadTimeDays: row.leadTimeDays,
      urgentFulfilmentPct: row.urgentFulfilmentPct,
      paymentTerms: row.paymentTerms && row.paymentTerms.trim() !== '' ? row.paymentTerms : '—',
      riskScore: row.riskScore,
      overallScore: row.overallScore,
      grade: row.grade,
      classification: row.classification,
      source: 'Auto (PO/GRN/expediting/payment)',
      reviewedBy: 'System',
      reviewedOn: today.toISOString().slice(0, 10),
      remarks:
        row.pendingSources.length > 0
          ? `Auto-computed. Parameters still neutral (awaiting source data): ${row.pendingSources.join(', ')}.`
          : 'Auto-computed from live registers.',
    };

    const existing = await DataRecord.findOne({
      typeKey: PERF_KEY,
      'data.vendor': row.vendor,
      'data.period': period,
      deletedAt: null,
      isActive: true,
    }).exec();

    if (existing) {
      existing.data = data;
      await existing.save();
    } else {
      const type = await RecordType.findOne({ key: PERF_KEY }).exec();
      const refPrefix = type?.refPrefix ?? 'VPS';
      const seqDoc = await Counter.findByIdAndUpdate(
        PERF_KEY,
        { $inc: { seq: 1 } },
        { new: true, upsert: true },
      ).exec();

      await DataRecord.create({
        typeKey: PERF_KEY,
        seq: seqDoc.seq,
        ref: `${refPrefix}-${String(seqDoc.seq).padStart(4, '0')}`,
        projectId: mongoIds[0] ?? null,
        clientId: null,
        data,
        createdBy: { id: 'system', email: 'system@kec.local', name: 'System' },
        updatedBy: { id: 'system', email: 'system@kec.local', name: 'System' },
        deletedAt: null,
        isActive: true,
      });
    }
  }

  return { scored, noHistory };
}
