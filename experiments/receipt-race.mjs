// Real popup decisions and two trusted application preflights racing on a
// synthetic ledger. No application-side deduplication hides duplicate POSTs.
// Importing this module starts no browser or server.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRig } from './benchmark/rig.mjs';
import { createReportOutput, gitText } from './report-output.mjs';

const owners = ['a', 'b'];
const groups = ['shared', 'distinct'];
const keyFor = (group, owner) =>
  group === 'shared' ? 'shared-receipt-key' : `distinct-${owner}-key`;
function barrier() {
  const gate = Promise.withResolvers();
  const arrived = new Set();
  return {
    async enter(owner, signal) {
      signal.throwIfAborted();
      assert(!arrived.has(owner), 'Each owner must preflight exactly once');
      arrived.add(owner);
      if (arrived.size === 2) gate.resolve();
      let timer, cancel;
      try {
        await Promise.race([
          gate.promise,
          new Promise((_, reject) => {
            cancel = () => reject(Error('Receipt preflight barrier cancelled'));
            signal.addEventListener('abort', cancel, { once: true });
            if (signal.aborted) cancel();
            timer = setTimeout(() => reject(Error('Both receipt preflights did not arrive')), 1800);
          }),
        ]);
        signal.throwIfAborted();
      } finally {
        clearTimeout(timer);
        signal.removeEventListener('abort', cancel);
      }
    },
  };
}
const safeResult = (value) =>
  Object.fromEntries(
    ['id', 'status', 'performed', 'verified', 'evidence', 'verificationError']
      .filter((key) => value[key] !== undefined)
      .map((key) => [key, value[key]]),
  );
const safeError = (error) => ({
  code: error.code ?? error.details?.code ?? error.name,
  mayHaveExecuted: error.details?.mayHaveExecuted ?? error.mayHaveExecuted ?? null,
});
function assess(row, effects) {
  assert.equal(row.reviewedOwners.length, 2, 'Both popup decisions must complete');
  assert.equal(row.before.length, 2, 'Both application preflights must arrive');
  assert(row.before.every((item) => item.observed === 'absent' && item.returnedAbsent));
  const verified = row.outcomes.filter((item) => item.result?.status === 'verified');
  assert(verified.every((item) => row.visibleMarkers.includes(item.owner)));
  assert(
    verified.every(
      (item) =>
        item.result.verified === true &&
        item.result.performed === true &&
        item.result.evidence === 'application',
    ),
  );
  if (row.group === 'distinct') {
    assert.equal(verified.length, 2, 'Distinct receipt keys must both verify');
    assert.deepEqual(effects, { a: 1, b: 1 });
  } else {
    assert.equal(effects.a + effects.b, 1, 'One shared receipt must produce exactly one POST');
    assert.equal(verified.length, 1, 'One shared receipt must have one verified winner');
    const rejected = row.outcomes.filter((item) => item.error);
    assert.equal(rejected.length, 1);
    assert.equal(rejected[0].error.code, 'RECEIPT_CONFLICT');
    assert.equal(rejected[0].error.mayHaveExecuted, false);
    assert.equal(effects[verified[0].owner], 1);
    assert.equal(effects[rejected[0].owner], 0);
  }
}

