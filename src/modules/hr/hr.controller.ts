import type { Request, Response } from 'express';

import { errors } from '../../core/errors/index.js';
import { scopeProjects } from '../admin/authz.middleware.js';
import { Employee } from './employee.model.js';
import type {
  Actor,
  CreateAttendanceInput,
  CreateEmployeeInput,
  CreateLeaveInput,
  LeaveActor,
  ListAttendanceOptions,
  ListEmployeesOptions,
  ListLeavesOptions,
  MarkBulkRow,
  UpdateAttendanceInput,
  UpdateEmployeeInput,
  UpdateLeaveInput,
} from './hr.service.js';
import {
  actOnLeave,
  createAttendance,
  createEmployee,
  createLeave,
  deleteEmployee,
  getAttendance,
  getEmployee,
  getLeave,
  listAttendance,
  listEmployees,
  listLeaves,
  markBulk,
  pendingFor,
  pendingForUser,
  updateAttendance,
  updateEmployee,
  updateLeave,
} from './hr.service.js';

/**
 * HR controllers.
 *
 * Thin controllers following the finance pattern:
 *   1. Authenticate — req.user must exist
 *   2. Scope filter — from req.user via scopeProjects()
 *   3. Parse body/query — validated in the service layer
 *   4. Delegate to service
 *   5. Return { ok: true, data: ... }
 *
 * The leave action controller additionally resolves the caller's employee
 * identity, because the approver check runs against the employee, not the
 * login.
 */

function actorOf(req: Request): Actor {
  const user = req.user;
  if (!user) throw errors.unauthenticated();
  return { id: user.id, email: user.email, name: user.name };
}

function readScope(req: Request) {
  const user = req.user;
  if (!user) throw errors.unauthenticated();
  return scopeProjects(user);
}

/**
 * Reads a route parameter as a single string.
 *
 * Express types a param as `string | string[]` because a route can repeat a
 * name. Our routes never do, so this narrows to the first value and throws when
 * the param is missing.
 */
function param(req: Request, name: string): string {
  const raw = req.params[name];
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (!value) throw errors.validation(`A ${name} is required`);
  return value;
}

function clampInt(raw: unknown, fallback: number, min: number, max: number): number {
  if (typeof raw !== 'string') return fallback;
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(Math.max(n, min), max);
}

// ---------------------------------------------------------------------------
// Employee
// ---------------------------------------------------------------------------

export async function listEmployeesController(req: Request, res: Response): Promise<void> {
  const scope = readScope(req);

  const options: ListEmployeesOptions = {
    limit: clampInt(req.query.limit, 200, 1, 500),
    skip: clampInt(req.query.skip, 0, 0, 100_000),
    search: typeof req.query.search === 'string' ? req.query.search : undefined,
    status: typeof req.query.status === 'string' ? (req.query.status as never) : undefined,
    category:
      typeof req.query.category === 'string' ? (req.query.category as never) : undefined,
    department: typeof req.query.department === 'string' ? req.query.department : undefined,
    projectId: typeof req.query.projectId === 'string' ? req.query.projectId : undefined,
  };

  const result = await listEmployees(scope, options);
  res.json({ ok: true, data: result });
}

export async function getEmployeeController(req: Request, res: Response): Promise<void> {
  const scope = readScope(req);
  const employee = await getEmployee(param(req, 'id'), scope);
  res.json({ ok: true, data: employee });
}

export async function createEmployeeController(req: Request, res: Response): Promise<void> {
  const actor = actorOf(req);
  const body = req.body as Record<string, unknown>;

  const input: CreateEmployeeInput = {
    empNo: typeof body.empNo === 'string' ? body.empNo : undefined,
    firstName: String(body.firstName ?? ''),
    lastName: String(body.lastName ?? ''),
    email: String(body.email ?? ''),
    phone: typeof body.phone === 'string' ? body.phone : undefined,
    projectId: body.projectId ? String(body.projectId) : null,
    clientId: body.clientId ? String(body.clientId) : null,
    department: typeof body.department === 'string' ? body.department : undefined,
    designation: typeof body.designation === 'string' ? body.designation : undefined,
    category:
      typeof body.category === 'string' ? (body.category as 'staff' | 'contract' | 'consultant') : undefined,
    status:
      typeof body.status === 'string'
        ? (body.status as 'active' | 'probation' | 'notice' | 'relieved' | 'terminated')
        : undefined,
    reportingTo: body.reportingTo ? String(body.reportingTo) : null,
    userId: body.userId ? String(body.userId) : null,
    dateOfJoining: (body.dateOfJoining ?? new Date()) as string | Date,
    dateOfRelieving: (body.dateOfRelieving ?? null) as string | Date | null,
    ctc: body.ctc !== undefined ? Number(body.ctc) : undefined,
    bankAccountNo: typeof body.bankAccountNo === 'string' ? body.bankAccountNo : undefined,
    bankIfsc: typeof body.bankIfsc === 'string' ? body.bankIfsc : undefined,
    leaveBalance: body.leaveBalance !== undefined ? Number(body.leaveBalance) : undefined,
  };

  const employee = await createEmployee(input, actor);
  res.status(201).json({ ok: true, data: employee });
}

