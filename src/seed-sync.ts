import { logger } from './core/logger/index.js';
import { NavEntry, Role } from './modules/admin/index.js';
import { NAV_SEED } from './modules/admin/nav.seed.js';
import { ROLES } from './modules/admin/role.seed.js';
import { RecordType } from './modules/records/record-type.model.js';
import { DataRecord, Counter } from './modules/records/record.model.js';
import { RECORD_TYPE_SEED } from './modules/records/record.seed.js';
import { Workflow } from './modules/workflow/workflow.model.js';
import { Project } from './modules/project/project.model.js';
import { User } from './modules/admin/user.model.js';
import { WORKFLOW_SEED } from './modules/workflow/workflow.seed.js';
import { ApprovalInstance } from './modules/workflow/approval-instance.model.js';
import { clearGrnVerificationStep } from './modules/workflow/workflow.service.js';
import { backfillMissingApprovals, backfillStuckStepOne } from './modules/records/approval-backfill.js';
import { backfillKycLinks, openVendorPaymentFromGrn, resolveGrnPoAliases } from './modules/records/record.service.js';

/**
 * Catalogue sync, run on every boot.
 *
 * The nav catalogue, roles, workflow definitions and record types are all
 * code-defined. Without this, they only reach the database through a manual
 * `npm run seed`, which means every catalogue entry added to the code is
 * invisible until someone remembers to re-seed.
 *
 * That is a real failure mode: a role that exists in code but not in Mongo
 * returns 403 for everyone; a nav entry that exists in code but not in Mongo
 * never appears in any sidebar. Both looked like code bugs and neither was one.
 *
 * Each catalogue syncs independently. An operator can still edit the records
 * in the admin UI — these upserts only add missing keys and refresh the
 * code-owned fields.
 *
 * Tradeoff: for system catalogues the code wins over a database edit. Editing
 * a role's permissions in Mongo directly is overwritten at the next restart.
 * That is deliberate; the code is the source of truth for system catalogues.
 */

let syncing: Promise<void> | null = null;

/**
 * Vendor master is the live source for every vendor dropdown (GRN, PO,
 * procurement plan, payments). A brand new deployment has zero rows, so the
 * dropdowns would be empty and the forms would look broken. Seed a small
 * starter set on the very first boot only: idempotent — it never touches a
 * database that already has vendor rows, and admin edits always win.
 */
// SOP/PROC/CBG/001 Addendum A: the starter rows now carry the extended vendor
// master shape — GSTIN, PAN, bank details and the SOP status ladder. The
// values are placeholders the client replaces at onboarding; Finance still
// verifies GSTIN and bank before the status moves past 'Finance verified'.
const VENDOR_SAMPLES: Array<Record<string, unknown>> = [
  {
    vendor: 'KEC Engineering Works',
    category: 'Equipment',
    contact: 'sales@kecworks.example',
    rating: 'Excellent',
    gstin: '24AABCK0000A1Z5',
    pan: 'AABCK0000A',
    bankAccountName: 'KEC Engineering Works',
    bankName: 'SBI',
    bankAccountNo: '000000000001',
    ifsc: 'SBIN0000001',
    accountType: 'Current',
    status: 'Active',
  },
  {
    vendor: 'Bharat Steel & Alloys',
    category: 'Material',
    contact: 'orders@bharatsteel.example',
    rating: 'Good',
    gstin: '29AABCB0000B1Z8',
    pan: 'AABCB0000B',
    bankAccountName: 'Bharat Steel & Alloys',
    bankName: 'HDFC',
    bankAccountNo: '000000000002',
    ifsc: 'HDFC0000002',
    accountType: 'Current',
    status: 'Active',
  },
  {
    vendor: 'Nirav Instrumentation',
    category: 'IT/Instrumentation',
    contact: 'support@niravinst.example',
    rating: 'Good',
    gstin: '29AACCN0000C1Z1',
    pan: 'AACCN0000C',
    bankAccountName: 'Nirav Instrumentation',
    bankName: 'Axis',
    bankAccountNo: '000000000003',
    ifsc: 'AXIS0000003',
    accountType: 'Current',
    status: 'Active',
  },
  {
    vendor: 'Shakti Construction Co.',
    category: 'Construction',
    contact: 'admin@shakticon.example',
    rating: 'Average',
    gstin: '24AADCS0000D1Z4',
    pan: 'AADCS0000D',
    bankAccountName: 'Shakti Construction Co.',
    bankName: 'PNB',
    bankAccountNo: '000000000004',
    ifsc: 'PUNB0000004',
    accountType: 'Current',
    status: 'Finance verified',
  },
];

