import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createProjectWithStages } from '../src/modules/project/project.service.js';
import { isAppError } from '../src/core/errors/index.js';

/**
 * Fan-out validation tests.
 *
 * These cover the refusals that happen before any database call, so they run
 * without a Mongo connection. The happy path — a plant with four stages in one
 * transaction — needs a replica set and belongs in an integration test against
 * docker-compose.
 *
 * The point of these is that a malformed create never reaches the transaction:
 * a plant with no delivery phase, a missing client or a blank code must fail
 * before anything is written.
 */

test('rejects a create with no name', async () => {
  await assert.rejects(
    createProjectWithStages(
      {
        name: '',
        code: 'TEST',
        clientId: '507f1f77bcf86cd799439011',
        enabledStages: ['epc'],
      },
      'actor',
    ),
    (err: unknown) => isAppError(err) && err.code === 'VALIDATION_FAILED',
  );
});

test('rejects a create with no code', async () => {
  await assert.rejects(
    createProjectWithStages(
      {
        name: 'Test Plant',
        code: '',
        clientId: '507f1f77bcf86cd799439011',
        enabledStages: ['epc'],
      },
      'actor',
    ),
    (err: unknown) => isAppError(err) && err.code === 'VALIDATION_FAILED',
  );
});

test('rejects a create with a malformed clientId', async () => {
  await assert.rejects(
    createProjectWithStages(
      {
        name: 'Test Plant',
        code: 'TEST',
        clientId: 'not-an-object-id',
        enabledStages: ['epc'],
      },
      'actor',
    ),
    (err: unknown) => isAppError(err) && err.code === 'VALIDATION_FAILED',
  );
});

test('rejects a create with no enabled stage', async () => {
  await assert.rejects(
    createProjectWithStages(
      {
        name: 'Test Plant',
        code: 'TEST',
        clientId: '507f1f77bcf86cd799439011',
        enabledStages: [],
      },
      'actor',
    ),
    (err: unknown) => isAppError(err) && err.code === 'VALIDATION_FAILED',
  );
});

test('rejects a create whose stage list holds no known phase', async () => {
  await assert.rejects(
    createProjectWithStages(
      {
        name: 'Test Plant',
        code: 'TEST',
        clientId: '507f1f77bcf86cd799439011',
        enabledStages: ['xyz' as never],
      },
      'actor',
    ),
    (err: unknown) => isAppError(err) && err.code === 'VALIDATION_FAILED',
  );
});
