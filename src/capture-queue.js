import { CoordinationError } from '../extension/errors.js';
import { sampleCaptureCapacity } from './memory-budget.js';

export const captureWaitMs = 12000;

// Bounded structure and document reads avoid compositor and PNG copies.
export function captureCost(operation) {
  if (operation === 'screenshot') return 1;
  if (['structure', 'downloadText', 'downloadBytes'].includes(operation)) return 0.5;
  return 0;
}

// One waiter per connected client. The broker's pending map is the only
// reservation ledger, so replies, disconnects and timeouts all release slots.
export class CaptureQueue {
  waiting = new Map();
  running = false;
  backoff = 100;

  constructor(active, sample = sampleCaptureCapacity, waitMs = captureWaitMs) {
    this.active = active;
    this.sample = sample;
    this.waitMs = waitMs;
  }

  enqueue(socket, dispatch, fail, cost = 1) {
    this.waiting.set(socket, { dispatch, fail, cost, deadline: performance.now() + this.waitMs });
    this.wake();
  }

  cancel(socket) {
    this.waiting.delete(socket);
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
      const capacity = await this.sample();
      for (const [socket, entry] of this.waiting) {
        if (socket.destroyed) {
          this.waiting.delete(socket);
          continue;
        }
        if (performance.now() >= entry.deadline) {
          this.waiting.delete(socket);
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
        try {
          entry.dispatch();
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
