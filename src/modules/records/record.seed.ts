import type { IRecordField } from './record-type.model.js';

/**
 * Seed record types and their starter rows.
 *
 * These are the registers the current screens render. They are seeded as
 * system types: an admin can edit their fields and deactivate them, but not
 * delete them, because a screen links to each by key.
 *
 * The point of seeding them here rather than hand-building a module is that
 * every one of them is the same engine. A compliance register and a risk
 * register differ in their field list, nothing else.
 */

export interface RecordTypeSeed {
  key: string;
  label: string;
  description: string;
  permissionModule: string;
  suite: 'backoffice' | 'epc' | 'pmc' | 'eptp' | 'om' | 'shared';
  icon: string;
  refPrefix: string;
  titleField: string;
  fields: IRecordField[];
}

/** Small builder so the field list stays readable. */
function f(
  key: string,
  label: string,
  type: IRecordField['type'],
  rest: Partial<IRecordField> = {},
): IRecordField {
  return {
    key,
    label,
    type,
    required: rest.required ?? false,
    options: rest.options ?? [],
    refType: rest.refType ?? '',
    align: rest.align ?? 'left',
    listColumn: rest.listColumn ?? true,
    defaultValue: rest.defaultValue ?? '',
    sortOrder: rest.sortOrder ?? 100,
    // Validation constraints — omitted keys stay undefined (no constraint).
    ...(rest.min   !== undefined ? { min: rest.min }   : {}),
    ...(rest.max   !== undefined ? { max: rest.max }   : {}),
    ...(rest.maxLen !== undefined ? { maxLen: rest.maxLen } : {}),
    ...(rest.pattern !== undefined ? { pattern: rest.pattern } : {}),
    // CR-11: table fields declare their row keys.
    ...(rest.tableColumns !== undefined ? { tableColumns: rest.tableColumns } : {}),
    ...(rest.tableRowLabel !== undefined ? { tableRowLabel: rest.tableRowLabel } : {}),
    // DSR plan-tasks table: per-column cell editors.
    ...(rest.tableColumnSpecs !== undefined ? { tableColumnSpecs: rest.tableColumnSpecs } : {}),
    // Vendor-list pattern: a select points at a source register and RecordForm
    // loads its live rows as options. Omitted keys stay absent.
    ...(rest.optionsFrom !== undefined ? { optionsFrom: rest.optionsFrom } : {}),
    ...(rest.optionsFromScope !== undefined ? { optionsFromScope: rest.optionsFromScope } : {}),
    ...(rest.optionsFromDetail !== undefined ? { optionsFromDetail: rest.optionsFromDetail } : {}),
    ...(rest.optionsFromFilter !== undefined ? { optionsFromFilter: rest.optionsFromFilter } : {}),
    ...(rest.optionsFromWhere !== undefined ? { optionsFromWhere: rest.optionsFromWhere } : {}),
    ...(rest.createOptions !== undefined ? { createOptions: rest.createOptions } : {}),
  };
}

/**
 * FRD Module 01 §5.2: the verification word set. It tracks independently of
 * the submission word on every document group of the Client KYC trio.
 */
const VERIF_WORDS = ['Pending Verification', 'Verified', 'Rejected'];

// The onboarding file's "KEC employee" / "Project managing team" pickers no
// longer carry a static name list: they read the KEC Employees register
// (kec_employees) live through optionsFrom, so the real head-office roster —
// and any employee added on that tab — flows in without a seed change.

