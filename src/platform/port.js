import { ChildProcess } from 'node:child_process';
import { Readable, Writable } from 'node:stream';
import { operationInput } from './catalog.js';
import { safeError } from './failures.js';
import { compileExtraction, validateFields, validateRecordFields } from './fields.js';
const methods = [
  'open',
  'inspect',
  'collect',
  'collectRecords',
  'waitFor',
  'observe',
  'execute',
  'act',
  'agent',
  'extract',
  'stats',
];
const effects = new Set(['open', 'execute', 'act', 'agent']);
const alias = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
function snapshot(value, depth = 0) {
  if (depth > 24) throw TypeError('INVALID_TEMPLATE');
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (Array.isArray(value)) {
    const keys = Reflect.ownKeys(value);
    if (
      keys.some(
        (k) =>
          k !== 'length' &&
          (typeof k !== 'string' || !/^(0|[1-9][0-9]*)$/.test(k) || Number(k) >= value.length),
      )
    )
      throw TypeError('INVALID_TEMPLATE');
    const result = [];
    for (let i = 0; i < value.length; i++) {
      const d = Object.getOwnPropertyDescriptor(value, String(i));
      if (!d || !d.enumerable || !('value' in d)) throw TypeError('INVALID_TEMPLATE');
      result.push(snapshot(d.value, depth + 1));
    }
    return Object.freeze(result);
  }
  if (
    value &&
    typeof value === 'object' &&
    [Object.prototype, null].includes(Object.getPrototypeOf(value))
  ) {
    const result = Object.create(null);
    for (const key of Reflect.ownKeys(value)) {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (
        typeof key !== 'string' ||
        !descriptor.enumerable ||
        !('value' in descriptor) ||
        ['__proto__', 'prototype', 'constructor'].includes(key)
      )
        throw TypeError('INVALID_TEMPLATE');
      result[key] = snapshot(descriptor.value, depth + 1);
    }
    return Object.freeze(result);
  }
  throw TypeError('INVALID_TEMPLATE');
}
function bounded(promise, ms, signal) {
  let timer, abort;
  const cancelled = new Promise((_, reject) => {
    abort = () => reject(Error('CANCELLED'));
    if (signal?.aborted) abort();
    else signal?.addEventListener('abort', abort, { once: true });
    timer = setTimeout(() => reject(Error('DEADLINE')), ms);
  });
  return Promise.race([promise, cancelled]).finally(() => {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
  });
}

