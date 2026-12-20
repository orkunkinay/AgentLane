import {
  validateFields,
  collectionResult,
  validateRecords,
  validateRecordFields,
  recordResult,
} from './fields.js';
export { collectionResult } from './fields.js';
import { createHash, randomUUID } from 'node:crypto';
import { isAbsolute } from 'node:path';
import { cgroupPressure } from './pressure.js';
import { parseOrigins, parseProxy, parseDocumentPaths } from './egress.js';
import { Fleet } from './fleet.js';
const object = (v, keys) => {
  if (
    !v ||
    typeof v !== 'object' ||
    Array.isArray(v) ||
    Object.keys(v).some((k) => !keys.includes(k))
  )
    throw Error('Invalid collection configuration');
};
const name = (v) => typeof v === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(v);
export function validateConfig(input) {
  object(input, [
    'tenant',
    'origin',
    'proxy',
    'directory',
    'capacity',
    'paths',
    'leaseMs',
    'maxJobs',
  ]);
  const {
    tenant,
    origin,
    proxy,
    directory,
    capacity,
    paths,
    leaseMs = 30000,
    maxJobs = 4096,
  } = input;
  parseOrigins([origin]);
  const proxyOrigin = parseProxy(proxy);
  const documents = parseDocumentPaths(origin, paths);
  if (
    !name(tenant) ||
    typeof directory !== 'string' ||
    !isAbsolute(directory) ||
    !Number.isInteger(capacity) ||
    capacity < 1 ||
    capacity > 16 ||
    !Number.isInteger(leaseMs) ||
    leaseMs < 1000 ||
    leaseMs > 300000 ||
    !Number.isInteger(maxJobs) ||
    maxJobs < 1 ||
    maxJobs > 10000
  )
    throw Error('Invalid collection configuration');
  return {
    tenant,
    origin,
    proxy: proxyOrigin,
    directory,
    capacity,
    paths: documents.sort(),
    leaseMs,
    maxJobs,
  };
}
export function configHash(config) {
  return createHash('sha256')
    .update(JSON.stringify(validateConfig(config)))
    .digest('hex');
}
export function openFleet(input, { init = false } = {}) {
  const c = validateConfig(input);
  return init
    ? Fleet.init(c.directory, c.tenant, configHash(c), c)
    : new Fleet(c.directory, c.tenant, configHash(c));
}
export function validateCollection(input, config) {
  object(input, [
    'id',
    'path',
    'fields',
    'records',
    'timeoutMs',
    'deadline',
    'priority',
    'dependencies',
  ]);
  const { id, path, fields, timeoutMs = 60000, deadline, priority = 0, dependencies = [] } = input;
  if (
    !name(id) ||
    !config.paths.includes(path) ||
    !Array.isArray(fields) ||
    !fields.length ||
    fields.length > 16 ||
    !Number.isInteger(timeoutMs) ||
    timeoutMs < 1000 ||
    timeoutMs > 300000 ||
    (deadline !== undefined && (!Number.isSafeInteger(deadline) || deadline <= 0)) ||
    !Number.isInteger(priority) ||
    Math.abs(priority) > 5 ||
    !Array.isArray(dependencies) ||
    dependencies.length > 32 ||
    dependencies.some((d) => !name(d))
  )
    throw Error('Invalid collection job');
  const records = input.records === undefined ? undefined : validateRecords(input.records);
  const clean = records ? validateRecordFields(fields) : validateFields(fields);
  return {
    id,
    path,
    fields: clean,
    ...(records ? { records } : {}),
    timeoutMs,
    ...(deadline === undefined ? {} : { deadline }),
    priority,
    dependencies,
  };
}
export function assertFleetConfig(fleet, config) {
  const c = validateConfig(config),
    grant = fleet.grant();
  if (grant.tenant !== c.tenant || grant.hash !== configHash(c) || grant.capacity !== c.capacity)
    throw Object.assign(Error('Fleet configuration mismatch'), { code: 'GRANT_MISMATCH' });
  return c;
}
export function submitCollection(fleet, config, input) {
  config = assertFleetConfig(fleet, config);
  const job = validateCollection(input, config);
  return fleet.submit({
    id: job.id,
    payload: {
      path: job.path,
      fields: job.fields,
      ...(job.records ? { records: job.records } : {}),
    },
    timeoutMs: job.timeoutMs,
    deadline: job.deadline,
    priority: job.priority,
    dependencies: job.dependencies,
    resources: [],
    cost: 1,
  });
}
export function pressureCapacity(config, sample) {
  const {
    free,
    total,
    load,
    cpus,
    memoryPressure = 0,
    cpuPressure = 0,
    conservative = false,
  } = sample ?? cgroupPressure();
  if (
    ![free, total, load, cpus, memoryPressure, cpuPressure].every(Number.isFinite) ||
    total <= 0 ||
    free > total ||
    cpus < 1 ||
    load < 0 ||
    memoryPressure < 0 ||
    cpuPressure < 0 ||
    free < 256 * 1024 * 1024 ||
    free / total < 0.05 ||
    load > cpus * 2 ||
    memoryPressure >= 20 ||
    cpuPressure >= 50
  )
    return 0;
  const memorySlots = Math.floor(free / (384 * 1024 * 1024));
  const cpuSlots = Math.max(1, Math.floor(cpus - load / 2));
  // This is a total admission ceiling. A concurrent claim may still be
  // starting its browser, so it cannot be counted as memory already charged.
  return Math.min(config.capacity, memorySlots, conservative ? 1 : cpuSlots);
}

