// Local operator and native broker only. A ticket is a one-use, private-file
// witness for an exact in-memory grant. No URL, form value or token goes to disk.
import { createHash, randomBytes } from 'node:crypto';
import {
  closeSync,
  constants,
  fsyncSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import {
  denied,
  needsReview,
  policyFor,
  ruleFor,
  targetSchema,
  conditionSchema,
  roles,
} from './policy.js';

const hash = (value) => createHash('sha256').update(value).digest('hex');
const bindingSchema = z.strictObject({
  connection: z.string().uuid(),
  settings: z.string().uuid(),
});
const digest = (token, environment, policy, binding) =>
  hash(JSON.stringify([token, environment, policy, binding.connection, binding.settings]));
function root(dir, create = false) {
  const path = join(dir, 'platform-grants');
  if (create) mkdirSync(path, { mode: 0o700, recursive: true });
  for (const p of [dir, path]) {
    const info = lstatSync(p);
    if (!info.isDirectory() || info.uid !== process.getuid() || info.mode & 0o077) throw denied();
  }
  return path;
}
function writeOnce(path, data) {
  const fd = openSync(path, 'wx', 0o600);
  try {
    writeFileSync(fd, data);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}
function readRecord(path, maxAge) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const f = fstatSync(fd);
    if (
      !f.isFile() ||
      f.nlink !== 1 ||
      f.uid !== process.getuid() ||
      f.mode & 0o077 ||
      f.size !== 64
    )
      throw denied();
    if (maxAge !== undefined) {
      const age = Date.now() - Math.floor(f.mtimeMs);
      if (age < 0 || age >= maxAge) throw denied();
    }
    return readFileSync(fd, 'utf8');
  } finally {
    closeSync(fd);
  }
}
function remove(path) {
  try {
    unlinkSync(path);
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }
}
// Grants can never live longer than a day. Reap abandoned tickets and their
// markers together, witness first. Never remove a marker for a live witness.
function sweep(directory) {
  const cutoff = Date.now() - 25 * 3600000;
  const names = readdirSync(directory);
  for (const name of names) {
    if (!/^[0-9a-f]{64}(\.(used|permit))?$/.test(name)) continue;
    const path = join(directory, name);
    const file = lstatSync(path, { throwIfNoEntry: false });
    if (!file?.isFile() || file.uid !== process.getuid() || file.mtimeMs >= cutoff) continue;
    if (
      name.includes('.') &&
      lstatSync(join(directory, name.slice(0, 64)), { throwIfNoEntry: false })
    )
      continue;
    remove(path);
  }
  if (names.length >= 4096 && readdirSync(directory).length >= 4096) throw denied('GRANT_CAPACITY');
}
export function issueGrant(dir, environment, source, current) {
  if (typeof environment !== 'string' || !/^[\da-f-]{36}$/.test(environment)) throw denied();
  const binding = bindingSchema.safeParse(current);
  if (!binding.success) throw denied('BROWSER_BRIDGE_UPGRADE_REQUIRED');
  const policy = policyFor(source);
  const token = randomBytes(32).toString('hex');
  const directory = root(dir, true);
  sweep(directory);
  const path = join(directory, hash(token));
  const witness = digest(token, environment, policy, binding.data);
  writeOnce(path, witness);
  const gated = policy.actions.some((rule) => rule.receipt);
  // Local only. The socket receives neither this capability nor a reusable
  // secret to make it. The trusted operator process serializes each session.
  const permit = (op, raw) => {
    if (!requiresPermit.has(op)) return;
    try {
      if (
        Date.now() >= policy.expiresAt ||
        readRecord(path) !== witness ||
        readRecord(path + '.used') !== hash(token)
      )
        throw denied();
      const args = schema.get(op).parse(raw);
      writeOnce(path + '.permit', authorization(witness, op, args));
    } catch {
      throw denied();
    }
    return () => remove(path + '.permit');
  };
  return Object.freeze({
    token,
    policy,
    bindingVersion: 1,
    ...(gated ? { permit } : {}),
    revoke() {
      remove(path);
      if (gated) remove(path + '.permit');
    },
  });
}

// While external verification is pending, another operation in the same
// grant must not navigate, consume a frame or solicit another approval.
const requiresPermit = new Set(['open', 'navigate', 'semanticReview', 'semanticAction']);
const authorization = (witness, op, args) => hash(JSON.stringify([witness, op, args]));