async function call(session, method, input) {
  const { instruction, fields, schema, id, expected, timeoutMs, url, ...rest } = input;
  switch (method) {
    case 'open':
      return session.open(url);
    case 'inspect':
      return session.inspect(input);
    case 'collect':
      return session.collect(fields);
    case 'collectRecords':
      return session.collectRecords(fields);
    case 'waitFor':
      return session.waitFor(expected, timeoutMs);
    case 'observe':
      return session.observe(instruction, rest);
    case 'execute':
      return session.execute(id, { ...rest, ...(timeoutMs === undefined ? {} : { timeoutMs }) });
    case 'act':
      return session.act(instruction, {
        ...rest,
        ...(timeoutMs === undefined ? {} : { timeoutMs }),
      });
    case 'agent':
      return session.agent(instruction, {
        ...rest,
        ...(timeoutMs === undefined ? {} : { timeoutMs }),
      });
    case 'extract':
      return session.extract(instruction, schema, rest);
    case 'stats':
      return session.stats();
    default:
      throw TypeError('INVALID_TEMPLATE');
  }
}
export function createPort({ session, child, capabilities, limits = {}, signal }) {
  if (
    !(child instanceof ChildProcess) ||
    !(child.stdout instanceof Readable) ||
    !(child.stdin instanceof Writable) ||
    child.stdio?.length !== 3 ||
    child.stdio[0] !== child.stdin ||
    child.stdio[1] !== child.stdout ||
    child.stderr !== null ||
    !session ||
    typeof session.revoke !== 'function' ||
    typeof session.close !== 'function'
  )
    throw TypeError('INVALID_PORT');
  const bound = {
    frameBytes: 1024,
    resultBytes: 32768,
    inputBytes: 65536,
    outputBytes: 1048576,
    requests: 64,
    operationMs: 30000,
    writeMs: 2000,
    cleanupMs: 2000,
    lifetimeMs: 60000,
    ...limits,
  };
  const caps = {
    frameBytes: 4096,
    resultBytes: 65536,
    inputBytes: 1048576,
    outputBytes: 4194304,
    requests: 1024,
    operationMs: 60000,
    writeMs: 5000,
    cleanupMs: 5000,
    lifetimeMs: 300000,
  };
  if (
    Object.keys(bound).some(
      (k) =>
        !Object.hasOwn(caps, k) ||
        !Number.isInteger(bound[k]) ||
        bound[k] < 1 ||
        bound[k] > caps[k],
    )
  )
    throw TypeError('INVALID_LIMIT');
  const cloned = snapshot(capabilities);
  if (
    !cloned ||
    Array.isArray(cloned) ||
    typeof cloned !== 'object' ||
    Object.keys(cloned).length < 1 ||
    Object.keys(cloned).length > 32 ||
    Buffer.byteLength(JSON.stringify(cloned)) > 65536
  )
    throw TypeError('INVALID_TEMPLATE');
  const templates = new Map();
  for (const [name, template] of Object.entries(cloned)) {
    if (
      !alias.test(name) ||
      !template ||
      Object.keys(template).some((k) => !['method', 'input', 'uses'].includes(k)) ||
      !methods.includes(template.method) ||
      !Number.isInteger(template.uses) ||
      template.uses < 1 ||
      template.uses > bound.requests ||
      typeof session[template.method] !== 'function'
    )
      throw TypeError('INVALID_TEMPLATE');
    const input = operationInput(
      template.method,
      Object.hasOwn(template, 'input') ? template.input : {},
    );
    if (template.method === 'execute' && typeof input.id !== 'string')
      throw TypeError('INVALID_TEMPLATE');
    if (template.method === 'execute' && input.returning) validateFields(input.returning);
    if (template.method === 'extract') compileExtraction(input.schema);
    if (template.method === 'collect') validateFields(input.fields);
    if (template.method === 'collectRecords') validateRecordFields(input.fields);
    templates.set(name, {
      method: template.method,
      input: snapshot(input),
      remaining: template.uses,
    });
  }
  let pending = Buffer.alloc(0),
    received = 0,
    sent = 0,
    next = 1,
    requests = 0,
    successful = 0,
    busy = false,
    stopping = false,
    activeEffect = false,
    reason = 'revoked',
    uncertain = false;
  let resolveClosed;
  const closed = new Promise((resolve) => (resolveClosed = resolve));
  let shutdown, cleanupPromise;
  const withdraw = () => {
    if (cleanupPromise) return cleanupPromise;
    const invoke = (method) => {
      try {
        return bounded(Promise.resolve(session[method]()), bound.cleanupMs);
      } catch (error) {
        return Promise.reject(error);
      }
    };
    // Publish before invoking session methods, whose lifecycle observers may
    // synchronously revoke the port while an operation failure withdraws it.
    const cleanup = Promise.withResolvers();
    cleanupPromise = cleanup.promise;
    Promise.allSettled([invoke('revoke'), invoke('close')]).then(cleanup.resolve);
    return cleanupPromise;
  };
  const cancelled = new AbortController();
  let lifetime;
  const stop = (why) => {
    clearTimeout(lifetime);
    // Session lifecycle observers can re-enter before cleanup publishes its
    // promise. The first stop owns both the reason and the withdrawal.
    if (stopping) return shutdown;
    stopping = true;
    cancelled.abort();
    reason = why;
    uncertain ||= activeEffect;
    child.stdout.pause();
    child.stdout.destroy();
    child.stdin.destroy();
    shutdown = (async () => {
      const cleanup = await withdraw();
      signal?.removeEventListener('abort', abort);
      child.removeListener('exit', exit);
      resolveClosed(
        Object.freeze({
          reason,
          requests,
          successful,
          inputBytes: received,
          outputBytes: sent,
          mayHaveExecuted: uncertain,
          cleanupComplete: cleanup.every((r) => r.status === 'fulfilled'),
        }),
      );
    })();
    return shutdown;
  };
  const abort = () => void stop('cancelled'),
    exit = () => void stop('peer-exit');
  const write = async (response) => {
    const bytes = Buffer.from(JSON.stringify(response) + '\n');
    if (bytes.length > bound.resultBytes || sent + bytes.length > bound.outputBytes)
      throw Error('OUTPUT_LIMIT');
    sent += bytes.length;
    await bounded(
      new Promise((resolve, reject) =>
        child.stdin.write(bytes, (error) => (error ? reject(error) : resolve())),
      ),
      bound.writeMs,
      cancelled.signal,
    );
  };
  async function handle(line) {
    let request;
    try {
      const text = new TextDecoder('utf-8', { fatal: true }).decode(line);
      const fields = '"n"\\s*:\\s*[1-9][0-9]{0,5}';
      const action = '"action"\\s*:\\s*"[A-Za-z][A-Za-z0-9_-]{0,63}"';
      if (
        !new RegExp(
          '^\\s*\\{\\s*(?:' +
            fields +
            '\\s*,\\s*' +
            action +
            '|' +
            action +
            '\\s*,\\s*' +
            fields +
            ')\\s*\\}\\s*$',
        ).test(text)
      )
        throw Error('INVALID');
      request = JSON.parse(text);
      if (request.n !== next || requests >= bound.requests) throw Error('INVALID');
    } catch {
      await stop('invalid-request');
      return;
    }
    next++;
    requests++;
    const template = templates.get(request.action);
    try {
      if (!template || template.remaining < 1) {
        await write({ n: request.n, ok: false, error: 'DENIED', mayHaveExecuted: false });
        return;
      }
      template.remaining--;
      activeEffect = false;
      const result = await bounded(
        Promise.resolve().then(() => {
          if (stopping) throw Error('CANCELLED');
          activeEffect = effects.has(template.method);
          return call(session, template.method, template.input);
        }),
        bound.operationMs,
        cancelled.signal,
      );
      if (stopping) return;
      if (activeEffect && result?.status === 'unknown')
        throw Object.assign(Error('UNKNOWN'), { details: { mayHaveExecuted: true } });
      await write({ n: request.n, ok: true, result: result ?? null });
      successful++;
      activeEffect = false;
    } catch (error) {
      if (stopping) return;
      if (safeError(error).code === 'OPERATION_OUTCOME_UNKNOWN') activeEffect = true;
      else if (error?.details?.mayHaveExecuted === false) activeEffect = false;
      uncertain ||= activeEffect;
      withdraw();
      try {
        await write({
          n: request.n,
          ok: false,
          error: activeEffect ? 'OUTCOME_UNKNOWN' : 'FAILED',
          mayHaveExecuted: activeEffect,
        });
      } catch {}
      await stop('operation-failed');
    }
  }
  child.stdout.on('data', (chunk) => {
    if (stopping) return;
    const bytes = Buffer.from(chunk);
    received += bytes.length;
    if (busy) {
      void stop('pipelining-denied');
      return;
    }
    if (received > bound.inputBytes) {
      void stop('input-limit');
      return;
    }
    pending = Buffer.concat([pending, bytes]);
    if (pending.length > bound.frameBytes) {
      void stop('input-limit');
      return;
    }
    const end = pending.indexOf(10);
    if (end < 0) return;
    if (end !== pending.length - 1) {
      void stop('pipelining-denied');
      return;
    }
    const line = pending.subarray(0, end);
    pending = Buffer.alloc(0);
    busy = true;
    void handle(line).finally(() => {
      busy = false;
    });
  });
  child.stdout.once('end', () => void stop('pipe-loss'));
  child.stdout.once('error', () => void stop('pipe-loss'));
  child.stdin.once('error', () => void stop('pipe-loss'));
  child.stdin.once('close', () => void stop('pipe-loss'));
  // Spawn and process-control errors are emitted on ChildProcess itself,
  // independently of its pipe errors. Keep a listener through cleanup so
  // a failed delegated executable cannot crash the supervisor.
  child.on('error', () => void stop('peer-error'));
  child.once('exit', exit);
  lifetime = setTimeout(() => void stop('deadline'), bound.lifetimeMs);
  if (signal?.aborted) abort();
  else signal?.addEventListener('abort', abort, { once: true });
  return Object.freeze({
    closed,
    revoke: () => {
      void stop('revoked');
      return closed;
    },
  });
}
