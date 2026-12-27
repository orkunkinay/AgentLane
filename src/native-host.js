#!/usr/bin/env node
import { claimGrant, scopedOperations } from './platform/grants.js';
import { CaptureQueue, captureCost, refillWaitMs } from './capture-queue.js';
import net from 'node:net';
import { mkdir, lstat, chmod, unlink } from 'node:fs/promises';
import { randomUUID, createHash } from 'node:crypto';
import { NativeDecoder, nativeFrame, browserRequestBytes } from './framing.js';
import { stateDir, socketPath } from './paths.js';
import { BrokerAlreadyRunningError, openBrokerStore } from './broker-store.js';
import { CoordinationError } from '../extension/errors.js';
import { AttentionFirewall, browserPauseRequired } from './attention-firewall.js';
const firewall = new AttentionFirewall('browser');
process.umask(0o077);
if (process.platform === 'darwin' && Buffer.byteLength(socketPath) > 103)
  throw Error(
    'Unix socket path is too long; set a shorter AGENTLANE_STATE_DIR in native launcher and MCP environment',
  );
await mkdir(stateDir, { recursive: true, mode: 0o700 });
const stat = await lstat(stateDir);
if (!stat.isDirectory() || stat.isSymbolicLink() || stat.uid !== process.getuid())
  throw Error('Unsafe state directory');
await chmod(stateDir, 0o700);
const store = await openBrokerStore(stateDir).catch(async (error) => {
  const code =
    error instanceof BrokerAlreadyRunningError
      ? 'BROKER_ALREADY_RUNNING'
      : 'JOURNAL_STARTUP_FAILED';
  await new Promise((done) =>
    process.stdout.write(nativeFrame({ event: 'startupFailed', code }), done),
  );
  throw error;
});
// Do not unlink an existing socket: another Chrome profile may own it.
const pending = new Map();
const captures = new CaptureQueue(() => {
  let count = 0;
  for (const request of pending.values()) count += captureCost(request.op);
  return count;
});
// A scoped open consumes a one-use authorization. Wait for short rate
// refills before dispatch, without acquiring a screenshot slot or sampling
// compositor capacity. The same firewall still charges every admitted open.
const scopedOpens = new CaptureQueue(
  () => 0,
  () => 1,
  refillWaitMs,
);
const recoveryStatuses = new Set();
const recoveryWaiters = new Map();
const deferredReceipts = new Map();
const deferredClosures = new Set();
const deferredRevocations = new Set();
const clients = new Set();
const clientLimit = 64;
const negotiationMs = 5000;
const recoveryLimit = 2;
const recoveryNegotiationLimit = 16;
const recoveryNegotiationMs = 500;
const recoveryFirstRequestMs = 400;
const transientRecoveryMs = 60000;
let recoveryNegotiations = 0;
let recoveryConnections = 0;
let establishedClients = 0;
let stopping = false;
const leases = new Map();
// Persistent owners are bounded by the registry. Transient owners retain their
// allowance for the lifetime of the existing, bounded surface recovery witness.
const persistentCommandOwners = new Map();
const recentTransientOwners = new Map();
const ordinaryPoolFull = () => clients.size - recoveryConnections >= clientLimit;
const recoveryConnectionAvailable = () =>
  !ordinaryPoolFull() || recoveryConnections < recoveryLimit;
