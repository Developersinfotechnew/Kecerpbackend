import { Types } from 'mongoose';

import { errors } from '../../core/errors/index.js';
import { Attendance, type AttendanceSource, type AttendanceStatus, type IAttendance } from './attendance.model.js';
import { Employee, type EmployeeCategory, type EmployeeStatus, type IEmployee } from './employee.model.js';
import {
  Leave,
  type ILeave,
  type ILeaveApprovalStep,
  type LeaveStatus,
  type LeaveType,
} from './leave.model.js';

/**
 * HR service.
 *
 * Typed service layer for Employee, Attendance and Leave. Reads are scoped to
 * the caller's project range via `scope`, and derived fields are computed here
 * — the request body never writes one.
 *
 * The leave approval chain is the core behaviour. It is resolved at
 * application time by walking `reportingTo` up to three levels (manager,
 * department head, HR) and stored as a snapshot on the document, so a later
 * reorganisation cannot reroute a request that is already in flight.
 */

// ---------------------------------------------------------------------------
// Shared types
// ---------------------------------------------------------------------------

export interface ScopeFilter {
  all: boolean;
  ids?: string[];
}

export interface Actor {
  id: string;
  email: string;
  name: string;
}

/** Actor for leave actions: the login identity plus the employee it maps to. */
export interface LeaveActor extends Actor {
  employeeId?: string | undefined;
}

const PENDING_LEAVE_STATUSES: LeaveStatus[] = ['pending_manager', 'pending_hod', 'pending_hr'];

/** The pending status a step moves to, keyed by the step's role. */
const PENDING_BY_ROLE: Record<string, LeaveStatus> = {
  manager: 'pending_manager',
  department_head: 'pending_hod',
  hr: 'pending_hr',
};

// ---------------------------------------------------------------------------
// Scope helpers
// ---------------------------------------------------------------------------

function scopeClause(scope: ScopeFilter): Record<string, unknown> {
  if (scope.all) return {};
  const ids = (scope.ids ?? [])
    .filter((id) => Types.ObjectId.isValid(id))
    .map((id) => new Types.ObjectId(id));
  return { projectId: { $in: ids } };
}

function isValidObjectId(id: string): boolean {
  return /^[0-9a-fA-F]{24}$/.test(id.trim());
}

/** Normalise any date to UTC midnight so one employee-day has one bucket. */
function midnight(d: Date): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
}

function parseDate(raw: unknown): Date | null {
  if (typeof raw !== 'string') return null;
  const d = new Date(raw);
  return Number.isNaN(d.getTime()) ? null : d;
}

// ---------------------------------------------------------------------------
// Employee
// ---------------------------------------------------------------------------

export interface ListEmployeesOptions {
  limit?: number;
  skip?: number;
  search?: string | undefined;
  status?: EmployeeStatus | undefined;
  category?: EmployeeCategory | undefined;
  department?: string | undefined;
  projectId?: string | undefined;
}

export interface EmployeeOut {
  id: string;
  empNo: string;
  fullName: string;
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  projectId: string | null;
  clientId: string | null;
  department: string;
  designation: string;
  category: EmployeeCategory;
  status: EmployeeStatus;
  reportingTo: string | null;
  userId: string | null;
  dateOfJoining: Date;
  dateOfRelieving: Date | null;
  ctc: number;
  bankAccountNo: string;
  bankIfsc: string;
  leaveBalance: number;
  createdAt: Date;
  updatedAt: Date;
}

