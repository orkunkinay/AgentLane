import { availableParallelism, loadavg } from 'node:os';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export function scheduleFor({
  load,
  cores,
  battery,
  thermal = 0,
  lowPower = false,
  gpuPercent = 0,
  networkBytesPerSecond = 0,
  requested = 'balanced',
}) {
  if (!['balanced', 'conserve'].includes(requested))
    throw Error('AGENTLANE_RESOURCE_MODE must be balanced or conserve.');
  if (thermal >= 3)
    return { mode: 'thermal limit', unitsPerSecond: 4, workerDelayMs: 2000, allowExpensive: false };
  if (battery !== null && battery <= 5)
    return {
      mode: 'battery reserve',
      unitsPerSecond: 4,
      workerDelayMs: 2000,
      allowExpensive: false,
    };
  if (
    lowPower ||
    thermal >= 2 ||
    gpuPercent >= 85 ||
    networkBytesPerSecond >= 8 * 1024 * 1024 ||
    requested === 'conserve' ||
    load > cores * 1.25 ||
    (battery !== null && battery <= 20)
  )
    return { mode: 'conserve', unitsPerSecond: 12, workerDelayMs: 150, allowExpensive: true };
  return { mode: 'balanced', unitsPerSecond: 40, workerDelayMs: 25, allowExpensive: true };
}
// Demand-driven and single-flight. No timer persists while the browser is idle.
export function cachedTelemetry(sample, { intervalMs, maxAgeMs, clock = () => performance.now() }) {
  let requested = -Infinity,
    observed,
    pending = false;
  return () => {
    const now = clock();
    if (!pending && now - requested >= intervalMs) {
      requested = now;
      pending = true;
      Promise.resolve()
        .then(sample)
        .then(
          (value) => {
            observed = { value, at: clock() };
          },
          () => {
            observed = undefined;
          },
        )
        .finally(() => {
          pending = false;
        });
    }
    return observed && now - observed.at < maxAgeMs ? observed.value : undefined;
  };
}
const batteryReading = cachedTelemetry(
  () =>
    new Promise((resolve, reject) => {
      execFile(
        '/usr/bin/pmset',
        ['-g', 'batt'],
        {
          encoding: 'utf8',
          env: { LC_ALL: 'C' },
          timeout: 350,
          killSignal: 'SIGKILL',
          maxBuffer: 8192,
        },
        (error, power) => {
          if (error) return reject(error);
          const value = /\b(\d{1,3})%;/.exec(power);
          if (power.includes("from 'Battery Power'")) {
            if (!value || Number(value[1]) > 100) return reject(Error('Invalid battery sample'));
            resolve(Number(value[1]));
          } else if (power.includes("from 'AC Power'")) resolve(null);
          else reject(Error('Unknown power source'));
        },
      );
    }),
  { intervalMs: 60000, maxAgeMs: 90000 },
);
const sampler = fileURLToPath(new URL('../artifacts/native/resource-sample', import.meta.url));
let lastRequested = -Infinity,
  previous,
  observed;
function systemPressure(now) {
  // Sampling must never stall a foreground-sensitive dispatch. Expire stale readings.
  if (now - lastRequested >= 15000) {
    lastRequested = now;
    execFile(
      sampler,
      [],
      { timeout: 1200, maxBuffer: 2048, encoding: 'utf8', env: {} },
      (error, stdout) => {
        if (error) {
          previous = undefined;
          return;
        }
        try {
          const row = JSON.parse(stdout),
            at = performance.now();
          if (
            !Number.isSafeInteger(row.networkBytes) ||
            row.networkBytes < 0 ||
            !Number.isInteger(row.thermal) ||
            row.thermal < 0 ||
            row.thermal > 3 ||
            typeof row.lowPower !== 'boolean'
          )
            return;
          const elapsed = previous ? at - previous.at : 0;
          const rate =
            elapsed >= 1000 && elapsed <= 45000 && row.networkBytes >= previous.bytes
              ? (1000 * (row.networkBytes - previous.bytes)) / elapsed
              : 0;
          previous = { at, bytes: row.networkBytes };
          observed = {
            at,
            thermal: row.thermal,
            lowPower: row.lowPower,
            gpuPercent:
              Number.isFinite(row.gpuPercent) && row.gpuPercent <= 100 ? row.gpuPercent : 0,
            networkBytesPerSecond: rate,
          };
        } catch {
          previous = undefined;
        }
      },
    );
  }
  return observed && now - observed.at < 45000 ? observed : {};
}
export function resourcePolicy() {
  const battery = process.platform === 'darwin' ? batteryReading() : null;
  const pressure = process.platform === 'darwin' ? systemPressure(performance.now()) : {};
  return scheduleFor({
    ...pressure,
    load: loadavg()[0],
    cores: availableParallelism(),
    battery: battery ?? null,
    requested:
      process.env.AGENTLANE_RESOURCE_MODE ??
      (process.platform === 'darwin' && (battery === undefined || pressure.thermal === undefined)
        ? 'conserve'
        : 'balanced'),
  });
}
