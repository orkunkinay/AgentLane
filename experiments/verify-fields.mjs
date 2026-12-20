// Flat typed fields associated with a verified action, through real disposable
// Chrome and isolated transports. Importing this module launches nothing.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRig } from './benchmark/rig.mjs';
import { executionSession } from '../src/platform/session.js';
import { launchFixture } from '../src/platform/isolated.js';
import { createReportOutput, gitText } from './report-output.mjs';
const fields = Object.freeze([
  Object.freeze({ name: 'venue', role: 'text', prefix: 'Venue', type: 'string' }),
  Object.freeze({ name: 'price', role: 'text', prefix: 'Price', type: 'number' }),
]);
const original = Object.freeze({ venue: 'First Hall', price: 12 });
const changed = Object.freeze({ venue: 'Second Hall', price: 29 });
const expected = Object.freeze({ role: 'status', name: 'Shown' });
const deferred = () => Promise.withResolvers();
async function bounded(promise, ms = 5000) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(Error('Fixture bound exceeded')), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
const isCode = (error, code) => (error?.code ?? error?.details?.code) === code;
const failureClass = (error) => {
  const value = error?.details?.code ?? error?.code;
  return typeof value === 'string' && /^[A-Z_]{1,64}$/.test(value) ? value : 'FIXTURE_FAILURE';
};
const hasData = (receipt) => !!receipt && Object.hasOwn(receipt, 'returned');
const typed = (value) =>
  !!value &&
  typeof value === 'object' &&
  Object.keys(value).length === 2 &&
  typeof value.venue === 'string' &&
  typeof value.price === 'number' &&
  Number.isFinite(value.price);
const matches = (value, target) =>
  typed(value) && value.venue === target.venue && value.price === target.price;
function counts(session, events) {
  const s = session.stats();
  return {
    semanticReads: s.reads,
    sdkOperations: s.operations,
    screenshots: s.captures,
    actionSteps: s.steps,
    inferenceCalls: s.inference.calls,
    apiOperations: events.operations,
    readRetries: events.retries,
  };
}
const difference = (after, before) =>
  Object.fromEntries(Object.keys(after).map((key) => [key, after[key] - before[key]]));
function schedule(mode) {
  const rows = [];
  const transports = (rep) =>
    (rep + (mode === 'together' ? 1 : 0)) % 2 ? ['isolated', 'chrome'] : ['chrome', 'isolated'];
  for (let rep = 0; rep < 3; rep++)
    for (const transport of transports(rep))
      for (const variant of rep % 2 ? ['measured', 'default'] : ['default', 'measured'])
        rows.push({ transport, scenario: 'stable', variant, rep });
  for (let rep = 0; rep < 2; rep++)
    for (const transport of transports(rep + 1))
      rows.push({ transport, scenario: 'drift', variant: 'measured', rep });
  for (const [rep, scenario] of [
    'missing',
    'invalid-value',
    'unauthorized',
    'late-revoke',
  ].entries())
    for (const transport of transports(rep))
      rows.push({ transport, scenario, variant: 'measured', rep: 0 });
  return rows;
}

