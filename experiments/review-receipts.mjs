// Synthetic loopback application. Importing this file launches no browser/server.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { executionSession } from '../src/platform/session.js';
import { engineVersion } from '../src/platform/engine.js';
import { createReportOutput, gitText } from './report-output.mjs';

export function receiptPolicy(origin, mode) {
  if (!['marker', 'async'].includes(mode)) throw Error('Unknown receipt case');
  return {
    tenant: 'synthetic',
    user: 'operator',
    agent: 'receipt-fixture',
    objective: mode,
    origin,
    urls: [origin + '/' + mode],
    readRoles: ['button', 'status'],
    actions: [
      {
        id: 'save',
        role: 'button',
        name: 'Save',
        mode: 'click',
        when: { role: 'status', name: 'Ready' },
        expect: { role: 'status', name: 'Saved' },
      },
    ],
    expiresAt: Date.now() + 60000,
  };
}
export async function receiptFixture() {
  const ledger = { accepted: 0, updates: 0 };
  let release, accepted;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const acceptance = new Promise((resolve) => {
    accepted = resolve;
  });
  const server = createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (req.method === 'POST' && req.url === '/effect') {
      ledger.accepted++;
      accepted();
      await gate;
      // Models a transaction already accepted by this synthetic application.
      // Client cancellation does not roll it back.
      ledger.updates++;
      res.end('Committed');
      return;
    }
    if (req.method !== 'GET' || !['/marker', '/async'].includes(req.url)) {
      res.writeHead(404).end();
      return;
    }
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end(`<!doctype html><title>Synthetic receipt fixture</title>
      <button>Save</button><output role="status">Ready</output><script>
      document.querySelector('button').onclick=()=>{
        document.querySelector('output').textContent='Saved';
        ${req.url === '/async' ? "void fetch('/effect',{method:'POST'}).catch(()=>{});" : ''}
      };</script>`);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    origin: 'http://127.0.0.1:' + server.address().port,
    ledger,
    release,
    async waitAccepted() {
      let timer;
      try {
        await Promise.race([
          acceptance,
          new Promise((_, reject) => {
            timer = setTimeout(() => reject(Error('Synthetic effect not accepted')), 5000);
          }),
        ]);
      } finally {
        clearTimeout(timer);
      }
    },
    async close() {
      release();
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
export async function runReceipts() {
  const output = createReportOutput('review-receipts');
  const report = {
    version: 1,
    recorded: new Date().toISOString(),
    revision: gitText(['rev-parse', 'HEAD']),
    engine: engineVersion,
    success: false,
    cases: [],
    hostedModelCalls: 0,
    physicalIsolation: 'not measured',
    boundary: 'pinned isolated synthetic loopback fixture',
  };
  let fixture, session, backend;
  try {
    fixture = await receiptFixture();
    const { launchFixture } = await import('../src/platform/isolated.js');
    for (const mode of ['marker', 'async']) {
      report.currentMode = mode;
      const events = [];
      let reviews = 0;
      backend = await launchFixture({
        origin: fixture.origin,
        allowedPaths: ['/' + mode],
        stable: true,
      });
      session = executionSession({
        policy: receiptPolicy(fixture.origin, mode),
        backend,
        boundary: 'synthetic-review-receipts',
        onEvent: (e) => events.push(e.event),
        approve: async (request) => {
          reviews++;
          assert.equal(request.origin, fixture.origin);
          assert.equal(request.objective, mode);
          assert.equal(request.agent, 'receipt-fixture');
          assert.equal(request.user, 'operator');
          assert.equal(request.target.name, 'Save');
          assert.equal(request.target.role, 'button');
          assert.equal(request.action.mode, 'click');
          assert.equal(request.action.id, 'save');
          assert.equal(request.action.name, 'Save');
          assert.deepEqual(request.action.expect, { role: 'status', name: 'Saved' });
          assert.equal(fixture.ledger.updates, 0);
          return { id: request.id, approved: true };
        },
      });
      await session.open();
      const result = await session.execute('save');
      assert.equal(reviews, 1);
      assert.equal(result.verified, true);
      assert(events.includes('action.dispatched'));
      assert(events.includes('action.verified'));
      const entry = {
        mode,
        reviews,
        dispatched: true,
        uiVerified: true,
        ledgerBeforeRelease: { ...fixture.ledger },
      };
      report.cases.push(entry);
      assert.equal(fixture.ledger.updates, 0);
      if (mode === 'marker') {
        assert.equal(fixture.ledger.accepted, 0);
        await session.close();
      } else {
        await fixture.waitAccepted();
        entry.acceptedBeforeRevocation = fixture.ledger.accepted;
        await session.revoke();
        await assert.rejects(session.inspect(), (error) => error.code === 'GRANT_REVOKED');
        fixture.release();
        // Read only our in-process application ledger; no browser replay.
        const deadline = Date.now() + 5000;
        while (!fixture.ledger.updates && Date.now() < deadline)
          await new Promise((resolve) => setTimeout(resolve, 10));
        assert.equal(fixture.ledger.updates, 1);
        entry.revocationDeniedFurtherReads = true;
      }
      entry.ledgerAfter = { ...fixture.ledger };
      session = undefined;
      backend = undefined;
    }
    report.success = true;
  } catch (error) {
    report.failure = error.code ?? 'FIXTURE_ASSERTION_FAILED';
    process.exitCode = 1;
  } finally {
    try {
      await session?.close();
      await backend?.close();
    } catch {
      report.cleanupFailed = true;
      report.success = false;
      process.exitCode = 1;
    }
    report.ledgerBeforeCleanup = fixture ? { ...fixture.ledger } : null;
    try {
      await fixture?.close();
    } catch {
      report.cleanupFailed = true;
      report.success = false;
      process.exitCode = 1;
    }
    report.ledgerAfterCleanup = fixture ? { ...fixture.ledger } : null;
    output.write(report);
  }
  console.log(JSON.stringify(report));
  return report;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await runReceipts();
