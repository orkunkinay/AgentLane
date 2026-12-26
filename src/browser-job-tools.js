import { resolve } from 'node:path';
import { z } from 'zod';
import { exactFields } from './stdio-transport.js';
import { BrowserClient } from './client.js';
import { ExecutionQueue } from './execution-queue.js';
import { stateDir } from './paths.js';
import { workflowSchema } from './browser-workflow.js';
import { AttentionFirewall } from './attention-firewall.js';
export function registerBrowserJobs(server, directory, admitted) {
  const probe = ExecutionQueue.openForOperator(directory);
  const { image: environment } = probe.db.prepare('SELECT image FROM grant_record').get();
  probe.close();
  const queue = new ExecutionQueue(directory, resolve(stateDir), environment, false, 'browser');
  const firewall = new AttentionFirewall('browser');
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
        return admitted('browser', name, context.signal, async (signal) => {
          if (guarded) firewall.requireAdmissionFence(generation);
          if (name === 'browser_control') firewall.requireJobControl(name, args.action);
          else firewall.require(name);
          return {
            content: [{ type: 'text', text: JSON.stringify(await run(args, signal, generation)) }],
          };
        });
      },
    );
  }
  tool(
    'browser_submit',
    'Submit a bounded workflow to the independent Chrome worker. Inputs require an exact observed screenshot SHA-256 and recipient origin. A mismatched image stops the task. Optional finalSha256 verifies final screenshot equality. Completed dispatch and result.verification are distinct. budgetMs bounds execution.',
    { id, workflow: workflowSchema, priority },
    async (a, signal, generation) => {
      signal.throwIfAborted();
      const bridge = new BrowserClient({ environment, ephemeral: true });
      try {
        await bridge.connect(signal);
      } finally {
        bridge.close();
      }
      signal.throwIfAborted();
      firewall.requireAdmissionFence(generation);
      firewall.require('browser_submit');
      return queue.submit(a.id, JSON.stringify(a.workflow), a.priority);
    },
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
