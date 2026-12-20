// Synthetic provider replies. This fixture deliberately makes the first output
// unusable. Both attempts must count, with no network or browser connection.
import { randomUUID, randomBytes } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { openAI, anthropic } from 'agentlane/platform';
import { executionSession } from '../../src/platform/session.js';

export function fixtureSession({ models, onUsage, onEvent, signal, budgets }) {
  const origin = 'https://synthetic.invalid';
  const state = {
    origin,
    revision: randomUUID(),
    items: [
      {
        ref: randomBytes(16).toString('hex'),
        name: 'Private fixture',
        role: 'button',
        enabled: true,
        x: 80,
        y: 60,
      },
    ],
    truncated: false,
  };
  return executionSession({
    boundary: 'test',
    policy: {
      tenant: 'fixture',
      user: 'fixture',
      agent: 'fixture',
      objective: 'fixture',
      readRoles: ['button'],
      origin,
      urls: [origin + '/'],
      expiresAt: Date.now() + 30000,
      actions: [{ id: 'details', mode: 'click', role: 'button', name: 'Private fixture' }],
      models: models.map(({ id }) => ({ id, roles: ['button'] })),
      budgets,
    },
    backend: {
      async open() {},
      async close() {},
      async read() {
        return state;
      },
    },
    models,
    onUsage,
    onEvent,
    signal,
  });
}

export async function trial() {
  const apiKey = 'TEST_KEY_NEVER_EXPORT';
  const first = openAI({ model: 'gpt-5-mini', apiKey });
  const second = anthropic({ model: 'claude-sonnet-4-5', apiKey });
  const replies = [
    {
      status: 'completed',
      service_tier: 'default',
      usage: {
        input_tokens: 20,
        input_tokens_details: { cached_tokens: 3 },
        output_tokens: 7,
        output_tokens_details: { reasoning_tokens: 2 },
        request: 'PRIVATE_BODY',
      },
      output: [{ type: 'message', content: [{ type: 'output_text', text: 'NOT_JSON' }] }],
    },
    {
      stop_reason: 'end_turn',
      usage: {
        input_tokens: 17,
        output_tokens: 5,
        cache_read_input_tokens: 3,
        cache_creation_input_tokens: 4,
        cache_creation: { ephemeral_5m_input_tokens: 1, ephemeral_1h_input_tokens: 3 },
        service_tier: 'standard',
      },
      content: [{ type: 'text', text: '{"choice":0}' }],
    },
  ];
  const events = [],
    usage = [];
  const session = fixtureSession({
    models: [first, second],
    onUsage: (r) => usage.push(r),
    onEvent: (e) => events.push(e),
  });
  const saved = globalThis.fetch;
  globalThis.fetch = async () => Response.json(replies.shift());
  try {
    await session.open();
    const proposals = await session.observe('Show details for PRIVATE_TASK', {
      model: first.id,
      fallback: second.id,
    });
    return { usage, events, stats: session.stats(), proposals: proposals.length };
  } finally {
    globalThis.fetch = saved;
    await session.close();
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const { usage } = await trial();
  for (const receipt of usage) console.log(JSON.stringify(receipt));
}