/**
 * The KEC head-office roster tab's starter rows: the employees export
 * (name, designation; the office is the Delhi head office, everyone active).
 * Seeded per name on every boot — a row an admin added or renamed in the
 * register is never re-seeded, and a later export just gets its new names
 * appended here and picked up at the next restart.
 */
const KEC_EMPLOYEE_SEED: Array<{ name: string; designation: string }> = [
  { name: 'Jitender Narayan', designation: 'CEO' },
  { name: 'Sunil Kulsrestha', designation: 'CFO' },
  { name: 'Khushboo S Chaudhary', designation: 'Sr. VP Commercial' },
  { name: 'Ashok Kumar Jarwal', designation: 'Manager Coordinator' },
  { name: 'Sunandan Taneja', designation: 'Vice President' },
  { name: 'Hitendra Nahar', designation: 'Vice President' },
  { name: 'Jai Prakash Mandal', designation: 'Sr. BDM' },
  { name: 'Jayant Priyedarshan', designation: 'AVP' },
  { name: 'Kaushal Kumar', designation: 'Sr. BDM' },
  { name: 'S Kumar', designation: 'Sr. Admin Coordinator' },
  { name: 'Gangeshwar Giri', designation: 'AVP' },
  { name: 'Virendra Nirmesh', designation: 'AVP ( Institutional Sales & Marketing )' },
  { name: 'Abhishek Mishra', designation: 'HR Manager' },
  { name: 'Sonu Kumar Jha', designation: 'AVP' },
  { name: 'Vipin', designation: 'Procurement Manager' },
  { name: 'Tanu Arora', designation: 'Accountant' },
  { name: 'Kishore Kumar Bende', designation: 'Vice President – Process Engineering & Technical Services' },
  { name: 'Vivek Singh', designation: 'AVP' },
  { name: 'Raghav Sharma', designation: 'Process Engineer & Draftsman' },
  { name: 'Rahul', designation: 'Executive - Backend Office' },
  { name: 'Arti Kathuria', designation: 'AVP' },
  { name: 'Rakhi Yadav', designation: 'Front Office Coordinator' },
  { name: 'Vinod Rajora', designation: 'Sr. Supervisor - Project' },
  { name: 'Prashant Kumar', designation: 'Mechanical Engineer/Draftsman' },
  { name: 'Ayush Srivastava', designation: 'Sr. Civil Engineer' },
  { name: 'Priya', designation: 'AVP' },
  { name: 'Rakesh Kumar', designation: 'AVP' },
  { name: 'Lalit', designation: 'BDM' },
  { name: 'Ranjna Yadav', designation: 'HR- Recruiter' },
  { name: 'Umesh Kumar', designation: 'AVP' },
  { name: 'Vikram Tyagi', designation: 'BDM' },
  { name: 'Arun', designation: 'Office Assistance' },
  { name: 'Nitin', designation: 'Office Assistance' },
  { name: 'Sachin Kumar', designation: 'Mngt. Trn' },
  { name: 'Arockia Jerin', designation: 'Process Engineer' },
  { name: 'Shalu chauhan', designation: 'EA' },
  { name: 'Muskan Chaturvedi', designation: 'BDM' },
  { name: 'Shekhar Bajpai', designation: 'BDM' },
  { name: 'Ruby Chaudhary', designation: 'BDM' },
  { name: 'Swaraj Kulsreshtha', designation: 'Business Intelligence' },
];

async function ensureKecEmployees(): Promise<void> {
  const actor = { id: '', email: 'seed@kec.local', name: 'System seed' };
  let seeded = 0;
  for (const e of KEC_EMPLOYEE_SEED) {
    const name = e.name.trim();
    const existing = await DataRecord.countDocuments({
      typeKey: 'kec_employees',
      'data.name': name,
      deletedAt: null,
    }).exec();
    if (existing > 0) continue;

    const doc = await Counter.findByIdAndUpdate(
      'kec_employees',
      { $inc: { seq: 1 } },
      { new: true, upsert: true },
    ).exec();
    const seq = doc ? doc.seq : 0;
    await DataRecord.create({
      typeKey: 'kec_employees',
      seq,
      ref: `KCE-${String(seq).padStart(4, '0')}`,
      projectId: null,
      clientId: null,
      data: {
        name,
        designation: e.designation,
        officeLocation: 'Delhi',
        status: 'Active',
      },
      createdBy: actor,
      updatedBy: actor,
      isActive: true,
      deletedAt: null,
    });
    seeded += 1;
  }
  if (seeded > 0) {
    logger.info({ seeded }, 'KEC employee roster starter rows seeded');
  }
}

