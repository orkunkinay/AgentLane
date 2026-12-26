import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { CoordinationError } from '../extension/errors.js';

function describeTarget(id, { state, surfaceId }) {
  return { id, parent: 'primary', state, ...(surfaceId ? { surfaceId } : {}) };
}
function cancelledLaunch() {
  return new CoordinationError(
    'OPERATION_CANCELLED',
    'Companion launch was cancelled before opening a tab.',
  );
}

function interruptedLaunch(receipt) {
  // The child connection will be gone. A primary lane_open resume cannot
  // recover this tab. Preserve any journal identity for reconciliation.
  const error = new CoordinationError(
    receipt?.code ?? 'OPERATION_OUTCOME_UNKNOWN',
    'Companion startup was interrupted. Check Chrome setup for a surviving tab. Do not repeat the request.',
    {
      mayHaveExecuted: true,
      humanActionRequired: true,
      recovery:
        'Inspect the exact tab in Chrome setup. If it survived, take control and create a fresh offer before adopting it. Never replay the interrupted request.',
    },
  );
  error.details = { ...receipt, ...error.details };
  return error;
}

// Each child gets a separate broker-assigned connection. Handles never address Chrome tab IDs.
export class BrowserTargets {
  constructor(env) {
    this.env = { ...env };
    delete this.env.AGENTLANE_SESSION_FILE;
    this.targets = new Map();
    this.closed = false;
  }
  list() {
    return [...this.targets].map(([id, target]) => describeTarget(id, target));
  }
  async open(url, signal, { checkPrimary, parent, offerId }) {
    if (signal.aborted) throw cancelledLaunch();
    if (this.closed)
      throw new CoordinationError('RUNTIME_CONNECTION_ENDED', 'The runtime connection is closed.');
    if (this.targets.size >= 2)
      throw new CoordinationError('RESOURCE_BUSY', 'Background companion target limit reached.', {
        retrySafe: true,
        recovery: 'Close a companion you no longer need before opening another.',
      });
    const id = randomUUID();
    const client = new Client({ name: 'agentlane-companion-target', version: '1' });
    const target = { client, state: 'opening', busy: true, needsFrame: Boolean(offerId) };
    this.targets.set(id, target);
    client.onclose = () => this.targets.delete(id);
    let requestedOpen = false;
    try {
      await client.connect(
        new StdioClientTransport({
          command: process.execPath,
          args: [fileURLToPath(new URL('mcp.js', import.meta.url))],
          env: parent
            ? { ...this.env, AGENTLANE_COMPANION_PARENT: JSON.stringify(parent) }
            : this.env,
        }),
        { signal },
      );
      signal.throwIfAborted();
      if (this.closed) throw Error('Runtime closing.');
      let result = await checkPrimary?.();
      signal.throwIfAborted();
      if (this.closed) throw Error('Runtime closing.');
      if (!result) {
        requestedOpen = true;
        const arguments_ = offerId ? { action: 'adopt', offerId, url } : { url };
        try {
          result = await client.callTool({ name: 'lane_open', arguments: arguments_ }, undefined, {
            signal,
          });
        } catch {
          throw interruptedLaunch();
        }
      }
      if (result.isError) {
        const receipt = result.structuredContent;
        if (
          requestedOpen &&
          (receipt?.mayHaveExecuted || receipt?.code === 'OPERATION_OUTCOME_UNKNOWN')
        )
          throw interruptedLaunch(receipt);
        this.targets.delete(id);
        await client.close();
        return result;
      }
      if (!this.targets.has(id)) throw interruptedLaunch({ code: 'BROWSER_CONNECTION_LOST' });
      target.state = 'open';
      target.busy = false;
      if (typeof result.structuredContent?.id === 'string')
        target.surfaceId = result.structuredContent.id;
      return {
        content: [{ type: 'text', text: JSON.stringify(describeTarget(id, target)) }],
      };
    } catch (error) {
      this.targets.delete(id);
      await client.close();
      if (signal.aborted && !requestedOpen) throw cancelledLaunch();
      throw error;
    }
  }
  fence() {
    for (const target of this.targets.values()) target.needsFrame = true;
  }
  async call(id, name, args, signal) {
    const target = this.targets.get(id);
    if (!target)
      throw new CoordinationError(
        'CAPABILITY_DENIED',
        'Companion handle is unavailable to this runtime.',
        {
          recovery: 'Check Chrome setup to recover a surviving tab through an explicit offer.',
        },
      );
    if (target.state !== 'open' || target.busy || name === 'lane_open')
      throw Error('Target unavailable or busy.');
    if (target.needsFrame && (args.frame !== undefined || name === 'lane_navigate'))
      throw new CoordinationError(
        'OBSERVATION_REQUIRED',
        'Observe this target after handback or adoption before sending input or navigating.',
      );
    target.busy = true;
    try {
      const result = await target.client.callTool({ name, arguments: args }, undefined, { signal });
      if (
        !result.isError &&
        !result.structuredContent?.observationOnly &&
        name === 'lane_screenshot' &&
        args.format !== 'structure'
      )
        target.needsFrame = false;
      if (!result.isError && name === 'lane_close') {
        this.targets.delete(id);
        await target.client.close();
      }
      return result;
    } finally {
      target.busy = false;
    }
  }
  async close() {
    this.closed = true;
    await Promise.allSettled([...this.targets.values()].map((t) => t.client.close()));
    this.targets.clear();
  }
}
