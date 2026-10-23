import { Types } from 'mongoose';

import { DataRecord, Counter } from './record.model.js';
import { RecordType } from './record-type.model.js';

/**
 * Automatic vendor performance score.
 *
 * Computes a score per vendor from the goods receipts (GRN) and purchase
 * orders (PO) registers in scope. The result is written to the
 * `vendor_performance` register as a new row, so the register is the
 * single source of truth for vendor grades.
 *
 * Scoring model:
 *   onTimeDeliveryPct  = GRNs with receivedOn <= dueDate / total GRNs * 100
 *   qualityRejectionPct = GRNs with result = 'Rejected' / total GRNs * 100
 *   responsivenessScore = 1 + 4 * (1 - qualityRejectionPct / 100)
 *   overallScore       = 0.5 * onTime + 0.3 * (100 - rejection) + 0.2 * (responsiveness * 20)
 *   grade              = A >= 85, B >= 70, C >= 55, D < 55
 *
 * Vendors with zero GRN history get a baseline B (neutral) with a note.
 */

export interface VendorScoreRow {
  vendor: string;
  onTimeDeliveryPct: number;
  qualityRejectionPct: number;
  responsivenessScore: number;
  overallScore: number;
  grade: 'A' | 'B' | 'C' | 'D';
}

export interface VendorScoreResult {
  scored: VendorScoreRow[];
  noHistory: string[];
}

const GRN_KEY = 'goods_receipts';
const PO_KEY = 'purchase_orders';
const PERF_KEY = 'vendor_performance';

function gradeFromScore(score: number): 'A' | 'B' | 'C' | 'D' {
  if (score >= 85) return 'A';
  if (score >= 70) return 'B';
  if (score >= 55) return 'C';
  return 'D';
}

export async function computeVendorScores(projectIds: string[]): Promise<VendorScoreResult> {
  const mongoIds = projectIds.map((id) => {
    try { return new Types.ObjectId(id); } catch { return null; }
  }).filter((v): v is NonNullable<typeof v> => v !== null);

  // One query: all GRNs for the scoped projects.
  const grns = await DataRecord.find({
    typeKey: GRN_KEY,
    projectId: { $in: mongoIds },
    deletedAt: null,
    isActive: true,
  }).exec();

  const poVendorNames = new Set<string>();
  const poRows = await DataRecord.find({
    typeKey: PO_KEY,
    projectId: { $in: mongoIds },
    deletedAt: null,
    isActive: true,
  }).select('data').exec();
  for (const r of poRows) {
    const v = String(r.data.vendor ?? '').trim();
    if (v) poVendorNames.add(v);
  }

  const vendors: Set<string> = new Set(poVendorNames);
  for (const g of grns) {
    const v = String(g.data.vendor ?? '').trim();
    if (v) vendors.add(v);
  }

  const vendorGrns = new Map<string, typeof grns>();
  for (const g of grns) {
    const v = String(g.data.vendor ?? '').trim();
    if (!v) continue;
    const arr = vendorGrns.get(v) ?? [];
    arr.push(g);
    vendorGrns.set(v, arr);
  }

  const today = new Date();
  const noHistory: string[] = [];
  const scored: VendorScoreRow[] = [];

  for (const vendor of vendors) {
    const rows = vendorGrns.get(vendor) ?? [];

    if (rows.length === 0) {
      noHistory.push(vendor);
      scored.push({
        vendor,
        onTimeDeliveryPct: 0,
        qualityRejectionPct: 0,
        responsivenessScore: 3,
        overallScore: 70,
        grade: 'B',
      });
      continue;
    }

    const onTime = rows.filter((g) => {
      const due = g.data.dueDate ? new Date(String(g.data.dueDate)) : null;
      const received = g.data.receivedOn ? new Date(String(g.data.receivedOn)) : null;
      if (!due || !received) return true;
      return received <= due;
    }).length;

    const rejected = rows.filter((g) => String(g.data.result ?? '') === 'Rejected').length;

    const onTimeDeliveryPct = Math.round((onTime / rows.length) * 100);
    const qualityRejectionPct = Math.round((rejected / rows.length) * 100);
    const responsivenessScore = Math.round((1 + 4 * (1 - qualityRejectionPct / 100)) * 10) / 10;
    const overallScore = Math.round(
      0.5 * onTimeDeliveryPct +
      0.3 * (100 - qualityRejectionPct) +
      0.2 * (responsivenessScore * 20),
    );

    scored.push({
      vendor,
      onTimeDeliveryPct,
      qualityRejectionPct,
      responsivenessScore,
      overallScore,
      grade: gradeFromScore(overallScore),
    });
  }

  // Persist one row per vendor in the vendor_performance register.
  // Use upsert semantics: one row per vendor + period (current period = year).
  const period = String(today.getFullYear());

  for (const row of scored) {
    const data: Record<string, unknown> = {
      vendor: row.vendor,
      period,
      onTimeDeliveryPct: row.onTimeDeliveryPct,
      qualityRejectionPct: row.qualityRejectionPct,
      responsivenessScore: row.responsivenessScore,
      overallScore: row.overallScore,
      grade: row.grade,
      source: 'Auto (GRN/PO data)',
      reviewedBy: 'System',
      reviewedOn: today.toISOString().slice(0, 10),
      remarks: `Auto-computed from ${grns.length} GRN record(s). Grade ${row.grade}.`,
    };

    // Upsert by vendor + period to avoid duplicate rows on repeated calls.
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