export async function updateEmployeeController(req: Request, res: Response): Promise<void> {
  const scope = readScope(req);
  const actor = actorOf(req);
  const body = req.body as Record<string, unknown>;

  const input: UpdateEmployeeInput = {
    empNo: typeof body.empNo === 'string' ? body.empNo : undefined,
    firstName: typeof body.firstName === 'string' ? body.firstName : undefined,
    lastName: typeof body.lastName === 'string' ? body.lastName : undefined,
    email: typeof body.email === 'string' ? body.email : undefined,
    phone: typeof body.phone === 'string' ? body.phone : undefined,
    projectId: body.projectId !== undefined ? (body.projectId ? String(body.projectId) : null) : undefined,
    clientId: body.clientId !== undefined ? (body.clientId ? String(body.clientId) : null) : undefined,
    department: typeof body.department === 'string' ? body.department : undefined,
    designation: typeof body.designation === 'string' ? body.designation : undefined,
    category:
      typeof body.category === 'string' ? (body.category as 'staff' | 'contract' | 'consultant') : undefined,
    status:
      typeof body.status === 'string'
        ? (body.status as 'active' | 'probation' | 'notice' | 'relieved' | 'terminated')
        : undefined,
    reportingTo:
      body.reportingTo !== undefined ? (body.reportingTo ? String(body.reportingTo) : null) : undefined,
    userId: body.userId !== undefined ? (body.userId ? String(body.userId) : null) : undefined,
    dateOfJoining: (body.dateOfJoining ?? undefined) as string | Date | undefined,
    dateOfRelieving:
      body.dateOfRelieving !== undefined ? ((body.dateOfRelieving ?? null) as string | Date | null) : undefined,
    ctc: body.ctc !== undefined ? Number(body.ctc) : undefined,
    bankAccountNo: typeof body.bankAccountNo === 'string' ? body.bankAccountNo : undefined,
    bankIfsc: typeof body.bankIfsc === 'string' ? body.bankIfsc : undefined,
    leaveBalance: body.leaveBalance !== undefined ? Number(body.leaveBalance) : undefined,
  };

  const employee = await updateEmployee(param(req, 'id'), input, actor, scope);
  res.json({ ok: true, data: employee });
}

export async function deleteEmployeeController(req: Request, res: Response): Promise<void> {
  const scope = readScope(req);
  const actor = actorOf(req);
  const id = param(req, 'id');

  await deleteEmployee(id, actor, scope);
  res.json({ ok: true, data: { id } });
}

// ---------------------------------------------------------------------------
// Attendance
// ---------------------------------------------------------------------------

export async function listAttendanceController(req: Request, res: Response): Promise<void> {
  const scope = readScope(req);

  const options: ListAttendanceOptions = {
    limit: clampInt(req.query.limit, 200, 1, 500),
    skip: clampInt(req.query.skip, 0, 0, 100_000),
    employeeId: typeof req.query.employeeId === 'string' ? req.query.employeeId : undefined,
    status: typeof req.query.status === 'string' ? (req.query.status as never) : undefined,
    projectId: typeof req.query.projectId === 'string' ? req.query.projectId : undefined,
    dateFrom: typeof req.query.dateFrom === 'string' ? req.query.dateFrom : undefined,
    dateTo: typeof req.query.dateTo === 'string' ? req.query.dateTo : undefined,
  };

  const result = await listAttendance(scope, options);
  res.json({ ok: true, data: result });
}

export async function getAttendanceController(req: Request, res: Response): Promise<void> {
  const scope = readScope(req);
  const record = await getAttendance(param(req, 'id'), scope);
  res.json({ ok: true, data: record });
}

