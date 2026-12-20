// Run with npm run example:objective. This offline fixture adapter is scripted.
// The real browser, scoped grant, checkpoint store and server ledger are exercised.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connectChrome, openCheckpoints } from 'agentlane/platform';
import { withTestChrome } from './test-chrome.mjs';

const dates = { role: 'status', name: 'Dates ready' };
const goal = { role: 'status', name: 'Details ready' };
const instruction = 'Reveal the event schedule, then show the venue.';
const runId = 'listing-001';
const effects = [];
const events = [];
const usage = { inputTokens: 10, outputTokens: 4, cachedInputTokens: 0 }; // synthetic
const planner = {
  id: 'planner',
  async infer({ task, schema, items, signal }) {
    signal.throwIfAborted();
    assert.equal(task, 'agent');
    assert.deepEqual(
      items.map((item) => item.role),
      ['button'],
    );
    // Real planners may choose an eligible name or abstain with an empty string.
    const options = schema.properties.choice.enum.filter(Boolean);
    return { output: { choice: options.length === 1 ? options[0] : '' }, usage };
  },
};
const reader = {
  id: 'reader',
  async infer({ task, items, signal }) {
    signal.throwIfAborted();
    assert.equal(task, 'extract');
    assert.deepEqual(
      items.map((item) => item.role),
      ['text'],
    );
    return { output: { venue: items[0].name }, usage };
  },
};
function grant(origin) {
  return {
    tenant: 'demo',
    user: 'operator',
    agent: 'reader',
    objective: 'details',
    origin,
    urls: [origin + '/agent'],
    expiresAt: Date.now() + 60000,
    readRoles: ['button', 'status', 'listitem', 'text'],
    models: [
      { id: planner.id, roles: ['button', 'listitem'], choice: 'label' },
      { id: reader.id, roles: ['text'] },
    ],
    actions: [
      {
        id: 'dates',
        mode: 'click',
        role: 'button',
        name: 'Show dates',
        expect: dates,
        approval: 'routine',
      },
      {
        id: 'venue',
        mode: 'click',
        role: 'button',
        name: 'Show venue',
        when: dates,
        expect: goal,
        approval: 'routine',
      },
    ],
    budgets: {
      steps: 2,
      modelCalls: 3,
      operations: 60,
      tokens: 6000,
      outputTokens: 128,
      ms: 60000,
    },
  };
}
const schema = {
  type: 'object',
  properties: { venue: { type: 'string' } },
  required: ['venue'],
  additionalProperties: false,
};

// Over 96 unrelated labels precede the controls. A bounded second read
// drops optional context while retaining every action, condition and goal.
const page = `<!doctype html><style>
ul { display:grid;grid-template-columns:repeat(10,1fr);font:10px sans-serif;list-style:none }
</style>
<ul>${Array.from({ length: 120 }, (_, i) => '<li>Past ' + i + '</li>').join('')}</ul>
<button id="dates">Show dates</button><button id="venue" hidden>Show venue</button>
<output role="status" id="result"></output><p hidden>North Hall</p>
<script>
const dates = document.querySelector('#dates'), venue = document.querySelector('#venue');
const marker = document.querySelector('#result');
dates.onclick = async () => {
  if (!(await fetch('/dates', { method: 'POST' })).ok) return;
  dates.hidden = true;
  venue.hidden = false;
  marker.textContent = 'Dates ready';
};
venue.onclick = async () => {
  if (!(await fetch('/venue', { method: 'POST' })).ok) return;
  venue.hidden = true;
  document.querySelector('p').hidden = false;
  marker.textContent = 'Details ready';
};
</script>`;

await withTestChrome(
  page,
  async ({ environment, origin, human }) => {
    // Production supervisors keep a stable key outside the private database.
    const directory = await mkdtemp(join(tmpdir(), 'agentlane-example-'));
    const secret = randomBytes(32);
    try {
      for (const resumed of [false, true]) {
        const checkpoints = openCheckpoints({ directory, secret });
        let session;
        try {
          session = await connectChrome({
            environment,
            policy: grant(origin),
            checkpoints,
            models: [planner, reader],
            onEvent: ({ event }) => events.push(event),
          });
          await session.open();
          const receipt = await session.agent(instruction, { goal, runId, model: planner.id });
          assert.equal(receipt.status, 'verified');
          assert.equal(receipt.steps, 2);
          assert.deepEqual(effects, ['/dates', '/venue']);
          if (resumed) {
            // This proves an earlier completion, not the state of a fresh page.
            assert.equal(receipt.evidence, 'checkpoint');
            assert.equal(await session.waitFor(goal, 0), false);
            assert.equal(session.stats().steps, 0);
            assert.equal(session.stats().inference.calls, 0);
          } else {
            assert.equal(receipt.evidence, 'observation');
            const result = await session.extract('Read the visible venue.', schema, {
              model: reader.id,
            });
            assert.equal(result.venue, 'North Hall');
            assert.equal(session.stats().inference.calls, 3);
            assert.equal(events.filter((event) => event === 'observation.narrowed').length, 2);
          }
        } finally {
          try {
            await session?.close();
          } finally {
            checkpoints.close();
          }
        }
      }
      assert.equal(await human.locator('input').inputValue(), 'Draft');
      console.log(
        JSON.stringify({
          verifiedSteps: effects.length,
          scriptedCalls: 3,
          resumedCalls: 0,
          duplicateEffects: 0,
        }),
      );
    } finally {
      secret.fill(0);
      await rm(directory, { recursive: true, force: true });
    }
  },
  (path) => effects.push(path),
);
