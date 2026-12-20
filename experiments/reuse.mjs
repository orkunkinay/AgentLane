import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { writeFile, mkdir } from 'node:fs/promises';
import { launchFixture } from '../src/platform/isolated.js';
import { executionSession } from '../src/platform/session.js';
import { estimateCost } from '../src/platform/models.js';
const ledger = [];
let moved = false,
  changed = false;
const server = createServer(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (req.url.startsWith('/effect/') && req.method === 'POST') {
    const action = req.url.slice(8);
    if (!['Alpha', 'Beta', 'Submit'].includes(action)) return res.writeHead(400).end();
    ledger.push(action);
    return res.end('Ready');
  }
  res.setHeader('Content-Type', 'text/html');
  res.end(
    `<!doctype html><h1>Reuse fixture</h1>${changed ? '<p>New structure</p>' : ''}<div style="padding-top:${moved ? 140 : 0}px">${['Alpha', 'Beta', 'Submit'].map((name) => `<button onclick="fetch('/effect/${name}',{method:'POST'}).then(r=>r.text()).then(t=>document.querySelector('output').textContent=t)">${name}</button>`).join('')}</div><output role="status">Start</output>`,
  );
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const origin = `http://127.0.0.1:${server.address().port}`;
const report = {
  version: 1,
  recorded: new Date().toISOString(),
  scripted: true,
  providerCalls: 0,
  rows: [],
  ledger,
  success: false,
};
const rates = {
  inputPerMillion: 1,
  outputPerMillion: 2,
  cachedInputPerMillion: 0.25,
  currency: 'USD',
  effectiveDate: '2026-12-19',
};
let session;
try {
  for (const config of [
    { name: 'disabled', reuse: false },
    { name: 'enabled', reuse: true },
    { name: 'fresh-session', reuse: true },
    { name: 'other-tenant', reuse: true, tenant: 'other' },
    { name: 'visual', reuse: false, visual: true },
    { name: 'failed-call', reuse: false, invalid: true },
  ]) {
    const calls = [];
    const adapter = {
      id: 'scripted',
      async infer({ items, image }) {
        calls.push({
          semanticBytes: Buffer.byteLength(JSON.stringify(items)),
          imageBytes: image ? Buffer.from(image, 'base64').length : 0,
        });
        return {
          output: config.invalid
            ? { choice: 'invalid' }
            : { choice: items.find((i) => i.name === 'Alpha').index },
          usage: { inputTokens: 100, outputTokens: 10, cachedInputTokens: 0 },
        };
      },
    };
    const policy = {
      tenant: config.tenant ?? 'fixture',
      user: 'fixture',
      agent: 'reuse',
      objective: 'measure',
      readRoles: ['heading', 'text', 'button', 'status'],
      origin,
      urls: [origin + '/'],
      pixels: !!config.visual,
      models: [{ id: 'scripted', roles: ['button'], vision: !!config.visual }],
      actions: ['Alpha', 'Beta', 'Submit'].map((name) => ({
        id: name,
        mode: 'click',
        role: 'button',
        name,
        approval: 'routine',
        limit: 20,
        expect: { role: 'status', name: 'Ready' },
      })),
      expiresAt: Date.now() + 120000,
      budgets: { operations: 500, modelCalls: 30, tokens: 100000 },
    };
    session = executionSession({
      backend: await launchFixture({ origin }),
      policy,
      models: [adapter],
      approve: async (proposal) => ({ id: proposal.id, approved: true }),
      boundary: 'fixture',
    });
    await session.open(origin + '/');
    const start = performance.now();
    let verified = 0,
      failed = 0;
    const outcomes = [];
    const sequence =
      config.name === 'enabled'
        ? ['normal', 'normal', 'move', 'change', 'sensitive', 'sensitive']
        : config.invalid
          ? ['normal']
          : ['normal', 'normal', 'move'];
    for (const phase of sequence) {
      moved = phase === 'move';
      changed = phase === 'change';
      await session.navigate(origin + '/');
      const before = ledger.length;
      try {
        const receipt = await session.act(
          phase === 'sensitive' ? 'Submit' : 'Choose the first routine option',
          { reuse: config.reuse, visual: !!config.visual, retry: false, timeoutMs: 3000 },
        );
        assert.equal(receipt.status, 'verified');
        assert.equal(ledger.length, before + 1);
        assert.equal(ledger.at(-1), phase === 'sensitive' ? 'Submit' : 'Alpha');
        verified++;
        outcomes.push({ phase, reused: receipt.reused, verified: true });
        if (phase === 'sensitive') assert.equal(receipt.reused, false);
      } catch (error) {
        if (!config.invalid) throw error;
        failed++;
        assert.equal(ledger.length, before);
        outcomes.push({ phase, error: error.code ?? error.details?.code ?? error.name });
      }
    }
    const stats = session.stats();
    const usage = {
      inputTokens: calls.length * 100,
      outputTokens: calls.length * 10,
      cachedInputTokens: 0,
    };
    const estimate = estimateCost(usage, rates);
    report.rows.push({
      name: config.name,
      verified,
      failed,
      modelCalls: calls.length,
      cacheHits: stats.cacheHits,
      ms: performance.now() - start,
      outcomes,
      observations: calls,
      usage,
      estimate,
      costPerVerified: verified ? estimate.amount / verified : null,
    });
    await session.close();
    session = undefined;
  }
  const enabled = report.rows.find((r) => r.name === 'enabled');
  assert.deepEqual(
    enabled.outcomes.slice(0, 4).map((x) => x.reused),
    [false, true, true, false],
  );
  for (const name of ['fresh-session', 'other-tenant'])
    assert.equal(report.rows.find((r) => r.name === name).outcomes[0].reused, false);
  report.verified = report.rows.reduce((n, row) => n + row.verified, 0);
  report.failed = report.rows.reduce((n, row) => n + row.failed, 0);
  report.illustrativeRates = rates;
  report.totalEstimatedCost = report.rows.reduce((n, row) => n + row.estimate.amount, 0);
  report.estimatedCostPerVerifiedIncludingFailure = report.totalEstimatedCost / report.verified;
  report.harnessFailures = [
    'SESSION_NOT_OPEN before any effect',
    'APPROVAL_DENIED due to incorrect fixture callback shape after seven exact Alpha receipts',
  ];
  report.success = true;
} catch (error) {
  report.error = {
    name: error.name,
    code: error.code ?? error.details?.code,
    message: error.message,
  };
  process.exitCode = 1;
} finally {
  await session?.close();
  await new Promise((r) => server.close(r));
  await mkdir('docs/platform/results', { recursive: true });
  await writeFile('docs/platform/results/reuse.json', JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report, null, 2));
}
