import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ShellAdmissionInterruptedError,
  ShellCancelledError,
  ShellOutcomeUnknownError,
} from '../src/isolated-shell.js';
import { ShellProcess } from '../src/shell-process.js';

test('streaming cancellation keeps an unconfirmed container outcome visible', async () => {
  const command = Promise.withResolvers();
  const process = new ShellProcess(() => command.promise, new AbortController().signal);
  const { id } = process.start('fixture');
  const cancellation = process.cancel(id);
  command.reject(Error('Container cleanup could not be confirmed'));
  assert.deepEqual(await cancellation, { state: 'outcome_unknown', exit: null });
  assert.equal(process.read(id).state, 'outcome_unknown');
});

test('streaming stop retains confirmed cancellation and an acknowledged exit', async () => {
  const stopped = new ShellProcess(
    (_, signal) =>
      new Promise((_, reject) => {
        signal.addEventListener('abort', () => reject(new ShellCancelledError()), { once: true });
      }),
    new AbortController().signal,
  );
  assert.deepEqual(await stopped.cancel(stopped.start('fixture').id), {
    state: 'cancelled',
    exit: null,
  });

  const command = Promise.withResolvers();
  const completed = new ShellProcess(() => command.promise, new AbortController().signal);
  const { id } = completed.start('fixture');
  const cancellation = completed.cancel(id);
  command.resolve({ exit: 0, stdout: '', stderr: '' });
  assert.deepEqual(await cancellation, { state: 'completed', exit: 0 });
});

test('losing the command exit stays uncertain without an operator stop request', async () => {
  const execute = async () => {
    throw new ShellOutcomeUnknownError('Command exit was not acknowledged');
  };
  const process = new ShellProcess(execute, new AbortController().signal);
  const { id } = process.start('fixture');
  await process.get(id).done;
  assert.equal(process.read(id).state, 'outcome_unknown');
  assert.equal(process.read(id).exit, null);
});

test('streaming failure reports confirmed interruption before shell startup', async () => {
  const execute = async () => {
    throw new ShellAdmissionInterruptedError('paused during admission');
  };
  const process = new ShellProcess(execute, new AbortController().signal);
  const { id } = process.start('fixture');
  await process.get(id).done;
  const outcome = process.read(id);
  assert.equal(outcome.state, 'failed');
  assert.equal(outcome.exit, null);
  assert.equal(outcome.failure.code, 'OPERATION_CANCELLED');
  assert.equal(outcome.failure.mayHaveExecuted, false);
});
