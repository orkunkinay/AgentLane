import { randomUUID } from 'node:crypto';
import {
  ShellAdmissionInterruptedError,
  ShellCancelledError,
  ShellOutcomeUnknownError,
} from './isolated-shell.js';

export class ShellProcess {
  constructor(execute, shutdown) {
    this.execute = execute;
    this.shutdown = shutdown;
  }
  start(script, options) {
    if (this.shutdown.aborted || this.current?.state === 'running')
      throw Error('Background process unavailable or busy.');
    const proc = {
      id: randomUUID(),
      state: 'running',
      stdout: Buffer.alloc(65536),
      stderr: Buffer.alloc(65536),
      length: { stdout: 0, stderr: 0 },
      controller: new AbortController(),
    };
    this.current = proc;
    const chunk = (channel, buf) => {
      buf.copy(proc[channel], proc.length[channel]);
      proc.length[channel] += buf.length;
    };
    proc.done = this.execute(
      script,
      AbortSignal.any([this.shutdown, proc.controller.signal]),
      undefined,
      options,
      { onChunk: chunk },
    ).then(
      (result) => {
        proc.exit = result.exit;
        proc.state = result.exit === 0 ? 'completed' : 'failed';
      },
      (error) => {
        if (error instanceof ShellAdmissionInterruptedError) {
          proc.state = 'failed';
          proc.failure = error.details;
        } else if (error instanceof ShellOutcomeUnknownError) proc.state = 'outcome_unknown';
        else if (!proc.controller.signal.aborted) proc.state = 'failed';
        else if (error instanceof ShellCancelledError) proc.state = 'cancelled';
        else proc.state = 'outcome_unknown';
      },
    );
    return { id: proc.id };
  }
  get(id) {
    if (this.current?.id !== id) throw Error('Unknown process on this connection.');
    return this.current;
  }
  read(id, stdout = 0, stderr = 0) {
    const proc = this.get(id);
    const chunk = (key, offset) => {
      if (!Number.isInteger(offset) || offset < 0 || offset > proc.length[key])
        throw Error('Invalid stream offset.');
      const next = Math.min(proc.length[key], offset + 8192);
      return {
        base64: proc[key].subarray(offset, next).toString('base64'),
        next,
        available: proc.length[key],
      };
    };
    return {
      state: proc.state,
      exit: proc.exit ?? null,
      stdout: chunk('stdout', stdout),
      stderr: chunk('stderr', stderr),
      ...(proc.failure ? { failure: proc.failure } : {}),
    };
  }
  async cancel(id) {
    const proc = this.get(id);
    proc.controller.abort();
    await proc.done;
    return { state: proc.state, exit: proc.exit ?? null };
  }
}
