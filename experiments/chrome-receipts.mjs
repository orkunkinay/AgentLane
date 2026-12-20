// Synthetic application receipts through the real Chrome extension and broker.
// Popup automation represents a fixture operator, never a real account approval.
// Importing this module starts no server or browser.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRig } from './benchmark/rig.mjs';
import { createReportOutput, gitText } from './report-output.mjs';

const marker = { role: 'status', name: 'Saved' };
const cases = ['committed', 'pending', 'denied', 'outstanding'];
const outcome = (value) =>
  Object.fromEntries(
    ['id', 'status', 'performed', 'verified', 'evidence', 'verificationError']
      .filter((key) => value[key] !== undefined)
      .map((key) => [key, value[key]]),
  );
async function matchingPage(rig, url, signal) {
  const deadline = performance.now() + 5000;
  while (performance.now() < deadline) {
    signal.throwIfAborted();
    const page = rig.context.pages().find((p) => p.url() === url);
    if (page) {
      await page.waitForLoadState('load', { timeout: 5000 });
      return page;
    }
    await new Promise((r) => setTimeout(r, 20));
  }
  throw Error('Synthetic receipt page did not load');
}

export async function runChromeReceipts() {
  const output = createReportOutput('chrome-receipts');
  const report = {
    format: 1,
    revision: gitText(['rev-parse', 'HEAD']),
    recorded: new Date().toISOString(),
    success: false,
    cases: [],
    realModelCalls: 0,
    physicalInput: 'not measured',
  };
  const ledger = Object.fromEntries(
    cases.map((name) => [
      name,
      {
        save: { effects: 0, state: name === 'outstanding' ? 'pending' : 'absent' },
        other: { effects: 0, state: 'absent' },
      },
    ]),
  );
  let unexpectedPosts = 0;
  const server = createServer((req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (req.method === 'POST') {
      const [, prefix, mode, action] = req.url.split('/');
      if (prefix !== 'effect' || !cases.includes(mode) || !['save', 'other'].includes(action)) {
        unexpectedPosts++;
        return res.writeHead(404).end();
      }
      const transaction = ledger[mode][action];
      transaction.effects++;
      transaction.state = mode === 'committed' ? 'committed' : 'pending';
      return res.writeHead(204).end();
    }
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    const mode = req.url.slice(1);
    if (!cases.includes(mode))
      return res.end('<title>Synthetic human work</title><input aria-label="Draft">');
    res.end(`<!doctype html><title>Synthetic application receipt</title>
      <button type="button" data-action="save">Save</button>
      <button type="button" data-action="other">Other</button>
      <p role="status">Ready</p><script>
        document.addEventListener('click', async ({target})=>{
          if (!target.matches('button[data-action]')) return;
          const response=await fetch('/effect/${mode}/'+target.dataset.action,{method:'POST'});
          if(response.ok) document.querySelector('[role=status]').textContent=
            target.dataset.action==='save'?'Saved':'Other saved';
        });
      </script>`);
  });
  let rig, session, controller, failure;
  output.write(report);
  try {
    await new Promise((done, reject) => server.once('error', reject).listen(0, '127.0.0.1', done));
    const origin = 'http://127.0.0.1:' + server.address().port;
    rig = await createRig(origin, { backend: 'agentlane', skipOpen: true, timeout: 15000 });
    report.browser = rig.metadata.browserVersion.product;
    process.env.AGENTLANE_STATE_DIR = rig.bridgeState;
    const { stateDir } = await import('../src/paths.js');
    assert.equal(stateDir, rig.bridgeState, 'Fixture must bind only its private bridge');
    const { connectChrome, chromeEnvironment } = await import('../src/platform/index.js');
    const popup = rig.human2;
    await popup.goto(new URL('setup.html', rig.worker.url()).href);
    await popup.locator('#origins').fill(origin);
    await popup.locator('#consent').check();
    await popup.locator('#sdk-access > summary').click();
    await popup.locator('#semantic-consent').check();
    await popup.locator('#prepare').click();
    await popup.locator('#access-consent').waitFor({ state: 'hidden' });
    await rig.human.locator('input').fill('synthetic receipt draft');
    const environment = await chromeEnvironment();
    for (const mode of cases) {
      controller = new AbortController();
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(45000)]);
      const row = { mode, status: 'started', receiptCalls: [], serverEffects: 0 };
      report.cases.push(row);
      output.write(report);
      const url = origin + '/' + mode;
      const policy = {
        tenant: 'synthetic',
        user: 'operator',
        agent: 'receipt-fixture',
        objective: mode,
        origin,
        urls: [url],
        readRoles: ['button', 'status'],
        expiresAt: Date.now() + 90000,
        budgets: { ms: 45000 },
        actions: [
          {
            id: 'save',
            mode: 'click',
            role: 'button',
            name: 'Save',
            expect: marker,
            receipt: 'receipt-' + mode,
            approval: 'required',
            limit: 1,
          },
          {
            id: 'other',
            mode: 'click',
            role: 'button',
            name: 'Other',
            expect: { role: 'status', name: 'Other saved' },
            receipt: 'other-receipt-' + mode,
            approval: 'required',
            limit: 1,
          },
        ],
      };
      let page;
      session = await connectChrome({
        environment,
        policy,
        signal,
        verifyReceipt: async (request, receiptSignal) => {
          signal.throwIfAborted();
          assert(receiptSignal && typeof receiptSignal.throwIfAborted === 'function');
          receiptSignal.throwIfAborted();
          for (const key of ['tenant', 'user', 'agent', 'objective', 'origin'])
            assert.equal(request[key], policy[key]);
          assert.equal(request.actionId, 'save');
          assert.equal(typeof request.id, 'string');
          assert(request.id.length > 0);
          assert.equal(request.key, 'receipt-' + mode);
          assert(Number.isSafeInteger(request.expiresAt) && request.expiresAt > Date.now());
          assert(['before', 'verify'].includes(request.phase));
          const transaction = ledger[mode].save;
          if (request.phase === 'before') {
            // The trusted popup decision must precede the independent check,
            // which must precede every website effect.
            const reviewed = await rig.worker.evaluate(() =>
              [...globalThis.benchLane.sessions.values()].some(
                (owner) => owner.review?.state === 'approved',
              ),
            );
            assert.equal(reviewed, true, 'Receipt preflight must follow the real popup approval');
            assert.equal(transaction.effects, 0);
          } else {
            assert.equal(await page.getByRole('status').innerText(), 'Saved');
            assert.equal(await page.getByRole('status').isVisible(), true);
            assert.equal(transaction.effects, 1);
          }
          row.receiptCalls.push({ phase: request.phase, state: transaction.state });
          receiptSignal.throwIfAborted();
          return { id: request.id, key: request.key, state: transaction.state };
        },
      });
      try {
        await session.open();
        page = await matchingPage(rig, url, signal);
        const executing = session.execute('save', { timeoutMs: 1000 });
        // Attach rejection handling before driving the controlled popup.
        const settled = executing.then(
          (value) => ({ value }),
          (error) => ({ error }),
        );
        const decision = popup.getByRole('button', {
          name: mode === 'denied' ? 'Deny' : 'Approve once',
          exact: true,
        });
        await decision.waitFor({ timeout: 10000 });
        await decision.click({ timeout: 5000 });
        const result = await settled;
        if (mode === 'denied') {
          assert(result.error, 'A denied review cannot dispatch');
          assert.equal(result.error.code ?? result.error.details?.code, 'APPROVAL_DENIED');
          assert.equal(ledger[mode].save.effects, 0);
          assert.equal(row.receiptCalls.length, 0);
          row.refusal = 'APPROVAL_DENIED';
        } else if (mode === 'outstanding') {
          assert(result.error, 'Outstanding application work cannot authorize another input');
          assert.equal(result.error.code ?? result.error.details?.code, 'RECEIPT_REQUIRED');
          assert.equal(ledger[mode].save.effects, 0);
          assert(row.receiptCalls.some((r) => r.phase === 'before' && r.state === 'pending'));
          assert(!row.receiptCalls.some((r) => r.phase === 'verify'));
          row.refusal = 'RECEIPT_REQUIRED';
        } else {
          if (result.error) throw result.error;
          row.result = outcome(result.value);
          assert.equal(result.value.id, 'save');
          assert.equal(result.value.performed, true);
          assert.equal(ledger[mode].save.effects, 1);
          assert(row.receiptCalls.some((r) => r.phase === 'before' && r.state === 'absent'));
          assert(row.receiptCalls.some((r) => r.phase === 'verify'));
          if (mode === 'committed') {
            assert.equal(result.value.status, 'verified');
            assert.equal(result.value.verified, true);
            assert.equal(result.value.evidence, 'application');
          } else {
            assert.equal(result.value.status, 'unverified');
            assert.equal(result.value.verified, false);
            assert.equal(result.value.verificationError, 'RECEIPT_REQUIRED');
            await session.inspect();
            // The second rule has its own unused limit. This cannot pass merely
            // because the first action exhausted its one permitted execution.
            await assert.rejects(session.execute('other'), (error) => {
              assert.equal(error.code ?? error.details?.code, 'VERIFICATION_REQUIRED');
              return true;
            });
            assert.equal(ledger[mode].other.effects, 0);
            assert.equal(ledger[mode].save.effects, 1);
            row.mutationBlockedAfterInspect = true;
            ledger[mode].save.state = 'committed';
            assert.equal(await session.waitFor(marker, 0), true);
            assert(row.receiptCalls.some((r) => r.phase === 'verify' && r.state === 'committed'));
            assert.equal(ledger[mode].save.effects, 1);
            row.reconciledWithoutReplay = true;
          }
        }
        row.serverEffects = ledger[mode].save.effects;
        row.otherEffects = ledger[mode].other.effects;
        row.status = 'passed';
      } finally {
        controller.abort();
        await session.close();
        session = undefined;
        output.write(report);
      }
    }
    assert.equal(unexpectedPosts, 0);
    assert.equal(await rig.human.locator('input').inputValue(), 'synthetic receipt draft');
    report.syntheticDraftPreserved = true;
    report.success = true;
  } catch (error) {
    failure = error;
  } finally {
    controller?.abort();
    for (const cleanup of [() => session?.close(), () => rig?.close()]) {
      try {
        await cleanup();
      } catch (error) {
        failure ??= error;
      }
    }
    server.closeAllConnections();
    if (server.listening) await new Promise((done) => server.close(done));
    report.effects = Object.fromEntries(
      cases.map((mode) => [
        mode,
        {
          save: ledger[mode].save.effects,
          other: ledger[mode].other.effects,
        },
      ]),
    );
    report.unexpectedPosts = unexpectedPosts;
    if (failure) {
      report.success = false;
      report.failure = failure.code ?? failure.details?.code ?? failure.name;
    }
    output.write(report);
  }
  if (failure) throw failure;
  console.log(JSON.stringify(report));
  return report;
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href)
  await runChromeReceipts();
