import { z } from 'zod';
import { roles, policySchema, conditionSchema, proposalSchema } from './policy.js';

const text = z.string().min(1).max(4096);
const id = z.string().regex(/^[A-Za-z0-9_.-]{1,100}$/);
const url = z.string().max(2048);
const timeoutMs = z.number().int().min(0).max(30000).optional();
const modelOptions = {
  model: z.string().max(192).optional(),
  fallback: z.string().max(192).optional(),
  retry: z.boolean().optional(),
  visual: z.boolean().optional(),
};
export const observeOptions = z.strictObject({
  ...modelOptions,
  actionIds: z
    .array(id)
    .min(1)
    .max(32)
    .refine((ids) => new Set(ids).size === ids.length)
    .optional(),
});
const verification = { expect: conditionSchema.optional(), timeoutMs };
const fields = z
  .array(
    z.strictObject({
      name: z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/),
      role: z.enum(['heading', 'text', 'listitem', 'cell', 'status', 'link']),
      type: z.enum(['string', 'number', 'boolean']),
      index: z.number().int().min(0).max(95).optional(),
      prefix: z.string().min(1).max(120).optional(),
      required: z.boolean().optional(),
    }),
  )
  .min(1)
  .max(16);
const recordBase = {
  name: z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/),
  required: z.literal(true).optional(),
};
const recordFields = z
  .array(
    z.union([
      z.strictObject({
        ...recordBase,
        role: z.literal('heading'),
        type: z.literal('string'),
        index: z.literal(0).optional(),
      }),
      z.strictObject({
        ...recordBase,
        role: z.enum(['text', 'listitem', 'cell', 'status', 'link']),
        type: z.enum(['string', 'number', 'boolean']),
        prefix: z.string().min(1).max(120),
      }),
    ]),
  )
  .min(2)
  .max(16);
const methods = [
  ['open', 'Open the first or specified exact URL in a new owned tab.', { url: url.optional() }],
  ['navigate', 'Visit an explicit grant URL in the same owned tab.', { url }],
  [
    'scroll',
    'Scroll the top-level document once within an explicit maxScrolls grant.',
    { direction: z.enum(['up', 'down']) },
  ],
  [
    'inspect',
    'Read a bounded snapshot or session-local changes.',
    {
      since: z.string().uuid().optional(),
      roles: z.array(z.enum(roles)).min(1).max(roles.length).optional(),
    },
  ],
  ['screenshot', 'Return a fresh PNG only with explicit pixel permission.'],
  [
    'waitFor',
    'Wait without repeating input. A protected marker also requires committed application evidence.',
    { expected: conditionSchema, timeoutMs },
  ],
  [
    'observe',
    'List eligible actions in caller-specified order, or propose one for an instruction. One use invalidates the set. Proposals expire within five seconds.',
    { instruction: text.optional(), ...observeOptions.shape },
  ],
  [
    'execute',
    'Use a one-time proposal or a fresh operator rule. Optional returning fields require a postcondition and use only the observation verifying new input.',
    { id: z.union([id, proposalSchema]), ...verification, returning: fields.optional() },
  ],
  [
    'act',
    'Resolve an instruction to one allowed action.',
    { instruction: text, ...verification, ...modelOptions, reuse: z.boolean().optional() },
  ],
  ['collect', 'Read a known record with deterministic field rules.', { fields }],
  [
    'collectRecords',
    'Collect full visible articles with one heading and distinct required labelled fields. Requires a records grant.',
    { fields: recordFields },
  ],
  [
    'extract',
    'Validate model output against a bounded strict schema and supplied literals.',
    {
      instruction: text,
      schema: z.looseObject({ type: z.literal('object'), additionalProperties: z.literal(false) }),
      ...modelOptions,
      roles: z
        .array(z.enum(roles))
        .min(1)
        .max(roles.length)
        .refine((xs) => new Set(xs).size === xs.length)
        .optional(),
    },
  ],
  [
    'agent',
    'Run a bounded objective with explicit goal evidence.',
    { instruction: text, goal: conditionSchema, runId: id.optional(), timeoutMs, ...modelOptions },
  ],
  ['handoff', 'Suspend Chrome automation for private human work.', {}, ['chrome']],
  ['waitForHandback', 'Wait for explicit return of control.', {}, ['chrome']],
  ['stats', 'Return aggregate metadata for this session.'],
  ['revoke', 'Cancel the session and withdraw the grant.'],
  ['close', 'Release the owned surface and clear session memory.'],
];
const inputsByMethod = new Map(
  methods.map(([name, , fields = {}]) => [name, z.strictObject(fields)]),
);
// Direct SDK calls pass the rule or instruction separately. Use the same
// option keys and value types as the catalog and the fixed-call pipe.
export const mutationOptions = {
  execute: inputsByMethod.get('execute').omit({ id: true }),
  act: inputsByMethod.get('act').omit({ instruction: true }),
  agent: inputsByMethod.get('agent').omit({ instruction: true }),
};
// The operator can validate an invocation against the same schema exported
// for discovery. Runtime grants and application-specific checks still apply.
export function operationInput(name, input) {
  const result = inputsByMethod.get(name)?.safeParse(input);
  if (!result?.success) throw new TypeError('INVALID_REQUEST');
  return result.data;
}
const jsonSchema = (shape) => z.toJSONSchema(shape, { io: 'input' });
export function grantSchema() {
  const schema = jsonSchema(policySchema);
  // Zod cannot translate cross-field refinements. Keep the conditional
  // requirements visible to validators before the operator issues a grant.
  const action = schema.properties.actions.items;
  action.if = { required: ['receipt'] };
  action.then = {
    required: ['expect'],
    properties: { approval: { const: 'required' }, limit: { const: 1 } },
  };
  return schema;
}
export function capabilities() {
  return {
    format: 'agentlane-capabilities-1',
    sdk: 'agentlane/platform',
    grantSchema: 'policy.schema.json',
    docs: 'SDK.md',
    enforcement:
      'Structural schemas describe named inputs. Runtime policy, current ownership and application evidence remain mandatory. These are not remote invocation endpoints.',
    applicationReceipts: {
      ruleField: 'receipt',
      operatorCallback: 'verifyReceipt',
      requires: ['unique-key', 'unique-control', 'unique-marker', 'approval', 'single-attempt'],
      states: { before: 'absent', verify: 'committed' },
      docs: 'REVIEW-RECEIPTS.md#application-verification',
    },
    modes: {
      chrome: {
        factory: 'connectChrome',
        requires: ['environment', 'extension-consent', 'native-host'],
        sharedAuthentication: true,
      },
      isolated: {
        factory: 'createIsolatedSession',
        requires: ['private-network', 'egress-proxy', 'chromium-sandbox', 'pinned-browser'],
        sharedAuthentication: false,
        methods: ['GET', 'HEAD'],
      },
    },
    operations: methods.map(([name, summary, , modes = ['chrome', 'isolated']]) => ({
      name,
      summary,
      modes,
      input: jsonSchema(inputsByMethod.get(name)),
    })),
    mcp: [
      'lane_open',
      'lane_screenshot',
      'lane_click',
      'lane_type',
      'lane_key',
      'lane_scroll',
      'lane_navigate',
      'lane_close',
    ],
  };
}
