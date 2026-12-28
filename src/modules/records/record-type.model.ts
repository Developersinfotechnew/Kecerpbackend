import { Schema, model, type Document, type Types } from 'mongoose';

/**
 * Record type — the metadata that defines a register.
 *
 * This is the loose-coupling payoff. A "compliance register", a "risk register",
 * an "action tracker", a "spares catalogue" are all the same shape: a named list
 * of typed fields. An admin creates the type here and the register exists; no
 * model, controller, route or React file is written or deployed.
 *
 * A record type is deliberately NOT a general schema language. It covers the
 * registers that are a list of rows with a status and an owner. Anything with
 * real behaviour — approvals, money movement, stock ledgers — stays a typed
 * module, because those need transactional guarantees this engine will not give.
 */

export const FIELD_TYPES = [
  'text',
  'textarea',
  'number',
  'currency',
  'percent',
  'date',
  'select',
  /**
   * Several chosen words in one field. The value is an array of strings;
   * a legacy single string (or a comma-separated import cell) reads back
   * as a list, so old rows need no rewrite.
   */
  'multiSelect',
  'status',
  'ref',
  'boolean',
  'file',
  /**
   * Multiple documents / images. The value is an array of the same small
   * descriptors a `file` field stores (url, name, size, mimetype). A legacy
   * single descriptor is read back as a one-item array.
   */
  'files',
  /**
   * CR-11: an inline table. The value is an array of plain objects; the
   * `tableColumns` list on the field declares which keys each row carries.
   * The DPR uses it for "activities done today" and "hindrances / delays".
   */
  'table',
] as const;
export type FieldType = (typeof FIELD_TYPES)[number];

export const REF_TARGETS = ['project', 'user', 'client'] as const;
export type RefTarget = (typeof REF_TARGETS)[number];

export interface IRecordField {
  /** Stable machine key. Never change it once records exist against the type. */
  key: string;
  label: string;
  type: FieldType;

  required: boolean;

  /** Allowed values for `select` and `status`. */
  options: string[];

  /**
   * Live option source: a register key. When set on a `select` field, the
   * dropdown is fed from that register's title values instead of static
   * options — e.g. the GRN vendor list follows the Vendor master. Loose
   * coupling: one optional key, no engine change.
   */
  optionsFrom?: string;

  /**
   * Scope for `optionsFrom`. When 'project', the live option list is loaded
   * for the record's own project, not globally: a DSR entry gets this
   * project's plan (WBS) in its task dropdown, never another project's.
   */
  optionsFromScope?: string;

  /**
   * Auto-reflect: when a `select` field is fed from a register (optionsFrom),
   * picking an option copies that row's declared fields onto the form. Keys
   * are the target form field keys, values are the source row's data keys —
   * e.g. the GRN's PO select reflects the PO's item and quantity so the
   * receipt reads exactly what the PO bought.
   */
  optionsFromDetail?: Record<string, string>;

  /**
   * Linked dropdown: when a select field is fed from a register, its option
   * list can be narrowed to the source rows whose `matchField` equals the
   * chosen row's `sourceKey` of another, sibling select in the same form
   * (`fromField`). The DSR's sub-task picker lists only the WBS tasks whose
   * parent is the main task the engineer just chose — "1 containing the
   * phase (main WBS), another containing the tasks (sub task)".
   */
  optionsFromFilter?: { fromField: string; matchField: string; sourceKey?: string };

  /**
   * Static row filter for optionsFrom: keep only the source rows whose
   * declared data keys equal the given values (compared as strings; an
   * empty-string value matches a missing/blank field). The DSR main-task
   * picker lists only the plan's top-level rows (parentCode blank) — the
   * phases — so the sub-task picker then shows what's under the one picked.
   */
  optionsFromWhere?: Record<string, string>;

  /**
   * The options a status/select field shows on the ADD form when the client
   * wants a single path in (the DSR add form shows only "Submit for
   * approval"). The edit form and the register's chip keep the full
   * `options` set, and validation runs against `options`, so every create
   * word must also live in `options`. Empty/absent = the create form shows
   * the full set, as before.
   */
  createOptions?: string[];

  /** Target collection for `ref`. Empty string for every other type. */
  refType: RefTarget | '';

  /** Right-align numeric and currency columns. */
  align: 'left' | 'right';
  listColumn: boolean;

  /** Default for `status` fields, and the initial value of a new record. */
  defaultValue: string;

  sortOrder: number;

  // --- validation constraints (VR rules) ---

  /** Minimum value for number/currency/percent. undefined = no lower bound. */
  min?: number;

  /** Maximum value for number/currency/percent. undefined = no upper bound. */
  max?: number;

  /** Maximum characters for text/textarea. undefined = no limit. */
  maxLen?: number;

  /** CR-11: column keys for a table field. Ignored by every other type. */
  tableColumns?: string[];

  /**
   * What the table editor labels each row: the card header, the remove button
   * and the add button. Planner-backed task tables read "Task"; a people
   * table such as the Client KYC proprietor/partner/director list sets its own
   * label ("Person"). Absent = "Task" for planner tables, "Row" otherwise.
   */
  tableRowLabel?: string;