/**
 * One-shot data migration: the DSR register's approved word was 'Verified',
 * which rendered as a blue chip. The client wants it to read 'Approved'
 * like every other approved record (green chip). Rewrites the rows and the
 * workflow's sync map now writes 'Approved' too.
 */
async function migrateDsrApprovedWord(): Promise<void> {
  const res = await DataRecord.updateMany(
    { typeKey: 'dsr_entries', 'data.status': 'Verified', deletedAt: null },
    { $set: { 'data.status': 'Approved' } },
  ).exec();
  if (res.modifiedCount > 0) {
    logger.info({ modified: res.modifiedCount }, 'DSR status word migrated Verified -> Approved');
  }
}

/**
 * One-shot data migration: old POs created before the status word change
 * carried 'Not started'. The spec says the PO draft word is 'Draft', so
 * any PO still in 'Not started' is rewritten.
 */
async function migratePoStatusWords(): Promise<void> {
  const res = await DataRecord.updateMany(
    { typeKey: 'purchase_orders', 'data.status': 'Not started', deletedAt: null },
    { $set: { 'data.status': 'Draft' } },
  ).exec();
  if (res.modifiedCount > 0) {
    logger.info({ modified: res.modifiedCount }, 'PO status word migrated Not started -> Draft');
  }
}

/**
 * One-shot data migration: the DSR and DCI registers used 'Submitted' and
 * 'Internal review' as their in-flight words. The unified status lifecycle is
 * WIP -> Requesting -> Approved / Rejected / Query raised / Returned, so any
 * row still carrying the old word is rewritten to Requesting. Both updates
 * are scoped to their own typeKey; 'Submitted' is also a legitimate status
 * on other registers (PM daily progress, tenders, claims) and those are
 * untouched.
 */
async function migrateDsrDciInFlightWords(): Promise<void> {
  const [dsr, dci] = await Promise.all([
    DataRecord.updateMany(
      { typeKey: 'dsr_entries', 'data.status': 'Submitted', deletedAt: null },
      { $set: { 'data.status': 'Requesting' } },
    ).exec(),
    DataRecord.updateMany(
      { typeKey: 'dci_documents', 'data.status': 'Internal review', deletedAt: null },
      { $set: { 'data.status': 'Requesting' } },
    ).exec(),
  ]);
  if (dsr.modifiedCount > 0) {
    logger.info({ modified: dsr.modifiedCount }, 'DSR status word migrated Submitted -> Requesting');
  }
  if (dci.modifiedCount > 0) {
    logger.info({ modified: dci.modifiedCount }, 'DCI status word migrated Internal review -> Requesting');
  }
}

/**
 * One-shot repair for DSR requirements whose sign-off chain cleared before
 * the graduation fix landed: the requirement's stage was stamped Mgmt
 * approval (the standard-ladder word) and its graduated BOQ lines carry no
 * document number, so they sank to the unnumbered tail of the BOQ desk and
 * went unnoticed. Each row already carrying its graduatedToBoq marker had a
 * real graduate line, so the stage flip and the boqNo stamp are safe.
 * Idempotent: a re-run matches nothing — the stage no longer reads Mgmt
 * approval and the lines already carry their document number.
 */
async function migrateDsrPrGraduation(): Promise<void> {
  // Two independent passes so a partial first run still completes on the next
  // boot. Pass 1 flips the stage; pass 2 numbers the lines and is keyed on
  // the graduatedToBoq marker, not the stage, so it works even after pass 1
  // already moved the stage to Approved.

  // Pass 1: the cleared DSR requirement still reads the in-flight Mgmt
  // approval word — move it to the terminal Approved.
  const stageFix = await DataRecord.find({
    typeKey: 'purchase_requirements',
    'data.stage': 'Mgmt approval',
    'data.dsrRef': { $nin: [null, ''] },
    'data.graduatedToBoq.0': { $exists: true },
    deletedAt: null,
  }).select('ref data').exec();
  if (stageFix.length > 0) {
    await DataRecord.updateMany(
      { _id: { $in: stageFix.map((r) => r._id) } },
      { $set: { 'data.stage': 'Approved' } },
    ).exec();
  }

  // Pass 2: every DSR requirement that has graduated — regardless of its
  // current stage — numbers its graduate BQ lines with the PR ref. Only
  // lines still missing a number are touched, so a re-run no-ops.
  const grads = await DataRecord.find({
    typeKey: 'purchase_requirements',
    'data.dsrRef': { $nin: [null, ''] },
    'data.graduatedToBoq.0': { $exists: true },
    deletedAt: null,
  }).select('ref data').exec();

  let numbered = 0;
  for (const pr of grads) {
    const marks = Array.isArray(pr.data.graduatedToBoq) ? pr.data.graduatedToBoq : [];
    const refs = marks.map((m) => String(m)).filter(Boolean);
    if (refs.length === 0) continue;
    const res = await DataRecord.updateMany(
      { typeKey: 'boq_register', ref: { $in: refs }, 'data.boqNo': { $in: [null, ''] } },
      { $set: { 'data.boqNo': pr.ref } },
    ).exec();
    numbered += res.modifiedCount;
  }

  if (stageFix.length > 0 || numbered > 0) {
    logger.info(
      { stageFixed: stageFix.map((r) => r.ref), numbered },
      'DSR requirement graduation repaired — terminal stage, graduate lines numbered',
    );
  }
}

