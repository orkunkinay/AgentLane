import { createHash, randomUUID } from 'node:crypto';
import { isAbsolute } from 'node:path';
import { freemem, totalmem, loadavg, availableParallelism } from 'node:os';
import { parseOrigins } from './egress.js';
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
  const p = new URL(proxy);
  if (
    !name(tenant) ||
    p.protocol !== 'http:' ||
    p.username ||
    p.password ||
    p.pathname !== '/' ||
    p.search ||
    p.hash ||
    typeof directory !== 'string' ||
    !isAbsolute(directory) ||
    !Number.isInteger(capacity) ||
    capacity < 1 ||
    capacity > 16 ||
    !Array.isArray(paths) ||
    !paths.length ||
    paths.length > 128 ||
    paths.some(
      (path) =>
        typeof path !== 'string' ||
        !path.startsWith('/') ||
        new URL(path, origin).origin !== origin ||
        new URL(path, origin).pathname !== path ||
        /[?#\\\u0000-\u0020]/.test(path),
    ) ||
    new Set(paths).size !== paths.length ||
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
    proxy: p.origin,
    directory,
    capacity,
    paths: [...paths].sort(),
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
  object(input, ['id', 'path', 'fields', 'timeoutMs', 'priority', 'dependencies']);
  const { id, path, fields, timeoutMs = 60000, priority = 0, dependencies = [] } = input;
  if (
    !name(id) ||
    !config.paths.includes(path) ||
    !Array.isArray(fields) ||
    !fields.length ||
    fields.length > 16 ||
    !Number.isInteger(timeoutMs) ||
    timeoutMs < 1000 ||
    timeoutMs > 300000 ||
    !Number.isInteger(priority) ||
    Math.abs(priority) > 5 ||
    !Array.isArray(dependencies) ||
    dependencies.length > 32 ||
    dependencies.some((d) => !name(d))
  )
    throw Error('Invalid collection job');
  const clean = fields.map((f) => {
    object(f, ['name', 'role', 'type', 'index', 'required']);
    const { name: n, role, type, index = 0, required = true } = f;
    if (
      !name(n) ||
      !['heading', 'text', 'listitem', 'cell', 'status', 'link'].includes(role) ||
      !['string', 'number', 'boolean'].includes(type) ||
      !Number.isInteger(index) ||
      index < 0 ||
      index > 95 ||
      typeof required !== 'boolean'
    )
      throw Error('Invalid collection field');
    return { name: n, role, type, index, required };
  });
  if (new Set(clean.map((f) => f.name)).size !== clean.length)
    throw Error('Duplicate collection field');
  return { id, path, fields: clean, timeoutMs, priority, dependencies };
}
export function submitCollection(fleet, config, input) {
  const job = validateCollection(input, config);
  return fleet.submit({
    id: job.id,
    payload: { path: job.path, fields: job.fields },
    timeoutMs: job.timeoutMs,
    priority: job.priority,
    dependencies: job.dependencies,
    resources: [],
    cost: 1,
  });
}
export function collectionResult(observation, fields, origin) {
  if (
    observation?.origin !== origin ||
    !Array.isArray(observation.items) ||
    observation.items.length > 96
  )
    throw Error('Invalid observation');
  const result = Object.create(null);
  for (const field of fields) {
    const value = observation.items.filter((i) => i.role === field.role)[field.index]?.name;
    if (value === undefined) {
      if (field.required)
        throw Object.assign(Error('Required field absent'), { code: 'FIELD_NOT_READY' });
      result[field.name] = null;
      continue;
    }
    if (typeof value !== 'string' || value.length > 160) throw Error('Invalid observation value');
    if (field.type === 'string') result[field.name] = value;
    else if (field.type === 'number') {
      if (!/^-?(?:\d+\.?\d*|\.\d+)$/.test(value) || !Number.isFinite(Number(value)))
        throw Object.assign(Error('Field type mismatch'), { code: 'FIELD_NOT_READY' });
      result[field.name] = Number(value);
    } else {
      if (!['true', 'false'].includes(value))
        throw Object.assign(Error('Field type mismatch'), { code: 'FIELD_NOT_READY' });
      result[field.name] = value === 'true';
    }
  }
  return result;
}
export function pressureCapacity(
  config,
  { free = freemem(), total = totalmem(), load = loadavg()[0], cpus = availableParallelism() } = {},
) {
  if (
    ![free, total, load, cpus].every(Number.isFinite) ||
    total <= 0 ||
    cpus < 1 ||
    free < 256 * 1024 * 1024 ||
    free / total < 0.05 ||
    load > cpus * 2
  )
    return 0;
  const memorySlots = Math.floor(free / (384 * 1024 * 1024));
  const cpuSlots = Math.max(1, Math.floor(cpus - load / 2));
  return Math.min(config.capacity, memorySlots, cpuSlots);
}
export async function workOnce(
  fleet,
  input,
  { launch, signal, workerId = randomUUID(), capacity } = {},
) {
  const config = validateConfig(input);
  if (signal?.aborted) return { worked: false };
  const admitted = capacity ?? pressureCapacity(config);
  if (!admitted) return { worked: false, pressure: true };
  const lease = fleet.claim({ workerId, capacity: Math.min(config.capacity, admitted) });
  if (!lease) return { worked: false };
  let backend,
    dispatched = false,
    heartbeat;
  const controller = new AbortController();
  const stop = () => controller.abort();
  signal?.addEventListener('abort', stop, { once: true });
  const timer = setTimeout(stop, Math.max(1, lease.deadline - Date.now()));
  const check = () => {
    controller.signal.throwIfAborted();
    fleet.checked(lease);
  };
  try {
    const job = validateCollection({ id: lease.id, ...lease.payload }, config);
    check();
    heartbeat = setInterval(
      () => {
        try {
          check();
          fleet.heartbeat(lease);
        } catch {
          stop();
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
    const ctx = { signal: controller.signal, check };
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
        result = collectionResult(observation, job.fields, config.origin);
        break;
      } catch (error) {
        if (error.code !== 'FIELD_NOT_READY') throw error;
        if (Date.now() >= readyDeadline || attempt === 20) {
          fleet.finish(lease, 'failed', { failure: 'FIELDS_NOT_READY' });
          return { worked: true, id: lease.id, state: 'failed' };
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
    fleet.finish(lease, 'succeeded', result);
    return { worked: true, id: lease.id, state: 'succeeded' };
  } catch {
    try {
      fleet.finish(lease, dispatched ? 'unknown' : 'failed');
    } catch {
      /* Lease fencing already records operator outcome or recovery will classify expiration. */
    }
    return { worked: true, id: lease.id, state: fleet.status(lease.id)?.state };
  } finally {
    clearTimeout(timer);
    clearInterval(heartbeat);
    signal?.removeEventListener('abort', stop);
    controller.abort();
    await backend?.close().catch(() => {});
  }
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
