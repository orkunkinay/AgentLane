import { setTimeout as sleep } from 'node:timers/promises';
import { BrowserClient } from '../client.js';
import { stateDir } from '../paths.js';
import { issueGrant } from './grants.js';
import { denied } from './policy.js';

export async function chromeEnvironment({ signal } = {}) {
  const probe = new BrowserClient({ ephemeral: true });
  try {
    await probe.connect(signal);
    if (!probe.grantBinding || !probe.environment) throw denied('BROWSER_BRIDGE_UPGRADE_REQUIRED');
    return probe.environment;
  } finally {
    probe.close();
  }
}

export async function chromeBackend({ policy, environment, signal }) {
  let grant;
  const client = new BrowserClient({
    environment,
    grant: (binding) => (grant ??= issueGrant(stateDir, environment, policy, binding)),
    ephemeral: true,
  });
  let opened = false,
    handedOff = false,
    closed = false;
  const revoke = () => {
    try {
      grant?.revoke();
    } finally {
      client.close();
    }
  };
  try {
    await client.connect(signal);
  } catch (e) {
    revoke();
    throw e;
  }
  const call = async (op, args, ctx) => {
    ctx.check();
    const withdraw = grant?.permit?.(op, args);
    let reply;
    try {
      ctx.check();
      reply = await client.call(op, args, { signal: ctx.signal });
    } finally {
      withdraw?.();
    }
    // Keep the broker's authenticated mutation receipt even if cancellation
    // arrived in the same turn. Reads must still pass the post-reply fence.
    const acknowledged =
      ['semanticAction', 'open', 'navigate'].includes(op) ||
      (op === 'handoff' && reply?.handoffRequested === true);
    if (!acknowledged) ctx.check();
    return reply;
  };
  const params = ({ id, target, frame, revision, expect }) => ({
    id,
    target,
    frame,
    revision,
    ...(expect ? { expect } : {}),
  });
  async function review(request, ctx) {
    const pending = await call('semanticReview', params(request), ctx);
    if (pending.state !== 'waiting' || !pending.id) throw denied('APPROVAL_REQUIRED');
    let interval = 200;
    while (Date.now() < pending.expiresAt) {
      await sleep(interval, undefined, { signal: ctx.signal });
      interval = Math.min(interval + 100, 1000);
      const { surface } = await call('status', {}, ctx);
      if (surface?.control !== 'AGENT_CONTROL') throw denied('HUMAN_CONTROL');
      if (surface.review?.id !== pending.id) break;
      if (surface.review.state === 'approved') return true;
      if (surface.review.state === 'denied') return false;
    }
    throw denied('APPROVAL_EXPIRED');
  }
  return {
    async open(url, ctx) {
      const result = await call('open', { url }, ctx);
      if (!result.opened) throw denied('SESSION_RECOVERY_REQUIRED');
      opened = true;
    },
    captureAdmission: () => client.captureAdmission(),
    navigate: (url, ctx) => call('navigate', { url }, ctx),
    capture: (ctx) => call('screenshot', {}, ctx),
    read: (ctx) =>
      call(
        'semantic',
        {
          ...(ctx.readRoles === undefined ? {} : { roles: ctx.readRoles }),
          ...(ctx.records ? { records: true } : {}),
        },
        ctx,
      ),
    review,
    perform: (action, ctx) =>
      call(
        'semanticAction',
        action.mode === 'scroll'
          ? { direction: action.direction, frame: action.frame, revision: action.revision }
          : params(action),
        ctx,
      ),
    async handoff(ctx) {
      const result = await call('handoff', { reason: 'manual_review' }, ctx);
      if (result?.handoffRequested !== true) throw denied('HANDOFF_FAILED');
      handedOff = true;
      return { state: 'human' };
    },
    async waitForHandback(ctx) {
      while (true) {
        const { surface } = await call('status', {}, ctx);
        if (!surface) throw denied('SESSION_RECOVERY_REQUIRED');
        if (surface.control === 'AGENT_CONTROL') {
          handedOff = false;
          return { state: 'agent' };
        }
        if (!['HUMAN_CONTROL', 'HANDOFF_PENDING'].includes(surface.control))
          throw denied('HUMAN_CONTROL');
        await sleep(750, undefined, { signal: ctx.signal });
      }
    },
    revoke,
    async close() {
      if (closed) return;
      closed = true;
      try {
        // Disconnect from a confirmed human hold without requesting tab removal.
        // Closing would target a tab the operator now controls.
        if (opened && !handedOff && !client.callInProgress && client.socket?.readyState === 'open')
          await client.call('close');
      } finally {
        revoke();
      }
    },
  };
}
