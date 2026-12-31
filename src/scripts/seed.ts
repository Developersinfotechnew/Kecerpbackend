import bcrypt from 'bcryptjs';
import { Types } from 'mongoose';

import { env } from '../config/env.js';
import { connectMongo, disconnectMongo } from '../core/db/index.js';
import { logger } from '../core/logger/index.js';
import { Client, NavEntry, RefreshToken, Role, User } from '../modules/admin/index.js';
import { NAV_SEED } from '../modules/admin/nav.seed.js';
import { ROLES } from '../modules/admin/role.seed.js';
import { Workflow } from '../modules/workflow/workflow.model.js';
import { WORKFLOW_SEED } from '../modules/workflow/workflow.seed.js';
import { Project, STAGES, type Stage } from '../modules/project/project.model.js';
import { RecordType } from '../modules/records/record-type.model.js';
import { Counter, DataRecord } from '../modules/records/record.model.js';
import { RECORD_TYPE_SEED, RECORD_SAMPLE_SEED } from '../modules/records/record.seed.js';

/**
 * Seeds the identity core: roles, one demo client, projects, nav entries and
 * workflow definitions, plus demo users when SEED_DEMO_USERS=1.
 *
 * Idempotent by design. Running it twice must not create duplicates or reset
 * a password the operator has since changed. Pass `--reset` to force a full
 * rebuild of the seeded collections.
 *
 * Roles, client, projects, nav and workflows always seed: the app cannot boot
 * without them. Demo users are opt-in, so a production run never plants
 * accounts with a known password.
 */

const DEMO_PASSWORD = 'Passw0rd!';

// Filled by seedRoles and seedProjects, read by seedUsers. Module scope on
// purpose: seedUsers needs both and receives neither as a parameter.
const rolesByName = new Map<string, string>();
const projectIdByCode = new Map<string, string>();

interface ProjectSeed {
  code: string;
  name: string;
  location: string;
  capacityTpd: number;
  technology: string;
  pm: string;
  contractValue: number;
  budget: number;
  committed: number;
  actual: number;
  eac: number;
  billed: number;
  collected: number;
  progress: number;
  scheduleDays: number;
  spi: number;
  cpi: number;
  openActions: number;
  startDate: string;
  endDate: string;
  status: 'planning' | 'active' | 'onhold' | 'completed' | 'closed';
}

/**
 * Financial figures are in lakhs, matching the client's reporting convention.
 * They are seeded so the portfolio and dashboard screens open with real numbers
 * rather than a wall of zeros before the costing module is populated.
 */
/** Stage suffixes appended to a master code. Must match the service's map. */
const STAGE_SUFFIX: Record<Stage, string> = {
  pmc: '-PMC',
  epc: '-EPC',
  eptp: '-EPTP',
  om: '-OM',
};

/** Phase budget share of the master envelope. Must match the service's map. */
const STAGE_BUDGET_SHARE: Record<Stage, number> = {
  pmc: 0.05,
  eptp: 0.05,
  epc: 0.7,
  om: 0.1,
};