function admitRecoveryWaiters() {
  if (stopping) return;
  while (recoveryWaiters.size && recoveryConnectionAvailable()) {
    const [session, admit] = recoveryWaiters.entries().next().value;
    recoveryWaiters.delete(session);
    admit();
  }
}
function journalUnavailable(message) {
  return new CoordinationError('BROWSER_JOURNAL_UNAVAILABLE', message, {
    retrySafe: true,
    recovery: 'Wait for the browser journal before submitting a new action.',
  });
}
function recordAdmission(session, requestId, operation, markOpened, beforeCommit, intent) {
  try {
    return store.start(session, requestId, operation, markOpened, beforeCommit, intent);
  } catch (error) {
    if (error instanceof CoordinationError) throw error;
    throw journalUnavailable('Browser journal could not record this request before dispatch.');
  }
}
function resolvePersistentSession(credential, environment, returning) {
  try {
    return returning
      ? store.returningSession(credential, environment)
      : store.resolveSession(credential, environment);
  } catch (error) {
    if (error.code !== 'ERR_SQLITE_ERROR') throw error;
    throw journalUnavailable(
      'Browser journal could not confirm the persistent session. No browser operation was dispatched.',
    );
  }
}
function takePending(id) {
  const request = pending.get(id);
  if (!request) return;
  pending.delete(id);
  if (captureCost(request.op)) captures.wake();
  recoveryStatuses.delete(id);
  clearTimeout(request.timer);
  return request;
}
function interruptedState(operation) {
  return ['screenshot', 'structure', 'semantic', 'semanticReview', 'status'].includes(operation)
    ? 'FAILED'
    : 'OUTCOME_UNKNOWN';
}
function finishInterrupted(id, request) {
  if (!request.journaled) return;
  const state = interruptedState(request.op);
  try {
    store.finish(id, state);
  } catch {
    // Cleanup must reach Chrome even when SQLite cannot currently record a receipt.
    deferredReceipts.set(id, { state });
  }
}
function restoreReceipts() {
  try {
    store.reconcile(deferredReceipts, deferredClosures, deferredRevocations);
    deferredReceipts.clear();
    deferredClosures.clear();
    deferredRevocations.clear();
  } catch {
    throw journalUnavailable(
      'Browser journal could not reconcile earlier operations. This request was not dispatched.',
    );
  }
}
const send = (m) => process.stdout.write(nativeFrame(m));
const decoder = new NativeDecoder();
process.stdin.pipe(decoder);
let journalEnabled = false;
let collaboration = false;
let companionOpenFence = false;
let companionAdoptFence = false;
let readOnlyObservation = false;
let captureFenceSupported = false;
let scopedBrowser = false;
let scopedRecords = false;
let scopedReceipts = false;
let receiptConsent = false;
let grantBinding;
function setGrantBinding(settings) {
  grantBinding =
    scopedBrowser && typeof settings === 'string' && /^[0-9a-f-]{36}$/.test(settings)
      ? Object.freeze({ connection: store.generation, settings })
      : undefined;
}
let environmentId;
decoder.on('data', (m) => {
  if (m.event === 'scopeSettings') {
    receiptConsent = scopedReceipts && m.receiptConsent === true;
    setGrantBinding(m.settingsVersion);
    return;
  }
  if (m.event === 'scopeCheck') {
    // The extension asks again before navigation or input. This is
    // independent of caller-controlled arguments and never completes a job.
    const p = pending.get(m.id);
    let allowed = false;
    if (
      ['open', 'navigate', 'semanticAction'].includes(p?.op) &&
      p.client.grant &&
      !p.confirmed &&
      p.session === m.session &&
      p.client.grant?.scope.id === m.scopeId &&
      !p.socket.destroyed
    ) {
      p.confirmed = true;
      try {
        p.client.grant.check();
        allowed = true;
      } catch {}
    }
    send({ event: 'scopeDecision', id: m.id, allowed });
    return;
  }
  if (
    m.event === 'disclosure' &&
    m.version === 2 &&
    /^[0-9a-f-]{36}$/.test(m.environmentId || '')
  ) {
    journalEnabled = true;
    collaboration = m.collaboration === 1;
    companionOpenFence = collaboration && m.companionOpenFence === 1;
    companionAdoptFence = collaboration && m.companionAdoptFence === 1;
    captureFenceSupported = collaboration && m.captureFence === 1;
    readOnlyObservation = collaboration && m.readOnlyObservation === 1;
    scopedBrowser = captureFenceSupported && m.scopedBrowser === 2;
    scopedRecords = scopedBrowser && m.scopedRecords === 1;
    scopedReceipts = scopedBrowser && m.scopedReceipts === 2;
    receiptConsent = scopedReceipts && m.receiptConsent === true;
    setGrantBinding(m.settingsVersion);
    environmentId = m.environmentId;
    send({ event: 'disclosureAccepted' });
    return;
  }
  const p = takePending(m.id);
  if (!p) return;
  const missingWitness =
    p.op === 'status' &&
    p.client.recover &&
    p.client.verifiedReturning &&
    m.recoveryWitnessAbsent === true &&
    m.result?.surface === null;
  const revokeVerification = missingWitness && p.client.persistent;
  if (missingWitness) {
    p.client.verifiedReturning = false;
    recentTransientOwners.delete(p.session);
  }
  // A lost outcome cannot become a known refusal through an omitted/default
  // flag. Normalize before both durable receipt and ownership decisions.
  if (m.error && m.details?.code === 'OPERATION_OUTCOME_UNKNOWN')
    m.details = { ...m.details, mayHaveExecuted: true, retrySafe: false };
  const closeMarker =
    p.client.persistent &&
    ((p.op === 'close' && m.result) ||
      (['open', 'adopt'].includes(p.op) && !p.priorOpened && m.details?.mayHaveExecuted === false));
  if (closeMarker) p.client.opened = false;
  if (m.result) {
    if (p.op === 'status' && !m.result.surfaceLookupUnavailable)
      p.client.surfaceId = m.result.surface?.id;
    else if (['open', 'adopt'].includes(p.op)) p.client.surfaceId = m.result.id;
    else if (p.op === 'close') {
      recentTransientOwners.delete(p.session);
      p.client.surfaceId = undefined;
      p.client.recover = false;
    }
  }
  if (p.journaled) {
    try {
      if (revokeVerification) store.reconcile([[m.id, { state: 'COMPLETED' }]], [], [p.session]);
      else
        store.finish(
          m.id,
          m.error ? (m.details?.mayHaveExecuted ? 'OUTCOME_UNKNOWN' : 'FAILED') : 'COMPLETED',
          closeMarker ? p.session : undefined,
        );
    } catch {
      deferredReceipts.set(m.id, {
        state: interruptedState(p.op),
        sessionToClose: closeMarker ? p.session : undefined,
      });
      if (closeMarker) deferredClosures.add(p.session);
      if (revokeVerification) deferredRevocations.add(p.session);
      if (['status', 'structure', 'semantic', 'semanticReview'].includes(p.op)) {
        p.journaled = false;
      } else {
        m = {
          id: m.id,
          error:
            'Operation acknowledgement could not be recorded; outcome is unknown. Do not replay.',
          details: {
            ...new CoordinationError(
              'OPERATION_OUTCOME_UNKNOWN',
              'Journal write failed after dispatch.',
              { mayHaveExecuted: true, operationId: m.id },
            ).details,
            operationIdSource: 'journal',
          },
        };
      }
    }
  } else {
    if (closeMarker) deferredClosures.add(p.session);
    if (revokeVerification) deferredRevocations.add(p.session);
  }
  if (m.result && ['open', 'close'].includes(p.op)) p.client.recover = false;
  p.client.busy = false;
  p.client.requestId = null;
  if (m.result && typeof m.result === 'object')
    m.result.coordination = {
      journal: p.journaled,
      connectionGeneration: store.generation,
      browserEnvironmentId: environmentId,
    };
  delete m.recoveryWitnessAbsent;
  // A pending read must not outlive a grant. Do not release captured pixels to
  // a client that was only authorized to consume an input frame.
  if (p.client.grant && m.result && p.op !== 'close') {
    let accepted = false;
    try {
      p.client.grant.check();
      accepted = true;
      if (p.op === 'screenshot' && !p.client.grant.scope.pixels) delete m.result.data;
      if (p.op === 'semantic') {
        const delivered = m.result.items?.length;
        m.result.items = m.result.items.filter((item) =>
          (p.semanticRoles ?? p.client.grant.scope.readRoles).includes(item.role),
        );
        if (!p.semanticRecords) delete m.result.groupSizes;
        else {
          const sizes = m.result.groupSizes;
          if (
            delivered !== m.result.items.length ||
            delivered > 96 ||
            !Array.isArray(sizes) ||
            sizes.length > p.client.grant.scope.records.limit ||
            sizes.some((size) => !Number.isInteger(size) || size <= 0 || size > 96) ||
            sizes.reduce((sum, size) => sum + size, 0) !== delivered
          )
            throw Error('Invalid grouped observation');
        }
      }
      if (p.op === 'status') m.result.offers = [];
    } catch {
      const effect = interruptedState(p.op) === 'OUTCOME_UNKNOWN';
      const invalid = accepted && p.op === 'semantic';
      const error = new CoordinationError(
        invalid ? 'OBSERVATION_INVALID' : effect ? 'OPERATION_OUTCOME_UNKNOWN' : 'GRANT_REVOKED',
        invalid ? 'Invalid scoped observation.' : 'Browser grant ended before acknowledgement.',
        { mayHaveExecuted: effect },
      );
      m = { error: error.message, details: error.details };
    }
  }
  if (!p.socket.destroyed) {
    const response = JSON.stringify({ ...m, id: p.requestId }) + '\n';
    if (missingWitness && p.releaseRecovery) p.releaseRecovery(response);
    else p.socket.write(response);
  }
});
const server = net.createServer((socket) => {
  socket.on('error', () => {});
  // Overflow sockets count separately until a returning capability is verified.
  let recoveryOnly = ordinaryPoolFull();
  if (recoveryOnly && recoveryNegotiations >= recoveryNegotiationLimit) return socket.destroy();
  if (recoveryOnly) recoveryNegotiations++;
  else clients.add(socket);
  socket.setEncoding('utf8');
  let session = randomUUID();
  const client = { busy: false, persistent: false, recover: false };
  const negotiationTimeout = recoveryOnly ? recoveryNegotiationMs : negotiationMs;
  const negotiationDeadline = performance.now() + negotiationTimeout;
  let waiting;
  let provisional = setTimeout(() => {
    if (waiting) refuseCapacity(waiting.id);
    else socket.destroy();
  }, negotiationTimeout).unref();
  let firstRecoveryTimer, firstRecoveryDeadline, grantTimer;
  let greeted = false;
  let waitForRecovery = false;
  let refusing = false;
  function clearWait() {
    if (waiting) recoveryWaiters.delete(waiting.session);
    waiting = undefined;
  }
  function endWithReply(response) {
    refusing = true;
    socket.end(response, () => socket.destroy());
  }
  function refuseCapacity(requestId) {
    clearWait();
    const message = 'The browser bridge has reached its connection limit.';
    const response = requestId
      ? {
          id: requestId,
          error: message,
          details: new CoordinationError('BROWSER_BROKER_CAPACITY', message, {
            retrySafe: true,
            recovery: 'Retry when a browser connection becomes available.',
          }).details,
        }
      : { event: 'capacity' };
    endWithReply(JSON.stringify(response) + '\n');
  }
  function establish() {
    if (!provisional) return;
    clearTimeout(provisional);
    provisional = undefined;
    if (recoveryOnly) {
      recoveryNegotiations--;
      recoveryConnections++;
      clients.add(socket);
      // Verification reserves a slot briefly while the caller submits its first operation.
      firstRecoveryDeadline = performance.now() + recoveryFirstRequestMs;
      firstRecoveryTimer = setTimeout(() => socket.destroy(), recoveryFirstRequestMs).unref();
    }
    establishedClients++;
  }
  function bindReturningClient(request, mayWait = false) {
    const { id, credential, transient, recover } = request;
    if (recoveryOnly && performance.now() >= negotiationDeadline) return refuseCapacity(id);
    if (transient && !collaboration) throw Error('Transient browser recovery is unavailable');
    const transientSession = transient
      ? 'temporary:' + createHash('sha256').update(environmentId).update(credential).digest('hex')
      : undefined;
    const recent = recentTransientOwners.get(transientSession);
    const recentOwner = recent?.expiresAt > performance.now() ? recent.owner : undefined;
    const record = transient
      ? {
          session: transientSession,
          opened: recoveryOnly ? Boolean(recentOwner) : recover,
        }
      : resolvePersistentSession(credential, environmentId, recoveryOnly);
    if (
      recoveryOnly &&
      (!record?.opened ||
        deferredClosures.has(record.session) ||
        deferredRevocations.has(record.session))
    )
      return refuseCapacity(id);
    if (leases.has(record.session) || recoveryWaiters.has(record.session))
      throw new CoordinationError(
        'SESSION_IN_USE',
        'This logical session already has a connected or waiting client.',
      );
    if (recoveryOnly && !recoveryConnectionAvailable()) {
      if (!mayWait) return refuseCapacity(id);
      waiting = { id, session: record.session };
      recoveryWaiters.set(record.session, () => {
        waiting = undefined;
        if (socket.destroyed) return;
        try {
          bindReturningClient(request);
        } catch (error) {
          reportError(error, id);
        }
      });
      return;
    }
    const opened = Boolean(record.opened) && !deferredClosures.has(record.session);
    // Verified command recovery is independent of which pool admitted the socket.
    const verifiedReturning =
      opened &&
      !deferredRevocations.has(record.session) &&
      (transient
        ? Boolean(recentOwner)
        : recoveryOnly || Boolean(resolvePersistentSession(credential, environmentId, true)));
    session = record.session;
    leases.set(session, socket);
    client.persistent = !transient;
    client.transient = transient;
    client.commandOwner = (transient ? recentOwner : persistentCommandOwners.get(session)) ?? {};
    if (!transient) persistentCommandOwners.set(session, client.commandOwner);
    client.opened = opened;
    client.recover = opened;
    client.verifiedReturning = verifiedReturning;
    // Admission class is finalized only after a verified overflow handshake.
    if (recoveryOnly && !ordinaryPoolFull()) {
      recoveryOnly = false;
      recoveryNegotiations--;
      clients.add(socket);
    }
    establish();
    socket.write(
      JSON.stringify({
        id,
        result: {
          sessionId: session,
          clientId: record.client,
          connectionGeneration: store.generation,
          browserEnvironmentId: environmentId,
          recoveryRequired: client.recover,
        },
      }) + '\n',
    );
  }
  function reportError(error, requestId) {
    const response =
      JSON.stringify({
        id: requestId,
        error: error.message,
        details: error.details || new CoordinationError('INVALID_REQUEST', error.message).details,
      }) + '\n';
    if (recoveryOnly && provisional) {
      refusing = true;
      socket.end(response, () => socket.destroy());
    } else socket.write(response);
  }
  let buffer = '';
  socket.on('data', (chunk) => {
    if (refusing) return;
    if (waiting) return socket.destroy();
    buffer += chunk.toString();
    if (Buffer.byteLength(buffer) > (recoveryOnly && provisional ? 4096 : browserRequestBytes)) {
      socket.destroy();
      return;
    }
    let end;
    while ((end = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, end);
      buffer = buffer.slice(end + 1);
      let requestId;
      try {
        const m = JSON.parse(line);
        requestId = m.id;
        if (client.busy)
          throw new CoordinationError(
            m.id === client.requestId ? 'OPERATION_IN_PROGRESS' : 'QUEUE_FULL',
            'One in-flight request per client; this request was not forwarded. The existing operation may still execute.',
            { mayHaveExecuted: m.id === client.requestId },
          );
        if (typeof m.id !== 'string' || m.id.length > 100) throw Error('Invalid request ID');
        if (firstRecoveryTimer && performance.now() >= firstRecoveryDeadline)
          return refuseCapacity(requestId);
        if (recoveryOnly && provisional) {
          if (m.op === '__hello') {
            if (greeted || !journalEnabled) return refuseCapacity();
            waitForRecovery = m.waitForRecovery === true;
            if (!waitForRecovery && !recoveryConnectionAvailable()) return refuseCapacity();
            greeted = true;
          } else if (m.op !== '__resume' || !greeted) return refuseCapacity(requestId);
        }
        if (m.op === '__hello') {
          socket.write(
            JSON.stringify({
              id: m.id,
              result: {
                protocol: 2,
                connectionGeneration: store.generation,
                journal: journalEnabled,
                collaboration,
                companionOpenFence,
                companionAdoptFence,
                ...(scopedBrowser ? { scopedBrowser: 2 } : {}),
                ...(grantBinding ? { grantBinding } : {}),
                ...(grantBinding && scopedReceipts ? { scopedReceipts: 2 } : {}),
                ...(scopedRecords ? { scopedRecords: 1 } : {}),
                ...(journalEnabled ? { browserEnvironmentId: environmentId } : {}),
              },
            }) + '\n',
          );
          continue;
        }
        if (m.op === '__grant') {
          if (
            client.used ||
            client.transient ||
            client.persistent ||
            !scopedBrowser ||
            !journalEnabled
          )
            throw new CoordinationError(
              'CAPABILITY_DENIED',
              'A new scoped browser connection is required.',
            );
          if (!grantBinding || m.args?.bindingVersion !== 1)
            throw new CoordinationError(
              'BROWSER_BRIDGE_UPGRADE_REQUIRED',
              'Reload the extension and use the matching broker and scoped SDK.',
            );
          if (m.args?.policy?.records !== undefined && !scopedRecords)
            throw new CoordinationError(
              'BROWSER_BRIDGE_UPGRADE_REQUIRED',
              'Article grouping needs a matching extension.',
            );
          client.grant = claimGrant(stateDir, environmentId, m.args, (needsReceipts) =>
            needsReceipts && !receiptConsent ? undefined : grantBinding,
          );
          // Expiry belongs to the host, including when the client goes idle.
          // The normal close handler fences pending work and releases the tab.
          grantTimer = setTimeout(
            () => socket.destroy(),
            Math.max(1, client.grant.scope.expiresAt - Date.now()),
          ).unref();
          client.used = true;
          establish();
          socket.write(JSON.stringify({ id: m.id, result: { bound: true } }) + '\n');
          continue;
        }
        if (m.op === '__resume') {
          if (client.persistent || client.transient || client.used)
            throw Error('Session identity is already bound');
          if (!journalEnabled)
            throw new CoordinationError(
              'BROWSER_BRIDGE_STARTING',
              'The browser bridge is awaiting extension setup. Persistent sessions require the updated extension and accepted disclosure.',
              {
                retrySafe: true,
                recovery: 'Call lane_open, then check extension setup if needed.',
              },
            );
          if (!/^[0-9a-f]{64}$/.test(m.args?.token || ''))
            throw Error('Invalid session capability');
          bindReturningClient(
            {
              id: m.id,
              credential: createHash('sha256').update(m.args.token).digest('hex'),
              transient: m.args.transient === true,
              recover: m.args.recover === true,
            },
            waitForRecovery,
          );
          if (refusing) return;
          if (waiting) {
            if (buffer) socket.destroy();
            return;
          }
          continue;
        }
        client.used = true;
        let commitOpen;
        if (client.grant)
          m.args = client.grant.allow(m.op, m.args, (commit) => {
            commitOpen = commit;
          });
        else if (scopedOperations.has(m.op))
          throw new CoordinationError('CAPABILITY_DENIED', 'A scoped browser grant is required.');
        if (m.op === 'open' && m.args?.companionParent?.requireBrokerFence && !companionOpenFence)
          throw new CoordinationError(
            'BROWSER_BRIDGE_UPGRADE_REQUIRED',
            'This browser connection did not confirm the companion startup guard.',
          );
        if (m.op === 'adopt' && m.args?.companionParent && !companionAdoptFence)
          throw new CoordinationError(
            'BROWSER_BRIDGE_UPGRADE_REQUIRED',
            'This browser connection did not confirm the companion adoption guard.',
          );
        if (['status', 'adopt', 'handoff'].includes(m.op) && !collaboration)
          throw new CoordinationError(
            'BROWSER_BRIDGE_UPGRADE_REQUIRED',
            'This extension does not support workspace sharing. Reload the updated extension and reconnect.',
          );
        if (client.recover && !['open', 'close', 'status'].includes(m.op))
          throw new CoordinationError(
            'SESSION_RECOVERY_REQUIRED',
            'Call lane_open to validate the surviving session before continuing.',
            {
              recovery:
                'Call lane_open with action status to inspect the surviving tab, then resume it before attempting new work.',
            },
          );
        const exactObservation =
          readOnlyObservation &&
          (m.op === 'structure' ||
            (m.op === 'screenshot' && m.args?.allowLaneSelection !== true && !m.args?.guardPoint));
        const expectedSurface =
          exactObservation || ['handoff', 'close'].includes(m.op) ? m.expectedSurface : undefined;
        if (expectedSurface && client.surfaceId && expectedSurface !== client.surfaceId)
          throw new CoordinationError(
            'TARGET_OWNERSHIP_CONFLICT',
            'The confirmed browser tab changed.',
          );
        const ordinaryCommandsFull = pending.size - recoveryStatuses.size >= clientLimit;
        const recoveryStatus =
          ordinaryCommandsFull && client.verifiedReturning && client.recover && m.op === 'status';
        if (ordinaryCommandsFull && (!recoveryStatus || recoveryStatuses.size >= recoveryLimit))
          throw new CoordinationError(
            'BROWSER_BROKER_CAPACITY',
            'The browser bridge has reached its in-flight request limit.',
            { retrySafe: true, recovery: 'Retry when a browser request finishes.' },
          );
        const guarded = browserPauseRequired(m.op);
        const pauseGeneration = guarded
          ? Object.hasOwn(m, 'pauseGeneration')
            ? m.pauseGeneration
            : firewall.pauseGeneration()
          : undefined;
        const fence = guarded ? () => firewall.requireAdmissionFence(pauseGeneration) : undefined;
        fence?.();
        const cost = captureCost(m.op);
        const queue = cost ? captures : client.grant && m.op === 'open' ? scopedOpens : null;
        const captureFence = cost && captureFenceSupported ? randomUUID() : undefined;
        // This gate may wait for the same owner's rate allowance. It must
        // stay synchronous and precede journaling and forwarding the command.
        const admit = () => {
          if (socket.destroyed || stopping)
            throw new CoordinationError(
              'OPERATION_CANCELLED',
              'Connection closed before admission.',
            );
          if (client.grant && !['close', 'status'].includes(m.op)) client.grant.check();
          if (queue) {
            fence();
            if (pending.size - recoveryStatuses.size >= clientLimit)
              throw new CoordinationError(
                'BROWSER_BROKER_CAPACITY',
                'The browser bridge has reached its in-flight request limit.',
                { retrySafe: true },
              );
          }
          firewall.require(m.op, {
            captureReserved: Boolean(cost),
            visualFrame: !client.grant && m.op === 'screenshot',
            multiplePeers: establishedClients >= 3,
            owner: client.commandOwner ?? client,
            competing: establishedClients > Number(!provisional),
          });
        };
        const dispatch = (admission) => {
          // A permit is consumed at submission. Retire the first-open
          // capability exactly once, before journaling or sending to Chrome.
          commitOpen?.();
          let journaled = journalEnabled;
          let inspectionOnly = false;
          const priorOpened = client.opened;
          const markOpened =
            client.persistent && (m.op === 'adopt' || (m.op === 'open' && !m.args?.resumeOnly));
          let id;
          if (journaled) {
            try {
              if (deferredReceipts.size || deferredClosures.size || deferredRevocations.size)
                restoreReceipts();
              id = recordAdmission(
                session,
                m.id,
                m.op,
                markOpened,
                fence,
                client.grant?.intentFor(m.op, m.args),
              );
            } catch (error) {
              // Observation on an exact surface cannot grant a token without a journal receipt.
              const knownSurface = expectedSurface && expectedSurface === client.surfaceId;
              if (
                error.details?.code !== 'BROWSER_JOURNAL_UNAVAILABLE' ||
                (m.op !== 'status' && !knownSurface)
              )
                throw error;
              journaled = false;
              inspectionOnly = exactObservation;
            }
          }
          id ??= randomUUID();
          establish();
          clearTimeout(firstRecoveryTimer);
          firstRecoveryTimer = undefined;
          if (markOpened) client.opened = true;
          client.busy = true;
          client.requestId = m.id;
          const timer = setTimeout(() => {
            const request = takePending(id);
            if (request) finishInterrupted(id, request);
            socket.destroy();
          }, 30000);
          // Session and routing ID are host-owned; caller cannot impersonate a lane.
          pending.set(id, {
            socket,
            timer,
            requestId,
            client,
            session,
            op: m.op,
            priorOpened,
            ...(m.op === 'semantic' && client.grant
              ? {
                  semanticRoles: [...(m.args.roles ?? client.grant.scope.readRoles)],
                  semanticRecords: m.args.records === true,
                }
              : {}),
            releaseRecovery: recoveryOnly ? endWithReply : undefined,
            journaled,
          });
          if (recoveryStatus) recoveryStatuses.add(id);
          if (m.protocol === 2 && journaled)
            socket.write(
              JSON.stringify({
                id: m.id,
                event: 'accepted',
                operationId: id,
                ...(client.grant && cost && admission ? { admission } : {}),
              }) + '\n',
            );
          send({
            id,
            session,
            op: m.op,
            args: m.args,
            scope: client.grant?.scope,
            persistent: client.persistent,
            transient: client.transient,
            pauseGeneration,
            expectedSurface,
            inspectionOnly,
            captureFence,
            recover: client.recover,
          });
        };
        if (queue) {
          // Record ownership in the worker before waiting for memory. This message
          // cannot capture a frame, select a tab or issue an input token.
          if (captureFence) send({ event: 'captureFence', session, captureFence });
          client.busy = true;
          client.requestId = m.id;
          queue.enqueue(
            socket,
            dispatch,
            (error) => {
              client.busy = false;
              client.requestId = null;
              if (!socket.destroyed) reportError(error, requestId);
            },
            cost,
            admit,
          );
        } else {
          admit();
          dispatch();
        }
      } catch (e) {
        reportError(e, requestId);
        if (refusing) return;
      }
    }
  });
  socket.on('close', () => {
    clearTimeout(grantTimer);
    captures.cancel(socket);
    scopedOpens.cancel(socket);
    try {
      client.grant?.cleanup();
    } catch {
      // A claim marker must survive an unsuccessful cleanup. It cannot be reused.
      console.error('Could not retire a spent browser grant.');
    }
    clearWait();
    const unusedRecovery = firstRecoveryTimer !== undefined;
    clearTimeout(firstRecoveryTimer);
    clients.delete(socket);
    if (provisional) {
      clearTimeout(provisional);
      if (recoveryOnly) recoveryNegotiations--;
      admitRecoveryWaiters();
      return;
    }
    establishedClients--;
    if (recoveryOnly) recoveryConnections--;
    if (client.transient && client.surfaceId) {
      recentTransientOwners.delete(session);
      recentTransientOwners.set(session, {
        expiresAt: performance.now() + transientRecoveryMs,
        owner: client.commandOwner,
      });
      if (recentTransientOwners.size > clientLimit)
        recentTransientOwners.delete(recentTransientOwners.keys().next().value);
    }
    for (const [id, p] of pending)
      if (p.socket === socket) {
        takePending(id);
        finishInterrupted(id, p);
      }
    if (leases.get(session) === socket) leases.delete(session);
    if (!unusedRecovery)
      send({
        id: randomUUID(),
        session,
        op: client.persistent || client.transient ? 'suspend' : 'disconnect',
      });
    admitRecoveryWaiters();
  });
});
// A crashed host leaves its socket file behind. Reclaim it only when nothing answers;
// a live socket belongs to another Chrome profile and is never touched.
function listen() {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(socketPath, () => {
      server.off('error', reject);
      resolve();
    });
  });
}
function isLive() {
  return new Promise((resolve) => {
    const probe = net.createConnection(socketPath);
    probe.setTimeout(1000, () => {
      probe.destroy();
      resolve(true);
    });
    probe.once('connect', () => (probe.destroy(), resolve(true)));
    probe.once('error', (e) => resolve(e.code !== 'ECONNREFUSED' && e.code !== 'ENOENT'));
  });
}
try {
  await listen();
} catch (e) {
  if (e.code !== 'EADDRINUSE') throw e;
  if (await isLive())
    throw Error(
      'Another AgentLane host is already running for this state directory (another Chrome profile?). Disable the extension there or set a different AGENTLANE_STATE_DIR.',
    );
  const info = await lstat(socketPath);
  if (!info.isSocket() || info.uid !== process.getuid()) throw Error('Unsafe stale socket path');
  await unlink(socketPath);
  await listen();
}
await chmod(socketPath, 0o600);
const boundSocket = await lstat(socketPath);
server.on('error', (e) => {
  console.error('AgentLane native host:', e.message);
  process.exit(1);
});
// Confirm readiness only after the owner-only socket is listening.
send({ event: 'ready', generation: store.generation, disclosureProtocol: 2 });
async function shutdown() {
  if (stopping) return;
  stopping = true;
  for (const c of clients) c.destroy();
  server.close();
  const current = await lstat(socketPath).catch(() => null);
  if (current?.ino === boundSocket.ino && current?.dev === boundSocket.dev)
    await unlink(socketPath).catch(() => {});
  store.close();
  process.exit();
}
process.stdin.on('end', shutdown);
decoder.on('error', shutdown);
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
