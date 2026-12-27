import net from 'node:net';
import { randomBytes, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { socketPath } from './paths.js';
import { readSessionKey } from './session-key.js';
import { browserRequestBytes, ReplyLineDecoder } from './framing.js';
import { captureCost, captureWaitMs } from './capture-queue.js';
import { AttentionFirewall, browserPauseRequired } from './attention-firewall.js';
import { CoordinationError } from '../extension/errors.js';

const bridgeRecoveryMs = 5000;
const attention = new AttentionFirewall('browser');
export const browserPauseGeneration = () => attention.pauseGeneration();

function bridgeUnavailable(retrySafe = false) {
  return new CoordinationError(
    'BROWSER_CONNECTION_LOST',
    'Browser bridge unavailable. Call lane_open to wait for recovery. If lane_open still reports this error, use Connect browser or Create agent window in AgentLane setup.',
    {
      retrySafe,
      humanActionRequired: !retrySafe,
      recovery:
        'Use lane_open for connection recovery. If it still fails, check extension setup. Inspect a fresh screenshot before continuing any interrupted work.',
    },
  );
}

function requireUncancelled(signal) {
  if (signal?.aborted)
    throw new CoordinationError('OPERATION_CANCELLED', 'Operation cancelled before dispatch.');
}

// Complete validation before creating a pending operation, starting its
// timeout or claiming a tab. A local refusal must leave the lease usable.
function requestLine(request) {
  let line;
  try {
    line = JSON.stringify(request) + '\n';
  } catch {
    throw new CoordinationError(
      'INVALID_REQUEST',
      'Browser request must be JSON serializable. No operation was dispatched.',
      { recovery: 'Use JSON-compatible request values.' },
    );
  }
  if (Buffer.byteLength(line) > browserRequestBytes)
    throw new CoordinationError(
      'INVALID_REQUEST',
      'Browser request exceeds the 128 KiB transport limit. No operation was dispatched.',
      { recovery: 'Reduce the size of the request, including JSON encoding and metadata.' },
    );
  return line;
}

export class BrowserClient {
  #queue;
  #lifetime = new AbortController();

  captureAdmission() {
    return this.#queue && { ...this.#queue };
  }

  #recordAdmission({ queueMs, rateDeferrals } = {}) {
    if (
      !Number.isSafeInteger(queueMs) ||
      queueMs < 0 ||
      queueMs > captureWaitMs ||
      !Number.isSafeInteger(rateDeferrals) ||
      rateDeferrals < 0 ||
      rateDeferrals > captureWaitMs
    )
      return;
    const totals = (this.#queue ??= {
      admitted: 0,
      rateLimited: 0,
      rateDeferrals: 0,
      queueMs: 0,
      maxQueueMs: 0,
    });
    totals.admitted++;
    if (rateDeferrals) totals.rateLimited++;
    totals.rateDeferrals += rateDeferrals;
    totals.queueMs += queueMs;
    totals.maxQueueMs = Math.max(totals.maxQueueMs, queueMs);
  }

  constructor({ environment, ephemeral = false, transient = false, grant } = {}) {
    if (grant && (!ephemeral || transient || !environment))
      throw Error('Scoped connections require an exact ephemeral environment.');
    this.grant = grant;
    this.expectedEnvironment = environment;
    this.ephemeral = ephemeral;
    if (transient) this.transientKey = randomBytes(32).toString('hex');
  }
  #negotiate(socket, request) {
    const id = randomUUID();
    const line = requestLine({ id, ...request });
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => socket.destroy(), 5000);
      this.pending = {
        id,
        resolve,
        reject,
        timer,
        socket,
        control: true,
        hello: request.op === '__hello',
      };
      socket.write(line);
    });
  }
  async connect(signal) {
    signal = signal ? AbortSignal.any([signal, this.#lifetime.signal]) : this.#lifetime.signal;
    requireUncancelled(signal);
    if (this.connectionAttempt) return this.connectionAttempt;
    if (this.socket && !this.socket.destroyed && this.socket.readyState === 'open') return;
    this.sessionInfo = undefined;
    const socket = net.createConnection(socketPath);
    this.socket = socket;
    const abortNegotiation = () => socket.destroy();
    signal?.addEventListener('abort', abortNegotiation, { once: true });
    const requireNegotiatingSocket = () => {
      requireUncancelled(signal);
      if (socket.destroyed || socket.readyState !== 'open') throw bridgeUnavailable(true);
    };
    const lines = new ReplyLineDecoder();
    socket.on('error', () => {});
    socket.on('data', (chunk) => {
      if (this.socket !== socket) return;
      try {
        for (const line of lines.read(chunk)) {
          const p = this.pending;
          if (!p || p.socket !== socket) continue;
          const m = JSON.parse(line);
          if (p.hello && m.event === 'capacity') {
            this.pending = null;
            clearTimeout(p.timer);
            p.reject(
              new CoordinationError(
                'BROWSER_BROKER_CAPACITY',
                'The browser bridge has reached its connection limit.',
                { retrySafe: true, recovery: 'Retry when a browser connection becomes available.' },
              ),
            );
            socket.destroy();
            return;
          }
          // Unrelated/late acknowledgements must never complete a newer operation.
          if (m.id !== p.id) {
            if (p.hello) {
              this.pending = null;
              clearTimeout(p.timer);
              p.reject(
                new CoordinationError(
                  'BROWSER_BRIDGE_UPGRADE_REQUIRED',
                  'Restart the native browser bridge to load the updated source. No browser operation was dispatched.',
                ),
              );
              socket.destroy();
            }
            continue;
          }
          if (m.event === 'accepted') {
            if (p.operationId || typeof m.operationId !== 'string' || !m.operationId) continue;
            if (p.capture && m.admission) this.#recordAdmission(m.admission);
            p.operationId = m.operationId;
            continue;
          }
          this.pending = null;
          clearTimeout(p.timer);
          if (m.error) {
            const error = Error(m.error);
            // Preserve uncertainty before call() considers rolling back a tab
            // claim. A raw unknown code can arrive with a false or omitted flag.
            error.details =
              m.details?.code === 'OPERATION_OUTCOME_UNKNOWN'
                ? { ...m.details, mayHaveExecuted: true, retrySafe: false }
                : m.details;
            p.reject(error);
          } else p.resolve(m.result);
        }
      } catch {
        socket.destroy();
      }
    });
    socket.on('close', () => {
      const p = this.pending;
      if (p?.socket === socket) {
        clearTimeout(p.timer);
        this.pending = null;
        const readOnly = p.control || p.readOnly;
        const error = new CoordinationError(
          readOnly ? 'BROWSER_CONNECTION_LOST' : 'OPERATION_OUTCOME_UNKNOWN',
          p.control
            ? 'Browser bridge disconnected during session negotiation. No browser operation was dispatched.'
            : p.readOnly
              ? 'Browser bridge disconnected during observation. Check lane_open status after reconnecting.'
              : 'Browser bridge disconnected during the action. Its outcome is unknown; it was not retried. Call lane_open with action status, then resume the surviving tab and inspect it.',
          { mayHaveExecuted: !readOnly, operationId: p.operationId || p.id },
        );
        error.details.operationIdSource = p.operationId ? 'journal' : 'client-request';
        p.reject(error);
      }
    });
    this.connectionAttempt = new Promise((resolve, reject) => {
      socket.once('connect', resolve);
      socket.once('error', reject);
      socket.once('close', () => reject(Error('Connection closed before ready')));
    })
      .then(async () => {
        requireNegotiatingSocket();
        const greeting = await this.#negotiate(socket, {
          op: '__hello',
          waitForRecovery:
            !this.ephemeral && Boolean(process.env.AGENTLANE_SESSION_FILE || this.transientKey),
        });
        requireNegotiatingSocket();
        if (greeting?.protocol !== 2)
          throw new CoordinationError(
            'BROWSER_BRIDGE_UPGRADE_REQUIRED',
            'Restart the native browser bridge to load updated source. No browser operation was dispatched.',
          );
        this.environment = greeting.journal ? greeting.browserEnvironmentId : undefined;
        this.collaboration = greeting.collaboration === true;
        this.companionOpenFence = greeting.companionOpenFence === true;
        this.companionAdoptFence = greeting.companionAdoptFence === true;
        const bound = this.expectedEnvironment ?? this.transientEnvironment;
        if (bound && !this.environment)
          throw new CoordinationError(
            'BROWSER_BRIDGE_STARTING',
            'Waiting for the browser extension to identify its environment.',
            { retrySafe: true },
          );
        if (bound && bound !== this.environment)
          throw new CoordinationError(
            'SESSION_RECOVERY_FAILED',
            'The authorized browser environment changed. No operation was dispatched.',
          );
        this.scopedBrowser = greeting.scopedBrowser === 2;
        this.grantBinding = this.scopedBrowser ? greeting.grantBinding : undefined;
        if (this.grant) {
          if (!this.grantBinding || !this.environment)
            throw new CoordinationError(
              'BROWSER_BRIDGE_UPGRADE_REQUIRED',
              'Use matching source builds with settings-bound browser grants.',
            );
          // Issue at most one ticket on this client. Reconnecting must never
          // mint new authority after a lost or ambiguous acknowledgement.
          if (typeof this.grant === 'function') {
            const ticket = this.grant(this.grantBinding);
            if (ticket?.bindingVersion !== 1) throw Error('Invalid scoped browser ticket.');
            this.grant = ticket;
          }
          const { token, policy, bindingVersion } = this.grant;
          if (policy?.actions?.some((rule) => rule.receipt) && greeting.scopedReceipts !== 2)
            throw new CoordinationError(
              'BROWSER_BRIDGE_UPGRADE_REQUIRED',
              'Reload the matching extension and native host for receipt permits and reservations.',
            );
          if (policy?.records && greeting.scopedRecords !== 1)
            throw new CoordinationError(
              'BROWSER_BRIDGE_UPGRADE_REQUIRED',
              'Use a source build with article collection support.',
            );
          const bound = await this.#negotiate(socket, {
            op: '__grant',
            args: { token, policy, bindingVersion },
          });
          requireNegotiatingSocket();
          if (bound?.bound !== true)
            throw new CoordinationError(
              'CAPABILITY_DENIED',
              'The host did not confirm the browser grant.',
            );
        }
        if (this.ephemeral) return;
        const file = process.env.AGENTLANE_SESSION_FILE;
        const transient =
          !file && Boolean(this.transientKey && greeting.collaboration && greeting.journal);
        if (!file && !transient) return;
        let token;
        try {
          token = transient ? this.transientKey : await readSessionKey(file);
        } catch {
          throw new CoordinationError(
            'SESSION_CREDENTIAL_INVALID',
            'Session capability could not be read. Use an owner-only regular file created by scripts/create-session.mjs.',
          );
        }
        requireNegotiatingSocket();
        this.sessionInfo = await this.#negotiate(socket, {
          op: '__resume',
          args: { token, transient, recover: this.mayOwnTab === true },
        });
        requireNegotiatingSocket();
        if (transient) this.transientEnvironment = this.environment;
      })
      .catch((error) => {
        socket.destroy();
        requireUncancelled(signal);
        if (error.details) throw error;
        throw bridgeUnavailable(['ENOENT', 'ECONNREFUSED'].includes(error.code));
      })
      .finally(() => {
        signal?.removeEventListener('abort', abortNegotiation);
        this.connectionAttempt = null;
      });
    return this.connectionAttempt;
  }
  async connectForOpen(signal) {
    signal = signal ? AbortSignal.any([signal, this.#lifetime.signal]) : this.#lifetime.signal;
    const deadline = performance.now() + bridgeRecoveryMs;
    let interval = 100;
    while (!signal?.aborted) {
      try {
        await this.connect(signal);
        return;
      } catch (error) {
        const { code, retrySafe } = error.details || {};
        if (!retrySafe || !['BROWSER_CONNECTION_LOST', 'BROWSER_BRIDGE_STARTING'].includes(code))
          throw error;
        if (performance.now() >= deadline) throw bridgeUnavailable();
      }
      try {
        await delay(Math.min(interval, Math.max(0, deadline - performance.now())), undefined, {
          signal,
        });
      } catch (error) {
        if (!signal?.aborted) throw error;
      }
      interval = Math.min(interval * 2, 1000);
    }
    requireUncancelled(signal);
  }
  async call(op, args = {}, options = {}) {
    const signal = options.signal
      ? AbortSignal.any([options.signal, this.#lifetime.signal])
      : this.#lifetime.signal;
    requireUncancelled(signal);
    if (this.callInProgress) throw Error('Concurrent actions are not supported on one session');
    const guarded = browserPauseRequired(op);
    const expectedSurface = ['handoff', 'close', 'screenshot', 'structure'].includes(op)
      ? this.surfaceId
      : undefined;
    const pauseGeneration = guarded
      ? Object.hasOwn(options, 'pauseGeneration')
        ? options.pauseGeneration
        : browserPauseGeneration()
      : undefined;
    this.callInProgress = true;
    try {
      const id = randomUUID();
      const line = requestLine({ id, op, args, protocol: 2, pauseGeneration, expectedSurface });
      // Keep dispatch guards and lease tracking aligned with the serialized
      // request even if a caller reuses its options during negotiation.
      const resumeOnly = args.resumeOnly;
      const companionOpen = op === 'open' && args.companionParent?.requireBrokerFence;
      const companionAdopt = op === 'adopt' && args.companionParent;
      if (op === 'open' || op === 'status' || op === 'adopt') await this.connectForOpen(signal);
      else await this.connect(signal);
      requireUncancelled(signal);
      const socket = this.socket;
      if (socket.destroyed || socket.readyState !== 'open') throw bridgeUnavailable(true);
      if ((['status', 'adopt', 'handoff'].includes(op) || resumeOnly) && !this.collaboration)
        throw new CoordinationError(
          'BROWSER_BRIDGE_UPGRADE_REQUIRED',
          'Workspace collaboration requires the updated extension and native bridge.',
        );
      if (companionOpen && !this.companionOpenFence)
        throw new CoordinationError(
          'BROWSER_BRIDGE_UPGRADE_REQUIRED',
          'This browser connection did not confirm the companion startup guard.',
        );
      if (companionAdopt && !this.companionAdoptFence)
        throw new CoordinationError(
          'BROWSER_BRIDGE_UPGRADE_REQUIRED',
          'This browser connection did not confirm the companion adoption guard.',
        );
      if (guarded) attention.requireAdmissionFence(pauseGeneration);
      // A timed-out handback poll has no authority to disconnect a live
      // session. Drain its read on this socket before the next command.
      const handbackPoll = op === 'status' && options.handbackPoll === true;
      const abort = () => socket.destroy();
      if (!handbackPoll) signal?.addEventListener('abort', abort, { once: true });
      const claimsTab = op === 'adopt' || (op === 'open' && !resumeOnly);
      const previous = this.mayOwnTab;
      if (claimsTab) this.mayOwnTab = true;
      try {
        const result = await new Promise((resolve, reject) => {
          const timer = setTimeout(
            () => socket.destroy(),
            35000 + (captureCost(op) ? captureWaitMs : 0),
          );
          this.pending = {
            resolve,
            reject,
            timer,
            socket,
            id,
            handbackPoll,
            capture: Boolean(this.grant && captureCost(op)),
            readOnly: ['screenshot', 'structure', 'semantic', 'semanticReview', 'status'].includes(
              op,
            ),
          };
          socket.write(line);
        });
        if (op === 'close') {
          this.mayOwnTab = false;
          this.surfaceId = undefined;
        } else if (op === 'status' && !result.surfaceLookupUnavailable)
          this.surfaceId = result.surface?.id;
        else if (['open', 'adopt'].includes(op)) this.surfaceId = result.id;
        return result;
      } catch (error) {
        if (claimsTab && error.details?.mayHaveExecuted === false) this.mayOwnTab = previous;
        throw error;
      } finally {
        signal?.removeEventListener('abort', abort);
      }
    } finally {
      this.callInProgress = false;
    }
  }
  #recoverableLease() {
    return Boolean(
      this.environment &&
      this.sessionInfo?.sessionId &&
      this.sessionInfo.browserEnvironmentId === this.environment,
    );
  }
  // Called only when a handback poll is the sole queued command. Its
  // caller cancels negotiation, or waits for a released socket to close.
  releaseHandbackPoll() {
    const socket = this.socket;
    if (this.connectionAttempt || !socket || socket.destroyed) return { released: false };
    if (
      !this.pending?.handbackPoll ||
      this.pending.socket !== socket ||
      socket.readyState !== 'open' ||
      !this.#recoverableLease()
    )
      return;
    this.surfaceId = undefined;
    socket.destroy();
    return { released: true };
  }
  async release(signal) {
    requireUncancelled(signal);
    if (this.callInProgress || this.connectionAttempt)
      throw new CoordinationError(
        'RESOURCE_BUSY',
        'Wait for the browser request to finish before releasing the connection.',
        {
          retrySafe: true,
        },
      );
    const socket = this.socket;
    if (!socket || socket.destroyed || socket.readyState !== 'open') return { released: false };
    if (!this.#recoverableLease())
      throw new CoordinationError(
        'CAPABILITY_DENIED',
        'Releasing a connection while preserving its tab requires a recoverable browser session.',
      );

    const closed = new Promise((resolve) => socket.once('close', resolve));
    this.callInProgress = true;
    this.surfaceId = undefined;
    try {
      socket.destroy();
      await closed;
      return { released: true };
    } finally {
      this.callInProgress = false;
    }
  }
  close() {
    // Cancel work admitted before this close, including recovery sleeps. A
    // subsequent explicit call can still establish a fresh connection.
    const lifetime = this.#lifetime;
    this.#lifetime = new AbortController();
    lifetime.abort();
    this.socket?.destroy();
  }
}