/**
 * Backfill the expediting link for POs that had already moved into the
 * delivery process before the auto-open hook existed. The live path
 * (openExpeditingForPo, opened on PO approval in workflow.service.ts and on
 * the vendor's 'Accepted' word in record.service.ts) covers new ones; this
 * repair covers the earlier ones. A PO is "in the delivery process" when it
 * has cleared the approval chain — its status has left Pending approval for a
 * post-approval word — or the vendor has accepted it. Idempotent: a PO
 * stamped with its expeditingRef is skipped, and an expediting row already
 * open against the PO is reused, not duplicated.
 */
async function migratePoExpeditingLinks(): Promise<void> {
  const actor = { id: '', email: 'seed@kec.local', name: 'System seed' };

  // Post-approval delivery words: a PO that cleared 'Pending approval'.
  const DELIVERY_WORDS = [
    'Approved', 'Issued', 'In production', 'Part received',
    'On track', 'Delayed', 'Delivered', 'Closed',
  ];
  const pos = await DataRecord.find({
    typeKey: 'purchase_orders',
    $or: [
      { 'data.vendorAck': 'Accepted' },
      { 'data.status': { $in: DELIVERY_WORDS } },
    ],
    $and: [
      {
        $or: [
          { 'data.expeditingRef': null },
          { 'data.expeditingRef': '' },
          { 'data.expeditingRef': { $exists: false } },
        ],
      },
    ],
    deletedAt: null,
  })
    .select('ref data projectId clientId')
    .exec();
  if (pos.length === 0) return;

  let linked = 0;
  for (const po of pos) {
    const d = po.data as Record<string, unknown>;
    const poRef = String(po.ref ?? '').trim();
    if (!poRef) continue;
    const item = String(d.item ?? '').trim() || poRef;
    const serviceLine = String(d.serviceLine ?? '').trim() || 'EPC';
    const expData: Record<string, unknown> = {
      poRef,
      serviceLine,
      item,
      vendor: String(d.vendor ?? ''),
      status: 'On track',
    };
    const promised = d.promised;
    if (promised !== undefined && promised !== null && String(promised).trim() !== '') expData.promisedDate = promised;
    const delivery = d.deliveryDate;
    if (delivery !== undefined && delivery !== null && String(delivery).trim() !== '') expData.expectedDate = delivery;

    const existing = await DataRecord.findOne({
      typeKey: 'expediting_logs',
      'data.poRef': poRef,
      deletedAt: null,
    }).exec();

    let expRef: string;
    if (existing) {
      const ed = existing.data as Record<string, unknown>;
      const patch: Record<string, unknown> = {};
      if (String(ed.vendor ?? '').trim() === '') patch.vendor = expData.vendor;
      if (String(ed.item ?? '').trim() === '') patch.item = item;
      if (Object.keys(patch).length > 0) {
        await DataRecord.updateOne({ _id: existing._id }, { $set: patch }).exec();
      }
      expRef = String(existing.ref ?? '');
    } else {
      const doc = await Counter.findByIdAndUpdate(
        'expediting_logs',
        { $inc: { seq: 1 } },
        { new: true, upsert: true },
      ).exec();
      const seq = doc ? doc.seq : 1;
      const created = await DataRecord.create({
        typeKey: 'expediting_logs',
        seq,
        ref: `EXP-${String(seq).padStart(4, '0')}`,
        projectId: po.projectId ?? null,
        clientId: po.clientId ?? null,
        data: expData,
        createdBy: actor,
        updatedBy: actor,
      });
      expRef = String(created.ref ?? '');
    }

    await DataRecord.updateOne({ _id: po._id }, { $set: { 'data.expeditingRef': expRef } }).exec();
    linked += 1;
  }

  if (linked > 0) {
    logger.info(
      { linked, pos: pos.map((p) => p.ref) },
      'PO expediting links backfilled — accepted POs now point at their delivery row',
    );
  }
}

