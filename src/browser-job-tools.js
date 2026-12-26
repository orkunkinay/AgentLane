import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import { CoordinationError } from '../extension/errors.js';
import { exactFields } from './stdio-transport.js';
import { BrowserClient } from './client.js';
import { ExecutionQueue, QueueWriteBusy } from './execution-queue.js';
import { stateDir } from './paths.js';
import { workflowSchema } from './browser-workflow.js';
import { AttentionFirewall } from './attention-firewall.js';

async function waitForWrite(previous, signal) {
  signal.throwIfAborted();
  if (!previous) return;
  let abort;
  const interrupted = new Promise((_, reject) => {
    abort = () =>
      reject(
        new CoordinationError(
          'OPERATION_CANCELLED',
          'Browser job request cancelled before queue admission.',
        ),
      );
    signal.addEventListener('abort', abort, { once: true });
  });
  try {
    await Promise.race([previous, interrupted]);
    signal.throwIfAborted();
  } finally {
    signal.removeEventListener('abort', abort);
  }
}

// Keep the same two-second lock budget without sleeping inside SQLite.
// Only synchronous local queue work is eligible. Never repeat the bridge
// handshake, admission charge or an operation with an uncertain outcome.
async function queueRequest(run, check, signal, readOnly) {
  const deadline = performance.now() + 2000;
  let refusal;
  for (let backoff = 10; ; backoff = Math.min(100, backoff * 2)) {
    if (signal.aborted)
      throw new CoordinationError(
        'OPERATION_CANCELLED',
        'Browser job request cancelled before queue admission.',
      );
    check();
    if (refusal && performance.now() >= deadline) throw refusal;
    try {
      return run();
    } catch (error) {
      if (error instanceof QueueWriteBusy) refusal = error;
      else if ([5, 6].includes(error?.errcode & 0xff)) {
        if (!readOnly)
          throw new CoordinationError(
            'OPERATION_OUTCOME_UNKNOWN',
            'The browser job queue could not confirm the write.',
            {
              mayHaveExecuted: true,
              recovery: 'Inspect the original job ID before taking further action.',
            },
          );
        refusal = new CoordinationError(
          'RESOURCE_BUSY',
          'The browser job queue could not be read.',
          {
            retrySafe: true,
          },
        );
      } else throw error;
    }
    const remaining = deadline - performance.now();
    if (remaining <= 0) throw refusal;
    try {
      await delay(Math.min(backoff, remaining), undefined, { signal });
    } catch (error) {
      if (!signal.aborted) throw error;
    }
  }
}

export function registerBrowserJobs(server, directory, admitted) {
  const probe = ExecutionQueue.openForOperator(directory);
  const { image: environment } = probe.db.prepare('SELECT image FROM grant_record').get();
  probe.close();
  const queue = new ExecutionQueue(directory, resolve(stateDir), environment, false, 'browser', {
    waitForLocks: false,
  });
  const firewall = new AttentionFirewall('browser');
  const writes = new Map();
  const id = z.string().uuid(),
    priority = z.number().int().min(-5).max(5).optional();
  function tool(name, description, inputSchema, run) {
    server.registerTool(
      'runtime_' + name,
      { description, inputSchema: exactFields(inputSchema) },
      (args, context) => {
        // Remember the pause epoch across both registry admission and the
        // browser handshake. Job inspection and stop controls stay available.
        const guarded =
          name === 'browser_submit' ||
          (name === 'browser_control' && ['resume', 'priority'].includes(args.action));
        const generation = guarded ? firewall.pauseGeneration() : undefined;
        const check = () => {
          if (guarded) firewall.requireAdmissionFence(generation);
        };
        const readOnly = name === 'browser_status';
        const previous = !readOnly && writes.get(args.id);
        // Reserve order before asynchronous admission or bridge negotiation.
        const request = admitted('browser', name, context.signal, async (signal) => {
          await waitForWrite(previous, signal);
          check();
          if (name === 'browser_control') firewall.requireJobControl(name, args.action);
          else firewall.require(name);
          if (name === 'browser_submit') {
            const bridge = new BrowserClient({ environment, ephemeral: true });
            try {
              await bridge.connect(signal);
            } finally {
              bridge.close();
            }
            signal.throwIfAborted();
            check();
            firewall.require(name);
          }
          const result = await queueRequest(() => run(args), check, signal, readOnly);
          return { content: [{ type: 'text', text: JSON.stringify(result) }] };
        });
        if (!readOnly) {
          // A cancelled waiter can return promptly while its predecessor still
          // runs. Preserve that predecessor in the ordering chain for successors.
          // Resolve to void so long chains do not retain prior job replies.
          const settled = Promise.allSettled([previous, request]).then(() => {
            if (writes.get(args.id) === settled) writes.delete(args.id);
          });
          writes.set(args.id, settled);
        }
        return request;
      },
    );
  }
  tool(
    'browser_submit',
    'Submit a bounded workflow to the independent Chrome worker. Inputs require an exact observed screenshot SHA-256 and recipient origin. A mismatched image stops the task. Optional finalSha256 verifies final screenshot equality. Completed dispatch and result.verification are distinct. budgetMs bounds execution.',
    { id, workflow: workflowSchema, priority },
    (a) => queue.submit(a.id, JSON.stringify(a.workflow), a.priority),
  );
  tool(
    'browser_status',
    'Read durable workflow progress and retained frame digests.',
    { id },
    (a) => queue.status(a.id),
  );
  tool(
    'browser_control',
    'Control queued background browser workflows.',
    { id, action: z.enum(['pause', 'resume', 'priority', 'cancel']), priority },
    (a) => queue.control(a.id, a.action, a.priority),
  );
  return queue;
}
