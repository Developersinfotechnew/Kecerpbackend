import { Schema, model, type Document, type Types } from 'mongoose';

/**
 * Attendance — one row per employee per day.
 *
 * Typed rather than a record type because the monthly summary is a
 * group-and-sum over this collection, and an aggregation needs the fields at
 * a fixed path with a known type. A mixed `data` object cannot be grouped on.
 *
 * `hoursWorked` is stored, not derived from a shift table, because a site
 * engineer's day is bounded by the DSR, not by an office roster.
 *
 * `status` of `present`, `absent`, `half_day`, `leave`, `holiday`, `weekly_off`
 * or `on_duty` is the column every report groups by.
 */

export type AttendanceStatus =
  | 'present'
  | 'absent'
  | 'half_day'
  | 'leave'
  | 'holiday'
  | 'weekly_off'
  | 'on_duty';

export type AttendanceSource = 'manual' | 'biometric' | 'dsr';

export interface IAttendance extends Document {
  _id: Types.ObjectId;

  employeeId: Types.ObjectId;
  projectId: Types.ObjectId | null;
  clientId: Types.ObjectId | null;

  /** Calendar date, normalised to midnight. One row per employee per date. */
  date: Date;

  checkIn: Date | null;
  checkOut: Date | null;

  hoursWorked: number;
  overtimeHours: number;

  status: AttendanceStatus;

  /** Source of the row: manual entry, biometric device or the DSR import. */
  source: AttendanceSource;

  remarks: string;

  recordedBy: string;

  deletedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const attendanceSchema = new Schema<IAttendance>(
  {
    employeeId: { type: Schema.Types.ObjectId, ref: 'Employee', required: true, index: true },
    projectId: { type: Schema.Types.ObjectId, ref: 'Project', default: null, index: true },
    clientId: { type: Schema.Types.ObjectId, ref: 'Client', default: null },

    date: { type: Date, required: true, index: true },

    checkIn: { type: Date, default: null },
    checkOut: { type: Date, default: null },

    hoursWorked: { type: Number, default: 0, min: 0 },
    overtimeHours: { type: Number, default: 0, min: 0 },

    status: {
      type: String,
      enum: ['present', 'absent', 'half_day', 'leave', 'holiday', 'weekly_off', 'on_duty'],
      required: true,
      index: true,
    },

    source: { type: String, enum: ['manual', 'biometric', 'dsr'], default: 'manual' },
    remarks: { type: String, default: '', trim: true },

    recordedBy: { type: String, default: '', trim: true },

    deletedAt: { type: Date, default: null },
  },
  {
    timestamps: true,
    collection: 'attendance',
  },
);

// The hot path is one month of one project's attendance.
attendanceSchema.index({ projectId: 1, date: 1 });

// One row per employee per day. A duplicate import must fail loudly, not
// silently double-count someone's month.
attendanceSchema.index({ employeeId: 1, date: 1 }, { unique: true });

export const Attendance = model<IAttendance>('Attendance', attendanceSchema);