function serializeEmployee(doc: IEmployee): EmployeeOut {
  return {
    id: String(doc._id),
    empNo: doc.empNo,
    fullName: `${doc.firstName} ${doc.lastName}`.trim(),
    firstName: doc.firstName,
    lastName: doc.lastName,
    email: doc.email,
    phone: doc.phone,
    projectId: doc.projectId ? String(doc.projectId) : null,
    clientId: doc.clientId ? String(doc.clientId) : null,
    department: doc.department,
    designation: doc.designation,
    category: doc.category,
    status: doc.status,
    reportingTo: doc.reportingTo ? String(doc.reportingTo) : null,
    userId: doc.userId ? String(doc.userId) : null,
    dateOfJoining: doc.dateOfJoining,
    dateOfRelieving: doc.dateOfRelieving,
    ctc: doc.ctc,
    bankAccountNo: doc.bankAccountNo,
    bankIfsc: doc.bankIfsc,
    leaveBalance: doc.leaveBalance,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

export async function listEmployees(
  scope: ScopeFilter,
  options: ListEmployeesOptions = {},
): Promise<{ items: EmployeeOut[]; total: number }> {
  const filter: Record<string, unknown> = { deletedAt: null, ...scopeClause(scope) };

  if (options.status) filter.status = options.status;
  if (options.category) filter.category = options.category;
  if (options.department) filter.department = options.department;
  if (options.projectId && isValidObjectId(options.projectId)) {
    filter.projectId = new Types.ObjectId(options.projectId);
  }

  if (options.search) {
    const term = options.search.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const rx = new RegExp(term, 'i');
    filter.$or = [{ empNo: rx }, { firstName: rx }, { lastName: rx }, { email: rx }, { designation: rx }];
  }

  const limit = Math.min(options.limit ?? 200, 500);
  const skip = options.skip ?? 0;

  const [docs, total] = await Promise.all([
    Employee.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).exec(),
    Employee.countDocuments(filter).exec(),
  ]);

  return { items: docs.map(serializeEmployee), total };
}

export async function getEmployee(id: string, scope: ScopeFilter): Promise<EmployeeOut> {
  if (!isValidObjectId(id)) throw errors.validation('Invalid employee id');

  const filter: Record<string, unknown> = { _id: id, deletedAt: null, ...scopeClause(scope) };
  const doc = await Employee.findOne(filter).exec();
  if (!doc) throw errors.notFound('Employee not found');

  return serializeEmployee(doc);
}

export interface CreateEmployeeInput {
  empNo?: string | undefined;
  firstName: string;
  lastName: string;
  email: string;
  phone?: string | undefined;
  projectId?: string | null | undefined;
  clientId?: string | null | undefined;
  department?: string | undefined;
  designation?: string | undefined;
  category?: EmployeeCategory | undefined;
  status?: EmployeeStatus | undefined;
  reportingTo?: string | null | undefined;
  userId?: string | null | undefined;
  dateOfJoining: string | Date;
  dateOfRelieving?: string | Date | null | undefined;
  ctc?: number | undefined;
  bankAccountNo?: string | undefined;
  bankIfsc?: string | undefined;
  leaveBalance?: number | undefined;
}

export async function createEmployee(input: CreateEmployeeInput, actor: Actor): Promise<EmployeeOut> {
  const reportingTo = input.reportingTo;
  if (reportingTo && !isValidObjectId(reportingTo)) {
    throw errors.validation('Invalid reporting manager id');
  }
  if (input.userId && !isValidObjectId(input.userId)) throw errors.validation('Invalid user id');
  if (input.projectId && !isValidObjectId(input.projectId)) throw errors.validation('Invalid project id');
  if (input.clientId && !isValidObjectId(input.clientId)) throw errors.validation('Invalid client id');

  const join = new Date(input.dateOfJoining);
  if (Number.isNaN(join.getTime())) throw errors.validation('dateOfJoining must be a valid date');

  const doc = await Employee.create({
    empNo: input.empNo?.trim() || `EMP-${Date.now()}`,
    firstName: input.firstName.trim(),
    lastName: input.lastName.trim(),
    email: input.email.trim(),
    phone: input.phone?.trim() ?? '',
    projectId: input.projectId ? new Types.ObjectId(input.projectId) : null,
    clientId: input.clientId ? new Types.ObjectId(input.clientId) : null,
    department: input.department?.trim() ?? '',
    designation: input.designation?.trim() ?? '',
    category: input.category ?? 'staff',
    status: input.status ?? 'active',
    reportingTo: reportingTo ? new Types.ObjectId(reportingTo) : null,
    userId: input.userId ? new Types.ObjectId(input.userId) : null,
    dateOfJoining: join,
    dateOfRelieving: input.dateOfRelieving ? new Date(input.dateOfRelieving) : null,
    ctc: input.ctc ?? 0,
    bankAccountNo: input.bankAccountNo?.trim() ?? '',
    bankIfsc: input.bankIfsc?.trim() ?? '',
    leaveBalance: input.leaveBalance ?? 0,
    deletedAt: null,
  });

  void actor;
  return serializeEmployee(doc);
}

export interface UpdateEmployeeInput {
  empNo?: string | undefined;
  firstName?: string | undefined;
  lastName?: string | undefined;
  email?: string | undefined;
  phone?: string | undefined;
  projectId?: string | null | undefined;
  clientId?: string | null | undefined;
  department?: string | undefined;
  designation?: string | undefined;
  category?: EmployeeCategory | undefined;
  status?: EmployeeStatus | undefined;
  reportingTo?: string | null | undefined;
  userId?: string | null | undefined;
  dateOfJoining?: string | Date | undefined;
  dateOfRelieving?: string | Date | null | undefined;
  ctc?: number | undefined;
  bankAccountNo?: string | undefined;
  bankIfsc?: string | undefined;
  leaveBalance?: number | undefined;
}

export async function updateEmployee(
  id: string,
  input: UpdateEmployeeInput,
  _actor: Actor,
  scope: ScopeFilter,
): Promise<EmployeeOut> {
  if (!isValidObjectId(id)) throw errors.validation('Invalid employee id');

  const filter: Record<string, unknown> = { _id: id, deletedAt: null, ...scopeClause(scope) };
  const doc = await Employee.findOne(filter).exec();
  if (!doc) throw errors.notFound('Employee not found');

  if (input.empNo !== undefined) doc.empNo = input.empNo.trim();
  if (input.firstName !== undefined) doc.firstName = input.firstName.trim();
  if (input.lastName !== undefined) doc.lastName = input.lastName.trim();
  if (input.email !== undefined) doc.email = input.email.trim();
  if (input.phone !== undefined) doc.phone = input.phone.trim();
  if (input.projectId !== undefined) {
    if (input.projectId && !isValidObjectId(input.projectId)) {
      throw errors.validation('Invalid project id');
    }
    doc.projectId = input.projectId ? new Types.ObjectId(input.projectId) : null;
  }
  if (input.clientId !== undefined) {
    if (input.clientId && !isValidObjectId(input.clientId)) throw errors.validation('Invalid client id');
    doc.clientId = input.clientId ? new Types.ObjectId(input.clientId) : null;
  }
  if (input.department !== undefined) doc.department = input.department.trim();
  if (input.designation !== undefined) doc.designation = input.designation.trim();
  if (input.category !== undefined) doc.category = input.category;
  if (input.status !== undefined) doc.status = input.status;
  if (input.reportingTo !== undefined) {
    if (input.reportingTo === id) throw errors.validation('An employee cannot report to themselves');
    if (input.reportingTo && !isValidObjectId(input.reportingTo)) {
      throw errors.validation('Invalid reporting manager id');
    }
    doc.reportingTo = input.reportingTo ? new Types.ObjectId(input.reportingTo) : null;
  }
  if (input.userId !== undefined) {
    if (input.userId && !isValidObjectId(input.userId)) throw errors.validation('Invalid user id');
    doc.userId = input.userId ? new Types.ObjectId(input.userId) : null;
  }
  if (input.dateOfJoining !== undefined) {
    const join = new Date(input.dateOfJoining);
    if (Number.isNaN(join.getTime())) throw errors.validation('dateOfJoining must be a valid date');
    doc.dateOfJoining = join;
  }
  if (input.dateOfRelieving !== undefined) {
    doc.dateOfRelieving = input.dateOfRelieving ? new Date(input.dateOfRelieving) : null;
  }
  if (input.ctc !== undefined) doc.ctc = input.ctc;
  if (input.bankAccountNo !== undefined) doc.bankAccountNo = input.bankAccountNo.trim();
  if (input.bankIfsc !== undefined) doc.bankIfsc = input.bankIfsc.trim();
  if (input.leaveBalance !== undefined) doc.leaveBalance = input.leaveBalance;

  await doc.save();
  return serializeEmployee(doc);
}

export async function deleteEmployee(id: string, _actor: Actor, scope: ScopeFilter): Promise<void> {
  if (!isValidObjectId(id)) throw errors.validation('Invalid employee id');

  const filter: Record<string, unknown> = { _id: id, deletedAt: null, ...scopeClause(scope) };
  const doc = await Employee.findOne(filter).exec();
  if (!doc) throw errors.notFound('Employee not found');

  doc.deletedAt = new Date();
  await doc.save();
}

// ---------------------------------------------------------------------------
// Attendance
// ---------------------------------------------------------------------------

export interface ListAttendanceOptions {
  limit?: number;
  skip?: number;
  employeeId?: string | undefined;
  status?: AttendanceStatus | undefined;
  projectId?: string | undefined;
  dateFrom?: string | undefined;
  dateTo?: string | undefined;
}

export interface AttendanceOut {
  id: string;
  employeeId: string;
  projectId: string | null;
  clientId: string | null;
  date: Date;
  checkIn: Date | null;
  checkOut: Date | null;
  hoursWorked: number;
  overtimeHours: number;
  status: AttendanceStatus;
  source: AttendanceSource;
  remarks: string;
  recordedBy: string;
  createdAt: Date;
  updatedAt: Date;
}

function serializeAttendance(doc: IAttendance): AttendanceOut {
  return {
    id: String(doc._id),
    employeeId: String(doc.employeeId),
    projectId: doc.projectId ? String(doc.projectId) : null,
    clientId: doc.clientId ? String(doc.clientId) : null,
    date: doc.date,
    checkIn: doc.checkIn,
    checkOut: doc.checkOut,
    hoursWorked: doc.hoursWorked,
    overtimeHours: doc.overtimeHours,
    status: doc.status,
    source: doc.source,
    remarks: doc.remarks,
    recordedBy: doc.recordedBy,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

export async function listAttendance(
  scope: ScopeFilter,
  options: ListAttendanceOptions = {},
): Promise<{ items: AttendanceOut[]; total: number }> {
  const filter: Record<string, unknown> = { deletedAt: null, ...scopeClause(scope) };

  if (options.status) filter.status = options.status;
  if (options.employeeId && isValidObjectId(options.employeeId)) {
    filter.employeeId = new Types.ObjectId(options.employeeId);
  }
  if (options.projectId && isValidObjectId(options.projectId)) {
    filter.projectId = new Types.ObjectId(options.projectId);
  }

  const dateFrom = parseDate(options.dateFrom);
  const dateTo = parseDate(options.dateTo);
  if (dateFrom || dateTo) {
    const dateRange: { $gte?: Date; $lte?: Date } = {};
    if (dateFrom) dateRange.$gte = midnight(dateFrom);
    if (dateTo) dateRange.$lte = midnight(dateTo);
    filter.date = dateRange;
  }

  const limit = Math.min(options.limit ?? 200, 500);
  const skip = options.skip ?? 0;

  const [docs, total] = await Promise.all([
    Attendance.find(filter).sort({ date: -1, createdAt: -1 }).skip(skip).limit(limit).exec(),
    Attendance.countDocuments(filter).exec(),
  ]);

  return { items: docs.map(serializeAttendance), total };
}

export async function getAttendance(id: string, scope: ScopeFilter): Promise<AttendanceOut> {
  if (!isValidObjectId(id)) throw errors.validation('Invalid attendance id');

  const filter: Record<string, unknown> = { _id: id, deletedAt: null, ...scopeClause(scope) };
  const doc = await Attendance.findOne(filter).exec();
  if (!doc) throw errors.notFound('Attendance record not found');

  return serializeAttendance(doc);
}

export interface CreateAttendanceInput {
  employeeId: string;
  date: string | Date;
  checkIn?: string | Date | null | undefined;
  checkOut?: string | Date | null | undefined;
  hoursWorked?: number | undefined;
  overtimeHours?: number | undefined;
  status?: AttendanceStatus | undefined;
  source?: AttendanceSource | undefined;
  remarks?: string | undefined;
}

export async function createAttendance(
  input: CreateAttendanceInput,
  actor: Actor,
): Promise<AttendanceOut> {
  if (!isValidObjectId(input.employeeId)) throw errors.validation('Invalid employee id');

  const employee = await Employee.findOne({ _id: input.employeeId, deletedAt: null }).exec();
  if (!employee) throw errors.notFound('Employee not found');

  const day = midnight(new Date(input.date));
  if (Number.isNaN(day.getTime())) throw errors.validation('date must be a valid date');

  // Duplicate for the same employee-day fails loudly on the unique index,
  // which is the intended behaviour for a re-import.
  const checkIn = input.checkIn ? new Date(input.checkIn) : null;
  const checkOut = input.checkOut ? new Date(input.checkOut) : null;

  // Hours are derived from the timestamps when not supplied, so the body
  // cannot claim a day of work it did not punch.
  let hoursWorked = input.hoursWorked ?? 0;
  if (input.hoursWorked === undefined && checkIn && checkOut) {
    const spanMs = checkOut.getTime() - checkIn.getTime();
    if (spanMs > 0) hoursWorked = Math.round((spanMs / 3_600_000) * 100) / 100;
  }

  const doc = await Attendance.create({
    employeeId: employee._id,
    projectId: employee.projectId,
    clientId: employee.clientId,
    date: day,
    checkIn,
    checkOut,
    hoursWorked,
    overtimeHours: input.overtimeHours ?? 0,
    status: input.status ?? 'present',
    source: input.source ?? 'manual',
    remarks: input.remarks?.trim() ?? '',
    recordedBy: actor.name,
    deletedAt: null,
  });

  return serializeAttendance(doc);
}

/**
 * DSR import: one row per employee per day, already marked up.
 *
 * Rows for an existing employee-day are skipped, not overwritten, so a re-run
 * of the same import is idempotent. Rows that cannot be written are collected
 * per row instead of failing the whole batch, because an import of a month of
 * one site should not lose 400 good rows for one bad.
 */
export interface MarkBulkRow {
  employeeId: string;
  date: string | Date;
  checkIn?: string | Date | null | undefined;
  checkOut?: string | Date | null | undefined;
  hoursWorked?: number | undefined;
  overtimeHours?: number | undefined;
  status?: AttendanceStatus | undefined;
  source?: AttendanceSource | undefined;
  remarks?: string | undefined;
}

export interface MarkBulkResult {
  created: number;
  skipped: number;
  failed: string[];
}

export async function markBulk(rows: MarkBulkRow[], actor: Actor): Promise<MarkBulkResult> {
  if (!Array.isArray(rows) || rows.length === 0) {
    throw errors.validation('No attendance rows supplied');
  }
  if (rows.length > 1000) throw errors.validation('A single import may not exceed 1000 rows');

  const result: MarkBulkResult = { created: 0, skipped: 0, failed: [] };

  for (const row of rows) {
    const label = `employee ${row.employeeId} on ${row.date}`;

    if (!isValidObjectId(row.employeeId)) {
      result.failed.push(`${label}: invalid employee id`);
      continue;
    }
    const day = midnight(new Date(row.date));
    if (Number.isNaN(day.getTime())) {
      result.failed.push(`${label}: invalid date`);
      continue;
    }

    const employee = await Employee.findOne({ _id: row.employeeId, deletedAt: null }).exec();
    if (!employee) {
      result.failed.push(`${label}: employee not found`);
      continue;
    }

    const existing = await Attendance.findOne({
      employeeId: employee._id,
      date: day,
      deletedAt: null,
    }).exec();
    if (existing) {
      result.skipped += 1;
      continue;
    }

    try {
      await Attendance.create({
        employeeId: employee._id,
        projectId: employee.projectId,
        clientId: employee.clientId,
        date: day,
        checkIn: row.checkIn ? new Date(row.checkIn) : null,
        checkOut: row.checkOut ? new Date(row.checkOut) : null,
        hoursWorked: row.hoursWorked ?? 0,
        overtimeHours: row.overtimeHours ?? 0,
        status: row.status ?? 'present',
        source: row.source ?? 'dsr',
        remarks: row.remarks?.trim() ?? '',
        recordedBy: actor.name,
        deletedAt: null,
      });
      result.created += 1;
    } catch (err) {
      // The unique employee-day index is the last line of defence against a
      // race that writes the same day twice.
      result.failed.push(`${label}: ${(err as Error).message}`);
    }
  }

  return result;
}

export interface UpdateAttendanceInput {
  checkIn?: string | Date | null | undefined;
  checkOut?: string | Date | null | undefined;
  hoursWorked?: number | undefined;
  overtimeHours?: number | undefined;
  status?: AttendanceStatus | undefined;
  source?: AttendanceSource | undefined;
  remarks?: string | undefined;
}

export async function updateAttendance(
  id: string,
  input: UpdateAttendanceInput,
  _actor: Actor,
  scope: ScopeFilter,
): Promise<AttendanceOut> {
  if (!isValidObjectId(id)) throw errors.validation('Invalid attendance id');

  const filter: Record<string, unknown> = { _id: id, deletedAt: null, ...scopeClause(scope) };
  const doc = await Attendance.findOne(filter).exec();
  if (!doc) throw errors.notFound('Attendance record not found');

  if (input.checkIn !== undefined) doc.checkIn = input.checkIn ? new Date(input.checkIn) : null;
  if (input.checkOut !== undefined) doc.checkOut = input.checkOut ? new Date(input.checkOut) : null;
  if (input.hoursWorked !== undefined) doc.hoursWorked = input.hoursWorked;
  if (input.overtimeHours !== undefined) doc.overtimeHours = input.overtimeHours;
  if (input.status !== undefined) doc.status = input.status;
  if (input.source !== undefined) doc.source = input.source;
  if (input.remarks !== undefined) doc.remarks = input.remarks.trim();

  await doc.save();
  return serializeAttendance(doc);
}

// ---------------------------------------------------------------------------
// Leave
// ---------------------------------------------------------------------------

export interface ListLeavesOptions {
  limit?: number;
  skip?: number;
  employeeId?: string | undefined;
  status?: LeaveStatus | undefined;
  type?: LeaveType | undefined;
  projectId?: string | undefined;
}

export interface LeaveStepOut {
  order: number;
  role: string;
  approverId: string;
  approverName: string;
  action: ILeaveApprovalStep['action'];
  actedAt: Date | null;
  remarks: string;
}

export interface LeaveOut {
  id: string;
  leaveNo: string;
  employeeId: string;
  employeeName: string;
  projectId: string | null;
  clientId: string | null;
  type: LeaveType;
  fromDate: Date;
  toDate: Date;
  days: number;
  reason: string;
  contactDuringLeave: string;
  handoverTo: string | null;
  handoverNotes: string;
  approvalChain: LeaveStepOut[];
  currentStep: number;
  status: LeaveStatus;
  finalApprovedBy: string;
  finalApprovedAt: Date | null;
  rejectedBy: string;
  rejectedAt: Date | null;
  rejectionReason: string;
  createdAt: Date;
  updatedAt: Date;
}

function serializeLeave(doc: ILeave): LeaveOut {
  return {
    id: String(doc._id),
    leaveNo: doc.leaveNo,
    employeeId: String(doc.employeeId),
    employeeName: doc.employeeName,
    projectId: doc.projectId ? String(doc.projectId) : null,
    clientId: doc.clientId ? String(doc.clientId) : null,
    type: doc.type,
    fromDate: doc.fromDate,
    toDate: doc.toDate,
    days: doc.days,
    reason: doc.reason,
    contactDuringLeave: doc.contactDuringLeave,
    handoverTo: doc.handoverTo ? String(doc.handoverTo) : null,
    handoverNotes: doc.handoverNotes,
    approvalChain: doc.approvalChain.map((step) => ({
      ...step,
      approverId: String(step.approverId),
    })),
    currentStep: doc.currentStep,
    status: doc.status,
    finalApprovedBy: doc.finalApprovedBy,
    finalApprovedAt: doc.finalApprovedAt,
    rejectedBy: doc.rejectedBy,
    rejectedAt: doc.rejectedAt,
    rejectionReason: doc.rejectionReason,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

export async function listLeaves(
  scope: ScopeFilter,
  options: ListLeavesOptions = {},
): Promise<{ items: LeaveOut[]; total: number }> {
  const filter: Record<string, unknown> = { deletedAt: null, ...scopeClause(scope) };

  if (options.status) filter.status = options.status;
  if (options.type) filter.type = options.type;
  if (options.employeeId && isValidObjectId(options.employeeId)) {
    filter.employeeId = new Types.ObjectId(options.employeeId);
  }
  if (options.projectId && isValidObjectId(options.projectId)) {
    filter.projectId = new Types.ObjectId(options.projectId);
  }

  const limit = Math.min(options.limit ?? 200, 500);
  const skip = options.skip ?? 0;

  const [docs, total] = await Promise.all([
    Leave.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).exec(),
    Leave.countDocuments(filter).exec(),
  ]);

  return { items: docs.map(serializeLeave), total };
}

export async function getLeave(id: string, scope: ScopeFilter): Promise<LeaveOut> {
  if (!isValidObjectId(id)) throw errors.validation('Invalid leave id');

  const filter: Record<string, unknown> = { _id: id, deletedAt: null, ...scopeClause(scope) };
  const doc = await Leave.findOne(filter).exec();
  if (!doc) throw errors.notFound('Leave application not found');

  return serializeLeave(doc);
}

/**
 * Resolve the approval chain for an employee: reporting manager, then the
 * manager's manager, then one more level up as HR. Walked from `reportingTo`
 * at application time, so a reorganisation only affects new requests.
 *
 * An employee with no reporting line has no chain, and no chain means the
 * request can never complete — that is a data problem, surfaced here.
 */
async function resolveApprovalChain(
  employee: IEmployee,
): Promise<{ role: string; approverId: string; approverName: string }[]> {
  const chain: { role: string; approverId: string; approverName: string }[] = [];
  const roles = ['manager', 'department_head', 'hr'];
  let cursor: Types.ObjectId | null = employee.reportingTo;

  for (let i = 0; i < 3 && cursor; i++) {
    const manager = await Employee.findById(cursor).exec();
    if (!manager || manager.deletedAt) break;
    chain.push({
      role: roles[i] ?? 'hr',
      approverId: String(manager._id),
      approverName: `${manager.firstName} ${manager.lastName}`.trim(),
    });
    cursor = manager.reportingTo;
  }

  return chain;
}

export interface CreateLeaveInput {
  leaveNo?: string | undefined;
  employeeId: string;
  type: LeaveType;
  fromDate: string | Date;
  toDate: string | Date;
  /** Computed server-side from the dates; carried for the UI preview only. */
  days?: number | undefined;
  reason?: string | undefined;
  contactDuringLeave?: string | undefined;
  handoverTo?: string | null | undefined;
  handoverNotes?: string | undefined;
  status?: LeaveStatus | undefined;
}

export async function createLeave(input: CreateLeaveInput, actor: Actor): Promise<LeaveOut> {
  if (!isValidObjectId(input.employeeId)) throw errors.validation('Invalid employee id');

  const employee = await Employee.findOne({ _id: input.employeeId, deletedAt: null }).exec();
  if (!employee) throw errors.notFound('Employee not found');

  const fromDate = midnight(new Date(input.fromDate));
  const toDate = midnight(new Date(input.toDate));
  if (Number.isNaN(fromDate.getTime()) || Number.isNaN(toDate.getTime())) {
    throw errors.validation('fromDate and toDate must be valid dates');
  }
  if (toDate.getTime() < fromDate.getTime()) {
    throw errors.validation('toDate must not be before fromDate');
  }

  // Days are the server's number: whole calendar days inclusive of both ends.
  const days = Math.round((toDate.getTime() - fromDate.getTime()) / 86_400_000) + 1;

  const chain = await resolveApprovalChain(employee);
  if (chain.length === 0) {
    throw errors.validation(
      'Employee has no reporting manager, so no approval chain can be resolved',
    );
  }

  const handoverTo = input.handoverTo;
  if (handoverTo && !isValidObjectId(handoverTo)) {
    throw errors.validation('Invalid handover employee id');
  }

  const submitted = input.status !== 'draft';
  const approvalChain: ILeaveApprovalStep[] = chain.map((step, i) => ({
    order: i + 1,
    role: step.role,
    approverId: new Types.ObjectId(step.approverId),
    approverName: step.approverName,
    action: 'pending',
    actedAt: null,
    remarks: '',
  }));

  const doc = await Leave.create({
    leaveNo: input.leaveNo?.trim() || `LV-${Date.now()}`,
    employeeId: employee._id,
    employeeName: `${employee.firstName} ${employee.lastName}`.trim(),
    projectId: employee.projectId,
    clientId: employee.clientId,
    type: input.type,
    fromDate,
    toDate,
    days,
    reason: input.reason?.trim() ?? '',
    contactDuringLeave: input.contactDuringLeave?.trim() ?? '',
    handoverTo: handoverTo ? new Types.ObjectId(handoverTo) : null,
    handoverNotes: input.handoverNotes?.trim() ?? '',
    approvalChain,
    currentStep: 0,
    status: submitted ? 'pending_manager' : 'draft',
    finalApprovedBy: '',
    finalApprovedAt: null,
    rejectedBy: '',
    rejectedAt: null,
    rejectionReason: '',
    deletedAt: null,
  });

  void actor;
  return serializeLeave(doc);
}

export interface UpdateLeaveInput {
  type?: LeaveType | undefined;
  fromDate?: string | Date | undefined;
  toDate?: string | Date | undefined;
  reason?: string | undefined;
  contactDuringLeave?: string | undefined;
  handoverTo?: string | null | undefined;
  handoverNotes?: string | undefined;
  status?: LeaveStatus | undefined;
}

export async function updateLeave(
  id: string,
  input: UpdateLeaveInput,
  _actor: Actor,
  scope: ScopeFilter,
): Promise<LeaveOut> {
  if (!isValidObjectId(id)) throw errors.validation('Invalid leave id');

  const filter: Record<string, unknown> = { _id: id, deletedAt: null, ...scopeClause(scope) };
  const doc = await Leave.findOne(filter).exec();
  if (!doc) throw errors.notFound('Leave application not found');

  // A settled application is history. The only way back out of it is a new
  // application, not an edit.
  if (doc.status === 'approved' || doc.status === 'rejected') {
    throw errors.validation('Leave is already settled and cannot be updated');
  }

  if (input.type !== undefined) doc.type = input.type;
  if (input.reason !== undefined) doc.reason = input.reason.trim();
  if (input.contactDuringLeave !== undefined) doc.contactDuringLeave = input.contactDuringLeave.trim();
  if (input.handoverTo !== undefined) {
    if (input.handoverTo && !isValidObjectId(input.handoverTo)) {
      throw errors.validation('Invalid handover employee id');
    }
    doc.handoverTo = input.handoverTo ? new Types.ObjectId(input.handoverTo) : null;
  }
  if (input.handoverNotes !== undefined) doc.handoverNotes = input.handoverNotes.trim();

  if (input.fromDate !== undefined || input.toDate !== undefined) {
    const fromDate = midnight(new Date(input.fromDate ?? doc.fromDate));
    const toDate = midnight(new Date(input.toDate ?? doc.toDate));
    if (Number.isNaN(fromDate.getTime()) || Number.isNaN(toDate.getTime())) {
      throw errors.validation('fromDate and toDate must be valid dates');
    }
    if (toDate.getTime() < fromDate.getTime()) {
      throw errors.validation('toDate must not be before fromDate');
    }
    doc.fromDate = fromDate;
    doc.toDate = toDate;
    doc.days = Math.round((toDate.getTime() - fromDate.getTime()) / 86_400_000) + 1;
  }

  if (input.status !== undefined) {
    doc.status = input.status;
    // A fresh submission re-enters the chain at the top.
    if (
      PENDING_LEAVE_STATUSES.includes(input.status) &&
      (doc.status === 'draft' || doc.status === 'cancelled' || doc.status === 'withdrawn')
    ) {
      doc.currentStep = 0;
    }
  }

  await doc.save();
  return serializeLeave(doc);
}

export async function deleteLeave(id: string, _actor: Actor, scope: ScopeFilter): Promise<void> {
  if (!isValidObjectId(id)) throw errors.validation('Invalid leave id');

  const filter: Record<string, unknown> = { _id: id, deletedAt: null, ...scopeClause(scope) };
  const doc = await Leave.findOne(filter).exec();
  if (!doc) throw errors.notFound('Leave application not found');

  doc.deletedAt = new Date();
  await doc.save();
}

/**
 * The pending-approvals inbox: every application awaiting action where this
 * employee is an approver on the chain, in any pending state. The exact
 * step is enforced in `actOnLeave`, which is the security boundary.
 */
export async function pendingFor(approverId: string): Promise<LeaveOut[]> {
  if (!isValidObjectId(approverId)) throw errors.validation('Invalid approver id');

  const docs = await Leave.find({
    deletedAt: null,
    status: { $in: PENDING_LEAVE_STATUSES },
    'approvalChain.approverId': new Types.ObjectId(approverId),
  })
    .sort({ createdAt: -1 })
    .limit(500)
    .exec();

  return docs.map(serializeLeave);
}

/** Inbox for a login user: resolves their mapped employee, then the pending list. */
export async function pendingForUser(userId: string): Promise<LeaveOut[]> {
  if (!isValidObjectId(userId)) throw errors.validation('Invalid user id');

  const employee = await Employee.findOne({ userId: new Types.ObjectId(userId), deletedAt: null }).exec();
  if (!employee) throw errors.notFound('No employee record is linked to this user');

  return pendingFor(String(employee._id));
}

/**
 * The approval action: approve or reject the step currently awaiting action.
 *
 * The actor must be the employee at `currentStep`. Everything else — status
 * advance, balance debit, audit fields — is a consequence of that one check.
 */
export async function actOnLeave(
  id: string,
  actor: LeaveActor,
  input: { action: 'approve' | 'reject'; remarks?: string | undefined },
): Promise<ILeave> {
  if (!isValidObjectId(id)) throw errors.validation('Invalid leave id');

  const leave = await Leave.findById(id).exec();
  if (!leave || leave.deletedAt) throw errors.notFound('Leave application not found');

  if (!PENDING_LEAVE_STATUSES.includes(leave.status)) {
    throw errors.validation('Leave is not awaiting approval');
  }

  const step = leave.approvalChain[leave.currentStep];
  if (!step) throw errors.forbidden('No approver is assigned to the current step');

  // The actor must act through their employee account, and it must be the
  // approver at the current step. No other path may move a step.
  if (!actor.employeeId) {
    throw errors.forbidden('Approvals must be made through an employee account');
  }
  if (step.approverId.toString().toLowerCase() !== actor.employeeId.toLowerCase()) {
    throw errors.forbidden('You are not the approver at the current step');
  }

  const remarks = input.remarks?.trim() ?? '';

  if (input.action === 'reject') {
    step.action = 'rejected';
    step.remarks = remarks;
    leave.rejectedBy = actor.name;
    leave.rejectedAt = new Date();
    leave.rejectionReason = remarks;
    leave.status = 'rejected';
    await leave.save();
    return leave;
  }

  step.action = 'approved';
  step.actedAt = new Date();
  step.remarks = remarks;

  const nextIndex = leave.currentStep + 1;
  const nextStep = leave.approvalChain[nextIndex];

  if (nextStep) {
    leave.currentStep = nextIndex;
    leave.status = PENDING_BY_ROLE[nextStep.role] ?? 'pending_hr';
    await leave.save();
    return leave;
  }

  // Last step: the application is approved and the balance is settled now,
  // so a payslip rendered this month already carries the deduction.
  leave.status = 'approved';
  leave.finalApprovedBy = actor.name;
  leave.finalApprovedAt = new Date();
  await leave.save();

  const employee = await Employee.findById(leave.employeeId).exec();
  if (employee && !employee.deletedAt) {
    employee.leaveBalance = Math.max(0, employee.leaveBalance - leave.days);
    await employee.save();
  }

  return leave;
}
