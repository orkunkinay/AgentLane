import { assertEditingDisplay } from './guard.mjs';
import { spawn } from 'node:child_process';
export async function startEditingHelper() {
  assertEditingDisplay();
  if (process.env.AGENTLANE_ATTENTION_EDITING !== '1')
    throw Error('Editing fixture opt-in required');
  const child = spawn('/usr/local/bin/attention-editing-observer', [], {
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  const ready = Promise.withResolvers(),
    closed = Promise.withResolvers();
  let pending,
    sequence = 0,
    buffer = '',
    bytes = 0,
    final;
  child.on('error', () => {
    ready.reject(Error('Editing observer unavailable'));
    pending?.reject(Error('Editing observer failed'));
  });
  child.stdout.on('data', (chunk) => {
    bytes += chunk.length;
    if (bytes > 262144) {
      pending?.reject(Error('Observer output limit'));
      child.kill('SIGTERM');
      return;
    }
    buffer += chunk;
    let index;
    while ((index = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, index);
      buffer = buffer.slice(index + 1);
      let row;
      try {
        row = JSON.parse(line);
      } catch {
        pending?.reject(Error('Invalid observer reply'));
        continue;
      }
      if (row.event === 'editing_observer_ready') ready.resolve();
      else if (row.event === 'editing_observer_final') final = row;
      else if (row.error) pending?.reject(Error('Observer command failed'));
      else if (pending && row.ack === pending.sequence) {
        const current = pending;
        pending = undefined;
        current.resolve(row);
      }
    }
  });
  child.stdin.on('error', () => pending?.reject(Error('Observer pipe failed')));
  child.stdout.on('error', () => {
    ready.reject(Error('Observer pipe failed'));
    pending?.reject(Error('Observer pipe failed'));
  });
  child.once('close', (code, signal) => {
    ready.reject(Error('Observer closed'));
    pending?.reject(Error('Observer closed'));
    closed.resolve({ code, signal });
  });
  async function bounded(promise, ms) {
    let timer;
    try {
      return await Promise.race([
        promise,
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(Error('Observer deadline')), ms);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }
  try {
    await bounded(ready.promise, 3000);
  } catch (error) {
    child.kill('SIGTERM');
    throw error;
  }
  return {
    async command(text) {
      if (
        pending ||
        !/^(?:begin [0-9]{1,3}|clip [0-9]{1,3}|delete|insert|select|copy|endpaste|paste|switch|stop)$/.test(
          text,
        )
      )
        throw Error('Invalid fixed editing command');
      const receipt = Promise.withResolvers();
      pending = { ...receipt, sequence: ++sequence };
      child.stdin.write(text + '\n', (error) => {
        if (error) receipt.reject(Error('Observer pipe failed'));
      });
      try {
        return await bounded(receipt.promise, 2500);
      } finally {
        pending = undefined;
      }
    },
    async stop() {
      try {
        if (child.exitCode === null && !child.signalCode) await this.command('stop');
        await bounded(closed.promise, 3000);
      } catch {
        if (child.exitCode === null && !child.signalCode) child.kill('SIGTERM');
        await bounded(closed.promise, 3000);
      }
      if (!final) throw Error('Observer final receipt absent');
      return final;
    },
  };
}