export const RECORD_TYPE_SEED: RecordTypeSeed[] = [
  {
    // CR-08: the single record of what the client approved, when, by whom and
    // with which evidence. A row is created automatically when a chain step
    // addressed to a client role is opened, and manually when the client
    // approves offline (letter, email, meeting). The decision fields below
    // are write-once: after a decision is recorded the engine refuses to
    // amend them, so a correction is a new row with a reason and the audit
    // log keeps both.
    key: 'client_approvals',
    label: 'Client approvals log',
    description:
      'Every item sent to the client and the client decision on it. One row per item; the decision fields are locked after the client decides. Filters: project, item type, status, overdue.',
    permissionModule: 'clientapproval',
    suite: 'shared',
    icon: 'check-circle',
    refPrefix: 'CAL',
    titleField: 'itemType',
    fields: [
      f('instanceId', 'Approval ref', 'text', {
        // CR-08: the ApprovalInstance id this row was opened for. Hidden from
        // the register UI; the workflow engine writes it so a chain step maps
        // 1:1 to its log row.
        listColumn: false, sortOrder: 5,
      }),
      f('project', 'Project', 'ref', { refType: 'project', required: true, listColumn: true, sortOrder: 10 }),
      f('client', 'Client', 'ref', { refType: 'client', listColumn: true, sortOrder: 20 }),
      f('serviceLine', 'Service line', 'select', {
        options: ['EPC', 'PMC', 'EPTP', 'O&M'],
        required: true,
        defaultValue: 'EPC',
        listColumn: true,
        sortOrder: 30,
      }),
      f('itemType', 'Item type', 'select', {
        options: [
          'Drawing', 'Document', 'BOQ', 'Variation', 'Milestone', 'RA bill',
          'ITP hold point', 'Commissioning test', 'Performance test', 'Handover',
          'Daily progress',
          // CR-28: the AVL recommendation sent to the client.
          'AVL',
          'Other',
        ],
        required: true,
        listColumn: true,
        sortOrder: 40,
      }),
      f('linkedRef', 'Linked record', 'text', {
        required: true,
        listColumn: true,
        sortOrder: 50,
      }),
      f('sourceRegister', 'Source register', 'select', {
        // Which register the linked record lives in. The decision sync (CR-08)
        // reads this to flip the source row's status when the client decides.
        // Empty = the item type's default mapping.
        options: [
          'drawing_register', 'dci_documents', 'boq_register',
          'schedule_milestones', 'payment_milestones', 'ra_bills',
          'itp_plans', 'commissioning_tests', 'performance_tests',
          'handover_acceptance', 'warranty_calls',
          // CR-28: the AVL entry the client approval refers to.
          'avl_register',
        ],
        listColumn: false,
        sortOrder: 55,
      }),
      f('revision', 'Revision', 'text', { listColumn: true, sortOrder: 60 }),
      f('description', 'Description', 'text', { required: true, sortOrder: 70 }),
      f('value', 'Value (₹L)', 'currency', { align: 'right', listColumn: true, sortOrder: 80 }),
      f('submittedBy', 'Submitted by', 'text', { required: true, listColumn: true, sortOrder: 90 }),
      f('submittedOn', 'Submitted on', 'date', { required: true, listColumn: true, sortOrder: 100 }),
      f('dueBack', 'Due back', 'date', { listColumn: true, sortOrder: 110 }),
      f('clientApprover', 'Client approver', 'text', { listColumn: true, sortOrder: 120 }),
      f('decision', 'Decision', 'select', {
        options: ['Pending', 'Approved', 'Approved with comments', 'Returned', 'Rejected'],
        required: true,
        defaultValue: 'Pending',
        align: 'right',
        listColumn: true,
        sortOrder: 130,
      }),
      f('reviewCode', 'Review code', 'select', {
        // CR-05: the drawing document review codes. N covers documents that
        // carry no A-D code.
        options: ['A', 'B', 'C', 'D', 'N'],
        listColumn: true,
        sortOrder: 140,
      }),
      f('decisionOn', 'Decision on', 'date', { listColumn: true, sortOrder: 150 }),
      f('mode', 'Mode', 'select', {
        options: ['Portal', 'Email', 'Letter', 'Meeting (MoM)', 'Site sign-off'],
        defaultValue: 'Portal',
        listColumn: false,
        sortOrder: 160,
      }),
      f('remarks', 'Client remarks', 'textarea', {
        // Mandatory whenever the decision is anything other than a plain
        // approval; enforced in the UI, not the engine.
        listColumn: false,
        sortOrder: 170,
      }),
      f('evidence', 'Evidence', 'file', {
        listColumn: false,
        sortOrder: 180,
      }),
      // CR-02: the device IP a decision was made from. Stored on the audit
      // row so the decision trail carries where it happened, not just who.
      f('ip', 'Decision IP', 'text', {
        listColumn: false,
        sortOrder: 185,
      }),
      f('status', 'Status', 'status', {
        options: ['Open', 'Closed', 'Overdue'],
        required: true,
        defaultValue: 'Open',
        align: 'right',
        listColumn: true,
        sortOrder: 190,
      }),
    ],
  },
  {
    key: 'payment_milestones',
    label: 'Payment milestones',
    description:
      'Contract payment schedule: trigger, amount, planned and achieved dates. The EPC side of commercial execution.',
    permissionModule: 'contract',
    suite: 'backoffice',
    icon: 'list',
    refPrefix: 'PM',
    titleField: 'description',
    fields: [
      f('contract', 'Contract', 'text', { listColumn: true, sortOrder: 10 }),
      f('description', 'Description', 'text', { required: true, listColumn: true, sortOrder: 20 }),
      f('trigger', 'Trigger', 'select', {
        options: ['Date-based', 'Event-based'],
        sortOrder: 30,
      }),
      f('scopeLines', 'Scope lines', 'text', { sortOrder: 40 }),
      f('amount', 'Amount (Rs)', 'currency', { align: 'right', listColumn: true, sortOrder: 50 }),
      f('plannedDate', 'Planned date', 'date', { listColumn: true, sortOrder: 60 }),
      f('achievedDate', 'Achieved date', 'date', { sortOrder: 70 }),
      f('invoiceDate', 'Invoice date', 'date', { sortOrder: 80 }),
      f('receivedDate', 'Received date', 'date', { sortOrder: 90 }),
      f('evidence', 'Evidence', 'file', { sortOrder: 100 }),
      f('status', 'Status', 'status', {
        // CR-06: the two new states sit between "Due" and "Invoiced" — the
        // moment the client certifies completion, the milestone is Due and
        // commercial can raise the invoice against it.
        options: ['Not due', 'Due', 'Completion claimed', 'Client certified', 'Invoiced', 'Paid', 'Delayed'],
        defaultValue: 'Not due',
        listColumn: true,
        sortOrder: 110,
      }),
    ],
  },
  {
    key: 'collateral',
    label: 'Marketing collateral',
    description:
      'Module I — Brochures, decks and case studies. Only Approved versions may be sent to clients.',
    permissionModule: 'marketing',
    suite: 'backoffice',
    icon: 'file',
    refPrefix: 'MKT',
    titleField: 'title',
    fields: [
      f('title', 'Title', 'text', { required: true, sortOrder: 10 }),
      f('kind', 'Kind', 'select', {
        options: [
          'Brochure',
          'Company profile',
          'Coffee book',
          'Investor deck',
          'Executive summary',
          'Case study',
          'Plant photo',
          'Video',
          'Certificate / award',
        ],
        sortOrder: 20,
      }),
      f('service', 'Service', 'select', {
        options: ['EPTP', 'PMC', 'O&M', 'CBG Park', 'Turnkey'],
        sortOrder: 30,
      }),
      f('language', 'Language', 'select', {
        options: ['English', 'Hindi', 'Regional'],
        defaultValue: 'English',
        sortOrder: 40,
      }),
      f('version', 'Version', 'text', { sortOrder: 50 }),
      f('link', 'DMS link', 'text', { sortOrder: 60 }),
      f('owner', 'Owner', 'text', { sortOrder: 70 }),
      f('status', 'Status', 'status', {
        options: ['Draft', 'Approved', 'Retired'],
        defaultValue: 'Draft',
        sortOrder: 80,
      }),
    ],
  },
  {
    key: 'tasks',
    label: 'Tasks',
    description:
      'Module K — Every instruction becomes a task with an owner, due date and closure evidence (VR-BO-13).',
    permissionModule: 'task',
    suite: 'backoffice',
    icon: 'check',
    refPrefix: 'TSK',
    titleField: 'title',
    fields: [
      f('title', 'Task', 'text', { required: true, listColumn: true, sortOrder: 10 }),
      f('owner', 'Owner', 'text', { required: true, listColumn: true, sortOrder: 20 }),
      f('department', 'Department', 'text', { listColumn: false, sortOrder: 30 }),
      // Client log: "what is the linked record?" — it is the WBS / milestone /
      // deliverable this task feeds, kept as a reference so the task joins the
      // plan instead of floating free.
      f('linkedTo', 'Linked to (WBS / milestone / deliverable)', 'text', { listColumn: true, sortOrder: 40 }),
      // Client log: start date must be on the task; predecessor + successor
      // carry the schedule link so the critical path can run through it.
      f('predecessor', 'Predecessor task', 'text', { listColumn: false, sortOrder: 42 }),
      f('successor', 'Successor task', 'text', { listColumn: false, sortOrder: 44 }),
      f('startDate', 'Start date', 'date', { required: true, listColumn: true, sortOrder: 50 }),
      // Duration is the start-to-end gap, shown on the task card. It is derived
      // from startDate + dueDate at display time, not typed by hand.
      f('durationDays', 'Duration (days)', 'number', { align: 'right', min: 0, listColumn: true, sortOrder: 55 }),
      f('dueDate', 'End / due date', 'date', { required: true, listColumn: true, sortOrder: 60 }),
      f('recurrence', 'Recurrence', 'select', {
        options: ['None', 'Daily', 'Weekly', 'Monthly'],
        defaultValue: 'None',
        listColumn: false,
        sortOrder: 70,
      }),
      f('evidence', 'Closure evidence', 'text', { listColumn: false, sortOrder: 80 }),
      f('status', 'Status', 'status', {
        options: [
          'Open',
          'In progress',
          'Waiting on others',
          'Completed',
          'Verified',
          // Client log: the task list is editable after save until the PM
          // finally approves it. 'Approved by PM' is the lock — a locked task
          // needs a reopen to change again.
          'Approved by PM',
          'Reopened',
        ],
        defaultValue: 'Open',
        listColumn: true,
        sortOrder: 90,
      }),
    ],
  },
  {
    key: 'boq_register',
    label: 'BOQ items',
    description:
      'EPC Bill of Quantities. The approved baseline for every purchase requirement and every unit of material consumed on site. Revisions are versioned and re-approved.',
    permissionModule: 'boq',
    suite: 'epc',
    icon: 'list',
    refPrefix: 'BQ',
    titleField: 'description',
    fields: [
      // One BOQ document is a group of items: every line typed under the same
      // BOQ no belongs to that document, the way an indent's item lines belong
      // to its PR no. The desk keeps one row per item (refs, approvals and
      // indent balances all hang off the item), so the grouping lives here as
      // a shared number, not as a parent register.
      // Not required: the Excel importer builds rows from the client's sheet
      // headers, which carry no BOQ number — making it required would reject
      // every imported line. The New BOQ dialog enforces the number for
      // documents created on the desk; imported lines read as — until one is
      // typed in Edit.
      f('boqNo', 'BOQ no', 'text', {
        listColumn: true,
        sortOrder: 5,
      }),
      f('description', 'Description', 'text', {
        required: true,
        listColumn: true,
        sortOrder: 10,
      }),
      f('trade', 'Trade / discipline', 'select', {
        options: [
          'Civil',
          'Structural',
          'Mechanical',
          'Electrical',
          'Instrumentation',
          'Piping',
          'Electronics',
        ],
        listColumn: false,
        sortOrder: 20,
      }),
      f('unit', 'Unit', 'select', {
        options: ['MT', 'Set', 'No', 'Cum', 'Sq m', 'Ltr', 'Km', 'Hour', 'Kg', 'Rmt'],
        required: true,
        listColumn: true,
        sortOrder: 30,
      }),
      // BOQ qty, rate and amount are three ways to state a line's money, and a
      // line needs only one of them (Objection 4: KEC's sheet carries Amount
      // alone). Requiring qty and rate made an amount-only sheet impossible to
      // import — every row was rejected before the derived rate could fill the
      // gap. The screen's rule (frontend/src/lib/boq-price.ts) treats a line
      // with an amount and no qty as a lump sum of one unit, and a line with
      // qty + amount as per-unit at amount ÷ qty, so no line is left unpriced.
      f('quantity', 'BOQ qty', 'number', {
        align: 'right',
        listColumn: true,
        sortOrder: 40,
      }),
      f('rate', 'Rate (₹)', 'currency', {
        align: 'right',
        listColumn: true,
        sortOrder: 50,
      }),
      f('amount', 'Amount (₹L)', 'currency', {
        align: 'right',
        listColumn: true,
        sortOrder: 60,
      }),
      f('orderedQty', 'Ordered qty', 'number', {
        align: 'right',
        listColumn: false,
        sortOrder: 70,
      }),
      f('revision', 'Revision', 'text', {
        defaultValue: 'Rev-A',
        listColumn: false,
        sortOrder: 80,
      }),
      // Client log: a BOQ line maps to the plan it belongs to. The reference
      // is selected from the schedule, not typed free: the dropdown lists
      // this project's WBS plan (project-scoped live options, same engine key
      // as the DSR task select).
      f('wbsRef', 'Reference (task / activity / WBS code)', 'select', {
        listColumn: true,
        sortOrder: 85,
        optionsFrom: 'wbs_register',
        optionsFromScope: 'project',
      }),
      // A BOQ line links to the DSR entry it was raised from: the picker tells
      // the procurement desk which site day the line serves. Live options,
      // project-scoped, the same engine as wbsRef above — dsr_entries has no
      // titleField, so options read as the row refs (DSR-0007, DSR-0008…).
      f('dsrRef', 'DSR (site day this line is for)', 'select', {
        listColumn: true,
        sortOrder: 86,
        optionsFrom: 'dsr_entries',
        optionsFromScope: 'project',
      }),
      f('vendor', 'Vendor', 'select', {
        listColumn: false,
        sortOrder: 90,
        optionsFrom: 'vendor_master',
      }),
      // Attachment for a BOQ item: Excel sheet, PDF, Word or an image. The
      // uploads engine accepts any mime type, so one 'file' field covers all
      // four kinds; stored like every other file field ({url, name, ...}).
      f('document', 'Attachment (Excel / PDF / Word / image)', 'file', {
        listColumn: false,
        sortOrder: 95,
      }),
      f('poRef', 'PO reference', 'text', {
        listColumn: false,
        sortOrder: 100,
      }),
      f('status', 'Status', 'status', {
        options: [
          'Pending approval',
          'Approved',
          'PR raised',
          'PO raised',
          'Partially received',
          'Received',
          'Superseded',
        ],
        required: true,
        defaultValue: 'Pending approval',
        align: 'right',
        listColumn: true,
        sortOrder: 110,
      }),
    ],
  },
  {
    // Client's "BOQ Indent Desk": one row per indent, its item lines carried
    // as a CR-11 table. Lines point at boq_register refs, so the desk screen
    // can re-join them live (BOQ qty, rate, balance) at render and print
    // time without the indent holding a stale copy of the BOQ.
    key: 'boq_indents',
    label: 'BOQ indents / PR',
    description:
      'Site purchase indents raised against the approved BOQ, one row per indent with its item lines. Indent quantities are checked against the BOQ balance so you cannot indent more than was bid.',
    permissionModule: 'boq',
    suite: 'epc',
    icon: 'cart',
    refPrefix: 'IND',
    titleField: 'prNo',
    fields: [
      f('prNo', 'PR no', 'text', {
        required: true,
        listColumn: true,
        sortOrder: 10,
      }),
      f('date', 'Date', 'date', {
        required: true,
        listColumn: true,
        sortOrder: 20,
      }),
      f('needBy', 'Required by', 'date', {
        listColumn: true,
        sortOrder: 30,
      }),
      f('raisedBy', 'Raised by', 'text', {
        listColumn: true,
        sortOrder: 40,
      }),
      f('deliverySite', 'Delivery site', 'text', {
        listColumn: false,
        sortOrder: 50,
      }),
      f('priority', 'Priority', 'select', {
        options: ['Low', 'Normal', 'Urgent'],
        defaultValue: 'Normal',
        listColumn: true,
        sortOrder: 60,
      }),
      f('estValue', 'Est. value (₹)', 'currency', {
        align: 'right',
        listColumn: true,
        sortOrder: 70,
      }),
      f('remarks', 'Remarks', 'textarea', {
        listColumn: false,
        sortOrder: 80,
      }),
      f('lines', 'Item lines', 'table', {
        // Each line: { boqRef, qty } — the boq_register ref indented and the
        // quantity. The desk caps qty at the BOQ balance before saving.
        tableColumns: ['boqRef', 'qty'],
        listColumn: false,
        sortOrder: 90,
      }),
      f('status', 'Status', 'status', {
        // "Under approval" is the word the indent / PR chain (commercial
        // review -> CEO / Director) stamps on the row the moment it is sent
        // out, and "Returned" is where a decision sent the row back for
        // rework — both engine words, so the register carries them.
        options: [
          'Draft',
          'Submitted',
          'Under approval',
          'Returned',
          'Approved',
          'Ordered',
          'Rejected',
        ],
        required: true,
        // New rows are born Submitted — creation is the submission, and the
        // trigger opens the CEO / Director chain on save. "Draft" stays in
        // the options for pre-existing rows only.
        defaultValue: 'Submitted',
        align: 'right',
        listColumn: true,
        sortOrder: 100,
      }),
    ],
  },
  {
    key: 'purchase_requirements',
    label: 'Purchase requirements',
    description:
      'Site requirement raised against the approved BOQ and checked against remaining budget before it can move to quotation and order.',
    permissionModule: 'procurement',
    suite: 'epc',
    icon: 'cart',
    refPrefix: 'PR',
    titleField: 'item',
    fields: [
      f('item', 'Item', 'text', {
        required: true,
        listColumn: true,
        sortOrder: 10,
      }),
      // WIP Finance report (client): the committed column is read per
      // discipline, so the requirement carries it.
      f('discipline', 'Discipline', 'select', {
        options: ['Process', 'Civil', 'Mechanical', 'Electrical', 'Instrumentation', 'Commissioning'],
        defaultValue: 'Process',
        listColumn: false,
        sortOrder: 12,
      }),
      f('priority', 'Priority', 'select', {
        options: ['High', 'Medium', 'Low'],
        defaultValue: 'Medium',
        required: true,
        listColumn: true,
        align: 'left',
        sortOrder: 15,
      }),
      // The approved BOQ line this requirement buys: a live picker off the
      // project's BOQ register (options read as the item descriptions, the
      // row's ref is what the PR stores). No more free text that the
      // budget check cannot join on.
      f('boqRef', 'BOQ ref', 'select', {
        listColumn: true,
        sortOrder: 20,
        optionsFrom: 'boq_register',
        optionsFromScope: 'project',
      }),
      // The quantity in the BOQ line's own unit (the boqRef picker's unit —
      // Sq m, Kg, Rmt…), so it is a number, not free text.
      f('quantity', 'Qty', 'number', {
        min: 0,
        align: 'right',
        listColumn: true,
        sortOrder: 30,
      }),
      f('requiredBy', 'Required by', 'date', {
        listColumn: true,
        sortOrder: 40,
      }),
      // The raising engineer, picked off the KEC head-office roster register
      // — the live names, not a typed string.
      f('raisedBy', 'Raised by', 'select', {
        listColumn: false,
        sortOrder: 50,
        optionsFrom: 'kec_employees',
      }),
      // DSR raise-requirement tab: the daily site report that raised this
      // requirement, so the site line and the procurement line stay linked.
      // A live picker off the project's DSR register — the tab's prefill
      // still lands on it, but the form itself is pick, not type.
      f('dsrRef', 'Raised from DSR', 'select', {
        listColumn: true,
        sortOrder: 14,
        optionsFrom: 'dsr_entries',
        optionsFromScope: 'project',
      }),
      // DSR Requirements tab: the task / sub task the requirement is for —
      // the level chain as picked (main › sub › deeper), not just the DSR.
      // Written by the tab's prefill, not typed.
      f('dsrTask', 'DSR task', 'text', {
        listColumn: true,
        sortOrder: 16,
      }),
      f('value', 'Value (₹L)', 'currency', {
        align: 'right',
        listColumn: true,
        sortOrder: 60,
      }),
      f('budgetCheck', 'Budget check', 'select', {
        options: ['Passed', 'Failed', 'Pending'],
        defaultValue: 'Pending',
        listColumn: false,
        sortOrder: 70,
      }),
      f('stage', 'Stage', 'status', {
        options: [
          'Site requirement',
          'BOQ check',
          'Commercial approval',
          'PM approval',
          'Mgmt approval',
          // A DSR requirement that cleared the DSR sign-off chain is finished
          // — it has graduated into the BOQ register — so its ladder ends in
          // a terminal word, not the in-flight Mgmt approval rung.
          'Approved',
          'RFQ sent',
          'Quotes received',
          'PO raised',
          'Budget check failed',
          'BOQ not approved',
        ],
        required: true,
        defaultValue: 'Site requirement',
        align: 'right',
        listColumn: true,
        sortOrder: 80,
      }),
      // Line items: one raised task can buy several things at once
      // (cement bags, TMT bars, shuttering material…), each with its own
      // description, quantity and unit. The shared form engine renders the
      // add / remove row UI for the table; the head `item` / `quantity`
      // fields stay for old single-line rows and for the screen that keeps
      // reading them.
      f('lines', 'Line items', 'table', {
        tableColumns: ['item', 'qty', 'uom', 'files'],
        tableColumnSpecs: [
          { key: 'item', label: 'Item description', type: 'text' },
          { key: 'qty', label: 'Quantity', type: 'number', min: 0 },
          { key: 'uom', label: 'UoM', type: 'text' },
          // Per-line upload (site-image / drawing / quote attached to the
          // line, not just the requirement head): the table engine's files
          // column — one RowFileCard per row, descriptors stacked on the
          // row. The approval screen's gallery already collects row `files`
          // keys, so they surface in Details.
          { key: 'files', label: 'Attach document', type: 'files' },
        ],
        listColumn: false,
        sortOrder: 110,
      }),
      // The raising engineer attaches the requirement's support document
      // (BOQ extract, drawing, vendor quote) the same way an NCR carries
      // its photo: one file, doc/pdf/img, optional.
      f('supportDoc', 'Support document (PDF/image)', 'file', {
        listColumn: false,
        sortOrder: 90,
      }),
    ],
  },
  {
    key: 'purchase_orders',
    label: 'Purchase orders',
    description:
      'Orders raised from an approved purchase requirement, with vendor, promise date and delivery tracking against the received quantity.',
    permissionModule: 'procurement',
    suite: 'epc',
    icon: 'cart',
    refPrefix: 'PO',
    titleField: 'item',
    fields: [
      f('vendor', 'Vendor', 'select', {
        required: true,
        listColumn: true,
        sortOrder: 10,
        optionsFrom: 'vendor_master',
      }),
      f('item', 'Item', 'text', {
        required: true,
        listColumn: true,
        sortOrder: 20,
      }),
      f('qty', 'Quantity', 'number', {
        required: true,
        align: 'right',
        listColumn: true,
        sortOrder: 21,
      }),
      // CR-29: the service line that bought this item. EPC/Turnkey rows are KEC POs; PMC rows are the client's POs recorded for monitoring; EPTP and O&M drive their own lighter procurement modes.
f('serviceLine', 'Service line', 'select', {
        options: ['EPC', 'PMC', 'EPTP', 'O&M'],
        required: true,
        defaultValue: 'EPC',
        listColumn: true,
        sortOrder: 11,
      }),
      // WIP Finance report (client): the committed column is read per
      // discipline, so the PO carries its discipline. Optional: an older
      // PO with no value reads on the project's "Other" row.
      f('discipline', 'Discipline', 'select', {
        options: ['Process', 'Civil', 'Mechanical', 'Electrical', 'Instrumentation', 'Commissioning'],
        defaultValue: 'Process',
        listColumn: false,
        sortOrder: 12,
      }),
      f('rate', 'Rate (₹)', 'currency', {
        // The L1 vendor's quoted unit rate, taken onto the PO draft
        // (3.2: rates come from the L1 quotation and are not re-typed on
        // the PO). Editable only by the PO raiser — the draft flow
        // prefills it, the form does not hide it.
        align: 'right',
        listColumn: true,
        sortOrder: 22,
      }),
      f('value', 'PO value (₹L)', 'currency', {
        align: 'right',
        listColumn: true,
        sortOrder: 30,
      }),
      f('paymentTerms', 'Payment terms', 'text', {
        listColumn: false,
        sortOrder: 31,
      }),
      f('gstPct', 'GST %', 'number', {
        align: 'right',
        listColumn: true,
        sortOrder: 32,
        defaultValue: '0',
      }),
      f('freight', 'Freight (₹)', 'currency', {
        align: 'right',
        listColumn: false,
        sortOrder: 33,
        defaultValue: '0',
      }),
      f('deliveryDate', 'Delivery date', 'date', {
        listColumn: true,
        sortOrder: 41,
      }),
      f('promised', 'Promised', 'date', {
        listColumn: true,
        sortOrder: 40,
      }),
      f('receivedPct', 'Received %', 'percent', {
        align: 'right',
        defaultValue: '0',
        listColumn: true,
        sortOrder: 50,
      }),
      f('status', 'Status', 'status', {
        // 6.1/6.2: 'Issued' is the post-issue state (locked entries,
        // CANCELLED mark on a cancel); 'Cancelled' is the cancel state.
        options: ['Draft', 'Pending approval', 'Approved', 'Rejected', 'Issued', 'Cancelled', 'In production', 'Part received', 'On track', 'Delayed', 'Delivered', 'Closed'],
        required: true,
        defaultValue: 'Draft',
        align: 'right',
        listColumn: true,
        sortOrder: 60,
      }),
      f('prRef', 'PR reference', 'text', {
        listColumn: false,
        sortOrder: 70,
      }),
      f('rfqRef', 'RFQ reference', 'text', {
        listColumn: true,
        sortOrder: 71,
      }),
      f('deliverySite', 'Delivery site', 'text', {
        listColumn: true,
        sortOrder: 72,
      }),
      // 3.1/3.2: the PO draft pulled from the RFQ and its L1 quotation —
      // vendor contact/phone ride on the supplier entry, delivery days on
      // the L1 vendor's quote terms (absent = 15-day default), the
      // supplier's per-item rates lock on the PO, and a draft-number series
      // keeps PO-<year>-NNN distinct from the register's PO-NNNN counter.
      f('poNo', 'PO no (series)', 'text', {
        listColumn: false,
        sortOrder: 74,
      }),
      f('contact', 'Contact person', 'text', {
        listColumn: false,
        sortOrder: 75,
      }),
      f('phone', 'Phone', 'text', {
        listColumn: false,
        sortOrder: 76,
      }),
      // 4.1: the purchase section fills these in from the Vendor master
      // before the order is issued — the GSTIN rides on the vendor row,
      // the address on the vendor's registered address.
      f('vendorGstin', 'Vendor GSTIN', 'text', {
        listColumn: false,
        sortOrder: 77,
      }),
      f('vendorAddress', 'Vendor address', 'text', {
        listColumn: false,
        sortOrder: 80,
      }),
      f('deliveryDays', 'Delivery days quoted', 'number', {
        defaultValue: '15',
        align: 'right',
        listColumn: false,
        sortOrder: 81,
      }),
      f('lines', 'Items & supplier rates', 'table', {
        // One row per RFQ item carried into the PO from the L1 quote:
        // { boqRef, desc, qty, rate } (3.2: items and quantities come from
        // the RFQ; the L1 rate locks on the PO — the rate cell is readonly,
        // qty stays editable).
        tableColumns: ['boqRef', 'desc', 'qty', 'rate'],
        tableColumnSpecs: [
          { key: 'boqRef', label: 'BOQ item', type: 'text' },
          { key: 'desc', label: 'Description', type: 'text' },
          { key: 'qty', label: 'Qty', type: 'number', min: 0 },
          { key: 'rate', label: 'Rate (₹)', type: 'number', min: 0, readonly: true },
        ],
        listColumn: false,
        sortOrder: 82,
      }),
      f('terms', 'Terms and conditions', 'text', {
        // 5.2: a new draft starts with the nine standard terms. Each PO
        // keeps its own copy (5.1) — the text is the numbered clause list;
        // the 5.x editor numbers the clauses on the screen.
        // Worded identically to STANDARD_PO_TERMS in
        // frontend/src/lib/po-terms.ts — the draft builder and the seed
        // default must start from the same nine clauses.
        defaultValue: [
          'Firm rates: the quoted rates are firm for the quotation validity period and are not subject to escalation.',
          'Conformity to specification: material shall conform to the agreed specification, drawings and standards; non-conforming items will be rejected at the vendor cost.',
          'Delivery and liquidated damages: delivery within the period stated in the order. For delay, liquidated damages at 0.5% of the delayed item value per week, up to a maximum of 5%, without prejudice to the other remedies available.',
          'Test certificates: material shall be accompanied by the applicable test certificates and reports from the manufacturer or an approved body.',
          'Quantity verification: quantity is verified at receipt; shortages or excesses beyond the agreed tolerance are adjusted against the invoice.',
          'GST invoice: the invoice shall show the GST breakup with CGST, SGST/IGST as applicable and the tax invoice number.',
          'Warranty: warranty for twelve months from commissioning, or 1000 running hours, whichever is earlier, or as specified in the order.',
          'Cancellation: the buyer may cancel or reduce the order in whole or in part; the vendor is paid for work actually executed and approved, up to the value of material ordered.',
          'Jurisdiction: the order is governed by the law of, and subject to the jurisdiction of the courts at, the delivery site.',
        ].join('\n'),
        listColumn: false,
        sortOrder: 83,
      }),
      // 4.1/4.4: what the purchase section completes before the order is
      // issued — the pre-issue remarks, and the name of the person issuing
      // the order, typed before the status leaves Draft.
      f('remarks', 'Remarks', 'text', {
        listColumn: false,
        sortOrder: 84,
      }),
      f('issuedBy', 'Issued by', 'text', {
        listColumn: false,
        sortOrder: 85,
      }),
      // 6.2: the date the order is issued — recorded with the status
      // change, locked with the issued entries.
      f('issuedOn', 'Issued on', 'date', {
        listColumn: true,
        align: 'right',
        sortOrder: 86,
      }),
      // Post-issue vendor acknowledgement: whether the vendor received the
      // order, reviewed it, accepted it or rejected it. Not part of the PO
      // approval chain — the chain approves the order, this word tracks the
      // vendor's side of it. A non-required status word, so existing and
      // draft POs read Not notified until the desk sets the vendor's word.
      f('vendorAck', 'Vendor ack', 'status', {
        options: ['Not notified', 'Received', 'Reviewed', 'Accepted', 'Rejected'],
        defaultValue: 'Not notified',
        align: 'right',
        listColumn: true,
        sortOrder: 87,
      }),
      f('vendorAckOn', 'Vendor ack on', 'date', {
        listColumn: true,
        align: 'right',
        sortOrder: 88,
      }),
      // The vendor's word with the ack — the commercial desk's remark on a
      // rejection or a delayed receipt.
      f('vendorAckNote', 'Vendor ack note', 'text', {
        listColumn: false,
        sortOrder: 89,
      }),
      // The expediting row this PO's 'Accepted' acknowledgement opened,
      // stamped by the system, not typed: the delivery tracking that follows
      // the acknowledgement.
      f('expeditingRef', 'Linked expediting', 'text', {
        listColumn: false,
        sortOrder: 90,
      }),
    ],
  },

  {
    key: 'rfq_registers',
    label: 'RFQ register',
    description: 'Purchase requisitions issued to vendors for quotation, with invitation, due date and offer status.',
    permissionModule: 'procurement',
    suite: 'epc',
    icon: 'send',
    refPrefix: 'RFQ',
    titleField: 'item',
    fields: [
      f('item', 'RFQ number', 'text', { listColumn: true, sortOrder: 10 }),
      // The indent this RFQ is raised against: a live picker off the indents
      // register (its title is the PR no, the link maths matches both the PR
      // no and the register ref, so either stored value resolves).
      f('prRef', 'PR reference', 'select', { listColumn: true, sortOrder: 20, optionsFrom: 'boq_indents' }),
      f('vendorsInvited', 'Vendors invited', 'number', { align: 'right', listColumn: true, sortOrder: 30 }),
      f('offersReceived', 'Offers received', 'number', { align: 'right', listColumn: true, sortOrder: 40 }),
      f('dueDate', 'Quotation due', 'date', { listColumn: true, sortOrder: 50 }),
      // Legacy head field for pre-lines RFQ rows: the single BOQ item it
      // asked quotes for, now a live picker off the project's BOQ register.
      f('boqRef', 'BOQ reference', 'select', {
        listColumn: false,
        sortOrder: 60,
        optionsFrom: 'boq_register',
        optionsFromScope: 'project',
      }),
      f('status', 'Status', 'status', {
        // RFQ issuance lifecycle — a saved RFQ is Draft; the register's own
        // colour-coded status dropdown moves it to Ready to issue and then
        // Issued (or Partially issued when only some items / vendors go out),
        // or withdraws it with Cancelled. No approval chain behind it.
        //
        // The list is a UNION with the pre-redesign evaluation / PO words the
        // existing comparative-statement and raise-PO screens still write
        // ('Offers received', 'Commercial evaluation', 'PO placed', 'Closed',
        // ...). Keeping them valid means those existing flows keep saving
        // without a 400 from the status validator; the redesigned module
        // simply drives the row through the ladder words above.
        options: [
          'Draft', 'Pending approval', 'Approved', 'Rejected', 'Ready to issue', 'Issued', 'Partially issued', 'Cancelled',
          'Not yet issued', 'RFQ issued', 'Awaiting offers', 'Offers received',
          'Technical evaluation', 'Commercial evaluation', 'PO placed', 'Awarded', 'Closed',
        ],
        required: true, defaultValue: 'Draft', align: 'right', listColumn: true, sortOrder: 70,
      }),
      f('remarks', 'Remarks', 'text', { listColumn: false, sortOrder: 80 }),
      // One RFQ covers every item it asks quotes for, so the lines live on
      // the RFQ row as a table — the same { boqRef, qty } shape the indents
      // use — and the BOQ Indent Desk's shared form prefills, filters and
      // edits them. Old RFQ rows keep their single boqRef as before. The
      // line's item is a live picker off the project's BOQ register.
      f('lines', 'Item lines', 'table', {
        tableColumns: ['boqRef', 'qty'],
        tableColumnSpecs: [
          { key: 'boqRef', label: 'BOQ item', type: 'select', optionsFrom: 'boq_register', optionsFromScope: 'project' },
          { key: 'qty', label: 'Qty', type: 'number', min: 0 },
        ],
        listColumn: false,
        sortOrder: 90,
      }),
      // Redesigned RFQ: one consolidated item table. Each row carries its own
      // source — an approved BOQ item, an approved indent, or a direct /
      // manual procurement requirement — so a single RFQ can mix items from
      // several BOQs, several indents and manual entries. `source` is the
      // source type (boq | indent | manual); `sourceRef` is the BOQ register
      // ref or the indent (PR) ref the item came from; the rest are the
      // item's own description, spec, UOM, quantity, outstanding balance and
      // required delivery date. Manual rows leave sourceRef blank.
      f('rfqItems', 'RFQ items', 'table', {
        tableColumns: ['source', 'sourceRef', 'itemCode', 'description', 'specs', 'uom', 'qty', 'availableBalance', 'deliveryDate', 'remarks'],
        listColumn: false,
        sortOrder: 90,
      }),
      // The client's BOQ Indent Desk invites suppliers on the RFQ itself and
      // records their quote terms; the comparative statement builds its grid
      // and the commercial ranking from these rows.
      f('suppliers', 'Suppliers invited', 'table', {
        tableColumns: ['s', 'contact', 'phone'],
        listColumn: false,
        sortOrder: 91,
      }),
      f('supTerms', 'Supplier terms', 'table', {
        // Per-supplier quotation terms: { s, pay, days, valid, gst, freight }.
        tableColumns: ['s', 'pay', 'days', 'valid', 'gst', 'freight'],
        listColumn: false,
        sortOrder: 92,
      }),
      // Head fields the desk's New RFQ dialog carries: the print sheet shows
      // date, delivery site, subject and the terms printed on the RFQ.
      // Plain text, dd-mm-yyyy: the desk shows and stores the date as the
      // operator typed it. No ISO conversion anywhere — it prints as-is.
      f('rfqDate', 'Date', 'text', {
        listColumn: false,
        sortOrder: 93,
      }),
      f('deliverySite', 'Delivery site', 'text', {
        listColumn: false,
        sortOrder: 94,
      }),
      f('subject', 'Subject', 'text', {
        listColumn: false,
        sortOrder: 95,
      }),
      f('rfqTerms', 'Terms printed on the RFQ', 'textarea', {
        defaultValue: 'Rates inclusive of delivery at site. GST extra as applicable. Quotation valid for 30 days.',
        listColumn: false,
        sortOrder: 96,
      }),
      // Attachments (drawing, spec, client letter) the desk uploads on the
      // New RFQ form; each descriptor rides on the row like any 'files' field.
      f('files', 'Attachments', 'files', {
        listColumn: false,
        sortOrder: 97,
      }),
    ],
  },
  {
    // RFQ quotes: one row per vendor response to an RFQ. The comparison view
    // groups these by the RFQ's BOQ ref so the lowest quote and lowest total
    // are visible on one screen, and the RFQ register's offersReceived count
    // can be derived from this table at read time.
    key: 'rfq_quotes',
    label: 'RFQ quotes',
    description: 'Vendor quotations received against an RFQ, with rate, quantity, delivery and payment terms — the comparison table.',
    permissionModule: 'procurement',
    suite: 'epc',
    icon: 'send',
    refPrefix: 'RQ',
    titleField: 'vendor',
    fields: [
      // Live pickers: the quote's RFQ comes off the RFQ register and the
      // vendor off the vendor master. boqRef is optional — the quote form no
      // longer carries a BOQ-line picker (removed so a vendor can describe
      // its own quotation), so a blank ref must not 422 the save. The
      // free-text description / unit / BOQ-qty fields persist that vendor's
      // own words; they were absent from the type before, so their values
      // were silently dropped on save.
      f('rfqRef', 'RFQ reference', 'select', { required: true, listColumn: true, sortOrder: 10, optionsFrom: 'rfq_registers' }),
      f('boqRef', 'BOQ reference', 'select', { required: false, listColumn: true, sortOrder: 12, optionsFrom: 'boq_register', optionsFromScope: 'project' }),
      f('boqItemDesc', 'Quotation description', 'text', { required: false, listColumn: false, sortOrder: 14 }),
      f('boqUnit', 'Unit', 'text', { required: false, listColumn: false, sortOrder: 15 }),
      f('boqQty', 'BOQ quantity', 'number', { required: false, min: 0, align: 'right', listColumn: false, sortOrder: 16 }),
      f('vendor', 'Vendor', 'select', { required: true, listColumn: true, sortOrder: 20, optionsFrom: 'vendor_master' }),
      f('quoteDate', 'Quote date', 'date', { listColumn: true, sortOrder: 30 }),
      f('validThrough', 'Valid through', 'date', { listColumn: false, sortOrder: 40 }),
      f('unitRate', 'Unit rate (₹)', 'currency', { align: 'right', required: true, listColumn: true, sortOrder: 50 }),
      f('quantity', 'Qty offered', 'number', { align: 'right', min: 0, listColumn: true, sortOrder: 60 }),
      f('totalAmount', 'Total amount (₹)', 'currency', { align: 'right', listColumn: true, sortOrder: 70 }),
      f('deliveryDays', 'Delivery (days)', 'number', { align: 'right', min: 0, listColumn: true, sortOrder: 80 }),
      f('paymentTerms', 'Payment terms', 'text', { listColumn: false, sortOrder: 90 }),
      f('remarks', 'Remarks', 'text', { listColumn: false, sortOrder: 100 }),
      f('status', 'Status', 'status', {
        options: ['Received', 'Under evaluation', 'Accepted', 'Rejected'],
        required: true, defaultValue: 'Received', align: 'right', listColumn: true, sortOrder: 110,
      }),
      f('rank', 'Rank', 'number', { align: 'right', listColumn: true, sortOrder: 120 }),
    ],
  },

  {
    key: 'technical_evaluations',
    label: 'Technical / commercial evaluation',
    description: 'Technical and commercial bid comparison against the RFQ, with the recommended vendor and negotiation note.',
    permissionModule: 'procurement',
    suite: 'epc',
    icon: 'check',
    refPrefix: 'TEV',
    titleField: 'rfqRef',
    fields: [
      f('rfqRef', 'RFQ reference', 'select', { required: true, listColumn: true, sortOrder: 10, optionsFrom: 'rfq_registers' }),
      f('item', 'Item / scope', 'text', { required: true, listColumn: true, sortOrder: 20 }),
      f('vendorsEvaluated', 'Vendors evaluated', 'number', { align: 'right', listColumn: true, sortOrder: 30 }),
      f('technicalScore', 'Top technical score', 'text', { listColumn: false, sortOrder: 40 }),
      f('commercialScore', 'Top commercial score', 'text', { listColumn: false, sortOrder: 50 }),
      f('recommendedVendor', 'Recommended vendor', 'select', { required: true, listColumn: true, sortOrder: 60, optionsFrom: 'vendor_master' }),
      f('recommendation', 'Recommendation', 'text', { listColumn: false, sortOrder: 70 }),
      f('negotiation', 'Negotiation note', 'text', { listColumn: false, sortOrder: 80 }),
      f('status', 'Status', 'status', {
        options: ['In progress', 'Technical cleared', 'Commercial cleared', 'Vendor recommended', 'Approved for PO', 'Rejected'],
        required: true, defaultValue: 'In progress', align: 'right', listColumn: true, sortOrder: 90,
      }),
    ],
  },

  {
    // Client's "BOQ Indent Desk" comparative statement: one row per RFQ.
    // Technical evaluation runs first — marks against weighted criteria, a
    // recorded decision per supplier, then a named clearance. Only a cleared
    // evaluation releases the commercial comparison, and only qualified
    // suppliers are compared on landed price. The screen is
    // frontend/src/app/(dashboard)/epc/comparative/page.tsx; the maths live
    // in frontend/src/lib/comparative.ts.
    key: 'comparative_statements',
    label: 'Comparative statement',
    description:
      'Two-stage comparison of the quotations on an RFQ: weighted technical evaluation with a named clearance, then commercial comparison of the qualified suppliers on landed price. Awards feed the PO module.',
    permissionModule: 'procurement',
    suite: 'epc',
    icon: 'check',
    refPrefix: 'CST',
    titleField: 'rfqNo',
    fields: [
      f('rfqRef', 'RFQ reference', 'text', { required: true, listColumn: true, sortOrder: 10 }),
      f('rfqNo', 'RFQ no', 'text', { required: true, listColumn: true, sortOrder: 11 }),
      f('subject', 'Subject', 'text', { listColumn: false, sortOrder: 12 }),
      f('cutoff', 'Qualifying score (%)', 'number', {
        defaultValue: '60',
        align: 'right',
        listColumn: false,
        sortOrder: 20,
      }),
      f('criteria', 'Evaluation criteria', 'table', {
        // One row per criterion: { id, name, max, min, must } — a weighted
        // score with a mandatory floor. The screen ships a seven-criterion
        // default; the operator edits before the evaluation is cleared.
        tableColumns: ['id', 'name', 'max', 'min', 'must'],
        listColumn: false,
        sortOrder: 21,
      }),
      f('marks', 'Technical marks', 'table', {
        // Flat supplier × criterion marks: { s, c, v } — one row per
        // (supplier, criterion) pair that carries marks.
        tableColumns: ['s', 'c', 'v'],
        listColumn: false,
        sortOrder: 22,
      }),
      f('decision', 'Supplier decisions', 'table', {
        // { supplier, decision, remark }; decision is 'Qualified' or
        // 'Disqualified'; a remark is required where the decision departs
        // from the recommended result.
        tableColumns: ['supplier', 'decision', 'remark'],
        listColumn: false,
        sortOrder: 23,
      }),
      f('terms', 'Commercial terms', 'table', {
        // Per-supplier quote terms: { s, gst, freight } — the GST % and
        // freight / other charges that roll the basic total to the landed one.
        tableColumns: ['s', 'gst', 'freight'],
        listColumn: false,
        sortOrder: 24,
      }),
      f('cleared', 'Technical clearance', 'boolean', { listColumn: false, sortOrder: 30 }),
      f('clearedBy', 'Cleared by', 'text', { listColumn: true, sortOrder: 31 }),
      f('clearedOn', 'Cleared on', 'date', { listColumn: false, sortOrder: 32 }),
      f('clearanceRemark', 'Clearance remarks', 'textarea', { listColumn: false, sortOrder: 33 }),
      // Set when an RFQ needs no technical evaluation: the commercial
      // comparison opens for every invited supplier, no marks/decisions.
      f('skipTech', 'Technical stage skipped', 'boolean', { listColumn: false, sortOrder: 34 }),
      f('status', 'Status', 'status', {
        options: ['In progress', 'Cleared', 'Commercial only', 'Awarded'],
        required: true, defaultValue: 'In progress', align: 'right', listColumn: true, sortOrder: 40,
      }),
    ],
  },
  {
    // Award lines: one row per item awarded from a comparative statement.
    // The vendor and the rate here are what the PO module inherits — the
    // "move to the PO module faster" handoff: the screen's "Create POs"
    // button writes a purchase_orders row per award line with the supplier
    // and awarded rate already in place.
    key: 'award_lines',
    label: 'Award lines',
    description:
      'Item awards from a comparative statement: the awarded vendor, rate and amount per BOQ line. Feeds the PO module.',
    permissionModule: 'procurement',
    suite: 'epc',
    icon: 'check',
    refPrefix: 'AWD',
    titleField: 'boqRef',
    fields: [
      f('rfqRef', 'RFQ reference', 'text', { required: true, listColumn: true, sortOrder: 10 }),
      f('rfqNo', 'RFQ no', 'text', { listColumn: true, sortOrder: 11 }),
      f('boqRef', 'BOQ reference', 'text', { required: true, listColumn: true, sortOrder: 12 }),
      f('item', 'Item description', 'text', { listColumn: true, sortOrder: 13 }),
      f('qty', 'Qty', 'number', { align: 'right', listColumn: true, sortOrder: 14 }),
      f('vendor', 'Awarded to', 'text', { required: true, listColumn: true, sortOrder: 15 }),
      f('awardedRate', 'Awarded rate (₹)', 'currency', { align: 'right', listColumn: true, sortOrder: 16 }),
      f('amount', 'Awarded amount (₹)', 'currency', { align: 'right', listColumn: true, sortOrder: 17 }),
      f('rank', 'Rank', 'text', { listColumn: false, sortOrder: 18 }),
      f('poRef', 'PO reference', 'text', { listColumn: false, sortOrder: 19 }),
      f('remarks', 'Remarks', 'text', { listColumn: false, sortOrder: 20 }),
      // 6.2: the award is live (Awarded) while the order stands — it is
      // marked on issue, cancelled on cancel or reopen-to-draft, and
      // re-marked when the order is issued again.
      f('status', 'Award status', 'status', {
        options: ['Awarded', 'Cancelled'],
        required: true, defaultValue: 'Awarded', align: 'right', listColumn: false, sortOrder: 21,
      }),
    ],
  },

  {
    // SOP/PROC/CBG/001 Addendum A: Raise PO sits between Technical &
    // commercial evaluation and the Expediting log. A PO is created from the
    // approved TBA + CC: the vertical is mandatory and one vertical per PO,
    // Capex needs the project WBS and asset / equipment tag, Opex needs the
    // cost centre and expense head, a budget check runs, approval follows the
    // matrix, then the PO is released and locked (change route = amendment).
    key: 'raise_po',
    label: 'Raise PO',
    description:
      'PO creation from an approved TBA + CC (SOP/PROC/CBG/001). Mandatory Capex / Opex vertical, one per PO: Capex carries the project WBS and asset tag, Opex the cost centre and expense head. Budget check, matrix approval, release and lock.',
    permissionModule: 'procurement',
    suite: 'epc',
    icon: 'cart',
    refPrefix: 'CPX',
    titleField: 'poNo',
    fields: [
      f('poNo', 'PO no', 'text', { required: true, listColumn: true, sortOrder: 10 }),
      f('tbaRef', 'TBA reference', 'text', { required: true, listColumn: true, sortOrder: 20 }),
      f('ccRef', 'CC reference', 'text', { listColumn: true, sortOrder: 21 }),
      f('vendor', 'Vendor', 'select', { required: true, listColumn: true, sortOrder: 22, optionsFrom: 'vendor_master' }),
      f('vertical', 'Vertical', 'select', {
        options: ['Capex', 'Opex'],
        required: true, listColumn: true, sortOrder: 30,
      }),
      f('wbsCode', 'Project WBS (Capex)', 'text', { listColumn: false, sortOrder: 40 }),
      f('assetTag', 'Asset / equipment tag (Capex)', 'text', { listColumn: false, sortOrder: 41 }),
      f('costCentre', 'Cost centre (Opex)', 'text', { listColumn: false, sortOrder: 42 }),
      f('expenseHead', 'Expense head (Opex)', 'text', { listColumn: false, sortOrder: 43 }),
      // Material section, client log: the PO carries the material it buys so
      // a GRN raised against it reflects the item and quantity automatically,
      // and the PO can be closed for that material with the received quantity.
      f('item', 'Item / material', 'text', { required: true, listColumn: true, sortOrder: 45 }),
      f('quantity', 'PO quantity', 'number', { align: 'right', min: 0, listColumn: true, sortOrder: 46 }),
      f('receivedQty', 'Received qty (from GRNs)', 'number', { align: 'right', min: 0, listColumn: true, sortOrder: 47 }),
      f('value', 'PO value (₹L)', 'currency', { align: 'right', listColumn: true, sortOrder: 50 }),
      // WIP Finance report (client): the commitment column is read per
      // discipline, so the PO carries it.
      f('discipline', 'Discipline', 'select', {
        options: ['Process', 'Civil', 'Mechanical', 'Electrical', 'Instrumentation', 'Commissioning'],
        defaultValue: 'Process',
        listColumn: false,
        sortOrder: 49,
      }),
      f('budgetChecked', 'Budget check', 'select', {
        options: ['Within budget', 'Over budget — escalated', 'Not applicable'],
        required: true, defaultValue: 'Within budget', listColumn: true, sortOrder: 60,
      }),
      f('promised', 'Promised delivery', 'date', { listColumn: true, sortOrder: 70 }),
      f('status', 'Status', 'status', {
        options: ['Draft', 'Waiting for approvals', 'Under approval', 'Returned', 'Approved', 'Released', 'Locked', 'Closed', 'Rejected'],
        required: true, defaultValue: 'Draft', align: 'right', listColumn: true, sortOrder: 80,
      }),
      // The raised PO carries its support document (TBA/CC extract, vendor
      // quote, drawing) — doc/pdf/img, one file, optional on the form.
      f('supportDoc', 'Support document (PDF/image)', 'file', {
        listColumn: false,
        sortOrder: 90,
      }),
    ],
  },

  {
    key: 'expediting_logs',
    label: 'Expediting log',
    description: 'Vendor promise vs actual delivery, with delay, action and escalation, tracked against the PO until the goods land.',
    permissionModule: 'procurement',
    suite: 'epc',
    icon: 'clock',
    refPrefix: 'EXP',
    titleField: 'poRef',
    fields: [
      f('poRef', 'PO reference', 'text', { required: true, listColumn: true, sortOrder: 10 }),
      // CR-29/31: the service line + the logistics tail. Once dispatch
      // clearance (MDDC) is issued the row carries the transporter, the
      // movement document and expected/actual arrival; the GRN it feeds is
      // linked by ref so the expediting log and the goods receipt stay one
      // record of the delivery.
      f('serviceLine', 'Service line', 'select', {
        options: ['EPC', 'PMC', 'EPTP', 'O&M'],
        required: true,
        defaultValue: 'EPC',
        listColumn: true,
        sortOrder: 11,
      }),
      f('item', 'Item', 'text', { required: true, listColumn: true, sortOrder: 20 }),
      f('vendor', 'Vendor', 'select', { listColumn: true, sortOrder: 30, optionsFrom: 'vendor_master' }),
      f('transporter', 'Transporter', 'text', { listColumn: false, sortOrder: 41 }),
      f('lrNo', 'LR / e-way bill no', 'text', { listColumn: false, sortOrder: 42 }),
      f('promisedDate', 'Promised delivery', 'date', { listColumn: true, sortOrder: 40 }),
      f('expectedDate', 'Expected delivery', 'date', { listColumn: true, sortOrder: 50 }),
      f('dispatchDate', 'Dispatch date', 'date', { listColumn: true, sortOrder: 51 }),
      f('actualArrival', 'Actual arrival', 'date', { listColumn: true, sortOrder: 52 }),
      f('grnRef', 'Linked GRN', 'text', { listColumn: true, sortOrder: 53 }),
      f('delayDays', 'Delay (days)', 'number', { align: 'right', listColumn: true, sortOrder: 60 }),
      f('action', 'Expediting action', 'text', { listColumn: false, sortOrder: 70 }),
      f('escalated', 'Escalated', 'boolean', { listColumn: false, sortOrder: 80 }),
      f('status', 'Status', 'status', {
        options: ['On track', 'Dispatched', 'Delayed', 'Escalated', 'Delivered', 'Closed'],
        required: true, defaultValue: 'On track', align: 'right', listColumn: true, sortOrder: 90,
      }),
    ],
  },

  {
    // CR-27: the procurement plan. Each line back-calculates the PO issue
    // date from the required-on-site (PERT) date minus manufacturing,
    // inspection and transit lead times, so a PO that should be placed now
    // reads red instead of discovered late on site.
    key: 'procurement_plan',
    label: 'Procurement plan',
    description:
      'PO back-calculation: required-on-site date per line, lead times, and the derived PO issue date. Overdue lines flag in the procurement plan screen.',
    permissionModule: 'procurement',
    suite: 'epc',
    icon: 'calendar',
    refPrefix: 'PLN',
    titleField: 'item',
    fields: [
      f('item', 'Item', 'text', { required: true, listColumn: true, sortOrder: 10 }),
      f('boqRef', 'BOQ ref', 'text', { listColumn: true, sortOrder: 20 }),
      f('serviceLine', 'Service line', 'select', {
        options: ['EPC', 'PMC', 'EPTP', 'O&M'],
        defaultValue: 'EPC', listColumn: true, sortOrder: 30,
      }),
      // WIP Finance report (client): the remaining-order-plan column is
      // read per discipline, so the plan line carries it.
      f('discipline', 'Discipline', 'select', {
        options: ['Process', 'Civil', 'Mechanical', 'Electrical', 'Instrumentation', 'Commissioning'],
        defaultValue: 'Process',
        listColumn: false,
        sortOrder: 35,
      }),
      f('requiredOnSite', 'Required on site', 'date', { required: true, listColumn: true, sortOrder: 40 }),
      f('manufacturingDays', 'Manufacturing (days)', 'number', { align: 'right', min: 0, listColumn: true, sortOrder: 50 }),
      f('inspectionDays', 'Inspection (days)', 'number', { align: 'right', min: 0, listColumn: false, sortOrder: 60 }),
      f('transitDays', 'Transit (days)', 'number', { align: 'right', min: 0, listColumn: false, sortOrder: 70 }),
      f('value', 'Value (₹L)', 'currency', { align: 'right', listColumn: true, sortOrder: 80 }),
      f('vendor', 'Vendor', 'select', {
        optionsFrom: 'vendor_master',
        listColumn: true, sortOrder: 90,
      }),
      f('status', 'Status', 'status', {
        options: ['Planned', 'PO issued', 'In transit', 'Received'],
        required: true, defaultValue: 'Planned', align: 'right', listColumn: true, sortOrder: 100,
      }),
    ],
  },
  {
    key: 'vendor_master',
    label: 'Vendor master',
    description:
      'Supplier register (SOP/PROC/CBG/001 Addendum A): identity, GST and statutory registration, bank details, documents and approval status. GSTIN and bank are verified by Finance; the Procurement Head approves; a bank change needs a Finance call-back. Supports RFQ and PO; GRN data feeds Vendor performance.',
    permissionModule: 'procurement',
    suite: 'epc',
    icon: 'users',
    refPrefix: 'VND',
    titleField: 'vendor',
    fields: [
      f('vendor', 'Vendor', 'text', { required: true, listColumn: true, sortOrder: 10 }),
      f('category', 'Category', 'select', {
        options: ['Equipment', 'Material', 'Services', 'Construction', 'IT/Instrumentation', 'Mixed'],
        required: true, listColumn: true, sortOrder: 20,
      }),
      // 4.1: the registered address the purchase section lifts onto the PO
      // draft before issue.
      f('address', 'Address', 'text', { listColumn: false, sortOrder: 25 }),
      f('contact', 'Contact', 'text', { listColumn: true, sortOrder: 30 }),
      f('rating', 'Performance rating', 'select', {
        options: ['Excellent', 'Good', 'Average', 'Poor', 'Critical'],
        defaultValue: 'Good', listColumn: true, sortOrder: 40,
      }),
      f('openPoValue', 'Open PO value (₹L)', 'currency', { align: 'right', listColumn: true, sortOrder: 50 }),
      f('onTimePct', 'On-time delivery %', 'percent', { align: 'right', listColumn: true, sortOrder: 60 }),
      // ── SOP Addendum A: GST fields, Finance-verified ─────────────────
      f('gstin', 'GSTIN', 'text', { required: true, listColumn: true, sortOrder: 70 }),
      f('gstRegType', 'GST registration type', 'select', {
        options: ['Regular', 'Composition', ' Casual taxable', 'Not registered'],
        listColumn: true, sortOrder: 71,
      }),
      f('gstStateCode', 'GST state code', 'text', { listColumn: false, sortOrder: 72 }),
      f('gstCertificate', 'GST certificate', 'file', { listColumn: false, sortOrder: 73 }),
      f('gstValidFrom', 'GST valid from', 'date', { listColumn: false, sortOrder: 74 }),
      // ── Tax and registration ──────────────────────────────────────────
      f('pan', 'PAN', 'text', { listColumn: false, sortOrder: 75 }),
      f('msme', 'MSME / Udyam number', 'text', { listColumn: false, sortOrder: 76 }),
      f('msmeCategory', 'MSME category', 'select', {
        options: ['Micro', 'Small', 'Medium', 'Not applicable'],
        listColumn: false, sortOrder: 77,
      }),
      // ── SOP Addendum A: bank details, Finance-verified ────────────────
      f('bankAccountName', 'Account holder name', 'text', { required: true, listColumn: false, sortOrder: 78 }),
      f('bankName', 'Bank', 'text', { listColumn: false, sortOrder: 79 }),
      f('bankBranch', 'Branch', 'text', { listColumn: false, sortOrder: 80 }),
      f('bankAccountNo', 'Account number', 'text', { required: true, listColumn: false, sortOrder: 81 }),
      f('ifsc', 'IFSC', 'text', { required: true, listColumn: false, sortOrder: 82 }),
      f('accountType', 'Account type', 'select', {
        options: ['Current', 'Savings'],
        defaultValue: 'Current', listColumn: false, sortOrder: 83,
      }),
      f('cancelledCheque', 'Cancelled cheque', 'file', { listColumn: false, sortOrder: 84 }),
      f('remark', 'Remark', 'text', { listColumn: false, sortOrder: 85 }),
      // SOP status flow: Draft -> Finance verified (GSTIN and bank) ->
      // Procurement Head approved -> Active. Blacklist sits outside the
      // approval ladder.
      f('status', 'Status', 'status', {
        options: ['Draft', 'Finance verified', 'Procurement Head approved', 'Active', 'Blacklisted'],
        required: true, defaultValue: 'Draft', align: 'right', listColumn: true, sortOrder: 90,
      }),
    ],
  },

  // 4.1: "Our company GSTIN is entered once under Company and project in
  // the Print and export tab and appears on every PO." The company row is
  // written once there and read onto every PO print; it is not a
  // project-scoped register.
  {
    key: 'company_profile',
    label: 'Company profile',
    description:
      'The company identity printed on issue documents. The GSTIN is entered once under Company and project in the Print and export tab; it rides on every PO print.',
    permissionModule: 'procurement',
    suite: 'epc',
    icon: 'building',
    refPrefix: 'COP',
    titleField: 'company',
    fields: [
      f('company', 'Company', 'text', {
        required: true,
        listColumn: true,
        sortOrder: 10,
      }),
      f('gstNo', 'Company GSTIN', 'text', {
        listColumn: true,
        sortOrder: 20,
      }),
      f('address', 'Registered address', 'text', {
        listColumn: false,
        sortOrder: 30,
      }),
      f('defaultTerms', 'Default terms', 'textarea', {
        // 5.3(e): "Save these as default terms" writes the present clause
        // list here; every new PO draft starts from it. Orders already
        // made keep their own copy and are not changed.
        listColumn: false,
        sortOrder: 40,
      }),
    ],
  },

  // CR-28: the Approved Vendor List. A vendor (from the Vendor master, live)
  // is recommended for a category + service scope; the entry is sent to the
  // client for approval through the existing client_approvals mechanism —
  // no new flow. Client approval adds the vendor to the AVL for that scope.
  {
    key: 'avl_register',
    label: 'Approved vendor list',
    description:
      'CR-28: AVL recommendation. A Vendor-master vendor, a category and the service scope it covers. Sent to the client for approval (a client_approvals row, sourceRegister avl_register, item type AVL); the client decision flips this row, and an approved entry is an AVL vendor for that scope.',
    permissionModule: 'procurement',
    suite: 'epc',
    icon: 'award',
    refPrefix: 'AVL',
    titleField: 'vendor',
    fields: [
      // Live Vendor master: the AVL only lists vendors that exist in the
      // onboarding register, so a name cannot drift between the two.
      f('vendor', 'Vendor', 'select', {
        required: true, listColumn: true, sortOrder: 10,
        optionsFrom: 'vendor_master',
      }),
      f('category', 'Category', 'select', {
        options: ['Equipment', 'Material', 'Services', 'Construction', 'IT/Instrumentation', 'Mixed'],
        required: true, listColumn: true, sortOrder: 20,
      }),
      // What the vendor is approved for — the client reads this on the AVL.
      f('scopeOfSupply', 'Scope of supply', 'text', {
        required: true, listColumn: false, sortOrder: 30,
      }),
      // CR-28/30: the service line this AVL entry serves; the client
      // approval row carries the same line.
      f('serviceLine', 'Service line', 'select', {
        options: ['EPC', 'PMC', 'EPTP', 'O&M'],
        required: true, defaultValue: 'EPTP', listColumn: true, sortOrder: 40,
      }),
      f('gstNo', 'GSTIN', 'text', { listColumn: false, sortOrder: 50 }),
      f('basis', 'Basis (performance / recommendation)', 'text', {
        listColumn: false, sortOrder: 60,
      }),
      f('clientApprovalRef', 'Client approval ref', 'text', {
        // The client_approvals row (CAL-…) opened for this entry. Written by
        // the operator after sending; the decision sync reads it back.
        listColumn: false, sortOrder: 70,
      }),
      f('status', 'Status', 'status', {
        // Draft -> Under review (sent to client) -> the client decision:
        // Client approved = on the AVL for the scope, Client rejected.
        options: ['Draft', 'Under review', 'Client approved', 'Client rejected'],
        required: true, defaultValue: 'Draft', align: 'right', listColumn: true, sortOrder: 80,
      }),
    ],
  },

  // CR-28: vendor onboarding. A new vendor is proposed (identity, GST, bank,
  // category); Finance verifies GSTIN and bank, the Procurement Head
  // approves. Approval auto-creates the Vendor master row from these
  // fields (same shape as onboarding auto-creates its project). No AVL
  // entry yet — that is the separate client-approval step above.
  {
    key: 'vendor_onboarding',
    label: 'Vendor onboarding',
    description:
      'CR-28: propose a new vendor. Finance verifies GSTIN and bank details, Procurement Head approves; approval opens the vendor in the Vendor master. An AVL recommendation stays its own register and its own client approval.',
    permissionModule: 'procurement',
    suite: 'epc',
    icon: 'user',
    refPrefix: 'VOB',
    titleField: 'vendor',
    fields: [
      f('vendor', 'Vendor', 'text', { required: true, listColumn: true, sortOrder: 10 }),
      f('category', 'Category', 'select', {
        options: ['Equipment', 'Material', 'Services', 'Construction', 'IT/Instrumentation', 'Mixed'],
        required: true, listColumn: true, sortOrder: 20,
      }),
      f('contact', 'Contact', 'text', { required: true, listColumn: true, sortOrder: 30 }),
      f('gstin', 'GSTIN', 'text', { required: true, listColumn: true, sortOrder: 40 }),
      f('bankAccountName', 'Account holder name', 'text', {
        required: true, listColumn: false, sortOrder: 50,
      }),
      f('bankName', 'Bank', 'text', { required: true, listColumn: false, sortOrder: 60 }),
      f('bankAccountNo', 'Account number', 'text', { required: true, listColumn: false, sortOrder: 70 }),
      f('ifsc', 'IFSC', 'text', { required: true, listColumn: false, sortOrder: 80 }),
      f('cancelledCheque', 'Cancelled cheque', 'file', { listColumn: false, sortOrder: 90 }),
      f('status', 'Status', 'status', {
        options: ['Raised', 'Under approval', 'Approved', 'Rejected'],
        required: true, defaultValue: 'Raised', align: 'right', listColumn: true, sortOrder: 100,
      }),
    ],
  },

  {
    key: 'vendor_performance',
    label: 'Vendor performance',
    description:
      '',
    permissionModule: 'procurement',
    suite: 'epc',
    icon: 'gauge',
    refPrefix: 'VPS',
    titleField: 'vendor',
    fields: [
      f('vendor', 'Vendor', 'select', { required: true, listColumn: true, sortOrder: 10, optionsFrom: 'vendor_master' }),
      f('period', 'Review period', 'text', { listColumn: true, sortOrder: 20 }),
      // ── Weighted parameters (weights in %; score 0-100 per parameter) ─
      f('qualityScore', 'Quality — defect rate %', 'percent', { align: 'right', min: 0, max: 100, listColumn: false, sortOrder: 30 }),
      f('onTimeDeliveryPct', 'On-time delivery %', 'percent', { align: 'right', min: 0, max: 100, listColumn: true, sortOrder: 31 }),
      f('costCompetitiveness', 'Cost competitiveness — variance %', 'percent', { align: 'right', listColumn: false, sortOrder: 32 }),
      f('orderFulfilment', 'Order fulfilment rate %', 'percent', { align: 'right', min: 0, max: 100, listColumn: false, sortOrder: 33 }),
      f('responsiveness', 'Responsiveness — avg response', 'number', { align: 'right', listColumn: false, sortOrder: 34 }),
      f('complianceScore', 'Compliance score %', 'percent', { align: 'right', min: 0, max: 100, listColumn: false, sortOrder: 35 }),
      f('servicePerformance', 'Service — SLA adherence %', 'percent', { align: 'right', min: 0, max: 100, listColumn: false, sortOrder: 36 }),
      f('documentationAccuracy', 'Documentation error rate %', 'percent', { align: 'right', min: 0, max: 100, listColumn: false, sortOrder: 37 }),
      // ── Tracked indicators (no weight) ────────────────────────────────
      f('leadTimeDays', 'Lead time — avg days', 'number', { align: 'right', listColumn: false, sortOrder: 40 }),
      f('urgentFulfilmentPct', 'Urgent order fulfilment %', 'percent', { align: 'right', min: 0, max: 100, listColumn: false, sortOrder: 41 }),
      f('paymentTerms', 'Payment / commercial benefit', 'text', { listColumn: false, sortOrder: 42 }),
      f('riskScore', 'Risk and business continuity', 'text', { listColumn: false, sortOrder: 43 }),
      // ── Outcome ───────────────────────────────────────────────────────
      f('overallScore', 'Overall score (0-100)', 'number', { align: 'right', min: 0, max: 100, listColumn: true, sortOrder: 60 }),
      f('grade', 'Rating band', 'select', {
        options: ['Excellent', 'Good', 'Average', 'Poor', 'Critical'],
        defaultValue: 'Good', listColumn: true, sortOrder: 70,
      }),
      f('classification', 'Classification', 'select', {
        options: ['Preferred vendor', 'Approved vendor', 'Improvement required', 'Corrective action required', 'Review / replacement'],
        listColumn: false, sortOrder: 75,
      }),
      f('source', 'Source', 'select', {
        options: ['Auto (PO/GRN/expediting/payment)', 'Manual review'],
        defaultValue: 'Manual review', listColumn: true, sortOrder: 80,
      }),
      f('reviewedBy', 'Reviewed by', 'text', { listColumn: true, sortOrder: 90 }),
      f('reviewedOn', 'Reviewed on', 'date', { listColumn: true, sortOrder: 100 }),
      f('remarks', 'Remarks', 'textarea', { listColumn: false, sortOrder: 110 }),
    ],
  },

  {
    key: 'ra_bills',
    label: 'RA bills',
    description:
      'Milestone and RA billing against certified progress, with retention and collection status.',
    permissionModule: 'billing',
    suite: 'epc',
    icon: 'receipt',
    refPrefix: 'RA',
    titleField: 'milestone',
    fields: [
      f('milestone', 'Milestone / period', 'text', {
        required: true,
        listColumn: true,
        sortOrder: 10,
      }),
      f('gross', 'Gross (₹L)', 'currency', {
        required: true,
        align: 'right',
        listColumn: true,
        sortOrder: 20,
      }),
      f('retention', 'Retention (₹L)', 'currency', {
        align: 'right',
        listColumn: true,
        sortOrder: 30,
      }),
      f('netPayable', 'Net payable (₹L)', 'currency', {
        align: 'right',
        listColumn: true,
        sortOrder: 40,
      }),
      f('dueDate', 'Due date', 'date', {
        listColumn: true,
        sortOrder: 50,
      }),
      f('received', 'Received (₹L)', 'currency', {
        align: 'right',
        defaultValue: '0',
        listColumn: true,
        sortOrder: 60,
      }),
      f('status', 'Status', 'status', {
        options: ['Awaiting certification', 'Certified', 'Overdue', 'Settled', 'Part received'],
        required: true,
        defaultValue: 'Awaiting certification',
        align: 'right',
        listColumn: true,
        sortOrder: 70,
      }),
      f('client', 'Client', 'text', {
        listColumn: false,
        sortOrder: 80,
      }),
      f('measuredQty', 'Measured quantity', 'number', {
        align: 'right',
        listColumn: false,
        sortOrder: 90,
      }),
      f('certifiedBy', 'Certified by', 'text', {
        listColumn: false,
        sortOrder: 100,
      }),
      f('certifiedOn', 'Certified on', 'date', {
        listColumn: false,
        sortOrder: 110,
      }),
      f('retentionReleaseMilestone', 'Retention release milestone', 'text', {
        listColumn: false,
        sortOrder: 120,
      }),
      // RA Bill supporting documents: Excel, Word, image, PDF — any mix.
      // The generic RecordForm uploads each pick, so the attachment surface
      // needs no bespoke component; the field carries the file descriptors.
      f('documents', 'RA Bill documents', 'files', {
        listColumn: false,
        sortOrder: 130,
      }),
    ],
  },
  {
    key: 'collection_receipts',
    label: 'Collection receipts',
    description:
      'Receipts against RA bills: amount, date, reference and the bill it settles. Drives the outstanding figure on the billing screen.',
    permissionModule: 'billing',
    suite: 'epc',
    icon: 'download',
    refPrefix: 'RCPT',
    titleField: 'billRef',
    fields: [
      f('billRef', 'Bill ref', 'text', { required: true, listColumn: true, sortOrder: 10 }),
      f('amount', 'Amount (₹L)', 'currency', { required: true, align: 'right', listColumn: true, sortOrder: 20 }),
      f('receivedOn', 'Received on', 'date', { required: true, listColumn: true, sortOrder: 30 }),
      f('reference', 'Payment reference', 'text', { listColumn: true, sortOrder: 40 }),
      f('method', 'Method', 'select', {
        options: ['NEFT', 'RTGS', 'Cheque', 'Cash', 'Other'],
        defaultValue: 'NEFT',
        listColumn: false,
        sortOrder: 50,
      }),
      f('against', 'Settles', 'select', {
        options: ['Bill', 'Retention release'],
        defaultValue: 'Bill',
        listColumn: false,
        sortOrder: 60,
      }),
      f('status', 'Status', 'status', {
        options: ['Booked', 'Reconciled'],
        required: true,
        defaultValue: 'Booked',
        align: 'right',
        listColumn: true,
        sortOrder: 70,
      }),
    ],
  },
  {
    key: 'billing_followups',
    label: 'Collection follow-ups',
    description:
      'Follow-up log against open bills — who chased it, how, and on which bill.',
    permissionModule: 'billing',
    suite: 'epc',
    icon: 'phone',
    refPrefix: 'FU',
    titleField: 'note',
    fields: [
      f('billRef', 'Bill ref', 'text', {
        required: true,
        listColumn: true,
        sortOrder: 10,
      }),
      f('note', 'Note', 'textarea', {
        required: true,
        listColumn: true,
        sortOrder: 20,
      }),
      f('method', 'Method', 'select', {
        options: ['Call', 'Email', 'Site visit', 'Letter', 'Meeting'],
        defaultValue: 'Call',
        listColumn: true,
        sortOrder: 30,
      }),
      f('raisedBy', 'By', 'text', {
        listColumn: false,
        sortOrder: 40,
      }),
      f('raisedOn', 'Raised on', 'date', {
        listColumn: false,
        sortOrder: 50,
      }),
      f('tone', 'Outcome', 'status', {
        options: ['Unresolved', 'In progress', 'Cleared'],
        required: true,
        defaultValue: 'Unresolved',
        listColumn: true,
        sortOrder: 60,
      }),
    ],
  },
  {
    key: 'dsr_entries',
    label: 'DSR registers',
    description:
      'Daily site report entries. Material booked against an activity, manpower deployed, and hours lost to delay.',
    permissionModule: 'omops',
    suite: 'epc',
    icon: 'clipboard',
    refPrefix: 'DSR',
    titleField: '',
    fields: [
      f('date', 'Date', 'date', { required: true, listColumn: true, sortOrder: 10 }),
      // Client log: the DSR is also part of the activity/task plan. Each row
      // is a main task with an on-demand sub-task list — sub tasks are added
      // only when needed (most tasks have none or one), so the levels are a
      // stored name list, not fixed L1–L4 columns. The row carries one file
      // upload and a percent complete; when approved, the % certifies every
      // named task. The pickers read the project planner's plan, scoped to
      // the DSR's project, and each sub task follows the plan's
      // parent→child links off the previous level.
      // (Older rows keep their legacy subTask/subTaskL2…/filesSubTask… keys;
      // the approval views and progress sync still read those alongside the
      // new subTasks list, so existing DSRs render unchanged.)
      f('planTasks', 'Plan tasks (task, sub tasks, qty, % complete, files)', 'table', {
        listColumn: true,
        sortOrder: 25,
        tableColumns: ['task', 'subTasks', 'files', 'qtyEstimated', 'qtyActual', 'percentComplete'],
        tableColumnSpecs: [
          { key: 'task', label: 'Task', type: 'select', optionsFrom: 'planner', optionsFromScope: 'project', parentCell: '' },
          // On-demand sub-task list: a stored array of task names, each the
          // child of the previous level (first under the task, the rest
          // under the last sub task). Added/removed from the form, so a
          // task with no sub tasks shows just the picker button.
          { key: 'subTasks', label: 'Sub tasks', type: 'subtasks', optionsFrom: 'planner', optionsFromScope: 'project', parentCell: 'task' },
          { key: 'qtyEstimated', label: 'Qty estimated', type: 'number', min: 0 },
          { key: 'qtyActual', label: 'Qty actual', type: 'number', min: 0 },
          { key: 'percentComplete', label: '% complete', type: 'percent', min: 0, max: 100 },
          // One upload per task row — no per-level file columns.
          { key: 'files', label: 'Task files', type: 'files' },
        ],
      }),
      f('item', 'Item', 'text', { listColumn: true, sortOrder: 30 }),
      f('received', 'Received', 'number', { align: 'right', min: 0, listColumn: true, sortOrder: 40 }),
      f('consumed', 'Consumed', 'number', { align: 'right', min: 0, listColumn: true, sortOrder: 50 }),
      f('manpower', 'Manpower', 'number', { align: 'right', min: 0, listColumn: true, sortOrder: 70 }),
      f('hoursLost', 'Hours lost', 'number', { align: 'right', min: 0, listColumn: true, sortOrder: 80 }),
      f('reason', 'Reason', 'textarea', { listColumn: false, sortOrder: 90 }),
      // Client log (item 7): a DSR carries every site photo of the day, not
      // one — the picker takes a whole batch.
      f('images', 'Site images', 'files', { listColumn: false, sortOrder: 95 }),
      // A DSR row moves WIP until it is raised, Requesting while its chain is
      // open, then a single outcome word: Approved, Query raised or Reversed.
      // Client log (item 6): the add form offers exactly one entry word —
      // "Submit for approval". It is not a stored status: create rewrites it
      // to WIP, the chain stamps Requesting, and the full set stays on the
      // edit form, the chips and the validation.
      f('status', 'Status', 'status', {
        options: ['WIP', 'Requesting', 'Approved', 'Rejected', 'Query raised'],
        createOptions: ['Submit for approval'],
        required: true, defaultValue: 'WIP', align: 'right', listColumn: true, sortOrder: 100,
      }),
    ],
  },
  {
    // CR-11: the PM-level daily progress report. One entry per project, per
    // service line, per day. The editable half is typed by the PM; the
    // derived half (planned progress, material received/consumed, pending
    // client inputs) is suggested by the prefill endpoint and confirmed in
    // the form. CR-12: visibleToClient decides what reaches the portal;
    // internal items never do.
    key: 'pm_daily_progress',
    label: 'PM daily progress report',
    description:
      'Project Manager daily progress: physical progress, activities done, plan for tomorrow, manpower, safety and quality, site photos. Pre-filled from the day\'s DSRs.',
    permissionModule: 'project',
    suite: 'shared',
    icon: 'calendar',
    refPrefix: 'DPR',
    titleField: 'date',
    fields: [
      f('date', 'Date', 'date', { required: true, listColumn: true, sortOrder: 10 }),
      f('serviceLine', 'Service line', 'select', {
        options: ['EPC', 'PMC', 'EPTP', 'O&M'],
        required: true,
        defaultValue: 'EPC',
        listColumn: true,
        sortOrder: 20,
      }),
      f('weather', 'Weather / site condition', 'select', {
        options: ['Normal', 'Rain', 'Extreme heat', 'Other'],
        defaultValue: 'Normal',
        listColumn: false,
        sortOrder: 30,
      }),
      f('physicalProgress', 'Overall physical progress %', 'percent', {
        required: true,
        align: 'right',
        listColumn: true,
        sortOrder: 40,
      }),
      f('plannedProgress', 'Planned progress % (as of today)', 'percent', {
        align: 'right',
        listColumn: true,
        sortOrder: 45,
      }),
      f('activitiesDone', 'Activities done today', 'table', {
        tableColumns: ['wbsCode', 'activity', 'qtyDone', 'unit', 'cumulativeQty', 'percentComplete'],
        listColumn: false,
        sortOrder: 50,
      }),
      f('planTomorrow', 'Plan for tomorrow', 'textarea', {
        required: true,
        listColumn: false,
        sortOrder: 60,
      }),
      f('manpower', 'Manpower deployed', 'number', {
        align: 'right', min: 0,
        listColumn: true,
        sortOrder: 70,
      }),
      f('machinery', 'Machinery deployed', 'text', {
        listColumn: false,
        sortOrder: 80,
      }),
      f('materialReceived', 'Material received', 'text', {
        listColumn: false,
        sortOrder: 90,
      }),
      f('materialConsumed', 'Material consumed', 'text', {
        listColumn: false,
        sortOrder: 95,
      }),
      f('hindrances', 'Hindrances / delays', 'table', {
        tableColumns: ['issue', 'hoursLost', 'responsibility', 'action'],
        listColumn: false,
        sortOrder: 100,
      }),
      f('clientInputsPending', 'Client inputs pending', 'number', {
        align: 'right', min: 0,
        listColumn: true,
        sortOrder: 110,
      }),
      f('safety', 'Safety', 'text', {
        listColumn: false,
        sortOrder: 120,
      }),
      f('quality', 'Quality', 'text', {
        listColumn: false,
        sortOrder: 130,
      }),
      f('sitePhotos', 'Site photos', 'file', {
        listColumn: false,
        sortOrder: 140,
      }),
      f('visibleToClient', 'Visible to client', 'boolean', {
        defaultValue: 'true',
        listColumn: true,
        sortOrder: 150,
      }),
      f('status', 'Status', 'status', {
        options: ['Draft', 'Submitted', 'Approved', 'Published to client', 'Returned'],
        required: true,
        defaultValue: 'Draft',
        align: 'right',
        listColumn: true,
        sortOrder: 160,
      }),
    ],
  },
  {
    key: 'cost_budgets',
    label: 'Cost budgets',
    description:
      'Budget per cost category against committed and actual spend. Utilisation, balance and variance are derived.',
    permissionModule: 'billing',
    suite: 'epc',
    icon: 'wallet',
    refPrefix: 'CB',
    titleField: 'category',
    fields: [
      f('category', 'Category', 'select', {
        required: true, listColumn: true, sortOrder: 10,
        options: ['Civil', 'Structural steel', 'Mechanical erection', 'Electrical', 'Instrumentation', 'Piping', 'Commissioning', 'Overheads'],
      }),
      f('budget', 'Budget (₹L)', 'currency', { required: true, align: 'right', listColumn: true, sortOrder: 20 }),
      f('committed', 'Committed (₹L)', 'currency', { align: 'right', listColumn: true, sortOrder: 30 }),
      f('actual', 'Actual (₹L)', 'currency', { align: 'right', listColumn: true, sortOrder: 40 }),
      f('forecast', 'Forecast / EAC (₹L)', 'currency', { align: 'right', listColumn: true, sortOrder: 45 }),
      f('owner', 'Owner', 'text', { listColumn: false, sortOrder: 50 }),
      f('status', 'Status', 'status', {
        options: ['On track', 'Watch', 'Over budget', 'Frozen'],
        required: true, defaultValue: 'On track', align: 'right', listColumn: true, sortOrder: 60,
      }),
    ],
  },
  {
    key: 'cost_bookings',
    label: 'Cost bookings',
    description:
      'Cost booked to a category from invoices, POs and direct charges. Drives the actual column of the budget view.',
    permissionModule: 'billing',
    suite: 'epc',
    icon: 'receipt',
    refPrefix: 'CK',
    titleField: 'description',
    fields: [
      f('date', 'Date', 'date', { required: true, listColumn: true, sortOrder: 10 }),
      f('reference', 'Reference', 'text', { listColumn: true, sortOrder: 20 }),
      f('category', 'Category', 'text', { required: true, listColumn: true, sortOrder: 30 }),
      f('description', 'Description', 'text', { required: true, listColumn: true, sortOrder: 40 }),
      f('bookedBy', 'Booked by', 'text', { listColumn: false, sortOrder: 50 }),
      f('amount', 'Amount (₹L)', 'currency', { required: true, align: 'right', listColumn: true, sortOrder: 60 }),
      f('status', 'Status', 'status', {
        options: ['Booked', 'Reversed', 'Under review'],
        required: true, defaultValue: 'Booked', align: 'right', listColumn: true, sortOrder: 70,
      }),
    ],
  },
  {
    key: 'claims_register',
    label: 'Claims register',
    description:
      'Client and vendor claims: amount, status, due date and resolution. Open claims feed the cost forecast and margin position.',
    permissionModule: 'billing',
    suite: 'epc',
    icon: 'scale',
    refPrefix: 'CLM',
    titleField: 'description',
    fields: [
      f('description', 'Claim', 'text', { required: true, listColumn: true, sortOrder: 10 }),
      f('direction', 'Direction', 'select', {
        options: ['Client claim', 'Vendor claim'],
        required: true, defaultValue: 'Client claim', listColumn: true, sortOrder: 20,
      }),
      f('category', 'Category', 'text', { listColumn: true, sortOrder: 30 }),
      f('amount', 'Amount (₹L)', 'currency', { required: true, align: 'right', listColumn: true, sortOrder: 40 }),
      f('raisedOn', 'Raised on', 'date', { required: true, listColumn: true, sortOrder: 50 }),
      f('dueDate', 'Due date', 'date', { listColumn: true, sortOrder: 60 }),
      f('owner', 'Owner', 'text', { required: true, listColumn: true, sortOrder: 70 }),
      f('resolution', 'Resolution', 'text', { listColumn: false, sortOrder: 80 }),
      f('status', 'Status', 'status', {
        options: ['Open', 'In negotiation', 'Accepted', 'Rejected', 'Closed'],
        required: true, defaultValue: 'Open', align: 'right', listColumn: true, sortOrder: 90,
      }),
    ],
  },
  {
    key: 'work_packages',
    label: 'Work packages',
    description:
      'EVM work packages. Earned value, actual cost and planned value feed the schedule and cost indices. One row per package; project-wise EVM rolls these up from the project start to the selected date.',
    permissionModule: 'sla',
    suite: 'epc',
    icon: 'chart',
    refPrefix: 'WP',
    titleField: 'name',
    fields: [
      f('name', 'Work package', 'text', { required: true, listColumn: true, sortOrder: 10 }),
      f('projectId', 'Project', 'text', { listColumn: true, sortOrder: 11 }),
      f('rule', 'Measurement rule', 'text', { listColumn: true, sortOrder: 20 }),
      f('date', 'As of date', 'date', { listColumn: true, sortOrder: 25 }),
      f('bac', 'BAC (₹L)', 'currency', { required: true, align: 'right', listColumn: true, sortOrder: 30 }),
      f('pctComplete', '% complete', 'percent', { defaultValue: '0', align: 'right', listColumn: true, sortOrder: 40 }),
      f('pv', 'PV (₹L)', 'currency', { align: 'right', listColumn: true, sortOrder: 50 }),
      f('ev', 'EV (₹L)', 'currency', { align: 'right', listColumn: true, sortOrder: 60 }),
      f('ac', 'AC (₹L)', 'currency', { align: 'right', listColumn: true, sortOrder: 70 }),
      f('status', 'Status', 'status', {
        options: ['Not started', 'In progress', 'Ahead', 'Behind', 'Complete'],
        required: true, defaultValue: 'Not started', align: 'right', listColumn: true, sortOrder: 80,
      }),
    ],
  },
  {
    key: 'inventory_stock',
    label: 'Store stock',
    description:
      'Stock on hand in the project store. Balance and stock value are derived from received, issued and returned.',
    permissionModule: 'spares',
    suite: 'epc',
    icon: 'box',
    refPrefix: 'ST',
    titleField: 'item',
    fields: [
      f('item', 'Item', 'text', { required: true, listColumn: true, sortOrder: 10 }),
      f('unit', 'Unit', 'text', { listColumn: true, sortOrder: 20 }),
      f('received', 'Received', 'number', { align: 'right', listColumn: true, sortOrder: 30 }),
      f('issued', 'Issued', 'number', { align: 'right', listColumn: true, sortOrder: 40 }),
      f('returned', 'Returned', 'number', { align: 'right', listColumn: true, sortOrder: 50 }),
      f('rate', 'Rate (₹)', 'currency', { align: 'right', listColumn: false, sortOrder: 60 }),
      f('minStock', 'Min stock', 'number', { align: 'right', listColumn: false, sortOrder: 70 }),
      // Other Requirements (client): the inventory report shows stock per
      // selected date, so a stock line carries the as-of date it was taken.
      f('asOf', 'As of date', 'date', { listColumn: false, sortOrder: 74 }),
      f('remark', 'Remarks', 'text', { listColumn: false, sortOrder: 75 }),
      f('status', 'Status', 'status', {
        options: ['In stock', 'Low stock', 'Out of stock', 'On order'],
        required: true, defaultValue: 'In stock', align: 'right', listColumn: true, sortOrder: 80,
      }),
    ],
  },
  {
    key: 'goods_receipts',
    label: 'Goods receipts',
    description:
      'GRN entries against purchase orders, with item, quantity and inspection outcome.',
    permissionModule: 'spares',
    suite: 'epc',
    icon: 'truck',
    refPrefix: 'GRN',
    titleField: 'item',
    fields: [
      // The vendor list follows the Vendor master live: add a vendor under
      // Procurement and it appears here on the next load, no re-seeding.
      f('vendor', 'Vendor', 'select', {
        required: true, listColumn: true, sortOrder: 10,
        optionsFrom: 'vendor_master',
      }),
      // CR-29: service line the receipt belongs to.
      f('serviceLine', 'Service line', 'select', {
        options: ['EPC', 'PMC', 'EPTP', 'O&M'],
        required: true,
        defaultValue: 'EPC',
        listColumn: false,
        sortOrder: 11,
      }),
      // WIP Finance report (client): the actual column is read per
      // discipline, so the receipt carries it.
      f('discipline', 'Discipline', 'select', {
        options: ['Process', 'Civil', 'Mechanical', 'Electrical', 'Instrumentation', 'Commissioning'],
        defaultValue: 'Process',
        listColumn: false,
        sortOrder: 12,
      }),
      f('item', 'Item', 'text', { required: true, listColumn: true, sortOrder: 20 }),
      f('quantity', 'Qty', 'number', { align: 'right', listColumn: true, sortOrder: 30 }),
      f('receivedOn', 'Date', 'date', { listColumn: true, sortOrder: 40 }),
      // Client log: a GRN is raised against a PO entry. The PO is selected
      // from this project's open purchase orders (project-scoped live
      // options), the item and quantity follow it, and the GRN's Accepted /
      // Part accepted / Rejected status closes the PO for that material with
      // the received quantity — the PO's status flips to Closed.
      f('poRef', 'PO reference', 'select', {
        // A GRN without a PO books nowhere: the delivery roll-up and the
        // payment release both key off this link, so the picker is
        // mandatory — and it shows on the register so the link is visible.
        required: true,
        listColumn: true,
        sortOrder: 50,
        optionsFrom: 'purchase_orders',
        optionsFromScope: 'project',
        // Selecting the PO reflects its item and quantity onto the receipt,
        // so the GRN carries what the PO bought without re-typing.
        optionsFromDetail: { item: 'item', quantity: 'qty' },
      }),
      f('status', 'Status', 'status', {
        options: ['Pending inspection', 'Accepted', 'Part accepted', 'Rejected'],
        required: true, defaultValue: 'Pending inspection', align: 'right', listColumn: true, sortOrder: 60,
      }),
      // Other Requirements (client): the GRN report reads Amount and
      // Remarks per receipt, so the row carries them.
      f('amount', 'Amount (₹L)', 'currency', { align: 'right', listColumn: false, sortOrder: 70 }),
      f('remark', 'Remarks', 'text', { listColumn: false, sortOrder: 80 }),
    ],
  },
  {
    key: 'material_tracking',
    label: 'Material tracking',
    description:
      'BOQ quantity against ordered, received and consumed. Balance and variance are derived on the screen.',
    permissionModule: 'spares',
    suite: 'epc',
    icon: 'list',
    refPrefix: 'MT',
    titleField: 'item',
    fields: [
      f('item', 'Item', 'text', { required: true, listColumn: true, sortOrder: 10 }),
      f('unit', 'Unit', 'text', { listColumn: false, sortOrder: 20 }),
      f('boqQty', 'BOQ qty', 'number', { required: true, align: 'right', listColumn: true, sortOrder: 30 }),
      f('ordered', 'Ordered', 'number', { align: 'right', listColumn: true, sortOrder: 40 }),
      f('received', 'Received', 'number', { align: 'right', listColumn: true, sortOrder: 50 }),
      f('consumed', 'Consumed', 'number', { align: 'right', listColumn: true, sortOrder: 60 }),
      f('status', 'Status', 'status', {
        options: ['On track', 'Short', 'Over ordered', 'Pending order'],
        required: true, defaultValue: 'On track', align: 'right', listColumn: true, sortOrder: 70,
      }),
    ],
  },
  {
    // Matrix row 5: a material issue slip — material leaving the store for a
    // site activity. The store / site confirms the issue, then the PM approves
    // it on every row (KEC confirmed the PM step applies to all issues; the
    // chain is role-driven, no amount band). The register was missing when the
    // chain was seeded; this is the record the chain runs on.
    key: 'material_issue',
    label: 'Material issue',
    description:
      'Material issued from store to a site activity: item, quantity, destination and the confirming and approving parties.',
    permissionModule: 'spares',
    suite: 'epc',
    icon: 'log-out',
    refPrefix: 'MI',
    titleField: 'item',
    fields: [
      // The item is picked from a PO, not typed: selecting the PO reflects its
      // item (and quantity as a starting point) onto the issue, the way the
      // GRN's PO reference does. No hand-typed item name means the variation
      // consumption value can match the issue back to its PO's rate exactly,
      // never by a fuzzy item spelling.
      f('poRef', 'PO reference', 'select', {
        listColumn: true,
        sortOrder: 15,
        optionsFrom: 'purchase_orders',
        optionsFromScope: 'project',
        optionsFromDetail: { item: 'item', quantity: 'qty' },
      }),
      f('item', 'Item', 'text', { required: true, listColumn: true, sortOrder: 10 }),
      f('quantity', 'Qty', 'number', { required: true, align: 'right', min: 0, listColumn: true, sortOrder: 20 }),
      f('unit', 'Unit', 'text', { listColumn: true, sortOrder: 30 }),
      f('activity', 'Destination activity / WBS', 'text', { listColumn: true, sortOrder: 40 }),
      f('requestedBy', 'Requested by', 'text', { required: true, listColumn: true, sortOrder: 50 }),
      f('issuedBy', 'Issued by (store / site)', 'text', { listColumn: true, sortOrder: 60 }),
      f('issuedOn', 'Date', 'date', { listColumn: true, sortOrder: 70 }),
      f('remark', 'Remark', 'textarea', { listColumn: false, sortOrder: 80 }),
      // Other Requirements (client): the consumption report reads Amount
      // per issue, so the row carries it (₹L, whole numbers as everywhere).
      f('amount', 'Amount (₹L)', 'currency', { align: 'right', listColumn: false, sortOrder: 85 }),
      f('status', 'Status', 'status', {
        // Open is the pre-chain word; Requesting is the in-flight word the
        // chain stamps on open; Issued is the approved outcome; Rejected the
        // rejected one.
        options: ['Open', 'Requesting', 'Issued', 'Rejected'],
        required: true, defaultValue: 'Open', align: 'right', listColumn: true, sortOrder: 90,
      }),
    ],
  },
  {
    // Document publication (CR-18): a controlled document released to its
    // distribution list. Compliance reviews, then the PM approves every
    // publication row (KEC confirmed the PM step runs on all rows, so the
    // chain is role-driven — no amount band). The register was missing when
    // the chain was seeded; this is the record the chain runs on.
    key: 'document_publication',
    label: 'Document publication',
    description:
      'Publication of a controlled document to its distribution list: document, revision, distribution and the reviewing and approving parties.',
    permissionModule: 'dms',
    suite: 'epc',
    icon: 'send',
    refPrefix: 'PUB',
    titleField: 'document',
    fields: [
      f('document', 'Document', 'text', { required: true, listColumn: true, sortOrder: 10 }),
      f('docNo', 'Document no.', 'text', { listColumn: true, sortOrder: 20 }),
      f('revision', 'Revision', 'text', { listColumn: true, sortOrder: 30 }),
      f('distribution', 'Distribution list', 'text', { required: true, listColumn: true, sortOrder: 40 }),
      f('publishedBy', 'Published by', 'text', { required: true, listColumn: true, sortOrder: 50 }),
      f('publishedOn', 'Date', 'date', { listColumn: true, sortOrder: 60 }),
      f('remark', 'Remark', 'textarea', { listColumn: false, sortOrder: 70 }),
      f('file', 'Document', 'file', { listColumn: false, sortOrder: 80 }),
      f('status', 'Status', 'status', {
        // Open is the pre-chain word; Requesting is the in-flight word the
        // chain stamps on open; Published is the approved outcome;
        // Rejected the rejected one.
        options: ['Open', 'Requesting', 'Published', 'Rejected'],
        required: true, defaultValue: 'Open', align: 'right', listColumn: true, sortOrder: 90,
      }),
    ],
  },
  {
    key: 'project_documents',
    label: 'Project documents',
    description:
      'Document library for the project — category, version, owner, size and access level.',
    permissionModule: 'dms',
    suite: 'epc',
    icon: 'file-text',
    refPrefix: 'DOC',
    titleField: 'title',
    fields: [
      f('title', 'Document', 'text', { required: true, listColumn: true, sortOrder: 10 }),
      f('category', 'Category', 'select', {
        options: ['Technical', 'Commercial', 'Legal', 'HSE', 'Quality', 'Finance', 'Site', 'Commissioning'],
        defaultValue: 'Technical', listColumn: true, sortOrder: 20,
      }),
      f('version', 'Version', 'text', { listColumn: true, sortOrder: 30 }),
      f('owner', 'Owner', 'text', { listColumn: true, sortOrder: 40 }),
      f('wbs', 'WBS', 'text', { listColumn: true, sortOrder: 45 }),
      f('updatedOn', 'Updated', 'date', { listColumn: true, sortOrder: 50 }),
      f('size', 'Size', 'text', { listColumn: true, sortOrder: 60 }),
      f('access', 'Access', 'status', {
        options: ['Open', 'Restricted', 'Confidential'],
        defaultValue: 'Open', align: 'right', listColumn: true, sortOrder: 70,
      }),
      // The document itself. Optional: a row can be a placeholder for a
      // drawing not yet issued, so leaving this empty is valid.
      f('attachment', 'Attachment', 'file', { listColumn: true, sortOrder: 80 }),
    ],
  },
  {
    key: 'dci_documents',
    label: 'Document control index',
    description:
      'Document Control Index (KEC spec, Critical): every document of the project — master, meta-data and control. What document, who created / reviewed / approved, what revision, when formed, to whom issued, current status; plus FAT / SAT / as-built / SOP / O&M deliverable tracking. Linked to project WBS.',
    permissionModule: 'dms',
    suite: 'epc',
    icon: 'send',
    refPrefix: 'DCI',
    titleField: 'title',
    fields: [
      f('docNo', 'Document no.', 'text', { required: true, listColumn: true, sortOrder: 10 }),
      f('title', 'Title', 'text', { required: true, listColumn: true, sortOrder: 20 }),
      f('docType', 'Document type', 'select', {
        // Client DCI spec col 5: the document class list. Attachments may
        // be .DWG / .PDF / .XLS / .DOCX / .JPEG / .PNG / .JPEG (file field).
        options: ['Dwg', 'PDS', 'Mass Balance', 'PFD', 'BFD', 'P&ID', 'HAZOP', 'Contractual agreement'],
        defaultValue: 'Dwg', listColumn: true, sortOrder: 25,
      }),
      f('wbs', 'WBS', 'text', { listColumn: false, sortOrder: 28 }),
      f('discipline', 'Discipline', 'select', {
        // Client DCI spec col 4: the discipline drop-down list.
        options: ['Process', 'Civil', 'Mechanical', 'Electrical', 'Instrumentation', 'Procurement', 'Finance', 'Legal', 'Commercial', 'General'],
        listColumn: false, sortOrder: 30,
      }),
      f('rev', 'Rev', 'text', { listColumn: false, sortOrder: 40 }),
      // Client DCI spec col 8: purpose is manual entry, not a drop-down.
      f('purpose', 'Purpose', 'text', { listColumn: false, sortOrder: 50 }),
      f('reviewCode', 'Review code', 'select', {
        options: ['A', 'B', 'C', 'D', 'N'],
        align: 'right', listColumn: false, sortOrder: 60,
      }),
      f('createdBy', 'Created by', 'text', { listColumn: false, sortOrder: 65 }),
      f('reviewedBy', 'Reviewed by', 'text', { listColumn: false, sortOrder: 70 }),
      f('approvedBy', 'Approved by', 'text', { listColumn: false, sortOrder: 75 }),
      f('formedOn', 'Formed on', 'date', { listColumn: false, sortOrder: 80 }),
      f('issuedOn', 'Issued on', 'date', { listColumn: true, sortOrder: 85 }),
      f('issuedTo', 'Issued to', 'text', { listColumn: false, sortOrder: 90 }),
      f('clientRemarks', 'Client remarks (revision after remarks)', 'textarea', { listColumn: false, sortOrder: 95 }),
      f('dueBack', 'Due back', 'date', { listColumn: true, sortOrder: 100 }),
      f('transmittal', 'Transmittal', 'text', { listColumn: false, sortOrder: 110 }),
      // Client DCI spec col 11: progress percentage, a drop-down in
      // multiples of 10 from 0 to 100. Off the list (the 7+status cap) —
      // it lives in Details; the derived Variance / Alert columns carry
      // the schedule signal on the list view.
      f('progress', 'Progress %', 'select', {
        options: ['0', '10', '20', '30', '40', '50', '60', '70', '80', '90', '100'],
        defaultValue: '0', align: 'right', listColumn: false, sortOrder: 115,
      }),
      // Client DCI spec col 12: planned submission (calendar). Variance is
      // derived at read time: actual minus planned days.
      f('plannedSubmission', 'Planned submission', 'date', { listColumn: false, sortOrder: 116 }),
      // Client DCI spec col 13: actual submission (calendar input).
      f('actualSubmission', 'Actual submission', 'date', { listColumn: false, sortOrder: 117 }),
      f('status', 'Status', 'status', {
        // Union: the register's own words stay; the client DCI spec's
        // draft / submitted / waiting-for-approval words are added so the
        // spec's drop-down reads verbatim. No replacement.
        options: ['WIP', 'Requesting', 'In client review', 'Awaiting review', 'Issued', 'Overdue', 'Approved', 'Rejected', 'IFC', 'AFC', 'Returned', 'Superseded', 'Withdrawn', 'Draft', 'Submitted', 'Waiting for approval'],
        required: true, defaultValue: 'WIP', align: 'right', listColumn: true, sortOrder: 120,
      }),
      f('file', 'Upload document', 'file', { listColumn: true, sortOrder: 22 }),
    ],
  },
  {
    key: 'dcm_classes',
    label: 'Document control matrix',
    description:
      'Review and approval routing per document class. Who sees it, who approves it, and how long it takes.',
    permissionModule: 'dms',
    suite: 'epc',
    icon: 'grid',
    refPrefix: 'DCM',
    titleField: 'documentClass',
    fields: [
      f('documentClass', 'Document class', 'text', { required: true, listColumn: true, sortOrder: 10 }),
      f('disciplineLead', 'Discipline lead', 'select', { options: ['Yes', 'No'], defaultValue: 'Yes', listColumn: true, sortOrder: 20 }),
      f('projectManager', 'Project manager', 'select', { options: ['Yes', 'No'], defaultValue: 'No', listColumn: true, sortOrder: 30 }),
      f('clientEngineer', 'Client engineer', 'select', { options: ['Yes', 'No'], defaultValue: 'Yes', listColumn: true, sortOrder: 40 }),
      f('clientMgmt', 'Client mgmt', 'select', { options: ['Yes', 'No'], defaultValue: 'No', listColumn: true, sortOrder: 50 }),
      f('statutory', 'Statutory', 'select', { options: ['Yes', 'No'], defaultValue: 'No', listColumn: true, sortOrder: 60 }),
      f('turnaround', 'Turnaround (days)', 'number', { align: 'right', listColumn: true, sortOrder: 70 }),
      f('status', 'Status', 'status', {
        options: ['Active', 'Draft', 'Deprecated'],
        required: true, defaultValue: 'Active', align: 'right', listColumn: true, sortOrder: 80,
      }),
    ],
  },
  {
    key: 'document_versions',
    label: 'Document versions',
    description:
      'Version history for every project document. A new revision is a new row — the prior version is never mutated. Ties a document number and revision to the file, issue date, issuer and the reason for the revision.',
    permissionModule: 'dms',
    suite: 'epc',
    icon: 'git-branch',
    refPrefix: 'DOV',
    titleField: 'docNo',
    fields: [
      f('docNo', 'Document no.', 'text', { required: true, listColumn: true, sortOrder: 10 }),
      f('title', 'Title', 'text', { listColumn: true, sortOrder: 20 }),
      f('rev', 'Revision', 'text', { required: true, listColumn: true, sortOrder: 30 }),
      f('supersedes', 'Supersedes rev', 'text', { listColumn: true, sortOrder: 40 }),
      f('issuedOn', 'Issued on', 'date', { required: true, listColumn: true, sortOrder: 50 }),
      f('issuer', 'Issued by', 'text', { listColumn: true, sortOrder: 60 }),
      f('reason', 'Reason / change note', 'textarea', { listColumn: false, sortOrder: 70 }),
      f('file', 'File', 'file', { listColumn: true, sortOrder: 80 }),
      f('status', 'Status', 'status', {
        options: ['Current', 'Superseded', 'Withdrawn'],
        required: true, defaultValue: 'Current', align: 'right', listColumn: true, sortOrder: 90,
      }),
    ],
  },

  {
    key: 'transmittal_log',
    label: 'Transmittal log',
    description:
      'Each transmittal: document number, revision, recipient, purpose, sent date, due back, response and received date. The full audit trail of who received what and when it came back.',
    permissionModule: 'dms',
    suite: 'epc',
    icon: 'send',
    refPrefix: 'TTL',
    titleField: 'transmittalNo',
    fields: [
      f('transmittalNo', 'Transmittal no.', 'text', { required: true, listColumn: true, sortOrder: 10 }),
      f('docNo', 'Document no.', 'text', { required: true, listColumn: true, sortOrder: 20 }),
      f('title', 'Title', 'text', { listColumn: true, sortOrder: 30 }),
      f('rev', 'Revision', 'text', { listColumn: true, sortOrder: 40 }),
      f('purpose', 'Purpose', 'select', {
        options: ['For approval', 'For information', 'For comment', 'For construction'],
        defaultValue: 'For approval', listColumn: true, sortOrder: 50,
      }),
      f('recipient', 'Received by', 'text', { required: true, listColumn: true, sortOrder: 60 }),
      f('sentOn', 'Sent on', 'date', { required: true, listColumn: true, sortOrder: 70 }),
      f('dueBack', 'Due back', 'date', { listColumn: true, sortOrder: 80 }),
      f('response', 'Response', 'select', {
        options: ['Pending', 'Approved', 'Approved with comments', 'Returned for resubmission', 'Rejected'],
        defaultValue: 'Pending', listColumn: true, sortOrder: 90,
      }),
      f('receivedOn', 'Received on', 'date', { listColumn: true, sortOrder: 100 }),
      f('remarks', 'Remarks', 'textarea', { listColumn: false, sortOrder: 110 }),
      f('status', 'Status', 'status', {
        options: ['Open', 'In review', 'Closed', 'Overdue'],
        required: true, defaultValue: 'Open', align: 'right', listColumn: true, sortOrder: 120,
      }),
    ],
  },

  {
    key: 'project_portfolio',
    label: 'Project portfolio',
    description:
      'Every plant at a glance — contract value, budget, actual cost, EAC and the schedule and cost indices.',
    permissionModule: 'project',
    suite: 'epc',
    icon: 'grid',
    refPrefix: 'PF',
    titleField: 'project',
    fields: [
      f('project', 'Project', 'text', { required: true, listColumn: true, sortOrder: 10 }),
      f('manager', 'Manager', 'text', { listColumn: true, sortOrder: 20 }),
      f('status', 'Status', 'status', {
        options: ['Mobilisation', 'Civil', 'Erection', 'Commissioning', 'Handover', 'Closed'],
        required: true, defaultValue: 'Mobilisation', listColumn: true, sortOrder: 30,
      }),
      f('contract', 'Contract (₹L)', 'currency', { align: 'right', listColumn: true, sortOrder: 40 }),
      f('budget', 'Budget (₹L)', 'currency', { align: 'right', listColumn: true, sortOrder: 50 }),
      f('actual', 'Actual (₹L)', 'currency', { align: 'right', listColumn: true, sortOrder: 60 }),
      f('eac', 'EAC (₹L)', 'currency', { align: 'right', listColumn: true, sortOrder: 70 }),
      f('spi', 'SPI', 'number', { align: 'right', listColumn: true, sortOrder: 80 }),
      f('cpi', 'CPI', 'number', { align: 'right', listColumn: true, sortOrder: 90 }),
      f('criticalPath', 'Critical path', 'percent', { align: 'right', listColumn: true, sortOrder: 100 }),
    ],
  },
  {
    key: 'schedule_milestones',
    label: 'Schedule milestones',
    description:
      'Planned milestone against forecast completion, with owner and physical progress.',
    permissionModule: 'project',
    suite: 'epc',
    icon: 'flag',
    refPrefix: 'MS',
    titleField: 'milestone',
    fields: [
      f('milestone', 'Milestone', 'text', { required: true, listColumn: true, sortOrder: 10 }),
      f('owner', 'Owner', 'text', { listColumn: true, sortOrder: 20 }),
      f('plannedDate', 'Planned', 'date', { required: true, listColumn: true, sortOrder: 30 }),
      f('forecastDate', 'Forecast', 'date', { listColumn: true, sortOrder: 40 }),
      f('progress', 'Progress', 'percent', { defaultValue: '0', align: 'right', listColumn: true, sortOrder: 50 }),
      // CR-06: the certification flow. PM claims completion with evidence;
      // the certifying milestone can point at the payment milestone that goes
      // "Due" on certification so commercial can raise the invoice.
      f('linkedPayment', 'Linked payment milestone', 'text', {
        listColumn: false,
        sortOrder: 65,
      }),
      f('evidence', 'Completion evidence', 'file', {
        // Photos, test report, DSR reference. Required by the flow, not the
        // field engine.
        listColumn: false,
        sortOrder: 70,
      }),
      f('status', 'Status', 'status', {
        options: ['Not started', 'In progress', 'At risk', 'Slipped', 'Completed', 'Completion claimed', 'Client certified', 'Returned by client'],
        required: true, defaultValue: 'Not started', align: 'right', listColumn: true, sortOrder: 60,
      }),
    ],
  },
  {
    key: 'wbs_register',
    label: 'WBS register',
    description:
      'Work Breakdown Structure — the project-to-task hierarchy with discipline, owner and baseline/actual/forecast dates. A node points at its parent so the tree is navigable, not flat.',
    permissionModule: 'engineering',
    suite: 'epc',
    icon: 'tree',
    refPrefix: 'WBS',
    titleField: 'description',
    fields: [
      f('wbsCode', 'WBS code', 'text', { required: true, pattern: '^WBS-', listColumn: true, sortOrder: 10 }),
      f('description', 'Description', 'text', { required: true, listColumn: true, sortOrder: 20 }),
      f('level', 'Level', 'select', {
        options: ['Project', 'Phase', 'Discipline / Area', 'Work Package', 'Activity', 'Task'],
        defaultValue: 'Activity', required: true, listColumn: true, sortOrder: 30,
      }),
      f('parentCode', 'Parent WBS', 'text', { listColumn: true, sortOrder: 40 }),
      f('discipline', 'Discipline', 'select', {
        options: ['Civil', 'Structural', 'Mechanical', 'Electrical', 'Piping', 'I&C', 'General'],
        listColumn: true, sortOrder: 50,
      }),
      f('owner', 'Owner', 'text', { listColumn: true, sortOrder: 60 }),
      f('unit', 'Unit', 'text', { listColumn: false, sortOrder: 70 }),
      f('quantity', 'Quantity', 'number', { align: 'right', min: 0, listColumn: true, sortOrder: 80 }),
      f('rate', 'Rate (₹)', 'currency', { align: 'right', min: 0, listColumn: false, sortOrder: 90 }),
      f('amount', 'Amount (₹L)', 'currency', { align: 'right', listColumn: true, sortOrder: 100 }),
      f('baseStart', 'Baseline start', 'date', { listColumn: true, sortOrder: 110 }),
      f('baseFinish', 'Baseline finish', 'date', { listColumn: true, sortOrder: 120 }),
      f('actualStart', 'Actual start', 'date', { listColumn: false, sortOrder: 130 }),
      f('actualFinish', 'Actual finish', 'date', { listColumn: false, sortOrder: 140 }),
      f('forecastFinish', 'Forecast finish', 'date', { listColumn: true, sortOrder: 150 }),
      f('progress', 'Progress %', 'percent', { align: 'right', defaultValue: '0', min: 0, max: 100, listColumn: true, sortOrder: 160 }),
      f('predecessor', 'Predecessor WBS', 'text', { listColumn: true, sortOrder: 170 }),
      f('relType', 'Relationship', 'select', {
        options: ['FS', 'SS', 'FF', 'SF'],
        defaultValue: 'FS',
        listColumn: false,
        sortOrder: 175,
      }),
      f('lagDays', 'Lag / lead (days)', 'number', { align: 'right', defaultValue: '0', listColumn: false, sortOrder: 180 }),
      f('isCritical', 'Critical path', 'boolean', { listColumn: false, sortOrder: 185 }),
      f('status', 'Status', 'status', {
        options: ['Baseline', 'In progress', 'Completed', 'Frozen'],
        required: true, defaultValue: 'Baseline', align: 'right', listColumn: true, sortOrder: 190,
      }),
      // Planner mirror marker: a row auto-written by the project planner's
      // save carries source='planner'. Only such rows are deactivated when a
      // task disappears from the plan; hand-made rows have no marker and
      // are never touched. Hidden — it is bookkeeping, not a register column.
      f('source', 'Source', 'text', { listColumn: false, sortOrder: 195 }),
    ],
  },
  {
    key: 'baseline_revisions',
    label: 'Baseline revisions',
    description:
      'Approved schedule baseline changes. Each revision is a snapshot with its effective date and the items it changed; the previous version is never deleted.',
    permissionModule: 'engineering',
    suite: 'epc',
    icon: 'git-branch',
    refPrefix: 'BLR',
    titleField: 'revision',
    fields: [
      f('revision', 'Revision no.', 'text', { required: true, listColumn: true, sortOrder: 10 }),
      f('supersedes', 'Supersedes', 'text', { listColumn: true, sortOrder: 20 }),
      f('effectiveDate', 'Effective date', 'date', { required: true, listColumn: true, sortOrder: 30 }),
      f('reason', 'Reason for change', 'text', { required: true, listColumn: false, sortOrder: 40 }),
      f('itemsChanged', 'WBS / milestones changed', 'text', { listColumn: false, sortOrder: 50 }),
      f('approvedBy', 'Approved by', 'text', { listColumn: true, sortOrder: 60 }),
      f('status', 'Status', 'status', {
        options: ['Draft', 'Approved', 'Locked', 'Superseded'],
        required: true, defaultValue: 'Draft', align: 'right', listColumn: true, sortOrder: 70,
      }),
    ],
  },
  {
    key: 'technology_transfer',
    label: 'Technology transfer register',
    description: 'Technology transfer package: each item of the know-how and design basis, its owner, evidence and approval status.',
    permissionModule: 'engineering',
    suite: 'eptp',
    icon: 'flask',
    refPrefix: 'TTI',
    titleField: 'item',
    fields: [
      f('item', 'Item', 'text', { required: true, listColumn: true, sortOrder: 10 }),
      f('owner', 'Owner', 'text', { required: true, listColumn: true, sortOrder: 20 }),
      f('status', 'Status', 'status', {
        options: ['In progress', 'Under review', 'Approved', 'Rejected'],
        required: true, defaultValue: 'In progress', align: 'right', listColumn: true, sortOrder: 30,
      }),
      f('evidence', 'Evidence', 'text', { listColumn: true, sortOrder: 40 }),
      f('notes', 'Notes', 'text', { listColumn: false, sortOrder: 50 }),
    ],
  },
  {
    key: 'engineering_deliverables',
    label: 'Engineering deliverables',
    description: 'Deliverables register: document title, discipline, Rev 0 planned date, Rev A actual, Rev P issued date, and status.',
    permissionModule: 'engineering',
    suite: 'eptp',
    icon: 'file',
    refPrefix: 'EDL',
    titleField: 'documentTitle',
    fields: [
      f('documentNo', 'Doc no.', 'text', { required: true, listColumn: true, sortOrder: 10 }),
      f('documentTitle', 'Document title', 'text', { required: true, listColumn: true, sortOrder: 20 }),
      f('owner', 'Owner', 'text', { required: true, listColumn: true, sortOrder: 25 }),
      f('discipline', 'Discipline', 'select', {
        options: ['Civil', 'Structural', 'Mechanical', 'Electrical', 'Piping', 'Process', ' Instrumentation', 'Architecture'],
        required: true, sortOrder: 30,
      }),
      f('rev0Date', 'Rev 0 date', 'date', { listColumn: true, sortOrder: 40 }),
      f('revADate', 'Rev A date', 'date', { listColumn: true, sortOrder: 50 }),
      f('revPDate', 'Rev P date', 'date', { listColumn: true, sortOrder: 60 }),
      f('plannedDate', 'Planned date', 'date', { listColumn: true, sortOrder: 70 }),
      f('actualDate', 'Actual date', 'date', { listColumn: true, sortOrder: 80 }),
      f('status', 'Status', 'status', {
        options: ['Not started', 'In progress', 'Under review', 'Approved', 'Issued'],
        required: true, defaultValue: 'Not started', align: 'right', listColumn: true, sortOrder: 90,
      }),
    ],
  },
  {
    key: 'drawing_register',
    label: 'Drawing register',
    description: 'Drawing register tracking all discipline-wise drawings with revision, issue date and approval status.',
    permissionModule: 'engineering',
    suite: 'eptp',
    icon: 'layout',
    refPrefix: 'DRG',
    titleField: 'drawingTitle',
    fields: [
      f('drawingNo', 'Drawing no.', 'text', { required: true, listColumn: true, sortOrder: 10 }),
      f('drawingTitle', 'Drawing title', 'text', { required: true, listColumn: true, sortOrder: 20 }),
      f('discipline', 'Discipline', 'select', {
        options: ['Civil', 'Structural', 'Mechanical', 'Electrical', 'Piping', 'I&C'],
        required: true, sortOrder: 30,
      }),
      f('rev', 'Rev', 'text', { listColumn: true, sortOrder: 40 }),
      f('issueDate', 'Issue date', 'date', { listColumn: true, sortOrder: 50 }),
      f('purpose', 'Purpose', 'select', {
        options: ['IFC', 'For approval', 'For review', 'As-built', 'For construction'],
        sortOrder: 60,
      }),
      f('approvedBy', 'Approved by', 'text', { listColumn: false, sortOrder: 80 }),
      f('approvalDate', 'Approval date', 'date', { listColumn: false, sortOrder: 90 }),
      f('status', 'Status', 'status', {
        options: ['Pending', 'Under review', 'Approved', 'Rejected', 'Superseded'],
        required: true, defaultValue: 'Pending', align: 'right', listColumn: true, sortOrder: 100,
      }),
    ],
  },
  {
    key: 'submittals',
    label: 'Submittals',
    description: 'Submittal or transmittal: document reference, revision, transmitted to, date, due date and response status.',
    permissionModule: 'engineering',
    suite: 'eptp',
    icon: 'send',
    refPrefix: 'SUB',
    titleField: 'description',
    fields: [
      f('submittalNo', 'Submittal no.', 'text', { required: true, listColumn: true, sortOrder: 10 }),
      f('description', 'Description', 'text', { required: true, listColumn: true, sortOrder: 20 }),
      f('transmittedTo', 'Transmitted to', 'text', { listColumn: true, sortOrder: 30 }),
      f('ref', 'Reference', 'text', { listColumn: true, sortOrder: 40 }),
      f('rev', 'Rev', 'text', { listColumn: false, sortOrder: 50 }),
      f('transmittedDate', 'Transmitted date', 'date', { listColumn: true, sortOrder: 60 }),
      f('dueDate', 'Due date', 'date', { listColumn: true, sortOrder: 70 }),
      f('responseDate', 'Response date', 'date', { listColumn: true, sortOrder: 80 }),
      f('response', 'Response', 'textarea', { listColumn: false, sortOrder: 85 }),
      f('status', 'Status', 'status', {
        options: ['Pending', 'Under review', 'Approved', 'Approved with comments', 'Rejected'],
        required: true, defaultValue: 'Pending', align: 'right', listColumn: true, sortOrder: 90,
      }),
    ],
  },
  {
    key: 'ifc_documents',
    label: 'IFC control',
    description:
      'Approved-for-construction revision control: only one IFC revision is current per drawing. A new IFC superseded an earlier one, never both.',
    permissionModule: 'engineering',
    suite: 'eptp',
    icon: 'file-text',
    refPrefix: 'IFC',
    titleField: 'drawingNo',
    fields: [
      f('drawingNo', 'Drawing no.', 'text', { required: true, listColumn: true, sortOrder: 10 }),
      f('rev', 'IFC revision', 'text', { required: true, listColumn: true, sortOrder: 20 }),
      f('supersedes', 'Supersedes rev', 'text', { listColumn: true, sortOrder: 30 }),
      f('title', 'Title', 'text', { listColumn: true, sortOrder: 40 }),
      f('discipline', 'Discipline', 'select', {
        options: ['Civil', 'Structural', 'Mechanical', 'Electrical', 'Piping', 'I&C'],
        required: true, sortOrder: 50,
      }),
      f('approvedBy', 'Approved by', 'text', { listColumn: true, sortOrder: 60 }),
      f('approvedDate', 'Approved date', 'date', { listColumn: true, sortOrder: 70 }),
      f('transmittalNo', 'Transmittal no.', 'text', { listColumn: false, sortOrder: 80 }),
      f('status', 'Status', 'status', {
        options: ['IFC current', 'Superseded', 'Withdrawn'],
        required: true, defaultValue: 'IFC current', align: 'right', listColumn: true, sortOrder: 90,
      }),
    ],
  },

  {
    key: 'design_reviews',
    label: 'Design reviews',
    description: 'Internal, client and consultant reviews: comments, responses, outcomes and revision tracking.',
    permissionModule: 'engineering',
    suite: 'eptp',
    icon: 'clipboard',
    refPrefix: 'DRE',
    titleField: 'ref',
    fields: [
      f('ref', 'Review reference', 'text', { required: true, listColumn: true, sortOrder: 10 }),
      f('type', 'Review type', 'select', {
        options: ['Internal', 'Client', 'Consultant'],
        required: true, defaultValue: 'Internal', listColumn: true, sortOrder: 20,
      }),
      f('subject', 'Subject / drawing', 'text', { required: true, listColumn: true, sortOrder: 30 }),
      f('rev', 'Revision reviewed', 'text', { listColumn: true, sortOrder: 40 }),
      f('heldOn', 'Held on', 'date', { listColumn: true, sortOrder: 50 }),
      f('attendees', 'Attendees', 'text', { listColumn: false, sortOrder: 60 }),
      f('comments', 'Comments', 'text', { listColumn: false, sortOrder: 70 }),
      f('response', 'Response', 'text', { listColumn: false, sortOrder: 80 }),
      f('outcome', 'Outcome', 'select', {
        options: ['Approved', 'Approved with comments', 'Rejected', 'Pending'],
        required: true, defaultValue: 'Pending', listColumn: true, sortOrder: 90,
      }),
      f('status', 'Status', 'status', {
        options: ['Open', 'In progress', 'Closed'],
        required: true, defaultValue: 'Open', align: 'right', listColumn: true, sortOrder: 100,
      }),
    ],
  },

  {
    key: 'rfi_register',
    label: 'RFI register',
    description: 'Request for Information: question raised, date, raised by, answered by, answer date and closure status.',
    permissionModule: 'engineering',
    suite: 'eptp',
    icon: 'help-circle',
    refPrefix: 'RFI',
    titleField: 'subject',
    fields: [
      f('rfiNo', 'RFI no.', 'text', { required: true, listColumn: true, sortOrder: 10 }),
      f('subject', 'Subject', 'text', { required: true, listColumn: true, sortOrder: 20 }),
      f('owner', 'Owner', 'text', { required: true, listColumn: true, sortOrder: 35 }),
      f('dueDate', 'Due date', 'date', { listColumn: true, sortOrder: 45 }),
      f('raisedBy', 'Raised by', 'text', { listColumn: true, sortOrder: 30 }),
      f('raisedDate', 'Raised date', 'date', { required: true, listColumn: true, sortOrder: 40 }),
      f('answeredBy', 'Answered by', 'text', { listColumn: true, sortOrder: 50 }),
      f('answerDate', 'Answer date', 'date', { listColumn: true, sortOrder: 60 }),
      f('response', 'Response', 'textarea', { listColumn: false, sortOrder: 65 }),
      f('impact', 'Impact', 'select', {
        options: ['None', 'Minor', 'Moderate', 'Major'],
        sortOrder: 70,
      }),
      f('status', 'Status', 'status', {
        options: ['Open', 'Answered', 'Closed', 'Withdrawn'],
        required: true, defaultValue: 'Open', align: 'right', listColumn: true, sortOrder: 80,
      }),
    ],
  },
  {
    key: 'as_built',
    label: 'As-built register',
    description:
      'As-built documents: final revision of each drawing or document at handover, linked to the drawing no. it supersedes, and the handover status.',
    permissionModule: 'engineering',
    suite: 'eptp',
    icon: 'archive',
    refPrefix: 'ABS',
    titleField: 'docNo',
    fields: [
      f('docNo', 'As-built no.', 'text', { required: true, listColumn: true, sortOrder: 10 }),
      f('title', 'Title', 'text', { required: true, listColumn: true, sortOrder: 20 }),
      f('drawingNo', 'Drawing no. (superseded)', 'text', { listColumn: true, sortOrder: 30 }),
      f('discipline', 'Discipline', 'select', {
        options: ['Civil', 'Structural', 'Mechanical', 'Electrical', 'Piping', 'I&C', 'Process', 'Architecture'],
        listColumn: true, sortOrder: 40,
      }),
      f('finalRev', 'Final rev', 'text', { listColumn: true, sortOrder: 50 }),
      f('issuedOn', 'Issued', 'date', { listColumn: true, sortOrder: 60 }),
      f('approvedBy', 'Approved by', 'text', { listColumn: false, sortOrder: 70 }),
      f('file', 'File', 'file', { listColumn: true, sortOrder: 80 }),
      f('status', 'Status', 'status', {
        options: ['In progress', 'Issued', 'Client accepted', 'Handover complete'],
        required: true, defaultValue: 'In progress', align: 'right', listColumn: true, sortOrder: 90,
      }),
    ],
  },

  {
    key: 'qaqc_inspections',
    label: 'QA/QC inspections',
    description: 'QA/QC inspection log: item, discipline, inspection date, inspector, result, NCR raised flag and closure.',
    permissionModule: 'quality',
    suite: 'epc',
    icon: 'shield',
    refPrefix: 'QIC',
    titleField: 'itemDescription',
    fields: [
      f('inspectionNo', 'Inspection no.', 'text', { required: true, listColumn: true, sortOrder: 10 }),
      f('itemDescription', 'Item / description', 'text', { required: true, listColumn: true, sortOrder: 20 }),
      f('discipline', 'Discipline', 'select', {
        options: ['Civil', 'Structural', 'Mechanical', 'Electrical', 'Piping', 'I&C'],
        required: true, sortOrder: 30,
      }),
      f('inspectionDate', 'Inspection date', 'date', { required: true, listColumn: true, sortOrder: 40 }),
      f('inspector', 'Inspector', 'text', { listColumn: true, sortOrder: 50 }),
      f('result', 'Result', 'select', {
        options: ['Accepted', 'Accepted with observations', 'Rejected', 'Rework required'],
        required: true, defaultValue: 'Accepted', sortOrder: 60,
      }),
      f('ncrRaised', 'NCR raised', 'boolean', { sortOrder: 70 }),
      f('ncrRef', 'NCR ref', 'text', { sortOrder: 75, listColumn: true }),
      // Client log: an NCR can carry a site image so the finding is visible
      // without opening the document. Optional — only set when an NCR is raised.
      f('ncrImage', 'NCR image', 'file', { listColumn: false, sortOrder: 78 }),
      f('closureDate', 'Closure date', 'date', { listColumn: true, sortOrder: 80 }),
      f('status', 'Status', 'status', {
        options: ['Scheduled', 'In progress', 'Passed', 'Failed', 'Closed'],
        required: true, defaultValue: 'Scheduled', align: 'right', listColumn: true, sortOrder: 90,
      }),
    ],
  },
  {
    key: 'itp_plans',
    label: 'Inspection & test plans',
    description:
      'ITP per activity or system: hold/witness points, acceptance criterion, inspector and result. Tied to inspections and commissioning tests.',
    permissionModule: 'quality',
    suite: 'epc',
    icon: 'list-checks',
    refPrefix: 'ITP',
    titleField: 'activity',
    fields: [
      f('activity', 'Activity / system', 'text', { required: true, listColumn: true, sortOrder: 10 }),
      f('discipline', 'Discipline', 'select', {
        options: ['Civil', 'Structural', 'Mechanical', 'Electrical', 'Piping', 'I&C'],
        required: true, sortOrder: 20,
      }),
      f('inspectionPoint', 'Inspection point', 'text', { required: true, listColumn: true, sortOrder: 30 }),
      f('pointType', 'Point type', 'select', {
        options: ['Hold point', 'Witness point', 'Review'],
        required: true, defaultValue: 'Witness point', listColumn: true, sortOrder: 40,
      }),
      f('acceptanceCriterion', 'Acceptance criterion', 'text', { sortOrder: 50 }),
      f('plannedDate', 'Planned date', 'date', { required: true, listColumn: true, sortOrder: 60 }),
      f('actualDate', 'Actual date', 'date', { listColumn: true, sortOrder: 70 }),
      f('inspector', 'Inspector', 'text', { listColumn: true, sortOrder: 80 }),
      f('result', 'Result', 'select', {
        options: ['Not started', 'Passed', 'Failed', 'Passed with defer'],
        defaultValue: 'Not started', listColumn: true, sortOrder: 90,
      }),
      f('status', 'Status', 'status', {
        options: ['Open', 'Passed', 'Failed', 'Closed', 'Deferred'],
        required: true, defaultValue: 'Open', align: 'right', listColumn: true, sortOrder: 100,
      }),
    ],
  },
  {
    key: 'ncr_register',
    label: 'NCR / CAR log',
    description:
      'Non-conformance and corrective action register: cause, corrective action, evidence and closure verification. Open NCRs block handover and closure.',
    permissionModule: 'quality',
    suite: 'epc',
    icon: 'alert-octagon',
    refPrefix: 'NCR',
    titleField: 'headline',
    fields: [
      f('headline', 'NCR / non-conformance', 'text', { required: true, listColumn: true, sortOrder: 10 }),
      f('type', 'Type', 'select', {
        options: ['NCR', 'CAR', 'Defer'],
        required: true, defaultValue: 'NCR', listColumn: true, sortOrder: 20,
      }),
      f('sourceRef', 'Raised from', 'text', { listColumn: true, sortOrder: 30 }),
      f('location', 'Location / area', 'text', { sortOrder: 40 }),
      f('raisedOn', 'Raised on', 'date', { required: true, listColumn: true, sortOrder: 50 }),
      f('cause', 'Root cause', 'textarea', { listColumn: false, sortOrder: 60 }),
      // Client log: three distinct fields, all recorded before the NCR closes —
      // the immediate correction, the corrective action on the root cause, and
      // the preventive action so it cannot recur.
      f('correction', 'Correction (immediate fix)', 'textarea', { listColumn: false, sortOrder: 65 }),
      f('correctiveAction', 'Corrective action', 'textarea', { listColumn: false, sortOrder: 70 }),
      f('preventiveAction', 'Preventive action', 'textarea', { listColumn: false, sortOrder: 75 }),
      f('owner', 'Owner', 'text', { required: true, listColumn: true, sortOrder: 80 }),
      f('dueDate', 'Due date', 'date', { required: true, listColumn: true, sortOrder: 90 }),
      f('closedDate', 'Closed', 'date', { listColumn: true, sortOrder: 100 }),
      f('evidence', 'Evidence', 'file', { listColumn: false, sortOrder: 110 }),
      f('status', 'Status', 'status', {
        options: ['Open', 'In progress', 'Closed', 'Overdue'],
        required: true, defaultValue: 'Open', align: 'right', listColumn: true, sortOrder: 120,
      }),
    ],
  },

  // -------------------------------------------------------------------------
  // Commissioning, handover, warranty and closure registers.
  //
  // These close out the lifecycle: commissioning proves the asset works,
  // handover transfers it to the client, warranty tracks post-handover
  // defects, and closure enforces that money, materials and documents are
  // all settled before a project is marked complete.
  // -------------------------------------------------------------------------
  {
    key: 'commissioning_tests',
    label: 'Commissioning tests',
    description:
      'Pre-commissioning, FAT/SAT and performance test log: system, test, result and defects, tied to the commissioning approval chain.',
    permissionModule: 'quality',
    suite: 'epc',
    icon: 'gauge',
    refPrefix: 'CMT',
    titleField: 'system',
    fields: [
      f('system', 'System / unit', 'text', { required: true, listColumn: true, sortOrder: 10 }),
      f('testType', 'Test type', 'select', {
        options: ['Pre-commissioning', 'FAT', 'SAT', 'Performance test', 'Hydro test', 'Loop check'],
        required: true, defaultValue: 'Pre-commissioning', listColumn: true, sortOrder: 20,
      }),
      f('reference', 'Plan / drawing ref', 'text', { sortOrder: 30 }),
      f('plannedDate', 'Planned date', 'date', { listColumn: true, sortOrder: 40 }),
      f('actualDate', 'Actual date', 'date', { listColumn: true, sortOrder: 50 }),
      f('responsible', 'Responsible', 'text', { listColumn: true, sortOrder: 60 }),
      f('result', 'Result', 'select', {
        options: ['Not started', 'Passed', 'Failed', 'Passed with defer', 'Defer'],
        defaultValue: 'Not started', listColumn: true, sortOrder: 70,
      }),
      f('defects', 'Open defects', 'number', { align: 'right', listColumn: true, sortOrder: 80 }),
      f('remarks', 'Remarks', 'text', { listColumn: false, sortOrder: 90 }),
      f('status', 'Status', 'status', {
        options: ['Not started', 'In progress', 'Passed', 'Failed', 'Deferred', 'Closed'],
        required: true, defaultValue: 'Not started', align: 'right', listColumn: true, sortOrder: 100,
      }),
    ],
  },

  {
    key: 'commissioning_readiness',
    label: 'Commissioning readiness',
    description:
      'Pre-commissioning readiness gate per system: mechanical completion, punch items, spares, trained manpower, safety clearances and documentation, each with a readiness verdict before FAT or SAT is allowed to start.',
    permissionModule: 'quality',
    suite: 'epc',
    icon: 'clipboard-check',
    refPrefix: 'CRD',
    titleField: 'system',
    fields: [
      f('system', 'System / unit', 'text', { required: true, listColumn: true, sortOrder: 10 }),
      f('area', 'Area / location', 'text', { listColumn: true, sortOrder: 20 }),
      f('milestone', 'Gate', 'select', {
        options: ['Mechanical completion', 'Pre-FAT', 'Pre-SAT', 'Ready for trial run', 'Ready for handover'],
        required: true, defaultValue: 'Mechanical completion', listColumn: true, sortOrder: 30,
      }),
      f('mechanicalCompletionPct', 'Mechanical completion %', 'percent', { align: 'right', defaultValue: '0', listColumn: true, sortOrder: 40 }),
      f('openPunchItems', 'Open punch items', 'number', { align: 'right', defaultValue: '0', listColumn: true, sortOrder: 50 }),
      f('sparesReady', 'Spares and consumables ready', 'boolean', { listColumn: true, sortOrder: 60 }),
      f('manpowerTrained', 'Manpower trained', 'boolean', { listColumn: true, sortOrder: 70 }),
      f('safetyClearance', 'Safety clearance taken', 'boolean', { listColumn: true, sortOrder: 80 }),
      f('docsComplete', 'Documentation complete', 'boolean', { listColumn: true, sortOrder: 85 }),
      f('verifiedBy', 'Verified by', 'text', { listColumn: true, sortOrder: 90 }),
      f('verifiedOn', 'Verified on', 'date', { listColumn: true, sortOrder: 100 }),
      f('blockingItems', 'Blocking items', 'textarea', { listColumn: false, sortOrder: 110 }),
      f('status', 'Status', 'status', {
        options: ['Not started', 'In progress', 'Ready', 'Conditional', 'Not ready', 'Waived'],
        required: true, defaultValue: 'Not started', align: 'right', listColumn: true, sortOrder: 120,
      }),
    ],
  },

  {
    key: 'performance_tests',
    label: 'Performance tests',
    description:
      'Performance and guarantee test log: rated parameter, design value, guaranteed value, achieved value, deviation and acceptance verdict for the plant trial run.',
    permissionModule: 'quality',
    suite: 'epc',
    icon: 'activity',
    refPrefix: 'PFT',
    titleField: 'parameter',
    fields: [
      f('parameter', 'Test parameter', 'text', { required: true, listColumn: true, sortOrder: 10 }),
      f('system', 'System / unit', 'text', { listColumn: true, sortOrder: 20 }),
      f('unit', 'Unit', 'text', { listColumn: true, sortOrder: 30 }),
      f('designValue', 'Design value', 'number', { align: 'right', min: 0, listColumn: true, sortOrder: 40 }),
      f('guaranteedValue', 'Guaranteed value', 'number', { align: 'right', min: 0, listColumn: true, sortOrder: 50 }),
      f('achievedValue', 'Achieved value', 'number', { align: 'right', min: 0, listColumn: true, sortOrder: 60 }),
      f('deviationPct', 'Deviation %', 'number', { align: 'right', min: -100, max: 100, listColumn: false, sortOrder: 70 }),
      f('testedOn', 'Tested on', 'date', { listColumn: true, sortOrder: 80 }),
      f('witnessedBy', 'Witnessed by', 'text', { listColumn: true, sortOrder: 90 }),
      f('remarks', 'Remarks', 'textarea', { listColumn: false, sortOrder: 100 }),
      f('result', 'Result', 'select', {
        options: ['Not tested', 'Achieved', 'Partially achieved', 'Not achieved'],
        defaultValue: 'Not tested', listColumn: true, sortOrder: 110,
      }),
      f('status', 'Status', 'status', {
        options: ['Not started', 'In progress', 'Achieved', 'Not achieved', 'Deferred', 'Closed'],
        required: true, defaultValue: 'Not started', align: 'right', listColumn: true, sortOrder: 120,
      }),
    ],
  },

  {
    key: 'handover_items',
    label: 'Handover items',
    description:
      'Punch list, as-built, O&M manual, training and warranty handover: each item tracked to its closure condition before the client accepts.',
    permissionModule: 'project',
    suite: 'epc',
    icon: 'check-circle',
    refPrefix: 'HVO',
    titleField: 'item',
    fields: [
      f('item', 'Item', 'text', { required: true, listColumn: true, sortOrder: 10 }),
      f('category', 'Category', 'select', {
        options: ['Punch list', 'As-built', 'O&M manual', 'Training', 'Warranty', 'Spare parts', 'Client acceptance'],
        required: true, defaultValue: 'Punch list', listColumn: true, sortOrder: 20,
      }),
      f('responsible', 'Responsible', 'text', { listColumn: true, sortOrder: 30 }),
      f('dueDate', 'Due date', 'date', { listColumn: true, sortOrder: 40 }),
      f('closedDate', 'Closed date', 'date', { listColumn: true, sortOrder: 50 }),
      f('evidence', 'Evidence / doc ref', 'text', { sortOrder: 60 }),
      f('status', 'Status', 'status', {
        options: ['Open', 'In progress', 'Closed', 'Accepted', 'Waived'],
        required: true, defaultValue: 'Open', align: 'right', listColumn: true, sortOrder: 70,
      }),
    ],
  },

  {
    key: 'warranty_calls',
    label: 'Warranty / DLP calls',
    description:
      'Post-handover defect and service-call log: call, action, rectification and closure, with a due date so a call is not left open indefinitely.',
    permissionModule: 'project',
    suite: 'epc',
    icon: 'wrench',
    refPrefix: 'WRC',
    titleField: 'callSummary',
    fields: [
      f('callSummary', 'Defect / call', 'text', { required: true, listColumn: true, sortOrder: 10 }),
      f('reportedBy', 'Reported by', 'text', { listColumn: true, sortOrder: 20 }),
      f('reportedOn', 'Reported on', 'date', { listColumn: true, sortOrder: 30 }),
      f('severity', 'Severity', 'select', {
        options: ['Critical', 'Major', 'Minor'],
        required: true, defaultValue: 'Major', listColumn: true, sortOrder: 40,
      }),
      f('warrantyPeriod', 'In warranty?', 'boolean', { listColumn: true, sortOrder: 50 }),
      f('action', 'Rectification action', 'text', { sortOrder: 60 }),
      f('responsible', 'Responsible', 'text', { listColumn: true, sortOrder: 70 }),
      f('dueDate', 'Due date', 'date', { listColumn: true, sortOrder: 80 }),
      f('closedDate', 'Closed date', 'date', { listColumn: true, sortOrder: 90 }),
      f('status', 'Status', 'status', {
        options: ['Open', 'In progress', 'Rectified', 'Closed', 'Escalated'],
        required: true, defaultValue: 'Open', align: 'right', listColumn: true, sortOrder: 100,
      }),
    ],
  },

  {
    key: 'handover_acceptance',
    label: 'Handover acceptance',
    description:
      'Client acceptance gate for a handover milestone: punch list cleared, as-builts issued, O&M manuals and training handed over, spares delivered, and the signed acceptance certificate — each verified before a handover is formally accepted.',
    permissionModule: 'project',
    suite: 'epc',
    icon: 'award',
    refPrefix: 'ACC',
    titleField: 'milestone',
    fields: [
      f('milestone', 'Handover milestone', 'text', { required: true, listColumn: true, sortOrder: 10 }),
      f('clientRep', 'Client representative', 'text', { listColumn: true, sortOrder: 20 }),
      f('kecRep', 'KEC representative', 'text', { listColumn: true, sortOrder: 25 }),
      f('punchCleared', 'Punch list cleared', 'boolean', { listColumn: true, sortOrder: 30 }),
      f('asBuiltIssued', 'As-builts issued', 'boolean', { listColumn: true, sortOrder: 35 }),
      f('omManualsHanded', 'O&M manuals handed over', 'boolean', { listColumn: true, sortOrder: 40 }),
      f('trainingDone', 'Operator training done', 'boolean', { listColumn: true, sortOrder: 45 }),
      f('sparesDelivered', 'Spares delivered', 'boolean', { listColumn: true, sortOrder: 50 }),
      f('acceptanceCertNo', 'Acceptance certificate no.', 'text', { listColumn: true, sortOrder: 60 }),
      f('issuedOn', 'Issued on', 'date', { listColumn: true, sortOrder: 70 }),
      f('remarks', 'Remarks / withheld items', 'textarea', { listColumn: false, sortOrder: 80 }),
      f('status', 'Status', 'status', {
        options: ['In progress', 'Ready for acceptance', 'Accepted with comments', 'Accepted', 'Rejected'],
        required: true, defaultValue: 'In progress', align: 'right', listColumn: true, sortOrder: 90,
      }),
    ],
  },

  {
    key: 'closure_checks',
    label: 'Closure checklist',
    description:
      'Pre-closure gate: financial, material, document and operational items that must all clear before a project may be marked closed. Any open item blocks closure.',
    permissionModule: 'project',
    suite: 'epc',
    icon: 'lock',
    refPrefix: 'CLS',
    titleField: 'area',
    fields: [
      f('area', 'Area', 'text', { required: true, listColumn: true, sortOrder: 10 }),
      f('checkType', 'Type', 'select', {
        options: ['Financial', 'Material', 'Document', 'Operational', 'Final account'],
        required: true, defaultValue: 'Financial', listColumn: true, sortOrder: 20,
      }),
      f('item', 'Item', 'text', { required: true, listColumn: true, sortOrder: 30 }),
      f('owner', 'Owner', 'text', { listColumn: true, sortOrder: 40 }),
      f('dueDate', 'Due date', 'date', { listColumn: true, sortOrder: 50 }),
      f('status', 'Status', 'status', {
        options: ['Open', 'In progress', 'Cleared', 'Blocked'],
        required: true, defaultValue: 'Open', align: 'right', listColumn: true, sortOrder: 60,
      }),
      f('note', 'Note', 'text', { listColumn: false, sortOrder: 70 }),
    ],
  },

  {
    // CR-22/23: the onboarding record that decides which services a client
    // has taken. Commercial raises it; Sr VP Commercial / CEO approve; on
    // approval the project is auto-created from these fields and the chain
    // activates it as usual. Service selection is per-line Opted / Not
    // applicable, at least one Opted.
    key: 'onboarding',
    label: 'Client onboarding',
    description:
      'Onboarding record: client, plant capacity, feedstock, site, service selection. Approving it auto-creates the project and switches the selected lines on.',
    permissionModule: 'project',
    suite: 'backoffice',
    icon: 'door',
    refPrefix: 'ONB',
    titleField: 'projectName',
    fields: [
      f('client', 'Client', 'ref', { refType: 'client', required: true, listColumn: true, sortOrder: 10 }),
      f('projectName', 'Project name', 'text', { required: true, listColumn: true, sortOrder: 20 }),
      f('projectCode', 'Project code', 'text', { required: true, listColumn: true, sortOrder: 30 }),
      f('plantCapacity', 'Plant capacity (TPD)', 'number', { align: 'right', min: 0, listColumn: true, sortOrder: 40 }),
      f('feedstock', 'Feedstock', 'text', { listColumn: true, sortOrder: 50 }),
      f('site', 'Site', 'text', { listColumn: true, sortOrder: 60 }),
      f('contractValue', 'Contract value (₹L)', 'currency', { align: 'right', min: 0, listColumn: true, sortOrder: 70 }),
      f('services', 'Service selection', 'text', {
        // CR-23: one line per service, each "Opted" or "Not applicable",
        // e.g. "PMC: Not applicable, EPC: Opted, EPTP: Opted, Turnkey:
        // Not applicable, O&M: Opted". Turnkey is a composite: selecting it
        // auto-ticks EPTP + PMC. At least one line must be Opted. The
        // auto-create parser maps Opted lines to the enabledStages the
        // project fans out into.
        required: true,
        listColumn: false,
        sortOrder: 80,
      }),
      // Client batch (item 7): the scope of work is captured at onboarding,
      // not only the services a client picked. It flows onto the auto-created
      // project so a planner sees what was bought without opening the CRM.
      f('scopeOfWork', 'Scope of work', 'textarea', {
        listColumn: false,
        sortOrder: 85,
      }),
      // Requirement: the project start date comes from the baseline start
      // decided at onboarding. The auto-create reads this field and puts it
      // on the new project's startDate, which the planner anchors to.
      f('baselineStart', 'Onboarding start', 'date', { listColumn: false, sortOrder: 87 }),
      f('onboardingPayment', 'Onboarding payment received', 'boolean', {
        listColumn: true,
        sortOrder: 90,
      }),
      f('remarks', 'Remarks', 'textarea', { listColumn: false, sortOrder: 100 }),
      f('status', 'Status', 'status', {
        options: ['Raised', 'Under approval', 'Approved', 'Rejected'],
        required: true,
        defaultValue: 'Raised',
        align: 'right',
        listColumn: true,
        sortOrder: 110,
      }),
    ],
  },

  {
    // CR-30: the four procurement flows the matrix is missing. Each flow is
    // its own register row, so the approval engine opens a chain on create
    // and the status syncs back on decision. One row = one request.
    key: 'po_amendments',
    label: 'PO amendment',
    description:
      'Change to a placed PO: value, date or scope. Procurement raises, Commercial/Finance checks, the original PO approver re-sanctions.',
    permissionModule: 'procurement',
    suite: 'epc',
    icon: 'file-edit',
    refPrefix: 'POA',
    titleField: 'poRef',
    fields: [
      // Live PO picker, same engine as the payment releases: the order being
      // amended. No reflect clause — the amendment row carries its own value
      // change, not the PO's.
      f('poRef', 'PO reference', 'select', {
        required: true,
        listColumn: true,
        sortOrder: 10,
        optionsFrom: 'purchase_orders',
        optionsFromScope: 'project',
      }),
      f('amendment', 'Amendment', 'textarea', { required: true, listColumn: false, sortOrder: 20 }),
      f('valueChange', 'Value change (₹L)', 'currency', { align: 'right', listColumn: true, sortOrder: 30 }),
      f('originalApprover', 'Original PO approver', 'text', { required: true, listColumn: true, sortOrder: 40 }),
      // Not required: the status is an engine output, not a raiser input. The
      // form hides the field, and an absent value falls to the default
      // 'Raised' — the chain then stamps 'Under approval' / 'Approved' itself.
      // A required status 400'd every chain-own create ("Status is required").
      f('status', 'Status', 'status', {
        options: ['Raised', 'Under approval', 'Returned', 'Approved', 'Rejected'],
        defaultValue: 'Raised', align: 'right', listColumn: true, sortOrder: 50,
      }),
    ],
  },

  {
    key: 'vendor_payments',
    label: 'Vendor payment release',
    description:
      'Release of a vendor payment: GRN/work verified, Commercial/Finance clears, PMC PMD or CEO sanctions by amount band.',
    permissionModule: 'procurement',
    suite: 'epc',
    icon: 'coins',
    refPrefix: 'VPR',
    titleField: 'poRef',
    fields: [
      // Live PO picker: the order the release is against, off the Purchase
      // orders register — picking it reflects the vendor and the PO value,
      // the way the GRN's PO picker does.
      f('poRef', 'PO reference', 'select', {
        required: true,
        listColumn: true,
        sortOrder: 10,
        optionsFrom: 'purchase_orders',
        optionsFromScope: 'project',
        optionsFromDetail: { vendor: 'vendor', amount: 'value' },
      }),
      f('vendor', 'Vendor', 'select', { required: true, listColumn: true, sortOrder: 11, optionsFrom: 'vendor_master' }),
      f('amount', 'Amount (₹L)', 'currency', { required: true, align: 'right', listColumn: true, sortOrder: 20 }),
      f('basis', 'Release basis', 'select', {
        options: ['GRN verified', 'Work verified', 'Advance'],
        required: true, defaultValue: 'GRN verified', listColumn: true, sortOrder: 30,
      }),
      // Live receipt picker: picking the GRN reflects its vendor and amount
      // onto the release. The stored value is the receipt's picker label
      // (its item) — the auto-opened rows carry the receipt's ref instead,
      // and both words resolve to the same GRN in the dedupe guard.
      f('grnRef', 'Linked GRN', 'select', {
        listColumn: true,
        sortOrder: 40,
        optionsFrom: 'goods_receipts',
        optionsFromScope: 'project',
        optionsFromDetail: { vendor: 'vendor', amount: 'amount' },
      }),
      f('status', 'Status', 'status', {
        options: ['Raised', 'Under approval', 'Returned', 'Approved', 'Rejected', 'Paid'],
        defaultValue: 'Raised', align: 'right', listColumn: true, sortOrder: 50,
      }),
    ],
  },

  {
    key: 'advance_payments',
    label: 'Advance payment to vendor',
    description:
      'Advance before work or delivery. Procurement verifies, Commercial/Finance checks the bank guarantee, CEO sanctions. The guarantee is the risk control.',
    permissionModule: 'procurement',
    suite: 'epc',
    icon: 'coins',
    refPrefix: 'VAP',
    titleField: 'poRef',
    fields: [
      // Live PO picker, the same one the vendor payment release uses: the
      // order the advance is against, off the Purchase orders register —
      // picking it reflects the vendor and the PO value.
      f('poRef', 'PO reference', 'select', {
        required: true,
        listColumn: true,
        sortOrder: 10,
        optionsFrom: 'purchase_orders',
        optionsFromScope: 'project',
        optionsFromDetail: { vendor: 'vendor', amount: 'value' },
      }),
      f('vendor', 'Vendor', 'select', { required: true, listColumn: true, sortOrder: 11, optionsFrom: 'vendor_master' }),
      f('amount', 'Amount (₹L)', 'currency', { required: true, align: 'right', listColumn: true, sortOrder: 20 }),
      // WIP Finance report (client): the actual column is read per
      // discipline, so the advance carries the PO's discipline.
      f('discipline', 'Discipline', 'select', {
        options: ['Process', 'Civil', 'Mechanical', 'Electrical', 'Instrumentation', 'Commissioning'],
        defaultValue: 'Process',
        listColumn: false,
        sortOrder: 25,
      }),
      f('bankGuarantee', 'Bank guarantee checked', 'select', {
        options: ['Yes', 'No'],
        required: true, defaultValue: 'No', listColumn: true, sortOrder: 30,
      }),
      // Not required: chain-stamped word, hidden from the raise form — an
      // absent value falls to the default 'Raised', the chain stamps the rest.
      f('status', 'Status', 'status', {
        options: ['Raised', 'Under approval', 'Returned', 'Approved', 'Rejected'],
        defaultValue: 'Raised', align: 'right', listColumn: true, sortOrder: 40,
      }),
    ],
  },

  // Pre-dispatch inspection (MDDC): the client re-added it to the approval
  // matrix — QA/QC inspects at the vendor works, then the PM clears the
  // dispatch. The register was revived alongside the chain (it was deleted
  // in SOP/PROC/CBG/001 Addendum A, then brought back): Open is the
  // pre-chain word, Requesting the in-flight word the chain stamps, Cleared
  // the approved outcome, Rejected the rejected one.
  {
    key: 'dispatch_clearances',
    label: 'Pre-dispatch inspection',
    description:
      'Pre-dispatch inspection at the vendor works: QA/QC inspects, then the PM approves the dispatch clearance (MDDC).',
    permissionModule: 'quality',
    suite: 'epc',
    icon: 'send',
    refPrefix: 'MDDC',
    titleField: 'item',
    fields: [
      f('item', 'Item / description', 'text', { required: true, listColumn: true, sortOrder: 10 }),
      f('vendor', 'Vendor', 'select', {
        required: true, listColumn: true, sortOrder: 20,
        optionsFrom: 'vendor_master',
      }),
      f('inspectionDate', 'Inspection date', 'date', { required: true, listColumn: true, sortOrder: 30 }),
      f('inspector', 'Inspector', 'text', { listColumn: true, sortOrder: 40 }),
      f('result', 'Inspection result', 'text', { listColumn: false, sortOrder: 50 }),
      f('remark', 'Remark', 'textarea', { listColumn: false, sortOrder: 60 }),
      f('report', 'Inspection report', 'file', { listColumn: false, sortOrder: 70 }),
      f('status', 'Status', 'status', {
        options: ['Open', 'Requesting', 'Cleared', 'Rejected'],
        required: true, defaultValue: 'Open', align: 'right', listColumn: true, sortOrder: 80,
      }),
    ],
  },

  // ── PMC suite: the control registers of the KEC PMC Rev 0 scope (PDF §6) ──
  // Every register is project-scoped: the row carries the projectId, and the
  // PMC dashboard/stage/financial/handover pages derive everything from these
  // rows. Seed overwrites fields on boot; admin edits stay live.
  {
    key: 'stages',
    label: 'Stage register',
    description: 'The 7-stage PMC lifecycle: one row per stage, each with owner, planned and actual dates, gate and status. Stage closure needs its deliverables complete.',
    permissionModule: 'compliance',
    suite: 'pmc',
    icon: 'git-branch',
    refPrefix: 'PST',
    titleField: 'stage',
    fields: [
      f('stage', 'Stage', 'text', { required: true, listColumn: true, sortOrder: 10 }),
      f('objective', 'Objective', 'text', { listColumn: false, sortOrder: 20 }),
      f('gate', 'Primary control / gate', 'text', { listColumn: false, sortOrder: 30 }),
      f('owner', 'Owner', 'text', { listColumn: true, sortOrder: 40 }),
      f('plannedDate', 'Planned date', 'date', { listColumn: true, sortOrder: 50 }),
      f('actualDate', 'Actual date', 'date', { listColumn: true, sortOrder: 60 }),
      f('deliverables', 'Outstanding deliverables', 'text', { listColumn: false, sortOrder: 70 }),
      f('status', 'Status', 'status', {
        options: ['Not Started', 'Active', 'On Hold', 'Completed', 'Not Applicable'],
        required: true, defaultValue: 'Not Started', align: 'right', listColumn: true, sortOrder: 80,
      }),
    ],
  },

  {
    key: 'pmc_actions',
    label: 'PMC action register',
    description: 'Meetings and commitments: every action has an owner, a due date, closure evidence and an escalation path.',
    permissionModule: 'compliance',
    suite: 'pmc',
    icon: 'check',
    refPrefix: 'ACT',
    titleField: 'action',
    fields: [
      f('action', 'Action', 'text', { required: true, listColumn: true, sortOrder: 10 }),
      f('owner', 'Owner', 'text', { required: true, listColumn: true, sortOrder: 20 }),
      f('dueDate', 'Due date', 'date', { required: true, listColumn: true, sortOrder: 30 }),
      f('linkedTo', 'Linked to (meeting / decision / contract)', 'text', { listColumn: false, sortOrder: 40 }),
      f('evidence', 'Closure evidence', 'text', { listColumn: false, sortOrder: 50 }),
      f('status', 'Status', 'status', {
        options: ['Open', 'In progress', 'Overdue', 'Escalated', 'Closed'],
        required: true, defaultValue: 'Open', align: 'right', listColumn: true, sortOrder: 60,
      }),
    ],
  },

  {
    key: 'pmc_meetings',
    label: 'PMC meetings',
    description: 'Regular PMC governance: meeting, participants, agenda, MOM and the actions it raised.',
    permissionModule: 'compliance',
    suite: 'pmc',
    icon: 'users',
    refPrefix: 'MTG',
    titleField: 'meeting',
    fields: [
      f('meeting', 'Meeting', 'text', { required: true, listColumn: true, sortOrder: 10 }),
      f('meetingDate', 'Date', 'date', { required: true, listColumn: true, sortOrder: 20 }),
      f('participants', 'Participants', 'text', { listColumn: false, sortOrder: 30 }),
      f('agenda', 'Agenda', 'text', { listColumn: false, sortOrder: 40 }),
      f('mom', 'MOM / decisions', 'textarea', { listColumn: false, sortOrder: 50 }),
      f('actionsRaised', 'Actions raised (no.)', 'number', { align: 'right', listColumn: true, sortOrder: 60 }),
      f('status', 'Status', 'status', {
        options: ['Scheduled', 'Held', 'Cancelled'],
        required: true, defaultValue: 'Scheduled', align: 'right', listColumn: true, sortOrder: 70,
      }),
    ],
  },

  {
    key: 'pmc_decisions',
    label: 'PMC decision register',
    description: 'Client and lender decisions: who decided, on what authority, with what impact.',
    permissionModule: 'compliance',
    suite: 'pmc',
    icon: 'stamp',
    refPrefix: 'DEC',
    titleField: 'decision',
    fields: [
      f('decision', 'Decision', 'text', { required: true, listColumn: true, sortOrder: 10 }),
      f('decidedOn', 'Decision date', 'date', { required: true, listColumn: true, sortOrder: 20 }),
      f('authority', 'Deciding authority', 'text', { listColumn: true, sortOrder: 30 }),
      f('impact', 'Impact', 'text', { listColumn: false, sortOrder: 40 }),
      f('status', 'Status', 'status', {
        options: ['Open', 'Accepted', 'Rejected', 'Superseded'],
        required: true, defaultValue: 'Open', align: 'right', listColumn: true, sortOrder: 50,
      }),
    ],
  },

  {
    key: 'pmc_risks',
    label: 'PMC risk register',
    description: 'Risk, cause, impact, probability, mitigation and the owner driving it down.',
    permissionModule: 'compliance',
    suite: 'pmc',
    icon: 'alert',
    refPrefix: 'RSK',
    titleField: 'risk',
    fields: [
      f('risk', 'Risk', 'text', { required: true, listColumn: true, sortOrder: 10 }),
      f('cause', 'Cause', 'text', { listColumn: false, sortOrder: 20 }),
      f('impact', 'Impact', 'text', { listColumn: false, sortOrder: 30 }),
      f('probability', 'Probability', 'select', {
        options: ['Low', 'Medium', 'High'], defaultValue: 'Medium', listColumn: true, sortOrder: 40,
      }),
      f('mitigation', 'Mitigation', 'text', { listColumn: false, sortOrder: 50 }),
      f('owner', 'Owner', 'text', { listColumn: true, sortOrder: 60 }),
      f('status', 'Status', 'status', {
        options: ['Open', 'Mitigating', 'Closed'],
        required: true, defaultValue: 'Open', align: 'right', listColumn: true, sortOrder: 70,
      }),
    ],
  },

  {
    key: 'pmc_issues',
    label: 'PMC issue register',
    description: 'Live issues: impact, owner, due date, escalation and the closure note.',
    permissionModule: 'compliance',
    suite: 'pmc',
    icon: 'alert-circle',
    refPrefix: 'ISS',
    titleField: 'issue',
    fields: [
      f('issue', 'Issue', 'text', { required: true, listColumn: true, sortOrder: 10 }),
      f('impact', 'Impact', 'text', { listColumn: false, sortOrder: 20 }),
      f('owner', 'Owner', 'text', { required: true, listColumn: true, sortOrder: 30 }),
      f('dueDate', 'Due date', 'date', { listColumn: true, sortOrder: 40 }),
      f('escalation', 'Escalation note', 'text', { listColumn: false, sortOrder: 50 }),
      f('closureNote', 'Closure note', 'text', { listColumn: false, sortOrder: 60 }),
      f('status', 'Status', 'status', {
        options: ['Open', 'In progress', 'Blocked', 'Closed'],
        required: true, defaultValue: 'Open', align: 'right', listColumn: true, sortOrder: 70,
      }),
    ],
  },

  {
    key: 'pmc_compliance',
    label: 'PMC compliance register',
    description: 'Statutory and contractual requirements: authority, due date, evidence, compliance status.',
    permissionModule: 'compliance',
    suite: 'pmc',
    icon: 'shield',
    refPrefix: 'CMP',
    titleField: 'requirement',
    fields: [
      f('requirement', 'Requirement', 'text', { required: true, listColumn: true, sortOrder: 10 }),
      f('authority', 'Authority', 'text', { listColumn: true, sortOrder: 20 }),
      f('dueDate', 'Due date', 'date', { listColumn: true, sortOrder: 30 }),
      f('evidence', 'Evidence', 'text', { listColumn: false, sortOrder: 40 }),
      f('status', 'Status', 'status', {
        options: ['Open', 'In progress', 'Complied', 'Exempt', 'Overdue'],
        required: true, defaultValue: 'Open', align: 'right', listColumn: true, sortOrder: 50,
      }),
    ],
  },

  {
    key: 'pmc_audits',
    label: 'PMC audit register',
    description: 'Monthly EPC / compliance audits: period, scope, findings, severity, corrective action, closure.',
    permissionModule: 'compliance',
    suite: 'pmc',
    icon: 'search',
    refPrefix: 'AUD',
    titleField: 'finding',
    fields: [
      f('auditPeriod', 'Audit period', 'text', { required: true, listColumn: true, sortOrder: 10 }),
      f('scope', 'Scope', 'text', { listColumn: false, sortOrder: 20 }),
      f('finding', 'Finding', 'text', { required: true, listColumn: true, sortOrder: 30 }),
      f('severity', 'Severity', 'select', {
        options: ['Low', 'Medium', 'High', 'Critical'],
        defaultValue: 'Medium', listColumn: true, sortOrder: 40,
      }),
      f('action', 'Corrective action', 'text', { listColumn: false, sortOrder: 50 }),
      f('status', 'Status', 'status', {
        options: ['Open', 'Response awaited', 'Closed', 'Exception accepted'],
        required: true, defaultValue: 'Open', align: 'right', listColumn: true, sortOrder: 60,
      }),
    ],
  },

  {
    key: 'pmc_payments',
    label: 'PMC payment register',
    description: 'Payment and invoice monitoring without the PMC being the payer or system of record: invoice, approved vs paid, status.',
    permissionModule: 'sla',
    suite: 'pmc',
    icon: 'coins',
    refPrefix: 'PMT',
    titleField: 'invoice',
    fields: [
      f('invoice', 'Invoice / bill', 'text', { required: true, listColumn: true, sortOrder: 10 }),
      f('contractPackage', 'Contract package', 'text', { required: true, listColumn: true, sortOrder: 20 }),
      f('dueDate', 'Due date', 'date', { listColumn: true, sortOrder: 30 }),
      f('approved', 'Approved (₹L)', 'currency', { align: 'right', listColumn: true, sortOrder: 40 }),
      f('paid', 'Paid (₹L)', 'currency', { align: 'right', listColumn: true, sortOrder: 50 }),
      f('status', 'Status', 'status', {
        options: ['Under review', 'Approved, unpaid', 'Paid', 'Overdue'],
        required: true, defaultValue: 'Under review', align: 'right', listColumn: true, sortOrder: 60,
      }),
    ],
  },

  {
    key: 'pmc_cashflow',
    label: 'PMC cash-flow tracker',
    description: 'Forecast vs actual per period, with the source and the variance reason.',
    permissionModule: 'sla',
    suite: 'pmc',
    icon: 'trending',
    refPrefix: 'CF',
    titleField: 'period',
    fields: [
      f('period', 'Period', 'text', { required: true, listColumn: true, sortOrder: 10 }),
      f('expected', 'Expected (₹L)', 'currency', { align: 'right', listColumn: true, sortOrder: 20 }),
      f('actual', 'Actual (₹L)', 'currency', { align: 'right', listColumn: true, sortOrder: 30 }),
      f('source', 'Source', 'text', { listColumn: false, sortOrder: 40 }),
      f('varianceNote', 'Variance reason', 'text', { listColumn: false, sortOrder: 50 }),
    ],
  },

  {
    key: 'pmc_contracts',
    label: 'PMC contract register',
    description: 'Contract compliance monitoring: parties, value, obligations, milestones, compliance status.',
    permissionModule: 'compliance',
    suite: 'pmc',
    icon: 'file-text',
    refPrefix: 'CTR',
    titleField: 'contract',
    fields: [
      f('contract', 'Contract', 'text', { required: true, listColumn: true, sortOrder: 10 }),
      f('parties', 'Parties', 'text', { listColumn: true, sortOrder: 20 }),
      f('value', 'Value (₹L)', 'currency', { align: 'right', listColumn: true, sortOrder: 30 }),
      f('obligations', 'Obligations', 'text', { listColumn: false, sortOrder: 40 }),
      f('milestones', 'Milestones', 'text', { listColumn: false, sortOrder: 50 }),
      f('status', 'Status', 'status', {
        options: ['Active', 'Compliant', 'Deviation', 'Closed'],
        required: true, defaultValue: 'Active', align: 'right', listColumn: true, sortOrder: 60,
      }),
    ],
  },

  {
    key: 'pmc_subsidy',
    label: 'PMC subsidy register',
    description: 'Subsidy facilitation where applicable: scheme, authority, application, documents, amount, status.',
    permissionModule: 'compliance',
    suite: 'pmc',
    icon: 'gift',
    refPrefix: 'SBD',
    titleField: 'scheme',
    fields: [
      f('scheme', 'Scheme', 'text', { required: true, listColumn: true, sortOrder: 10 }),
      f('authority', 'Authority', 'text', { listColumn: true, sortOrder: 20 }),
      f('application', 'Application no.', 'text', { listColumn: false, sortOrder: 30 }),
      f('documents', 'Documents pending', 'text', { listColumn: false, sortOrder: 40 }),
      f('amount', 'Amount (₹L)', 'currency', { align: 'right', listColumn: true, sortOrder: 50 }),
      f('status', 'Status', 'status', {
        options: ['Not applicable', 'Not started', 'In progress', 'Submitted', 'Approved', 'Disbursed'],
        required: true, defaultValue: 'Not applicable', align: 'right', listColumn: true, sortOrder: 60,
      }),
    ],
  },

  {
    key: 'pmc_stakeholders',
    label: 'PMC stakeholder register',
    description: 'Client, lender, agency, OMC/CGD and contractor interfaces: role, contact, responsibility, escalation path.',
    permissionModule: 'compliance',
    suite: 'pmc',
    icon: 'users',
    refPrefix: 'STK',
    titleField: 'stakeholder',
    fields: [
      f('stakeholder', 'Stakeholder', 'text', { required: true, listColumn: true, sortOrder: 10 }),
      f('role', 'Role / entity type', 'text', { listColumn: true, sortOrder: 20 }),
      f('contact', 'Contact', 'text', { listColumn: true, sortOrder: 30 }),
      f('responsibility', 'Responsibility', 'text', { listColumn: false, sortOrder: 40 }),
      f('escalation', 'Escalation path', 'text', { listColumn: false, sortOrder: 50 }),
      f('status', 'Status', 'status', {
        options: ['Active', 'Inactive'],
        required: true, defaultValue: 'Active', align: 'right', listColumn: true, sortOrder: 60,
      }),
    ],
  },

  // ── CR-31: Client KYC trio (KEC client meeting, 20-11-2026) ──────────
  // Three PMC-suite registers: the onboarding profile, the organizational
  // KYC document set, and the bank detail evidence. All three are
  // project-agnostic client records (no projectId): a KYC file belongs to
  // the client, not a project, so rows sit at company scope and list for
  // every user through the projectId-null clause.
  //
  // The person lists (proprietor/partner/director) are table fields: one
  // row per person, with their contact numbers, email IDs and the PAN,
  // address-proof and photo documents. For a Sole Proprietor the operator
  // keeps the table to one row by convention — the engine does not
  // special-case it, matching the client's "only one option" rule.
  //
  // Document status words follow the client's own dropdowns from the
  // meeting: Attached / Not attached, plus the bank section's
  // Not required and the financials' Not submitted / Submitted. The
  // "shows NA automatically when the entity category differs" rule
  // (partnership deed, LLP agreement, incorporation, AOA, MOA) is an
  // operator choice: those documents are left blank and their status
  // stays Not attached, so nothing needs NA word plumbing.
  //
  // FRD Module 01 pass (2026-12): the register fields below carry the
  // written FRD's statuses — Not applicable joins Attached / Not
  // attached where the FRD names it, verification words (Pending
  // Verification / Verified / Rejected) track independently of the
  // submission word, and remarks capture the FRD §5.3 cases. The
  // entity-based dynamic hiding (FRD §5.4) stays an operator choice,
  // not a form rule.

  {
    key: 'client_onboarding',
    label: 'Client onboarding & KYC profile',
    description:
      'CR-31 + FRD Module 01 (client meeting 20-11-2026): the KYC file header. Unique numerical file code, year of onboarding the client, the auto-concatenated KEC/FileCode/Year file number, the client and organization names, the entity category, onboarding and introduction details, the individual KYC document statuses with independent verification, and the proprietor/partner/director list with their personal contacts, PAN, address proofs and photos.',
    permissionModule: 'clientkyc',
    suite: 'pmc',
    icon: 'user',
    refPrefix: 'CKY',
    titleField: 'clientName',
    fields: [
      f('fileCode', 'File code (numerical)', 'text', {
        required: true, listColumn: true, sortOrder: 10,
      }),
      // The onboarding year is a bare 4-digit year, not a calendar date: the
      // file number reads KEC/FileCode/<year> from its two parts. Older rows
      // may still hold a full date or a fiscal-year string ("2025-26"); a boot
      // migration (seed-sync) rewrites those to their start year.
      f('year', 'Year of onboarding client', 'text', {
        required: true, listColumn: true, sortOrder: 20,
      }),
      // The file number is a read view of FileCode + Year. It is not a
      // stored field (it would drift when the code is edited); the form and
      // the screens render it as "KEC/FileCode/Year" from its two parts.
      f('clientName', 'Client name', 'text', {
        required: true, listColumn: true, sortOrder: 30,
      }),
      f('orgName', 'Organization name', 'text', {
        required: true, listColumn: true, sortOrder: 40,
      }),
      // (The three KYC registers link on a normalized org-name key, stored as
      // data.orgNameKey and stamped by the backend on every write — it is code
      // state, not a form field, so it is deliberately absent from the seed.)
      // FRD §2.2: the entity dropdown words. "Other" is a real option;
      // its specifics go in the free-text spec field below — the register
      // engine has no conditional fields, so the spec always shows and the
      // operator fills it only when Other is chosen.
      f('entityCategory', 'Entity category / type of entity', 'select', {
        options: [
          'Sole Proprietor', 'Company (Private Limited)', 'Company (Public Limited)',
          'Partnership', 'LLP', 'Joint Venture', 'Other',
        ],
        required: true, listColumn: true, sortOrder: 50,
      }),
      f('entityOtherSpec', 'Entity category — specify (when Other)', 'text', {
        listColumn: false, sortOrder: 55,
      }),
      f('onboardingDate', 'Onboarding date', 'date', { listColumn: false, sortOrder: 60 }),
      // FRD §2.2 wants a KEC-employee picker. The roster is a small editable
      // placeholder set for now — the client will hand over the real names
      // and this options list is swapped for them (no UI change needed). Both
      // the employee and the managing team are multi-picks (multiSelect):
      // a file can carry more than one KEC employee, and the team is the
      // same roster with more than one name picked.
      f('introducedBy', 'KEC employee', 'multiSelect', {
        // The real head-office roster, live from the KEC Employees register
        // (the /registers/kec_employees tab): a new employee added there
        // shows here without a seed change. The register's title field is
        // the name, so the picker lists names.
        optionsFrom: 'kec_employees',
        required: true, listColumn: true, sortOrder: 70,
      }),
      f('managingTeam', 'Project managing team (KEC employees)', 'multiSelect', {
        optionsFrom: 'kec_employees',
        listColumn: false, sortOrder: 80,
      }),
      // One row per proprietor/partner/director. Multiple rows for
      // companies, partnerships and LLPs; exactly one for a sole
      // proprietor. Each person carries their own contact numbers, email
      // IDs, PAN number and address-proof number; the "add multiple
      // numbers / emails" options are per person, not on the file header.
      //
      // FRD §2.3/§3.1: the table also carries each person's document
      // numbers and status words. The PAN / address-proof / photo columns
      // are files columns — the table editor renders a per-row upload
      // block for each, so a person's documents live on their own row.
      f('persons', 'Proprietor / partners / directors', 'table', {
        // Not a list column: the register row keeps its main fields only;
        // each person's PAN card, address-proof and photo links live in the
        // row's Details modal (RecordDetailsModal lists one block per
        // person). A document-link column here would make the table too
        // wide — that is the split the client asked for.
        listColumn: false,
        sortOrder: 90,
        // Each row is a person, not a task — the table editor's card header,
        // add and remove buttons read "Person 1", "Add person", etc.
        tableRowLabel: 'Person',
        tableColumns: [
          'name',
          'role',
          'contactNumbers',
          'emailIds',
          'panNumber',
          'panStatus',
          'panDoc',
          'addressProofType',
          'addressProofNumber',
          'addressProofStatus',
          'addressProofDoc',
          'photoStatus',
          'photoDoc',
        ],
        tableColumnSpecs: [
          { key: 'name', label: 'Name', type: 'text' },
          { key: 'role', label: 'Role', type: 'text' },
          { key: 'contactNumbers', label: 'Contact numbers', type: 'text' },
          { key: 'emailIds', label: 'Email IDs', type: 'text' },
          { key: 'panNumber', label: 'PAN number', type: 'text' },
          { key: 'panStatus', label: 'PAN status', type: 'text' },
          { key: 'panDoc', label: 'PAN document', type: 'files' },
          { key: 'addressProofType', label: 'Address proof type', type: 'text' },
          { key: 'addressProofNumber', label: 'Address proof number', type: 'text' },
          { key: 'addressProofStatus', label: 'Address proof status', type: 'text' },
          { key: 'addressProofDoc', label: 'Address proof document', type: 'files' },
          { key: 'photoStatus', label: 'Photo status', type: 'text' },
          { key: 'photoDoc', label: 'Photo', type: 'files' },
        ],
      }),
      // FRD §3.1: the individual document status words live on each
      // table row; these hold the organization-level view.
      f('indPanStatus', 'Individual PAN card status', 'select', {
        options: ['Attached', 'Not attached'],
        required: true, defaultValue: 'Not attached', align: 'right', listColumn: false, sortOrder: 98,
      }),
      f('indAddrStatus', 'Individual address proof status', 'select', {
        options: ['Attached', 'Not attached'],
        required: true, defaultValue: 'Not attached', align: 'right', listColumn: false, sortOrder: 99,
      }),
      f('indPhotoStatus', 'Passport size photo status', 'select', {
        options: ['Attached', 'Not attached'],
        required: true, defaultValue: 'Not attached', align: 'right', listColumn: false, sortOrder: 100,
      }),
      f('orgMobile', 'Registered organization mobile number', 'text', {
        listColumn: false, sortOrder: 104,
      }),
      f('orgEmail', 'Official email ID', 'text', { listColumn: false, sortOrder: 105 }),
      // The official email's password: "only people with rights can see it,
      // otherwise hidden" is a display rule the client applies on top of the
      // register — the value is stored like any other field.
      f('orgEmailPassword', 'Official email password', 'text', {
        listColumn: false, sortOrder: 106,
      }),
      // FRD §5.3: remarks track the client meeting's own words plus the
      // written FRD's cases (reason for non-submission, Not required,
      // missing information, rejected documents, clarifications needed).
      f('docRemarks', 'Document remarks', 'textarea', { listColumn: false, sortOrder: 107 }),
      // CR-31: the KYC header enters the same commercial / CEO chain as the
      // legacy onboarding register. Returned stays editable for rework;
      // Approved is written only after its Client master exists.
      f('status', 'Status', 'status', {
        options: ['Raised', 'Under approval', 'Returned', 'Approved', 'Rejected'],
        required: true,
        defaultValue: 'Raised',
        align: 'right',
        listColumn: true,
        sortOrder: 108,
      }),
    ],
  },

  {
    key: 'client_org_kyc',
    label: 'Client organizational KYC',
    description:
      'CR-31 + FRD Module 01 §3.2/§3.3: the organization-level document set. GST, firm PAN, TAN, the partnership/LLP/company documents (partnership deed, LLP agreement, certificate of incorporation, articles and memorandum of association). Each document has its status word (Attached / Not attached, plus Not applicable where the FRD names it), its reference number where attached, the certificate date, the uploads, and an independent verification status (Pending Verification / Verified / Rejected).',
    permissionModule: 'clientkyc',
    suite: 'pmc',
    icon: 'file-text',
    refPrefix: 'COC',
    titleField: 'orgName',
    fields: [
      f('orgName', 'Organization', 'text', { required: true, listColumn: true, sortOrder: 10 }),
      f('linkedOnboarding', 'Linked onboarding file', 'select', {
        optionsFrom: 'client_onboarding',
        optionsFromDetail: { fileNumber: 'fileNumber' },
        listColumn: false, sortOrder: 5,
      }),
      f('gstStatus', 'GST', 'select', {
        options: ['Attached', 'Not attached', 'Not applicable'],
        required: true, defaultValue: 'Not attached', align: 'right', listColumn: false, sortOrder: 30,
      }),
      f('gstNumber', 'GSTIN', 'text', { listColumn: true, sortOrder: 40 }),
      f('gstDate', 'GST registration date', 'date', { listColumn: true, sortOrder: 50 }),
      f('gstValidity', 'GST validity / cancellation date', 'text', { listColumn: false, sortOrder: 55 }),
      f('gstDocs', 'GST documents', 'files', { listColumn: false, sortOrder: 60 }),

      f('firmPanStatus', 'Firm PAN card', 'select', {
        options: ['Attached', 'Not attached'],
        required: true, defaultValue: 'Not attached', align: 'right', listColumn: false, sortOrder: 70,
      }),
      f('firmPanNumber', 'Firm PAN number', 'text', { listColumn: true, sortOrder: 80 }),
      f('firmPanDate', 'Date on PAN certificate', 'date', { listColumn: false, sortOrder: 90 }),
      f('firmPanDocs', 'Firm PAN documents', 'files', { listColumn: false, sortOrder: 100 }),

      f('tanStatus', 'TAN number (if applicable)', 'select', {
        options: ['Attached', 'Not attached', 'Not applicable'],
        required: true, defaultValue: 'Not attached', align: 'right', listColumn: false, sortOrder: 110,
      }),
      f('tanNumber', 'TAN number', 'text', { listColumn: true, sortOrder: 120 }),
      f('tanDocs', 'TAN documents', 'files', { listColumn: false, sortOrder: 130 }),

      // The entity-specific documents. FRD §3.3 wants them "automatically
      // marked Not Applicable" for the other entity types; the register
      // engine has no conditional fields, so the word is a dropdown choice
      // the operator picks. Not attached stays legitimate for a document
      // that applies but is not yet collected.
      f('partnershipDeedStatus', 'Partnership deed', 'select', {
        options: ['Attached', 'Not attached', 'Not applicable'],
        required: true, defaultValue: 'Not attached', align: 'right', listColumn: false, sortOrder: 140,
      }),
      f('partnershipDeedDate', 'Partnership deed execution date', 'date', { listColumn: false, sortOrder: 150 }),
      f('partnershipDeedDocs', 'Partnership deed documents', 'files', { listColumn: false, sortOrder: 160 }),

      f('llpAgreementStatus', 'LLP agreement', 'select', {
        options: ['Attached', 'Not attached', 'Not applicable'],
        required: true, defaultValue: 'Not attached', align: 'right', listColumn: false, sortOrder: 170,
      }),
      f('llpAgreementDate', 'LLP agreement date', 'date', { listColumn: false, sortOrder: 180 }),
      f('llpAgreementDocs', 'LLP agreement documents', 'files', { listColumn: false, sortOrder: 190 }),

      // FRD §3.3.C: applies to Companies and LLPs; the reference field
      // holds CIN for a company, LLPIN for an LLP.
      f('incorporationStatus', 'Certificate of incorporation', 'select', {
        options: ['Attached', 'Not attached', 'Not applicable'],
        required: true, defaultValue: 'Not attached', align: 'right', listColumn: false, sortOrder: 200,
      }),
      f('incorporationDate', 'Incorporation date', 'date', { listColumn: false, sortOrder: 210 }),
      f('cin', 'CIN / LLPIN', 'text', { listColumn: true, sortOrder: 220 }),
      f('incorporationDocs', 'Incorporation documents', 'files', { listColumn: false, sortOrder: 230 }),

      f('aoaStatus', 'Articles of association', 'select', {
        options: ['Attached', 'Not attached', 'Not applicable'],
        required: true, defaultValue: 'Not attached', align: 'right', listColumn: false, sortOrder: 240,
      }),
      f('aoaDate', 'AOA date', 'date', { listColumn: false, sortOrder: 250 }),
      f('aoaDocs', 'AOA documents', 'files', { listColumn: false, sortOrder: 260 }),

      f('moaStatus', 'Memorandum of association', 'select', {
        options: ['Attached', 'Not attached', 'Not applicable'],
        required: true, defaultValue: 'Not attached', align: 'right', listColumn: false, sortOrder: 270,
      }),
      f('moaDate', 'MOA date', 'date', { listColumn: false, sortOrder: 280 }),
      f('moaDocs', 'MOA documents', 'files', { listColumn: false, sortOrder: 290 }),

      // FRD §5.3: verification observations, reasons for non-submission,
      // clarifications required from the client.
      f('kycRemarks', 'KYC document remarks', 'textarea', { listColumn: false, sortOrder: 300 }),
    ],
  },

  {
    key: 'client_bank_kyc',
    label: 'Client bank details & proofs',
    description:
      'CR-31 + FRD Module 01 §4: the banking evidence. The entity bank account set (FRD §4.1: the primary account, its fields, and the additional accounts, one row each, linked by account number), cancelled cheques (multiple, each with a remark and its account), the entity and individual bank statements with their from / to periods, the ITRs of individuals and of the firm by assessment year, and the financial statements of the entity year-wise with document type, not-required remark and the upload history for revised versions.',
    permissionModule: 'clientkyc',
    suite: 'pmc',
    icon: 'bank',
    refPrefix: 'CBK',
    titleField: 'orgName',
    fields: [
      f('orgName', 'Organization', 'text', { required: true, listColumn: true, sortOrder: 10 }),
      f('linkedOnboarding', 'Linked onboarding file', 'select', {
        optionsFrom: 'client_onboarding',
        optionsFromDetail: { fileNumber: 'fileNumber' },
        listColumn: true, sortOrder: 5,
      }),
      // FRD §4.1.A: every organization registers its primary bank account.
      // The engine has no one-primary constraint across rows, so the rule
      // is the Primary flag below: exactly one account at a time carries
      // it, and moving it to another account is the operator changing the
      // flag, not deleting the old account.
      f('bankName', 'Bank name', 'text', {
        required: true, listColumn: true, sortOrder: 20,
      }),
      f('bankBranch', 'Primary bank account — branch', 'text', { listColumn: false, sortOrder: 25 }),
      f('bankHolder', 'Primary bank account — holder name', 'text', { listColumn: false, sortOrder: 30 }),
      // FRD §4.1.A: the account number has restricted display. Masking is
      // a permission rule the client applies on top of the register — the
      // value is stored whole, and the list view is where the mask shows.
      f('bankAccountNo', 'Account number', 'text', {
        required: true, listColumn: true, sortOrder: 35,
      }),
      f('bankAccountType', 'Account type', 'select', {
        options: ['Current', 'Savings', 'Other'],
        defaultValue: 'Current', listColumn: true, sortOrder: 40,
      }),
      f('bankIfsc', 'IFSC code', 'text', { listColumn: true, sortOrder: 45 }),
      f('bankStatus', 'Primary bank account — status', 'select', {
        options: ['Active', 'Inactive'],
        required: true, defaultValue: 'Active', align: 'right', listColumn: false, sortOrder: 50,
      }),
      f('bankPrimary', 'Primary bank account flag', 'select', {
        options: ['Yes', 'No'],
        defaultValue: 'Yes', align: 'right', listColumn: false, sortOrder: 55,
      }),

      // FRD §4.1.B: the additional accounts. One table row per account,
      // the same fields as the primary block above; they stay on record
      // even when they go Inactive. The account number links the row to
      // the cheque / statement selections below.
      f('bankAccounts', 'Additional bank accounts', 'table', {
        listColumn: false,
        sortOrder: 60,
        tableColumns: [
          'bankName', 'bankBranch', 'bankHolder', 'bankAccountNo',
          'bankAccountType', 'bankIfsc', 'bankStatus', 'isPrimary',
        ],
      }),

      f('chequeStatus', 'Cancelled cheque of entity', 'select', {
        options: ['Attached', 'Not attached'],
        required: true, defaultValue: 'Not attached', align: 'right', listColumn: false, sortOrder: 70,
      }),
      // One row per cheque: FRD §4.2.A — the bank account it belongs to,
      // the cheque reference, its remark and the upload.
      f('cheques', 'Cancelled cheques', 'table', {
        listColumn: false,
        sortOrder: 80,
        tableColumns: ['bankAccountNo', 'chequeNo', 'remark'],
      }),
      f('chequeDocs', 'Cancelled cheque documents', 'files', { listColumn: false, sortOrder: 90 }),

      f('stmtStatus', 'Bank statement of entity', 'select', {
        options: ['Attached', 'Not attached'],
        required: true, defaultValue: 'Not attached', align: 'right', listColumn: false, sortOrder: 100,
      }),
      // FRD §4.2.B: statements carry their period, not a free-text
      // duration. From and to keep the retrieval the FRD asks for.
      f('stmtPeriodFrom', 'Entity statement period — from', 'date', { listColumn: false, sortOrder: 110 }),
      f('stmtPeriodTo', 'Entity statement period — to', 'date', { listColumn: false, sortOrder: 115 }),
      f('stmtDocs', 'Entity bank statement', 'files', { listColumn: false, sortOrder: 120 }),

      f('indStmtStatus', 'Bank statement of proprietor / director / partner', 'select', {
        options: ['Attached', 'Not attached', 'Not required'],
        required: true, defaultValue: 'Not attached', align: 'right', listColumn: false, sortOrder: 130,
      }),
      // FRD §4.3: each statement record names the person it is for and the
      // bank it is with, with the period as from / to.
      f('indStmtName', 'Individual bank statement — person', 'text', { listColumn: false, sortOrder: 140 }),
      f('indStmtBank', 'Individual bank statement — bank', 'text', { listColumn: false, sortOrder: 145 }),
      f('indStmtFrom', 'Individual statement period — from', 'date', { listColumn: false, sortOrder: 150 }),
      f('indStmtTo', 'Individual statement period — to', 'date', { listColumn: false, sortOrder: 155 }),
      f('indStmtDocs', 'Individual bank statements', 'files', { listColumn: false, sortOrder: 160 }),

      f('itrIndStatus', 'ITR of individual / directors / partners', 'select', {
        options: ['Attached', 'Not attached', 'Not required'],
        required: true, defaultValue: 'Not attached', align: 'right', listColumn: false, sortOrder: 170,
      }),
      f('itrIndName', 'Individual ITR — person', 'text', { listColumn: false, sortOrder: 180 }),
      // FRD §4.4: multiple assessment years. The period is the year, not
      // a free text.
      f('itrIndYear', 'Individual ITR assessment year', 'text', { listColumn: false, sortOrder: 185 }),
      f('itrIndDocs', 'Individual ITRs', 'files', { listColumn: false, sortOrder: 190 }),

      f('itrFirmStatus', 'ITR of firm', 'select', {
        options: ['Attached', 'Not attached', 'Not required'],
        required: true, defaultValue: 'Not attached', align: 'right', listColumn: false, sortOrder: 200,
      }),
      f('itrFirmYear', 'Firm ITR assessment year', 'text', { listColumn: false, sortOrder: 210 }),
      f('itrFirmDocs', 'Firm ITRs', 'files', { listColumn: false, sortOrder: 215 }),

      f('finStmtStatus', 'Financial statements of entity', 'select', {
        options: ['Submitted', 'Not submitted', 'Not required'],
        required: true, defaultValue: 'Not submitted', align: 'right', listColumn: false, sortOrder: 220,
      }),
      // FRD §4.5.A: a financial document record names its year, its type
      // and (when the status is Not required) the reason.
      f('finStmtYear', 'Financial year', 'text', { listColumn: false, sortOrder: 230 }),
      f('finStmtType', 'Financial document type', 'select', {
        options: ['Balance Sheet', 'Profit & Loss Statement', 'Cash Flow Statement', 'Other'],
        listColumn: false, sortOrder: 235,
      }),
      f('finStmtRemark', 'Financials remark (when not required)', 'textarea', {
        listColumn: false, sortOrder: 240,
      }),
      f('finStmtDocs', 'Financial statements', 'files', { listColumn: false, sortOrder: 245 }),

      // FRD §4.5.B: revised statements are uploaded without deleting the
      // previous versions. One table row per upload, newest last; the row
      // that holds the employee who uploaded it and the upload date is the
      // version history, and the last row is the latest version. The
      // engine records every row's writer in its own audit fields, so the
      // table repeats that for the screen, not the database.
      f('finStmtHistory', 'Financial document history', 'table', {
        listColumn: false,
        sortOrder: 250,
        tableColumns: ['version', 'docType', 'uploadedBy', 'uploadDate'],
      }),

      // FRD §5.3: verification observations, reasons for non-submission,
      // clarifications required from the client.
      f('bankRemarks', 'Bank document remarks', 'textarea', { listColumn: false, sortOrder: 275 }),
    ],
  },

  // ── CRM suite: the pre-ERP sales pipeline ──────────────────────────────
  // CRM lives on the same register engine as the rest of the platform: one
  // seed row per module, each gets its own /registers/<key> screen, and the
  // CRM dashboard derives every tile from these rows. Money is whole-number
  // ₹ lakhs, matching the ERP. The client is a TEXT on CRM rows: CRM tracks
  // prospects who are not in the Client master yet; a row converts to a
  // client master entry when the engagement becomes real (onboarding).
  {
    key: 'crm_leads',
    label: 'CRM leads',
    description: 'Pre-ERP enquiry intake: company, source, service interest, owner and stage. A qualified lead converts to a deal; a won deal hands off to ERP onboarding.',
    permissionModule: 'crm',
    suite: 'backoffice',
    icon: 'flag',
    refPrefix: 'LD',
    titleField: 'company',
    fields: [
      f('company', 'Company', 'text', { required: true, listColumn: true, sortOrder: 10 }),
      f('contact', 'Contact person', 'text', { required: true, listColumn: true, sortOrder: 20 }),
      f('source', 'Source', 'select', {
        options: ['Tender portal', 'Referral', 'Website', 'Expo', 'Existing client', 'Other'],
        required: true, defaultValue: 'Other', listColumn: true, sortOrder: 30,
      }),
      f('serviceInterest', 'Service interest', 'select', {
        options: ['EPC', 'PMC', 'EPTP', 'O&M', 'Other'],
        defaultValue: 'EPC', listColumn: true, sortOrder: 40,
      }),
      f('owner', 'Owner', 'text', { listColumn: true, sortOrder: 50 }),
      f('nextFollowUp', 'Next follow-up', 'date', { listColumn: true, sortOrder: 60 }),
      f('notes', 'Notes', 'textarea', { listColumn: false, sortOrder: 70 }),
      f('status', 'Status', 'status', {
        options: ['New', 'Contacted', 'Qualified', 'Converted', 'Unqualified'],
        required: true, defaultValue: 'New', align: 'right', listColumn: true, sortOrder: 80,
      }),
    ],
  },

  {
    key: 'crm_deals',
    label: 'CRM deals',
    description: 'The pipeline spine: one deal per engagement, with service line, value, probability and stage. A Won deal links a contract and can hand off to ERP onboarding.',
    permissionModule: 'crm',
    suite: 'backoffice',
    icon: 'target',
    refPrefix: 'DL',
    titleField: 'name',
    fields: [
      f('name', 'Deal', 'text', { required: true, listColumn: true, sortOrder: 10 }),
      f('client', 'Client', 'text', { required: true, listColumn: true, sortOrder: 20 }),
      f('serviceLine', 'Service line', 'select', {
        options: ['EPC', 'PMC', 'EPTP', 'O&M', 'Other'],
        required: true, defaultValue: 'EPC', listColumn: true, sortOrder: 30,
      }),
      f('value', 'Value (₹L)', 'currency', { align: 'right', listColumn: true, sortOrder: 40 }),
      f('probability', 'Probability %', 'percent', { min: 0, max: 100, align: 'right', listColumn: true, sortOrder: 50 }),
      f('stage', 'Stage', 'select', {
        options: ['Qualified', 'Proposal', 'Technical', 'Commercial', 'Negotiation', 'Won', 'Lost'],
        required: true, defaultValue: 'Qualified', listColumn: true, sortOrder: 60,
      }),
      f('owner', 'Owner', 'text', { listColumn: true, sortOrder: 70 }),
      f('expectedClose', 'Expected close', 'date', { listColumn: true, sortOrder: 80 }),
      f('lossReason', 'Loss reason', 'text', { listColumn: false, sortOrder: 90 }),
      f('leadRef', 'From lead (ref)', 'text', { listColumn: false, sortOrder: 100 }),
      f('status', 'Status', 'status', {
        options: ['In progress', 'Won', 'Lost'],
        required: true, defaultValue: 'In progress', align: 'right', listColumn: true, sortOrder: 110,
      }),
    ],
  },

  {
    key: 'crm_tenders',
    label: 'Tenders / RFPs',
    description: 'Tender tracking against a client: notice, pre-bid meeting, clarification log, EMD, submission deadline and outcome. Links the deal it belongs to.',
    permissionModule: 'crm',
    suite: 'backoffice',
    icon: 'send',
    refPrefix: 'TDR',
    titleField: 'refNo',
    fields: [
      f('refNo', 'Tender / RFP no.', 'text', { required: true, listColumn: true, sortOrder: 10 }),
      f('client', 'Client', 'text', { required: true, listColumn: true, sortOrder: 20 }),
      f('service', 'Service', 'text', { listColumn: true, sortOrder: 30 }),
      f('value', 'Estimate (₹L)', 'currency', { align: 'right', listColumn: true, sortOrder: 40 }),
      f('noticeDate', 'Notice date', 'date', { listColumn: true, sortOrder: 50 }),
      f('preBidMeeting', 'Pre-bid meeting', 'date', { listColumn: false, sortOrder: 60 }),
      f('clarifications', 'Clarification log (Q&A)', 'textarea', { listColumn: false, sortOrder: 70 }),
      f('emd', 'EMD (₹L)', 'currency', { align: 'right', listColumn: false, sortOrder: 80 }),
      f('dueDate', 'Submission due', 'date', { required: true, listColumn: true, sortOrder: 90 }),
      f('dealRef', 'Deal (ref)', 'text', { listColumn: false, sortOrder: 100 }),
      f('outcome', 'Outcome note', 'text', { listColumn: false, sortOrder: 110 }),
      f('status', 'Status', 'status', {
        options: ['Identified', 'Pre-bid', 'Preparing', 'Submitted', 'Awarded', 'Lost', 'Withdrawn'],
        required: true, defaultValue: 'Identified', align: 'right', listColumn: true, sortOrder: 120,
      }),
    ],
  },

  {
    key: 'crm_quotations',
    label: 'Quotations',
    description: 'Commercial documents against a deal or tender, with revision control, validity and the client response.',
    permissionModule: 'crm',
    suite: 'backoffice',
    icon: 'file-text',
    refPrefix: 'QT',
    titleField: 'quoteNo',
    fields: [
      f('quoteNo', 'Quote no.', 'text', { required: true, listColumn: true, sortOrder: 10 }),
      f('title', 'Title / scope', 'text', { required: true, listColumn: true, sortOrder: 20 }),
      f('dealRef', 'Deal (ref)', 'text', { listColumn: true, sortOrder: 30 }),
      f('revision', 'Revision', 'select', {
        options: ['Rev A', 'Rev B', 'Rev C', 'Final'],
        defaultValue: 'Rev A', listColumn: true, sortOrder: 40,
      }),
      f('value', 'Value (₹L)', 'currency', { align: 'right', listColumn: true, sortOrder: 50 }),
      f('validityDays', 'Validity (days)', 'number', { align: 'right', min: 0, listColumn: false, sortOrder: 60 }),
      f('submittedOn', 'Submitted on', 'date', { listColumn: true, sortOrder: 70 }),
      f('clientResponse', 'Client response', 'text', { listColumn: false, sortOrder: 80 }),
      f('status', 'Status', 'status', {
        options: ['Draft', 'Sent', 'Under review', 'Accepted', 'Rejected', 'Withdrawn'],
        required: true, defaultValue: 'Draft', align: 'right', listColumn: true, sortOrder: 90,
      }),
    ],
  },

  {
    key: 'crm_campaigns',
    label: 'CRM campaigns',
    description: 'Demand generation: channel, cost, period, leads generated and deals closed. ROI is value closed against campaign cost, computed on the dashboard.',
    permissionModule: 'crm',
    suite: 'backoffice',
    icon: 'megaphone',
    refPrefix: 'CMG',
    titleField: 'name',
    fields: [
      f('name', 'Campaign', 'text', { required: true, listColumn: true, sortOrder: 10 }),
      f('channel', 'Channel', 'select', {
        options: ['Expo', 'Mailing', 'Tender portal', 'Association', 'Social', 'Other'],
        defaultValue: 'Other', listColumn: true, sortOrder: 20,
      }),
      f('cost', 'Cost (₹L)', 'currency', { align: 'right', listColumn: true, sortOrder: 30 }),
      f('startDate', 'Start', 'date', { listColumn: true, sortOrder: 40 }),
      f('endDate', 'End', 'date', { listColumn: true, sortOrder: 50 }),
      f('leadsGenerated', 'Leads generated', 'number', { align: 'right', min: 0, listColumn: true, sortOrder: 60 }),
      f('dealsClosed', 'Deals closed (no.)', 'number', { align: 'right', min: 0, listColumn: true, sortOrder: 70 }),
      f('closedValue', 'Closed value (₹L)', 'currency', { align: 'right', listColumn: true, sortOrder: 80 }),
      f('status', 'Status', 'status', {
        options: ['Planned', 'Running', 'Closed'],
        required: true, defaultValue: 'Planned', align: 'right', listColumn: true, sortOrder: 90,
      }),
    ],
  },

  {
    key: 'crm_notes',
    label: 'CRM notes',
    description: 'Attach a note to any CRM entity (lead, deal, client, contract, invoice) with an optional follow-up flag.',
    permissionModule: 'crm',
    suite: 'backoffice',
    icon: 'note',
    refPrefix: 'NT',
    titleField: 'note',
    fields: [
      f('note', 'Note', 'textarea', { required: true, listColumn: true, sortOrder: 10 }),
      f('parentType', 'On (entity)', 'select', {
        options: ['Lead', 'Deal', 'Client', 'Contract', 'Invoice', 'Tender', 'Other'],
        defaultValue: 'Other', listColumn: true, sortOrder: 20,
      }),
      f('parentRef', 'Linked ref', 'text', { listColumn: true, sortOrder: 30 }),
      f('followUp', 'Follow-up', 'select', {
        options: ['No', 'Yes'],
        defaultValue: 'No', align: 'right', listColumn: true, sortOrder: 40,
      }),
      f('author', 'Author', 'text', { listColumn: true, sortOrder: 50 }),
      f('notedOn', 'Noted on', 'date', { listColumn: true, sortOrder: 60 }),
      f('status', 'Status', 'status', {
        options: ['Open', 'Resolved'],
        required: true, defaultValue: 'Open', align: 'right', listColumn: true, sortOrder: 70,
      }),
    ],
  },

  {
    key: 'crm_events',
    label: 'CRM calendar',
    description: 'Meetings, calls, site visits, bid due dates and follow-ups on any CRM entity. The dashboard shows upcoming events.',
    permissionModule: 'crm',
    suite: 'backoffice',
    icon: 'calendar',
    refPrefix: 'CVL',
    titleField: 'title',
    fields: [
      f('title', 'Event', 'text', { required: true, listColumn: true, sortOrder: 10 }),
      f('eventType', 'Type', 'select', {
        options: ['Meeting', 'Call', 'Site visit', 'Pre-bid', 'Bid due', 'Follow-up', 'Presentation', 'Other'],
        defaultValue: 'Meeting', listColumn: true, sortOrder: 20,
      }),
      f('eventDate', 'Date', 'date', { required: true, listColumn: true, sortOrder: 30 }),
      f('owner', 'Owner', 'text', { listColumn: true, sortOrder: 40 }),
      f('linkedRef', 'Linked record (ref)', 'text', { listColumn: false, sortOrder: 50 }),
      f('status', 'Status', 'status', {
        options: ['Scheduled', 'Held', 'Completed', 'Cancelled'],
        required: true, defaultValue: 'Scheduled', align: 'right', listColumn: true, sortOrder: 60,
      }),
    ],
  },

  {
    key: 'crm_contracts',
    label: 'CRM contracts',
    description: 'Signed commercial references after a Won deal: value, terms, period, execution status. The ERP handoff point for a real engagement.',
    permissionModule: 'crm',
    suite: 'backoffice',
    icon: 'file-text',
    refPrefix: 'CT',
    titleField: 'contractNo',
    fields: [
      f('contractNo', 'Contract / WO no.', 'text', { required: true, listColumn: true, sortOrder: 10 }),
      f('client', 'Client', 'text', { required: true, listColumn: true, sortOrder: 20 }),
      f('dealRef', 'Deal (ref)', 'text', { listColumn: true, sortOrder: 30 }),
      f('value', 'Value (₹L)', 'currency', { align: 'right', listColumn: true, sortOrder: 40 }),
      f('terms', 'Commercial terms', 'text', { listColumn: false, sortOrder: 50 }),
      f('startDate', 'Start', 'date', { listColumn: true, sortOrder: 60 }),
      f('endDate', 'End', 'date', { listColumn: true, sortOrder: 70 }),
      f('sourceQuotation', 'From quotation (ref)', 'text', { listColumn: false, sortOrder: 80 }),
      f('status', 'Status', 'status', {
        options: ['Draft', 'Signed', 'In execution', 'Closed', 'Disputed'],
        required: true, defaultValue: 'Draft', align: 'right', listColumn: true, sortOrder: 90,
      }),
    ],
  },

  {
    key: 'crm_invoices',
    label: 'CRM invoices',
    description: 'Billing against a contract or deal: line value, issue and due dates, paid-to-date and collection status. Overdue is computed on the dashboard, not stored.',
    permissionModule: 'crm',
    suite: 'backoffice',
    icon: 'receipt',
    refPrefix: 'IN',
    titleField: 'invoiceNo',
    fields: [
      f('invoiceNo', 'Invoice no.', 'text', { required: true, listColumn: true, sortOrder: 10 }),
      f('client', 'Client', 'text', { required: true, listColumn: true, sortOrder: 20 }),
      f('contractRef', 'Contract (ref)', 'text', { listColumn: true, sortOrder: 30 }),
      f('value', 'Amount (₹L)', 'currency', { align: 'right', listColumn: true, sortOrder: 40 }),
      f('issueDate', 'Issued', 'date', { listColumn: true, sortOrder: 50 }),
      f('dueDate', 'Due', 'date', { required: true, listColumn: true, sortOrder: 60 }),
      f('paid', 'Paid to date (₹L)', 'currency', { align: 'right', listColumn: true, sortOrder: 70 }),
      f('status', 'Status', 'status', {
        options: ['Draft', 'Sent', 'Paid', 'Partial', 'Overdue', 'Disputed'],
        required: true, defaultValue: 'Sent', align: 'right', listColumn: true, sortOrder: 80,
      }),
    ],
  },

  {
    key: 'crm_payments',
    label: 'CRM payments',
    description: 'Receipts against invoices: amount, method, reference, verification. Feeds the collection KPIs and aging on the CRM dashboard.',
    permissionModule: 'crm',
    suite: 'backoffice',
    icon: 'coins',
    refPrefix: 'PYP',
    titleField: 'receiptNo',
    fields: [
      f('receiptNo', 'Receipt / receipt no.', 'text', { required: true, listColumn: true, sortOrder: 10 }),
      f('client', 'Client', 'text', { required: true, listColumn: true, sortOrder: 20 }),
      f('invoiceRef', 'Invoice (ref)', 'text', { listColumn: true, sortOrder: 30 }),
      f('amount', 'Amount (₹L)', 'currency', { align: 'right', listColumn: true, sortOrder: 40 }),
      f('date', 'Payment date', 'date', { required: true, listColumn: true, sortOrder: 50 }),
      f('method', 'Method', 'select', {
        options: ['NEFT', 'RTGS', 'Cheque', 'Cash', 'Other'],
        defaultValue: 'NEFT', listColumn: true, sortOrder: 60,
      }),
      f('referenceNo', 'Reference no.', 'text', { listColumn: false, sortOrder: 70 }),
      f('status', 'Status', 'status', {
        options: ['Pending verification', 'Verified'],
        required: true, defaultValue: 'Pending verification', align: 'right', listColumn: true, sortOrder: 80,
      }),
    ],
  },

  {
    key: 'crm_recurring',
    label: 'Recurring billing',
    description: 'Recurring invoice plans (O&M retainer, monitoring, advisory): amount, frequency, period, next run. Each run generates a normal invoice linked back.',
    permissionModule: 'crm',
    suite: 'backoffice',
    icon: 'repeat',
    refPrefix: 'RC',
    titleField: 'planName',
    fields: [
      f('planName', 'Plan', 'text', { required: true, listColumn: true, sortOrder: 10 }),
      f('client', 'Client', 'text', { required: true, listColumn: true, sortOrder: 20 }),
      f('amount', 'Amount per run (₹L)', 'currency', { align: 'right', listColumn: true, sortOrder: 30 }),
      f('frequency', 'Frequency', 'select', {
        options: ['Monthly', 'Quarterly', 'Half-yearly', 'Yearly'],
        defaultValue: 'Monthly', listColumn: true, sortOrder: 40,
      }),
      f('startDate', 'Start', 'date', { listColumn: true, sortOrder: 50 }),
      f('stopDate', 'Stop', 'date', { listColumn: true, sortOrder: 60 }),
      f('nextRun', 'Next run', 'date', { listColumn: true, sortOrder: 70 }),
      f('lastInvoiceRef', 'Last generated invoice (ref)', 'text', { listColumn: false, sortOrder: 80 }),
      f('status', 'Status', 'status', {
        options: ['Active', 'Paused', 'Stopped'],
        required: true, defaultValue: 'Active', align: 'right', listColumn: true, sortOrder: 90,
      }),
    ],
  },

  {
    key: 'crm_employees',
    label: 'CRM team',
    description: 'The KEC people running the pipeline: role, territory, owned pipeline. Personal KPI cards derive open pipeline, win rate and revenue collected from the other registers.',
    permissionModule: 'crm',
    suite: 'backoffice',
    icon: 'users',
    refPrefix: 'EMP',
    titleField: 'name',
    fields: [
      f('name', 'Employee', 'text', { required: true, listColumn: true, sortOrder: 10 }),
      f('role', 'Role', 'select', {
        options: ['Sales engineer', 'Account manager', 'Bid manager', 'Finance', 'Relationship manager', 'Other'],
        defaultValue: 'Sales engineer', listColumn: true, sortOrder: 20,
      }),
      f('territory', 'Territory / region', 'text', { listColumn: true, sortOrder: 30 }),
      f('email', 'Email', 'text', { listColumn: false, sortOrder: 40 }),
      f('phone', 'Phone', 'text', { listColumn: false, sortOrder: 50 }),
      f('ownedPipeline', 'Owned pipeline (₹L)', 'currency', { align: 'right', listColumn: true, sortOrder: 60 }),
      f('status', 'Status', 'status', {
        options: ['Active', 'On leave', 'Left'],
        required: true, defaultValue: 'Active', align: 'right', listColumn: true, sortOrder: 70,
      }),
    ],
  },

  {
    // The KEC head-office roster from the ERP employees export: who works
    // at the Delhi head office, in what designation, and whether they are
    // active. The "KEC Employees" tab of the shared Administration group,
    // gated on ho-task:view like Task assign. The 40 export rows are
    // seeded at boot (seed-sync, missing names only); day-to-day add /
    // edit / delete happens on the register screen.
    key: 'kec_employees',
    label: 'KEC Employees',
    description:
      'The KEC head-office employee roster: name, designation, office location and active status.',
    permissionModule: 'ho-task',
    suite: 'shared',
    icon: 'users',
    refPrefix: 'KCE',
    titleField: 'name',
    fields: [
      f('name', 'Employee name', 'text', { required: true, listColumn: true, sortOrder: 10 }),
      f('designation', 'Designation', 'text', { listColumn: true, sortOrder: 20 }),
      f('officeLocation', 'Office location', 'text', { listColumn: true, sortOrder: 30 }),
      f('status', 'Status', 'status', {
        options: ['Active', 'On leave', 'Left'],
        required: true, defaultValue: 'Active', align: 'right', listColumn: true, sortOrder: 40,
      }),
    ],
  },

  {
    key: 'crm_clients',
    label: 'Clients',
    description: 'Client master: company, sector, address, relationship owner, total revenue and active contracts. The anchor register for contacts, proposals, complaints and account plans.',
    permissionModule: 'crm',
    suite: 'backoffice',
    icon: 'building',
    refPrefix: 'CLT',
    titleField: 'company',
    fields: [
      f('company', 'Company', 'text', { required: true, listColumn: true, sortOrder: 10 }),
      f('sector', 'Sector', 'select', {
        options: ['Power', 'Infrastructure', 'Oil & Gas', 'Mining', 'Renewables', 'Municipal', 'Defence', 'Other'],
        defaultValue: 'Other', listColumn: true, sortOrder: 20,
      }),
      f('address', 'Address', 'textarea', { listColumn: false, sortOrder: 30 }),
      f('city', 'City', 'text', { listColumn: true, sortOrder: 35 }),
      f('state', 'State', 'text', { listColumn: true, sortOrder: 36 }),
      f('website', 'Website', 'text', { listColumn: false, sortOrder: 40 }),
      f('owner', 'Relationship owner', 'text', { listColumn: true, sortOrder: 50 }),
      f('totalRevenue', 'Total revenue (₹L)', 'currency', { align: 'right', listColumn: true, sortOrder: 60 }),
      f('activeContracts', 'Active contracts', 'number', { align: 'right', min: 0, listColumn: true, sortOrder: 70 }),
      f('notes', 'Notes', 'textarea', { listColumn: false, sortOrder: 80 }),
      f('status', 'Status', 'status', {
        options: ['Active', 'Prospect', 'Churned'],
        required: true, defaultValue: 'Prospect', align: 'right', listColumn: true, sortOrder: 90,
      }),
    ],
  },

  {
    key: 'crm_competitors',
    label: 'Competitors',
    description: 'Competitor master: sector, last bid against us, win/loss record and notes. Link from tenders to build a bid history for strategy sessions.',
    permissionModule: 'crm',
    suite: 'backoffice',
    icon: 'users',
    refPrefix: 'CMP',
    titleField: 'name',
    fields: [
      f('name', 'Competitor', 'text', { required: true, listColumn: true, sortOrder: 10 }),
      f('sector', 'Sector', 'select', {
        options: ['Power', 'Infrastructure', 'Oil & Gas', 'Mining', 'Renewables', 'Municipal', 'Defence', 'Other'],
        defaultValue: 'Other', listColumn: true, sortOrder: 20,
      }),
      f('lastBidAgainstUs', 'Last bid against us', 'text', { listColumn: true, sortOrder: 30 }),
      f('winLoss', 'Win / Loss vs them', 'select', {
        options: ['Won', 'Lost', 'Pending', 'Tied'],
        defaultValue: 'Pending', listColumn: true, sortOrder: 40,
      }),
      f('bidsAgainst', 'Bids faced (no.)', 'number', { align: 'right', min: 0, listColumn: true, sortOrder: 50 }),
      f('winsAgainst', 'Wins against them', 'number', { align: 'right', min: 0, listColumn: true, sortOrder: 60 }),
      f('notes', 'Notes / strengths', 'textarea', { listColumn: false, sortOrder: 70 }),
      f('status', 'Status', 'status', {
        options: ['Active', 'Monitored', 'Inactive'],
        required: true, defaultValue: 'Active', align: 'right', listColumn: true, sortOrder: 80,
      }),
    ],
  },

  {
    key: 'crm_contacts',
    label: 'Contacts',
    description: 'Decision-makers and influencers at a client company. Linked to a client record; supports the org view for sales and the CEO.',
    permissionModule: 'crm',
    suite: 'backoffice',
    icon: 'user',
    refPrefix: 'CON',
    titleField: 'name',
    fields: [
      f('name', 'Contact', 'text', { required: true, listColumn: true, sortOrder: 10 }),
      f('client', 'Client', 'text', { required: true, listColumn: true, sortOrder: 20 }),
      f('designation', 'Designation', 'text', { listColumn: true, sortOrder: 30 }),
      f('department', 'Department', 'text', { listColumn: true, sortOrder: 40 }),
      f('email', 'Email', 'text', { listColumn: true, sortOrder: 50 }),
      f('phone', 'Phone', 'text', { listColumn: true, sortOrder: 60 }),
      f('decisionMaker', 'Decision maker', 'select', {
        options: ['Yes', 'No'],
        defaultValue: 'No', align: 'right', listColumn: true, sortOrder: 70,
      }),
      f('influence', 'Influence', 'select', {
        options: ['High', 'Medium', 'Low'],
        defaultValue: 'Medium', align: 'right', listColumn: true, sortOrder: 80,
      }),
      f('notes', 'Notes', 'textarea', { listColumn: false, sortOrder: 90 }),
      f('status', 'Status', 'status', {
        options: ['Active', 'Inactive'],
        required: true, defaultValue: 'Active', align: 'right', listColumn: true, sortOrder: 100,
      }),
    ],
  },

  {
    key: 'crm_proposals',
    label: 'Proposals',
    description: 'Technical and commercial proposals against a deal or client: scope, approach, team, value and status. Precedes quotations.',
    permissionModule: 'crm',
    suite: 'backoffice',
    icon: 'file-text',
    refPrefix: 'PRP',
    titleField: 'proposalNo',
    fields: [
      f('proposalNo', 'Proposal no.', 'text', { required: true, listColumn: true, sortOrder: 10 }),
      f('title', 'Title', 'text', { required: true, listColumn: true, sortOrder: 20 }),
      f('client', 'Client', 'text', { required: true, listColumn: true, sortOrder: 30 }),
      f('dealRef', 'Deal (ref)', 'text', { listColumn: true, sortOrder: 40 }),
      f('scope', 'Scope summary', 'textarea', { listColumn: false, sortOrder: 50 }),
      f('approach', 'Approach / methodology', 'textarea', { listColumn: false, sortOrder: 60 }),
      f('team', 'Proposed team', 'text', { listColumn: false, sortOrder: 70 }),
      f('value', 'Value (₹L)', 'currency', { align: 'right', listColumn: true, sortOrder: 80 }),
      f('submittedOn', 'Submitted on', 'date', { listColumn: true, sortOrder: 90 }),
      f('validityDays', 'Validity (days)', 'number', { align: 'right', min: 0, listColumn: false, sortOrder: 100 }),
      f('clientResponse', 'Client response', 'text', { listColumn: false, sortOrder: 110 }),
      f('status', 'Status', 'status', {
        options: ['Draft', 'Sent', 'Under review', 'Accepted', 'Rejected', 'Withdrawn'],
        required: true, defaultValue: 'Draft', align: 'right', listColumn: true, sortOrder: 120,
      }),
    ],
  },


  {
    // CR-25: a post-onboarding change to a project's service lines.
    // Commercial raises it (change + reason), the chain ends at CEO with a
    // client addendum document attached. Approving it rewrites the project's
    // enabledStages and re-fans the modules out. Additive and drop both
    // allowed; historical register data is never deleted by the apply step.
    key: 'scope_change',
    label: 'Scope change',
    description:
      'Change of service lines after onboarding: new selection + reason, client addendum attached, CEO approval. Approval switches the project on/off per service.',
    permissionModule: 'project',
    suite: 'backoffice',
    icon: 'git-branch',
    refPrefix: 'SCO',
    titleField: 'project',
    fields: [
      f('project', 'Project', 'ref', { refType: 'project', required: true, listColumn: true, sortOrder: 10 }),
      f('newServices', 'New service selection', 'text', {
        // Same 5-row vocabulary as onboarding: PMC / EPC / EPTP / Turnkey /
        // O&M, each Opted or Not applicable. This is the target state, not
        // a diff.
        required: true,
        listColumn: false,
        sortOrder: 20,
      }),
      f('reason', 'Reason', 'textarea', { required: true, listColumn: false, sortOrder: 30 }),
      f('clientAddendum', 'Client addendum', 'file', {
        required: true,
        listColumn: false,
        sortOrder: 40,
      }),
      f('effectiveFrom', 'Effective from', 'date', { listColumn: true, sortOrder: 50 }),
      f('status', 'Status', 'status', {
        options: ['Raised', 'Under approval', 'Approved', 'Rejected'],
        required: true,
        defaultValue: 'Raised',
        align: 'right',
        listColumn: true,
        sortOrder: 60,
      }),
    ],
  },
  {
    // Matrix row 7: a scope or design variation. PM reviews, commercial /
    // finance checks the impact, management sanctions. The chain is
    // role-driven (no amount band), so every variation row runs all three
    // steps. Raised is the pre-chain word, Under approval the in-flight
    // word the chain stamps, Approved / Rejected the outcomes.
    key: 'variation',
    label: 'Variations',
    description:
      'Scope or design variations: PM and commercial / finance review, management sanction.',
    permissionModule: 'project',
    suite: 'epc',
    icon: 'git-branch',
    refPrefix: 'VAR',
    titleField: 'title',
    fields: [
      f('title', 'Variation', 'text', { required: true, listColumn: true, sortOrder: 10 }),
      f('variationType', 'Type', 'select', {
        options: ['Scope', 'Design', 'Both'],
        required: true, defaultValue: 'Scope', listColumn: true, sortOrder: 20,
      }),
      f('wbsRef', 'WBS / activity ref', 'text', { listColumn: true, sortOrder: 30 }),
      f('description', 'Description / impact', 'textarea', { required: true, listColumn: false, sortOrder: 40 }),
      f('value', 'Value (₹L)', 'currency', { align: 'right', listColumn: true, sortOrder: 50 }),
      f('timeImpactDays', 'Time impact (days)', 'number', { min: 0, align: 'right', listColumn: true, sortOrder: 60 }),
      f('raisedBy', 'Raised by', 'text', { required: true, listColumn: true, sortOrder: 70 }),
      f('raisedOn', 'Raised on', 'date', { listColumn: true, sortOrder: 80 }),
      f('sanctionedBy', 'Sanctioned by', 'text', { listColumn: false, sortOrder: 90 }),
      f('sanctionedOn', 'Sanctioned on', 'date', { listColumn: false, sortOrder: 100 }),
      f('status', 'Status', 'status', {
        options: ['Raised', 'Under approval', 'Approved', 'Rejected'],
        required: true, defaultValue: 'Raised', align: 'right', listColumn: true, sortOrder: 110,
      }),
    ],
  },

  {
    key: 'final_accounts',
    label: 'Final account',
    description:
      'Closing financial settlement: contract value, variations and claims, retention, taxes and deductions, and the net final figure. One entry per project (or per milestone if phased).',
    permissionModule: 'billing',
    suite: 'epc',
    icon: 'book-closed',
    refPrefix: 'FA',
    titleField: 'description',
    fields: [
      f('description', 'Final account / milestone', 'text', { required: true, listColumn: true, sortOrder: 10 }),
      f('contractValue', 'Contract value (₹L)', 'currency', { align: 'right', min: 0, listColumn: true, sortOrder: 20 }),
      f('variations', 'Variations (₹L)', 'currency', { align: 'right', min: 0, listColumn: true, sortOrder: 30 }),
      f('claims', 'Approved claims (₹L)', 'currency', { align: 'right', min: 0, listColumn: true, sortOrder: 40 }),
      f('retention', 'Retention held (₹L)', 'currency', { align: 'right', min: 0, listColumn: true, sortOrder: 50 }),
      f('retentionReleased', 'Retention released (₹L)', 'currency', { align: 'right', min: 0, listColumn: true, sortOrder: 60 }),
      f('taxesAndDeductions', 'Taxes and deductions (₹L)', 'currency', { align: 'right', min: 0, listColumn: true, sortOrder: 70 }),
      f('netFinalAmount', 'Net final amount (₹L)', 'currency', { align: 'right', min: 0, listColumn: true, sortOrder: 80 }),
      f('submittedOn', 'Submitted on', 'date', { listColumn: true, sortOrder: 90 }),
      f('agreedOn', 'Agreed on', 'date', { listColumn: true, sortOrder: 100 }),
      f('owner', 'Owner', 'text', { listColumn: true, sortOrder: 110 }),
      f('status', 'Status', 'status', {
        options: ['Draft', 'Submitted', 'Under negotiation', 'Agreed', 'Paid', 'Disputed'],
        required: true, defaultValue: 'Draft', align: 'right', listColumn: true, sortOrder: 120,
      }),
    ],
  },

  {
    key: 'lessons_learned',
    label: 'Lessons learned',
    description:
      'Project retrospectives: what went well, what did not, and the action to carry forward. One row per lesson; linked to project and category for reuse in future bids.',
    permissionModule: 'project',
    suite: 'epc',
    icon: 'lightbulb',
    refPrefix: 'LL',
    titleField: 'lesson',
    fields: [
      f('lesson', 'Lesson', 'text', { required: true, listColumn: true, sortOrder: 10 }),
      f('category', 'Category', 'select', {
        options: ['Schedule', 'Cost', 'Quality', 'Safety', 'Vendor', 'Client', 'Technical', 'Administrative'],
        required: true, defaultValue: 'Schedule', listColumn: true, sortOrder: 20,
      }),
      f('wentWell', 'Went well / not well', 'select', {
        options: ['Went well', 'Not well'],
        required: true, defaultValue: 'Not well', listColumn: true, sortOrder: 30,
      }),
      f('context', 'Context / detail', 'textarea', { listColumn: false, sortOrder: 40 }),
      f('action', 'Carry-forward action', 'text', { listColumn: true, sortOrder: 50 }),
      f('raisedBy', 'Raised by', 'text', { listColumn: true, sortOrder: 60 }),
      f('recordedOn', 'Recorded on', 'date', { listColumn: true, sortOrder: 70 }),
      f('status', 'Status', 'status', {
        options: ['Captured', 'Action in progress', 'Action closed', 'Carried to next project'],
        required: true, defaultValue: 'Captured', align: 'right', listColumn: true, sortOrder: 80,
      }),
    ],
  },
  // O&M registers: assets, maintenance, EHS and spares.
  //
  // These mirror the typed modules (assets/ehs/inventory). The seed entries
  // keep a register-shaped view of the same data for the om suite; the typed
  // module owns the lifecycle and these entries are the read-only mirror.
  // -------------------------------------------------------------------------
  {
    key: 'assets_register',
    label: 'Assets register',
    description:
      'Plant and equipment register: asset, category, location, owner, book value and status.',
    permissionModule: 'assets',
    suite: 'om',
    icon: 'box',
    refPrefix: 'AST',
    titleField: 'name',
    fields: [
      f('name', 'Asset', 'text', { required: true, listColumn: true, sortOrder: 10 }),
      f('category', 'Category', 'select', {
        options: ['Equipment', 'Vehicle', 'Tool', 'Furniture', 'IT hardware', 'Plant', 'Other'],
        required: true, listColumn: true, sortOrder: 20,
      }),
      f('identificationNo', 'Serial / reg no.', 'text', { listColumn: true, sortOrder: 30 }),
      f('location', 'Location', 'text', { listColumn: true, sortOrder: 40 }),
      f('owner', 'Operator / owner', 'text', { listColumn: true, sortOrder: 50 }),
      f('purchaseCost', 'Cost (₹L)', 'currency', { align: 'right', listColumn: true, sortOrder: 60 }),
      f('bookValue', 'Book value (₹L)', 'currency', { align: 'right', listColumn: true, sortOrder: 70 }),
      // W5 (CR-33): the equipment master drives the preventive loop. A PM
      // frequency on the asset is what the engine turns into auto-scheduled
      // preventive work orders on the maintenance schedule.
      f('pmFrequency', 'PM frequency', 'select', {
        options: ['None', 'Monthly', 'Quarterly', 'Six-monthly', 'Yearly'],
        defaultValue: 'None', listColumn: true, sortOrder: 72,
      }),
      f('nextPmDate', 'Next PM due', 'date', { listColumn: true, sortOrder: 73 }),
      f('status', 'Status', 'status', {
        options: ['Running', 'Idle', 'Under repair', 'Written off', 'Disposed', 'Sold'],
        required: true, defaultValue: 'Running', align: 'right', listColumn: true, sortOrder: 80,
      }),
    ],
  },
  {
    key: 'maintenance_schedule',
    label: 'Maintenance schedule',
    description:
      'Planned and reactive maintenance jobs per asset, with type, reading, cost and outcome.',
    permissionModule: 'cmms',
    suite: 'om',
    icon: 'wrench',
    refPrefix: 'MNT',
    titleField: 'assetName',
    fields: [
      f('assetName', 'Asset', 'text', { required: true, listColumn: true, sortOrder: 10 }),
      // W5: the equipment row this schedule belongs to. Auto-created PM work
      // orders carry it so the next occurrence can be scheduled off the
      // asset's own frequency.
      f('assetRef', 'Asset ref', 'text', { listColumn: false, sortOrder: 12 }),
      f('type', 'Type', 'select', {
        options: ['Preventive', 'Corrective', 'Inspection', 'Breakdown'],
        required: true, listColumn: true, sortOrder: 20,
      }),
      f('readingAtJob', 'Reading at job', 'number', { align: 'right', listColumn: true, sortOrder: 30 }),
      f('scheduledDate', 'Scheduled', 'date', { listColumn: true, sortOrder: 40 }),
      f('technician', 'Technician', 'text', { listColumn: true, sortOrder: 50 }),
      f('labourCost', 'Labour (₹L)', 'currency', { align: 'right', listColumn: true, sortOrder: 60 }),
      f('partsCost', 'Parts (₹L)', 'currency', { align: 'right', listColumn: true, sortOrder: 70 }),
      f('totalCost', 'Total (₹L)', 'currency', { align: 'right', listColumn: true, sortOrder: 80 }),
      // W5: breakdown and RCA columns. The maintenance screen's third panel
      // reads these; completion of a breakdown row is where the RCA closes.
      f('failure', 'Failure / symptom', 'text', { listColumn: false, sortOrder: 85 }),
      f('downtimeHrs', 'Downtime (hrs)', 'number', { align: 'right', min: 0, listColumn: false, sortOrder: 86 }),
      f('rcaStatus', 'RCA status', 'select', {
        options: ['Not started', 'In progress', 'Closed'],
        defaultValue: 'Not started', listColumn: false, sortOrder: 87,
      }),
      f('status', 'Status', 'status', {
        options: ['Scheduled', 'In progress', 'Completed', 'Cancelled', 'Overdue'],
        required: true, defaultValue: 'Scheduled', align: 'right', listColumn: true, sortOrder: 90,
      }),
    ],
  },
  {
    // W5 (CR-32): the shift log behind /om/operations. One row per shift with
    // per-process readings, the operator log entry and shift-close details.
    // No approval chain: an operations record, not a gate.
    key: 'om_shifts',
    label: 'Shift log',
    description:
      'One record per shift: feedstock, digestion, gas treatment, upgradation and CBG dispatch, plus any abnormality the operator logs.',
    permissionModule: 'omops',
    suite: 'om',
    icon: 'clipboard',
    refPrefix: 'SHF',
    titleField: 'shift',
    fields: [
      f('shift', 'Shift', 'select', {
        options: ['A (08:00–16:00)', 'B (16:00–24:00)', 'C (00:00–08:00)'],
        required: true, listColumn: true, sortOrder: 10,
      }),
      f('date', 'Date', 'date', { required: true, listColumn: true, sortOrder: 20 }),
      f('operator', 'Operator on duty', 'text', { required: true, listColumn: true, sortOrder: 30 }),
      f('feedstockMT', 'Feedstock received (MT)', 'number', { min: 0, align: 'right', listColumn: true, sortOrder: 40 }),
      f('feedstockTS', 'TS %', 'percent', { min: 0, max: 100, align: 'right', listColumn: false, sortOrder: 50 }),
      f('digesterTemp', 'Digester temp (°C)', 'number', { align: 'right', listColumn: true, sortOrder: 60 }),
      f('digesterPH', 'Digester pH', 'number', { align: 'right', listColumn: false, sortOrder: 70 }),
      f('gasCH4', 'Raw CH₄ %', 'percent', { min: 0, max: 100, align: 'right', listColumn: true, sortOrder: 80 }),
      f('gasH2S', 'H₂S (ppm)', 'number', { min: 0, align: 'right', listColumn: true, sortOrder: 90 }),
      f('cbgProducedKg', 'CBG produced (kg)', 'number', { min: 0, align: 'right', listColumn: true, sortOrder: 100 }),
      f('availability', 'Availability %', 'percent', { min: 0, max: 100, align: 'right', listColumn: true, sortOrder: 110 }),
      f('abnormalities', 'Abnormalities / operator log', 'textarea', { listColumn: false, sortOrder: 120 }),
      f('closingRemarks', 'Closing remarks', 'text', { listColumn: false, sortOrder: 130 }),
      f('closedBy', 'Closed by', 'text', { listColumn: false, sortOrder: 140 }),
      f('status', 'Status', 'status', {
        options: ['Open', 'In progress', 'Closed', 'Cancelled'],
        required: true, defaultValue: 'Open', align: 'right', listColumn: true, sortOrder: 150,
      }),
    ],
  },
  {
    // W5 (CR-32): the lab / gas-test register. A sample taken on plant or
    // product, the reading against spec, and the reported outcome. The live
    // O&M lab screen reads this register; no approval chain on it.
    key: 'om_lab_tests',
    label: 'Lab tests',
    description:
      'Lab and gas-test samples: parameter, source, reading against spec, and the reported result.',
    permissionModule: 'quality',
    suite: 'om',
    icon: 'list',
    refPrefix: 'LAB',
    titleField: 'testType',
    fields: [
      f('testType', 'Test type', 'select', {
        options: ['Gas quality', 'Raw biogas', 'CBG', 'Water', 'Media', 'pH', 'Other'],
        required: true, listColumn: true, sortOrder: 10,
      }),
      f('parameter', 'Parameter', 'select', {
        options: ['CH₄', 'H₂S', 'CO₂', 'Moisture', 'pH', 'Total solids', 'Other'],
        required: true, listColumn: true, sortOrder: 20,
      }),
      f('source', 'Sample source', 'select', {
        options: ['Digester', 'Gas treatment', 'Upgrader', 'CBG tank', 'Other'],
        listColumn: true, sortOrder: 30,
      }),
      f('sampleDate', 'Sample date', 'date', { required: true, listColumn: true, sortOrder: 40 }),
      f('testedBy', 'Tested by', 'text', { listColumn: true, sortOrder: 50 }),
      f('instrument', 'Instrument / method', 'text', { listColumn: false, sortOrder: 60 }),
      f('reading', 'Reading', 'number', { align: 'right', listColumn: true, sortOrder: 70 }),
      f('unit', 'Unit', 'text', { listColumn: false, sortOrder: 80 }),
      f('spec', 'Spec / limit', 'text', { listColumn: true, sortOrder: 90 }),
      f('result', 'Result', 'select', {
        options: ['Within spec', 'Out of spec', 'Pending'],
        defaultValue: 'Pending', listColumn: true, sortOrder: 100,
      }),
      f('remarks', 'Remarks', 'textarea', { listColumn: false, sortOrder: 110 }),
      f('status', 'Status', 'status', {
        options: ['Open', 'In progress', 'Reported', 'Closed'],
        required: true, defaultValue: 'Open', align: 'right', listColumn: true, sortOrder: 120,
      }),
    ],
  },
  {
    key: 'ehs_incidents',
    label: 'EHS incidents',
    description:
      'Safety, health and environment incident log with severity, cause and closure state.',
    permissionModule: 'she',
    suite: 'om',
    icon: 'alert-triangle',
    refPrefix: 'INC',
    titleField: 'headline',
    fields: [
      f('headline', 'Incident', 'text', { required: true, listColumn: true, sortOrder: 10 }),
      f('severity', 'Severity', 'select', {
        options: ['Near miss', 'Minor', 'Major', 'Fatal'],
        required: true, listColumn: true, sortOrder: 20,
      }),
      f('occurredAt', 'Occurred', 'date', { required: true, listColumn: true, sortOrder: 30 }),
      f('location', 'Location', 'text', { listColumn: true, sortOrder: 40 }),
      f('reportedBy', 'Reported by', 'text', { listColumn: true, sortOrder: 50 }),
      f('rootCause', 'Root cause', 'text', { listColumn: false, sortOrder: 60 }),
      f('regulatory', 'Regulatory reportable', 'boolean', { listColumn: true, sortOrder: 70 }),
      f('closedDate', 'Closed', 'date', { listColumn: true, sortOrder: 80 }),
      f('status', 'Status', 'status', {
        options: ['Reported', 'Under investigation', 'Corrective action', 'Closed', 'Escalated'],
        required: true, defaultValue: 'Reported', align: 'right', listColumn: true, sortOrder: 90,
      }),
    ],
  },
  {
    key: 'safety_checks',
    label: 'Safety checks',
    description:
      'Checklist-based safety audits with non-conformance count and finding text.',
    permissionModule: 'she',
    suite: 'om',
    icon: 'check',
    refPrefix: 'SCK',
    titleField: 'type',
    fields: [
      f('type', 'Check type', 'text', { required: true, listColumn: true, sortOrder: 10 }),
      f('area', 'Area', 'text', { listColumn: true, sortOrder: 20 }),
      f('inspector', 'Inspector', 'text', { listColumn: true, sortOrder: 30 }),
      f('scheduledDate', 'Scheduled', 'date', { required: true, listColumn: true, sortOrder: 40 }),
      f('completedDate', 'Completed', 'date', { listColumn: true, sortOrder: 50 }),
      f('nonConformances', 'Non-conformances', 'number', { align: 'right', listColumn: true, sortOrder: 60 }),
      f('finding', 'Finding', 'textarea', { listColumn: false, sortOrder: 70 }),
      f('status', 'Status', 'status', {
        options: ['Scheduled', 'In progress', 'Completed', 'Overdue', 'Cancelled'],
        required: true, defaultValue: 'Scheduled', align: 'right', listColumn: true, sortOrder: 80,
      }),
    ],
  },
  {
    key: 'hse_plans',
    label: 'HSE plans',
    description:
      'Project HSE plan: objectives, responsibility matrix (RACI), review frequency and status.',
    permissionModule: 'she',
    suite: 'om',
    icon: 'clipboard',
    refPrefix: 'HSP',
    titleField: 'title',
    fields: [
      f('title', 'Plan', 'text', { required: true, listColumn: true, sortOrder: 10 }),
      f('scope', 'Scope', 'text', { listColumn: true, sortOrder: 20 }),
      f('objectives', 'Objectives', 'textarea', { listColumn: false, sortOrder: 30 }),
      f('owner', 'Owner', 'text', { required: true, listColumn: true, sortOrder: 40 }),
      f('responsibilityMatrix', 'RACI / responsibilities', 'textarea', { listColumn: false, sortOrder: 50 }),
      f('reviewFrequency', 'Review frequency', 'select', {
        options: ['Monthly', 'Quarterly', 'Semi-annual', 'Annual'],
        required: true, defaultValue: 'Quarterly', listColumn: true, sortOrder: 60,
      }),
      f('nextReviewDate', 'Next review', 'date', { required: true, listColumn: true, sortOrder: 70 }),
      f('status', 'Status', 'status', {
        options: ['Draft', 'Approved', 'Under review', 'Superseded'],
        required: true, defaultValue: 'Draft', align: 'right', listColumn: true, sortOrder: 80,
      }),
    ],
  },
  {
    key: 'hse_permits',
    label: 'HSE permits to work',
    description:
      'Permit to work: type, issuer, receiver, validity window and closure. Open permits gate high-risk activities.',
    permissionModule: 'she',
    suite: 'om',
    icon: 'shield',
    refPrefix: 'PTW',
    titleField: 'type',
    fields: [
      f('type', 'Permit type', 'select', {
        options: ['Hot work', 'Work at height', 'Confined space', 'Electrical', 'Excavation', 'Other'],
        required: true, listColumn: true, sortOrder: 10,
      }),
      f('activity', 'Linked activity / WBS', 'text', { listColumn: true, sortOrder: 20 }),
      f('issuer', 'Issuer', 'text', { required: true, listColumn: true, sortOrder: 30 }),
      f('receiver', 'Receiver', 'text', { required: true, listColumn: true, sortOrder: 40 }),
      f('validFrom', 'Valid from', 'date', { required: true, listColumn: true, sortOrder: 50 }),
      f('validTo', 'Valid to', 'date', { required: true, listColumn: true, sortOrder: 60 }),
      f('controls', 'Safety controls / PPE', 'textarea', { listColumn: false, sortOrder: 70 }),
      f('status', 'Status', 'status', {
        options: ['Open', 'Active', 'Closed', 'Expired'],
        required: true, defaultValue: 'Open', align: 'right', listColumn: true, sortOrder: 80,
      }),
    ],
  },
  {
    key: 'hse_observations',
    label: 'HSE observations',
    description:
      'Unsafe acts and conditions: owner, due date, corrective action and closure. Field evidence with photos.',
    permissionModule: 'she',
    suite: 'om',
    icon: 'eye',
    refPrefix: 'HOB',
    titleField: 'headline',
    fields: [
      f('headline', 'Observation', 'text', { required: true, listColumn: true, sortOrder: 10 }),
      f('category', 'Category', 'select', {
        options: ['Unsafe act', 'Unsafe condition', 'Near miss', 'Environment'],
        required: true, listColumn: true, sortOrder: 20,
      }),
      f('location', 'Location / area', 'text', { listColumn: true, sortOrder: 30 }),
      f('owner', 'Owner', 'text', { required: true, listColumn: true, sortOrder: 40 }),
      f('dueDate', 'Due date', 'date', { required: true, listColumn: true, sortOrder: 50 }),
      f('correctiveAction', 'Corrective action', 'textarea', { listColumn: false, sortOrder: 60 }),
      f('photo', 'Photo', 'file', { listColumn: false, sortOrder: 70 }),
      f('closedDate', 'Closed', 'date', { listColumn: true, sortOrder: 80 }),
      f('status', 'Status', 'status', {
        options: ['Open', 'In progress', 'Closed', 'Overdue'],
        required: true, defaultValue: 'Open', align: 'right', listColumn: true, sortOrder: 90,
      }),
    ],
  },
  {
    key: 'hse_audits',
    label: 'HSE audits',
    description:
      'Safety audit: type, date, auditor, findings and actions with closure.',
    permissionModule: 'she',
    suite: 'om',
    icon: 'search',
    refPrefix: 'HSA',
    titleField: 'title',
    fields: [
      f('title', 'Audit', 'text', { required: true, listColumn: true, sortOrder: 10 }),
      f('type', 'Audit type', 'select', {
        options: ['Planned', 'Spot check', 'Statutory', 'Contractor'],
        required: true, listColumn: true, sortOrder: 20,
      }),
      f('auditor', 'Auditor', 'text', { required: true, listColumn: true, sortOrder: 30 }),
      f('auditedAt', 'Date', 'date', { required: true, listColumn: true, sortOrder: 40 }),
      f('findings', 'Findings', 'textarea', { listColumn: false, sortOrder: 50 }),
      f('actionsRaised', 'Actions raised', 'number', { align: 'right', listColumn: true, sortOrder: 60 }),
      f('closureDate', 'Closed', 'date', { listColumn: true, sortOrder: 70 }),
      f('status', 'Status', 'status', {
        options: ['Scheduled', 'In progress', 'Findings open', 'Closed'],
        required: true, defaultValue: 'Scheduled', align: 'right', listColumn: true, sortOrder: 80,
      }),
    ],
  },
  {
    key: 'spares_catalogue',
    label: 'Spares catalogue',
    description:
      'Store catalogue: item, stock on hand, reorder level and average cost.',
    permissionModule: 'spares',
    suite: 'om',
    icon: 'box',
    refPrefix: 'SPR',
    titleField: 'name',
    fields: [
      f('name', 'Item', 'text', { required: true, listColumn: true, sortOrder: 10 }),
      f('spareCode', 'Code', 'text', { listColumn: true, sortOrder: 20 }),
      f('category', 'Category', 'text', { listColumn: true, sortOrder: 30 }),
      f('unit', 'Unit', 'text', { listColumn: true, sortOrder: 40 }),
      f('stockOnHand', 'Stock on hand', 'number', { align: 'right', listColumn: true, sortOrder: 50 }),
      f('reorderLevel', 'Reorder level', 'number', { align: 'right', listColumn: true, sortOrder: 60 }),
      f('avgCost', 'Avg cost (₹)', 'currency', { align: 'right', listColumn: true, sortOrder: 70 }),
      f('supplier', 'Preferred supplier', 'text', { listColumn: false, sortOrder: 80 }),
      f('status', 'Status', 'status', {
        options: ['In stock', 'Low stock', 'Out of stock'],
        required: true, defaultValue: 'In stock', align: 'right', listColumn: true, sortOrder: 90,
      }),
    ],
  },
  {
    key: 'templates',
    label: 'EPC templates',
    description:
      'Versioned EPC delivery templates. A project carries one template version; a new version is a new row — the old version is never mutated. The register drives which register set and workflow set a project is provisioned with.',
    permissionModule: 'project',
    suite: 'shared',
    icon: 'box',
    refPrefix: 'TPL',
    titleField: 'version',
    fields: [
      f('version', 'Version', 'text', { required: true, listColumn: true, sortOrder: 10 }),
      f('name', 'Template name', 'text', { required: true, listColumn: true, sortOrder: 20 }),
      f('suite', 'Suite', 'select', {
        options: ['epc', 'pmc', 'eptp', 'om'],
        required: true, defaultValue: 'epc', listColumn: true, sortOrder: 30,
      }),
      f('description', 'Description', 'textarea', { listColumn: false, sortOrder: 40 }),
      f('effectiveFrom', 'Effective from', 'date', { listColumn: true, sortOrder: 50 }),
      f('supersedes', 'Supersedes version', 'text', { listColumn: true, sortOrder: 60 }),
      f('owner', 'Owner', 'text', { listColumn: true, sortOrder: 70 }),
      f('status', 'Status', 'status', {
        options: ['Active', 'Draft', 'Superseded', 'Archived'],
        required: true, defaultValue: 'Active', align: 'right', listColumn: true, sortOrder: 80,
      }),
    ],
  },
  {
    key: 'spare_issues',
    label: 'Spare issues',
    description:
      'Issue slips: stock issued against a project or maintenance job, with return tracking.',
    permissionModule: 'spares',
    suite: 'om',
    icon: 'send',
    refPrefix: 'SI',
    titleField: 'issueNo',
    fields: [
      f('issueNo', 'Issue no.', 'text', { required: true, listColumn: true, sortOrder: 10 }),
      f('requestedBy', 'Requested by', 'text', { listColumn: true, sortOrder: 20 }),
      f('project', 'Project', 'text', { listColumn: true, sortOrder: 30 }),
      f('maintenanceJob', 'Maintenance job', 'text', { listColumn: true, sortOrder: 40 }),
      f('itemCount', 'Items', 'number', { align: 'right', listColumn: true, sortOrder: 50 }),
      f('totalAmount', 'Total (₹L)', 'currency', { align: 'right', listColumn: true, sortOrder: 60 }),
      f('issuedBy', 'Issued by', 'text', { listColumn: true, sortOrder: 70 }),
      f('status', 'Status', 'status', {
        options: ['Draft', 'Issued', 'Returned', 'Cancelled'],
        required: true, defaultValue: 'Draft', align: 'right', listColumn: true, sortOrder: 80,
      }),
    ],
  },
  {
    // The MS-Project-style planner (spec v3). The tree, dependencies and dates
    // live in 'plan' as flat JSON; the screen's engine computes start/finish,
    // roll-up and critical path from it. One row = one saved plan; the
    // project ref scopes the plans to a project (F9: multiple plans).
    key: 'project_planner',
    label: 'Project planner',
    description:
      'Phase/subtask schedules with finish-to-start dependencies, roll-up dates, critical path and a Gantt view. The plan is stored as JSON and computed in the browser; a summary is kept here for audit.',
    permissionModule: 'project',
    suite: 'epc',
    icon: 'calendar',
    refPrefix: 'PP',
    titleField: 'name',
    fields: [
      f('project', 'Project', 'ref', { refType: 'project', required: true, listColumn: true, sortOrder: 10 }),
      f('name', 'Plan name', 'text', { required: true, listColumn: true, sortOrder: 20 }),
      f('startDate', 'Project start', 'date', { required: true, listColumn: true, sortOrder: 30 }),
      // The flat task tree (ids, parent, name, dur, pct, preds, open). Hidden
      // from the register table — the planner screen owns it.
      // A detail-level plan (352 tasks) serialises to ~60k chars, far past
      // the old 20k textarea cap that truncated it into broken JSON. The
      // declared maxLen stores it whole; 500k covers a 10x bigger schedule
      // with room to spare (the Mongo document cap is 16MB).
      f('plan', 'Plan (JSON)', 'textarea', { listColumn: false, sortOrder: 40, maxLen: 2_000_000 }),
    ],
  },
];

