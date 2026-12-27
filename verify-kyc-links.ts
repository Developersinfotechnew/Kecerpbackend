/**
 * One-shot verification of the KYC link chain (CR-31 orgNameKey work).
 *
 * Runs against the dev DB through the real service functions:
 *   1. create an onboarding row  -> org + bank rows auto-created, same key
 *   2. run backfillKycLinks      -> idempotent, no duplicates
 *   3. tamper the org link      -> backfill repairs it
 *   4. rename onboarding org    -> same normalized key, no duplicate rows
 * Then deletes its own test rows. Run once:  npx tsx verify-kyc-links.ts
 */
import 'dotenv/config';

import { connectMongo, disconnectMongo } from './src/core/db/mongo.js';
import { RecordType } from './src/modules/records/record-type.model.js';
import { DataRecord, type IRecord } from './src/modules/records/record.model.js';
import {
  createRecord,
  updateRecord,
  backfillKycLinks,
} from './src/modules/records/record.service.js';

const ACTOR = { id: '', email: 'verify@kec.local', name: 'Verify e2e' };

const CLIENT = '__verify E2E client__';
const ORG_A = '__VerifyOrg 7.2 TPD E2E__';
const ORG_B = '__VERIFYORG 7.2 TPD E2E'; // different case/spacing, same key
const KEY = 'verifyorg72tpde2e';

let failures = 0;
function check(name: string, cond: boolean, detail?: string): void {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
  if (!cond) failures += 1;
}

async function findRef(typeKey: string, predicate: (r: IRecord) => boolean): Promise<IRecord | null> {
  const rows = await DataRecord.find({ typeKey, deletedAt: null }).exec();
  return rows.find(predicate) ?? null;
}

async function count(typeKey: string, predicate: (r: IRecord) => boolean): Promise<number> {
  const rows = await DataRecord.find({ typeKey, deletedAt: null }).exec();
  return rows.filter(predicate).length;
}

