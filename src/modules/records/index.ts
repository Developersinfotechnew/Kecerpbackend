export { recordRouter } from './record.routes.js';

export { RecordType } from './record-type.model.js';
export type { IRecordType, IRecordField, FieldType, RefTarget } from './record-type.model.js';

export { DataRecord, Counter } from './record.model.js';
export type { IRecord, IActor } from './record.model.js';

export { RECORD_TYPE_SEED, RECORD_SAMPLE_SEED } from './record.seed.js';
export type { RecordTypeSeed } from './record.seed.js';

export {
  createRecord,
  getRecordOrFail,
  getTypeOrFail,
  listRecords,
  listTypes,
  softDeleteRecord,
  updateRecord,
  validateData,
} from './record.service.js';
export type { Actor, ScopeFilter, ListedRecord } from './record.service.js';