export async function createAttendanceController(req: Request, res: Response): Promise<void> {
  const actor = actorOf(req);
  const body = req.body as Record<string, unknown>;

  const input: CreateAttendanceInput = {
    employeeId: String(body.employeeId ?? ''),
    date: (body.date ?? new Date()) as string | Date,
    checkIn: (body.checkIn ?? null) as string | Date | null,
    checkOut: (body.checkOut ?? null) as string | Date | null,
    hoursWorked: body.hoursWorked !== undefined ? Number(body.hoursWorked) : undefined,
    overtimeHours: body.overtimeHours !== undefined ? Number(body.overtimeHours) : undefined,
    status:
      typeof body.status === 'string'
        ? (body.status as 'present' | 'absent' | 'half_day' | 'leave' | 'holiday' | 'weekly_off' | 'on_duty')
        : undefined,
    source:
      typeof body.source === 'string'
        ? (body.source as 'manual' | 'biometric' | 'dsr')
        : undefined,
    remarks: typeof body.remarks === 'string' ? body.remarks : undefined,
  };

  const record = await createAttendance(input, actor);
  res.status(201).json({ ok: true, data: record });
}

export async function markBulkAttendanceController(req: Request, res: Response): Promise<void> {
  const actor = actorOf(req);
  const body = req.body as Record<string, unknown>;

  if (!Array.isArray(body.rows)) throw errors.validation('rows must be an array');

  const rows: MarkBulkRow[] = body.rows.map((raw) => {
    const row = raw as Record<string, unknown>;
    return {
      employeeId: String(row.employeeId ?? ''),
      date: (row.date ?? new Date()) as string | Date,
      checkIn: (row.checkIn ?? null) as string | Date | null,
      checkOut: (row.checkOut ?? null) as string | Date | null,
      hoursWorked: row.hoursWorked !== undefined ? Number(row.hoursWorked) : undefined,
      overtimeHours: row.overtimeHours !== undefined ? Number(row.overtimeHours) : undefined,
      status:
        typeof row.status === 'string'
          ? (row.status as 'present' | 'absent' | 'half_day' | 'leave' | 'holiday' | 'weekly_off' | 'on_duty')
          : undefined,
      source: typeof row.source === 'string' ? (row.source as 'manual' | 'biometric' | 'dsr') : undefined,
      remarks: typeof row.remarks === 'string' ? row.remarks : undefined,
    };
  });

  const result = await markBulk(rows, actor);
  res.json({ ok: true, data: result });
}

export async function updateAttendanceController(req: Request, res: Response): Promise<void> {
  const scope = readScope(req);
  const actor = actorOf(req);
  const body = req.body as Record<string, unknown>;

  const input: UpdateAttendanceInput = {
    checkIn:
      body.checkIn !== undefined ? ((body.checkIn ?? null) as string | Date | null) : undefined,
    checkOut:
      body.checkOut !== undefined ? ((body.checkOut ?? null) as string | Date | null) : undefined,
    hoursWorked: body.hoursWorked !== undefined ? Number(body.hoursWorked) : undefined,
    overtimeHours: body.overtimeHours !== undefined ? Number(body.overtimeHours) : undefined,
    status:
      typeof body.status === 'string'
        ? (body.status as 'present' | 'absent' | 'half_day' | 'leave' | 'holiday' | 'weekly_off' | 'on_duty')
        : undefined,
    source:
      typeof body.source === 'string' ? (body.source as 'manual' | 'biometric' | 'dsr') : undefined,
    remarks: typeof body.remarks === 'string' ? body.remarks : undefined,
  };

  const record = await updateAttendance(param(req, 'id'), input, actor, scope);
  res.json({ ok: true, data: record });
}

// ---------------------------------------------------------------------------
// Leave
// ---------------------------------------------------------------------------

export async function listLeavesController(req: Request, res: Response): Promise<void> {
  const scope = readScope(req);

  const options: ListLeavesOptions = {
    limit: clampInt(req.query.limit, 200, 1, 500),
    skip: clampInt(req.query.skip, 0, 0, 100_000),
    employeeId: typeof req.query.employeeId === 'string' ? req.query.employeeId : undefined,
    status: typeof req.query.status === 'string' ? (req.query.status as never) : undefined,
    type:
      typeof req.query.type === 'string'
        ? (req.query.type as
            | 'casual'
            | 'sick'
            | 'earned'
            | 'unpaid'
            | 'comp_off'
            | 'maternity'
            | 'paternity')
        : undefined,
    projectId: typeof req.query.projectId === 'string' ? req.query.projectId : undefined,
  };

  const result = await listLeaves(scope, options);
  res.json({ ok: true, data: result });
}