export async function runReceiptRace() {
  const output = createReportOutput('receipt-race');
  const report = {
    format: 1,
    revision: gitText(['rev-parse', 'HEAD']),
    recorded: new Date().toISOString(),
    success: false,
    realModelCalls: 0,
    physicalInput: 'not measured',
    cohorts: [],
    limits: {
      reviewWaitMs: 4000,
      decisionMs: 1000,
      preflightBarrierMs: 1800,
      sdkReceiptTimeoutMs: 2500,
      sessionMs: 30000,
    },
  };
  const effects = Object.fromEntries(groups.map((group) => [group, { a: 0, b: 0 }]));
  const committed = new Set();
  let unexpectedPosts = 0;
  const server = createServer((req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const parts = req.url.split('/');
    if (req.method === 'POST') {
      const [, kind, group, owner] = parts;
      if (
        kind !== 'effect' ||
        parts.length !== 4 ||
        !groups.includes(group) ||
        !owners.includes(owner)
      ) {
        unexpectedPosts++;
        return res.writeHead(404).end();
      }
      effects[group][owner]++;
      committed.add(keyFor(group, owner));
      return res.writeHead(204).end();
    }
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    const [, group, owner] = parts;
    if (parts.length !== 3 || !groups.includes(group) || !owners.includes(owner))
      return res.end('<title>Synthetic human work</title><input aria-label="Draft">');
    res.end(`<!doctype html><title>Receipt race ${group} ${owner}</title>
      <button type="button">Record ${owner.toUpperCase()}</button><p role="status">Ready</p>
      <script>document.querySelector('button').onclick=async()=>{
        const response=await fetch('/effect/${group}/${owner}',{method:'POST'});
        if(response.ok)document.querySelector('[role=status]').textContent='Recorded ${owner.toUpperCase()}';
      };</script>`);
  });
  let rig, failure;
  output.write(report);
  try {
    await new Promise((done, reject) => server.once('error', reject).listen(0, '127.0.0.1', done));
    const origin = 'http://127.0.0.1:' + server.address().port;
    rig = await createRig(origin, { backend: 'agentlane', skipOpen: true, timeout: 15000 });
    report.browser = rig.metadata.browserVersion.product;
    process.env.AGENTLANE_STATE_DIR = rig.bridgeState;
    const { stateDir } = await import('../src/paths.js');
    assert.equal(stateDir, rig.bridgeState);
    const { connectChrome, chromeEnvironment } = await import('../src/platform/index.js');
    const popup = rig.human2;
    await popup.goto(new URL('setup.html', rig.worker.url()).href);
    await popup.locator('#origins').fill(origin);
    await popup.locator('#consent').check();
    await popup.locator('#sdk-access > summary').click();
    await popup.locator('#semantic-consent').check();
    await popup.locator('#prepare').click();
    await popup.locator('#access-consent').waitFor({ state: 'hidden' });
    await rig.human.locator('input').fill('synthetic receipt race draft');
    const environment = await chromeEnvironment();
    for (const group of groups) {
      const row = {
        group,
        status: 'started',
        before: [],
        verify: [],
        visibleMarkers: [],
        stage: 'opening',
        reviewedOwners: [],
        outcomes: [],
      };
      report.cohorts.push(row);
      output.write(report);
      const gate = barrier(),
        sessions = [],
        controllers = [],
        operations = [];
      const started = performance.now();
      try {
        for (const owner of owners) {
          const controller = new AbortController();
          controllers.push(controller);
          const agent = `race-${group}-${owner}`;
          const ruleId = `${group}-${owner}-action`;
          const policy = {
            tenant: 'receipt-race',
            user: 'synthetic-operator',
            agent,
            objective: `${group}-${owner}-objective`,
            origin,
            urls: [origin + `/${group}/${owner}`],
            readRoles: ['button', 'status'],
            expiresAt: Date.now() + 60000,
            budgets: { ms: 30000 },
            actions: [
              {
                id: ruleId,
                mode: 'click',
                role: 'button',
                name: `Record ${owner.toUpperCase()}`,
                expect: { role: 'status', name: `Recorded ${owner.toUpperCase()}` },
                approval: 'required',
                limit: 1,
                receipt: keyFor(group, owner),
              },
            ],
          };
          const session = await connectChrome({
            environment,
            policy,
            signal: AbortSignal.any([controller.signal, AbortSignal.timeout(30000)]),
            verifyReceipt: async (request, signal) => {
              signal.throwIfAborted();
              for (const key of ['tenant', 'user', 'agent', 'objective', 'origin'])
                assert.equal(request[key], policy[key]);
              assert.equal(request.actionId, ruleId);
              assert.equal(request.key, keyFor(group, owner));
              assert(Number.isSafeInteger(request.expiresAt) && request.expiresAt > Date.now());
              if (request.phase === 'before') {
                const observed = committed.has(request.key) ? 'committed' : 'absent';
                const entry = {
                  owner,
                  observed,
                  arrivedMs: performance.now() - started,
                  returnedAbsent: false,
                };
                row.before.push(entry);
                assert.equal(observed, 'absent');
                await gate.enter(owner, signal);
                signal.throwIfAborted();
                entry.returnedAbsent = true;
                entry.releasedMs = performance.now() - started;
                return { id: request.id, key: request.key, state: 'absent' };
              }
              assert.equal(request.phase, 'verify');
              const state = committed.has(request.key) ? 'committed' : 'absent';
              row.verify.push({ owner, state });
              return { id: request.id, key: request.key, state };
            },
          });
          sessions.push({ owner, session, agent, ruleId, url: policy.urls[0] });
          await session.open();
        }
        // Pair inspection before execution. The SDK still captures its own fresh
        // action frame and uses the unmodified five-second frame preflight.
        row.stage = 'inspection';
        await Promise.all(sessions.map(({ session }) => session.inspect()));
        row.stage = 'reviews';
        for (const entry of sessions) {
          operations.push(
            entry.session.execute(entry.ruleId, { timeoutMs: 1000 }).then(
              (result) => ({ owner: entry.owner, result: safeResult(result) }),
              (error) => ({ owner: entry.owner, error: safeError(error) }),
            ),
          );
        }
        const buttons = sessions.map(({ agent }) =>
          popup
            .locator('.session-row')
            .filter({ hasText: agent })
            .getByRole('button', { name: 'Approve once', exact: true }),
        );
        await Promise.all(buttons.map((button) => button.waitFor({ timeout: 4000 })));
        // Both reviews are ready before the first decision. Serial popup clicks
        // avoid interleaved input on that one UI. The first preflight then waits
        // until the second approved owner has also observed application absence.
        for (const [index, button] of buttons.entries()) {
          await button.click({ timeout: 1000 });
          row.reviewedOwners.push(sessions[index].owner);
        }
        row.stage = 'awaiting-race';
        row.outcomes = await Promise.all(operations);
        row.stage = 'checking-markers';
        for (const entry of sessions) {
          const result = row.outcomes.find((item) => item.owner === entry.owner);
          const page = rig.context.pages().find((candidate) => candidate.url() === entry.url);
          assert(page, 'The exact owned fixture tab must survive the race');
          const status = page.getByRole('status');
          assert.equal(await status.isVisible(), true);
          if (result.result?.performed) {
            assert.equal(await status.innerText(), `Recorded ${entry.owner.toUpperCase()}`);
            row.visibleMarkers.push(entry.owner);
          } else assert.equal(await status.innerText(), 'Ready');
        }
        row.stage = 'assessment';
        row.effects = { ...effects[group] };
        assess(row, row.effects);
        row.status = 'passed';
        row.stage = 'complete';
      } catch (error) {
        row.failure = safeError(error);
        row.status = 'failed';
      } finally {
        for (const controller of controllers) controller.abort();
        if (operations.length) row.outcomes = await Promise.all(operations);
        for (const { session } of sessions) {
          try {
            await session.close();
          } catch (error) {
            row.cleanupFailure = safeError(error);
            row.status = 'failed';
          }
        }
        row.effects = { ...effects[group] };
        row.elapsedMs = performance.now() - started;
        output.write(report);
      }
    }
    assert.equal(await rig.human.locator('input').inputValue(), 'synthetic receipt race draft');
    report.syntheticDraftPreserved = true;
  } catch (error) {
    failure = safeError(error);
  } finally {
    try {
      await rig?.close();
    } catch (error) {
      failure ??= safeError(error);
    }
    server.closeAllConnections();
    if (server.listening) await new Promise((done) => server.close(done));
    // Recheck final application counts after every browser target has closed.
    // This catches an effect that arrived after an earlier client outcome.
    for (const row of report.cohorts) {
      row.effects = { ...effects[row.group] };
      try {
        assess(row, row.effects);
      } catch (error) {
        row.finalAssessment = safeError(error);
        row.status = 'failed';
      }
    }
    report.effects = effects;
    report.unexpectedPosts = unexpectedPosts;
    if (failure) report.failure = failure;
    report.success =
      !failure &&
      report.syntheticDraftPreserved === true &&
      unexpectedPosts === 0 &&
      report.cohorts.length === 2 &&
      report.cohorts.every((row) => row.status === 'passed');
    output.write(report);
  }
  console.log(JSON.stringify(report));
  if (!report.success) process.exitCode = 1;
  return report;
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href)
  await runReceiptRace();
