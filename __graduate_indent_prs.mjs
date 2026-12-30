// One-off: graduate the already-settled equipment requirements into the
// commercial indent register, exactly as the live graduation hook now does
// when a boq_approval chain completes.
//
// For each purchase_requirements row whose boq_approval chain is `approved`
// and which is not yet marked graduated, create one boq_indents row:
//   - ref/seq mirror record.service.ts: counters.findByIdAndUpdate upsert
//     (the same $inc) then `IND-` + seq padded to 4.
//   - lines: the PR's line items as { boqRef: <PR ref>, qty, item, uom };
//     the head item/quantity for legacy single-line rows.
//   - status `Submitted`, prNo = the PR ref; commercial prices and runs the
//     RFQ against the row from here.
// Then stamp the PR's graduatedToBoq marker (the live hook's live-ref check
// reads this back) and log the mapping.
//
// Safe to re-run: the marker check skips rows already graduated.

import { readFileSync } from 'node:fs';
import { MongoClient } from 'mongodb';

const uri = readFileSync(new URL('./.env', import.meta.url), 'utf8')
  .match(/^MONGO_URI=(.+)$/m)[1].trim();

const client = new MongoClient(uri);
try {
  await client.connect();
  const db = client.db();
  const records = db.collection('records');
  const instances = db.collection('approval_instances');
  const counters = db.collection('counters');
  const types = db.collection('record_types');

  // 1. Every purchase_requirements row whose indent chain is settled.
  const settled = await instances
    .find({ entity: 'purchase_requirements', workflowKey: 'boq_approval', status: 'approved' })
    .project({ _id: 0, entityId: 1 })
    .toArray();
  const refs = settled.map((i) => String(i.entityId)).filter((r) => r !== '');
  console.log(`Approved boq_approval chains: ${refs.length} -> [${refs.join(', ')}]`);

  const prRows = await records
    .find({ typeKey: 'purchase_requirements', ref: { $in: refs }, deletedAt: null })
    .toArray();

  let created = 0;
  let skipped = 0;
  for (const pr of prRows) {
    const prd = pr.data ?? {};
    // Not an indent: a DSR or BQ-tied requirement graduates elsewhere.
    if (String(prd.dsrRef ?? '').trim() !== '') continue;
    if (String(prd.boqRef ?? '').trim() !== '') continue;

    // Already graduated? The marker is a list of live indent refs; a
    // previous run (or the live hook) that left one behind skips the row.
    const markers = Array.isArray(prd.graduatedToBoq) ? prd.graduatedToBoq.map(String) : [];
    if (markers.length > 0) {
      const live = await records
        .findOne({ typeKey: 'boq_indents', ref: { $in: markers }, deletedAt: null }, { projection: { _id: 0, ref: 1 } });
      if (live) {
        skipped += 1;
        console.log(`  ${pr.ref}: already graduated -> ${live.ref}`);
        continue;
      }
    }

    // The item lines: { boqRef: <PR ref>, qty, item, uom }.
    const num = (v) => {
      const n = Number(v);
      return Number.isFinite(n) && n > 0 ? n : undefined;
    };
    const lines = [];
    const rawLines = prd.lines;
    if (Array.isArray(rawLines)) {
      for (const l of rawLines) {
        const r = l ?? {};
        const item = String(r.item ?? '').trim();
        if (item === '') continue;
        const uom = String(r.uom ?? '').trim();
        lines.push({ boqRef: pr.ref, qty: num(r.qty) ?? 1, item, ...(uom !== '' ? { uom } : {}) });
      }
    }
    if (lines.length === 0) {
      const head = String(prd.item ?? '').trim();
      if (head !== '') lines.push({ boqRef: pr.ref, qty: num(prd.quantity) ?? 1, item: head });
    }
    if (lines.length === 0) continue;

    // The register's own next sequence — the app's counter, not a
    // re-derivation.
    const c = await counters.findOneAndUpdate(
      { _id: 'boq_indents' },
      { $inc: { seq: 1 } },
      { returnDocument: 'after', upsert: true },
    );
    const seq = Number(c?.seq ?? 0);
    if (seq === 0) throw new Error('counter upsert returned no sequence');
    const ref = `IND-${String(seq).padStart(4, '0')}`;

    // The indent register's field shape (record.seed.ts boq_indents): the
    // record_types seed is the live catalogue, so pull the field keys from
    // it rather than hardcoding — a seed edit lands on the next boot and
    // the script follows it.
    const typeDoc = await types.findOne({ key: 'boq_indents' });
    const fieldKeys = new Set(
      ((typeDoc?.fields ?? [])).map((f) => String(f?.key)).filter((k) => k !== ''),
    );
    const data = {};
    const put = (k, v) => { if (fieldKeys.size === 0 || fieldKeys.has(k)) data[k] = v; };
    put('prNo', pr.ref);
    put('date', new Date().toISOString().slice(0, 10));
    if (prd.requiredBy) put('needBy', String(prd.requiredBy).slice(0, 10));
    if (prd.raisedBy) put('raisedBy', String(prd.raisedBy));
    const prio = String(prd.priority ?? '').trim();
    put('priority', prio === 'High' ? 'Urgent' : prio === 'Low' ? 'Low' : 'Normal');
    const v = num(prd.value);
    if (v !== undefined) put('estValue', v * 100000);
    put(
      'remarks',
      `Equipment requirement ${pr.ref} (equipment not in the BOQ) — approved through the BOQ flow: commercial review, PM sanction.`,
    );
    put('status', 'Submitted');
    put('lines', lines);

    const actor = pr.createdBy ?? {};
    const res = await records.insertOne({
      typeKey: 'boq_indents',
      seq,
      ref,
      projectId: pr.projectId ?? null,
      data,
      createdBy: actor,
      updatedBy: actor,
      createdAt: new Date(),
      updatedAt: new Date(),
      deletedAt: null,
    });
    await records.updateOne(
      { _id: pr._id },
      { $set: { 'data.graduatedToBoq': [ref] } },
    );
    created += 1;
    console.log(`  ${pr.ref} -> ${ref} (${lines.length} line${lines.length > 1 ? 's' : ''}), marker written (${res.insertedId ? 'ok' : 'FAILED'})`);
  }

  console.log(`Done: ${created} graduated, ${skipped} already marked.`);
} finally {
  await client.close();
}
