// Unit tests for the record engine's handling of a `file` field.
//
// This is the link the e2e upload test does not cover: the descriptor that
// upload returns must survive validateData on its way into Mongo. Without this,
// an upload can succeed and the row can still save without its document.

import assert from 'node:assert/strict';
import { test } from 'node:test';

// env.ts throws at import on a missing value, and the module under test
// reaches it transitively. Seed the minimum so the import can complete.
process.env.NODE_ENV = 'development';
process.env.JWT_ACCESS_SECRET = 'a'.repeat(48);
process.env.JWT_REFRESH_SECRET = 'b'.repeat(48);
process.env.MONGO_URI = 'mongodb://localhost:27017/unused';

const { validateData } = await import('../dist/modules/records/record.service.js');

const TYPE = {
  key: 'project_documents',
  fields: [
    {
      key: 'title',
      label: 'Document',
      type: 'text',
      required: true,
      options: [],
      refType: '',
      align: 'left',
      listColumn: true,
      defaultValue: '',
      sortOrder: 10,
    },
    {
      key: 'attachment',
      label: 'Attachment',
      type: 'file',
      required: false,
      options: [],
      refType: '',
      align: 'left',
      listColumn: true,
      defaultValue: '',
      sortOrder: 80,
    },
  ],
};

const DESCRIPTOR = {
  url: '/api/uploads/download?token=abc123',
  name: 'drawing.pdf',
  size: 1234,
  mimetype: 'application/pdf',
};

test('a file descriptor is preserved on create', () => {
  const out = validateData(TYPE, { title: 'Rev 3', attachment: DESCRIPTOR }, { partial: false });
  assert.deepEqual(out.attachment, DESCRIPTOR);
  assert.equal(out.title, 'Rev 3');
});

test('an absent optional file field does not block the row', () => {
  const out = validateData(TYPE, { title: 'Placeholder' }, { partial: false });
  assert.deepEqual(out.attachment, '');
  assert.equal(out.title, 'Placeholder');
});

test('a partial update replaces the attachment', () => {
  const out = validateData(TYPE, { attachment: DESCRIPTOR }, { partial: true });
  // Only the field that was sent. title is untouched by the caller and must
  // not be written back as an empty string over the stored value.
  assert.deepEqual(Object.keys(out), ['attachment']);
  assert.deepEqual(out.attachment, DESCRIPTOR);
});

test('removing an attachment sends a null that is honoured', () => {
  const out = validateData(TYPE, { attachment: null }, { partial: true });
  assert.equal(out.attachment, '');
});

test('a partial update with no attachment leaves it out', () => {
  const out = validateData(TYPE, { title: 'Renamed' }, { partial: true });
  assert.equal(out.attachment, undefined);
  assert.equal(out.title, 'Renamed');
});

test('a malformed descriptor rejects the row rather than storing garbage', () => {
  // A string where the engine expects an object descriptor must fail loudly.
  // Silently storing null here would hand back a 201 for a row whose
  // attachment is broken and no caller would ever notice.
  try {
    validateData(TYPE, { title: 'x', attachment: 'not-an-object' }, { partial: false });
    assert.fail('expected validateData to throw');
  } catch (err) {
    assert.equal(err.code, 'VALIDATION_FAILED');
    assert.equal(err.details.attachment, 'Attachment is not a valid file');
  }
});

test('a required file field blocks an empty create', () => {
  const required = {
    ...TYPE,
    fields: TYPE.fields.map((f) => (f.key === 'attachment' ? { ...f, required: true } : f)),
  };
  // Per-field messages land in details, not the error message. Message is the
  // generic "Record failed validation"; details is the field-keyed map.
  try {
    validateData(required, { title: 'x' }, { partial: false });
    assert.fail('expected validateData to throw');
  } catch (err) {
    assert.equal(err.code, 'VALIDATION_FAILED');
    assert.equal(err.details.attachment, 'Attachment is required');
  }
});

test('oversized name and mimetype are truncated, not rejected', () => {
  const long = 'n'.repeat(5000);
  const out = validateData(
    TYPE,
    {
      title: 'x',
      attachment: { url: '/u', name: long, size: 1, mimetype: 'm'.repeat(5000) },
    },
    { partial: false },
  );
  assert.equal(out.attachment.name.length, 200);
  assert.equal(out.attachment.mimetype.length, 120);
});

test('a required field with a declared default is filled, not rejected', () => {
  // award_lines.status is required with defaultValue 'Awarded'. A screen that
  // omits it (comparative statement "Award to" dropdown) used to fail the
  // whole create with "Record failed validation".
  const withDefault = {
    ...TYPE,
    fields: [
      ...TYPE.fields,
      {
        key: 'status',
        label: 'Award status',
        type: 'status',
        required: true,
        options: ['Awarded', 'Cancelled'],
        refType: '',
        align: 'right',
        listColumn: false,
        defaultValue: 'Awarded',
        sortOrder: 90,
      },
    ],
  };
  const out = validateData(withDefault, { title: 'Award' }, { partial: false });
  assert.equal(out.status, 'Awarded');
});

test('a required field with no default is still rejected', () => {
  try {
    validateData(TYPE, {}, { partial: false });
    assert.fail('expected validateData to throw');
  } catch (err) {
    assert.equal(err.code, 'VALIDATION_FAILED');
    assert.equal(err.details.title, 'Document is required');
  }
});
