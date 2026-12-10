import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { performance } from 'node:perf_hooks';
const exec = promisify(execFile);
export function descendants(rows, root) {
  if (!root) return [];
  const ids = new Set([root]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const r of rows)
      if (ids.has(r.ppid) && !ids.has(r.pid)) {
        ids.add(r.pid);
        changed = true;
      }
  }
  return rows.filter((r) => ids.has(r.pid));
}
export function sampleResources(rig, emit, interval = 500) {
  let pending;
  let samples = 0;
  let failedSamples = 0;
  let skippedTicks = 0;
  const sample = async () => {
    samples++;
    const start = performance.now();
    try {
      const { stdout } = await exec('ps', ['-axo', 'pid=,ppid=,%cpu=,rss='], {
        timeout: 2000,
        killSignal: 'SIGKILL',
      });
      const all = stdout
        .trim()
        .split('\n')
        .map((line) => {
          const [pid, ppid, cpuPercent, rssKiB] = line.trim().split(/\s+/).map(Number);
          return { pid, ppid, cpuPercent, rssKiB };
        });
      const group = (pids) => {
        const members = new Map(
          pids.flatMap((pid) => descendants(all, pid)).map((row) => [row.pid, row]),
        );
        const rows = [...members.values()];
        return rows.length
          ? {
              processes: rows.length,
              cpuPercent: rows.reduce((s, r) => s + r.cpuPercent, 0),
              rssKiB: rows.reduce((s, r) => s + r.rssKiB, 0),
            }
          : null;
      };
      emit({
        kind: 'resource',
        browserTree: group([rig.browserPid]),
        mcpTree: group(rig.mcpPids ?? [rig.mcpPid]),
        harness: all.find((r) => r.pid === process.pid) ?? null,
        samplingMs: performance.now() - start,
      });
    } catch {
      failedSamples++;
      emit({
        kind: 'resource',
        browserTree: null,
        mcpTree: null,
        harness: null,
        samplingMs: performance.now() - start,
      });
    }
  };
  const tick = () => {
    if (pending) {
      skippedTicks++;
      return;
    }
    pending = sample().finally(() => {
      pending = undefined;
    });
  };
  const timer = setInterval(tick, interval);
  tick();
  return async () => {
    const started = performance.now();
    clearInterval(timer);
    await pending;
    return {
      intervalMs: interval,
      samples,
      failedSamples,
      skippedTicks,
      drainMs: performance.now() - started,
    };
  };
}