/** Starter rows so a freshly seeded register is not empty. */
export const RECORD_SAMPLE_SEED: {
  typeKey: string;
  projectCode: string | null;
  data: Record<string, unknown>;
}[] = [
  {
    typeKey: 'compliance_register',
    projectCode: 'LKO',
    data: {
      item: 'Consent to operate',
      authority: 'UP Pollution Control Board',
      reference: 'UPPCB/2026/4412',
      owner: 'Anand Pillai',
      validFrom: '2026-03-11',
      validTo: '2026-10-10',
      evidence: 'Certificate',
      status: 'Expires soon',
    },
  },
  {
    typeKey: 'compliance_register',
    projectCode: 'LKO',
    data: {
      item: 'Factory licence',
      authority: 'Directorate of Factories',
      reference: 'FL/LKO/1189',
      owner: 'Anand Pillai',
      validFrom: '2026-04-02',
      validTo: '2027-04-01',
      evidence: 'Licence copy',
      status: 'Valid',
    },
  },
  {
    typeKey: 'compliance_register',
    projectCode: 'LKO',
    data: {
      item: 'Fire NOC',
      authority: 'UP Fire Service',
      reference: '',
      owner: 'Anand Pillai',
      validFrom: '',
      validTo: '',
      evidence: 'Drawings pending',
      status: 'Application stage',
    },
  },
  {
    typeKey: 'compliance_register',
    projectCode: 'LKO',
    data: {
      item: 'PESO approval — gas storage',
      authority: 'PESO Nagpur',
      reference: 'P/HQ/UP/15/2026',
      owner: 'Rakesh Verma',
      validFrom: '2026-06-18',
      validTo: '2029-06-17',
      evidence: 'Approval letter',
      status: 'Valid',
    },
  },
  {
    typeKey: 'compliance_register',
    projectCode: 'LKO',
    data: {
      item: 'Ground water NOC',
      authority: 'CGWA',
      reference: 'CGWA/UP/2026/771',
      owner: 'Anand Pillai',
      validFrom: '2026-05-20',
      validTo: '2026-10-19',
      evidence: 'NOC copy',
      status: 'Expires soon',
    },
  },
  {
    typeKey: 'risk_register',
    projectCode: 'JPR',
    data: {
      risk: 'Digester fabrication delay',
      category: 'Schedule',
      owner: 'Imran Qureshi',
      likelihood: 'High',
      impact: 'High',
      exposure: 4200000,
      mitigation: 'Second fabrication vendor onboarded; night shift approved.',
      status: 'Mitigating',
    },
  },
  {
    typeKey: 'risk_register',
    projectCode: 'LKO',
    data: {
      risk: 'Feedstock price escalation',
      category: 'Commercial',
      owner: 'Rakesh Verma',
      likelihood: 'Medium',
      impact: 'High',
      exposure: 2800000,
      mitigation: 'Six-month forward contract with two aggregators.',
      status: 'Open',
    },
  },
  {
    typeKey: 'action_tracker',
    projectCode: 'LKO',
    data: {
      action: 'Submit revised BOQ for civil works',
      owner: 'Rakesh Verma',
      source: 'Monthly review — Sep',
      dueDate: '2026-10-25',
      priority: 'High',
      status: 'In progress',
    },
  },
  {
    typeKey: 'action_tracker',
    projectCode: 'LKO',
    data: {
      action: 'Close pending GRN for slurry pumps',
      owner: 'Devendra Yadav',
      source: 'Stores audit',
      dueDate: '2026-10-20',
      priority: 'Medium',
      status: 'Open',
    },
  },

  // QA/QC starters: one ITP with a hold point and one open NCR.
  {
    typeKey: 'itp_plans',
    projectCode: 'LKO',
    data: {
      activity: 'Slurry pump loop commissioning',
      discipline: 'Mechanical',
      inspectionPoint: 'Hydro test before isolation',
      pointType: 'Hold point',
      acceptanceCriterion: 'No leakage at 1.5 x working pressure for 2 hours',
      plannedDate: '2026-11-02',
      inspector: 'QA/QC engineer',
      result: 'Not started',
      status: 'Open',
    },
  },
  {
    typeKey: 'ncr_register',
    projectCode: 'LKO',
    data: {
      headline: 'Grinding tolerance out of spec on structural frame S-12',
      type: 'NCR',
      sourceRef: 'QIC-2026-00018',
      location: 'MDR level 2',
      raisedOn: '2026-10-12',
      cause: 'Fabrication fixture misaligned during assembly',
      correctiveAction: 'Re-grind to 10 mm tolerance; hold point re-inspection',
      owner: 'Erection supervisor',
      dueDate: '2026-10-25',
      status: 'In progress',
    },
  },

  // HSE starters: one plan, one open permit, one observation, one audit.
  {
    typeKey: 'hse_plans',
    projectCode: 'LKO',
    data: {
      title: 'Plant erection HSE plan',
      scope: 'Civil and structural erection',
      objectives: 'Zero LTI during erection phase; 100% toolbox talks',
      owner: 'Rakesh Verma',
      responsibilityMatrix: 'PM accountable, HSE officer responsible, contractors consulted',
      reviewFrequency: 'Monthly',
      nextReviewDate: '2026-11-05',
      status: 'Approved',
    },
  },
  {
    typeKey: 'hse_permits',
    projectCode: 'LKO',
    data: {
      type: 'Hot work',
      activity: 'WBS-05-020 grinding',
      issuer: 'HSE officer',
      receiver: 'Erection crew B',
      validFrom: '2026-10-21',
      validTo: '2026-10-21',
      controls: 'Welding screens, fire extinguisher on standby, hot-work watchman',
      status: 'Open',
    },
  },
  {
    typeKey: 'hse_observations',
    projectCode: 'LKO',
    data: {
      headline: 'Open electrical panel without LOTO tag',
      category: 'Unsafe act',
      location: 'MDR substation',
      owner: 'Electrical supervisor',
      dueDate: '2026-10-28',
      correctiveAction: 'Retraining on LOTO procedure; tag applied',
      status: 'In progress',
    },
  },
  {
    typeKey: 'hse_audits',
    projectCode: 'LKO',
    data: {
      title: 'Monthly statutory safety audit',
      type: 'Statutory',
      auditor: 'State inspector',
      auditedAt: '2026-10-10',
      findings: 'Two fire extinguishers overdue for refilling',
      actionsRaised: 2,
      status: 'Findings open',
    },
  },

  // Commissioning starters: one readiness gate plus one guarantee test per project.
  {
    typeKey: 'commissioning_readiness',
    projectCode: 'LKO',
    data: {
      system: 'Biogas digester - Unit 1',
      area: 'Digester block',
      milestone: 'Pre-SAT',
      mechanicalCompletionPct: 96,
      openPunchItems: 4,
      sparesReady: true,
      manpowerTrained: true,
      safetyClearance: true,
      docsComplete: false,
      verifiedBy: 'K. Ramesh',
      verifiedOn: '2026-09-18',
      blockingItems: 'Gas holder membrane O&M doc not issued; 2 punch items open on valve actuators',
      status: 'Conditional',
    },
  },
  {
    typeKey: 'commissioning_readiness',
    projectCode: 'LKO',
    data: {
      system: 'PSA purification skid',
      area: 'Gas purification bay',
      milestone: 'Pre-FAT',
      mechanicalCompletionPct: 100,
      openPunchItems: 0,
      sparesReady: true,
      manpowerTrained: false,
      safetyClearance: true,
      docsComplete: true,
      verifiedBy: 'K. Ramesh',
      verifiedOn: '2026-09-05',
      blockingItems: 'Operator training on PSA skid pending',
      status: 'Ready',
    },
  },
  {
    typeKey: 'performance_tests',
    projectCode: 'LKO',
    data: {
      parameter: 'Biogas yield per TPD feedstock',
      system: 'Biogas plant',
      unit: 'm3/TPD',
      designValue: 580,
      guaranteedValue: 550,
      achievedValue: 561,
      deviationPct: -0.2,
      testedOn: '2026-10-12',
      witnessedBy: 'Client quality rep',
      remarks: '72-hour trial run; values within guarantee band',
      result: 'Achieved',
      status: 'Closed',
    },
  },
  {
    typeKey: 'performance_tests',
    projectCode: 'LKO',
    data: {
      parameter: 'CH4 concentration',
      system: 'Gas purification',
      unit: '%',
      designValue: 62,
      guaranteedValue: 60,
      achievedValue: 59.4,
      deviationPct: -1,
      testedOn: '2026-10-14',
      witnessedBy: 'Client quality rep',
      remarks: 'Retested after PSA bed swap; awaiting retest witness',
      result: 'Partially achieved',
      status: 'In progress',
    },
  },

  // Handover starters: two milestones, one accepted, one in progress.
  {
    typeKey: 'handover_acceptance',
    projectCode: 'LKO',
    data: {
      milestone: 'Trial run complete - partial handover',
      clientRep: 'M. Deshmukh (client engineer)',
      KecRep: 'Rakesh Verma',
      punchCleared: false,
      asBuiltIssued: true,
      omManualsHanded: true,
      trainingDone: false,
      sparesDelivered: true,
      acceptanceCertNo: '',
      issuedOn: '',
      remarks: 'Operator training and 4 punch items on gas holder membrane outstanding',
      status: 'Ready for acceptance',
    },
  },
  {
    typeKey: 'handover_acceptance',
    projectCode: 'LKO',
    data: {
      milestone: 'Civil works - site access roads',
      clientRep: 'M. Deshmukh (client engineer)',
      KecRep: 'Imran Qureshi',
      punchCleared: true,
      asBuiltIssued: true,
      omManualsHanded: true,
      trainingDone: true,
      sparesDelivered: true,
      acceptanceCertNo: 'ACC/2026/014',
      issuedOn: '2026-08-21',
      remarks: '',
      status: 'Accepted',
    },
  },

  // Closure starters: one in-progress final account and two lessons learned.
  {
    typeKey: 'final_accounts',
    projectCode: 'LKO',
    data: {
      description: 'Final account - civil and structural package',
      contractValue: 420,
      variations: 38.5,
      claims: 18.5,
      retention: 22.75,
      retentionReleased: 0,
      taxesAndDeductions: 32.4,
      netFinalAmount: 416.55,
      submittedOn: '2026-09-30',
      agreedOn: '',
      owner: 'Commercial manager',
      status: 'Under negotiation',
    },
  },
  {
    typeKey: 'lessons_learned',
    projectCode: 'LKO',
    data: {
      lesson: 'Vendor despatch slipped 6 weeks on PSA skid; no hold point in PO schedule',
      category: 'Vendor',
      wentWell: 'Not well',
      context: 'Aqua Process skid despatch moved past 30 Jun, hitting SAT window',
      action: 'Add despatch milestones and weekly expediting to every L1 PO',
      raisedBy: 'Rakesh Verma',
      recordedOn: '2026-10-20',
      status: 'Action in progress',
    },
  },
  {
    typeKey: 'lessons_learned',
    projectCode: 'LKO',
    data: {
      lesson: 'Site mobilisation float fully consumed by monsoon access delay',
      category: 'Schedule',
      wentWell: 'Not well',
      context: 'Access road closure in July pushed WBS-02 by 18 days',
      action: 'Plan 20% weather float on all outdoor civil packages',
      raisedBy: 'Imran Qureshi',
      recordedOn: '2026-10-20',
      status: 'Captured',
    },
  },

  // Costing starters: one open client claim against the LKO budget.
  {
    typeKey: 'claims_register',
    projectCode: 'LKO',
    data: {
      description: 'Pumping station additional civil works not in original scope',
      direction: 'Client claim',
      category: 'Civil',
      amount: 18.5,
      raisedOn: '2026-10-05',
      dueDate: '2026-11-30',
      owner: 'Commercial manager',
      status: 'In negotiation',
    },
  },

  // Billing starters: one receipt against an RA bill.
  {
    typeKey: 'collection_receipts',
    projectCode: 'LKO',
    data: {
      billRef: 'RA-2026-00003',
      amount: 12.5,
      receivedOn: '2026-10-18',
      reference: 'NEFT/2026/4471',
      method: 'NEFT',
      against: 'Bill',
      status: 'Reconciled',
    },
  },

  // Planning starters: one WBS chain so the CPM engine has a network to walk.
  // VR constraints are applied on the register fields, not on sample rows.

  // WBS-01 → WBS-02 → WBS-03 is the critical spine; WBS-04 runs parallel with
  // float, and WBS-05 depends on two predecessors (a join).
  {
    typeKey: 'wbs_register',
    projectCode: 'LKO',
    data: {
      wbsCode: 'WBS-01',
      description: 'Site mobilisation and setting out',
      level: 'Activity',
      parentCode: 'WBS-00',
      discipline: 'General',
      owner: 'Imran Qureshi',
      baseStart: '2026-02-02',
      baseFinish: '2026-03-25',
      actualStart: '2026-02-02',
      actualFinish: '2026-03-24',
      forecastFinish: '2026-03-25',
      progress: 100,
      predecessor: '',
      relType: 'FS',
      lagDays: 0,
      status: 'Completed',
    },
  },
  {
    typeKey: 'wbs_register',
    projectCode: 'LKO',
    data: {
      wbsCode: 'WBS-02',
      description: 'Civil and foundation works',
      level: 'Activity',
      parentCode: 'WBS-00',
      discipline: 'Civil',
      owner: 'Shree Constructions',
      baseStart: '2026-03-26',
      baseFinish: '2026-06-29',
      actualStart: '2026-03-25',
      forecastFinish: '2026-06-29',
      progress: 78,
      predecessor: 'WBS-01',
      relType: 'FS',
      lagDays: 0,
      status: 'In progress',
    },
  },
  {
    typeKey: 'wbs_register',
    projectCode: 'LKO',
    data: {
      wbsCode: 'WBS-03',
      description: 'Digester fabrication and erection',
      level: 'Activity',
      parentCode: 'WBS-00',
      discipline: 'Mechanical',
      owner: 'Shakti Fabricators',
      baseStart: '2026-06-30',
      baseFinish: '2026-09-22',
      forecastFinish: '2026-09-22',
      progress: 0,
      predecessor: 'WBS-02',
      relType: 'FS',
      lagDays: 0,
      status: 'Baseline',
    },
  },
  {
    typeKey: 'wbs_register',
    projectCode: 'LKO',
    data: {
      wbsCode: 'WBS-04',
      description: 'PSA purification skid — vendor despatch',
      level: 'Activity',
      parentCode: 'WBS-00',
      discipline: 'Mechanical',
      owner: 'Aqua Process',
      baseStart: '2026-06-30',
      baseFinish: '2026-08-14',
      forecastFinish: '2026-08-14',
      progress: 20,
      predecessor: 'WBS-02',
      relType: 'FS',
      lagDays: 0,
      status: 'In progress',
    },
  },
  {
    typeKey: 'wbs_register',
    projectCode: 'LKO',
    data: {
      wbsCode: 'WBS-05',
      description: 'Integration, piping and instrumentation',
      level: 'Activity',
      parentCode: 'WBS-00',
      discipline: 'Piping',
      owner: 'Site team',
      baseStart: '2026-09-23',
      baseFinish: '2026-11-30',
      forecastFinish: '2026-11-30',
      progress: 0,
      predecessor: 'WBS-03',
      relType: 'FS',
      lagDays: 0,
      status: 'Baseline',
    },
  },
  {
    typeKey: 'wbs_register',
    projectCode: 'LKO',
    data: {
      wbsCode: 'WBS-06',
      description: 'Trial run and handover',
      level: 'Activity',
      parentCode: 'WBS-00',
      discipline: 'General',
      owner: 'Rakesh Verma',
      baseStart: '2026-12-01',
      baseFinish: '2027-01-09',
      forecastFinish: '2027-01-09',
      progress: 0,
      predecessor: 'WBS-05',
      relType: 'FS',
      lagDays: 0,
      status: 'Baseline',
    },
  },

  // Templates: one active, one superseded.
  {
    typeKey: 'templates',
    projectCode: null,
    data: {
      version: 'v2.1',
      name: 'KEC Agritech EPC Template',
      suite: 'epc',
      description: 'Standard EPC delivery template for agritech gasification plants, 2026 edition.',
      effectiveFrom: '2026-01-01',
      supersedes: 'v2.0',
      owner: 'PMO',
      status: 'Active',
    },
  },
  {
    typeKey: 'templates',
    projectCode: null,
    data: {
      version: 'v2.0',
      name: 'KEC Agritech EPC Template',
      suite: 'epc',
      description: 'Superseded by v2.1 — retained for projects created before Jan 2026.',
      effectiveFrom: '2025-01-01',
      supersedes: 'v1.4',
      owner: 'PMO',
      status: 'Superseded',
    },
  },

  // Vendor performance: one auto-scored row and one manual review.
  {
    typeKey: 'vendor_performance',
    projectCode: null,
    data: {
      vendor: 'Shakti Fabricators',
      period: '2026',
      onTimeDeliveryPct: 82,
      qualityRejectionPct: 8,
      responsivenessScore: 4.6,
      overallScore: 79,
      grade: 'B',
      source: 'Auto (GRN/PO data)',
      reviewedBy: 'System',
      reviewedOn: '2026-10-01',
      remarks: 'Auto-computed from 14 GRN records in FY 2026.',
    },
  },
  {
    typeKey: 'vendor_performance',
    projectCode: null,
    data: {
      vendor: 'Aqua Process',
      period: '2026',
      onTimeDeliveryPct: 50,
      qualityRejectionPct: 15,
      responsivenessScore: 4.4,
      overallScore: 58,
      grade: 'C',
      source: 'Manual review',
      reviewedBy: 'Procurement manager',
      reviewedOn: '2026-09-15',
      remarks: 'PSA skid despatch slipped 6 weeks; flagged for vendor meeting',
    },
  },

  // DMS starters: one current + one superseded document version, one transmittal.
  {
    typeKey: 'document_versions',
    projectCode: 'LKO',
    data: {
      docNo: 'DWG-MDR-0001',
      title: 'MDR plot plan',
      rev: 'B',
      supersedes: 'A',
      issuedOn: '2026-06-10',
      issuer: 'Design office',
      reason: 'Feedstock yard relocation per client comment',
      status: 'Superseded',
    },
  },
  {
    typeKey: 'document_versions',
    projectCode: 'LKO',
    data: {
      docNo: 'DWG-MDR-0001',
      title: 'MDR plot plan',
      rev: 'C',
      supersedes: 'B',
      issuedOn: '2026-07-22',
      issuer: 'Design office',
      reason: 'Piping corridor width increased per hydraulic analysis',
      status: 'Current',
    },
  },
  {
    typeKey: 'transmittal_log',
    projectCode: 'LKO',
    data: {
      transmittalNo: 'TXN/2026/0042',
      docNo: 'DWG-MDR-0001',
      title: 'MDR plot plan',
      rev: 'C',
      purpose: 'For approval',
      recipient: 'Client engineer — M. Deshmukh',
      sentOn: '2026-07-25',
      dueBack: '2026-08-08',
      response: 'Approved with comments',
      receivedOn: '2026-08-06',
      remarks: 'Two minor dimension corrections requested; Rev D pending',
      status: 'In review',
    },
  },

  // Back-Office starters. Enough rows to show the shape of each register and to
  // let the ref-prefix counters produce a first ID; the rest is entered live.
  {
    typeKey: 'leads',
    projectCode: null,
    data: {
      name: 'Arun Patil',
      company: 'Patil Agro Energy LLP',
      designation: 'Managing Partner',
      mobile: '9822011234',
      email: 'arun@patilagro.in',
      location: 'Maharashtra · Nashik',
      serviceInterest: 'Turnkey CBG',
      capacity: 6,
      fundingMode: 'Bank',
      source: 'Event / expo',
      campaign: 'Agri Expo 2026',
      owner: 'Neha Sharma',
      team: 'West',
      region: 'West',
      temperature: 'Hot',
      nextFollowUp: '2026-10-08',
      status: 'Site visit / meeting',
    },
  },
  {
    typeKey: 'leads',
    projectCode: null,
    data: {
      name: 'Meera Nair',
      company: 'Coastal Biogas Ventures',
      designation: 'Head of Projects',
      mobile: '9847002211',
      email: 'meera@coastalbiogas.com',
      location: 'Kerala · Kochi',
      serviceInterest: 'O&M',
      capacity: 2,
      fundingMode: 'Own',
      source: 'WhatsApp inbound',
      owner: 'Neha Sharma',
      team: 'South',
      region: 'South',
      temperature: 'Warm',
      nextFollowUp: '2026-10-06',
      status: 'Qualified',
    },
  },
  {
    typeKey: 'contracts',
    projectCode: null,
    data: {
      client: 'Shree Agro Energy Pvt Ltd',
      contractType: 'PMC',
      entity: 'KEC Agritech Pvt. Ltd.',
      projectName: 'Kanpur 150 TPD CBG — PMC',
      location: 'Kanpur, Uttar Pradesh',
      capacity: 150,
      value: 18_500_000,
      advancePct: 10,
      retentionPct: 5,
      contractDate: '2026-08-14',
      completionDate: '2027-06-30',
      signatory: 'Jitendra Narayan',
      clientSignatory: 'Arvind Shukla',
      status: 'Active',
    },
  },
  {
    typeKey: 'payment_milestones',
    projectCode: null,
    data: {
      contract: 'CT-2026-00001',
      description: 'Advance on signing',
      trigger: 'Date-based',
      scopeLines: 'SL-01, SL-02',
      amount: 1_850_000,
      plannedDate: '2026-08-20',
      achievedDate: '2026-08-18',
      invoiceDate: '2026-08-19',
      receivedDate: '2026-08-27',
      evidence: 'Signed contract',
      status: 'Paid',
    },
  },
  {
    typeKey: 'payment_milestones',
    projectCode: null,
    data: {
      contract: 'CT-2026-00001',
      description: 'JFR accepted by client',
      trigger: 'Event-based',
      scopeLines: 'SL-03',
      amount: 2_775_000,
      plannedDate: '2026-11-30',
      evidence: 'Client acceptance certificate',
      status: 'Not due',
    },
  },
  {
    typeKey: 'service_orders',
    projectCode: null,
    data: {
      contract: 'CT-2026-00001',
      client: 'Shree Agro Energy Pvt Ltd',
      department: 'PMC',
      scopeLines: 'JFR, commercial enablement, DPR, financial closure',
      departmentHead: 'Rakesh Verma',
      receivingSystem: 'PMC ERP',
      targetDate: '2027-06-30',
      status: 'Project created',
    },
  },
  {
    typeKey: 'tasks',
    projectCode: null,
    data: {
      title: 'Confirm scope lines for the O&M service order',
      owner: 'Sunita Rao',
      department: 'Back office',
      linkedTo: 'SO-2026-00002',
      priority: 'High',
      dueDate: '2026-10-10',
      recurrence: 'None',
      status: 'In progress',
    },
  },
  {
    // A starter plan mirroring the spec §9 sample so the planner screen has
    // something to open on a fresh database.
    typeKey: 'project_planner',
    projectCode: 'LKO',
    data: {
      name: 'Sample plan (spec)',
      startDate: '2026-10-01',
      plan: JSON.stringify([
        { id: 1, p: null, name: 'Initiation & Approvals', dur: 1, pct: 0, pred: [], open: true },
        { id: 2, p: 1, name: 'Kickoff meeting', dur: 3, pct: 100, pred: [], open: true },
        { id: 3, p: 1, name: 'Board & budget approval', dur: 5, pct: 100, pred: [2], open: true },
        { id: 4, p: 1, name: 'Site survey & soil study', dur: 7, pct: 100, pred: [2], open: true },
        { id: 5, p: null, name: 'Engineering & Permits', dur: 1, pct: 0, pred: [], open: true },
        { id: 6, p: 5, name: 'Process design', dur: 10, pct: 90, pred: [4], open: true },
        { id: 7, p: 5, name: 'Detailed drawings', dur: 12, pct: 60, pred: [6], open: true },
        { id: 8, p: 5, name: 'Environmental clearance', dur: 25, pct: 50, pred: [3], open: true },
        { id: 9, p: 5, name: 'Pollution board NOC', dur: 14, pct: 20, pred: [8], open: true },
      ]),
    },
  },
];
