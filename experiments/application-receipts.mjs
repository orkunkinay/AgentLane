// Synthetic loopback receipt gate. Importing launches no browser or server.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { executionSession } from '../src/platform/session.js';
import { engineVersion } from '../src/platform/engine.js';
import { createReportOutput, gitText } from './report-output.mjs';
const marker = Object.freeze({ role: 'status', name: 'Saved' });
const codes = (code) => (error) => (error.code ?? error.details?.code) === code;
async function until(check, timeout = 3000) {
  const deadline = Date.now() + timeout;
  while (!check()) {
    if (Date.now() >= deadline) throw Error('FIXTURE_DEADLINE');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}
export async function applicationReceiptFixture() {
  const ledgers = new Map();
  const modes = [
    'honest',
    'marker',
    'delayed',
    'pending-before',
    'committed-before',
    'preexisting-marker',
  ];
  for (const mode of modes) ledgers.set(mode, { inputs: 0, accepted: 0, committed: 0 });
  ledgers.get('pending-before').accepted = 1;
  ledgers.get('committed-before').accepted = 1;
  ledgers.get('committed-before').committed = 1;
  const server = createServer((req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const [path, mode] = (req.url || '').split('/').filter(Boolean);
    if (!ledgers.has(mode)) return res.writeHead(404).end();
    const ledger = ledgers.get(mode);
    if (req.method === 'POST' && path === 'effect') {
      ledger.inputs++;
      if (mode !== 'marker') ledger.accepted++;
      if (mode === 'honest') ledger.committed++;
      return res.end('Acknowledged');
    }
    if (req.method !== 'GET' || path !== 'page') return res.writeHead(404).end();
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end(`<!doctype html><button>Save</button><output role="status">${mode === 'preexisting-marker' ? 'Saved' : 'Ready'}</output><script>
      document.querySelector('button').onclick=()=>{
        document.querySelector('output').textContent='Saved';
        void fetch('/effect/${mode}',{method:'POST'}).catch(()=>{});
      };
    </script>`);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    origin: 'http://127.0.0.1:' + server.address().port,
    modes,
    ledgers,
    release(mode) {
      const ledger = ledgers.get(mode);
      if (ledger.accepted !== 1) throw Error('NOT_ACCEPTED');
      ledger.committed = 1;
    },
    async close() {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
export async function runApplicationReceipts() {
  const output = createReportOutput('application-receipts');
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
    fixture = await applicationReceiptFixture();
    const { launchFixture } = await import('../src/platform/isolated.js');
    for (const mode of fixture.modes) {
      report.currentMode = mode;
      const ledger = fixture.ledgers.get(mode),
        phases = [];
      let reviews = 0;
      const receiptKey = 'fixture-' + mode;
      backend = await launchFixture({
        origin: fixture.origin,
        allowedPaths: ['/page/' + mode],
        stable: true,
      });
      session = executionSession({
        backend,
        boundary: 'synthetic-application-receipts',
        policy: {
          tenant: 'synthetic',
          user: 'operator',
          agent: 'receipt-fixture',
          objective: mode,
          origin: fixture.origin,
          urls: [fixture.origin + '/page/' + mode],
          readRoles: ['button', 'status'],
          actions: [
            {
              id: 'save',
              mode: 'click',
              role: 'button',
              name: 'Save',
              expect: marker,
              receipt: receiptKey,
              approval: 'required',
              limit: 1,
            },
          ],
          expiresAt: Date.now() + 60000,
        },
        approve: async (request, signal) => {
          assert(!signal.aborted);
          reviews++;
          assert.equal(request.action.id, 'save');
          assert.equal(request.action.receipt, receiptKey);
          assert.deepEqual(request.action.expect, marker);
          assert.equal(ledger.inputs, 0);
          return { id: request.id, approved: true };
        },
        verifyReceipt: async (request, signal) => {
          assert(!signal.aborted);
          for (const [key, value] of Object.entries({
            key: receiptKey,
            actionId: 'save',
            tenant: 'synthetic',
            user: 'operator',
            agent: 'receipt-fixture',
            objective: mode,
            origin: fixture.origin,
          }))
            assert.equal(request[key], value);
          assert.equal(typeof request.id, 'string');
          assert(request.expiresAt > Date.now());
          assert(['before', 'verify'].includes(request.phase));
          phases.push(request.phase);
          if (mode === 'honest' && request.phase === 'verify')
            await until(() => ledger.committed === 1);
          return {
            id: request.id,
            key: request.key,
            state: ledger.committed ? 'committed' : ledger.accepted ? 'pending' : 'absent',
          };
        },
      });
      await session.open();
      if (['pending-before', 'committed-before', 'preexisting-marker'].includes(mode)) {
        await assert.rejects(session.execute('save', { timeoutMs: 0 }), codes('RECEIPT_REQUIRED'));
        assert.equal(ledger.inputs, 0);
        report.cases.push({ mode, refused: true, inputs: 0, reviews, phases });
      } else {
        const result = await session.execute('save', { timeoutMs: 0 });
        await until(() => ledger.inputs === 1);
        assert.equal(reviews, 1);
        assert.equal(result.id, 'save');
        assert.equal(result.performed, true);
        if (mode === 'honest') {
          assert.equal(result.status, 'verified');
          assert.equal(result.verified, true);
          assert.equal(result.evidence, 'application');
          assert.equal(ledger.committed, 1);
        } else {
          assert.equal(result.status, 'unverified');
          assert.equal(result.verified, false);
          assert.equal(result.verificationError, 'RECEIPT_REQUIRED');
          await session.inspect();
          await assert.rejects(session.execute('save'), codes('VERIFICATION_REQUIRED'));
          if (mode === 'delayed') {
            fixture.release(mode);
            assert.equal(await session.waitFor(marker, 0), true);
            assert.equal(ledger.inputs, 1);
          }
        }
        report.cases.push({
          mode,
          reviews,
          phases,
          status: result.status,
          verified: result.verified,
          inputs: ledger.inputs,
          committed: ledger.committed,
          delayedReceiptVerified: mode === 'delayed',
        });
      }
      await session.close();
      session = undefined;
      backend = undefined;
    }
    report.success = true;
  } catch (error) {
    report.failure = error.code ?? error.details?.code ?? 'FIXTURE_ASSERTION_FAILED';
    process.exitCode = 1;
  } finally {
    try {
      await session?.close();
      await backend?.close();
      await fixture?.close();
    } catch {
      report.cleanupFailed = true;
      report.success = false;
      process.exitCode = 1;
    }
    output.write(report);
  }
  console.log(JSON.stringify(report));
  return report;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  await runApplicationReceipts();
