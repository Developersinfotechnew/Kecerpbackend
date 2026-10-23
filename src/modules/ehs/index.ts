export { Incident, type IIncident, type IncidentSeverity, type IncidentStatus } from './incident.model.js';
export { SafetyCheck, type ISafetyCheck, type ISafetyCheckItem, type SafetyCheckStatus } from './safety-check.model.js';

export {
  type Actor,
  type CreateIncidentInput,
  type CreateSafetyCheckInput,
  type IncidentOut,
  type ListIncidentsOptions,
  type ListSafetyChecksOptions,
  type SafetyCheckItemInput,
  type SafetyCheckOut,
  type ScopeFilter,
  type UpdateIncidentInput,
  type UpdateSafetyCheckInput,
} from './ehs.service.js';
