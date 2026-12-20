import {
  connectChrome,
  createIsolatedSession,
  openAI,
  anthropic,
  estimateCost,
  policyFor,
  type ActionRule,
  type BrowserSession,
  type Checkpoints,
  type ModelAdapter,
  type ModelGrant,
  type Policy,
} from 'agentlane/platform';

const origin = 'https://catalog.example';
const policy = {
  tenant: 'company',
  user: 'operator',
  agent: 'reader',
  objective: 'catalog',
  origin,
  urls: [origin + '/'],
  readRoles: ['heading', 'button'],
  expiresAt: Date.now() + 30000,
  actions: [{ id: 'inspect', role: 'button', name: 'Details', mode: 'click', approval: 'routine' }],
} as const satisfies Policy;
const checked = policyFor(policy);
checked.budgets.steps satisfies number;
// @ts-expect-error Each model must have an explicit list of authorized label roles.
const missingRoles: ModelGrant = { id: 'unspecified' };
const adapter: ModelAdapter = {
  id: 'example',
  async infer({ items, signal }) {
    signal.throwIfAborted();
    return {
      output: { choice: items[0]?.index ?? -1 },
      usage: { inputTokens: 10, outputTokens: 4, cachedInputTokens: 0 },
    };
  },
};
openAI({ model: 'operator-choice', apiKey: 'fixture' }) satisfies ModelAdapter;
anthropic({ model: 'operator-choice', apiKey: 'fixture' }) satisfies ModelAdapter;
estimateCost(
  { inputTokens: 3, outputTokens: 1, cachedInputTokens: 1 },
  {
    effectiveDate: '2026-12-19',
    currency: 'USD',
    inputPerMillion: 1,
    outputPerMillion: 3,
    cachedInputPerMillion: 0.5,
  },
).amount satisfies number;

async function approved(environment: string) {
  await using session = await connectChrome({
    policy,
    environment,
    onUsage(event) {
      event.pricing?.reasoning_tokens satisfies number | undefined;
      event.usage?.inputTokens satisfies number | undefined;
      // @ts-expect-error Billing receipts contain no privileged payload.
      event.instruction;
    },
  });
  await session.open();
  const snapshot = await session.inspect();
  const next = await session.inspect({ since: snapshot.cursor });
  if (next.kind === 'delta') next.removed satisfies string[];
  return session.execute('inspect', { expect: { role: 'heading', name: 'Catalog' } });
}
async function typed(session: BrowserSession) {
  const events = await session.collectRecords([
    { name: 'title', role: 'heading', type: 'string' },
    { name: 'cost', role: 'text', prefix: 'Price', type: 'number' },
  ]);
  events.extent satisfies 'viewport';
  for (const event of events.records) {
    event.title satisfies string;
    event.cost satisfies number;
    // @ts-expect-error Observed records are immutable.
    event.title = 'different';
  }
  // @ts-expect-error Non-heading fields require a unique prefix.
  await session.collectRecords([{ name: 'price', role: 'text', type: 'number' }]);
  const moved = await session.scroll('down');
  if (moved.performed) moved.status satisfies 'moved' | 'unchanged';
  // @ts-expect-error A document step has no arbitrary distance or OS coordinates.
  await session.scroll({ x: 10, y: 50 });
  const [proposal] = await session.observe('Show details');
  if (proposal) {
    await session.execute(proposal);
    // @ts-expect-error Observed action bindings cannot be edited.
    proposal.id = 'other';
    // @ts-expect-error A target reference is not an action proposal.
    await session.execute({ id: 'inspect' });
  }
  const result = await session.extract('Read event', {
    type: 'object',
    properties: {
      venue: { type: 'string' },
      titles: { type: 'array', items: { type: 'string' } },
      price: { type: 'integer' },
    },
    required: ['venue', 'titles', 'price'],
    additionalProperties: false,
  });
  result.price satisfies number;
  result.titles satisfies readonly string[];
  const fields = await session.collect([
    { name: 'title', role: 'heading', type: 'string' },
    { name: 'amount', role: 'cell', type: 'number', required: false },
  ]);
  fields.title satisfies string;
  fields.amount satisfies number | null;
  // @ts-expect-error Only requested fields are returned.
  fields.private;
  // @ts-expect-error A raw debugging operation is not a session operation.
  await session.send('Network.getCookies');
  // @ts-expect-error Explicit operator values cannot be overridden at execution.
  await session.execute('inspect', { value: 'override' });
  // @ts-expect-error Browser callbacks cannot self-authorize Chrome actions.
  await connectChrome({ policy, environment: 'test', approve: async () => true });
  // @ts-expect-error Registered links need their approved destination.
  const unbound: ActionRule = { id: 'x', mode: 'click', role: 'link', name: 'Unbound' };
  // @ts-expect-error Filling a button is outside the action vocabulary.
  const impossible: ActionRule = {
    id: 'wrong',
    mode: 'fill',
    role: 'button',
    name: 'Go',
    value: 'typed',
  };
}
async function isolated() {
  return createIsolatedSession({
    policy: { ...policy, models: [{ id: adapter.id, roles: ['button'] }] },
    models: [adapter],
    proxy: 'http://egress:8080',
    approve: async ({ id }) => ({ id, approved: false }),
  });
}
function retire(checkpoints: Checkpoints, id: string, attempt: string, evidenceSha256: string) {
  checkpoints.retention().identityLimit satisfies 65536;
  checkpoints.retire({ id, attempt, evidenceSha256 }).replayBlocked satisfies true;
  // @ts-expect-error An exact attempt and evidence digest are both required.
  checkpoints.retire({ id });
  checkpoints.compact().compacted satisfies true;
}
void [approved, typed, isolated, retire];