/**
 * Backfill the delivery roll-up for GRNs accepted before the hook existed.
 * The live path (syncPoRegistersFromGrn in record.service.ts) books a GRN's
 * quantity onto the PO's received % and moves the delivery tracker forward;
 * this repair recomputes the same totals per PO from every accepted GRN, so
 * a re-run settles to the same state and no-ops.
 */
async function migrateGrnDeliveryRollups(): Promise<void> {
  const grns = await DataRecord.find({
    typeKey: 'goods_receipts',
    'data.poRef': { $nin: [null, ''] },
    'data.status': { $in: ['Accepted', 'Part accepted'] },
    deletedAt: null,
  })
    .select('ref data')
    .exec();
  if (grns.length === 0) return;

  // One group per PO word the GRNs point at.
  const byPoRef = new Map<string, typeof grns>();
  for (const grn of grns) {
    const poRef = String((grn.data as Record<string, unknown>).poRef ?? '').trim();
    if (!poRef) continue;
    const group = byPoRef.get(poRef) ?? [];
    group.push(grn);
    byPoRef.set(poRef, group);
  }

  // Words that resolve to the same order — picker label, register ref,
  // series number — are merged so every receipt of one order totals into a
  // single roll-up, the way the live path matches all of its words.
  const resolved = new Map<string, string[]>();
  for (const poRef of byPoRef.keys()) resolved.set(poRef, (await resolveGrnPoAliases(poRef)).aliases);
  const wordSets: string[][] = [];
  for (const w of byPoRef.keys()) {
    const aliases = resolved.get(w) ?? [w];
    const idx = wordSets.findIndex((s) => aliases.some((a) => s.includes(a)));
    if (idx >= 0) {
      wordSets[idx] = [...new Set([...(wordSets[idx] ?? []), w])];
    } else {
      wordSets.push([w]);
    }
  }

  let rolled = 0;
  for (const words of wordSets) {
    const [first] = words;
    if (!first) continue;
    const group = words.flatMap((w) => byPoRef.get(w) ?? []);
    const total = group.reduce((sum, g) => sum + Number((g.data as Record<string, unknown>).quantity ?? 0), 0);

    // The order behind the words: its register ref, its series number, or —
    // for a GRN saved under the PO's picker label — the item text itself.
    // The returned aliases cover every word a receipt or expediting row may
    // point at.
    const { po, aliases } = await resolveGrnPoAliases(first);

    // The last GRN in on the arrival decides the arrival date and receipt
    // link: most recent receivedOn, ref as the deterministic tiebreak.
    const latest = [...group].sort((a, b) => {
      const da = new Date(String((a.data as Record<string, unknown>).receivedOn ?? '')).getTime() || 0;
      const db = new Date(String((b.data as Record<string, unknown>).receivedOn ?? '')).getTime() || 0;
      return da === db ? String(a.ref).localeCompare(String(b.ref)) : da - db;
    })[group.length - 1];
    if (!latest) continue;
    const arrival = (latest.data as Record<string, unknown>).receivedOn;

    if (po) {
      const poQty = Number((po.data as Record<string, unknown>).qty ?? 0);
      const patch: Record<string, unknown> = {
        'data.receivedPct': poQty > 0 ? Math.min(100, Math.round((total / poQty) * 100)) : 0,
      };
      const status = String((po.data as Record<string, unknown>).status ?? '');
      const IN_PROGRESS = new Set(['In production', 'Part received', 'On track', 'Delayed']);
      if (IN_PROGRESS.has(status) || status === '') {
        patch['data.status'] = poQty > 0 && total >= poQty ? 'Delivered' : 'Part received';
      }
      await DataRecord.updateOne({ _id: po._id }, { $set: patch }).exec();
    }

    const fullyReceived =
      po !== null && Number((po.data as Record<string, unknown>).qty ?? 0) > 0 && total >= Number((po.data as Record<string, unknown>).qty ?? 0);
    const expPatch: Record<string, unknown> = { 'data.grnRef': latest.ref };
    if (arrival !== undefined && arrival !== null && String(arrival).trim() !== '') expPatch['data.actualArrival'] = arrival;
    if (fullyReceived) expPatch['data.status'] = 'Delivered';
    await DataRecord.updateMany(
      {
        typeKey: 'expediting_logs',
        'data.poRef': { $in: aliases },
        'data.status': { $in: ['On track', 'Dispatched', 'Delayed'] },
        deletedAt: null,
      },
      { $set: expPatch },
    ).exec();
    rolled += 1;
  }

  if (rolled > 0) {
    logger.info({ rolled, poRefs: [...byPoRef.keys()] }, 'GRN delivery roll-up backfilled for accepted receipts');
  }
}

