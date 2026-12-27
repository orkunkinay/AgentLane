import { CoordinationError } from '../extension/errors.js';
import { sampleCaptureCapacity } from './memory-budget.js';

export const captureWaitMs = 12000;
export const refillWaitMs = 1750;

// Only the synchronous pre-dispatch policy gate can request a refill.
// Never infer replay safety from a journal, transport or executor error.
function refill(error) {
  const { code, mayHaveExecuted, retrySafe, resource } = error?.details ?? {};
  if (
    error instanceof CoordinationError &&
    code === 'RESOURCE_BUSY' &&
    retrySafe === true &&
    mayHaveExecuted === false &&
    !resource?.waitExpired &&
    ['owner', 'shared'].includes(resource?.scope) &&
    Number.isSafeInteger(resource.retryAfterMs) &&
    resource.retryAfterMs > 0
  )
    return resource;
}

// Bounded structure and document reads avoid compositor and PNG copies.
export function captureCost(operation) {
  if (operation === 'screenshot' || operation === 'semanticAction') return 1;
  if (['structure', 'semantic', 'downloadText', 'downloadBytes'].includes(operation)) return 0.5;
  return 0;
}

// One waiter per connected client. The broker's pending map is the only
// reservation ledger, so replies, disconnects and timeouts all release slots.
export class CaptureQueue {
  waiting = new Map();
  running = false;
  backoff = 100;
  counters = {
    admitted: 0,
    cancelled: 0,
    expired: 0,
    rateDeferrals: 0,
    rateExpired: 0,
    sampleFailures: 0,
    waitMs: 0,
    maxWaitMs: 0,
  };

  stats() {
    const now = this.clock();
    return {
      ...this.counters,
      waiting: this.waiting.size,
      oldestWaitMs: Math.max(
        0,
        ...Array.from(this.waiting.values(), (entry) => now - entry.enqueued),
      ),
      activeWeight: this.active(),
    };
  }

  constructor(
    active,
    sample = sampleCaptureCapacity,
    waitMs = captureWaitMs,
    clock = () => performance.now(),
  ) {
    this.active = active;
    this.sample = sample;
    this.waitMs = waitMs;
    this.clock = clock;
  }

  enqueue(socket, dispatch, fail, cost = 1, admit) {
    if (this.waiting.has(socket)) {
      fail(
        new CoordinationError(
          'QUEUE_FULL',
          'A browser observation is already waiting for this connection.',
        ),
      );
      return;
    }
    const enqueued = this.clock();
    this.waiting.set(socket, {
      dispatch,
      fail,
      cost,
      admit,
      enqueued,
      rateDeferrals: 0,
      deadline: enqueued + this.waitMs,
    });
    this.wake();
  }

  cancel(socket) {
    if (!this.waiting.delete(socket)) return;
    this.counters.cancelled++;
    if (!this.waiting.size) {
      clearTimeout(this.timer);
      this.backoff = 100;
    } else this.wake();
  }

  wake() {
    if (this.running || !this.waiting.size) return;
    clearTimeout(this.timer);
    this.#schedule(0);
  }

  #schedule(capacityWait) {
    // A release or enqueue can make capacity available immediately. Neither
    // can advance a rate refill. Wait for the first eligible owner, while
    // keeping every deadline live even behind a shared allowance shortage.
    const now = this.clock();
    let delay = Infinity,
      sharedWait = false;
    for (const [socket, entry] of this.waiting) {
      if (socket.destroyed) {
        delay = 0;
        break;
      }
      delay = Math.min(delay, entry.deadline - now);
      if (sharedWait) continue;
      if (entry.readyAt > now) {
        delay = Math.min(delay, entry.readyAt - now);
        sharedWait = entry.rateScope === 'shared';
      } else delay = Math.min(delay, capacityWait);
      if (delay <= 0) break;
    }
    if (!this.running && delay <= 0) void this.drain();
    else this.timer = setTimeout(() => this.wake(), Math.max(1, Math.ceil(delay)));
  }

  expire(socket, entry) {
    this.waiting.delete(socket);
    this.counters.expired++;
    if (entry.rateScope) this.counters.rateExpired++;
    const error = new CoordinationError(
      'RESOURCE_BUSY',
      'Browser capacity unavailable before deadline. Nothing was dispatched.',
      { retrySafe: true },
    );
    error.details.resource = { scope: entry.rateScope ?? 'shared', waitExpired: true };
    entry.fail(error);
  }

  async drain() {
    this.running = true;
    try {
      let capacity = 0;
      try {
        const sampled = await this.sample();
        if (Number.isFinite(sampled) && sampled >= 0) capacity = sampled;
        else this.counters.sampleFailures++;
      } catch {
        this.counters.sampleFailures++;
      }
      let blocked = false;
      for (const [socket, entry] of this.waiting) {
        if (socket.destroyed) {
          this.waiting.delete(socket);
          continue;
        }
        const now = this.clock();
        if (now >= entry.deadline) {
          this.expire(socket, entry);
          continue;
        }
        // An owner waiting for its private refill cannot block a ready peer.
        // Shared rate and memory shortages preserve FIFO among eligible owners.
        if (blocked) continue;
        if (entry.readyAt > now) {
          blocked = entry.rateScope === 'shared';
          continue;
        }
        if (this.active() + entry.cost > capacity) {
          blocked = true;
          continue;
        }
        try {
          entry.admit?.();
        } catch (error) {
          const rate = refill(error);
          if (rate) {
            if (!entry.rateScope) entry.deadline = Math.min(entry.deadline, now + refillWaitMs);
            entry.rateScope = rate.scope;
            entry.readyAt = now + rate.retryAfterMs;
            entry.rateDeferrals++;
            this.counters.rateDeferrals++;
            blocked = rate.scope === 'shared';
            continue;
          }
          this.waiting.delete(socket);
          entry.fail(error);
          continue;
        }
        // A slow local policy read can itself exhaust the remaining budget.
        const accepted = this.clock();
        if (accepted >= entry.deadline) {
          this.expire(socket, entry);
          continue;
        }
        this.waiting.delete(socket);
        const waited = accepted - entry.enqueued;
        this.counters.waitMs += waited;
        this.counters.maxWaitMs = Math.max(this.counters.maxWaitMs, waited);
        try {
          entry.dispatch({ queueMs: Math.round(waited), rateDeferrals: entry.rateDeferrals });
          this.counters.admitted++;
        } catch (error) {
          entry.fail(error);
        }
      }
      if (this.waiting.size) this.#schedule(this.backoff);
      this.backoff = this.waiting.size && !capacity ? Math.min(800, this.backoff * 2) : 100;
    } finally {
      this.running = false;
    }
  }
}
