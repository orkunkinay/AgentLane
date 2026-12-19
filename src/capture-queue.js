import { CoordinationError } from '../extension/errors.js';
import { sampleCaptureCapacity } from './memory-budget.js';

export const captureWaitMs = 12000;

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
  counters = { admitted: 0, cancelled: 0, expired: 0, sampleFailures: 0, waitMs: 0, maxWaitMs: 0 };

  stats() {
    const now = performance.now();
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

  constructor(active, sample = sampleCaptureCapacity, waitMs = captureWaitMs) {
    this.active = active;
    this.sample = sample;
    this.waitMs = waitMs;
  }

  enqueue(socket, dispatch, fail, cost = 1) {
    if (this.waiting.has(socket)) {
      fail(
        new CoordinationError(
          'QUEUE_FULL',
          'A browser observation is already waiting for this connection.',
        ),
      );
      return;
    }
    const enqueued = performance.now();
    this.waiting.set(socket, { dispatch, fail, cost, enqueued, deadline: enqueued + this.waitMs });
    this.wake();
  }

  cancel(socket) {
    if (this.waiting.delete(socket)) this.counters.cancelled++;
    if (!this.waiting.size) clearTimeout(this.timer);
  }

  wake() {
    if (this.running || !this.waiting.size) return;
    clearTimeout(this.timer);
    void this.drain();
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
      for (const [socket, entry] of this.waiting) {
        if (socket.destroyed) {
          this.waiting.delete(socket);
          continue;
        }
        if (performance.now() >= entry.deadline) {
          this.waiting.delete(socket);
          this.counters.expired++;
          const error = new CoordinationError(
            'RESOURCE_BUSY',
            'Browser memory capacity unavailable before deadline. Nothing was dispatched.',
            { retrySafe: true },
          );
          error.details.resource = { scope: 'shared', waitExpired: true };
          entry.fail(error);
          continue;
        }
        if (this.active() + entry.cost > capacity) break;
        this.waiting.delete(socket);
        const waited = performance.now() - entry.enqueued;
        this.counters.waitMs += waited;
        this.counters.maxWaitMs = Math.max(this.counters.maxWaitMs, waited);
        try {
          entry.dispatch();
          this.counters.admitted++;
        } catch (error) {
          entry.fail(error);
        }
      }
      const next = this.waiting.values().next().value;
      if (next) {
        this.timer = setTimeout(
          () => this.wake(),
          Math.min(this.backoff, next.deadline - performance.now()),
        );
      }
      this.backoff = next && !capacity ? Math.min(800, this.backoff * 2) : 100;
    } finally {
      this.running = false;
    }
  }
}