/**
 * Backfill the vendor payment release for GRNs that verified goods before the
 * auto-open hook existed. The live path (openVendorPaymentFromGrn in
 * record.service.ts) opens the release row + its chain on a GRN save that
 * lands 'Accepted' / 'Part accepted'; this repair covers the earlier GRNs.
 * Idempotent: the hook opens one row per GRN (guarded on data.grnRef), so a
 * GRN that already has a release is skipped, and a re-run no-ops. Each row is
 * attributed to the GRN's own creator so the approval backfill that follows
 * can open its chain.
 */
async function migrateGrnPaymentReleases(): Promise<void> {
  const grns = await DataRecord.find({
    typeKey: 'goods_receipts',
    'data.poRef': { $nin: [null, ''] },
    'data.status': { $in: ['Accepted', 'Part accepted'] },
    deletedAt: null,
  })
    .select('ref data createdBy')
    .exec();
  if (grns.length === 0) return;

  let opened = 0;
  for (const grn of grns) {
    const creator = grn.createdBy;
    if (!creator?.id) continue; // no one to attribute the chain to; leave it
    const actor = {
      id: String(creator.id),
      email: String(creator.email ?? ''),
      name: String(creator.name ?? ''),
    };
    await openVendorPaymentFromGrn(grn, actor);
    opened += 1;
  }

  if (opened > 0) {
    logger.info({ grns: opened }, 'vendor payment releases backfilled for verified GRNs');
  }
}

/**
 * The GRN-verified payment releases opened before the verification-step
 * auto-clear existed park their chain at step 1 (Procurement) waiting for
 * a human to re-sign what the receipt already signed. This repair clears
 * that one step on every pending vendor_payment_release chain and re-parks
 * at Commercial / Finance. Idempotent: the helper no-ops on a chain that
 * is not pending on the procurement step, so a re-boot settles.
 */
async function migrateGrnPaymentVerificationSteps(): Promise<void> {
  const pending = await ApprovalInstance.find({
    workflowKey: 'vendor_payment_release',
    status: 'pending',
    deletedAt: null,
  })
    .select('requestedBy requestedByEmail')
    .exec();
  let cleared = 0;
  for (const inst of pending) {
    const ok = await clearGrnVerificationStep(String(inst._id), {
      id: String(inst.requestedBy ?? ''),
      email: String(inst.requestedByEmail ?? ''),
      name: 'System seed',
    });
    if (ok) cleared += 1;
  }
  if (cleared > 0) {
    logger.info({ cleared }, 'vendor payment GRN-verification steps auto-cleared on parked chains');
  }
}

async function ensureVendorSamples(): Promise<void> {
  const existing = await DataRecord.countDocuments({
    typeKey: 'vendor_master',
    deletedAt: null,
  }).exec();
  if (existing > 0) return;

  const actor = { id: '', email: 'seed@kec.local', name: 'System seed' };
  for (const data of VENDOR_SAMPLES) {
    // Refs come from the same counter the record engine uses, so the first
    // admin edit of a sample never collides with a next create.
    const doc = await Counter.findByIdAndUpdate(
      'vendor_master',
      { $inc: { seq: 1 } },
      { new: true, upsert: true },
    ).exec();
    const seq = doc ? doc.seq : existing + 1;
    await DataRecord.create({
      typeKey: 'vendor_master',
      seq,
      ref: `VND-${String(seq).padStart(4, '0')}`,
      projectId: null,
      clientId: null,
      data,
      createdBy: actor,
      updatedBy: actor,
      isActive: true,
      deletedAt: null,
    });
  }
  logger.info({ seeded: VENDOR_SAMPLES.length }, 'vendor master starter rows seeded');
}

/**
 * One-shot data migration: the onboarding register's "Year of onboarding the
 * client" field was a fiscal-year select ("2025-26"), then a calendar date
 * ("2025-04-01"), and is now a bare 4-digit year ("2025"). Any row still
 * holding a fiscal-year string or a full date is rewritten to just the year.
 * Idempotent: a bare "2025" does not match the "digits-dash" shape, so a
 * later boot touches nothing.
 */
