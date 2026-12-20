import { z } from 'zod';
import { CoordinationError } from '../../extension/errors.js';
import { roles } from './roles.js';
export { roles };

const identifier = z.string().regex(/^[a-zA-Z0-9_.-]{1,100}$/);
const bounded = (max, fallback) => z.number().int().min(1).max(max).default(fallback);
const label = z
  .string()
  .min(1)
  .max(160)
  .refine((s) => s === s.trim().replace(/\s+/gu, ' ') && !/[\p{Cc}\p{Cf}]/u.test(s));
export const targetSchema = z.strictObject({
  role: z.enum(roles),
  name: label,
  ref: z.string().regex(/^[a-f0-9]{32}$/),
  x: z.number().int().min(0).max(1099),
  y: z.number().int().min(0).max(759),
  enabled: z.boolean(),
});
export const conditionSchema = z.strictObject({ role: z.enum(roles), name: label });
const interactionRole = z.enum(['link', 'button', 'checkbox', 'textbox', 'select']);
const interactionMode = z.enum(['click', 'fill', 'select']);
export const proposalSchema = z.strictObject({
  id: identifier,
  role: interactionRole,
  mode: interactionMode,
  name: label,
  review: z.boolean(),
  token: z.string().uuid(),
  expiresAt: z.number().int().positive(),
});
const readableRoles = z
  .array(z.enum(roles))
  .max(roles.length)
  .refine((xs) => new Set(xs).size === xs.length);
const roleList = readableRoles.min(1);
const rule = z
  .strictObject({
    id: identifier,
    mode: interactionMode,
    role: interactionRole,
    name: label,
    value: z.string().max(2048).optional(),
    destination: z.string().max(2048).optional(),
    when: conditionSchema.optional(),
    expect: conditionSchema.optional(),
    receipt: identifier.optional(),
    approval: z.enum(['required', 'routine']).default('required'),
    limit: bounded(100, 1),
  })
  .refine((a) => !a.receipt || (!!a.expect && a.approval === 'required' && a.limit === 1))
  .refine((a) => (a.role === 'link' ? !!a.destination : a.role === 'button' || !a.destination))
  .refine((a) =>
    a.mode === 'click'
      ? ['button', 'link', 'checkbox'].includes(a.role) && a.value === undefined
      : typeof a.value === 'string' &&
        (a.mode === 'fill'
          ? a.role === 'textbox'
          : a.role === 'select' && a.value.length <= 160 && a.value.length > 0),
  );
// An operator must mark a specific action routine. These additional denials are
// conservative hints, never the source of authority to act.
const reviewWords =
  /\b(send|submit|pay|purchase|buy|transfer|delete|destroy|share|invite|export|upload|grant|install|authorize|password|remove|publish|confirm|approve|sign[ -]?in|log[ -]?in|place order|subscribe|unsubscribe)\b/i;
export function needsReview(action) {
  return (
    !!action.receipt ||
    action.approval !== 'routine' ||
    reviewWords.test(action.name.normalize('NFKC'))
  );
}
export const policySchema = z.strictObject({
  tenant: identifier,
  user: identifier,
  agent: identifier,
  objective: identifier,
  origin: z.string().max(512),
  urls: z.array(z.string().max(2048)).min(1).max(32),
  actions: z.array(rule).max(32).default([]),
  // Opening a URL does not grant access to its contents. The operator must
  // name the categories of labels the client and each model may receive.
  readRoles: readableRoles.default([]),
  // Group membership is additional structure. A grant for labels alone is
  // insufficient even if it includes the roles used by a record recipe.
  records: z
    .strictObject({ container: z.literal('article'), limit: z.number().int().min(1).max(16) })
    .optional(),
  pixels: z.boolean().default(false),
  // Omission keeps the original deny-by-default policy and checkpoint digest.
  maxScrolls: z.number().int().min(1).max(100).optional(),
  models: z
    .array(
      z.strictObject({
        id: z.string().regex(/^[A-Za-z0-9._:/-]{1,192}$/),
        vision: z.boolean().default(false),
        roles: roleList,
        choice: z.enum(['index', 'label']).default('index'),
      }),
    )
    .max(4)
    .default([]),
  expiresAt: z.number().int().positive(),
  budgets: z
    .strictObject({
      ms: bounded(3600000, 120000),
      operations: bounded(2000, 120),
      steps: bounded(100, 12),
      modelCalls: bounded(100, 8),
      tokens: bounded(1000000, 24000),
      outputTokens: bounded(8192, 1024),
    })
    .prefault({}),
});

