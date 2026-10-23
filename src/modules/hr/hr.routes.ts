import { Router } from 'express';

import { asyncHandler } from '../../core/middleware/index.js';
import { authenticate } from '../admin/auth.middleware.js';
import { requirePerm } from '../admin/authz.middleware.js';
import {
  createAttendanceController,
  createEmployeeController,
  createLeaveController,
  deleteEmployeeController,
  getAttendanceController,
  getEmployeeController,
  getLeaveController,
  leaveActionController,
  listAttendanceController,
  listEmployeesController,
  listLeavesController,
  markBulkAttendanceController,
  pendingLeavesController,
  updateAttendanceController,
  updateEmployeeController,
  updateLeaveController,
} from './hr.controller.js';

/**
 * HR routes.
 *
 * Three typed documents — employees, attendance and leave — under one router
 * mounted at /api/hr. The path prefix carries the resource, so
 * /api/hr/employees, /api/hr/attendance and /api/hr/leave are separate
 * collections with separate permission gates.
 *
 * Leave approvals gate on `hr:approve`, not `hr:update`: changing someone's
 * leave dates and approving someone's leave are different acts, and only the
 * second settles a balance.
 *
 * The project-scope filter is applied inside each controller from req.user,
 * never from the request body. `hr:approve` is the one exception: an approval
 * must be possible for a caller whose scope is head-office-only, because the
 * approver sits above the requester's project.
 */
export const hrRouter = Router();

hrRouter.use(authenticate);

// Employees
hrRouter.get('/employees', requirePerm('hr:view'), asyncHandler(listEmployeesController));
hrRouter.get('/employees/:id', requirePerm('hr:view'), asyncHandler(getEmployeeController));
hrRouter.post('/employees', requirePerm('hr:create'), asyncHandler(createEmployeeController));
hrRouter.patch('/employees/:id', requirePerm('hr:update'), asyncHandler(updateEmployeeController));
hrRouter.delete('/employees/:id', requirePerm('hr:delete'), asyncHandler(deleteEmployeeController));

// Attendance
hrRouter.get('/attendance', requirePerm('hr:view'), asyncHandler(listAttendanceController));
hrRouter.get('/attendance/:id', requirePerm('hr:view'), asyncHandler(getAttendanceController));
hrRouter.post('/attendance', requirePerm('hr:create'), asyncHandler(createAttendanceController));
hrRouter.post('/attendance/bulk', requirePerm('hr:create'), asyncHandler(markBulkAttendanceController));
hrRouter.patch('/attendance/:id', requirePerm('hr:update'), asyncHandler(updateAttendanceController));

// Leave
//
// `/leave/pending` is declared BEFORE `/leave/:id`. Express matches in
// declaration order, so the reverse would parse "pending" as an id and 404.
hrRouter.get('/leave', requirePerm('hr:view'), asyncHandler(listLeavesController));
hrRouter.get('/leave/pending', requirePerm('hr:view'), asyncHandler(pendingLeavesController));
hrRouter.get('/leave/:id', requirePerm('hr:view'), asyncHandler(getLeaveController));
hrRouter.post('/leave', requirePerm('hr:create'), asyncHandler(createLeaveController));
hrRouter.patch('/leave/:id', requirePerm('hr:update'), asyncHandler(updateLeaveController));
hrRouter.post('/leave/:id/action', requirePerm('hr:approve'), asyncHandler(leaveActionController));