async function migrateOnboardingYearToBareYears(): Promise<void> {
  const rows = await DataRecord.find({
    typeKey: 'client_onboarding',
    'data.year': { $regex: '^\\d{4}-' },
    deletedAt: null,
  }).exec();
  let modified = 0;
  for (const row of rows) {
    // "2025-26" (fiscal pair) and "2025-04-01" (date) both read back as the
    // leading year; anything not starting with four digits is not touched.
    const y = String(row.data.year ?? '').slice(0, 4);
    await DataRecord.updateOne(
      { _id: row._id },
      { $set: { 'data.year': y } },
    ).exec();
    modified += 1;
  }
  if (modified > 0) {
    logger.info({ modified }, 'onboarding year values normalized to bare years');
  }
}

/**
 * Syncs every code-defined catalogue into the database.
 *
 * Runs at most once concurrently. A boot that hits two catalogue gaps in quick
 * succession shares one sync rather than racing two upsert loops.
 */
export function syncCatalogues(): Promise<void> {
  if (syncing) return syncing;

  syncing = (async () => {
    try {
      // Catalogue upserts first, in parallel. Then the approval backfill, which
      // depends on the workflow definitions having just landed, so it runs
      // after syncWorkflows and not alongside it.
      await Promise.all([
        syncNavEntries(),
        syncRoles(),
        syncWorkflows(),
        syncRecordTypes(),
        syncUserClientIds(),
        ensureVendorSamples(),
        ensureKecEmployees(),
        migrateDsrApprovedWord(),
        migrateDsrDciInFlightWords(),
        migratePoStatusWords(),
        migrateOnboardingYearToBareYears(),
        migrateDsrPrGraduation(),
        migratePoExpeditingLinks(),
      ]);

      // After the batch, not inside it: the GRN roll-up stamps the PO's
      // expediting row, and a first boot may be the one that row was created
      // on. Sequential, so the link backfill has always landed first.
      await migrateGrnDeliveryRollups();

      // Then the payment side: verified GRNs open their vendor payment
      // release rows. Before backfillMissingApprovals, so a first boot opens
      // the chain on a row it just created.
      await migrateGrnPaymentReleases();

      // Then the parked chains: GRN-verified releases that opened before the
      // verification-step auto-clear re-park at Commercial / Finance.
      await migrateGrnPaymentVerificationSteps();

      try {
        await backfillMissingApprovals();
        await backfillStuckStepOne();
        // CR-31: the KYC chain — onboarding -> org KYC -> bank details —
        // links on a normalized org-name key. The backfill stamps that key on
        // every existing row and opens any missing org / bank file, so files
        // created before the auto-create hooks (or typed by hand under a
        // different spelling) still connect. Never blocks boot: log and go on.
        await backfillKycLinks({ id: '', email: 'seed@kec.local', name: 'System seed' });
      } catch (err) {
        logger.warn({ err }, 'approval backfill failed');
      }
    } catch (err) {
      logger.warn({ err }, 'catalogue sync failed');
    } finally {
      syncing = null;
    }
  })();

  return syncing;
}

async function syncNavEntries(): Promise<void> {
  let upserted = 0;

  for (const entry of NAV_SEED) {
    const res = await NavEntry.findOneAndUpdate(
      { path: entry.path },
      { $set: { ...entry, isActive: true } },
      { upsert: true, new: true },
    ).exec();
    upserted += res ? 1 : 0;
  }

  // Prune pass. Upserts above only add-or-refresh entries in NAV_SEED; they
  // never delete. A register that was removed from the seed (e.g. migrated to
  // the CRM) would otherwise linger in the DB and keep showing in every
  // sidebar. Register paths are fully code-owned — the admin UI cannot add a
  // new /registers/* entry by hand the way it can add a custom module — so any
  // active /registers/* path missing from NAV_SEED is stale and gets disabled,
  // not hard-deleted. Deactivate, not delete: a DataRecord row still points
  // at the register, and a hard delete would orphan admin audit references.
  const seededRegisterPaths = new Set(
    NAV_SEED.filter((e) => e.path.startsWith('/registers/')).map((e) => e.path),
  );
  const orphaned = await NavEntry.find({
    path: { $regex: '^/registers/' },
    isActive: true,
  }).exec();

  let pruned = 0;
  for (const entry of orphaned) {
    if (seededRegisterPaths.has(entry.path)) continue;
    entry.isActive = false;
    await entry.save();
    pruned += 1;
  }

  // Obsolete alias rows. The "Project planner" sidebar row pointed at the
  // same screen as "Planning and tasks" (/epc/planning), so it was a
  // duplicate. It lived in the DB, not the seed, so the register prune
  // above never saw it; deactivate it on boot. Deactivate, not delete —
  // the /epc/project-planner redirect page still serves any old deep link.
  // "Equipment Req" shipped first as a query alias of DSR Requirements
  // (/epc/dsr-prs?tab=equipment), then briefly as a shortcut onto the Indent
  // Desk's PR tab (/epc/boq-indent?lens=execution&tab=pr&eq=1); it is now
  // its own screen (/epc/equipment-req, back in the seed), so both former
  // Equipment-Req rows are duplicates to retire.
  const OBSOLETE_NAV_PATHS = [
    '/epc/project-planner',
    '/epc/dsr-prs?tab=equipment',
    '/epc/boq-indent?lens=execution&tab=pr&eq=1',
  ];
  const stale = await NavEntry.find({
    path: { $in: OBSOLETE_NAV_PATHS },
    isActive: true,
  }).exec();
  for (const entry of stale) {
    entry.isActive = false;
    await entry.save();
    pruned += 1;
  }

  logger.info({ upserted, pruned }, 'nav entries synced');
}