export async function runVerifyFields(mode) {
  assert(['separate', 'together'].includes(mode));
  const output = createReportOutput('verify-fields-' + mode);
  const report = {
    format: 1,
    mode,
    revision: gitText(['rev-parse', 'HEAD']),
    recorded: new Date().toISOString(),
    setupCompleted: false,
    fixtureChecksPassed: false,
    targetContractPassed: false,
    rows: [],
    stablePairs: [],
    realModelCalls: 0,
    physicalInput: null,
    limitations: [
      'Counts and association checks only. No performance claim.',
      'Field contents, browser capabilities and exception payloads are withheld.',
      'Separate-mode drift and late authorization are baseline evidence, not correct association.',
    ],
  };
  const controls = new Map();
  let serial = 0,
    unexpectedPosts = 0;
  const release = (state) => {
    state.released = true;
    if (state.control && !state.control.destroyed)
      state.control
        .writeHead(200, { 'Content-Type': 'application/json' })
        .end(JSON.stringify(changed));
    state.control = undefined;
  };
  const server = createServer((req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const [, kind, id] = req.url.split('/');
    const state = controls.get(id);
    if (req.method === 'POST') {
      if (kind !== 'effect' || !state) {
        unexpectedPosts++;
        return res.writeHead(404).end();
      }
      state.posts++;
      return res.writeHead(204).end();
    }
    if (kind === 'control' && state) {
      if (state.released)
        return res
          .writeHead(200, { 'Content-Type': 'application/json' })
          .end(JSON.stringify(changed));
      state.control = res;
      return;
    }
    if (kind === 'ack' && state) {
      state.acknowledged = true;
      state.ack.resolve();
      return res.writeHead(204).end();
    }
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    if (kind !== 'view' || !state)
      return res.end(
        '<title>Synthetic human work</title><input aria-label="Draft" value="Synthetic draft">',
      );
    const venue = state.scenario === 'missing' ? '' : `<p>Venue ${original.venue}</p>`;
    const price = state.scenario === 'invalid-value' ? 'unavailable' : String(original.price);
    res.end(`<!doctype html><title>Typed verification fixture</title><button type="button">Show</button>
    <p role="status">Ready</p><main hidden></main><script>
    const main=document.querySelector('main'),status=document.querySelector('[role=status]');
    document.querySelector('button').onclick=async()=>{
      const response=await fetch('/effect/${id}',{method:'POST'});
      if(response.ok){main.innerHTML=${JSON.stringify(venue + `<p>Price ${price}</p>`)};main.hidden=false;status.textContent='Shown';}
    };
    ${
      state.scenario === 'drift'
        ? `void fetch('/control/${id}').then(response=>response.json()).then(async value=>{
      main.replaceChildren();for(const [label,data]of [['Venue',value.venue],['Price',value.price]]){const p=document.createElement('p');p.textContent=label+' '+data;main.append(p);}
      await fetch('/ack/${id}');
    }).catch(()=>{});`
        : ''
    }
    </script>`);
  });
  let rig,
    setupFailed = false;
  output.write(report);
  try {
    await new Promise((done, reject) => server.once('error', reject).listen(0, '127.0.0.1', done));
    const origin = 'http://127.0.0.1:' + server.address().port;
    rig = await createRig(origin, {
      backend: 'agentlane',
      skipOpen: true,
      headed: false,
      timeout: 15000,
    });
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
    const environment = await chromeEnvironment();
    report.setupCompleted = true;
    for (const item of schedule(mode)) {
      const row = {
        ...item,
        fixtureChecksPassed: false,
        targetContractPassed: false,
        stage: 'setup',
      };
      report.rows.push(row);
      output.write(report);
      const id = String(++serial),
        path = '/view/' + id;
      const state = {
        scenario: item.scenario,
        posts: 0,
        ack: deferred(),
        acknowledged: false,
        released: false,
      };
      controls.set(id, state);
      state.row = row;
      const controller = new AbortController();
      let session,
        backend,
        lateClose,
        verifiedEvents = 0;
      const events = { operations: 0, retries: 0 };
      let before, started;
      const onEvent = (event) => {
        if (event.event === 'operation.start') events.operations++;
        if (event.event === 'observation.retry') events.retries++;
        if (event.event === 'action.verified') {
          verifiedEvents++;
          if (item.scenario === 'drift') release(state);
        }
        if (
          item.scenario === 'late-revoke' &&
          event.event === 'operation.end' &&
          event.operation === 'execute' &&
          verifiedEvents
        ) {
          row.lateRevoked = true;
          lateClose = session.revoke();
          lateClose.catch(() => {});
        }
      };
      try {
        const policy = {
          tenant: 'typed-fixture',
          user: 'operator',
          agent: 'collector',
          objective: 'verify-fields',
          origin,
          urls: [origin + path],
          readRoles:
            item.scenario === 'unauthorized' ? ['button', 'status'] : ['button', 'status', 'text'],
          models: [],
          expiresAt: Date.now() + 60000,
          budgets: { ms: 45000, operations: 120 },
          actions: [
            {
              id: 'show',
              mode: 'click',
              role: 'button',
              name: 'Show',
              approval: 'routine',
              limit: 1,
              expect: expected,
            },
          ],
        };
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(45000)]);
        if (item.transport === 'chrome')
          session = await connectChrome({ environment, policy, signal, onEvent });
        else {
          backend = await launchFixture({ origin, allowedPaths: [path], stable: true, signal });
          session = executionSession({ backend, policy, signal, onEvent, boundary: 'fixture' });
        }
        await session.open();
        before = counts(session, events);
        row.stage = 'execute';
        started = performance.now();
        let receipt, executeError;
        try {
          receipt = await session.execute('show', {
            timeoutMs: 3000,
            ...(mode === 'together' && item.variant !== 'default' ? { returning: fields } : {}),
          });
        } catch (error) {
          executeError = error;
          row.executeError = failureClass(error);
        }
        // The event synchronously releases the independent update. The browser
        // acknowledges its completed DOM change before either result is examined.
        if (item.scenario === 'drift') {
          row.stage = 'drift-ack';
          await bounded(state.ack.promise);
          assert(state.acknowledged);
          row.driftAcknowledged = true;
        }
        row.stage = 'association';
        let record, collectError;
        if (mode === 'separate' && item.variant !== 'default' && !executeError) {
          try {
            record = await session.collect(fields);
          } catch (error) {
            collectError = error;
            row.collectError = failureClass(error);
          }
        } else if (receipt && hasData(receipt)) record = receipt.returned;
        row.posts = state.posts;
        row.actionAcknowledged = receipt?.performed === true;
        row.markerVerified = receipt?.status === 'verified' && receipt.verified === true;
        row.noReturnedData = record === undefined && !hasData(receipt);
        row.typedRecordValid = typed(record);
        row.matchesOriginal = matches(record, original);
        row.matchesDrift = matches(record, changed);
        row.wrongAssociation = item.scenario === 'drift' && row.matchesDrift;
        row.associatedWithVerifiedObservation =
          item.variant === 'default' ? null : row.matchesOriginal;
        if (item.variant === 'default') {
          assert(!executeError && row.markerVerified && row.actionAcknowledged);
          assert(row.noReturnedData);
          assert.equal(state.posts, 1);
          row.targetContractPassed = true;
        } else if (item.scenario === 'unauthorized') {
          if (mode === 'together') {
            assert(isCode(executeError, 'CAPABILITY_DENIED'));
            assert.equal(state.posts, 0);
            const now = counts(session, events);
            assert.equal(now.semanticReads - before.semanticReads, 0);
            assert.equal(now.actionSteps - before.actionSteps, 0);
            row.authorizationUpfront = true;
            row.targetContractPassed = true;
          } else {
            assert(!executeError && row.markerVerified && row.actionAcknowledged);
            assert(isCode(collectError, 'CAPABILITY_DENIED'));
            assert.equal(state.posts, 1);
            row.authorizationUpfront = false;
          }
          assert(row.noReturnedData);
          row.authorizationDenied = true;
        } else if (['missing', 'invalid-value'].includes(item.scenario)) {
          assert(!executeError && row.markerVerified && row.actionAcknowledged);
          assert.equal(state.posts, 1);
          assert(row.noReturnedData);
          const notReady =
            mode === 'together'
              ? receipt.returnError === 'FIELD_NOT_READY'
              : isCode(collectError, 'FIELD_NOT_READY');
          assert(notReady);
          row.fieldNotReady = true;
          row.targetContractPassed = true;
        } else if (item.scenario === 'late-revoke') {
          await lateClose;
          assert.equal(row.lateRevoked, true);
          assert.equal(verifiedEvents, 1);
          assert.equal(state.posts, 1);
          assert(row.noReturnedData);
          row.targetContractPassed = true;
        } else {
          assert(!executeError && !collectError && row.markerVerified && row.actionAcknowledged);
          assert.equal(state.posts, 1);
          assert(row.typedRecordValid);
          if (item.scenario === 'drift' && mode === 'separate') {
            assert(row.matchesDrift && !row.matchesOriginal);
            row.targetContractPassed = false;
          } else {
            assert(row.matchesOriginal);
            row.targetContractPassed = true;
          }
        }
        row.counts = difference(counts(session, events), before);
        assert.equal(row.counts.inferenceCalls, 0);
        row.fixtureChecksPassed = true;
        row.stage = 'complete';
      } catch (error) {
        row.failure = failureClass(error);
        if (session && before) row.counts = difference(counts(session, events), before);
        // Never publish exception messages, typed records or native identifiers.
        row.fixtureChecksPassed = false;
      } finally {
        if (started !== undefined)
          row.elapsedMs = Math.round((performance.now() - started) * 1000) / 1000;
        controller.abort();
        release(state);
        try {
          await session?.close();
          if (!session) await backend?.close();
        } catch {
          row.cleanupFailed = true;
          row.fixtureChecksPassed = false;
        }
        row.posts = state.posts;
        output.write(report);
      }
    }
    report.syntheticDraftPreserved =
      (await rig.human.locator('input').inputValue()) === 'Synthetic draft';
  } catch (error) {
    report.setupError = failureClass(error);
    setupFailed = true;
  } finally {
    for (const state of controls.values()) release(state);
    try {
      await rig?.close();
    } catch {
      setupFailed = true;
    }
    server.closeAllConnections();
    if (server.listening) await new Promise((done) => server.close(done));
    for (const state of controls.values()) {
      if (state.row.posts !== state.posts) {
        state.row.lateEffectCountChanged = true;
        state.row.fixtureChecksPassed = false;
      }
      state.row.posts = state.posts;
    }
    for (const transport of ['chrome', 'isolated'])
      for (let rep = 0; rep < 3; rep++) {
        const pair = report.rows.filter(
          (row) => row.transport === transport && row.scenario === 'stable' && row.rep === rep,
        );
        const control = pair.find((row) => row.variant === 'default'),
          measured = pair.find((row) => row.variant === 'measured');
        const matched = !!control?.fixtureChecksPassed && !!measured?.fixtureChecksPassed;
        const extraReads = matched
          ? measured.counts.semanticReads - control.counts.semanticReads
          : null;
        report.stablePairs.push({
          transport,
          rep,
          matched,
          defaultReads: control?.counts?.semanticReads ?? null,
          measuredReads: measured?.counts?.semanticReads ?? null,
          extraReads,
          defaultOperations: control?.counts?.sdkOperations ?? null,
          measuredOperations: measured?.counts?.sdkOperations ?? null,
        });
        if (matched && extraReads !== 0) measured.targetContractPassed = false;
      }
    report.setupOrGlobalCleanupFailed = setupFailed;
    report.completedRows = report.rows.filter((row) => row.fixtureChecksPassed).length;
    report.failedRows = report.rows.length - report.completedRows;
    report.actualActionPosts = [...controls.values()].reduce((sum, state) => sum + state.posts, 0);
    report.expectedActionPosts = mode === 'together' ? 22 : 24;
    report.unexpectedPosts = unexpectedPosts;
    report.wrongAssociations = report.rows.filter((row) => row.wrongAssociation).length;
    report.realModelCalls = report.rows.reduce(
      (sum, row) => sum + (row.counts?.inferenceCalls ?? 0),
      0,
    );
    report.fixtureChecksPassed =
      !setupFailed &&
      report.rows.length === 24 &&
      report.rows.every((row) => row.fixtureChecksPassed) &&
      report.syntheticDraftPreserved === true &&
      unexpectedPosts === 0;
    report.targetContractPassed =
      report.fixtureChecksPassed && report.rows.every((row) => row.targetContractPassed);
    output.write(report);
  }
  console.log(JSON.stringify(report));
  if (!report.fixtureChecksPassed) process.exitCode = 1;
  return report;
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const flag = process.argv[2];
  if (process.argv.length !== 3 || !['--separate', '--together'].includes(flag))
    throw Error('Use exactly --separate or --together');
  await runVerifyFields(flag.slice(2));
}
