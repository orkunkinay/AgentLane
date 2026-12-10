import assert from 'node:assert/strict';
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { openControlFixture } from './vscode-control-fixture.mjs';

const root = mkdtempSync(join(tmpdir(), 'al-vscode-connection-race-'));
const source = resolve(process.env.AGENTLANE_TEST_SOURCE ?? '.');
const requireObservation = process.argv.includes('--require-observation');
const path = join(root, 'control');
const database = join(path, 'control.sqlite');
const id = 'fixture-connection';
mkdirSync(path, { mode: 0o700 });
closeSync(openSync(database, 'wx', 0o600));
const legacy = new DatabaseSync(database);
legacy.exec(`
  CREATE TABLE agent(id TEXT PRIMARY KEY,adapters TEXT,seen INTEGER,rss INTEGER,control TEXT);
  CREATE TABLE action(id INTEGER PRIMARY KEY,agent TEXT,adapter TEXT,intent TEXT,started INTEGER,elapsed INTEGER,outcome TEXT);
  CREATE TABLE handoff(agent TEXT,adapter TEXT,request TEXT,reason TEXT,state TEXT,updated INTEGER,PRIMARY KEY(agent,request));
  CREATE UNIQUE INDEX active_handoff ON handoff(agent,adapter) WHERE state IN ('waiting','human_control');
`);
const insert = legacy.prepare("INSERT INTO agent VALUES(?,?,?,?,'enabled')");
const update = legacy.prepare(
  "UPDATE agent SET control=? WHERE id=? AND control NOT IN ('cancelled','closed')",
);
const heartbeat = legacy.prepare('UPDATE agent SET seen=?,rss=? WHERE id=? RETURNING control');
insert.run(id, 'workspace', Date.now(), 1048576);
const change = (state) => update.run(state, id);
let host, runtime;

async function race(action, duringPicker, useDashboard = false) {
  let picks = 0;
  host.setPicker((choices) => {
    assert(choices.includes(action));
    picks++;
    duringPicker();
    return action;
  });
  const errors = host.errors.length;
  if (useDashboard) {
    const { revision, sections } = host.models.at(-1);
    const { token } = sections.find(({ name }) => name === 'Connections').rows[0];
    assert(token);
    await host.send({ type: 'act', revision, key: token });
  } else {
    const item = host.tree.getChildren().find(({ agentId }) => agentId === id);
    assert(item);
    await host.execute('agent', item);
  }
  assert.equal(picks, 1);
  return host.errors.slice(errors);
}

function expectRefusal(errors) {
  if (requireObservation) assert.match(errors[0], /connection control changed/i);
  else assert.deepEqual(errors, []);
}

try {
  host = await openControlFixture(root, source, { staged: true });
  await host.showDashboard();
  // Legacy data remains readable while a writer blocks the candidate's schema transaction.
  legacy.exec('BEGIN IMMEDIATE');
  await host.select('registry', path);
  const upgradePendingUnderLock = /registry busy/i.test(host.models.at(-1).status);
  assert.equal(upgradePendingUnderLock, requireObservation);
  legacy.exec('ROLLBACK');
  await host.execute('refresh');
  const { ControlRegistry } = await import(pathToFileURL(join(source, 'src/control-registry.js')));
  runtime = new ControlRegistry(path);

  const firstPauseErrors = await race('Pause new operations', () => {
    assert.equal(heartbeat.get(Date.now(), 1048576, id).control, 'enabled');
  });
  assert.deepEqual(firstPauseErrors, []);
  assert.equal(runtime.controlState(id), 'paused');
  await host.execute('refresh');
  const roundTripErrors = await race(
    'Resume operations',
    () => {
      change('enabled');
      change('paused');
    },
    true,
  );
  const roundTripState = runtime.controlState(id);
  assert.equal(roundTripState, requireObservation ? 'paused' : 'enabled');
  expectRefusal(roundTripErrors);
  let dispatchRefused = false;
  try {
    runtime.finish(runtime.begin(id, 'workspace', 'observe'), performance.now(), 'acknowledged');
  } catch (error) {
    assert.match(error.message, /suspended by operator/i);
    dispatchRefused = true;
  }
  assert.equal(dispatchRefused, requireObservation);
  assert.equal(
    runtime.history(id)[0].outcome,
    requireObservation ? 'operator pause' : 'acknowledged',
  );

  change('paused');
  const reassertErrors = await race('Resume operations', () => change('paused'));
  const reassertedPauseState = runtime.controlState(id);
  assert.equal(reassertedPauseState, requireObservation ? 'paused' : 'enabled');
  expectRefusal(reassertErrors);

  change('paused');
  const heartbeatErrors = await race('Resume operations', () => {
    for (let i = 0; i < 3; i++)
      assert.equal(heartbeat.get(Date.now(), 2097152 + i, id).control, 'paused');
  });
  assert.deepEqual(heartbeatErrors, []);
  assert.equal(runtime.controlState(id), 'enabled');

  const pauseErrors = await race('Pause new operations', () => {
    change('paused');
    change('enabled');
  });
  const supersededPauseState = runtime.controlState(id);
  assert.equal(supersededPauseState, requireObservation ? 'enabled' : 'paused');
  expectRefusal(pauseErrors);

  assert.deepEqual(await race('Cancel connection', () => change('enabled')), []);
  assert.equal(runtime.controlState(id), 'cancelled');
  assert(existsSync(join(path, 'cancel-wakeup')));
  insert.run('legacy-peer', 'workspace', Date.now(), 1048576);
  assert.equal(runtime.controlState('legacy-peer'), 'enabled');
  if (requireObservation) {
    const { version } = runtime.controlObservation('legacy-peer');
    legacy.prepare('UPDATE agent SET seen=0 WHERE id=?').run('legacy-peer');
    runtime.start(['workspace'], 'legacy-peer');
    assert.notEqual(runtime.controlObservation('legacy-peer').version, version);
    assert.throws(
      () => runtime.set('legacy-peer', 'paused', { expectedVersion: version }),
      /connection control changed/i,
    );
    assert.equal(runtime.controlState('legacy-peer'), 'enabled');
    assert.equal(legacy.prepare('SELECT count(*) AS n FROM agent_control_version').get().n, 2);
  }
  console.log(
    JSON.stringify({
      roundTripState,
      dispatchRefused,
      reassertedPauseState,
      supersededPauseState,
      upgradePendingUnderLock,
      firstLegacyPauseVerified: true,
      resumeSurvivedHeartbeat: true,
      cancellationStillWokeRuntime: true,
      legacyWriterStayedCompatible: true,
      lockedLegacyDirectoryRecovered: true,
      expiredIdentityRejected: requireObservation || undefined,
    }),
  );
} finally {
  if (legacy.isTransaction) legacy.exec('ROLLBACK');
  host?.close();
  runtime?.close();
  legacy.close();
  rmSync(root, { recursive: true, force: true });
}
