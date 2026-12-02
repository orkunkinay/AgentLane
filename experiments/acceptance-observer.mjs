import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
// Raw desktop identifiers never enter this process; the finite native helper emits counts.
export async function observe() {
  if (!process.env.AGENTLANE_ACCEPTANCE_OBSERVER) return async () => null;
  if (!process.env.AGENTLANE_HEADED) throw Error('Acceptance observer requires headed mode');
  const child = spawn(resolve(process.env.AGENTLANE_ACCEPTANCE_OBSERVER), ['120'], {
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  let partial = '',
    summary;
  let ready, fail;
  const started = new Promise((resolve, reject) => {
    ready = resolve;
    fail = reject;
  });
  child.on('error', fail);
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (data) => {
    partial += data;
    let n;
    while ((n = partial.indexOf('\n')) >= 0) {
      const row = JSON.parse(partial.slice(0, n));
      partial = partial.slice(n + 1);
      if (row.ready) ready();
      else summary = row;
    }
  });
  const drained = new Promise((resolve) => child.once('close', resolve));
  let timer;
  try {
    await Promise.race([
      started,
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          child.kill('SIGTERM');
          reject(Error('Observer did not become ready'));
        }, 5000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
  let stopped;
  return () => {
    if (!stopped) {
      const running = child.exitCode === null && child.signalCode === null && child.kill('SIGTERM');
      stopped = drained.then((code) => {
        if (!running) return { failure: 'observer ended before the workload' };
        if (code !== 0 || !summary) return { failure: 'observer ended without a complete summary' };
        return summary;
      });
    }
    return stopped;
  };
}