const none = z.strictObject({});
const url = z.strictObject({ url: z.string().max(2048) });
const input = z.strictObject({
  id: z.string().max(100),
  target: targetSchema,
  frame: z.string().uuid(),
  revision: z.string().max(160),
  expect: conditionSchema.optional(),
});
const scroll = z.strictObject({
  direction: z.enum(['up', 'down']),
  frame: z.string().uuid(),
  revision: z.string().min(1).max(160),
});
const schema = new Map([
  ['open', url],
  ['navigate', url],
  [
    'semantic',
    z.strictObject({
      records: z.literal(true).optional(),
      roles: z
        .array(z.enum(roles))
        .min(1)
        .max(roles.length)
        .refine((v) => new Set(v).size === v.length)
        .optional(),
    }),
  ],
  ['screenshot', none],
  ['close', none],
  ['status', none],
  ['semanticReview', input],
  ['semanticAction', z.union([input, scroll])],
  ['handoff', z.strictObject({ reason: z.literal('manual_review') })],
]);
export const scopedOperations = new Set(['semantic', 'semanticReview', 'semanticAction']);
export function claimGrant(dir, environment, request, currentBinding) {
  try {
    // Neither binding comes from the request. Even an unused ticket expires
    // when Chrome's settings change or a different broker owns this profile.
    const { token, policy: source } = request;
    if (typeof token !== 'string' || !/^[0-9a-f]{64}$/.test(token)) throw denied();
    const policy = policyFor(source);
    const gated = policy.actions.some((rule) => rule.receipt);
    const binding = bindingSchema.parse(currentBinding(gated));
    const id = hash(token),
      path = join(root(dir), id);
    const witness = digest(token, environment, policy, binding);
    if (readRecord(path) !== witness) throw denied();
    // Exclusive ticket survives a host crash. Losing a connection never revives it.
    writeOnce(path + '.used', id);
    const expiresAt = Math.min(policy.expiresAt, Date.now() + policy.budgets.ms);
    let remaining = policy.budgets.operations,
      steps = policy.budgets.steps,
      scrolls = policy.maxScrolls ?? 0,
      opened = false;
    const counts = new Map();
    function check() {
      try {
        const current = currentBinding(gated);
        if (
          binding.connection !== current?.connection ||
          binding.settings !== current?.settings ||
          Date.now() >= expiresAt ||
          readRecord(path) !== witness
        )
          throw denied();
      } catch {
        throw denied('GRANT_REVOKED');
      }
    }
    return {
      scope: Object.freeze({
        id,
        settingsVersion: binding.settings,
        origin: policy.origin,
        urls: policy.urls,
        pixels: policy.pixels,
        scroll: Boolean(policy.maxScrolls),
        readRoles: policy.readRoles,
        ...(policy.records ? { records: policy.records } : {}),
        agent: policy.agent,
        objective: policy.objective,
        tenant: policy.tenant,
        user: policy.user,
        expiresAt,
      }),
      check,
      // Only the trusted broker consumes this value, after allow(). A new
      // agent, objective, rule name or grant cannot split one application
      // operation. Never send the receipt key or its digest to the extension.
      intentFor(op, args) {
        if (op !== 'semanticAction' || args.direction) return;
        const rule = ruleFor(policy, args.id, args.target);
        if (rule.receipt)
          return hash(
            JSON.stringify([
              'application-intent-v1',
              environment,
              policy.tenant,
              policy.user,
              policy.origin,
              rule.receipt,
            ]),
          );
      },
      cleanup() {
        remove(path);
        if (gated) remove(path + '.permit');
        remove(path + '.used');
      },
      allow(op, raw, deferOpen) {
        const parsed = schema.get(op)?.safeParse(raw);
        if (!parsed?.success) throw denied();
        const args = parsed.data;
        if (op === 'close' || op === 'status') return args;
        check();
        if (--remaining < 0) throw denied('BUDGET_EXHAUSTED');
        if (op === 'open' ? opened : !opened) throw denied();
        if (gated && requiresPermit.has(op)) {
          try {
            if (readRecord(path + '.permit', 5000) !== authorization(witness, op, args))
              throw denied();
            // Only a successful unlink consumes an exact, live authorization.
            unlinkSync(path + '.permit');
          } catch {
            throw denied();
          }
          check();
        }
        if (op === 'open' || op === 'navigate') {
          if (!policy.urls.includes(args.url)) throw denied();
          // Consume the budget and exact permit now. On a broker queue the
          // connection is busy, but it owns no tab yet. A refused admission
          // must leave room for a new, separately authorized first open.
          if (op === 'open' && deferOpen)
            deferOpen(() => {
              check();
              if (opened) throw denied();
              opened = true;
            });
          else opened = true;
        }
        if (op === 'screenshot' && !policy.pixels && !policy.actions.length && !scrolls)
          throw denied();
        if (op === 'semantic') {
          const requested = args.roles ?? policy.readRoles;
          if (!requested.length || requested.some((role) => !policy.readRoles.includes(role)))
            throw denied();
          if (
            args.records &&
            (!policy.records ||
              !requested.includes('heading') ||
              requested.length < 2 ||
              requested.some(
                (role) => !['heading', 'text', 'link', 'listitem', 'cell', 'status'].includes(role),
              ))
          )
            throw denied();
          return { roles: [...requested], ...(args.records ? { records: true } : {}) };
        }
        if (op === 'semanticAction' && args.direction) {
          if (scrolls < 1) throw denied();
          if (steps < 1) throw denied('BUDGET_EXHAUSTED');
          scrolls--;
          steps--;
          return { ...args, mode: 'scroll', review: false };
        }
        if (op === 'semanticReview' || op === 'semanticAction') {
          const rule = ruleFor(policy, args.id, args.target);
          if (
            args.expect &&
            (!policy.readRoles.includes(args.expect.role) ||
              (rule.expect &&
                (rule.expect.role !== args.expect.role || rule.expect.name !== args.expect.name)))
          )
            throw denied();
          const expect = rule.expect ?? args.expect;
          const spent = counts.get(rule.id) ?? 0;
          if (spent >= rule.limit) throw denied();
          if (steps < 1) throw denied('BUDGET_EXHAUSTED');
          const review = needsReview(rule);
          if (op === 'semanticReview' && !review) throw denied();
          // Reserve the attempt before queue admission. A failed acknowledgement
          // cannot restore either budget and allow an uncertain action to repeat.
          if (op === 'semanticAction') {
            steps--;
            counts.set(rule.id, spent + 1);
          }
          return {
            ...args,
            mode: rule.mode,
            value: rule.value,
            ...(rule.destination ? { destination: rule.destination } : {}),
            ...(rule.when ? { when: rule.when } : {}),
            ...(expect ? { expect } : {}),
            review,
          };
        }
        return args;
      },
    };
  } catch {
    throw denied();
  }
}
