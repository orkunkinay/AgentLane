import { z } from 'zod';
import { createHash } from 'node:crypto';
import { BrowserClient, browserPauseGeneration } from './client.js';
import { setTimeout as delay } from 'node:timers/promises';
const url = z.string().url().max(2048);
const digest = z.string().regex(/^[0-9a-f]{64}$/);
const point = {
  origin: z.string().url().max(2048),
  x: z.number().int().min(0).max(1099),
  y: z.number().int().min(0).max(759),
};
const steps = z.discriminatedUnion('action', [
  z.object({ action: z.literal('navigate'), url }).strict(),
  z.object({ action: z.literal('observe') }).strict(),
  z.object({ action: z.literal('verify'), sha256: digest }).strict(),
  z.object({ action: z.literal('click'), sha256: digest, ...point }).strict(),
  z
    .object({ action: z.literal('fill'), sha256: digest, ...point, text: z.string().max(2048) })
    .strict(),
]);
export const workflowSchema = z
  .object({
    url,
    steps: z.array(steps).min(1).max(12),
    finalSha256: digest.optional(),
    budgetMs: z.number().int().min(100).max(600000).optional(),
  })
  .strict();
export async function executeWorkflow(
  queue,
  job,
  environment,
  signal,
  {
    clientFactory = (options) => new BrowserClient(options),
    pauseGeneration = browserPauseGeneration(),
  } = {},
) {
  const plan = workflowSchema.parse(JSON.parse(job.script));
  const deadline = AbortSignal.timeout(plan.budgetMs ?? 120000);
  signal = AbortSignal.any([signal, deadline]);
  const client = clientFactory({ environment, ephemeral: true });
  const frames = [];
  // One admission generation covers the whole job, including observation waits.
  // A pause followed by resume cannot silently authorize its continuation.
  const call = (op, args = {}) => client.call(op, args, { signal, pauseGeneration });
  async function observe() {
    for (let attempt = 0; ; attempt++) {
      signal.throwIfAborted();
      try {
        return await call('screenshot');
      } catch (error) {
        // Opening/navigation can acknowledge before Chrome clears pendingUrl.
        // Re-observe only a definitively refused read. Never retry navigation,
        // input, transport failures, human-control or ownership refusals.
        if (
          error.details?.code !== 'OBSERVATION_REQUIRED' ||
          error.details.mayHaveExecuted !== false ||
          attempt >= 15
        )
          throw error;
        await delay(Math.min(50 * 2 ** Math.min(attempt, 3), 400), undefined, { signal });
      }
    }
  }
  let opened = false;
  let mutationPending = false;
  let progress = 0;
  let verified = false;
  try {
    signal.throwIfAborted();
    mutationPending = true;
    await call('open', { url: plan.url });
    opened = true;
    mutationPending = false;

    for (const step of plan.steps) {
      signal.throwIfAborted();
      queue.checkpoint(job, progress);
      verified = false;
      if (step.action === 'navigate') {
        mutationPending = true;
        await call('navigate', { url: step.url });
        mutationPending = false;
      } else {
        const shot = await observe();
        const sha256 = createHash('sha256').update(Buffer.from(shot.data, 'base64')).digest('hex');
        frames.push({ step: progress, sha256 });
        if (step.sha256 && sha256 !== step.sha256)
          return {
            state: 'needs_review',
            result: { reason: 'FRAME_CHANGED', frames, verification: { verified: false } },
          };
        if (step.action === 'verify') verified = true;
        if (['click', 'fill'].includes(step.action)) mutationPending = true;
        if (step.action === 'click')
          await call('workflowClick', {
            frame: shot.frame,
            x: step.x,
            y: step.y,
            origin: step.origin,
          });
        if (step.action === 'fill')
          await call('workflowFill', {
            frame: shot.frame,
            text: step.text,
            x: step.x,
            y: step.y,
            origin: step.origin,
          });
      }
      mutationPending = false;
      queue.checkpoint(job, ++progress);
    }
    if (plan.finalSha256) {
      signal.throwIfAborted();
      const shot = await observe();
      const sha256 = createHash('sha256').update(Buffer.from(shot.data, 'base64')).digest('hex');
      frames.push({ step: progress, sha256 });
      if (sha256 !== plan.finalSha256)
        return {
          state: 'needs_review',
          result: { frames, reason: 'POSTCONDITION_FAILED', verification: { verified: false } },
        };
      verified = true;
    }
    return {
      state: 'completed',
      result: {
        frames,
        verification: { verified, method: verified ? 'screenshot_sha256' : 'none' },
      },
    };
  } catch (error) {
    return {
      state: mutationPending ? 'outcome_unknown' : signal.aborted ? 'cancelled' : 'failed',
      result: {
        frames,
        progress,
        verification: { verified: false },
        reason: deadline.aborted
          ? 'BUDGET_EXCEEDED'
          : signal.aborted
            ? 'CANCELLED'
            : 'BROWSER_OPERATION_FAILED',
      },
    };
  } finally {
    // Disconnect also releases ephemeral ownership. Cleanup cannot change a verified outcome.
    // A lost connection cannot safely be reused to close a new session.
    try {
      if (opened && client.socket?.readyState === 'open')
        await client.call('close', {}, { signal });
    } catch {
      // Fall back to disconnecting this exact connection.
    } finally {
      client.close();
    }
  }
}
