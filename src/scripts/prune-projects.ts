import { connectMongo, disconnectMongo } from '../core/db/index.js';
import { logger } from '../core/logger/index.js';
import { Project } from '../modules/project/project.model.js';
import { ProjectTeam } from '../modules/project/project-team.model.js';

/**
 * Prune the project portfolio down to a keep-list.
 *
 * Soft-deletes every master project (and its stage children, and the team
 * memberships that point at them) whose name is NOT on the keep-list.
 * Soft delete, matching the app's pattern: the rows stay in Mongo with a
 * deletedAt stamp and every screen's `deletedAt: null` filter hides them.
 * Nothing here is a hard delete, so a mis-prune is undoable with
 * `Project.updateMany({ _id: ... }, { deletedAt: null })`.
 *
 * Usage:
 *   tsx src/scripts/prune-projects.ts --dry-run      # default, print only
 *   tsx src/scripts/prune-projects.ts --execute       # actually delete
 *
 * The keep-list matches on the master's name, case-insensitive substring:
 *   - "4.8 TPD"  -> the 4.8 TPD CBG plant
 *   - "7.2 TPD"  -> the BIO CBG 7.2 Tpd plant
 */

const KEEP_NAMES = ['4.8 TPD', '7.2 TPD'];

const dryRun = !process.argv.includes('--execute');

async function main(): Promise<void> {
  await connectMongo();

  const masters = await Project.find({ kind: 'master', deletedAt: null }).exec();
  logger.info({ masters: masters.length }, 'prune-projects: live masters found');

  const keep: string[] = [];
  const drop: string[] = [];
  for (const m of masters) {
    const name = m.name.toLowerCase();
    const isKeep = KEEP_NAMES.some((k) => name.includes(k.toLowerCase()));
    (isKeep ? keep : drop).push(`${m.name} (${m.code}, ${m.capacityTpd} TPD)`);
  }

  logger.info({ keep, drop }, 'prune-projects: keep/drop split');

  if (dryRun) {
    logger.info({}, 'prune-projects: DRY RUN — re-run with --execute to apply');
    await disconnectMongo();
    return;
  }

  const dropIds = masters
    .filter((m) => !KEEP_NAMES.some((k) => m.name.toLowerCase().includes(k.toLowerCase())))
    .map((m) => m._id);

  if (dropIds.length === 0) {
    logger.info({}, 'prune-projects: nothing to delete');
    await disconnectMongo();
    return;
  }

  const now = new Date();
  // Masters, then their stage children, then the team memberships that
  // referenced the dropped masters. All soft deletes.
  const mastersRes = await Project.updateMany(
    { _id: { $in: dropIds }, deletedAt: null },
    { $set: { deletedAt: now } },
  ).exec();
  const childrenRes = await Project.updateMany(
    { parentProjectId: { $in: dropIds }, deletedAt: null },
    { $set: { deletedAt: now } },
  ).exec();
  const teamRes = await ProjectTeam.updateMany(
    { projectId: { $in: dropIds }, deletedAt: null },
    { $set: { deletedAt: now } },
  ).exec();

  logger.info(
    {
      masters: mastersRes.modifiedCount,
      stages: childrenRes.modifiedCount,
      memberships: teamRes.modifiedCount,
    },
    'prune-projects: applied',
  );
  await disconnectMongo();
}

main().catch((err) => {
  logger.error({ err }, 'prune-projects failed');
  process.exit(1);
});