  /**
   * Cell editors for a table field's rows, one spec per row key. A key
   * without a spec gets a free-text cell. A 'select' cell is fed from a
   * source: `optionsFrom` names the source. For the DSR plan-tasks table
   * the source is the project planner's plan JSON — `level` picks the
   * node tier (root = main task, child = sub task) and `parentCell`
   * links a child cell to the sibling cell holding the picked root, so
   * the sub-task list follows the main task of the same row.
   */
  tableColumnSpecs?: Array<{
    key: string;
    label?: string;
    type: 'text' | 'select' | 'number' | 'percent' | 'files' | 'subtasks';
    optionsFrom?: string;
    optionsFromScope?: string;
    level?: 'root' | 'child' | 'grandchild';
    parentCell?: string;
    min?: number;
    max?: number;
    /** Render the cell as a fixed value (e.g. the L1 rate locked on a PO). */
    readonly?: boolean;
  }>;

  /** Anchor JS regex pattern string for text fields. undefined = no pattern check. */
  pattern?: string;
}

export interface IRecordType extends Document {
  _id: Types.ObjectId;

  /** URL-safe key, used in the route: /register/<key>. */
  key: string;
  label: string;
  description: string;

  /** Permission module this register is gated on: `<module>:view|create|...`. */
  permissionModule: string;

  suite: 'backoffice' | 'epc' | 'pmc' | 'eptp' | 'om' | 'shared';
  icon: string;

  /** Human reference prefix, e.g. "CMP" produces CMP-0042. */
  refPrefix: string;

  fields: IRecordField[];

  /** Field key whose value labels a record in a picker. Falls back to `ref`. */
  titleField: string;

  isSystem: boolean;
  isActive: boolean;

  deletedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const fieldSchema = new Schema<IRecordField>(
  {
    key: {
      type: String,
      required: true,
      trim: true,
      match: [/^[a-z][a-zA-Z0-9]*$/, 'Field key must be camelCase, starting lowercase'],
    },
    label: { type: String, required: true, trim: true },
    type: { type: String, enum: FIELD_TYPES, required: true },

    required: { type: Boolean, default: false },

    options: { type: [String], default: [] },

    // Live option source register; undefined for every field without one.
    optionsFrom: { type: String, default: undefined },
    optionsFromScope: { type: String, default: undefined },
    optionsFromDetail: { type: Object, default: undefined },
    optionsFromFilter: { type: Object, default: undefined },
    optionsFromWhere: { type: Object, default: undefined },
    createOptions: { type: [String], default: undefined },

    refType: { type: String, enum: [...REF_TARGETS, ''], default: '' },

    align: { type: String, enum: ['left', 'right'], default: 'left' },
    listColumn: { type: Boolean, default: true },

    defaultValue: { type: String, default: '' },

    sortOrder: { type: Number, default: 100 },

    // Validation constraint fields. All optional; absent means no constraint.
    min: { type: Number, default: undefined },
    max: { type: Number, default: undefined },
    maxLen: { type: Number, default: undefined },
    pattern: { type: String, default: undefined },

    // CR-11: column names an inline table field expects on each row.
    tableColumns: { type: [String], default: [] },

    // Label the table editor gives each row (card header, add/remove button).
    // Planner task tables read "Task"; a people table names its rows "Person".
    tableRowLabel: { type: String, default: undefined },

    // DSR plan-tasks table: per-column cell editor specs, stored as plain
    // JSON (Mixed) so nested option-source keys survive the round-trip.
    tableColumnSpecs: { type: [Schema.Types.Mixed], default: undefined },
  },
  { _id: false },
);

const recordTypeSchema = new Schema<IRecordType>(
  {
    key: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
      match: [/^[a-z][a-z0-9_]*$/, 'Type key must be lowercase with underscores'],
    },
    label: { type: String, required: true, trim: true },
    description: { type: String, default: '', trim: true },

    permissionModule: { type: String, required: true, trim: true },

    suite: {
      type: String,
      enum: ['backoffice', 'epc', 'pmc', 'eptp', 'om', 'shared'],
      default: 'shared',
      index: true,
    },
    icon: { type: String, default: 'list' },

    refPrefix: { type: String, required: true, uppercase: true, trim: true },

    fields: {
      type: [fieldSchema],
      default: [],
      validate: {
        validator: (fields: IRecordField[]) => {
          const keys = fields.map((f) => f.key);
          return new Set(keys).size === keys.length;
        },
        message: 'Field keys must be unique within a record type',
      },
    },

    titleField: { type: String, default: '' },

    // Seeded types cannot be deleted, only edited or deactivated. Removing a
    // type that screens depend on would 404 those screens.
    isSystem: { type: Boolean, default: false },
    isActive: { type: Boolean, default: true },

    deletedAt: { type: Date, default: null },
  },
  {
    timestamps: true,
    collection: 'record_types',
  },
);

recordTypeSchema.index({ isActive: 1, suite: 1 });

export const RecordType = model<IRecordType>('RecordType', recordTypeSchema);