async function syncRoles(): Promise<void> {
  let upserted = 0;

  for (const seed of ROLES) {
    const res = await Role.findOneAndUpdate(
      { name: seed.name },
      {
        $set: {
          label: seed.label,
          description: seed.description,
          permissions: seed.permissions,
          projectScopeAll: seed.projectScopeAll,
          approvalLimit: seed.approvalLimit,
          isSystem: true,
        },
        $setOnInsert: { name: seed.name },
      },
      { upsert: true, new: true },
    ).exec();
    upserted += res ? 1 : 0;
  }

  logger.info({ count: upserted }, 'roles synced');
}

async function syncWorkflows(): Promise<void> {
  let upserted = 0;

  for (const seed of WORKFLOW_SEED) {
    // A chain a superadmin has edited is `customized: true`. The seed is the
    // starting point, not the source of truth: once a human rewrites a chain,
    // the boot sync must not clobber it. Leave customized workflows alone.
    const existing = await Workflow.findOne({ key: seed.key }).exec();
    if (existing?.customized) continue;

    const res = await Workflow.findOneAndUpdate(
      { key: seed.key },
      {
        $set: {
          label: seed.label,
          description: seed.description,
          entity: seed.entity,
          steps: seed.steps,
          isActive: true,
          deletedAt: null,
        },
        $setOnInsert: { key: seed.key },
      },
      { upsert: true, new: true },
    ).exec();
    upserted += res ? 1 : 0;
  }

  logger.info({ count: upserted }, 'workflows synced');
}

async function syncRecordTypes(): Promise<void> {
  let upserted = 0;

  for (const seed of RECORD_TYPE_SEED) {
    const res = await RecordType.findOneAndUpdate(
      { key: seed.key },
      {
        $set: {
          label: seed.label,
          description: seed.description,
          permissionModule: seed.permissionModule,
          suite: seed.suite,
          icon: seed.icon,
          refPrefix: seed.refPrefix,
          titleField: seed.titleField,
          fields: seed.fields,
          isSystem: true,
          isActive: true,
          deletedAt: null,
        },
        $setOnInsert: { key: seed.key },
      },
      { upsert: true, new: true },
    ).exec();
    upserted += res ? 1 : 0;
  }

  logger.info({ count: upserted }, 'record types synced');
}

/**
 * Backfills clientIds on users who have projectIds but no clientIds.
 * Without this, a user created before the client-derivation logic landed
 * shows an empty sidebar because the nav controller has no client to read
 * services from. Safe to run every boot: only fills the gap, never overwrites
 * a user who already has explicit clientIds.
 */
async function syncUserClientIds(): Promise<void> {
  const stale = await User.find({
    clientIds: { $size: 0 },
    deletedAt: null,
  }).exec();

  let fixed = 0;
  for (const user of stale) {
    if (user.projectIds.length === 0) continue;
    const projects = await Project.find({ _id: { $in: user.projectIds } }).select('clientId').exec();
    if (projects.length === 0) continue;
    const ids = [...new Set(projects.map((p) => p.clientId))];
    user.clientIds = ids as unknown as typeof user.clientIds;
    await user.save();
    fixed += 1;
  }

  if (fixed) logger.info({ fixed }, 'user clientIds backfilled');
}
