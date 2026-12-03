import { z } from 'zod';
import { createHash } from 'node:crypto';
import { BrowserClient } from './client.js';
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
export const workflowSchema = z.object({ url, steps: z.array(steps).min(1).max(12) }).strict();
export async function executeWorkflow(queue, job, environment, signal) {
  const plan = workflowSchema.parse(JSON.parse(job.script));
  const client = new BrowserClient({ environment, ephemeral: true });
  const frames = [];
  let opened = false;
  try {
    await client.call('open', { url: plan.url }, { signal });
    opened = true;
    let progress = 0;
    for (const step of plan.steps) {
      signal.throwIfAborted();
      queue.checkpoint(job, progress);
      if (step.action === 'navigate') await client.call('navigate', { url: step.url }, { signal });
      else {
        const shot = await client.call('screenshot', {}, { signal });
        const sha256 = createHash('sha256').update(Buffer.from(shot.data, 'base64')).digest('hex');
        frames.push({ step: progress, sha256 });
        if (step.sha256 && sha256 !== step.sha256)
          return { state: 'needs_review', result: { reason: 'observed frame changed', frames } };
        if (step.action === 'click')
          await client.call(
            'workflowClick',
            { frame: shot.frame, x: step.x, y: step.y, origin: step.origin },
            { signal },
          );
        if (step.action === 'fill')
          await client.call(
            'workflowFill',
            { frame: shot.frame, text: step.text, x: step.x, y: step.y, origin: step.origin },
            { signal },
          );
      }
      queue.checkpoint(job, ++progress);
    }
    return { state: 'completed', result: { frames } };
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