const PROJECTS: ProjectSeed[] = [
  {
    code: 'LKO', name: 'Lucknow Plant', location: 'Bakshi Ka Talab, Lucknow (UP)',
    capacityTpd: 120, technology: 'Bio-CNG', pm: 'Rakesh Verma',
    contractValue: 1840, budget: 1495, committed: 1122, actual: 964, eac: 1554,
    billed: 1104, collected: 862, progress: 62, scheduleDays: 9, spi: 0.89, cpi: 0.96,
    openActions: 14, startDate: '2026-02-12', endDate: '2027-02-28', status: 'active',
  },
  {
    code: 'KNP', name: 'Kanpur Plant', location: 'Rooma Industrial Area, Kanpur (UP)',
    capacityTpd: 150, technology: 'Bio-CNG', pm: 'Sunita Rao',
    contractValue: 2260, budget: 1880, committed: 742, actual: 585, eac: 1862,
    billed: 678, collected: 452, progress: 34, scheduleDays: 0, spi: 1.02, cpi: 1.01,
    openActions: 9, startDate: '2026-05-04', endDate: '2027-06-30', status: 'active',
  },
  {
    code: 'JPR', name: 'Jaipur Plant', location: 'Chomu, Jaipur (RJ)',
    capacityTpd: 90, technology: 'Bio-CNG', pm: 'Imran Qureshi',
    contractValue: 1420, budget: 1180, committed: 1096, actual: 1042, eac: 1298,
    billed: 988, collected: 604, progress: 78, scheduleDays: 21, spi: 0.82, cpi: 0.91,
    openActions: 18, startDate: '2025-11-18', endDate: '2026-12-15', status: 'active',
  },
  {
    code: 'IDR', name: 'Indore Plant', location: 'Sanwer Road, Indore (MP)',
    capacityTpd: 130, technology: 'Bio-CNG', pm: 'Deepak Nair',
    contractValue: 2050, budget: 1680, committed: 214, actual: 96, eac: 1690,
    billed: 184, collected: 0, progress: 8, scheduleDays: 0, spi: 1.0, cpi: 1.0,
    openActions: 4, startDate: '2026-08-01', endDate: '2027-10-31', status: 'planning',
  },
  {
    code: 'NGP', name: 'Nagpur Plant', location: 'Butibori MIDC, Nagpur (MH)',
    capacityTpd: 80, technology: 'Bio-CNG', pm: 'Sunita Rao',
    contractValue: 1180, budget: 1042, committed: 1042, actual: 1038, eac: 1042,
    billed: 1180, collected: 1146, progress: 100, scheduleDays: 0, spi: 1.0, cpi: 1.0,
    openActions: 0, startDate: '2025-03-10', endDate: '2026-05-20', status: 'completed',
  },
];

interface UserSeed {
  email: string;
  name: string;
  role: string;
  projects: 'all' | string[];
  /** Phone the OTP is also delivered to (dual-channel reset). */
  phone: string;
}

const USERS: UserSeed[] = [
  { email: 'admin@kec.in', name: 'KEC Administrator', role: 'superadmin', projects: 'all', phone: '+919876500001' },
  { email: 'ceo@kec.in', name: 'KEC Chief Executive', role: 'ceo', projects: 'all', phone: '+919876500002' },
  { email: 'director@kec.in', name: 'PMC Project Director', role: 'pmcdirector', projects: ['LKO', 'IDR'], phone: '+919876500003' },
  { email: 'pm@kec.in', name: 'Rakesh Verma', role: 'projectmanager', projects: ['LKO', 'IDR'], phone: '+919876500004' },
  { email: 'site@kec.in', name: 'Imran Qureshi', role: 'siteengineer', projects: ['LKO'], phone: '+919876500005' },
  { email: 'procurement@kec.in', name: 'Neha Sharma', role: 'procurement', projects: ['LKO', 'KNP', 'JPR'], phone: '+919876500006' },
  { email: 'stores@kec.in', name: 'Devendra Yadav', role: 'storekeeper', projects: ['LKO'], phone: '+919876500007' },
  { email: 'finance@kec.in', name: 'Priya Menon', role: 'commercialfinance', projects: 'all', phone: '+919876500008' },
  { email: 'compliance@kec.in', name: 'Anand Pillai', role: 'compliance', projects: 'all', phone: '+919876500009' },
  { email: 'hr@kec.in', name: 'Kavita Deshmukh', role: 'hr', projects: 'all', phone: '+919876500010' },
  { email: 'backoffice@kec.in', name: 'Sunita Rao', role: 'backoffice', projects: 'all', phone: '+919876500011' },
  { email: 'developer@kec.in', name: 'Developers Infotech', role: 'developer', projects: 'all', phone: '+919876500012' },
];

