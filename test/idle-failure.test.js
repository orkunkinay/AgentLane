import assert from 'node:assert/strict';
import test from 'node:test';
import { idleFailure, idleToolError } from '../experiments/idle-failure.mjs';

const returned = { status: 'fulfilled' };

test('a human takeover between observation and dispatch retains its refusal code', () => {
  const reason = idleToolError('left', 'click', { code: 'HUMAN_CONTROL', mayHaveExecuted: false });
  const report = idleFailure(1, [{ status: 'rejected', reason }, returned, returned], ['/right/1']);
  assert.equal(report.left.code, 'HUMAN_CONTROL');
  assert.equal(report.left.mayHaveExecuted, false);
  assert.deepEqual(report.observedPosts, { left: 0, right: 1, unexpected: 0 });
});

const rejected = (operation, details) => ({
  status: 'rejected',
  reason: { operation, details, message: 'private draft' },
});

test('idle failure preserves independent results when a peer still saves', () => {
  const stop = rejected('screenshot', {
    code: 'RESOURCE_PAUSED',
    resource: { mode: 'battery reserve' },
    mayHaveExecuted: false,
  });
  const record = idleFailure(37, [stop, returned, returned], ['/right/37']);
  assert.deepEqual(record.left, {
    returned: false,
    code: 'RESOURCE_PAUSED',
    operation: 'screenshot',
    mode: 'battery reserve',
    mayHaveExecuted: false,
  });
  assert.deepEqual(record.right, { returned: true });
  assert.deepEqual(record.observedPosts, { left: 0, right: 1, unexpected: 0 });
});

test('an uncertain click can have a receipt and arbitrary failure data stays out of reports', () => {
  const uncertain = rejected('click', { code: 'OPERATION_OUTCOME_UNKNOWN', mayHaveExecuted: true });
  const privateError = rejected('private operation', {
    code: 'private content',
    resource: { mode: 'private mode' },
    mayHaveExecuted: 'private flag',
  });
  const record = idleFailure(
    9,
    [uncertain, privateError, privateError],
    ['/left/9', '/left/9', '/right/8', 'private path'],
  );
  assert.equal(record.left.mayHaveExecuted, true);
  assert.equal(record.right.code, 'unclassified');
  assert.equal(record.draftFillReturned, false);
  assert.deepEqual(record.observedPosts, { left: 2, right: 0, unexpected: 2 });
  assert(!JSON.stringify(record).includes('private'));
  const error = idleToolError('right', 'click', privateError.reason.details);
  assert.equal(error.message, 'right click unclassified');
  assert(!JSON.stringify(error).includes('private'));
});
