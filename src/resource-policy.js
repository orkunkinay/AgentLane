import { availableParallelism, loadavg } from 'node:os';
import { execFileSync } from 'node:child_process';

export function scheduleFor({ load, cores, battery, requested = 'balanced' }) {
  if (!['balanced', 'conserve'].includes(requested))
    throw Error('AGENTLANE_RESOURCE_MODE must be balanced or conserve.');
  if (battery !== null && battery <= 5)
    return {
      mode: 'battery reserve',
      unitsPerSecond: 4,
      workerDelayMs: 2000,
      allowExpensive: false,
    };
  if (requested === 'conserve' || load > cores * 1.25 || (battery !== null && battery <= 20))
    return { mode: 'conserve', unitsPerSecond: 12, workerDelayMs: 150, allowExpensive: true };
  return { mode: 'balanced', unitsPerSecond: 40, workerDelayMs: 25, allowExpensive: true };
}
let sampled = -Infinity,
  battery = null;
export function resourcePolicy() {
  if (process.platform === 'darwin' && performance.now() - sampled > 60000) {
    sampled = performance.now();
    try {
      const power = execFileSync('/usr/bin/pmset', ['-g', 'batt'], {
        encoding: 'utf8',
        env: { LC_ALL: 'C' },
        timeout: 350,
        maxBuffer: 8192,
      });
      const value = /\b(\d{1,3})%;/.exec(power);
      battery = power.includes("from 'Battery Power'") && value ? Number(value[1]) : null;
    } catch {
      battery = null;
    }
  }
  return scheduleFor({
    load: loadavg()[0],
    cores: availableParallelism(),
    battery,
    requested: process.env.AGENTLANE_RESOURCE_MODE,
  });
}
