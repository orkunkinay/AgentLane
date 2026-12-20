import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import net from 'node:net';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { createRig } from './benchmark/rig.mjs';

const requirePreserved = process.argv.includes('--require-preserved-allowance');
const transient = process.argv.includes('--transient');
const saturated = process.argv.includes('--saturated');
const connections = [];
const fixture = createServer((_, reply) => {
  reply.setHeader('Content-Type', 'text/html');
  reply.end('<input aria-label="Draft">');
});
await new Promise((resolve) => fixture.listen(0, '127.0.0.1', resolve));
const origin = 'http://127.0.0.1:' + fixture.address().port;
let rig;

async function connectedClient(token, recovering = false) {
  const socket = net.createConnection(join(rig.bridgeState, 'browser.sock'));
  socket.setEncoding('utf8');
  socket.on('error', () => {});
  const closed = once(socket, 'close');
  connections.push(socket);
  const lines = createInterface({ input: socket, crlfDelay: Infinity });
  const call = async (op, args, timeoutMs = 4000) => {
    const id = randomUUID();
    const deadline = AbortSignal.timeout(timeoutMs);
    const response = once(lines, 'line', { signal: deadline });
    socket.write(JSON.stringify({ id, op, args }) + '\n');
    const row = JSON.parse((await response)[0]);
    assert.equal(row.id, id);
    return row;
  };
  await once(socket, 'connect', { signal: AbortSignal.timeout(5000) });
  const greeting = await call('__hello');
  assert.equal(greeting.result?.protocol, 2);

  let binding;
  if (token) {
    binding = await call('__resume', { token, transient, recover: recovering });
    assert.equal(binding.result?.recoveryRequired, recovering, JSON.stringify(binding.details));
  }
  return {
    call,
    binding: binding?.result,
    socket,
    async close() {
      socket.end();
      await closed;
    },
  };
}

const scope = (reply) => reply.details?.resource?.scope ?? null;
const staleAttempt = (owner, timeoutMs = 4000) =>
  owner.call('click', { x: 100, y: 100, frame: 'expired-fixture' }, timeoutMs);
async function applyPressure(owner, attempts, { untilOwnerRefusal = false, budgetMs = 6000 } = {}) {
  const started = performance.now();
  const deadline = untilOwnerRefusal ? started + budgetMs : Infinity;
  const summary = {
    attempts: 0,
    reachedFrameCheck: 0,
    ownerRefusals: 0,
    sharedRefusals: 0,
    elapsedMs: 0,
    limit: null,
  };
  for (let index = 0; index < attempts; index++) {
    const remaining = deadline - performance.now();
    if (remaining <= 0) {
      summary.limit = 'elapsed';
      break;
    }
    summary.attempts++;
    let reply;
    try {
      reply = await staleAttempt(owner, Math.max(1, Math.min(4000, Math.ceil(remaining))));
    } catch (error) {
      if (!untilOwnerRefusal) throw error;
      summary.limit = 'response';
      summary.responseFailure =
        error.name === 'AbortError' ? 'response_timeout' : 'transport_error';
      break;
    }
    if (reply.details?.code === 'OBSERVATION_REQUIRED') summary.reachedFrameCheck++;
    else if (reply.details?.code === 'RESOURCE_BUSY' && scope(reply) === 'owner')
      summary.ownerRefusals++;
    else if (reply.details?.code === 'RESOURCE_BUSY' && scope(reply) === 'shared')
      summary.sharedRefusals++;
    else assert.fail(JSON.stringify(reply.details));
    if (untilOwnerRefusal && summary.ownerRefusals > 0) break;
  }
  summary.elapsedMs = performance.now() - started;
  if (untilOwnerRefusal && !summary.ownerRefusals && !summary.limit) summary.limit = 'attempts';
  return summary;
}
function token() {
  return randomBytes(32).toString('hex');
}

