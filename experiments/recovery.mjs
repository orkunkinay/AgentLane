// Real MCP/native/Chrome recovery and committed-side-effect fault injection.
import { createServer } from 'node:http';
import { dirname, resolve, join } from 'node:path';
import { mkdir, writeFile, readFile, rename } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createRig } from './benchmark/rig.mjs';
import { createSessionKey } from '../src/session-key.js';
let effects = 0;
const kinds = ['message', 'record', 'order', 'form', 'delete'];
const effectsByKind = Object.fromEntries(kinds.map((kind) => [kind, 0]));
let delayForm = false,
  releaseCommit;
const html = `<!doctype html><style>input{position:absolute;left:40px;top:60px;width:400px;height:40px}button{position:absolute;top:140px;width:180px;height:50px}</style><input>${kinds.map((kind, i) => `<button style="left:${40 + 200 * i}px" onclick="fetch('/commit?kind=${kind}',{method:'POST'}).then(()=>this.textContent='Saved')">${kind}</button>`).join('')}`;
const server = createServer(async (req, res) => {
  if (req.url.startsWith('/commit?kind=')) {
    const kind = new URL(req.url, 'http://fixture.test').searchParams.get('kind');
    if (kind === 'form' && delayForm)
      await new Promise((resolve) => {
        releaseCommit = resolve;
      });
    assert(kinds.includes(kind));
    effects++;
    effectsByKind[kind]++;
  }
  res.setHeader('Content-Type', 'text/html');
  res.end(html);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const origin = `http://127.0.0.1:${server.address().port}`;
let rig, client;
const results = {};
const restartWithDeferredReceipt = process.argv.includes('--restart-with-deferred-receipt');
const journalContention =
  restartWithDeferredReceipt || process.argv.includes('--journal-contention');
const persistentJournalFault = process.argv.includes('--persistent-journal-fault');
const persistentCloseFault =
  persistentJournalFault || process.argv.includes('--persistent-close-fault');
try {
  rig = await createRig(origin, { backend: 'agentlane', timeout: 15000, headed: false });
  await rig.call('close');
  await rig.human2.goto(new URL('setup.html', rig.worker.url()).href);
  await rig.human2.locator('#origins').fill(origin);
  await rig.human2.locator('#consent').check();
  await rig.human2.locator('#prepare').click();
  await rig.human2.getByRole('button', { name: 'Websites saved', exact: true }).waitFor();
  await rig.human2.goto(origin + '/human-two');
  const key = join(rig.bridgeState, 'recovery-client.json');
  await createSessionKey(key);
  const connect = async () => {
    const c = new Client({ name: 'recovery', version: '1' });
    await c.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [resolve('src/mcp.js')],
        env: { ...process.env, AGENTLANE_STATE_DIR: rig.bridgeState, AGENTLANE_SESSION_FILE: key },
      }),
    );
    return c;
  };
  const raw = (c, op, args = {}) =>
    c.callTool({ name: 'lane_' + op, arguments: args }, undefined, { timeout: 15000 });
  const call = async (op, args = {}) => {
    const r = await raw(client, op, args);
    assert(!r.isError, r.content[0].text);
    return JSON.parse(r.content[op === 'screenshot' ? 1 : 0].text);
  };
  const wait = async (predicate) => {
    for (let i = 0; i < 100; i++) {
      if (await predicate()) return;
      await new Promise((r) => setTimeout(r, 20));
    }
    throw Error('Lifecycle event not observed within bound');
  };
  const restartHost = async () => {
    const pid = Number((await readFile(rig.nativePidFile, 'utf8')).trim());
    assert(Number.isInteger(pid) && pid > 0);
    process.kill(pid, 'SIGTERM');
    await wait(() => rig.worker.evaluate(() => globalThis.benchBridge() === 'disconnected'));
  };
  const holdClickAcknowledgement = () =>
    rig.worker.evaluate(() => {
      const lane = globalThis.benchLane;
      const original = lane.run.bind(lane);
      globalThis.benchAckReady = false;
      lane.run = async (m) => {
        const result = await original(m);
        if (m.op === 'click') {
          lane.run = original;
          globalThis.benchAckReady = true;
          await new Promise((resolve) => {
            globalThis.benchReleaseAck = resolve;
          });
        }
        return result;
      };
    });
  client = await connect();
  if (persistentJournalFault) {
    const journal = new DatabaseSync(join(rig.bridgeState, 'operations.sqlite'));
    try {
      const active = journal.prepare(
        "SELECT COUNT(*) AS count FROM operations WHERE op='open' AND state='RUNNING'",
      );
      const before = active.get().count;
      journal.exec(`CREATE TRIGGER fixture_open_failure BEFORE UPDATE OF opened ON sessions
        WHEN NEW.opened=1 BEGIN SELECT RAISE(ABORT, 'Fixture could not mark open'); END;`);
      const refused = await raw(client, 'open', { url: origin + '/agent' });
      assert(refused.isError);
      assert.equal(refused.structuredContent.code, 'BROWSER_JOURNAL_UNAVAILABLE');
      assert.equal(refused.structuredContent.mayHaveExecuted, false);
      assert.equal(refused.structuredContent.retrySafe, true);
      assert(!refused.content[0].text.includes('Fixture could not mark open'));
      assert.equal(await rig.worker.evaluate(() => globalThis.benchLane.sessions.size), 0);
      assert.equal(active.get().count, before, 'Pre-dispatch refusal stranded an active receipt');
      journal.exec('DROP TRIGGER fixture_open_failure');
      results.persistentOpenFailure = { tabCreated: false, strandedReceipts: 0 };
    } finally {
      journal.close();
    }
  }
  await call('open', { url: origin + '/agent' });
  let shot = await call('screenshot');
  await call('click', { frame: shot.frame, x: 130, y: 80 });
  shot = await call('screenshot');
  await call('type', { frame: shot.frame, text: 'preserved logical session' });
  const tabId = await rig.worker.evaluate(
    () => [...globalThis.benchLane.sessions.values()][0].tabId,
  );
  const mcpRecoveryStart = performance.now();
  await client.close();
  client = null;
  await wait(() =>
    rig.worker.evaluate(() => [...globalThis.benchLane.sessions.values()][0]?.suspended),
  );
  client = await connect();
  const recovered = await call('open', { url: origin + '/must-not-navigate' });
  assert(recovered.recovered);
  assert.equal(recovered.opened, false);
  assert.equal(
    await rig.worker.evaluate(() => [...globalThis.benchLane.sessions.values()][0].tabId),
    tabId,
  );
  const page = rig.context.pages().find((p) => p.url() === origin + '/agent');
  assert(page);
  assert.equal(await page.locator('input').inputValue(), 'preserved logical session');
  results.mcpRestartPreservedExactTab = true;
  results.mcpRecoveryMs = performance.now() - mcpRecoveryStart;
  const contender = await connect();
  try {
    const conflict = await raw(contender, 'open', { url: origin + '/agent' });
    assert(conflict.isError);
    assert.equal(conflict.structuredContent.code, 'SESSION_IN_USE');
    results.competingLeaseRejected = true;
  } finally {
    await contender.close();
  }
  const nativeRecoveryStart = performance.now();
  await restartHost();
  await call('open', { url: origin + '/must-not-navigate' });
  assert.equal(await page.locator('input').inputValue(), 'preserved logical session');
  results.nativeRestartPreservedExactTab = true;
  results.nativeRestartRecoveredWithoutSetup = true;
  results.nativeRecoveryMs = performance.now() - nativeRecoveryStart;
  // Drop the response only after the real input sequence has finished. The server
  // effect may already be committed, so reconnect must never repeat the click.
  for (const [index, kind] of kinds.entries()) {
    delayForm = kind === 'form';
    releaseCommit = null;
    await holdClickAcknowledgement();
    shot = await call('screenshot');
    const pendingClick = raw(client, 'click', { frame: shot.frame, x: 120 + 200 * index, y: 160 });
    await wait(() => rig.worker.evaluate(() => globalThis.benchAckReady));
    if (delayForm) {
      await wait(async () => Boolean(releaseCommit));
      assert.equal(effects, index);
    } else await wait(async () => effects === index + 1);
    await restartHost();
    const lost = await pendingClick;
    if (delayForm) releaseCommit();
    await rig.worker.evaluate(() => globalThis.benchReleaseAck());
    assert(lost.isError);
    assert(lost.structuredContent.mayHaveExecuted);
    assert.equal(lost.structuredContent.operationIdSource, 'journal');
    await wait(async () => effects === index + 1);
    await call('open', { url: origin + '/must-not-navigate' });
    const stale = await raw(client, 'click', { frame: shot.frame, x: 120 + 200 * index, y: 160 });
    assert(stale.isError);
    assert.equal(effects, index + 1);
  }
  assert(kinds.every((kind) => effectsByKind[kind] === 1));
  results.committedEffectNotReplayed = true;
  results.fiveMutationKindsExactlyOnceInFixture = true;
  results.lossBeforeServerCommit = true;
  if (journalContention) {
    await holdClickAcknowledgement();
    shot = await call('screenshot');
    const pendingClick = raw(client, 'click', { frame: shot.frame, x: 320, y: 160 });
    await wait(() => rig.worker.evaluate(() => globalThis.benchAckReady));
    await wait(() => effectsByKind.record === 2);
    const journal = new DatabaseSync(join(rig.bridgeState, 'operations.sqlite'));
    try {
      journal.exec('BEGIN IMMEDIATE');
      const acknowledgementAt = performance.now();
      await rig.worker.evaluate(() => globalThis.benchReleaseAck());
      const result = await pendingClick;
      const acknowledgementMs = performance.now() - acknowledgementAt;
      assert.equal(result.structuredContent.code, 'OPERATION_OUTCOME_UNKNOWN');
      assert.equal(result.structuredContent.retrySafe, false);
      assert.equal(result.structuredContent.mayHaveExecuted, true);
      assert.equal(result.structuredContent.operationIdSource, 'journal');
      const { operationId } = result.structuredContent;
      assert.match(operationId ?? '', /^[\da-f-]{36}$/i, 'Caller needs the journal receipt ID');
      const state = journal.prepare('SELECT state FROM operations WHERE id=?');
      assert.equal(state.get(operationId)?.state, 'RUNNING');
      const status = await call('open', { action: 'status' });
      assert.equal(status.coordination.journal, false);
      const blocked = await raw(client, 'screenshot');
      assert.equal(blocked.structuredContent.code, 'BROWSER_JOURNAL_UNAVAILABLE');
      assert.equal(blocked.structuredContent.mayHaveExecuted, false);
      assert.equal(state.get(operationId)?.state, 'RUNNING');
      if (restartWithDeferredReceipt) {
        await restartHost();
        assert.equal(state.get(operationId)?.state, 'RUNNING');
      }
      journal.exec('ROLLBACK');

      const unlockedAt = performance.now();
      if (restartWithDeferredReceipt) {
        await call('open', { action: 'resume' });
        assert.equal(
          await rig.worker.evaluate(() => [...globalThis.benchLane.sessions.values()][0].tabId),
          tabId,
        );
        const stale = await raw(client, 'click', { frame: shot.frame, x: 320, y: 160 });
        assert.equal(stale.structuredContent?.code, 'OBSERVATION_REQUIRED');
      }
      await call('open', { action: 'status' });
      const nextStatusMs = performance.now() - unlockedAt;
      assert.equal(state.get(operationId)?.state, 'OUTCOME_UNKNOWN');
      await call('screenshot');
      assert.equal(effectsByKind.record, 2);
      results.journalContention = {
        acknowledgementMs,
        nextStatusMs,
        effectsDuringFault: effectsByKind.record - 1,
        receiptLookup: 'OUTCOME_UNKNOWN',
        ...(restartWithDeferredReceipt ? { nativeRestartPreservedExactTab: true } : {}),
      };
    } finally {
      journal.close();
    }
  }
  // Verify the manual fallback after automatic attempts fail with an owned tab.
  const manifest = join(
    dirname(rig.bridgeState),
    'NativeMessagingHosts/org.agentlane.browser.json',
  );
  await rename(manifest, manifest + '.disabled');
  try {
    await restartHost();
    const offline = await raw(client, 'open', { url: origin + '/must-not-navigate' });
    assert.equal(offline.structuredContent.code, 'BROWSER_CONNECTION_LOST');
    assert.equal(offline.structuredContent.humanActionRequired, true);
  } finally {
    await rename(manifest + '.disabled', manifest);
  }
  await rig.human2.goto(new URL('setup.html', rig.worker.url()).href);
  await rig.human2.getByRole('button', { name: 'Connect browser', exact: true }).click();
  await call('open', { url: origin + '/must-not-navigate' });
  assert.equal(await page.locator('input').inputValue(), 'preserved logical session');
  results.manualFallbackPreservedExactTab = true;
  // Simulate lost worker capability memory. Do not adopt the still-live tab.
  await rig.worker.evaluate(() => globalThis.benchLane.sessions.clear());
  await client.close();
  client = await connect();
  const missing = await raw(client, 'open', { url: origin + '/agent' });
  assert(missing.isError);
  assert.equal(missing.structuredContent.code, 'SESSION_RECOVERY_FAILED');
  assert(await rig.worker.evaluate((id) => chrome.tabs.get(id).then(() => true), tabId));
  assert((await call('close')).sessionReset);
  await call('open', { url: origin + '/agent' });
  if (persistentCloseFault) {
    const journal = new DatabaseSync(join(rig.bridgeState, 'operations.sqlite'));
    const pid = await readFile(rig.nativePidFile, 'utf8');
    try {
      journal.exec(`CREATE TRIGGER fixture_close_failure BEFORE UPDATE OF opened ON sessions
        WHEN NEW.opened=0 BEGIN SELECT RAISE(ABORT, 'Fixture could not mark close'); END;`);
      const uncertainClose = await raw(client, 'close');
      assert.equal(uncertainClose.structuredContent.code, 'OPERATION_OUTCOME_UNKNOWN');
      assert.equal(uncertainClose.structuredContent.operationIdSource, 'journal');
      assert.equal(uncertainClose.structuredContent.retrySafe, false);
      await wait(() => rig.worker.evaluate(() => globalThis.benchLane.sessions.size === 0));
      journal.exec('DROP TRIGGER fixture_close_failure');
      await call('open', { action: 'status' });
      assert.equal(await readFile(rig.nativePidFile, 'utf8'), pid);
      const receipt = journal
        .prepare('SELECT state FROM operations WHERE id=?')
        .get(uncertainClose.structuredContent.operationId);
      assert.equal(receipt?.state, 'OUTCOME_UNKNOWN');
      results.persistentCloseFailure = {
        tabClosed: true,
        brokerSurvived: true,
        receipt: receipt.state,
      };
    } finally {
      journal.close();
    }
  } else await call('close');
  results.lostRegistryFailsClosed = true;
  await mkdir('artifacts/reliability', { recursive: true });
  await writeFile(
    'artifacts/reliability/recovery.json',
    JSON.stringify(
      {
        browser: rig.metadata.browserVersion,
        results,
        effects,
        effectsByKind,
        faultTiming:
          'form before server commit; message/record/order/delete after server commit; all before client acknowledgement',
        workerRestart: 'capability-memory-loss simulation only',
        physicalIsolation: 'not measured',
      },
      null,
      2,
    ) + '\n',
  );
  console.log(JSON.stringify(results, null, 2));
} finally {
  await client?.close();
  await rig?.close();
  await new Promise((r) => server.close(r));
}