/** The pending inbox for the caller's own employee account. */
export async function pendingLeavesController(req: Request, res: Response): Promise<void> {
  const user = req.user;
  if (!user) throw errors.unauthenticated();

  const items = await pendingForUser(user.id);
  res.json({ ok: true, data: { items, total: items.length } });
}

export async function getLeaveController(req: Request, res: Response): Promise<void> {
  const scope = readScope(req);
  const leave = await getLeave(param(req, 'id'), scope);
  res.json({ ok: true, data: leave });
}

export async function createLeaveController(req: Request, res: Response): Promise<void> {
  const actor = actorOf(req);
  const body = req.body as Record<string, unknown>;

  const input: CreateLeaveInput = {
    leaveNo: typeof body.leaveNo === 'string' ? body.leaveNo : undefined,
    employeeId: String(body.employeeId ?? ''),
    type: body.type as 'casual' | 'sick' | 'earned' | 'unpaid' | 'comp_off' | 'maternity' | 'paternity',
    fromDate: (body.fromDate ?? new Date()) as string | Date,
    toDate: (body.toDate ?? new Date()) as string | Date,
    days: body.days !== undefined ? Number(body.days) : undefined,
    reason: typeof body.reason === 'string' ? body.reason : undefined,
    contactDuringLeave: typeof body.contactDuringLeave === 'string' ? body.contactDuringLeave : undefined,
    handoverTo: body.handoverTo ? String(body.handoverTo) : null,
    handoverNotes: typeof body.handoverNotes === 'string' ? body.handoverNotes : undefined,
    status:
      typeof body.status === 'string'
        ? (body.status as
            | 'draft'
            | 'pending_manager'
            | 'pending_hod'
            | 'pending_hr'
            | 'approved'
            | 'rejected'
            | 'cancelled'
            | 'withdrawn')
        : undefined,
  };

  const leave = await createLeave(input, actor);
  res.status(201).json({ ok: true, data: leave });
}

export async function updateLeaveController(req: Request, res: Response): Promise<void> {
  const scope = readScope(req);
  const actor = actorOf(req);
  const body = req.body as Record<string, unknown>;

  const input: UpdateLeaveInput = {
    type:
      typeof body.type === 'string'
        ? (body.type as 'casual' | 'sick' | 'earned' | 'unpaid' | 'comp_off' | 'maternity' | 'paternity')
        : undefined,
    fromDate: (body.fromDate ?? undefined) as string | Date | undefined,
    toDate: (body.toDate ?? undefined) as string | Date | undefined,
    reason: typeof body.reason === 'string' ? body.reason : undefined,
    contactDuringLeave: typeof body.contactDuringLeave === 'string' ? body.contactDuringLeave : undefined,
    handoverTo:
      body.handoverTo !== undefined ? (body.handoverTo ? String(body.handoverTo) : null) : undefined,
    handoverNotes: typeof body.handoverNotes === 'string' ? body.handoverNotes : undefined,
    status:
      typeof body.status === 'string'
        ? (body.status as
            | 'draft'
            | 'pending_manager'
            | 'pending_hod'
            | 'pending_hr'
            | 'approved'
            | 'rejected'
            | 'cancelled'
            | 'withdrawn')
        : undefined,
  };

  const leave = await updateLeave(param(req, 'id'), input, actor, scope);
  res.json({ ok: true, data: leave });
}

/**
 * Resolve the employee id an approver acts as.
 *
 * The leave step stores an approver's *employee* id, so the action must know
 * which employee this login maps to. That mapping is the employee's `userId`
 * field, looked up by the caller's user id. Undefined means the caller has no
 * employee record, and `actOnLeave` refuses them outright.
 */
async function resolveApproverId(userId: string): Promise<string | undefined> {
  const employee = await Employee.findOne({
    userId,
    deletedAt: null,
  }).exec();
  return employee ? String(employee._id) : undefined;
}

export async function leaveActionController(req: Request, res: Response): Promise<void> {
  const user = req.user;
  if (!user) throw errors.unauthenticated();

  const body = req.body as Record<string, unknown>;
  const action = body.action;
  if (action !== 'approve' && action !== 'reject') {
    throw errors.validation('action must be approve or reject');
  }

  const actor: LeaveActor = {
    id: user.id,
    email: user.email,
    name: user.name,
    employeeId: await resolveApproverId(user.id),
  };

  const leave = await actOnLeave(param(req, 'id'), actor, {
    action,
    remarks: typeof body.remarks === 'string' ? body.remarks : undefined,
  });

  res.json({ ok: true, data: leave });
}
