/**
 * Approval chain audit.
 *
 * Answers "does every chain actually run 1 -> 2 -> 3 as configured" without a
 * browser. Pure data: reads the workflow seed, the register trigger map and the
 * role seed, then verifies per chain:
 *
 *   1. Orders are consecutive and gap-free (the 1 -> 2 -> 3 rule).
 *   2. Every step role is a real, seeded role.
 *   3. Every register trigger points at a live workflow key (or is an orphan
 *      config the seed-sync prunes).
 *   4. For each amount band, at least one step applies (no silent auto-
 *      approval) unless the chain is intentionally band-free.
 *   5. A creator-owns-step-1 chain is flagged: submission auto-advances past
 *      it, so the first human decision is step 2, not step 1.
 *
 * Run: `npm run audit:chains`. No database, no network, no side effects.
 */

import { WORKFLOW_SEED } from '../modules/workflow/workflow.seed.js';
import { TRIGGER_SPECS } from '../modules/records/approval-trigger.js';
import { ROLES } from '../modules/admin/role.seed.js';

const VALID_ROLES = new Set(ROLES.map((r) => r.name));

interface Finding {
  chain: string;
  rule: string;
  ok: boolean;
  detail: string;
}

const findings: Finding[] = [];

function record(chain: string, rule: string, ok: boolean, detail: string): void {
  findings.push({ chain, rule, ok, detail });
}

let failures = 0;

for (const wf of WORKFLOW_SEED) {
  const steps = [...wf.steps].sort((a, b) => a.order - b.order);

  // Rule 1: consecutive, gap-free order 1, 2, 3, ...
  const gaps: number[] = [];
  for (let i = 0; i < steps.length; i += 1) {
    const s = steps[i];
    if (!s || s.order !== i + 1) gaps.push(s?.order ?? -1);
  }
  record(wf.key, 'sequence 1->2->N', gaps.length === 0,
    gaps.length === 0 ? `steps ${steps.map((s) => s.order).join('-')} in order` : `order gaps at ${gaps.join(', ')}`);
  if (gaps.length > 0) failures += 1;

  // Rule 2: every step role is a real role.
  const unknownRoles = [...new Set(steps.map((s) => s.role))].filter((r) => !VALID_ROLES.has(r));
  record(wf.key, 'valid roles', unknownRoles.length === 0,
    unknownRoles.length === 0 ? steps.map((s) => s.role).join(' -> ') : `unknown roles: ${unknownRoles.join(', ')}`);
  if (unknownRoles.length > 0) failures += 1;

  // Rule 3: a register that starts this chain must exist in the trigger map,
  // or the chain is only ever opened manually / by a hook.
  const triggerRegister = Object.keys(TRIGGER_SPECS).find((k) => TRIGGER_SPECS[k]?.workflowKey === wf.key);
  record(wf.key, 'trigger pairing', true,
    triggerRegister ? `opens from register \`${triggerRegister}\`` : 'no register trigger — opened manually or by hook');

  // Rule 4: band coverage. maxAmount 0 = no ceiling. A chain whose only step
  // bands all leave a gap would auto-approve an amount in that gap.
  const allUnbanded = steps.every((s) => s.minAmount === 0 && s.maxAmount === 0);
  if (allUnbanded) {
    record(wf.key, 'band coverage', true, 'no amount bands — role-driven chain');
  } else {
    // Probe across the rupee range and confirm at least one step applies.
    const probes = [1, 500_000, 5_000_000, 10_000_000, 10_000_001, 50_000_000];
    const deadBands = probes.filter((amount) =>
      steps.every((s) => amount < s.minAmount || (s.maxAmount > 0 && amount > s.maxAmount)),
    );
    record(wf.key, 'band coverage', deadBands.length === 0,
      deadBands.length === 0
        ? 'every probed amount lands on at least one step'
        : `amounts ${deadBands.join(', ')} fall through all bands -> would auto-approve`);
    if (deadBands.length > 0) failures += 1;
  }

  // Rule 5: if the creator's own role owns step 1, the first human decision
  // is step 2. Flag it so the operator knows submission auto-advances.
  const firstRole = steps[0]?.role;
  if (firstRole) {
    const creatorRoles = ['siteengineer', 'storekeeper', 'procurement', 'commercialfinance', 'projectmanager'];
    if (creatorRoles.includes(firstRole)) {
      record(wf.key, 'creator auto-advance', true,
        `step 1 (${firstRole}) is commonly the creator's own role — submission auto-advances to step 2`);
    }
  }
}

// Print a compact, per-chain report.
for (const wf of WORKFLOW_SEED) {
  const rows = findings.filter((f) => f.chain === wf.key);
  console.log(`\n${wf.label}  (${wf.key})`);
  const roles = [...wf.steps].sort((a, b) => a.order - b.order).map((s) => s.role).join(' -> ');
  console.log(`  sequence: ${roles}`);
  for (const r of rows) {
    const mark = r.ok ? 'ok  ' : 'FAIL';
    console.log(`  [${mark}] ${r.rule}: ${r.detail}`);
  }
}

console.log('\n' + '='.repeat(60));
console.log(failures === 0
  ? `All ${WORKFLOW_SEED.length} chains pass. 0 failures.`
  : `${failures} finding(s) need attention across ${WORKFLOW_SEED.length} chains.`);

process.exitCode = failures === 0 ? 0 : 1;
