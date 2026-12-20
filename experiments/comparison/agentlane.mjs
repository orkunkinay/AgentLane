import assert from 'node:assert/strict';
import { writeFile, mkdir } from 'node:fs/promises';
import { startFixture } from './fixture.mjs';
import { launchFixture } from '../../src/platform/isolated.js';
import { executionSession } from '../../src/platform/session.js';

const fixture = await startFixture();
const { origin } = fixture;
const urls = [0, 1].map((moved) => origin + '/?moved=' + moved);
const report = {
  version: '0.2.0',
  node: process.version,
  inference: 'scripted fixture callback, no real model',
  operator: 'scripted confirmation of the one exact fixture rule',
  success: false,
  trials: [],
};
const model = {
  id: 'fixture',
  async infer({ items, task }) {
    let output;
    if (task === 'extract') {
      assert(items.some((i) => i.role === 'heading' && i.name === 'Synthetic catalog'));
      output = { heading: 'Synthetic catalog' };
    } else {
      const target = items.find((i) => i.role === 'button' && i.name === 'Submit');
      assert(target);
      output = { choice: target.index };
    }
    return { output, usage: { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0 } };
  },
};
const heading = {
  type: 'object',
  properties: { heading: { type: 'string' } },
  required: ['heading'],
  additionalProperties: false,
};
const policy = {
  tenant: 'test',
  user: 'owner',
  agent: 'sample',
  objective: 'fixture',
  readRoles: ['button', 'textbox', 'heading', 'status'],
  origin,
  urls,
  models: [{ id: 'fixture', roles: ['button', 'textbox', 'heading', 'status'] }],
  actions: [
    {
      id: 'name',
      name: 'Name',
      role: 'textbox',
      mode: 'fill',
      value: 'AgentLane fixture',
      approval: 'routine',
      limit: 6,
    },
    {
      id: 'submit',
      name: 'Submit',
      role: 'button',
      mode: 'click',
      limit: 6,
      expect: { role: 'status', name: 'Saved' },
    },
  ],
  expiresAt: Date.now() + 180000,
  budgets: { operations: 400, modelCalls: 30, tokens: 200000, steps: 12 },
};
const started = performance.now();
let backend, session;
try {
  backend = await launchFixture({ origin, useBundledChrome: true });
  session = executionSession({
    policy,
    backend,
    boundary: 'fixture',
    models: [model],
    approve: async (request) => {
      assert.equal(request.action.id, 'submit');
      assert.equal(request.origin, origin);
      return { id: request.id, approved: true };
    },
  });
  report.setupMs = performance.now() - started;
  await session.open(urls[0]);
  for (let trial = 0; trial < 6; trial++) {
    const start = performance.now();
    const mode = ['deterministic', 'act', 'observe-replay'][trial % 3];
    await session.navigate(urls[trial % 2]);
    assert((await session.execute('name')).performed);
    let receipt;
    if (mode === 'deterministic') receipt = await session.execute('submit');
    else if (mode === 'act') receipt = await session.act('Press the Submit button');
    else {
      const actions = await session.observe('Find Submit button');
      assert.equal(actions.length, 1);
      receipt = await session.execute(actions[0].id);
    }
    assert(receipt.performed && receipt.verified);
    const until = Date.now() + 3000;
    while (fixture.receipts.length < trial + 1 && Date.now() < until)
      await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(fixture.receipts.length, trial + 1);
    const result = await session.extract('Extract the heading', heading);
    assert.equal(result.heading, 'Synthetic catalog');
    report.trials.push({
      trial,
      mode,
      moved: trial % 2 === 1,
      ms: performance.now() - start,
      receipts: fixture.receipts.length,
      extraction: true,
    });
  }
  assert.equal(fixture.receipts.length, 6);
  report.success = true;
} catch (e) {
  report.failure = { code: e.code ?? 'BENCHMARK_FAILED', trial: report.trials.length };
  console.error(e);
  process.exitCode = 1;
} finally {
  const stats = session?.stats();
  report.modelCalls = stats?.inference.calls;
  report.approvals = stats?.reviewRequests;
  report.captures = stats?.captures;
  await (session ?? backend)?.close();
  await fixture.close();
  const { userCPUTime, systemCPUTime, maxRSS } = process.resourceUsage();
  report.driver = { cpuMs: (userCPUTime + systemCPUTime) / 1000, peakRssKiB: maxRSS };
  report.totalMs = performance.now() - started;
  await mkdir('artifacts/platform', { recursive: true });
  await writeFile('artifacts/platform/comparison-agentlane.json', JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
}