async function main(): Promise<void> {
  const reset = process.argv.includes('--reset');

  await connectMongo();

  if (reset) {
    logger.warn('reset requested, dropping seeded collections');
    await Promise.all([
      User.deleteMany({}),
      Role.deleteMany({}),
      Client.deleteMany({}),
      Project.deleteMany({}),
      NavEntry.deleteMany({}),
      Workflow.deleteMany({}),
      RefreshToken.deleteMany({}),
      RecordType.deleteMany({}),
      DataRecord.deleteMany({}),
      Counter.deleteMany({}),
    ]);
  }

  // Order matters. Users reference roles and projects, so those come first.
  await seedRoles();
  const clientId = await seedClient();
  await seedProjects(clientId);

  if (env.seedDemoUsers) {
    await seedUsers(clientId);
    // Run after users: managers are users, and projects must already exist
    // for their projectIds to resolve.
    await seedManagers();
  } else {
    logger.warn('SEED_DEMO_USERS is not 1, skipping demo users');
  }

  await seedNav();
  await seedWorkflows();
  await seedRecordTypes();
  await seedSampleRecords();

  logger.info('seed complete');
}

async function seedRoles(): Promise<void> {
  for (const seed of ROLES) {
    const role = await Role.findOneAndUpdate(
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

    rolesByName.set(seed.name, String(role._id));
  }
  logger.info({ count: ROLES.length }, 'roles seeded');
}

async function seedClient(): Promise<string> {
  const client = await Client.findOneAndUpdate(
    { code: 'KEC' },
    {
      $set: {
        name: 'KEC Agritech — Own SPV',
        plant: 'Kanpur Plant · Bio-CNG 150 TPD',
        services: ['backoffice', 'epc', 'pmc', 'eptp', 'om'],
        contactName: 'Authorized Signatory',
        contactEmail: 'ops@kec.in',
        contactPhone: '',
      },
      $setOnInsert: { code: 'KEC' },
    },
    { upsert: true, new: true },
  ).exec();

  logger.info({ clientId: String(client._id) }, 'client seeded');
  return String(client._id);
}

async function seedProjects(clientId: string): Promise<void> {
  for (const p of PROJECTS) {
    const project = await Project.findOneAndUpdate(
      { code: p.code },
      {
        $set: {
          name: p.name,
          location: p.location,
          capacityTpd: p.capacityTpd,
          technology: p.technology,
          pm: p.pm,
          clientId,
          contractValue: p.contractValue,
          budget: p.budget,
          committed: p.committed,
          actual: p.actual,
          eac: p.eac,
          billed: p.billed,
          collected: p.collected,
          progress: p.progress,
          scheduleDays: p.scheduleDays,
          spi: p.spi,
          cpi: p.cpi,
          openActions: p.openActions,
          startDate: new Date(p.startDate),
          endDate: new Date(p.endDate),
          status: p.status,
          kind: 'master',
          stage: null,
          parentProjectId: null,
          enabledStages: [...STAGES],
        },
        $setOnInsert: { code: p.code },
      },
      { upsert: true, new: true },
    ).exec();

    projectIdByCode.set(p.code, String(project._id));

    await seedStages(clientId, project);
  }
  logger.info({ count: PROJECTS.length }, 'projects seeded');
}

/**
 * Creates the four delivery stages for one master.
 *
 * Stage figures are derived from the master so a seeded plant opens with a
 * coherent fan-out: four stages whose contract values sum to the plant's
 * envelope, and whose progress reflects how far that phase has run.
 */
async function seedStages(
  clientId: string,
  master: {
    _id: Types.ObjectId;
    code: string;
    name: string;
    location: string;
    technology: string;
    pm: string;
    capacityTpd: number;
    contractValue: number;
    progress: number;
    startDate: Date | null;
    endDate: Date | null;
    status: string;
  },
): Promise<void> {
  const stageIds: Types.ObjectId[] = [];

  for (const stage of STAGES) {
    const value = Math.round(master.contractValue * STAGE_BUDGET_SHARE[stage]);

    // A stage that starts later shows less progress. EPC runs the plant, so it
    // leads; O&M picks up near handover.
    let phaseProgress: number;
    if (master.status === 'completed') {
      phaseProgress = 100;
    } else if (master.status === 'planning') {
      phaseProgress = stage === 'pmc' || stage === 'eptp' ? 5 : 0;
    } else if (stage === 'epc') {
      phaseProgress = master.progress;
    } else {
      phaseProgress = Math.max(0, master.progress - (stage === 'om' ? 40 : 15));
    }

    const doc = await Project.findOneAndUpdate(
      { code: `${master.code}${STAGE_SUFFIX[stage]}` },
      {
        $set: {
          name: `${master.name} · ${stage.toUpperCase()}`,
          location: master.location,
          technology: master.technology,
          pm: master.pm,
          clientId,
          capacityTpd: master.capacityTpd,
          contractValue: value,
          budget: value,
          committed: 0,
          actual: 0,
          eac: value,
          billed: 0,
          collected: 0,
          progress: Math.min(100, Math.max(0, Math.round(phaseProgress))),
          scheduleDays: 0,
          spi: 1,
          cpi: 1,
          openActions: 0,
          startDate: master.startDate,
          endDate: master.endDate,
          status: master.status,
          kind: 'stage',
          stage,
          parentProjectId: master._id,
          stages: [],
          enabledStages: [...STAGES],
          deletedAt: null,
        },
        $setOnInsert: { code: `${master.code}${STAGE_SUFFIX[stage]}` },
      },
      { upsert: true, new: true },
    ).exec();

    stageIds.push(doc._id);
  }

  await Project.updateOne({ _id: master._id }, { $set: { stages: stageIds } }).exec();
}

async function seedUsers(clientId: string): Promise<void> {
  const passwordHash = await bcrypt.hash(DEMO_PASSWORD, env.bcryptRounds);

  for (const seed of USERS) {
    const roleId = rolesByName.get(seed.role);
    if (!roleId) {
      throw new Error(`Role not found for seed user ${seed.email}: ${seed.role}`);
    }

    const role = await Role.findById(roleId).exec();
    if (!role) {
      throw new Error(`Role document missing: ${seed.role}`);
    }

    const projectIds =
      seed.projects === 'all'
        ? [...projectIdByCode.values()]
        : seed.projects.map((code) => {
            const id = projectIdByCode.get(code);
            if (!id) throw new Error(`Unknown project code in seed: ${code}`);
            return id;
          });

    await User.findOneAndUpdate(
      { email: seed.email },
      {
        $set: {
          name: seed.name,
          roleId: role._id,
          roleName: role.name,
          permissions: role.permissions,
          projectScopeAll: role.projectScopeAll,
          projectIds,
          clientIds: [clientId],
          phone: seed.phone,
          isActive: true,
          deletedAt: null,
          // Seeded users are pre-approved. The approval gate protects users
          // created through the admin UI, not the bootstrap seed itself.
          approvalStatus: 'approved',
        },
        // Never overwrite an existing password hash on a re-run.
        $setOnInsert: { passwordHash },
      },
      { upsert: true, new: true },
    ).exec();
  }

  logger.info({ count: USERS.length }, 'users seeded');
}

/**
 * Links each master project to a real user as its manager.
 *
 * A project's `pm` is a display name read off a user, not free text, so the
 * seed must attach the reference or the name goes blank on the next read. Each
 * master is given the projectmanager who is scoped to it, which mirrors how an
 * admin would assign one in the UI.
 *
 * Stages inherit the same manager, since a phase of a plant is run by the
 * plant's manager rather than by someone else.
 */
async function seedManagers(): Promise<void> {
  const pmUsers = await User.find(
    { roleName: 'projectmanager', isActive: true, deletedAt: null },
    '_id projectIds',
  ).exec();

  // A user's projectIds are master ids, but the seed only trusts them if the
  // master still exists. Anything dangling is dropped rather than linked.
  const masterIds = new Set(
    (
      await Project.find({ kind: 'master', deletedAt: null }).select('_id').exec()
    ).map((p) => String(p._id)),
  );

  for (const user of pmUsers) {
    const owned = user.projectIds.filter((pid) => masterIds.has(String(pid)));
    if (owned.length === 0) continue;

    await Project.updateMany({ _id: { $in: owned }, deletedAt: null }, {
      $set: { managerId: user._id, pm: user.name },
    }).exec();

    // Phases follow their plant's manager, so a rename of the manager shows up
    // on every stage rather than only on the master row.
    await Project.updateMany(
      { parentProjectId: { $in: owned }, deletedAt: null },
      { $set: { managerId: user._id, pm: user.name } },
    ).exec();

    logger.info({ projects: owned.map(String), manager: user.name }, 'managers linked');
  }
}

async function seedNav(): Promise<void> {
  for (const entry of NAV_SEED) {
    await NavEntry.findOneAndUpdate(
      { path: entry.path },
      { $set: { ...entry, isActive: true } },
      { upsert: true },
    ).exec();
  }
  // CR-31 move: the Client KYC trio left the PMC suite for General. The
  // seed upserts the new /backoffice/* paths but cannot delete rows keyed by
  // the old /pmc/* paths, so deactivate them here — the routes no longer
  // exist and the entries would dead-link in every sidebar.
  await NavEntry.updateMany(
    { path: { $in: ['/pmc/onboarding', '/pmc/org-kyc', '/pmc/bank-details'] } },
    { $set: { isActive: false } },
  ).exec();
  logger.info({ count: NAV_SEED.length }, 'nav entries seeded');
}

async function seedWorkflows(): Promise<void> {
  for (const seed of WORKFLOW_SEED) {
    await Workflow.findOneAndUpdate(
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
      { upsert: true },
    ).exec();
  }
  logger.info({ count: WORKFLOW_SEED.length }, 'workflows seeded');
}

/**
 * Seeds the record types themselves, then their starter rows.
 *
 * Types are upserted by key and never deleted on re-run: an operator who added
 * fields through the admin UI keeps them, because `$set` replaces only the
 * keys it names. Sample rows are inserted only when the type has no rows yet,
 * so a re-run never duplicates the register.
 */
async function seedRecordTypes(): Promise<void> {
  for (const seed of RECORD_TYPE_SEED) {
    await RecordType.findOneAndUpdate(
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
      { upsert: true },
    ).exec();
  }
  logger.info({ count: RECORD_TYPE_SEED.length }, 'record types seeded');
}

async function seedSampleRecords(): Promise<void> {
  let inserted = 0;

  for (const sample of RECORD_SAMPLE_SEED) {
    const existing = await DataRecord.countDocuments({ typeKey: sample.typeKey }).exec();
    if (existing > 0) continue;

    const type = await RecordType.findOne({ key: sample.typeKey }).exec();
    if (!type) continue;

    const projectId =
      sample.projectCode === null ? null : (projectIdByCode.get(sample.projectCode) ?? null);

    // Normalise date and numeric fields from the seed the same way the API does.
    const data: Record<string, unknown> = {};
    for (const field of type.fields) {
      const raw = sample.data[field.key];
      if (field.type === 'date') {
        data[field.key] = raw ? new Date(String(raw)) : '';
      } else if (field.type === 'currency' || field.type === 'number' || field.type === 'percent') {
        data[field.key] = Number(raw ?? 0);
      } else {
        data[field.key] = raw ?? '';
      }
    }

    const seqDoc = await Counter.findByIdAndUpdate(
      sample.typeKey,
      { $inc: { seq: 1 } },
      { new: true, upsert: true },
    ).exec();

    await DataRecord.create({
      typeKey: sample.typeKey,
      seq: seqDoc.seq,
      ref: `${type.refPrefix}-${String(seqDoc.seq).padStart(4, '0')}`,
      projectId,
      clientId: null,
      data,
      createdBy: { id: '', email: 'seed@kec.in', name: 'Seed' },
      updatedBy: { id: '', email: 'seed@kec.in', name: 'Seed' },
    });

    inserted += 1;
  }

  logger.info({ inserted }, 'sample records seeded');
}

main()
  .then(() => disconnectMongo())
  .then(() => process.exit(0))
  .catch((err: unknown) => {
    logger.fatal({ err }, 'seed failed');
    process.exit(1);
  });