export function denied(code = 'CAPABILITY_DENIED') {
  return new CoordinationError(code, 'This operation is outside the active browser grant.', {
    recovery:
      'Check the operator grant, expiry and exact destination. Do not retry an interrupted action.',
  });
}
export function policyFor(input, now = Date.now()) {
  const parsed = policySchema.safeParse(input);
  if (!parsed.success) throw denied('INVALID_GRANT');
  const p = parsed.data;
  const distinct = (a) => new Set(a).size === a.length;
  // A receipt identifies one preauthorized application operation. Neither
  // its control nor its completion marker can also describe a weaker rule.
  const protectedRules = p.actions.filter((a) => a.receipt);
  try {
    const site = new URL(p.origin);
    if (
      site.origin !== p.origin ||
      (site.protocol !== 'https:' &&
        !(site.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(site.hostname)))
    )
      throw denied();
    if (
      !p.urls.every((href) => {
        const u = new URL(href);
        return (
          u.origin === site.origin &&
          u.protocol === site.protocol &&
          !u.password &&
          !u.username &&
          u.href === href
        );
      })
    )
      throw denied();
    if (
      !distinct(p.urls) ||
      (p.records &&
        (!p.readRoles.includes('heading') ||
          !p.readRoles.some((role) =>
            ['text', 'link', 'listitem', 'cell', 'status'].includes(role),
          ))) ||
      p.actions.some((a) => a.destination !== undefined && !p.urls.includes(a.destination)) ||
      p.actions.some((a) =>
        [a, a.when, a.expect].some((x) => x && !p.readRoles.includes(x.role)),
      ) ||
      p.models.some((m) => m.roles.some((role) => !p.readRoles.includes(role))) ||
      !distinct(p.actions.map((a) => a.id)) ||
      !distinct(protectedRules.map((a) => a.receipt)) ||
      protectedRules.some((rule) =>
        p.actions.some(
          (other) =>
            other !== rule &&
            ((other.role === rule.role && other.name === rule.name) ||
              (other.expect?.role === rule.expect.role && other.expect.name === rule.expect.name)),
        ),
      ) ||
      !distinct(p.actions.map((a) => JSON.stringify([a.mode, a.role, a.name, a.value]))) ||
      !distinct(p.models.map((m) => m.id)) ||
      (!p.pixels && p.models.some((m) => m.vision)) ||
      p.expiresAt > now + 86400000 ||
      p.expiresAt <= now ||
      Buffer.byteLength(JSON.stringify(p)) > 32768
    )
      throw denied();
  } catch {
    throw denied('INVALID_GRANT');
  }
  for (const value of [
    ...p.actions.flatMap((a) => [a, a.when, a.expect]),
    ...p.models.flatMap((m) => [m, m.roles]),
    p.budgets,
    p.urls,
    p.readRoles,
    p.records,
    p.actions,
    p.models,
  ])
    if (value) Object.freeze(value);
  return Object.freeze(p);
}
export function ruleFor(policy, id, target) {
  const rule = policy.actions.find((a) => a.id === id);
  if (
    !rule ||
    (target && (target.enabled !== true || target.role !== rule.role || target.name !== rule.name))
  )
    throw denied();
  return rule;
}