try {
  rig = await createRig(origin, {
    backend: 'agentlane',
    skipOpen: true,
    sourceRoot: process.env.AGENTLANE_TEST_SOURCE,
    timeout: 16000,
    resourceMode: 'conserve',
    traceAdmission: true,
  });
  await rig.human.locator('input').fill('synthetic human draft');
  const firstKey = token();
  const peerKey = token();
  const first = await connectedClient(firstKey);
  const peer = await connectedClient(peerKey);
  const opened = await first.call('open', { url: origin + '/agent' });
  const peerOpened = await peer.call('open', { url: origin + '/peer' });
  assert(opened.result?.id && peerOpened.result?.id);
  const firstSurface = opened.result.id;
  const peerSurface = peerOpened.result.id;

  const fixedClients = [];
  await peer.close();
  for (let index = 0; index < (saturated ? 63 : 1); index++) {
    const resident = await connectedClient();
    assert.equal((await resident.call('status')).result?.surface, null);
    fixedClients.push(resident);
  }

  const measuredStart = performance.now();
  // Conserve policy replenishes an owner at six units per second. Twenty-seven
  // sequential one-unit clicks need not exhaust its twenty-four-unit burst if
  // transport/browser scheduling allows refill. Observe a real owner refusal
  // within both bounds instead of assuming a fixed request count proves it.
  const pressureBounds = { maxAttempts: 96, budgetMs: 6000 };
  const before = await applyPressure(first, pressureBounds.maxAttempts, {
    untilOwnerRefusal: true,
    budgetMs: pressureBounds.budgetMs,
  });
  console.error(
    JSON.stringify({
      stage: 'initial-owner-pressure',
      pressureBounds,
      ...before,
      pressureReached: before.ownerRefusals > 0,
    }),
  );
  assert(
    before.ownerRefusals > 0,
    'Unable to induce owner pressure within the fixture bounds: ' + JSON.stringify(before),
  );
  await first.close();
  if (saturated) {
    const lastResident = await connectedClient();
    assert.equal((await lastResident.call('status')).result?.surface, null);
    fixedClients.push(lastResident);
  }
  const firstReconnectStarted = performance.now();
  const returning = await connectedClient(firstKey, true);
  const reconnectMs = performance.now() - firstReconnectStarted;
  assert.equal(returning.binding.sessionId, first.binding.sessionId);

  const resumed = await returning.call('open', { resumeOnly: true });
  let after;
  if (resumed.result?.id === firstSurface) after = await applyPressure(returning, 25);
  else assert.equal(scope(resumed), 'owner', JSON.stringify(resumed.details));
  if (requirePreserved) assert((after?.sharedRefusals ?? 0) === 0);

  const peerReconnectStarted = performance.now();
  const peerReturning = await connectedClient(peerKey, true);
  const peerReconnectMs = performance.now() - peerReconnectStarted;
  const statusStarted = performance.now();
  const peerStatus = await peerReturning.call('status');
  const peerStatusMs = performance.now() - statusStarted;
  assert.equal(peerStatus.result?.surface?.id, peerSurface);
  const peerResume = await peerReturning.call('open', { resumeOnly: true });
  if (requirePreserved) assert.equal(peerResume.result?.id, peerSurface, peerResume.error);
  const peerHealthy = peerResume.result?.id === peerSurface;
  await returning.close();
  const repeatedAdmissions = [];
  for (let index = 0; index < 3; index++) {
    const repeated = await connectedClient(firstKey, true);
    const status = await repeated.call('status');
    assert.equal(status.result?.surface?.id, firstSurface);
    const repeatedResume = await repeated.call('open', { resumeOnly: true });
    const refusal = scope(repeatedResume);
    assert(refusal || repeatedResume.result?.id === firstSurface);
    repeatedAdmissions.push(refusal ?? 'confirmed');
    await repeated.close();
  }
  assert.equal((await peerReturning.call('status')).result?.surface?.id, peerSurface);
  assert(fixedClients.every(({ socket }) => !socket.destroyed));
  assert.equal(await rig.human.locator('input').inputValue(), 'synthetic human draft');
  const trace = (await readFile(rig.admissionTrace, 'utf8'))
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  const actions = trace.filter(({ operation }) => operation === 'click');
  const measuredBudgetOwners = new Set(actions.map(({ owner }) => owner)).size;
  const [firstResumeAdmission, peerResumeAdmission, ...repeatResumes] = trace
    .filter(({ operation }) => operation === 'open')
    .slice(2);
  const returningAllowancePreserved = [firstResumeAdmission, ...repeatResumes].every(
    (entry) => entry?.owner === actions[0]?.owner,
  );
  assert.equal(repeatResumes.length, repeatedAdmissions.length);
  const peerAllowanceIndependent = firstResumeAdmission?.owner !== peerResumeAdmission?.owner;
  assert(peerAllowanceIndependent);
  if (requirePreserved) {
    assert.equal(measuredBudgetOwners, 1);
    assert(returningAllowancePreserved);
  }
  console.log(
    JSON.stringify({
      browser: rig.metadata.browserVersion.product,
      transient,
      ordinarySlotsOccupied: fixedClients.length,
      pressureBounds,
      before,
      after: after ?? null,
      reconnectMs,
      peerReconnectMs,
      peerStatusMs,
      existingOwnerResumeResult: resumed.details?.code ?? 'confirmed',
      existingOwnerResumeScope: scope(resumed),
      peerResumeResult: peerResume.details?.code ?? 'confirmed',
      peerResumeScope: scope(peerResume),
      peerHealthy,
      measuredBudgetOwners,
      returningAllowancePreserved,
      peerAllowanceIndependent,
      repeatedAdmissions,
      measuredMs: performance.now() - measuredStart,
      noEviction: true,
      humanFieldPreserved: true,
    }),
  );
} finally {
  for (const socket of connections) socket.destroy();
  await rig?.close();
  await new Promise((resolve) => fixture.close(resolve));
}
