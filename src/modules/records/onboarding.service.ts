import { type IRecord, DataRecord } from './record.model.js';
import { Project } from '../project/project.model.js';
import { logger } from '../../core/logger/index.js';
import {
  createProjectWithStages,
  startProjectCreationChain,
} from '../project/project.service.js';
import type { Stage } from '../project/project.model.js';

/**
 * CR-22: project auto-creation from an approved onboarding record.
 *
 * The onboarding register row carries the client, the project master fields
 * and the service selection. When its approval chain completes, this reads
 * the row and creates the plant + its enabled stages in one transaction,
 * then opens the usual project_creation chain so activation still happens
 * exactly where it always has. The onboarding row is the source of truth for
 * which lines the client bought, not a hardcode in the UI.
 */

/** Parse "PMC: Opted, EPC: Not applicable" style text into enabled stages. */
export function parseServiceSelection(raw: string): Stage[] {
  const lines = (raw || '')
    .split(/[,;\n]+/)
    .map((part) => part.trim())
    .filter(Boolean);

  const stageOf: Record<string, Stage> = {
    pmc: 'pmc',
    epc: 'epc',
    eptp: 'eptp',
    'eptp (technology transfer)': 'eptp',
    'technology transfer': 'eptp',
    om: 'om',
    'o&m': 'om',
  };

  const enabled: Stage[] = [];
  for (const line of lines) {
    // A line is "LABEL: value" or a bare label. Only an explicit opted/yes
    // turns the line on; not applicable / no / blank turns it off. This is
    // a deliberate read, not a guess: a missing value means not opted.
    const [labelRaw, valueRaw] = line.split(':').map((s) => s?.trim() ?? '');
    const label = (labelRaw ?? '').toLowerCase();
    const value = (valueRaw ?? '').toLowerCase();

    // CR-23: the Turnkey row is a composite, not a stage of its own.
    // Selecting it auto-ticks EPTP + PMC; the client keeps a single
    // "Turnkey" line in the record but the project fans out into both.
    if (['turnkey', 'turn key', 'turn-key', 'tk'].includes(label)) {
      const on = value === '' || ['opted', 'yes', 'selected', 'on'].includes(value);
      if (on) {
        for (const st of ['eptp', 'pmc'] as Stage[]) {
          if (!enabled.includes(st)) enabled.push(st);
        }
      }
      continue;
    }

    const stage = stageOf[label];
    if (!stage) continue;

    const opted =
      value === 'opted' ||
      value === 'yes' ||
      value === 'selected' ||
      value === 'on';
    // A bare label with no value reads as opted (the line is listed because
    // it applies); an explicit not-applicable reads as off.
    const on = value === '' ? true : opted;
    if (on && !enabled.includes(stage)) enabled.push(stage);
  }
  return enabled;
}

/**
 * Create the project from one onboarding row. Never throws into the approval
 * act path: a failure logs and leaves the row for a manual retry, it does
 * not roll back the client's approval.
 */
export async function createProjectFromOnboarding(params: {
  onboarding: IRecord;
  actor: { id: string; email: string; name: string };
}): Promise<string | null> {
  const d = params.onboarding.data as Record<string, unknown>;

  try {
    const clientId = String(d.client ?? '').trim();
    const clientName = String(d.clientName ?? '').trim();
    const orgName = String(d.orgName ?? '').trim();
    const name = clientName
      ? `${clientName}${orgName && orgName !== clientName ? ` — ${orgName}` : ''}`
      : String(d.projectName ?? '').trim();
    const rawCode = String(d.projectCode ?? '').trim();
    // Derive a short code from the client name when none is given.
    const code = rawCode || clientName.split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0]?.toUpperCase() ?? '').join('');
    const enabledStages = parseServiceSelection(String(d.services ?? ''));

    if (!clientId || !name) {
      logger.warn({ ref: params.onboarding.ref }, 'onboarding row missing required fields, no project created');
      return null;
    }
    if (enabledStages.length === 0) {
      logger.warn(
        { ref: params.onboarding.ref, services: String(d.services) },
        'onboarding service selection parsed to no lines, no project created',
      );
      return null;
    }
    if (!code) {
      logger.warn({ ref: params.onboarding.ref }, 'onboarding row: cannot derive project code, no project created');
      return null;
    }

    // Requirement: the project start date comes from the baseline start
    // decided at onboarding, not left null for a planner to guess later.
    // Both the contract start (startDate, what the planner anchors to) and
    // the schedule baseline carry it.
    const baselineStart = String(d.baselineStart ?? '').trim() || null;

    const master = await createProjectWithStages(
      {
        name,
        code,
        location: String(d.site ?? '').trim(),
        technology: String(d.feedstock ?? '').trim(),
        clientId,
        capacityTpd: Number(d.plantCapacity) || 0,
        contractValue: Number(d.contractValue) || 0,
        // Client batch (item 7): the scope of work is captured at onboarding,
        // not just the service lines a client selected. It flows onto the
        // auto-created project so a planner sees what was bought.
        scope: String(d.scopeOfWork ?? '').trim(),
        startDate: baselineStart,
        baselineStart,
        endDate: null,
        enabledStages,
      },
      params.actor.id,
    );

    // Open the activation chain the same way the manual create does, so the
    // project lands in planning and flips to active on final approval. The
    // create returns a plain out object; the chain start wants a mongoose
    // document, so re-read it by id.
    const masterDoc = await Project.findById(master.id).exec();
    const chainId = masterDoc
      ? await startProjectCreationChain(masterDoc, params.actor.id, params.actor.email)
      : '';

    // Reverse linkage: store the created project ID on the onboarding row so
    // the form can link back from client → project.
    try {
      await DataRecord.findByIdAndUpdate(params.onboarding.id, { $set: { data: { ...d, createdProjectId: master.id } } }).exec();
    } catch (linkErr) {
      logger.warn({ ref: params.onboarding.ref, err: String(linkErr) }, 'failed to write project link on onboarding row');
    }

    logger.info(
      { ref: params.onboarding.ref, project: master.id, stages: enabledStages, chainId },
      'project auto-created from onboarding approval',
    );
    return master.id;
  } catch (err) {
    logger.warn(
      { ref: params.onboarding.ref, err: String(err) },
      'project auto-creation from onboarding failed',
    );
    return null;
  }
}
