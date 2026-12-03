import { spawn } from 'node:child_process';
import { resolve } from 'node:path';

export function desktopAcceptance(observation, physical) {
  if (!observation) return 'NOT_MEASURED';
  const counts = [
    observation.foregroundAppChanges,
    observation.foregroundWindowChanges,
    observation.pointerChanges,
    observation.clipboardRevisionChanges,
    observation.spaceNotifications,
  ];
  if (observation.failure || counts.some((n) => !Number.isSafeInteger(n) || n < 0))
    return 'OBSERVER_FAILED';
  if (physical) return 'CAUSAL_REVIEW_REQUIRED';
  return counts.every((n) => n === 0)
    ? 'MEASURED_NO_TRANSITIONS'
    : 'CONTAMINATED_OR_INTERFERENCE_NEEDS_REVIEW';
}

// Raw desktop identifiers never enter this process; the finite native helper emits counts.
export async function observe() {
  if (!process.env.AGENTLANE_ACCEPTANCE_OBSERVER) return async () => null;
  if (!process.env.AGENTLANE_HEADED) throw Error('Acceptance observer requires headed mode');
  const child = spawn(resolve(process.env.AGENTLANE_ACCEPTANCE_OBSERVER), ['120'], {
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  let partial = '',
    summary,
    protocolFailure = false;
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
      const line = partial.slice(0, n);
      partial = partial.slice(n + 1);
      try {
        const row = JSON.parse(line);
        if (!row || typeof row !== 'object' || Array.isArray(row)) throw Error('Invalid row');
        if (row.ready === true) ready();
        else summary = row;
      } catch {
        protocolFailure = true;
        fail(Error('Observer emitted an invalid row'));
      }
    }
  });
  const drained = new Promise((resolve) =>
    child.once('close', (code) => {
      fail(Error('Observer exited before becoming ready'));
      resolve(code);
    }),
  );
  let timer;
  try {
    await Promise.race([
      started,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(Error('Observer did not become ready')), 5000);
      }),
    ]);
  } catch (error) {
    child.kill('SIGTERM');
    throw error;
  } finally {
    clearTimeout(timer);
  }
  let stopped;
  return () => {
    if (!stopped) {
      const running = child.exitCode === null && child.signalCode === null && child.kill('SIGTERM');
      stopped = drained.then((code) => {
        if (protocolFailure) return { failure: 'observer emitted an invalid row' };
        if (!running) return { failure: 'observer ended before the workload' };
        if (code !== 0 || !summary) return { failure: 'observer ended without a complete summary' };
        return summary;
      });
    }
    return stopped;
  };
}