async function main(): Promise<void> {
  await connectMongo();

  const onbType = await RecordType.findOne({ key: 'client_onboarding', deletedAt: null }).exec();
  const orgType = await RecordType.findOne({ key: 'client_org_kyc', deletedAt: null }).exec();
  const bankType = await RecordType.findOne({ key: 'client_bank_kyc', deletedAt: null }).exec();
  check('catalogue has all three KYC registers', Boolean(onbType && orgType && bankType));
  if (!onbType || !orgType || !bankType) throw new Error('catalogue incomplete');

  const isMine = (r: IRecord) => String((r.data as Record<string, unknown>).clientName ?? '') === CLIENT
    || String((r.data as Record<string, unknown>).orgName ?? '') === ORG_A
    || String((r.data as Record<string, unknown>).orgName ?? '') === ORG_B
    || String((r.data as Record<string, unknown>).linkedOnboarding ?? '') === CLIENT;

  // Pre-cleanup: a previous aborted run may have left test rows behind.
  for (const typeKey of ['client_onboarding', 'client_org_kyc', 'client_bank_kyc']) {
    const stale = (await DataRecord.find({ typeKey, deletedAt: null }).exec()).filter(isMine);
    if (stale.length > 0) {
      await DataRecord.deleteMany({ _id: { $in: stale.map((r) => r._id) } }).exec();
      console.log(`pre-cleanup: removed ${stale.length} stale ${typeKey} row(s)`);
    }
  }

  // 1. Create onboarding -> auto-create org + bank.
  const onb = await createRecord(
    onbType,
    {
      data: {
        fileCode: 'V9001',
        year: '2026-01-15',
        clientName: CLIENT,
        orgName: ORG_A,
        entityCategory: 'Sole Proprietor',
        introducedBy: 'K. Srinivasan',
        indPanStatus: 'Not attached',
        indAddrStatus: 'Not attached',
        indPhotoStatus: 'Not attached',
      },
    },
    ACTOR as never,
  );
  check('onboarding row created', onb.ref !== '', onb.ref);
  check('onboarding.orgNameKey stamped', (onb.data as Record<string, unknown>).orgNameKey === KEY,
    String((onb.data as Record<string, unknown>).orgNameKey));

  const org = await findRef('client_org_kyc', (r) =>
    String((r.data as Record<string, unknown>).orgNameKey ?? '') === KEY);
  check('org row auto-created with same key', Boolean(org), org?.ref);
  check('org row linkedOnboarding = client name',
    org ? String((org.data as Record<string, unknown>).linkedOnboarding ?? '') === CLIENT : false,
    org ? String((org.data as Record<string, unknown>).linkedOnboarding ?? '') : 'no org row');

  const bank = await findRef('client_bank_kyc', (r) =>
    String((r.data as Record<string, unknown>).orgNameKey ?? '') === KEY);
  check('bank row auto-created with same key', Boolean(bank), bank?.ref);
  check('bank row linkedOnboarding = client name',
    bank ? String((bank.data as Record<string, unknown>).linkedOnboarding ?? '') === CLIENT : false,
    bank ? String((bank.data as Record<string, unknown>).linkedOnboarding ?? '') : 'no bank row');

  const myRows: IRecord[] = [onb, ...(org ? [org] : []), ...(bank ? [bank] : [])];

  // 2. Backfill is idempotent: row counts for the three registers unchanged.
  const beforeCounts = await Promise.all(
    ['client_onboarding', 'client_org_kyc', 'client_bank_kyc'].map(
      (k) => DataRecord.countDocuments({ typeKey: k, deletedAt: null }),
    ),
  );
  await backfillKycLinks(ACTOR as never);
  const afterCounts = await Promise.all(
    ['client_onboarding', 'client_org_kyc', 'client_bank_kyc'].map(
      (k) => DataRecord.countDocuments({ typeKey: k, deletedAt: null }),
    ),
  );
  check('backfill idempotent (no new rows)',
    beforeCounts.every((n, i) => n === afterCounts[i]),
    `before=[${beforeCounts}] after=[${afterCounts}]`);

  // 3. Tamper the org link; backfill repairs it.
  if (org) {
    (org.data as Record<string, unknown>).linkedOnboarding = '__stale link__';
    org.markModified('data');
    await org.save();
    await backfillKycLinks(ACTOR as never);
    const re = await DataRecord.findById(org._id).exec();
    check('backfill repairs stale org link',
      re ? String((re.data as Record<string, unknown>).linkedOnboarding ?? '') === CLIENT : false,
      re ? String((re.data as Record<string, unknown>).linkedOnboarding ?? '') : 'row gone');
  }

  // 4. Rename onboarding org (same normalized key): no duplicate rows, key kept.
  await updateRecord(
    onbType,
    onb,
    { data: { orgName: ORG_B } },
    ACTOR as never,
  );
  check('updated onboarding.orgName still normalizes to same key',
    (onb.data as Record<string, unknown>).orgNameKey === KEY,
    `${String(onb.data as string)} key=${String((onb.data as Record<string, unknown>).orgNameKey)}`);
  check('no duplicate org rows after rename',
    (await count('client_org_kyc', isMine)) === 1,
    `mine=${await count('client_org_kyc', isMine)}`);
  check('no duplicate bank rows after rename',
    (await count('client_bank_kyc', isMine)) === 1,
    `mine=${await count('client_bank_kyc', isMine)}`);

  // Cleanup: remove this run's test rows, matched by the test key — not by
  // the ids the chain returned — so a row the backfill opened mid-run cannot
  // be left behind.
  const del = await DataRecord.deleteMany({
    typeKey: { $in: ['client_onboarding', 'client_org_kyc', 'client_bank_kyc'] },
    'data.orgNameKey': KEY,
    deletedAt: null,
  }).exec();
  void myRows;
  console.log(`\ncleanup: deleted ${del.deletedCount} test row(s)`);

  await disconnectMongo();
  console.log(failures === 0 ? '\nALL CHECKS PASSED' : `\n${failures} CHECK(S) FAILED`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error('verify-kyc-links failed:', err);
  process.exit(1);
});