export async function workOnce(
  fleet,
  input,
  { launch, signal, workerId = randomUUID(), capacity } = {},
) {
  const config = assertFleetConfig(fleet, input);
  if (signal?.aborted) return { worked: false };
  const admitted = capacity ?? pressureCapacity(config);
  if (!admitted) return { worked: false, pressure: true };
  const lease = fleet.claim({ workerId, capacity: Math.min(config.capacity, admitted) });
  if (!lease) return { worked: false };
  let backend,
    dispatched = false,
    heartbeat,
    candidate,
    fatal,
    draining = false,
    cancelled = false,
    leaseLost = false;
  const controller = new AbortController();
  const stop = () => {
    cancelled = true;
    controller.abort();
  };
  signal?.addEventListener('abort', stop, { once: true });
  if (signal?.aborted) stop();
  const timer = setTimeout(stop, Math.max(1, lease.deadline - Date.now()));
  const check = () => {
    controller.signal.throwIfAborted();
    fleet.checked(lease);
  };
  async function execute() {
    const job = validateCollection({ id: lease.id, ...lease.payload }, config);
    check();
    heartbeat = setInterval(
      () => {
        try {
          if (!draining) controller.signal.throwIfAborted();
          fleet.heartbeat(lease);
        } catch {
          leaseLost = true;
          controller.abort();
        }
      },
      Math.max(100, Math.floor(config.leaseMs / 3)),
    );
    const factory = launch ?? (await import('./isolated.js')).launchIsolated;
    check();
    backend = await factory({
      origin: config.origin,
      proxy: config.proxy,
      allowedPaths: config.paths,
      signal: controller.signal,
    });
    check();
    fleet.dispatched(lease);
    dispatched = true;
    const ctx = {
      signal: controller.signal,
      check,
      readRoles: Object.freeze([...new Set(job.fields.map((field) => field.role))]),
      ...(job.records ? { records: job.records } : {}),
    };
    check();
    await backend.open(config.origin + job.path, ctx);
    check();
    let result;
    const readyDeadline = Math.min(lease.deadline - 100, Date.now() + 5000);
    for (let attempt = 0; attempt < 21; attempt++) {
      check();
      const observation = await backend.read(ctx);
      check();
      try {
        result = job.records
          ? recordResult(observation, job.fields, config.origin, job.records)
          : collectionResult(observation, job.fields, config.origin);
        break;
      } catch (error) {
        if (error.code !== 'FIELD_NOT_READY') throw error;
        if (Date.now() >= readyDeadline || attempt === 20) {
          return { state: 'failed', result: { failure: 'FIELDS_NOT_READY' } };
        }
        await new Promise((resolve) => {
          const timer = setTimeout(done, Math.min(250, readyDeadline - Date.now()));
          function done() {
            clearTimeout(timer);
            controller.signal.removeEventListener('abort', done);
            resolve();
          }
          controller.signal.addEventListener('abort', done, { once: true });
        });
      }
    }
    check();
    return { state: 'succeeded', result };
  }
  try {
    candidate = await execute();
  } catch (error) {
    candidate = { state: dispatched ? 'unknown' : 'failed', result: null };
    if (['BROWSER_CLEANUP_FAILED', 'BROWSER_LAUNCH_FAILED'].includes(error?.code)) fatal = error;
  } finally {
    // Keep the claim and heartbeat while teardown fences browser authority.
    draining = true;
    controller.abort();
    try {
      if (backend) await backend.close();
    } catch {
      fatal = Object.assign(
        Error(
          'Browser cleanup could not be confirmed. Terminate this worker before accepting more work.',
        ),
        { code: 'BROWSER_CLEANUP_FAILED' },
      );
    } finally {
      clearTimeout(timer);
      clearInterval(heartbeat);
      signal?.removeEventListener('abort', stop);
    }
  }
  if (fatal) candidate = { state: 'unknown', result: null };
  else if (cancelled || leaseLost)
    candidate = { state: dispatched ? 'unknown' : 'failed', result: null };
  try {
    // Recheck the original attempt, epoch and deadline after teardown. A late
    // cancellation or revocation cannot publish the provisional observation.
    fleet.finish(lease, candidate.state, candidate.result);
  } catch {
    try {
      fleet.tx(() => fleet.recover());
    } catch {
      /* Preserve uncertain lease evidence. */
    }
  }
  if (fatal) throw fatal;
  return { worked: true, id: lease.id, state: fleet.status(lease.id)?.state };
}

export function parseBoundedJSON(text) {
  if (typeof text !== 'string' || Buffer.byteLength(text) > 65536) throw Error('JSON size limit');
  const value = JSON.parse(text);
  const stack = [[value, 0]];
  let count = 0;
  while (stack.length) {
    const [node, depth] = stack.pop();
    if (++count > 10000 || depth > 32) throw Error('JSON structure limit');
    if (node && typeof node === 'object') {
      for (const [key, child] of Object.entries(node)) {
        if (['__proto__', 'prototype', 'constructor'].includes(key))
          throw Error('Reserved JSON key');
        stack.push([child, depth + 1]);
      }
    }
  }
  return value;
}
