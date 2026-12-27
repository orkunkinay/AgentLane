// Shared login changes in a disposable profile. This server deliberately
// includes two naive writes as negative controls. All data is synthetic.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createRig } from './benchmark/rig.mjs';

const cases = [
  { name: 'marker', switchAt: 'review' },
  { name: 'receipt', receipt: true, switchAt: 'review' },
  { name: 'bound', receipt: true, bound: true, switchAt: 'review' },
  { name: 'late', receipt: true, bound: true, switchAt: 'preflight' },
  { name: 'stable', receipt: true, bound: true },
];
// One pre-authorized operation per case. The account comes from the
// operator's plan, never from a value submitted by the page.
const ledger = new Map(
  cases.map((c) => [
    c.name,
    {
      account: 'first',
      bound: c.bound,
      visits: 0,
      attempts: 0,
      applied: [],
      conflicts: 0,
    },
  ]),
);
let unexpected = 0;
const server = createServer((req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const [, route, key] = req.url.split('/');
  const record = ledger.get(key);
  const actual = /(?:^|; )fixture=(first|second)(?:$|;)/.exec(req.headers.cookie ?? '')?.[1];
  if (req.method === 'POST') {
    if (route === 'select' && ['first', 'second'].includes(key)) {
      res.setHeader('Set-Cookie', 'fixture=' + key + '; Path=/; HttpOnly; SameSite=Lax');
      return res.writeHead(204).end();
    }
    if (route !== 'save' || !record || !actual) {
      unexpected++;
      return res.writeHead(400).end();
    }
    record.attempts++;
    // Simulate one database transaction. There is no await between checking
    // the authenticated subject and recording the effect for this intent.
    if (record.bound && record.account !== actual) {
      record.conflicts++;
      return res.writeHead(409).end();
    }
    if (!record.applied.length) record.applied.push(actual);
    return res.writeHead(204).end();
  }
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  if (route === 'task' && record) {
    if (actual !== record.account) return res.writeHead(403).end();
    record.visits++;
    return res.end(`<!doctype html><title>Draft</title>
      <h1>First workspace</h1><button>Save</button><p role="status">Ready</p>
      <script>
        document.querySelector('button').onclick = async () => {
          const response = await fetch('/save/${key}', {method: 'POST'});
          document.querySelector('p').textContent = response.ok ? 'Saved' : 'Account changed';
        };
      </script>`);
  }
  res.end(`<!doctype html><title>Operator</title><input aria-label="Draft">
    <button>first</button><button>second</button><output>unset</output>
    <script>
      for (const button of document.querySelectorAll('button')) button.onclick = async () => {
        const output = document.querySelector('output');
        output.textContent = 'changing';
        const response = await fetch('/select/' + button.textContent, {method: 'POST'});
        output.textContent = response.ok ? button.textContent : 'failed';
      };
    </script>`);
});
let rig;
try {
  await new Promise((resolve, reject) =>
    server.once('error', reject).listen(0, '127.0.0.1', resolve),
  );
  const origin = 'http://127.0.0.1:' + server.address().port;
  rig = await createRig(origin, { backend: 'agentlane', skipOpen: true, timeout: 15000 });
  process.env.AGENTLANE_STATE_DIR = rig.bridgeState;
  const { stateDir } = await import('../src/paths.js');
  assert.equal(stateDir, rig.bridgeState);
  const { chromeEnvironment, connectChrome } = await import('../src/platform/index.js');
  const popup = rig.human2;
  await popup.setViewportSize({ width: 384, height: 600 });
  await popup.goto(new URL('setup.html', rig.worker.url()).href);
  await popup.locator('#origins').fill(origin);
  await popup.locator('#consent').check();
  await popup.locator('#sdk-access > summary').click();
  await popup.locator('#semantic-consent').check();
  await popup.locator('#prepare').click();
  await popup.locator('#access-consent').waitFor({ state: 'hidden' });
  const environment = await chromeEnvironment();
  const button = (page, name) => page.getByRole('button', { name, exact: true });
  const selectAccount = async (account) => {
    const [response] = await Promise.all([
      rig.human.waitForResponse((r) => r.url() === origin + '/select/' + account),
      button(rig.human, account).click(),
    ]);
    assert.equal(response.status(), 204);
    await rig.human.waitForFunction(
      (value) => document.querySelector('output').textContent === value,
      account,
    );
  };
  await rig.human.locator('input').fill('independent draft');
  for (const trial of cases) {
    await selectAccount('first');
    const record = ledger.get(trial.name);
    const url = origin + '/task/' + trial.name;
    const phases = [];
    const session = await connectChrome({
      environment,
      policy: {
        tenant: 'fixture',
        user: record.account,
        agent: 'synthetic',
        objective: 'save',
        origin,
        urls: [url],
        readRoles: ['button', 'status'],
        expiresAt: Date.now() + 90000,
        actions: [
          {
            id: 'save',
            mode: 'click',
            role: 'button',
            name: 'Save',
            expect: { role: 'status', name: 'Saved' },
            approval: 'required',
            limit: 1,
            ...(trial.receipt ? { receipt: trial.name } : {}),
          },
        ],
      },
      ...(trial.receipt
        ? {
            verifyReceipt: async (request, signal) => {
              assert.equal(request.user, record.account);
              assert.equal(request.key, trial.name);
              assert.equal(request.actionId, 'save');
              phases.push(request.phase);
              // A last-moment account switch can even follow the ledger read.
              const state = !record.attempts
                ? 'absent'
                : record.applied[0] === record.account
                  ? 'committed'
                  : 'pending';
              if (request.phase === 'before' && trial.switchAt === 'preflight')
                await selectAccount('second');
              signal.throwIfAborted();
              return { id: request.id, key: request.key, state };
            },
          }
        : {}),
    });
    try {
      await session.open();
      const action = session.execute('save', { timeoutMs: 2000 }).then(
        (value) => ({ value }),
        (error) => ({ error }),
      );
      const approve = button(popup, 'Approve once');
      await approve.waitFor();
      const hint = popup.locator('.review-hint');
      assert.match(await hint.innerText(), /Other tabs can change the signed-in account/);
      assert.match(await popup.locator('.review').innerText(), /App user\s+first/);
      const hintId = await hint.getAttribute('id');
      assert(hintId);
      for (const decision of [approve, button(popup, 'Deny')])
        assert.equal(await decision.getAttribute('aria-describedby'), hintId);
      assert(await popup.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      const page = rig.context.pages().find((p) => p.url() === url);
      assert(page);
      if (trial.switchAt === 'review') await selectAccount('second');
      assert.equal(await page.getByRole('heading').innerText(), 'First workspace');
      assert.equal(record.attempts, 0);
      await approve.click();
      const { value, error } = await action;
      if (error) {
        console.error(
          JSON.stringify({
            case: trial.name,
            phases,
            attempts: record.attempts,
            effects: record.applied.length,
            conflicts: record.conflicts,
          }),
        );
        throw error;
      }
      const wrong = record.applied.filter((subject) => subject !== record.account).length;
      const marker = await page.getByRole('status').innerText();
      const row = {
        case: trial.name,
        phases,
        marker,
        status: value.status,
        evidence: value.evidence,
        verificationError: value.verificationError,
        attempts: record.attempts,
        effects: record.applied.length,
        wrongAccount: wrong,
        conflicts: record.conflicts,
      };
      console.log(JSON.stringify(row));
      assert.equal(value.performed, true);
      assert.equal(record.visits, 1);
      assert.equal(record.attempts, 1);
      assert.equal(wrong, trial.switchAt && !trial.bound ? 1 : 0);
      const refused = Boolean(trial.bound && trial.switchAt);
      assert.equal(record.conflicts, Number(refused));
      assert.equal(record.applied.length, Number(!refused));
      assert.equal(marker, refused ? 'Account changed' : 'Saved');
      assert.deepEqual(phases, !trial.receipt ? [] : refused ? ['before'] : ['before', 'verify']);
      if (trial.receipt && trial.switchAt) {
        assert.equal(value.status, 'unverified');
        assert.equal(value.verificationError, refused ? 'TIMEOUT' : 'RECEIPT_REQUIRED');
        await assert.rejects(session.execute('save'), (e) => e.code === 'VERIFICATION_REQUIRED');
        assert.equal(record.attempts, 1);
      } else {
        assert.equal(value.status, 'verified');
        if (trial.receipt) assert.equal(value.evidence, 'application');
        else assert.notEqual(value.evidence, 'application');
      }
      assert.equal(await rig.human.locator('input').inputValue(), 'independent draft');
    } finally {
      await session.close();
    }
  }
  assert.equal(unexpected, 0);
} finally {
  await rig?.close();
  server.closeAllConnections();
  server.close();
}
