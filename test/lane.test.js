import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Lane } from '../extension/lane.js';
import { describeFailure } from '../extension/errors.js';
function fixture() {
  let serial = 0;
  const tabs = new Map();
  const calls = [];
  const window = { id: 7, focused: false, state: 'normal' };
  const api = {
    declarativeNetRequest: { getSessionRules: async () => [], updateSessionRules: async () => {} },
    windows: { get: async () => window },
    tabs: {
      create: async () => {
        const t = { id: ++serial, windowId: 7, active: false };
        tabs.set(t.id, t);
        return t;
      },
      get: async (id) => {
        if (!tabs.has(id)) throw Error('No tab');
        return tabs.get(id);
      },
      update: async (id, p) => {
        Object.assign(tabs.get(id), p);
        calls.push(['update', id, p]);
      },
      remove: async (id) => tabs.delete(id),
    },
    debugger: {
      attach: async () => {},
      detach: async () => {},
      sendCommand: async (t, m, p) => {
        calls.push([m, t.tabId, p]);
        if (m === 'Page.navigate')
          Object.assign(tabs.get(t.tabId), { url: p.url, status: 'complete' });
        if (m === 'Runtime.evaluate') return { result: { value: true } };
        return m === 'Page.captureScreenshot' ? { data: 'cG5n' } : {};
      },
    },
  };
  const lane = new Lane(api);
  lane.captureSettleMs = 0;
  lane.configure(7, ['https://example.com']);
  const run = (session, op, args = {}) => lane.run({ session, op, args });
  return { lane, run, window, tabs, calls };
}
test('explicit offers transfer one exact guarded tab to one agent without navigating', async () => {
  const f = fixture();
  const opened = await f.lane.run({
    session: 'human-staged',
    op: 'open',
    staged: true,
    args: { url: 'https://example.com/start' },
  });
  assert.equal(opened.control, 'HUMAN_CONTROL');
  assert.deepEqual((await f.run('a', 'status')).offers, []);
  await f.lane.offer('human-staged');
  const status = await f.run('a', 'status');
  const [offer] = status.offers;
  assert.equal(offer.surfaceId, opened.id);
  assert.equal(offer.origin, 'https://example.com');
  assert.equal(status.surface, null);
  const args = { offerId: offer.id, url: 'https://example.com/task' };
  const claims = await Promise.allSettled(['a', 'b'].map((id) => f.run(id, 'adopt', args)));
  assert.equal(claims[0].value.id, opened.id);
  assert.equal(claims[1].reason.details.code, 'TAB_OFFER_UNAVAILABLE');
  assert.equal(f.tabs.get(1).url, 'https://example.com/start');
  assert.equal(f.calls.filter(([method]) => method === 'Page.navigate').length, 1);
  assert.equal((await f.run('b', 'status')).surface, null);
  assert.deepEqual((await f.run('b', 'status')).offers, []);
});

async function offerWithAccess(f, stagedAccess) {
  await f.lane.run({
    session: 'human-staged',
    op: 'open',
    staged: true,
    args: { url: 'https://example.com/start' },
  });
  if (stagedAccess === 'observe') f.lane.setAccess('human-staged', stagedAccess);
  await f.lane.offer('human-staged');
  const [offer] = (await f.run('receiver', 'status')).offers;
  return { offerId: offer.id, url: offer.origin };
}

test('adoption keeps the stricter access of the staged tab and receiving owner', async () => {
  for (const stagedAccess of ['observe', 'interact']) {
    for (const receiverAccess of ['observe', 'interact']) {
      const f = fixture();
      const args = await offerWithAccess(f, stagedAccess);
      if (receiverAccess === 'observe') f.lane.policies.set('receiver', receiverAccess);
      const adopted = await f.run('receiver', 'adopt', args);
      const expected =
        stagedAccess === 'observe' || receiverAccess === 'observe' ? 'observe' : 'interact';
      assert.equal(adopted.access, expected);
      await f.run('receiver', 'close');
      if (expected === 'observe') {
        await assert.rejects(
          f.run('receiver', 'open', { url: args.url }),
          (e) => e.details.code === 'CAPABILITY_DENIED',
        );
      } else {
        const reopened = await f.run('receiver', 'open', { url: args.url });
        assert.equal(reopened.access, 'interact');
      }
    }
  }
});

test('a failed inherited policy write leaves a restricted offer available', async () => {
  const f = fixture();
  const args = await offerWithAccess(f, 'observe');
  f.lane.saveAccessPolicies = async () => {
    throw Error('Policy write failed');
  };
  await assert.rejects(f.run('receiver', 'adopt', args), /Policy write failed/);
  assert.equal(f.lane.policies.has('receiver'), false);
  assert.equal(f.lane.sessions.has('receiver'), false);
  assert.equal((await f.run('receiver', 'status')).offers[0].id, args.offerId);
  assert.equal(f.lane.sessions.get('human-staged').access, 'observe');
});

test('release during inherited policy persistence prevents adoption and preserves the tab', async () => {
  const f = fixture();
  const args = await offerWithAccess(f, 'observe');
  const entered = Promise.withResolvers();
  const unlock = Promise.withResolvers();
  const savedPolicies = [];
  f.lane.saveAccessPolicies = async () => {
    savedPolicies.push(f.lane.policies.get('receiver'));
    if (savedPolicies.length === 1) {
      entered.resolve();
      await unlock.promise;
    }
  };
  const rejected = assert.rejects(
    f.run('receiver', 'adopt', args),
    (error) => error.details?.code === 'TAB_OFFER_UNAVAILABLE' && !error.details.mayHaveExecuted,
  );
  await entered.promise;
  await f.lane.release('human-staged');
  unlock.resolve();
  await rejected;
  assert.deepEqual(savedPolicies, ['observe', undefined]);
  assert.equal(f.lane.sessions.size, 0);
  assert.equal(f.tabs.has(1), true);
});

test('an offer cannot publish a capability released during its checkpoint', async () => {
  const f = fixture();
  await f.run('a', 'open', { url: 'https://example.com/' });
  f.lane.suspend('a');
  await f.lane.pause('a');
  const owner = f.lane.sessions.get('a');
  const checkpoint = Promise.withResolvers();
  const save = Promise.withResolvers();
  f.lane.checkpoint = async () => {
    if (f.lane.sessions.get(owner.session) !== owner) return;
    checkpoint.resolve();
    await save.promise;
  };
  const offered = assert.rejects(
    f.lane.offer('a', 'https://example.com', {
      surfaceId: owner.surfaceId,
      controlEpoch: owner.controlEpoch,
    }),
    /Control changed before the tab offer could be published/,
  );
  await checkpoint.promise;
  await f.lane.release(owner.session);
  save.resolve();
  await offered;
  assert.equal(Boolean(owner.offered), false);
  assert.equal(f.tabs.has(1), true);
});

test('offers cannot be claimed after a move or while the tab is on a different origin', async () => {
  const f = fixture();
  await f.lane.run({
    session: 'human-staged',
    op: 'open',
    staged: true,
    args: { url: 'https://example.com/start' },
  });
  await f.lane.offer('human-staged');
  const [offer] = (await f.run('a', 'status')).offers;
  const args = { offerId: offer.id, url: 'https://example.com/' };
  f.tabs.get(1).pendingUrl = 'https://unapproved.example/';
  await assert.rejects(
    f.run('a', 'adopt', args),
    (error) => error.details?.code === 'TAB_OFFER_UNAVAILABLE',
  );
  delete f.tabs.get(1).pendingUrl;
  f.tabs.get(1).url = 'https://unapproved.example/';
  assert.deepEqual((await f.run('a', 'status')).offers, []);
  f.tabs.get(1).windowId = 99;
  f.lane.tabDetached(1);
  f.tabs.get(1).windowId = 7;
  f.tabs.get(1).url = 'https://example.com/start';
  await assert.rejects(f.run('a', 'adopt', args), /no longer available/);
  assert(f.tabs.has(1));
});

test('handoff is idempotent, survives suspension and requires observation after handback', async () => {
  const f = fixture();
  await f.run('a', 'open', { url: 'https://example.com/' });
  const shot = await f.run('a', 'screenshot');
  const request = await f.run('a', 'handoff', { reason: 'prefilled_form' });
  assert.equal(request.control, 'HUMAN_CONTROL');
  assert.equal(
    (await f.run('a', 'handoff', { reason: 'prefilled_form' })).intervention.id,
    request.intervention.id,
  );
  f.lane.suspend('a');
  assert.equal((await f.run('a', 'status')).surface.intervention.state, 'REQUESTED');
  await assert.rejects(
    f.run('a', 'open', { resumeOnly: true }),
    (error) =>
      /handback/.test(error.message) &&
      error.details?.code === 'HUMAN_CONTROL' &&
      error.details.mayHaveExecuted === false &&
      error.details.humanActionRequired === true &&
      /Chrome setup/.test(error.details.recovery),
  );
  await f.lane.resume('a');
  assert.equal((await f.run('a', 'open', { resumeOnly: true })).id, request.id);
  assert.equal((await f.run('a', 'status')).surface.intervention.state, 'RETURNED');
  await assert.rejects(f.run('a', 'click', { frame: shot.frame, x: 1, y: 1 }), /Stale/);
  assert.equal(f.calls.filter(([method]) => method === 'Page.navigate').length, 1);
});

test('a handback prepared before a new takeover cannot release that control', async () => {
  const f = fixture();
  const opened = await f.run('a', 'open', { url: 'https://example.com/' });
  await f.lane.pause('a');
  const saved = { surfaceId: opened.id, controlEpoch: f.lane.sessions.get('a').controlEpoch };
  await f.lane.resume('a', saved);
  await f.lane.pause('a');
  const owner = f.lane.sessions.get('a');
  await assert.rejects(f.lane.resume('a', saved), /Control changed/);
  assert.equal(owner.control, 'HUMAN_CONTROL');
  await f.lane.resume('a', { ...saved, controlEpoch: owner.controlEpoch });
  assert.equal(owner.control, 'AGENT_CONTROL');
});

test('a control confirmed for an earlier surface cannot reach its replacement', async () => {
  const f = fixture();
  const { id: old } = await f.run('a', 'open', { url: 'https://example.com/' });
  await f.run('a', 'close');
  const { id: replacement } = await f.run('a', 'open', { url: 'https://example.com/' });
  assert.notEqual(replacement, old);
  for (const op of ['handoff', 'close'])
    await assert.rejects(
      f.lane.run({ session: 'a', op, expectedSurface: old, args: { reason: 'manual_review' } }),
      (error) => error.details?.code === 'TARGET_OWNERSHIP_CONFLICT',
    );
  const { surface } = await f.run('a', 'status');
  assert.equal(surface.id, replacement);
  assert.equal(surface.control, 'AGENT_CONTROL');
});
test('capabilities isolate two sessions and never expose tab selection or raw CDP', async () => {
  const f = fixture();
  await f.run('a', 'open', { url: 'https://example.com/' });
  await f.run('b', 'open', { url: 'https://example.com/' });
  const shot = await f.run('a', 'screenshot');
  await assert.rejects(f.run('b', 'type', { frame: shot.frame, text: 'wrong' }), /Stale/);
  await assert.rejects(f.run('a', 'Runtime.evaluate'), /Unsupported/);
  await f.run('a', 'click', { frame: shot.frame, x: 10, y: 10 });
  assert(f.calls.filter((c) => c[0].startsWith('Input.')).every((c) => c[1] === 1));
  assert(!f.calls.some((c) => /bringToFront|activateTarget/.test(c[0])));
  await f.run('a', 'close');
  assert(f.tabs.has(2));
  assert(!f.tabs.has(1));
});
test('focus, minimization, moved tabs and stale observations fail closed', async () => {
  const f = fixture();
  await f.run('a', 'open', { url: 'https://example.com/' });
  f.window.focused = true;
  await assert.rejects(f.run('a', 'screenshot'), /paused/);
  f.window.focused = false;
  f.window.state = 'minimized';
  await assert.rejects(f.run('a', 'screenshot'), /minimized/);
  f.window.state = 'normal';
  const s = await f.run('a', 'screenshot');
  f.lane.invalidate(1);
  await assert.rejects(f.run('a', 'click', { frame: s.frame, x: 1, y: 1 }), /Stale/);
  f.tabs.get(1).windowId = 99;
  await assert.rejects(f.run('a', 'screenshot'), /revoked/);
});
test('invalid URLs and keys never reach privileged methods; queue survives errors', async () => {
  const f = fixture();
  for (const url of ['file:///etc/passwd', 'https://evil.test/', 'https://user:pass@example.com/'])
    await assert.rejects(f.run('a', 'open', { url }));
  await f.run('a', 'open', { url: 'https://example.com/' });
  const s = await f.run('a', 'screenshot');
  await assert.rejects(f.run('a', 'key', { frame: s.frame, key: 'Meta+L' }), /not allowed/);
  await f.run('a', 'screenshot');
  assert(f.tabs.has(1));
});

test('Tab is refused because native browser focus traversal can activate the lane', async () => {
  const f = fixture();
  await f.run('a', 'open', { url: 'https://example.com/' });
  const s = await f.run('a', 'screenshot');
  await assert.rejects(f.run('a', 'key', { frame: s.frame, key: 'Tab' }), /not allowed/);
  assert(!f.calls.some((c) => c[0] === 'Input.dispatchKeyEvent'));
});

test('disconnect cancels a queued mutation before dispatch', async () => {
  const f = fixture();
  await f.run('a', 'open', { url: 'https://example.com/' });
  const shot = await f.run('a', 'screenshot');
  let release;
  f.lane.tail = new Promise((r) => (release = r));
  const mutation = f.run('a', 'type', { frame: shot.frame, text: 'must-not-run' });
  const cleanup = f.lane.cancel('a');
  release();
  await assert.rejects(mutation, /disconnected/);
  await cleanup;
  assert(!f.calls.some((c) => c[0] === 'Input.insertText'));
  assert.equal(f.tabs.size, 0);
});
test('timed out renderer fences its owner without poisoning independent sessions', async () => {
  const f = fixture();
  await f.run('a', 'open', { url: 'https://example.com/' });
  f.lane.commandTimeoutMs = 5;
  const send = f.lane.api.debugger.sendCommand;
  f.lane.api.debugger.sendCommand = () => new Promise(() => {});
  await assert.rejects(f.run('a', 'screenshot'), (error) => {
    assert.equal(error.details.code, 'RENDERER_TIMEOUT');
    assert.equal(error.details.humanActionRequired, false);
    assert.equal(error.details.mayHaveExecuted, false);
    return /timed out/.test(error.message);
  });
  f.lane.api.debugger.sendCommand = send;
  await assert.rejects(f.run('a', 'screenshot'), (error) => {
    assert.equal(error.details.code, 'RENDERER_TIMEOUT');
    assert.equal(error.details.humanActionRequired, false);
    assert.equal(error.details.mayHaveExecuted, false);
    return /timed out/.test(error.message);
  });
  await f.run('b', 'open', { url: 'https://example.com/' });
});

test('detached sessions can close their owned tab without adopting anything', async () => {
  const f = fixture();
  await f.run('a', 'open', { url: 'https://example.com/' });
  f.lane.sessions.get('a').detached = true;
  await assert.rejects(f.run('a', 'screenshot'), /detached/);
  await f.run('a', 'close');
  assert.equal(f.tabs.size, 0);
});

test('only target_closed can reattach an exact still-owned live tab', async () => {
  const f = fixture();
  await f.run('a', 'open', { url: 'https://example.com/' });
  const s = f.lane.sessions.get('a');
  s.detached = true;
  s.detachReason = 'target_closed';
  await f.run('a', 'screenshot');
  assert.equal(s.detached, false);
  s.detached = true;
  s.detachReason = 'canceled_by_user';
  await assert.rejects(f.run('a', 'screenshot'), /canceled_by_user/);
});

test('read-only capture retries a provisional navigation surface without repeating input', async () => {
  const f = fixture();
  await f.run('a', 'open', { url: 'https://example.com/' });
  const original = f.lane.api.debugger.sendCommand;
  let attempts = 0;
  f.lane.api.debugger.sendCommand = async (t, m, p) => {
    if (m === 'Page.captureScreenshot' && attempts++ === 0)
      throw Error('Not attached to an active page');
    return original(t, m, p);
  };
  const s = await f.run('a', 'screenshot');
  assert(s.frame);
  assert.equal(attempts, 2);
  assert(!f.calls.some((c) => c[0].startsWith('Input.')));
});

test('an already staged tab needs no tab-strip edit while the human drags tabs', async () => {
  const f = fixture();
  await f.run('a', 'open', { url: 'https://example.com/' });
  await f.run('a', 'screenshot');
  f.lane.api.tabs.update = async () => {
    throw Error('Tabs cannot be edited right now (user may be dragging a tab).');
  };
  const shot = await f.run('a', 'screenshot');
  assert(shot.frame);
});
test('explicit tab-strip lock refusal retries before cleanup and retains ownership until removed', async () => {
  const f = fixture();
  await f.run('a', 'open', { url: 'https://example.com/' });
  let attempts = 0;
  f.lane.api.tabs.remove = async (id) => {
    assert(f.lane.sessions.has('a'));
    if (attempts++ === 0)
      throw Error('Tabs cannot be edited right now (user may be dragging a tab).');
    f.tabs.delete(id);
  };
  await f.run('a', 'close');
  assert.equal(attempts, 2);
  assert.equal(f.tabs.size, 0);
});

test('a screenshot spanning navigation is recaptured before a token is issued', async () => {
  const f = fixture();
  await f.run('a', 'open', { url: 'https://example.com/' });
  let captures = 0;
  const original = f.lane.api.debugger.sendCommand;
  f.lane.api.debugger.sendCommand = async (target, method, params) => {
    if (method !== 'Page.captureScreenshot') return original(target, method, params);
    captures++;
    if (captures === 1) f.lane.invalidate(1, 'Page.frameNavigated');
    return { data: 'capture-' + captures };
  };
  const shot = await f.run('a', 'screenshot');
  assert.equal(captures, 2);
  assert.equal(shot.data, 'capture-2');
  await f.run('a', 'type', { frame: shot.frame, text: 'current document only' });
});

test('late navigation in the observation settling interval causes a fresh capture', async () => {
  const f = fixture();
  f.lane.captureSettleMs = 15;
  await f.run('a', 'open', { url: 'https://example.com/' });
  let captures = 0;
  f.lane.api.debugger.sendCommand = async () => {
    captures++;
    if (captures === 1) setTimeout(() => f.lane.invalidate(1, 'Page.navigatedWithinDocument'), 1);
    return { data: 'capture-' + captures };
  };
  const shot = await f.run('a', 'screenshot');
  assert.equal(captures, 2);
  assert.equal(shot.data, 'capture-2');
});

test('navigation after a returned screenshot still blocks input and explains why', async () => {
  const f = fixture();
  await f.run('a', 'open', { url: 'https://example.com/' });
  const shot = await f.run('a', 'screenshot');
  f.lane.invalidate(1, 'Page.frameNavigated');
  await assert.rejects(
    f.run('a', 'type', { frame: shot.frame, text: 'must not dispatch' }),
    /Page.frameNavigated.*not dispatched/,
  );
  assert(!f.calls.some((c) => c[0] === 'Input.insertText'));
});

test('pending navigation revokes an existing frame and cannot mint its replacement', async () => {
  const f = fixture();
  await f.run('a', 'open', { url: 'https://example.com/' });
  const old = await f.run('a', 'screenshot');
  const tab = f.tabs.get(1);
  tab.pendingUrl = tab.url;
  await assert.rejects(
    f.run('a', 'screenshot'),
    (error) => error.details?.code === 'OBSERVATION_REQUIRED',
  );
  delete tab.pendingUrl;
  await assert.rejects(f.run('a', 'click', { frame: old.frame, x: 20, y: 20 }), /Stale/);
  const fresh = await f.run('a', 'screenshot');
  await f.run('a', 'click', { frame: fresh.frame, x: 20, y: 20 });
  assert.equal(
    f.calls.filter(
      ([method, , data]) => method === 'Input.dispatchMouseEvent' && data.type === 'mousePressed',
    ).length,
    1,
  );
});

test('navigation during the final ownership check never dispatches a key or leaves a release pending', async () => {
  const f = fixture();
  await f.run('a', 'open', { url: 'https://example.com/' });
  const shot = await f.run('a', 'screenshot');
  const get = f.lane.api.tabs.get;
  f.lane.api.tabs.get = async (id) => {
    const tab = await get(id);
    if (f.lane.sessions.get('a').releasePending) f.lane.invalidate(id, 'document start');
    return tab;
  };
  await assert.rejects(
    f.run('a', 'key', { frame: shot.frame, key: 'Enter' }),
    (error) => error.details?.code === 'OBSERVATION_REQUIRED' && !error.details.mayHaveExecuted,
  );
  assert(!f.calls.some(([method]) => method === 'Input.dispatchKeyEvent'));
  assert.equal((await f.run('a', 'screenshot')).inputState, 'idle');
});

test('continuous navigation returns a bounded observation error instead of a false token', async () => {
  const f = fixture();
  await f.run('a', 'open', { url: 'https://example.com/' });
  let captures = 0;
  f.lane.api.debugger.sendCommand = async () => {
    captures++;
    f.lane.invalidate(1, 'Page.frameNavigated');
    return { data: 'unstable' };
  };
  await assert.rejects(f.run('a', 'screenshot'), /kept navigating/);
  assert.equal(captures, 8);
  assert.equal(f.lane.sessions.get('a').frame, null);
});

test('selected policy checks open and navigate; explicit any permits HTTP(S) only', async () => {
  const f = fixture();
  await assert.rejects(f.run('a', 'open', { url: 'https://other.example/' }), /approved/);
  assert.equal(f.tabs.size, 0);
  await f.run('a', 'open', { url: 'https://example.com/' });
  await assert.rejects(f.run('a', 'navigate', { url: 'http://example.com/' }), /approved/);
  await assert.rejects(f.run('a', 'navigate', { url: 'https://example.com:8443/' }), /approved/);
  await f.run('a', 'navigate', { url: 'https://example.com/path' });
  await f.run('a', 'close');
  f.lane.configure(7, [], 'any');
  for (const url of [
    'file:///private',
    'chrome://settings',
    'javascript:alert(1)',
    'data:text/html,hi',
    'https://user:pass@example.com/',
  ]) {
    await assert.rejects(f.run('a', 'open', { url }));
  }
  assert.equal(f.tabs.size, 0);
  await f.run('a', 'open', { url: 'https://other.example/' });
  await f.run('a', 'navigate', { url: 'http://another.example:8080/path' });
  for (const url of [
    'file:///private',
    'chrome://settings',
    'javascript:alert(1)',
    'data:text/html,hi',
    'https://user:pass@example.com/',
  ]) {
    await assert.rejects(f.run('a', 'navigate', { url }));
  }
  await assert.rejects(
    f.run('human', 'navigate', { url: 'https://example.com/', tabId: 1 }),
    /No owned/,
  );
  f.window.focused = true;
  await assert.rejects(f.run('a', 'navigate', { url: 'https://example.com/' }), /paused/);
  f.window.focused = false;
  f.tabs.values().next().value.windowId = 99;
  await assert.rejects(f.run('a', 'navigate', { url: 'https://example.com/' }), /revoked/);
});

test('empty or unknown policy cannot reconfigure a lane to unrestricted access', () => {
  const f = fixture();
  assert.throws(() => f.lane.configure(7, []));
  assert.throws(() => f.lane.configure(7, ['https://example.com'], 'unknown'));
  assert.equal(f.lane.mode, 'selected');
});

test('unsupported in-page select rendering fails before navigation and releases the tab', async () => {
  const f = fixture();
  const command = f.lane.api.debugger.sendCommand;
  f.lane.api.debugger.sendCommand = async (target, method, params) =>
    method === 'Runtime.evaluate' ? { result: { value: false } } : command(target, method, params);
  await assert.rejects(f.run('a', 'open', { url: 'https://example.com/' }), /Update Chrome/);
  assert.equal(f.tabs.size, 0);
  assert.equal(f.lane.sessions.size, 0);
  assert(!f.calls.some(([method]) => method === 'Page.navigate'));
});

test('picker conflict fails closed and consumes the input frame without a focus fallback', async () => {
  const f = fixture();
  await f.run('a', 'open', { url: 'https://example.com/' });
  const shot = await f.run('a', 'screenshot');
  const command = f.lane.api.debugger.sendCommand;
  f.lane.api.debugger.sendCommand = async (target, method, params) => {
    if (method === 'Input.dispatchMouseEvent' && params.type === 'mousePressed')
      f.lane.sessions.get('a').pickerBlocked = true;
    return command(target, method, params);
  };
  await assert.rejects(
    f.run('a', 'click', { frame: shot.frame, x: 10, y: 10 }),
    /picker was blocked/,
  );
  await assert.rejects(f.run('a', 'click', { frame: shot.frame, x: 10, y: 10 }), /Stale/);
  assert.equal(f.window.focused, false);
});

test('iframe preparation is confined to children of a still-owned tab', async () => {
  const f = fixture();
  await f.run('a', 'open', { url: 'https://example.com/' });
  const sent = [];
  const command = f.lane.api.debugger.sendCommand;
  f.lane.api.debugger.sendCommand = async (target, method, params) => {
    sent.push({ target, method, params });
    return command(target, method, params);
  };
  f.lane.attachFrame({ tabId: 99 }, { sessionId: 'human-frame', targetInfo: { type: 'iframe' } });
  f.lane.attachFrame({ tabId: 1 }, { sessionId: 'other-tab', targetInfo: { type: 'page' } });
  assert.equal(sent.length, 0);
  f.lane.attachFrame({ tabId: 1 }, { sessionId: 'child-frame', targetInfo: { type: 'iframe' } });
  await Promise.all([...f.lane.framePreparations]);
  assert(sent.length > 0);
  assert(sent.every(({ target }) => target.tabId === 1 && target.sessionId === 'child-frame'));
  assert(sent.some(({ method }) => method === 'Runtime.runIfWaitingForDebugger'));
  f.tabs.get(1).windowId = 99;
  sent.length = 0;
  f.lane.attachFrame({ tabId: 1 }, { sessionId: 'moved-frame', targetInfo: { type: 'iframe' } });
  await Promise.allSettled([...f.lane.framePreparations]);
  assert.equal(sent.length, 0);
});

test('closing/recreating the lane revokes tabs and frames while preserving website policy', async () => {
  const f = fixture();
  await f.run('a', 'open', { url: 'https://example.com' });
  const shot = await f.run('a', 'screenshot');
  f.lane.windowRemoved(99);
  assert.equal(f.lane.sessions.size, 1, 'unrelated human windows do not reset the lane');
  f.lane.windowRemoved(7);
  assert.equal(f.lane.sessions.size, 0);
  assert.equal(f.lane.windowId, null);
  assert.deepEqual(f.lane.origins, ['https://example.com']);
  f.lane.configure(7, ['https://example.com']);
  await assert.rejects(f.run('a', 'screenshot'), /call lane_open/);
  await f.run('a', 'open', { url: 'https://example.com' });
  await assert.rejects(f.run('a', 'click', { frame: shot.frame, x: 10, y: 10 }), /Stale/);
  f.window.focused = true;
  await assert.rejects(f.run('a', 'screenshot'), /paused/);
});

test('an input interrupted by window recreation cannot continue or poison the replacement lane', async () => {
  const f = fixture();
  await f.run('a', 'open', { url: 'https://example.com' });
  const shot = await f.run('a', 'screenshot');
  const send = f.lane.api.debugger.sendCommand;
  let release;
  let started;
  const pressed = new Promise((resolve) => {
    started = resolve;
  });
  f.lane.api.debugger.sendCommand = async (target, method, params) => {
    if (method === 'Input.dispatchMouseEvent' && params.type === 'mousePressed') {
      started();
      await new Promise((resolve) => {
        release = resolve;
      });
    }
    return send(target, method, params);
  };
  const click = f.run('a', 'click', { frame: shot.frame, x: 10, y: 10 });
  await pressed;
  f.lane.windowRemoved(7);
  f.lane.configure(7, ['https://example.com']);
  release();
  await assert.rejects(click, /previous action was not continued/);
  assert(
    !f.calls.some(
      ([method, , params]) =>
        method === 'Input.dispatchMouseEvent' && params.type === 'mouseReleased',
    ),
  );
  assert.equal(f.lane.failed, null);
  await f.run('a', 'open', { url: 'https://example.com' });
});

test('a delayed timeout from a closed lane does not poison the reopened lane', async () => {
  const f = fixture();
  let detachments = 0;
  f.lane.api.debugger.detach = async () => {
    detachments++;
  };
  await f.run('a', 'open', { url: 'https://example.com' });
  f.lane.commandTimeoutMs = 10;
  const send = f.lane.api.debugger.sendCommand;
  let entered;
  const dispatched = new Promise((resolve) => {
    entered = resolve;
  });
  f.lane.api.debugger.sendCommand = () => {
    entered();
    return new Promise(() => {});
  };
  const pending = f.lane.command(f.lane.sessions.get('a'), 'Page.captureScreenshot');
  await dispatched;
  f.lane.windowRemoved(7);
  f.lane.configure(7, ['https://example.com']);
  await assert.rejects(pending, /timed out/);
  assert.equal(f.lane.failed, null);
  assert.equal(detachments, 0, 'late timeout does not detach a replacement or reclaimed tab');
  f.lane.api.debugger.sendCommand = send;
  await f.run('a', 'open', { url: 'https://example.com' });
});

test('actions queued before a lane is recreated are not dispatched in the new window', async () => {
  const f = fixture();
  let release;
  f.lane.tail = new Promise((resolve) => {
    release = resolve;
  });
  const oldOpen = f.run('a', 'open', { url: 'https://example.com' });
  f.lane.windowRemoved(7);
  f.lane.configure(7, ['https://example.com']);
  release();
  await assert.rejects(oldOpen, /queued; it was not dispatched/);
  assert.equal(f.tabs.size, 0);
  await f.run('a', 'open', { url: 'https://example.com' });
  assert.equal(f.tabs.size, 1);
});

test('replacement during an asynchronous window check cannot redirect an old open request', async () => {
  const f = fixture();
  const get = f.lane.api.windows.get;
  let release;
  let started;
  const inspecting = new Promise((resolve) => {
    started = resolve;
  });
  f.lane.api.windows.get = async () => {
    started();
    await new Promise((resolve) => {
      release = resolve;
    });
    return f.window;
  };
  const oldOpen = f.run('a', 'open', { url: 'https://example.com' });
  await inspecting;
  f.lane.windowRemoved(7);
  f.lane.configure(7, ['https://example.com']);
  release();
  await assert.rejects(oldOpen, /action was not dispatched/);
  assert.equal(f.tabs.size, 0);
  f.lane.api.windows.get = get;
  await f.run('a', 'open', { url: 'https://example.com' });
});
test('selected policy rejects lookalike, scheme and credential bypass attempts', () => {
  const lane = new Lane({}, 10);
  lane.configure(7, ['https://example.com']);
  const rejected = [
    'https://www.example.com/',
    'https://sub.example.com/',
    'https://example.com.evil.test/',
    'https://example.com@evil.test/',
    'https://user:pw@example.com/',
    'https://example.com./',
    'https://exarnple.com/',
    'https://xn--exmple-cua.com/',
    'http://example.com/',
    'https://example.com:8443/',
    'data:text/html,<h1>hi</h1>',
    'file:///etc/passwd',
    'chrome://settings',
    'chrome-extension://abcdefghijklmnopabcdefghijklmnop/setup.html',
    'javascript:alert(1)',
    'about:blank',
    'blob:https://example.com/00000000-0000-0000-0000-000000000000',
    'ftp://example.com/',
  ];
  for (const url of rejected) assert.throws(() => lane.url(url), /not approved|Invalid URL/, url);
  assert.equal(lane.url('HTTPS://EXAMPLE.COM/Path?q=1#x'), 'https://example.com/Path?q=1#x');
  lane.mode = 'any';
  for (const url of ['data:text/html,x', 'file:///etc/passwd', 'chrome://settings', 'javascript:1'])
    assert.throws(() => lane.url(url), /not approved/, url);
});

test('a frame token is consumed by its one input, even when that input fails', async () => {
  const f = fixture();
  await f.run('a', 'open', { url: 'https://example.com/' });
  const shot = await f.run('a', 'screenshot');
  await f.run('a', 'click', { frame: shot.frame, x: 5, y: 5 });
  await assert.rejects(f.run('a', 'click', { frame: shot.frame, x: 5, y: 5 }), /Stale/);
  const next = await f.run('a', 'screenshot');
  await assert.rejects(f.run('a', 'click', { frame: next.frame, x: 5000, y: 5 }), /outside/);
  await assert.rejects(f.run('a', 'click', { frame: next.frame, x: 5, y: 5 }), /Stale/);
  const clicks = f.calls.filter((c) => c[0] === 'Input.dispatchMouseEvent');
  assert.equal(clicks.length, 3);
});

test('a retry after a timeout cannot repeat an input that may have been applied', async () => {
  const f = fixture();
  await f.run('a', 'open', { url: 'https://example.com/' });
  const shot = await f.run('a', 'screenshot');
  await f.run('a', 'type', { frame: shot.frame, text: 'hello' });
  await assert.rejects(f.run('a', 'type', { frame: shot.frame, text: 'hello' }), /Stale/);
  assert.equal(f.calls.filter((c) => c[0] === 'Input.insertText').length, 1);
});

test('disconnect between mouse events fences the remaining input and reports uncertainty', async () => {
  const f = fixture();
  await f.run('a', 'open', { url: 'https://example.com' });
  const shot = await f.run('a', 'screenshot');
  const send = f.lane.api.debugger.sendCommand;
  let release, entered;
  const dispatched = new Promise((resolve) => {
    entered = resolve;
  });
  f.lane.api.debugger.sendCommand = async (target, method, params) => {
    if (method === 'Input.dispatchMouseEvent' && params.type === 'mousePressed') {
      entered();
      await new Promise((resolve) => {
        release = resolve;
      });
    }
    return send(target, method, params);
  };
  const click = f.run('a', 'click', { frame: shot.frame, x: 10, y: 10 });
  await dispatched;
  const cleanup = f.lane.cancel('a');
  release();
  await assert.rejects(
    click,
    (error) => error.details.code === 'OPERATION_OUTCOME_UNKNOWN' && error.details.mayHaveExecuted,
  );
  await cleanup;
  assert(
    !f.calls.some(
      ([method, , params]) =>
        method === 'Input.dispatchMouseEvent' && params.type === 'mouseReleased',
    ),
  );
  assert.equal(f.tabs.size, 0);
});

test('moving a tab between input commands revokes ownership without touching the human tab', async () => {
  const f = fixture();
  await f.run('a', 'open', { url: 'https://example.com' });
  const shot = await f.run('a', 'screenshot');
  const send = f.lane.api.debugger.sendCommand;
  f.lane.api.debugger.sendCommand = async (target, method, params) => {
    const result = await send(target, method, params);
    if (method === 'Input.dispatchMouseEvent' && params.type === 'mouseMoved')
      f.tabs.get(1).windowId = 99;
    return result;
  };
  await assert.rejects(
    f.run('a', 'click', { frame: shot.frame, x: 10, y: 10 }),
    /ownership revoked/,
  );
  assert(
    !f.calls.some(
      ([method, , params]) =>
        method === 'Input.dispatchMouseEvent' && params.type === 'mousePressed',
    ),
  );
  assert(f.tabs.has(1));
});

test('an old queued close cannot close a replacement owner after recreation', async () => {
  const f = fixture();
  await f.run('a', 'open', { url: 'https://example.com' });
  let release;
  f.lane.tail = new Promise((resolve) => {
    release = resolve;
  });
  const close = f.run('a', 'close');
  f.lane.windowRemoved(7);
  f.lane.configure(7, ['https://example.com']);
  release();
  await assert.rejects(close, /queued/);
  await f.run('a', 'open', { url: 'https://example.com' });
  assert(f.tabs.has(2));
});

test('bounded queues reject overload before dispatch and recover capacity after errors', async () => {
  const f = fixture();
  let release;
  f.lane.tail = new Promise((resolve) => {
    release = resolve;
  });
  f.lane.maxQueued = 1;
  const first = f.run('a', 'open', { url: 'https://example.com' });
  await assert.rejects(
    f.run('b', 'open', { url: 'https://example.com' }),
    (e) => e.details.code === 'QUEUE_FULL' && !e.details.mayHaveExecuted,
  );
  release();
  await first;
  await f.run('a', 'close');
  assert.equal(f.lane.queued, 0);
});

test('independent renderer input overlaps while operations on one owner stay ordered', async () => {
  const f = fixture();
  await f.run('a', 'open', { url: 'https://example.com' });
  await f.run('b', 'open', { url: 'https://example.com' });
  const a = await f.run('a', 'screenshot');
  const b = await f.run('b', 'screenshot');
  const send = f.lane.api.debugger.sendCommand;
  let release, entered;
  const dispatched = new Promise((resolve) => {
    entered = resolve;
  });
  f.lane.api.debugger.sendCommand = async (target, method, params) => {
    if (target.tabId === 1 && method === 'Input.insertText') {
      entered();
      await new Promise((resolve) => {
        release = resolve;
      });
    }
    return send(target, method, params);
  };
  const first = f.run('a', 'type', { frame: a.frame, text: 'a' });
  await dispatched;
  const same = f.run('a', 'screenshot');
  await f.run('b', 'type', { frame: b.frame, text: 'b' });
  assert(!f.calls.some(([method, tab]) => tab === 1 && method === 'Input.insertText'));
  release();
  await first;
  await same;
  assert(f.calls.some(([method, tab]) => tab === 2 && method === 'Input.insertText'));
});

test('human handoff fences running input, blocks closing, and handback requires a fresh frame', async () => {
  const f = fixture();
  await f.run('a', 'open', { url: 'https://example.com' });
  const shot = await f.run('a', 'screenshot');
  const send = f.lane.api.debugger.sendCommand;
  let entered, release;
  const started = new Promise((r) => {
    entered = r;
  });
  f.lane.api.debugger.sendCommand = async (t, m, p) => {
    if (m === 'Input.dispatchMouseEvent' && p.type === 'mousePressed') {
      entered();
      await new Promise((r) => {
        release = r;
      });
    }
    return send(t, m, p);
  };
  const action = f.run('a', 'click', { frame: shot.frame, x: 5, y: 5 });
  await started;
  const handoff = f.lane.pause('a');
  assert.equal(f.lane.sessions.get('a').control, 'HANDOFF_PENDING');
  release();
  await assert.rejects(action, (e) => e.details.mayHaveExecuted);
  assert.equal((await handoff).control, 'HUMAN_CONTROL');
  await assert.rejects(f.run('a', 'close'), /Human-controlled/);
  await assert.rejects(f.run('a', 'screenshot'), /human control/);
  f.window.focused = true;
  await assert.rejects(f.lane.resume('a'), /focused/);
  f.window.focused = false;
  await f.lane.resume('a');
  await assert.rejects(f.run('a', 'click', { frame: shot.frame, x: 5, y: 5 }), /Stale/);
  assert(
    !f.calls.some(([m, , p]) => m === 'Input.dispatchMouseEvent' && p.type === 'mouseReleased'),
  );
});

for (const operation of ['navigate', 'followHere']) {
  test(`Takeover during ${operation} does not wait for Chrome or inherit its timeout`, async () => {
    const f = fixture();
    await f.run('a', 'open', { url: 'https://example.com/' });
    const shot = await f.run('a', 'screenshot');
    f.lane.documentConsent = true;
    const send = f.lane.api.debugger.sendCommand;
    let entered, settle;
    let detachments = 0;
    const started = new Promise((resolve) => {
      entered = resolve;
    });
    f.lane.commandTimeoutMs = 60;
    f.lane.api.debugger.detach = async () => detachments++;
    f.lane.api.debugger.sendCommand = async (target, method, args) => {
      if (method === 'Page.navigate') {
        entered();
        return new Promise((resolve) => {
          settle = resolve;
        });
      }
      if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main-frame' } } };
      if (method === 'Page.createIsolatedWorld') return { executionContextId: 3 };
      if (method === 'Runtime.callFunctionOn')
        return { result: { value: 'https://example.com/held' } };
      return send(target, method, args);
    };

    const navigation = f.run(
      'a',
      operation,
      operation === 'navigate'
        ? { url: 'https://example.com/held' }
        : { frame: shot.frame, x: 5, y: 5, origin: 'https://example.com' },
    );
    await started;
    const outcome = assert.rejects(
      navigation,
      (error) => error.details.code === 'OPERATION_OUTCOME_UNKNOWN',
    );
    const queued = assert.rejects(f.run('a', 'type', { frame: shot.frame, text: 'stale' }));
    const handoff = f.lane.pause('a');
    assert.equal(f.lane.sessions.get('a').control, 'HUMAN_CONTROL');
    assert.deepEqual(await handoff, { control: 'HUMAN_CONTROL', mayHaveExecuted: true });
    await f.lane.resume('a');
    await Promise.all([outcome, queued]);

    assert.equal(detachments, 0);
    assert(!f.lane.sessions.get('a').failed);
    assert(!f.calls.some(([method]) => method.startsWith('Input.')));
    await assert.rejects(
      f.run('a', 'screenshot'),
      (error) => error.details.code === 'OBSERVATION_REQUIRED',
    );
    settle({});
    assert.notEqual((await f.run('a', 'screenshot')).frame, shot.frame);
  });
}

test('a suspended owner can read status while its old navigation is still pending', async () => {
  const f = fixture();
  const opened = await f.run('a', 'open', { url: 'https://example.com/' });
  const send = f.lane.api.debugger.sendCommand;
  let entered, complete;
  const started = new Promise((resolve) => {
    entered = resolve;
  });
  f.lane.api.debugger.sendCommand = async (target, method, params) => {
    if (method !== 'Page.navigate') return send(target, method, params);
    entered();
    return new Promise((resolve) => {
      complete = resolve;
    });
  };
  const navigation = assert.rejects(f.run('a', 'navigate', { url: 'https://example.com/held' }));
  await started;
  f.lane.suspend('a');
  let timer;
  try {
    const status = await Promise.race([
      f.run('a', 'status'),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(Error('Status waited for the old navigation')), 500);
      }),
    ]);
    assert.equal(status.surface.id, opened.id);
    assert.equal(status.surface.control, 'DISCONNECTED');
    assert.equal(status.recoveryRequired, true);
  } finally {
    clearTimeout(timer);
    complete({});
    await navigation;
  }
});

test('observation capability cannot be bypassed through another input or navigation tool', async () => {
  const f = fixture();
  await f.run('a', 'open', { url: 'https://example.com' });
  f.lane.setAccess('a', 'observe');
  const shot = await f.run('a', 'screenshot');
  for (const op of ['click', 'type', 'key', 'scroll', 'navigate'])
    await assert.rejects(
      f.run('a', op, {
        frame: shot.frame,
        x: 5,
        y: 5,
        text: 'x',
        key: 'Enter',
        deltaX: 0,
        deltaY: 10,
        url: 'https://example.com',
      }),
      (e) => e.details.code === 'CAPABILITY_DENIED',
    );
  assert(!f.calls.some(([m]) => m.startsWith('Input.')));
  await f.run('a', 'close');
});

test('a disconnected human-controlled tab survives and can be explicitly released', async () => {
  const f = fixture();
  await f.run('a', 'open', { url: 'https://example.com' });
  await f.lane.pause('a');
  await f.lane.cancel('a');
  assert(f.tabs.has(1));
  await f.lane.release('a');
  assert(f.tabs.has(1));
  assert.equal(f.lane.sessions.size, 0);
});

test('a one-use client ending a handoff leaves a release-only tab without a possible handback', async () => {
  const f = fixture();
  await f.run('a', 'open', { url: 'https://example.com' });
  await f.run('a', 'handoff', { reason: 'manual_review' });
  const owner = f.lane.sessions.get('a');
  let persisted;
  f.lane.checkpoint = async () => {
    persisted = Boolean(owner.releaseOnly);
  };
  await f.lane.cancel('a');
  assert.equal(persisted, true);
  assert.equal(owner.control, 'HUMAN_CONTROL');
  assert.equal(owner.intervention, undefined);
  assert.equal(owner.releaseOnly, true);
  await assert.rejects(f.lane.resume('a'));
  await assert.rejects(f.lane.offer('a'));
  assert.equal(owner.control, 'HUMAN_CONTROL');
  await f.lane.release('a');
  assert(f.tabs.has(1));
  assert.equal(f.lane.sessions.size, 0);
});

test('a human-prepared tab and suspended returning owners keep their original recovery paths', async () => {
  const f = fixture();
  await f.lane.run({
    session: 'staged',
    op: 'open',
    staged: true,
    args: { url: 'https://example.com' },
  });
  await f.lane.cancel('staged');
  await f.lane.offer('staged');
  assert.equal((await f.run('peer', 'status')).offers.length, 1);
  for (const kind of ['persistent', 'transient']) {
    await f.lane.run({
      session: kind,
      op: 'open',
      [kind]: true,
      args: { url: 'https://example.com' },
    });
    await f.run(kind, 'handoff', { reason: 'manual_review' });
    f.lane.suspend(kind);
    await f.lane.resume(kind);
    assert.equal(f.lane.sessions.get(kind).control, 'DISCONNECTED');
    const receipt = await f.lane.run({
      session: kind,
      op: 'open',
      [kind]: true,
      args: { resumeOnly: true },
    });
    assert.equal(receipt.recovered, true);
  }
});

test('a move event revokes ownership even if the tab moves back before the next call', async () => {
  const f = fixture();
  await f.run('a', 'open', { url: 'https://example.com' });
  f.lane.tabDetached(1);
  await assert.rejects(f.run('a', 'screenshot'), /No owned tab/);
  assert(f.tabs.has(1));
});

test('persistent suspension preserves a capability and open resumes without navigating', async () => {
  const f = fixture();
  await f.lane.run({
    session: 'a',
    op: 'open',
    args: { url: 'https://example.com' },
    persistent: true,
  });
  const tab = f.lane.sessions.get('a').tabId;
  const navigations = f.calls.filter(([m]) => m === 'Page.navigate').length;
  f.lane.suspend('a');
  await assert.rejects(f.run('a', 'screenshot'), /human control/);
  const resumed = await f.lane.run({
    session: 'a',
    op: 'open',
    args: { url: 'https://example.com/should-not-navigate' },
    persistent: true,
    recover: true,
  });
  assert(resumed.recovered);
  assert.equal(resumed.opened, false);
  assert.equal(f.lane.sessions.get('a').tabId, tab);
  assert.equal(f.calls.filter(([m]) => m === 'Page.navigate').length, navigations);
});

test('lost persistent capability requires explicit acknowledgement instead of tab-ID adoption', async () => {
  const f = fixture();
  await assert.rejects(
    f.lane.run({ session: 'a', op: 'open', args: { url: 'https://example.com' }, recover: true }),
    (e) => e.details.code === 'SESSION_RECOVERY_FAILED',
  );
  assert.equal(f.tabs.size, 0);
  assert((await f.lane.run({ session: 'a', op: 'close', recover: true })).sessionReset);
});

test('human focus during an asynchronous ownership check fences input even after focus returns', async () => {
  const f = fixture();
  await f.run('a', 'open', { url: 'https://example.com' });
  const shot = await f.run('a', 'screenshot');
  const get = f.lane.api.tabs.get;
  let checks = 0;
  f.lane.api.tabs.get = async (id) => {
    const tab = await get(id);
    if (++checks === 2) f.lane.focusChanged(7);
    return tab;
  };
  await assert.rejects(f.run('a', 'type', { frame: shot.frame, text: 'must-not-run' }));
  assert(!f.calls.some(([method]) => method === 'Input.insertText'));
});

test('an orphaned persistent session can be taken by the human and handed back for reconnect', async () => {
  const f = fixture();
  await f.lane.run({
    session: 'a',
    op: 'open',
    args: { url: 'https://example.com' },
    persistent: true,
  });
  f.lane.suspend('a');
  await f.lane.pause('a');
  await f.lane.resume('a');
  assert.equal(f.lane.sessions.get('a').control, 'DISCONNECTED');
  assert(
    (
      await f.lane.run({
        session: 'a',
        op: 'open',
        args: { url: 'https://example.com' },
        recover: true,
      })
    ).recovered,
  );
});

test('status distinguishes a completed handback on the same owned tab', async () => {
  const f = fixture();
  await f.run('a', 'open', { url: 'https://example.com' });
  const before = (await f.run('a', 'status')).surface;
  await f.lane.pause('a');
  const during = (await f.run('a', 'status')).surface;
  await f.lane.resume('a');
  const after = (await f.run('a', 'status')).surface;
  assert.equal(during.control, 'HUMAN_CONTROL');
  assert.equal(after.control, before.control);
  assert.equal(after.id, before.id);
  assert(during.controlEpoch > before.controlEpoch);
  assert(after.controlEpoch > during.controlEpoch);
  assert.equal((await f.run('other', 'status')).surface, null);
});

test('recovery status certifies absence only in a known workspace without an owner', async () => {
  const f = fixture();
  const status = () => f.lane.run({ session: 'a', op: 'status', recover: true });
  await f.run('a', 'open', { url: 'https://example.com' });
  f.lane.api.tabs.get = async () => {
    throw Error('Fixture tab lookup temporarily unavailable');
  };
  const unreachable = await status();
  assert.equal(unreachable.surface, null);
  assert.equal(unreachable.surfaceLookupUnavailable, true);
  assert.equal(unreachable.recoveryWitnessAbsent, undefined);
  f.tabs.get(1).windowId = 99;
  f.lane.tabDetached(1);
  const absent = await status();
  assert.equal(absent.recoveryWitnessAbsent, true);
  assert.equal(absent.surfaceLookupUnavailable, undefined);
  assert(f.tabs.has(1));
  f.lane.api.windows.get = async () => {
    throw Error('Fixture window lookup temporarily unavailable');
  };
  assert.equal((await status()).recoveryWitnessAbsent, undefined);
});

test('companion open refuses to allocate a tab when the parent stopped authorizing it', async () => {
  const f = fixture();
  await f.run('primary', 'open', { url: 'https://example.com' });
  const { surface } = await f.run('primary', 'status');
  assert.equal((await f.run('primary', 'status')).companionOpenFence, true);
  f.lane.setAccess('primary', 'observe');
  await assert.rejects(
    f.run('companion', 'open', {
      url: 'https://example.com/companion',
      companionParent: { id: surface.id, controlEpoch: surface.controlEpoch },
    }),
    (error) => error.details.code === 'CAPABILITY_DENIED' && !error.details.mayHaveExecuted,
  );
  assert.deepEqual([...f.tabs.keys()], [1]);
  assert.equal(f.calls.filter(([method]) => method === 'Page.navigate').length, 1);
  assert.equal((await f.run('companion', 'status')).surface, null);
});

test('companion adoption preserves a restricted offer across a primary takeover and handback', async () => {
  const f = fixture();
  await f.run('primary', 'open', { url: 'https://example.com' });
  const offer = await offerWithAccess(f, 'observe');
  const { surface, companionAdoptFence } = await f.run('primary', 'status');
  assert(companionAdoptFence);
  const entered = Promise.withResolvers();
  const unblock = Promise.withResolvers();
  f.lane.saveAccessPolicies = async () => {
    entered.resolve();
    await unblock.promise;
  };
  const adoption = f.run('companion', 'adopt', {
    ...offer,
    companionParent: { id: surface.id, controlEpoch: surface.controlEpoch },
  });
  const refused = assert.rejects(
    adoption,
    (error) => error.details.code === 'OBSERVATION_REQUIRED' && !error.details.mayHaveExecuted,
  );
  await entered.promise;
  try {
    await f.lane.pause('primary');
    await f.lane.resume('primary');
  } finally {
    unblock.resolve();
  }
  await refused;
  const after = await f.run('companion', 'status');
  assert.equal(after.surface, null);
  assert.equal(after.offers[0].id, offer.offerId);
  assert.equal(f.lane.policies.has('companion'), false);
  assert.equal(f.calls.filter(([method]) => method === 'Page.navigate').length, 2);
});

test('failed open preserves the tab requested by the human during preparation', async () => {
  const f = fixture();
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  const prepare = f.lane.prepareTarget.bind(f.lane);
  f.lane.prepareTarget = async (...args) => {
    started.resolve();
    await release.promise;
    return prepare(...args);
  };
  const opened = assert.rejects(
    f.run('a', 'open', { url: 'https://example.com' }),
    (error) => error.details.code === 'HUMAN_CONTROL' && !error.details.mayHaveExecuted,
  );
  await started.promise;
  const surface = f.lane.sessions.get('a').surfaceId;
  const takeover = f.lane.pause('a');
  release.resolve();
  await opened;
  assert.equal((await takeover).control, 'HUMAN_CONTROL');
  const paused = (await f.run('a', 'status')).surface;
  assert.equal(paused.id, surface);
  assert.equal(paused.failed, true);
  assert.equal(f.calls.filter(([method]) => method === 'Page.navigate').length, 0);
  await assert.rejects(f.lane.resume('a'), /interrupted during setup/);
  assert.equal((await f.lane.release('a')).released, true);
  assert(f.tabs.has(1));
});

test('a restricted owner can adopt an operator-prepared tab after closing', async () => {
  const f = fixture();
  await f.run('a', 'open', { url: 'https://example.com' });
  f.lane.setAccess('a', 'observe');
  await f.run('a', 'close');
  const callsBeforeOpen = f.calls.length;
  await assert.rejects(
    f.run('a', 'open', { url: 'https://example.com' }),
    (e) => e.details.code === 'CAPABILITY_DENIED' && e.details.mayHaveExecuted === false,
  );
  assert.equal(f.calls.length, callsBeforeOpen);
  assert.equal(f.tabs.size, 0);
  const offer = await offerWithAccess(f, 'interact');
  const adopted = await f.run('a', 'adopt', offer);
  assert.equal(adopted.access, 'observe');
  const shot = await f.run('a', 'screenshot');
  await assert.rejects(
    f.run('a', 'type', { frame: shot.frame, text: 'synthetic draft' }),
    (e) => e.details.code === 'CAPABILITY_DENIED',
  );
});

test('close and disconnect cleanup do not remove a human-focused owned tab', async () => {
  const f = fixture();
  await f.run('a', 'open', { url: 'https://example.com' });
  f.window.focused = true;
  await assert.rejects(f.run('a', 'close'), /focused/);
  await f.lane.cancel('a');
  assert(f.tabs.has(1));
  const owner = f.lane.sessions.get('a');
  assert.equal(owner.control, 'HUMAN_CONTROL');
  assert.equal(owner.releaseOnly, true);
  assert.equal(owner.uncertain, false);
  f.window.focused = false;
  await assert.rejects(f.lane.pause('a'), /already paused/);
  await assert.rejects(f.lane.resume('a'));
  await f.lane.release('a');
  assert(f.tabs.has(1));
});

for (const timing of ['before disconnect', 'during close lookup']) {
  test('automatic disconnect cleanup preserves a selected tab ' + timing, async () => {
    const f = fixture();
    const opened = await f.run('a', 'open', { url: 'https://example.com' });
    const owner = f.lane.sessions.get('a');
    const select = () => {
      f.tabs.get(owner.tabId).active = true;
      f.lane.tabActivated(owner.tabId, f.window.id);
    };
    if (timing === 'before disconnect') select();
    const get = f.lane.api.tabs.get;
    f.lane.api.tabs.get = async (id) => {
      const result = { ...(await get(id)) };
      if (timing === 'during close lookup' && owner.operation?.op === 'close') select();
      return result;
    };
    await f.lane.cancel('a');
    f.lane.api.tabs.get = get;
    assert.equal(f.tabs.get(owner.tabId)?.active, true);
    assert.equal(f.lane.sessions.get('a')?.surfaceId, opened.id);
    assert.equal(owner.control, 'HUMAN_CONTROL');
    assert(owner.releaseOnly && !owner.uncertain);
    await f.lane.release('a');
    assert(f.tabs.has(owner.tabId));
    assert.equal(f.lane.sessions.size, 0);
  });
}

test('a refused disconnect close preserves uncertainty and never requests a second removal', async () => {
  const f = fixture();
  await f.run('a', 'open', { url: 'https://example.com' });
  let attempts = 0;
  f.lane.api.tabs.remove = async () => {
    attempts++;
    throw Error('Lost reply after tab removal request');
  };
  await f.lane.cancel('a');
  const owner = f.lane.sessions.get('a');
  assert.equal(owner.control, 'HUMAN_CONTROL');
  assert.equal(owner.releaseOnly, true);
  assert.equal(owner.uncertain, true);
  await f.lane.cancel('a');
  assert.equal(attempts, 1);
  await f.lane.release('a');
  assert.equal(attempts, 1);
  assert(f.tabs.has(1));
});

for (const timing of ['during', 'after']) {
  test(`disconnect ${timing} an uncertain explicit close never replays the removal`, async () => {
    const f = fixture();
    const opened = await f.run('a', 'open', { url: 'https://example.com' });
    const requested = Promise.withResolvers();
    const reply = Promise.withResolvers();
    let attempts = 0;
    f.lane.api.tabs.remove = async (id) => {
      if (++attempts > 1) return f.tabs.delete(id);
      requested.resolve();
      await reply.promise;
      throw Error('Lost acknowledgement after submitting the removal');
    };
    const close = f.run('a', 'close');
    const unknown = assert.rejects(
      close,
      (error) =>
        error.details.code === 'OPERATION_OUTCOME_UNKNOWN' &&
        error.details.mayHaveExecuted &&
        !error.details.retrySafe,
    );
    await requested.promise;
    const cleanup = timing === 'during' ? f.lane.cancel('a') : undefined;
    reply.resolve();
    await unknown;
    await (cleanup ?? f.lane.cancel('a'));
    assert.equal(attempts, 1);
    const owner = f.lane.sessions.get('a');
    assert.equal(owner?.surfaceId, opened.id);
    assert.equal(owner.control, 'HUMAN_CONTROL');
    assert(owner.releaseOnly && owner.uncertain);
    await f.lane.release('a');
    assert(f.tabs.has(1));
  });
}

test('an uncertain explicit close fences a queued close without disconnect', async () => {
  const f = fixture();
  await f.lane.run({
    session: 'a',
    op: 'open',
    persistent: true,
    args: { url: 'https://example.com' },
  });
  let attempts = 0;
  f.lane.api.tabs.remove = async () => {
    attempts++;
    throw Error('Removal result unavailable');
  };
  const [first, second] = await Promise.allSettled([f.run('a', 'close'), f.run('a', 'close')]);
  assert.equal(attempts, 1);
  assert.equal(first.reason.details.code, 'OPERATION_OUTCOME_UNKNOWN');
  assert.equal(first.reason.details.humanActionRequired, true);
  assert.match(first.reason.details.recovery, /Release tab to me/);
  assert.match(first.reason.message, /may still close.*Release tab to me/);
  assert.equal(first.reason.details.message, first.reason.message);
  assert.equal(second.reason.details.mayHaveExecuted, false);
  await assert.rejects(f.run('a', 'screenshot'), (error) => error.details.code === 'GRANT_REVOKED');
  assert.equal(f.lane.sessions.get('a').control, 'HUMAN_CONTROL');
  await f.lane.release('a');
  assert(f.tabs.has(1));
});

for (const path of ['close', 'opening cleanup']) {
  test('a missing removal reply during ' + path + ' stops blocking other owners', async () => {
    const f = fixture();
    const requested = Promise.withResolvers();
    const pending = Promise.withResolvers();
    let attempts = 0;
    f.lane.api.tabs.remove = async () => {
      attempts++;
      requested.resolve();
      return pending.promise;
    };
    f.lane.commandTimeoutMs = 25;
    const open = () => f.run('a', 'open', { url: 'https://example.com' });
    if (path === 'close') await open();
    else {
      const prepare = f.lane.prepareTarget.bind(f.lane);
      f.lane.prepareTarget = async () => {
        f.lane.prepareTarget = prepare;
        throw Error('Interrupted before navigation');
      };
    }
    const result = (path === 'close' ? f.run('a', 'close') : open()).then(
      () => assert.fail('Removal should not be acknowledged'),
      (error) => error.details,
    );
    await requested.promise;
    const owner = f.lane.sessions.get('a');
    const peer = f.run('b', 'open', { url: 'https://example.com/peer' });
    let timer;
    try {
      const settled = await Promise.race([
        Promise.all([result, peer]),
        new Promise((resolve) => {
          timer = setTimeout(() => resolve(null), 1200);
        }),
      ]);
      assert(settled, 'An unrelated owner is still waiting for a missing removal reply');
      const [reply, opened] = settled;
      assert(opened.opened);
      if (path === 'close') {
        assert.equal(reply.code, 'OPERATION_OUTCOME_UNKNOWN');
        assert(reply.mayHaveExecuted);
      } else assert.equal(reply.mayHaveExecuted, false);
      assert(reply.humanActionRequired && !reply.retrySafe);
      assert.equal(f.lane.sessions.get('a'), owner);
      assert(owner.releaseOnly && owner.uncertain);
      await f.lane.cancel('a');
      await f.lane.release('a');
      const replacement = await open();
      pending.resolve();
      await new Promise((resolve) => setImmediate(resolve));
      assert.equal(f.lane.sessions.get('a').surfaceId, replacement.id);
      assert.equal(f.lane.sessions.get('b').surfaceId, opened.id);
      assert.equal(attempts, 1);
    } finally {
      clearTimeout(timer);
      pending.resolve();
      await Promise.allSettled([result, peer]);
    }
  });
}

test('a late successful close reply cannot delete a replacement owner or its guards', async () => {
  const f = fixture();
  await f.run('a', 'open', { url: 'https://example.com' });
  const owner = f.lane.sessions.get('a');
  const replacement = { ...owner, surfaceId: crypto.randomUUID() };
  let removals = 0;
  f.lane.api.declarativeNetRequest.getSessionRules = async () => [
    { id: 17, condition: { tabIds: [owner.tabId] } },
  ];
  f.lane.api.declarativeNetRequest.updateSessionRules = async () => removals++;
  f.lane.api.tabs.remove = async () => {
    f.lane.sessions.set('a', replacement);
  };
  await f.run('a', 'close');
  assert.equal(f.lane.sessions.get('a'), replacement);
  assert.equal(removals, 0);
});

test('a disconnected receiver cannot claim a human offer when the queue is full', async () => {
  const f = fixture();
  const args = await offerWithAccess(f, 'observe');
  const original = f.lane.sessions.get('human-staged');
  const saving = Promise.withResolvers();
  const finish = Promise.withResolvers();
  f.lane.maxQueued = 1;
  f.lane.saveAccessPolicies = async () => {
    saving.resolve();
    await finish.promise;
  };
  const adoption = f.run('receiver', 'adopt', args);
  await saving.promise;
  const cleanup = f.lane.cancel('receiver');
  await new Promise((resolve) => setImmediate(resolve));
  finish.resolve();
  await assert.rejects(adoption, (error) => error.details.mayHaveExecuted === false);
  await cleanup;
  assert(!f.lane.sessions.has('receiver'));
  assert(!f.lane.policies.has('receiver'));
  assert.equal(f.lane.sessions.get('human-staged'), original);
  assert.equal(original.control, 'HUMAN_CONTROL');
  assert.equal((await f.run('other', 'status')).offers[0].id, args.offerId);
});

for (const reply of ['success', 'refusal', 'disconnect']) {
  test(
    'a missing creation reply frees staging without claiming a late tab after ' + reply,
    async (t) => {
      const f = fixture();
      const create = f.lane.api.tabs.create;
      const started = Promise.withResolvers();
      const gate = Promise.withResolvers();
      f.lane.api.tabs.create = async (...args) => {
        f.lane.api.tabs.create = create;
        const tab = await create(...args);
        started.resolve(tab);
        await gate.promise;
        return tab;
      };
      t.mock.timers.enable({ apis: ['setTimeout'] });
      const slow = f.run('a', 'open', openURL);
      const blank = await started.promise;
      const departing = reply === 'disconnect' ? f.lane.cancel('a') : undefined;
      const results = Promise.allSettled([slow, f.run('peer', 'open', openURL), departing]);
      t.mock.timers.tick(f.lane.commandTimeoutMs);
      await new Promise((resolve) => setImmediate(resolve));
      assert.equal(f.lane.queued, 0, 'Tab creation blocked the shared staging slot');
      const [failed, peer] = await results;
      assert(peer.value.opened);
      assert.equal(failed.reason.details.code, 'OPERATION_OUTCOME_UNKNOWN');
      assert.equal(failed.reason.details.reasonCode, 'TAB_CREATE_TIMEOUT');
      assert(failed.reason.details.mayHaveExecuted && !failed.reason.details.retrySafe);
      assert(failed.reason.details.humanActionRequired);
      assert.match(failed.reason.message, /blank tab/i);
      assert.equal((await f.run('a', 'status')).surface, null);
      assert(!f.lane.cancelled.has('a'));
      blank.url = 'https://example.com/draft';
      const replacement = await f.run('a', 'open', openURL);
      if (reply === 'refusal') gate.reject(Error('Tabs cannot be edited right now'));
      else gate.resolve();
      await new Promise((resolve) => setImmediate(resolve));
      t.mock.timers.tick(f.lane.commandTimeoutMs);
      await new Promise((resolve) => setImmediate(resolve));
      assert.equal(f.lane.sessions.get('a').surfaceId, replacement.id);
      assert.equal(f.lane.sessions.get('peer').surfaceId, peer.value.id);
      assert.equal(f.tabs.size, 3);
      assert.equal(f.tabs.get(blank.id).url, 'https://example.com/draft');
      assert(!f.calls.some(([, id]) => id === blank.id));
    },
  );
}

test('unanswered creations count toward capacity until a reply or window removal', async (t) => {
  const f = fixture();
  const create = f.lane.api.tabs.create;
  const gate = Promise.withResolvers();
  const first = Promise.withResolvers();
  let requests = 0;
  f.lane.api.tabs.create = async () => {
    requests++;
    return requests === 1 ? first.promise : gate.promise;
  };
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (let i = 0; i < 64; i++) {
    const rejected = assert.rejects(f.run('a', 'open', openURL), (e) => e.details.mayHaveExecuted);
    await new Promise((resolve) => setImmediate(resolve));
    t.mock.timers.tick(f.lane.commandTimeoutMs);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(f.lane.queued, 0);
    await rejected;
  }
  f.lane.api.tabs.create = create;
  await assert.rejects(f.run('a', 'open', openURL), (e) => e.details.code === 'QUEUE_FULL');
  assert.equal(requests, 64);
  first.resolve({ id: 76, windowId: 7, active: false });
  await new Promise((resolve) => setImmediate(resolve));
  assert((await f.run('a', 'open', openURL)).opened);
  await assert.rejects(f.run('b', 'open', openURL), (e) => e.details.code === 'QUEUE_FULL');
  await f.run('a', 'close');
  f.lane.windowRemoved(7);
  f.lane.configure(7, ['https://example.com']);
  const fresh = await f.run('a', 'open', openURL);
  gate.reject(Error('Old window is gone'));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(f.lane.sessions.get('a').surfaceId, fresh.id);
  assert.equal(f.tabs.size, 1);
});

test('disconnect during the final window lookup prevents even blank tab creation', async () => {
  const f = fixture();
  const checking = Promise.withResolvers();
  const finish = Promise.withResolvers();
  const edit = f.lane.tabEdit.bind(f.lane);
  const check = f.lane.assertLane.bind(f.lane);
  f.lane.tabEdit = (...args) => {
    f.lane.assertLane = async (...options) => {
      checking.resolve();
      await finish.promise;
      return check(...options);
    };
    return edit(...args);
  };
  let creates = 0;
  const create = f.lane.api.tabs.create;
  f.lane.api.tabs.create = (...args) => {
    creates++;
    return create(...args);
  };
  const opening = f.run('a', 'open', { url: 'https://example.com' });
  await checking.promise;
  const cleanup = f.lane.cancel('a');
  finish.resolve();
  await assert.rejects(opening, /disconnected/);
  await cleanup;
  assert.equal(creates, 0);
  assert.equal(f.lane.sessions.size, 0);
});

for (const change of [
  'move and return',
  'select and deselect',
  'document replacement',
  'pending navigation',
  'move during lookup',
  'window mismatch',
  'active tab',
  'event overflow',
  'missing metadata',
  'unrelated activity',
]) {
  test('waiting for a new blank tab respects ' + change, async () => {
    const f = fixture();
    const { tabs, debugger: debug } = f.lane.api;
    const targets = observeRuleTargets(f);
    const create = tabs.create;
    const get = tabs.get;
    const attached = [];
    debug.attach = async ({ tabId }) => attached.push(tabId);
    tabs.create = async (...args) => {
      const tab = await create(...args);
      tab.url = 'about:blank';
      // The response describes the tab at creation. Events and a later
      // lookup can both disagree with that stale snapshot.
      const original = { ...tab };
      if (change === 'move and return') f.lane.tabDetached(tab.id);
      if (change === 'select and deselect') {
        f.lane.tabActivated(tab.id, 7);
        f.lane.tabActivated(77, 7);
      }
      if (change === 'document replacement') tab.url = 'https://example.com/draft';
      if (change === 'pending navigation') tab.pendingUrl = 'https://example.com/draft';
      if (change === 'window mismatch') tab.windowId = 99;
      if (change === 'active tab') tab.active = true;
      if (change === 'event overflow') {
        for (let id = 100; id < 400; id++) f.lane.tabDetached(id);
      }
      if (change === 'unrelated activity') {
        f.lane.tabDetached(101);
        f.lane.tabActivated(77, 7);
      }
      tabs.get = async (id) => {
        tabs.get = get;
        if (change === 'move during lookup') f.lane.tabDetached(id);
        if (change === 'missing metadata') throw Error('Private missing tab information');
        return get(id);
      };
      return original;
    };
    const opening = f.run('a', 'open', openURL);
    if (change === 'unrelated activity') {
      assert((await opening).opened);
      assert.deepEqual(attached, [1]);
      assert.deepEqual(await targets(), [1, 1, 1]);
      return;
    }
    const [result] = await Promise.allSettled([opening]);
    assert(f.tabs.has(1), 'An unclaimed tab was closed');
    assert.deepEqual(f.calls, [], 'An unclaimed tab was modified');
    assert.deepEqual(attached, []);
    assert.deepEqual(await targets(), []);
    assert.equal(f.lane.sessions.size, 0);
    assert.equal(result.status, 'rejected');
    assert.equal(result.reason.details.code, 'TARGET_OWNERSHIP_CONFLICT');
    assert(!result.reason.details.mayHaveExecuted && !result.reason.details.retrySafe);
    assert.doesNotMatch(result.reason.message, /Private|https?:/);
    tabs.create = create;
    tabs.get = get;
    const peer = await f.run('b', 'open', openURL);
    assert(peer.opened);
    assert.deepEqual(attached, [2]);
    assert.deepEqual(await targets(), [2, 2, 2]);
  });
}

test('a duplicate creation response cannot take over another owner or close its tab', async () => {
  const f = fixture();
  const opened = await f.run('a', 'open', openURL);
  f.lane.api.tabs.create = async () => ({ id: 1, windowId: 7, active: false });
  const before = f.calls.length;
  await assert.rejects(
    f.run('b', 'open', openURL),
    (e) => e.details.code === 'TARGET_OWNERSHIP_CONFLICT',
  );
  assert.equal(f.calls.length, before);
  assert.equal((await f.run('a', 'status')).surface.id, opened.id);
  assert.equal(f.lane.sessions.size, 1);
  assert(f.tabs.has(1));
});

for (const pressure of ['one slot', 'connection churn']) {
  test('disconnect fences an unacknowledged tab creation under ' + pressure, async () => {
    const f = fixture();
    if (pressure === 'one slot') f.lane.maxQueued = 1;
    const creating = Promise.withResolvers();
    const finish = Promise.withResolvers();
    const create = f.lane.api.tabs.create;
    f.lane.api.tabs.create = async (...args) => {
      creating.resolve();
      await finish.promise;
      return create(...args);
    };
    const open = (id) => f.run(id, 'open', { url: 'https://example.com/' + id });
    const pending = open('departing');
    await creating.promise;
    const others = [];
    if (pressure === 'connection churn') {
      // The broker can retire connections while their extension work
      // is still waiting for the shared tab strip.
      for (let i = 0; i < 63; i++) {
        const id = 'gone-' + i;
        others.push(open(id), f.lane.cancel(id));
      }
      others.push(open('live'));
    }
    const departures = Promise.allSettled(others);
    const cleanup = f.lane.cancel('departing');
    await new Promise((resolve) => setImmediate(resolve));
    finish.resolve();
    const [outcome] = await Promise.allSettled([pending, cleanup, departures]);
    const urls = f.calls.filter(([method]) => method === 'Page.navigate').map(([, , p]) => p.url);
    assert.deepEqual(urls, pressure === 'one slot' ? [] : ['https://example.com/live']);
    assert.equal(outcome.status, 'rejected');
    assert.equal(outcome.reason.details.mayHaveExecuted, false);
    assert(!f.lane.sessions.has('departing'));
    assert.equal(f.lane.sessions.size, urls.length);
    assert.equal(f.tabs.size, urls.length);
    assert.equal(f.lane.cancelled.size, 0);
    assert.equal(f.lane.queued, 0);
  });
}

test('disconnect at queue capacity waits for the active input before human release', async () => {
  const f = fixture();
  await f.run('a', 'open', { url: 'https://example.com' });
  const { frame } = await f.run('a', 'screenshot');
  const sent = Promise.withResolvers();
  const acknowledge = Promise.withResolvers();
  const command = f.lane.api.debugger.sendCommand;
  f.lane.api.debugger.sendCommand = async (target, method, args) => {
    if (method === 'Input.insertText') {
      sent.resolve();
      await acknowledge.promise;
    }
    return command(target, method, args);
  };
  f.lane.maxQueued = 1;
  const input = f.run('a', 'type', { frame, text: 'synthetic' });
  const unknown = assert.rejects(input, (error) => error.details.mayHaveExecuted);
  await sent.promise;
  const cleanup = f.lane.cancel('a');
  const owner = f.lane.sessions.get('a');
  await new Promise((resolve) => setImmediate(resolve));
  const pending = owner.control;
  await assert.rejects(f.lane.release('a'), /Take human control/);
  acknowledge.resolve();
  await Promise.all([unknown, cleanup]);
  assert.equal(pending, 'HANDOFF_PENDING');
  assert.equal(owner.control, 'HUMAN_CONTROL');
  assert.equal(owner.uncertain, true);
  assert.equal(owner.releaseOnly, true);
  await f.lane.release('a');
  assert(f.tabs.has(1));
});

test('disconnect close failure cannot claim an owner that replaced the lost tab', async () => {
  const f = fixture();
  await f.run('a', 'open', { url: 'https://example.com' });
  const started = Promise.withResolvers();
  const unblock = Promise.withResolvers();
  const old = f.lane.sessions.get('a');
  f.lane.tabEdit = async () => {
    started.resolve();
    await unblock.promise;
    throw Error('The old tab disappeared');
  };
  const cleanup = f.lane.cancel('a');
  await started.promise;
  f.lane.tabDetached(old.tabId);
  const replacement = { ...old, tabId: 2, surfaceId: crypto.randomUUID() };
  f.lane.sessions.set('a', replacement);
  unblock.resolve();
  await cleanup;
  assert.equal(f.lane.sessions.get('a'), replacement);
  assert.equal(replacement.control, 'AGENT_CONTROL');
  assert(!replacement.releaseOnly);
});

test('recreation during close preparation cannot remove the old tab after human reclamation', async () => {
  const f = fixture();
  await f.run('a', 'open', { url: 'https://example.com' });
  let entered, release;
  const preparingClose = new Promise((r) => {
    entered = r;
  });
  const tabEdit = f.lane.tabEdit.bind(f.lane);
  f.lane.tabEdit = async (...args) => {
    entered();
    await new Promise((r) => {
      release = r;
    });
    return tabEdit(...args);
  };
  const close = f.run('a', 'close');
  await preparingClose;
  f.lane.windowRemoved(7);
  f.tabs.get(1).windowId = 99;
  f.lane.configure(7, ['https://example.com']);
  release();
  await assert.rejects(close, /recreated/);
  assert(f.tabs.has(1));
});

test('takeover during close preparation preserves the exact owned tab', async () => {
  const f = fixture();
  const opened = await f.run('a', 'open', { url: 'https://example.com' });
  const preparingClose = Promise.withResolvers();
  const releaseClose = Promise.withResolvers();
  const tabEdit = f.lane.tabEdit.bind(f.lane);
  f.lane.tabEdit = async (...args) => {
    preparingClose.resolve();
    await releaseClose.promise;
    return tabEdit(...args);
  };
  const close = f.run('a', 'close');
  const refused = assert.rejects(
    close,
    (error) => error.details.code === 'HUMAN_CONTROL' && error.details.mayHaveExecuted === false,
  );
  await preparingClose.promise;
  const takeover = f.lane.pause('a');
  const humanControl = assert.doesNotReject(takeover);
  releaseClose.resolve();
  await Promise.all([refused, humanControl]);
  assert.equal((await takeover).control, 'HUMAN_CONTROL');
  const { surface } = await f.run('a', 'status');
  assert.equal(surface.id, opened.id);
  assert.equal(surface.control, 'HUMAN_CONTROL');
  assert(f.tabs.has(1));
});

test('target capture preserves selection and staged fallback only borrows the exact start tab', async () => {
  const f = fixture();
  await f.run('a', 'open', { url: 'https://example.com' });
  const shot = await f.run('a', 'screenshot');
  assert.equal(shot.captureRoute, 'target-surface');
  assert.ok(!f.calls.some(([name, , params]) => name === 'update' && params.active));
  const original = f.lane.api.debugger.sendCommand;
  let captures = 0;
  f.lane.api.debugger.sendCommand = (t, m, p) => {
    if (m === 'Page.captureScreenshot' && ++captures <= 2)
      throw Error('Unable to capture screenshot');
    return original(t, m, p);
  };
  const { switched, anchor } = workspaceStart(f, true);
  const start = anchor.url;
  anchor.url = 'https://human.invalid/';
  const staged = () => f.run('a', 'screenshot', { allowLaneSelection: true });
  await assert.rejects(staged(), (e) => e.details.code === 'BACKGROUND_TAB_REQUIRED');
  assert.deepEqual(switched, []);
  anchor.url = start;
  captures = 0;
  const fresh = await staged();
  assert.equal(fresh.captureRoute, 'selected-in-lane');
  assert.deepEqual(switched, [1, 77]);
  assert.equal(f.tabs.get(1).active, false);
  assert.ok(fresh.frame);
  await f.run('a', 'type', { frame: fresh.frame, text: 'ok' });
});

test('inspection-only capture clears the earlier input frame and issues none', async () => {
  const f = fixture();
  await f.run('a', 'open', { url: 'https://example.com' });
  const previous = await f.run('a', 'screenshot');
  const shot = await f.lane.run({ session: 'a', op: 'screenshot', inspectionOnly: true });
  assert.equal(shot.observationOnly, true);
  assert.equal(shot.frame, undefined);
  await assert.rejects(
    f.run('a', 'type', { frame: previous.frame, text: 'fixture' }),
    (error) => error.details.code === 'OBSERVATION_REQUIRED',
  );
  assert(!f.calls.some(([method]) => method === 'Input.insertText'));
});
test('an unconfirmed key release fences new input on just its target', async () => {
  const f = fixture();
  for (const id of ['a', 'b']) await f.run(id, 'open', { url: 'https://example.com' });
  const send = f.lane.api.debugger.sendCommand;
  f.lane.api.debugger.sendCommand = (target, method, params) => {
    if (method === 'Input.dispatchKeyEvent' && params.type === 'keyUp')
      throw Error('disconnected fixture');
    return send(target, method, params);
  };
  const get = (id) => f.run(id, 'screenshot');
  await assert.rejects(
    f.run('a', 'key', { frame: (await get('a')).frame, key: 'Enter' }),
    /disconnected/,
  );
  const shot = await get('a');
  assert.equal(shot.inputState, 'release-unconfirmed');
  await assert.rejects(f.run('a', 'navigate', { url: 'https://example.com' }), /Interrupted/);
  await assert.rejects(f.run('a', 'type', { frame: shot.frame, text: 'next' }), /Interrupted/);
  await f.run('b', 'hover', { frame: (await get('b')).frame, x: 12, y: 34 });
  assert.deepEqual((await get('b')).virtualPointer, { x: 12, y: 34 });
  await f.run('a', 'close');
  await f.run('a', 'open', { url: 'https://example.com' });
  assert.equal((await get('a')).inputState, 'idle');
});
test('independent direct captures share one readback while the first image settles', async () => {
  const f = fixture();
  for (const id of ['a', 'b']) await f.run(id, 'open', { url: 'https://example.com' });
  f.lane.captureSettleMs = 120;
  const send = f.lane.api.debugger.sendCommand;
  let active = 0,
    started = 0,
    firstSettled = false,
    overlapped = false;
  f.lane.api.debugger.sendCommand = async (target, method, params) => {
    if (method !== 'Page.captureScreenshot') return send(target, method, params);
    assert.equal(active++, 0);
    if (++started === 2) overlapped = !firstSettled;
    await new Promise((r) => setImmediate(r));
    active--;
    return send(target, method, params);
  };
  await Promise.all([
    f.run('a', 'screenshot').then(() => {
      firstSettled = true;
    }),
    f.run('b', 'screenshot'),
  ]);
  assert.ok(overlapped);
});

test('a held capture does not queue unrelated work behind an idle slot', async () => {
  const f = fixture();
  for (const id of ['a', 'b', 'c']) await f.run(id, 'open', { url: 'https://example.com' });
  const settling = Promise.withResolvers();
  const release = Promise.withResolvers();
  const owned = f.lane.owned.bind(f.lane);
  let ownerReads = 0;
  f.lane.owned = async (session, ...args) => {
    if (session === 'a' && ++ownerReads === 2) {
      settling.resolve();
      await release.promise;
    }
    return owned(session, ...args);
  };
  const first = f.run('a', 'screenshot');
  await settling.promise;
  assert((await f.run('b', 'screenshot')).frame);
  const last = f.run('c', 'screenshot');
  let passedWhileHeld;
  try {
    passedWhileHeld = await Promise.race([
      last.then((shot) => Boolean(shot.frame)),
      new Promise((resolve) => setTimeout(resolve, 250, false)),
    ]);
  } finally {
    release.resolve();
    await Promise.all([first, last]);
  }
  assert.equal(passedWhileHeld, true);
});

test('queued captures do not delay takeover and are refused after handback', async () => {
  const f = fixture();
  for (const id of ['a', 'b', 'c']) await f.run(id, 'open', { url: 'https://example.com' });
  const bothSettling = Promise.withResolvers();
  const release = Promise.withResolvers();
  const owned = f.lane.owned.bind(f.lane);
  const counts = new Map();
  let settling = 0;
  f.lane.owned = async (session, ...args) => {
    counts.set(session, (counts.get(session) ?? 0) + 1);
    if (session !== 'c' && counts.get(session) === 2) {
      if (++settling === 2) bothSettling.resolve();
      await release.promise;
    }
    return owned(session, ...args);
  };
  const captures = Promise.all(['a', 'b'].map((id) => f.run(id, 'screenshot')));
  await bothSettling.promise;
  const refused = assert.rejects(
    f.run('c', 'screenshot'),
    (error) => error.details.code === 'OPERATION_CANCELLED' && !error.details.mayHaveExecuted,
  );
  await new Promise(setImmediate);
  const takeover = f.lane.pause('c');
  try {
    const state = await Promise.race([
      takeover.then(({ control }) => control),
      new Promise((resolve) => setTimeout(resolve, 250, 'waiting')),
    ]);
    assert.equal(state, 'HUMAN_CONTROL');
    await f.lane.resume('c');
  } finally {
    release.resolve();
    await Promise.all([captures, takeover, refused]);
  }
  assert(!f.calls.some(([method, tab]) => method === 'Page.captureScreenshot' && tab === 3));
});

test('broker memory waits cannot outlive a takeover or a newer capture', async () => {
  const f = fixture();
  await f.run('a', 'open', { url: 'https://example.com' });
  const shot = (captureFence) =>
    f.lane.run({ op: 'screenshot', session: 'a', args: {}, captureFence });
  f.lane.markCapture('a', 'old');
  await f.lane.pause('a');
  await f.lane.resume('a');
  await assert.rejects(shot('old'), /Ownership changed/);
  f.lane.markCapture('a', 'abandoned');
  f.lane.markCapture('a', 'fresh');
  await assert.rejects(shot('abandoned'), /Ownership changed/);
  assert((await shot('fresh')).frame);
  await assert.rejects(shot('fresh'), /Ownership changed/);
});

test('idle staging keeps no resolved screenshot payload', async () => {
  const { lane } = fixture();
  const image = { data: 'synthetic' };
  assert.equal(await lane.stage(() => image), image);
  assert.equal(await lane.stagingTail, undefined);
});

test('a first plain capture waits for the acknowledged document outside the capture slots', async () => {
  const f = fixture();
  await f.run('a', 'open', { url: 'https://example.com/' });
  await f.run('b', 'open', { url: 'https://example.com/peer' });
  const tab = f.tabs.get(1);
  tab.pendingUrl = tab.url;
  let refused = 0;
  const scheduled = f.lane.scheduleCapture.bind(f.lane);
  f.lane.scheduleCapture = async (execute) => {
    try {
      return await scheduled(execute);
    } catch (error) {
      assert.equal(error.details.code, 'OBSERVATION_REQUIRED');
      assert.equal(f.lane.capturesActive, 0);
      assert.equal(f.lane.sessions.get('a').frame, null);
      if (++refused === 1) {
        assert((await f.run('b', 'screenshot')).frame);
        assert.deepEqual(
          f.calls.filter(([m]) => m === 'Page.captureScreenshot').map(([, id]) => id),
          [2],
        );
      } else delete tab.pendingUrl;
      throw error;
    }
  };
  const shot = await f.run('a', 'screenshot');
  assert.equal(refused, 2);
  assert(shot.frame);
  assert.deepEqual(
    f.calls.filter(([m]) => m === 'Page.captureScreenshot').map(([, id]) => id),
    [2, 1],
  );
  assert.equal(f.calls.filter(([m]) => m === 'Page.navigate').length, 2);
  assert(!f.calls.some(([m]) => m.startsWith('Input.')));
});
test('a permanently pending first document never grants a frame and uses one bounded grace period', async () => {
  const f = fixture();
  await f.run('a', 'open', { url: 'https://example.com/' });
  const tab = f.tabs.get(1);
  tab.pendingUrl = tab.url;
  let starts = 0;
  const original = f.lane.scheduleCapture.bind(f.lane);
  f.lane.scheduleCapture = (execute) => {
    starts++;
    return original(execute);
  };
  const refused = (error) =>
    error.details.code === 'OBSERVATION_REQUIRED' && error.details.mayHaveExecuted === false;
  await assert.rejects(f.run('a', 'screenshot'), refused);
  assert.equal(starts, 4);
  await assert.rejects(f.run('a', 'screenshot'), refused);
  assert.equal(starts, 5);
  assert.equal(f.lane.sessions.get('a').frame, null);
  assert(!f.calls.some(([m]) => m === 'Page.captureScreenshot'));
  delete tab.pendingUrl;
  assert((await f.run('a', 'screenshot')).frame);
});

test('pending capture rechecks the original owner and cannot cross pause, focus, stop or movement', async () => {
  for (const change of ['pause', 'focus', 'stop', 'move', 'replace']) {
    const f = fixture();
    await f.run('a', 'open', { url: 'https://example.com/' });
    await f.run('a', 'navigate', { url: 'https://example.com/new' });
    const tab = f.tabs.get(1);
    tab.pendingUrl = tab.url;
    const scheduled = f.lane.scheduleCapture.bind(f.lane);
    let rechecked = false;
    f.lane.scheduleCapture = async (execute) => {
      try {
        return await scheduled(execute);
      } catch (error) {
        if (!rechecked) {
          rechecked = true;
          assert.equal(error.details.code, 'OBSERVATION_REQUIRED');
          delete tab.pendingUrl;
          if (change === 'pause') await f.lane.pause('a');
          if (change === 'focus') f.lane.focusChanged(7);
          if (change === 'stop') await f.lane.stopAccess();
          if (change === 'move') tab.windowId = 98;
          if (change === 'replace') {
            f.lane.windowRemoved(7);
            f.lane.configure(8, ['https://example.com']);
          }
        }
        throw error;
      }
    };
    const expected = {
      pause: 'OPERATION_CANCELLED',
      focus: 'FOCUS_ISOLATION_UNSUPPORTED',
      stop: 'GRANT_REVOKED',
      move: 'TARGET_OWNERSHIP_CONFLICT',
      replace: 'SESSION_RECOVERY_REQUIRED',
    };
    await assert.rejects(
      f.run('a', 'screenshot'),
      (error) =>
        error.details?.code === expected[change] && error.details.mayHaveExecuted === false,
    );
    assert(rechecked);
    assert(!f.calls.some(([m]) => m === 'Page.captureScreenshot'), change);
    assert.equal(f.calls.filter(([m]) => m === 'Page.navigate').length, 2);
    assert(!f.lane.sessions.get('a')?.frame);
    if (change === 'move') assert.equal(f.tabs.get(1).windowId, 98);
  }
});
test('the initial wait never restarts a capture whose pixel read already began', async () => {
  const f = fixture();
  await f.run('a', 'open', { url: 'https://example.com/' });
  const original = f.lane.api.debugger.sendCommand;
  f.lane.api.debugger.sendCommand = async (target, method, ...args) => {
    const reply = await original(target, method, ...args);
    if (method === 'Page.captureScreenshot') f.tabs.get(1).pendingUrl = 'https://example.com/next';
    return reply;
  };
  let starts = 0;
  const schedule = f.lane.scheduleCapture.bind(f.lane);
  f.lane.scheduleCapture = (execute) => {
    starts++;
    return schedule(execute);
  };
  await assert.rejects(f.run('a', 'screenshot'), (e) => e.details.code === 'OBSERVATION_REQUIRED');
  assert.equal(starts, 1);
  assert.equal(f.calls.filter(([m]) => m === 'Page.captureScreenshot').length, 1);
  assert.equal(f.lane.sessions.get('a').frame, null);
});

test('renderer input timeout remains uncertain and cannot be replayed', async () => {
  const f = fixture();
  await f.run('a', 'open', { url: 'https://example.com/' });
  const shot = await f.run('a', 'screenshot');
  f.lane.commandTimeoutMs = 5;
  const send = f.lane.api.debugger.sendCommand;
  f.lane.api.debugger.sendCommand = (target, method, params) => {
    if (method === 'Input.insertText') {
      f.calls.push([method, target.tabId, params]);
      return new Promise(() => {});
    }
    return send(target, method, params);
  };
  await assert.rejects(f.run('a', 'type', { frame: shot.frame, text: 'synthetic' }), (error) => {
    assert.equal(error.details.code, 'OPERATION_OUTCOME_UNKNOWN');
    assert.equal(error.details.reasonCode, 'RENDERER_TIMEOUT');
    assert.equal(error.details.mayHaveExecuted, true);
    assert.equal(error.details.retrySafe, false);
    assert.equal(error.details.humanActionRequired, false);
    return true;
  });
  await assert.rejects(f.run('a', 'type', { frame: shot.frame, text: 'synthetic' }));
  assert.equal(f.calls.filter(([method]) => method === 'Input.insertText').length, 1);
});

test('renderer delay does not diagnose focus while actual focus guards retain their classification', () => {
  const timeout = describeFailure(
    Error('Renderer command timed out (a minimized window may be involved)'),
  );
  assert.equal(timeout.code, 'RENDERER_TIMEOUT');
  assert.equal(timeout.humanActionRequired, false);
  for (const message of ['Lane is focused by a human', 'Lane is minimized', 'picker was blocked']) {
    const guard = describeFailure(Error(message));
    assert.equal(guard.code, 'FOCUS_ISOLATION_UNSUPPORTED');
    assert.equal(guard.humanActionRequired, true);
    assert.equal(guard.mayHaveExecuted, false);
  }
});

test('focusing one held tab pauses peers until focus returns and observations are renewed', async () => {
  const f = fixture();
  await f.run('a', 'open', { url: 'https://example.com/' });
  await f.run('b', 'open', { url: 'https://example.com/' });
  await f.run('b', 'screenshot');
  const owners = [...f.lane.sessions.values()];
  await f.lane.pause('a', 'manual_review');
  const old = await f.run('b', 'screenshot');
  f.window.focused = true;
  f.lane.focusChanged(7);
  await assert.rejects(f.run('b', 'screenshot'), (error) => {
    assert.equal(error.details.code, 'FOCUS_ISOLATION_UNSUPPORTED');
    assert.equal(error.details.mayHaveExecuted, false);
    return true;
  });
  await assert.rejects(f.lane.resume('a'), /focused/);
  assert.equal(f.lane.sessions.get('a').control, 'HUMAN_CONTROL');
  assert.equal(f.lane.sessions.get('b').control, 'AGENT_CONTROL');
  f.window.focused = false;
  await f.lane.resume('a');
  await assert.rejects(f.run('b', 'click', { frame: old.frame, x: 20, y: 20 }), (error) => {
    assert.equal(error.details.code, 'OBSERVATION_REQUIRED');
    assert.equal(error.details.mayHaveExecuted, false);
    return /Stale/.test(error.message);
  });
  assert.equal(f.calls.filter(([method]) => method.startsWith('Input.')).length, 0);
  for (const session of ['a', 'b']) {
    const fresh = await f.run(session, 'screenshot');
    await f.run(session, 'type', { frame: fresh.frame, text: 'synthetic' });
  }
  assert.deepEqual([...f.lane.sessions.values()], owners);
  assert.equal(f.calls.filter(([method]) => method === 'Input.insertText').length, 2);
});

test('require an explicitly unselected tab before any input, navigation or document action', async () => {
  for (const active of [true, undefined, 0]) {
    const f = fixture();
    await f.run('a', 'open', { url: 'https://example.com' });
    const owner = f.lane.sessions.get('a');
    const { frame } = await f.run('a', 'screenshot');
    f.tabs.get(1).active = active;
    const refused = (e) =>
      e.details.code === 'BACKGROUND_TAB_REQUIRED' &&
      e.details.humanActionRequired &&
      !e.details.mayHaveExecuted &&
      !e.details.retrySafe;
    const before = f.calls.length;
    await assert.rejects(f.run('a', 'key', { frame, key: 'Enter' }), refused);
    assert.equal(owner.releasePending, false);
    assert.equal(owner.frame, null);
    await assert.rejects(f.run('a', 'navigate', { url: 'https://example.com/b' }), refused);
    for (const method of [
      'Input.dispatchMouseEvent',
      'Input.insertText',
      'Runtime.callFunctionOn',
    ]) {
      await assert.rejects(f.lane.command(owner, method), refused);
    }
    assert.equal(f.calls.length, before);
  }
});

test('activation fences just this owner, including when tabs.get returns its earlier state', async () => {
  const f = fixture();
  for (const id of ['a', 'b']) await f.run(id, 'open', { url: 'https://example.com' });
  const peer = await f.run('b', 'screenshot');
  const a = f.lane.sessions.get('a');
  const first = await f.run('a', 'screenshot');
  a.review = { action: 'private' };
  f.lane.tabActivated(1, 8);
  assert.equal(a.frame, first.frame);
  f.lane.tabActivated(1, 7);
  assert.equal(a.frame, null);
  assert.equal(a.review, undefined);
  await assert.rejects(f.run('a', 'type', { frame: first.frame, text: 'ignored' }), /Stale/);
  const { frame } = await f.run('a', 'screenshot');
  const get = f.lane.api.tabs.get;
  f.lane.api.tabs.get = async (id) => {
    const snapshot = { ...(await get(id)) };
    if (id === 1 && a.releasePending) f.lane.tabActivated(1, 7);
    return snapshot;
  };
  await assert.rejects(
    f.run('a', 'key', { frame, key: 'Enter' }),
    (e) => e.details.code === 'BACKGROUND_TAB_REQUIRED',
  );
  assert.equal(a.releasePending, false);
  await f.run('b', 'type', { frame: peer.frame, text: 'separate' });
  assert.deepEqual(
    f.calls.filter(([m]) => m.startsWith('Input.')).map(([m, id]) => [m, id]),
    [['Input.insertText', 2]],
  );
});

test('selection after a press does not permit a compensating release or a second click', async () => {
  const f = fixture();
  await f.run('a', 'open', { url: 'https://example.com' });
  const { frame } = await f.run('a', 'screenshot');
  const send = f.lane.api.debugger.sendCommand;
  f.lane.api.debugger.sendCommand = (target, method, params) => {
    if (params.type === 'mousePressed') f.lane.tabActivated(1, 7);
    return send(target, method, params);
  };
  const click = { frame, x: 10, y: 20 };
  await assert.rejects(
    f.run('a', 'click', click),
    (e) =>
      e.details.code === 'OPERATION_OUTCOME_UNKNOWN' &&
      e.details.reasonCode === 'BACKGROUND_TAB_REQUIRED' &&
      e.details.mayHaveExecuted,
  );
  assert.equal(f.lane.sessions.get('a').releasePending, true);
  const fresh = await f.run('a', 'screenshot');
  await assert.rejects(
    f.run('a', 'click', { ...click, frame: fresh.frame }),
    (e) => e.details.code === 'INPUT_RELEASE_UNCONFIRMED',
  );
  assert.deepEqual(
    f.calls.filter(([m]) => m.startsWith('Input.')).map(([, , p]) => p.type),
    ['mouseMoved', 'mousePressed'],
  );
});

function workspaceStart(f, active = false) {
  const anchor = {
    id: 77,
    url: 'chrome-extension://fixture/anchor.html',
    active,
    status: 'complete',
    windowId: 7,
  };
  f.tabs.set(anchor.id, anchor);
  const start = {
    documentUrl: anchor.url,
    documentId: 'live-document',
    contextType: 'TAB',
    frameId: 0,
    tabId: anchor.id,
    windowId: 7,
    incognito: false,
  };
  const contexts = [start];
  f.lane.api.runtime = {
    getURL: (path) => 'chrome-extension://fixture/' + path,
    getContexts: async (filter) => {
      assert.deepEqual(filter, {
        contextTypes: ['TAB'],
        documentUrls: ['chrome-extension://fixture/anchor.html'],
        windowIds: [7],
      });
      return structuredClone(contexts);
    },
  };
  const switched = [];
  f.lane.api.tabs.update = async (id, options) => {
    assert.deepEqual(options, { active: true });
    switched.push(id);
    for (const tab of f.tabs.values()) tab.active = tab.id === id;
    f.lane.tabActivated(id, 7);
    return { ...f.tabs.get(id) };
  };
  return { anchor, start, contexts, switched };
}
async function heldSelection(staged = false) {
  const f = fixture();
  await f.lane.run({ session: 'a', op: 'open', args: { url: 'https://example.com/' }, staged });
  if (!staged) await f.lane.pause('a');
  const s = f.lane.sessions.get('a');
  const tab = f.tabs.get(s.tabId);
  tab.active = true;
  f.lane.tabActivated(s.tabId, 7);
  const expected = { surfaceId: s.surfaceId, controlEpoch: s.controlEpoch, returnToStart: true };
  return { ...f, s, tab, expected, ...workspaceStart(f) };
}

test('only a disclosed handback can select the live start page while the tab is held', async () => {
  const f = await heldSelection();
  for (const returnToStart of [false, undefined, 'true']) {
    await assert.rejects(
      f.lane.resume('a', { ...f.expected, returnToStart }),
      (e) => e.details.code === 'BACKGROUND_TAB_REQUIRED',
    );
    assert.equal(f.s.control, 'HUMAN_CONTROL');
  }
  assert.deepEqual(f.switched, []);
  const update = f.lane.api.tabs.update;
  f.lane.api.tabs.update = async (...args) => {
    assert.equal(f.s.control, 'HUMAN_CONTROL');
    assert.equal(f.s.returning, true);
    await assert.rejects(f.lane.resume('a', f.expected), /cannot be handed back/);
    await assert.rejects(f.run('a', 'screenshot'), (e) => e.details.code === 'HUMAN_CONTROL');
    return update(...args);
  };
  const result = await f.lane.resume('a', f.expected);
  assert.deepEqual(result, { control: 'AGENT_CONTROL', observationRequired: true });
  assert.deepEqual(f.switched, [77]);
  assert.equal(f.tab.active, false);
  assert.equal(f.s.frame, null);
  const { frame } = await f.run('a', 'screenshot');
  await f.run('a', 'type', { frame, text: 'ok' });
});

test('absent, ambiguous, moved or navigating start pages never trigger selection', async () => {
  for (const change of [
    (f) => f.contexts.pop(),
    (f) => f.contexts.push({ ...f.start, tabId: 78 }),
    (f) => (f.start.tabId = 1),
    (f) => (f.start.frameId = 1),
    (f) => (f.start.documentUrl += '?foreign'),
    (f) => (f.start.contextType = 'POPUP'),
    (f) => (f.start.windowId = 8),
    (f) => (f.start.incognito = true),
    (f) => (f.start.documentId = ''),
    (f) => (f.anchor.windowId = 8),
    (f) => (f.anchor.active = true),
    (f) => (f.anchor.pendingUrl = 'https://example.com/'),
    (f) => (f.anchor.status = 'loading'),
    (f) => (f.anchor.url = 'https://example.com/'),
    (f) => (f.tab.pendingUrl = 'https://example.com/next'),
    (f) => (f.tab.active = undefined),
    (f) => (f.window.state = 'minimized'),
    (f) => (f.window.focused = true),
    (f) =>
      (f.lane.api.runtime.getContexts = async () => {
        throw Error('missing');
      }),
  ]) {
    const f = await heldSelection();
    change(f);
    await assert.rejects(f.lane.resume('a', f.expected), String(change));
    assert.equal(f.s.control, 'HUMAN_CONTROL');
    assert.deepEqual(f.switched, []);
  }
});

test('a selection or authority change before dispatch cannot be hidden by older tab reads', async () => {
  for (const change of [
    (f) => f.lane.tabActivated(99, 7),
    (f) => f.lane.focusChanged(7),
    (f) => f.lane.setAccess('a', 'observe'),
    (f) => f.lane.invalidate(1),
    (f) => f.lane.suspend('a'),
    (f) => f.lane.tabDetached(1),
    (f) => f.lane.windowRemoved(7),
    (f) => f.lane.release('a'),
    (f) => f.lane.stopAccess(),
    (f) => (f.start.documentId = 'reloaded'),
  ]) {
    const f = await heldSelection();
    const get = f.lane.api.runtime.getContexts;
    let count = 0;
    f.lane.api.runtime.getContexts = async (filter) => {
      if (++count === 2) await change(f);
      return get(filter);
    };
    await assert.rejects(f.lane.resume('a', f.expected), String(change));
    assert.deepEqual(f.switched, []);
    assert.notEqual(f.s.control, 'AGENT_CONTROL');
  }
});

test('handback verifies selection and control again after the one allowed update', async () => {
  for (const change of [
    (f) => f.lane.focusChanged(7),
    (f) => (f.window.focused = true),
    (f) => f.lane.setAccess('a', 'observe'),
    (f) => f.lane.stopAccess(),
    (f) => f.lane.release('a'),
    (f) => (f.tab.windowId = 9),
    (f) => (f.tab.active = true),
    (f) => (f.anchor.active = false),
    (f) => (f.anchor.pendingUrl = 'https://example.com/'),
    (f) => (f.start.documentId = 'reloaded'),
    (f) => f.lane.tabActivated(77, 7),
    () => {
      throw Error('ambiguous update');
    },
  ]) {
    const f = await heldSelection();
    const update = f.lane.api.tabs.update;
    f.lane.api.tabs.update = async (...args) => {
      const result = await update(...args);
      await change(f);
      return result;
    };
    await assert.rejects(
      f.lane.resume('a', f.expected),
      (e) => e.details.code === 'BACKGROUND_TAB_REQUIRED',
    );
    assert.deepEqual(f.switched, [77]);
    assert.notEqual(f.s.control, 'AGENT_CONTROL');
  }
});

test('a sign-in return proof permits at most one confirmed switch, bound to its document', async () => {
  for (const failure of ['none', 'commit', 'navigation', 'lost reply', 'proof replaced']) {
    const f = await heldSelection();
    const response = { loader: 'one' };
    const proof = {
      url: f.tab.url,
      opened: true,
      accepted: true,
      returnToStart: true,
      response,
      committed: response,
      revision: f.s.navigationRevision,
      epoch: f.s.controlEpoch,
    };
    f.s.authReturn = proof;
    const update = f.lane.api.tabs.update;
    f.lane.api.tabs.update = async (...args) => {
      const result = await update(...args);
      if (failure === 'commit') proof.committed = { loader: 'another' };
      if (failure === 'navigation') f.lane.invalidate(1);
      if (failure === 'lost reply') throw Error('discarded reply');
      if (failure === 'proof replaced') f.s.authReturn = undefined;
      return result;
    };
    if (failure === 'none') {
      assert.equal(await f.lane.maybeReturnAfterSignIn(f.s), true);
      assert.equal(f.s.control, 'AGENT_CONTROL');
    } else {
      await assert.rejects(f.lane.maybeReturnAfterSignIn(f.s));
      assert.equal(f.s.control, 'HUMAN_CONTROL');
    }
    assert.equal(await f.lane.maybeReturnAfterSignIn(f.s), false);
    assert.deepEqual(f.switched, [77]);
  }
});

test('a staged offer becomes claimable only in the background and expires on reselection', async () => {
  const f = await heldSelection(true);
  await assert.rejects(f.lane.offer('a'), (e) => e.details.code === 'BACKGROUND_TAB_REQUIRED');
  await f.lane.offer('a', undefined, f.expected);
  assert.deepEqual(f.switched, [77]);
  const [offer] = (await f.run('receiver', 'status')).offers;
  assert.equal(offer.surfaceId, f.s.surfaceId);
  f.tab.active = true;
  assert.deepEqual((await f.run('receiver', 'status')).offers, []);
  f.lane.tabActivated(1, 7);
  f.tab.active = false;
  await assert.rejects(
    f.run('receiver', 'adopt', { offerId: offer.id, url: offer.origin }),
    (e) => e.details.code === 'TAB_OFFER_UNAVAILABLE',
  );
});

test('no input frame escapes selection before, during or after the screenshot read', async () => {
  for (const phase of ['before', 'during', 'event']) {
    const f = fixture();
    await f.run('a', 'open', { url: 'https://example.com' });
    const tab = f.tabs.get(1);
    const send = f.lane.api.debugger.sendCommand;
    if (phase === 'before') tab.active = true;
    f.lane.api.debugger.sendCommand = async (t, m, p) => {
      const response = await send(t, m, p);
      if (m === 'Page.captureScreenshot') {
        if (phase === 'during') tab.active = true;
        if (phase === 'event') f.lane.tabActivated(1, 7);
      }
      return response;
    };
    await assert.rejects(
      f.run('a', 'screenshot'),
      (e) => e.details.code === 'BACKGROUND_TAB_REQUIRED' && !e.details.mayHaveExecuted,
    );
    assert.equal(f.lane.sessions.get('a').frame, null);
    assert.equal(
      f.calls.some(([m]) => m === 'Page.captureScreenshot'),
      phase !== 'before',
    );
    tab.active = true;
    const inspection = await f.lane.run({ session: 'a', op: 'screenshot', inspectionOnly: true });
    assert.equal(inspection.frame, undefined);
    assert.equal(inspection.observationOnly, true);
  }
});

test('capture staging neither replaces another agent nor follows a changed start document', async () => {
  for (const mode of [
    'peer',
    'start replaced',
    'access reduced',
    'selection changed',
    'read only',
  ]) {
    const f = fixture();
    for (const session of ['a', 'b']) await f.run(session, 'open', { url: 'https://example.com' });
    const { start, switched } = workspaceStart(f, mode !== 'peer');
    if (mode === 'peer') f.tabs.get(2).active = true;
    if (mode === 'read only') f.lane.setAccess('a', 'observe');
    const send = f.lane.api.debugger.sendCommand;
    let captures = 0;
    f.lane.api.debugger.sendCommand = (target, method, params) => {
      if (method === 'Page.captureScreenshot' && ++captures <= 2)
        throw Error('Unable to capture screenshot');
      return send(target, method, params);
    };
    const update = f.lane.api.tabs.update;
    f.lane.api.tabs.update = async (...args) => {
      const tab = await update(...args);
      if (mode === 'start replaced') start.documentId = 'new-document';
      if (mode === 'access reduced') f.lane.setAccess('a', 'observe');
      if (mode === 'selection changed') f.lane.tabActivated(2, 7);
      return tab;
    };
    await assert.rejects(
      f.run('a', 'screenshot', { allowLaneSelection: true }),
      (e) => e.details.code === 'BACKGROUND_TAB_REQUIRED',
    );
    assert.deepEqual(switched, ['peer', 'read only'].includes(mode) ? [] : [1]);
    assert.equal(captures, 2);
    assert.equal(f.lane.sessions.get('a').frame, null);
  }
});

test('the offer control waits for completion at the displayed origin before publication', async () => {
  const { lane, tab, s, expected } = await heldSelection(true);
  assert.equal(lane.readyToOffer(s, tab), true);
  for (const change of [
    { url: 'https://elsewhere.invalid/' },
    { url: 'about:blank' },
    { pendingUrl: 'https://example.com/next' },
    { status: 'loading' },
    { id: 99 },
    { windowId: 8 },
    { active: undefined },
  ])
    assert.equal(lane.readyToOffer(s, { ...tab, ...change }), false);
  tab.status = 'loading';
  await assert.rejects(lane.offer('a', undefined, expected));
  assert.equal(Boolean(s.offered), false);
  tab.status = 'complete';
  assert.equal(await lane.shareable(s), false);
  await lane.offer('a', undefined, expected);
  assert.equal(await lane.shareable(s), true);
});

test('child preparation preserves the original safety failure and continues blocking input', async () => {
  const f = fixture();
  await f.run('a', 'open', { url: 'https://example.com/' });
  const owner = f.lane.sessions.get('a');
  const failure =
    'Browser safety interception failed; release this tab for human review. No operation will be replayed.';
  f.lane.safety.prepare = async () => {
    owner.failed = failure;
    throw Error('Interception failure');
  };
  await assert.rejects(
    f.lane.attachFrame(
      { tabId: 1 },
      {
        sessionId: 'child-frame',
        targetInfo: { type: 'iframe' },
      },
    ),
    /Interception failure/,
  );
  assert.equal(owner.failed, failure);
  await assert.rejects(f.run('a', 'screenshot'), /Browser safety interception failed/);
  assert.equal(owner.preparations.size, 0);
});

test('a surviving child preparation failure still stops the owner', async () => {
  const f = fixture();
  await f.run('a', 'open', { url: 'https://example.com/' });
  f.lane.preparePicker = async () => {
    throw Error('Picker installation failed');
  };
  await assert.rejects(
    f.lane.attachFrame(
      { tabId: 1 },
      {
        sessionId: 'child-frame',
        targetInfo: { type: 'iframe' },
      },
    ),
    /Picker installation failed/,
  );
  await assert.rejects(f.run('a', 'screenshot'), /Could not protect an embedded select picker/);
});

async function embeddedFrame() {
  const f = fixture();
  await f.run('a', 'open', { url: 'https://example.com/' });
  const owner = f.lane.sessions.get('a');
  const shot = await f.run('a', 'screenshot');
  const source = { tabId: owner.tabId };
  const event = (method, p, from = source) => f.lane.safety.event(from, method, p);
  const add = () => event('Page.frameAttached', { frameId: 'child', parentFrameId: 'parent' });
  const remove = (reason = 'remove') => event('Page.frameDetached', { frameId: 'child', reason });
  const detach = (sessionId = 'frame-session') =>
    event('Target.detachedFromTarget', { targetId: 'child', sessionId });
  const start = () =>
    f.lane.attachFrame(source, {
      sessionId: 'frame-session',
      targetInfo: { type: 'iframe', targetId: 'child' },
    });
  await add();
  return { ...f, owner, shot, add, remove, detach, start, event };
}

test('exact child removal releases a lost debugger callback and invalidates old input', async () => {
  const f = await embeddedFrame();
  const { promise, resolve } = Promise.withResolvers();
  const { promise: entered, resolve: started } = Promise.withResolvers();
  const original = f.lane.api.debugger.sendCommand;
  const child = [];
  f.lane.api.debugger.sendCommand = (to, method, p) => {
    if (!to.sessionId) return original(to, method, p);
    child.push(method);
    started();
    return promise;
  };
  const preparing = f.start();
  await entered;
  await f.detach();
  assert.equal(f.owner.preparations.size, 1);
  await f.remove();
  await preparing;
  resolve({});
  await new Promise(setImmediate);
  assert.equal(f.owner.preparations.size, 0);
  assert.deepEqual(child, ['Network.setBypassServiceWorker']);
  assert.ok(!f.owner.failed);
  await assert.rejects(f.run('a', 'click', { x: 5, y: 6, frame: f.shot.frame }));
  assert.ok((await f.run('a', 'screenshot')).frame);
  assert.ok(!f.calls.some(([m]) => m.startsWith('Input.')));
});

test('a missing child session needs matching removal and detach even when the events arrive late', async () => {
  for (const mode of [
    'gone',
    'swap',
    'wrong-session',
    'new-frame',
    'other-tab',
    'no-detach',
    'other-error',
    'control-changed',
  ]) {
    const f = await embeddedFrame();
    const orig = f.lane.api.debugger.sendCommand;
    const error =
      mode === 'other-error'
        ? 'Missing permission'
        : '{"code":-32001,"message":"Session with given id not found."}';
    f.lane.api.debugger.sendCommand = async (to, m, p) => {
      if (!to.sessionId) return orig(to, m, p);
      const events = async () => {
        if (mode === 'control-changed') f.owner.controlEpoch++;
        if (mode === 'other-tab')
          await f.event(
            'Page.frameDetached',
            { frameId: 'child', reason: 'remove' },
            { tabId: 999 },
          );
        else await f.remove(mode === 'swap' ? 'swap' : 'remove');
        if (mode === 'new-frame') await f.add();
        if (mode !== 'no-detach')
          await f.detach(mode === 'wrong-session' ? 'second-frame' : 'frame-session');
      };
      if (mode === 'gone') setTimeout(events, 1);
      else await events();
      throw Error(error);
    };
    if (mode === 'gone') {
      await f.start();
      assert.ok(!f.owner.failed);
      assert.equal(f.owner.frame, null);
    } else {
      await assert.rejects(f.start(), undefined, mode);
      assert.match(f.owner.failed, /embedded select picker/, mode);
    }
  }
});

test('only an approved document for the same removed child can discard an invalid interception ID', async () => {
  for (const mode of [
    'removed',
    'during',
    'active',
    'main',
    'swap',
    'other',
    'denied',
    'auth',
    'subresource',
    'replaced',
    'nested',
    'evicted',
    'timeout',
  ]) {
    const f = await embeddedFrame();
    const original = f.lane.api.debugger.sendCommand;
    const methods = [];
    f.lane.api.debugger.sendCommand = async (to, method, p) => {
      if (!method.startsWith('Fetch.')) return original(to, method, p);
      methods.push(method);
      if (mode === 'during') await f.remove();
      throw Error(
        mode === 'timeout'
          ? 'Safety interception timed out'
          : '{"code":-32602,"message":"Invalid InterceptionId."}',
      );
    };
    if (!['active', 'during'].includes(mode)) await f.remove(mode === 'swap' ? 'swap' : 'remove');
    if (mode === 'replaced') await f.add();
    if (mode === 'evicted')
      for (let i = 0; i < 128; i++)
        await f.event('Page.frameAttached', { frameId: 'extra' + i, parentFrameId: 'parent' });
    await f.event(
      mode === 'auth' ? 'Fetch.authRequired' : 'Fetch.requestPaused',
      {
        frameId: mode === 'main' ? 'parent' : mode === 'other' ? 'sibling' : 'child',
        requestId: 'req',
        resourceType: mode === 'subresource' ? 'Image' : 'Document',
        request: { url: mode === 'denied' ? 'https://outside.test/' : 'https://example.com/frame' },
      },
      mode === 'nested' ? { tabId: 1, sessionId: 'nested' } : undefined,
    );
    if (mode === 'removed' || mode === 'during') {
      assert.ok(!f.owner.failed);
      assert.deepEqual(methods, ['Fetch.continueRequest']);
      assert.equal(f.owner.frame, null);
    } else {
      assert.match(f.owner.failed, /Browser safety interception failed/, mode);
      if (mode === 'denied') assert.ok(methods.every((m) => m === 'Fetch.failRequest'));
    }
  }
});

test('one failed window check preserves both live owners and fences the affected input', async () => {
  const f = fixture();
  const first = await f.run('a', 'open', { url: 'https://example.com/' });
  const held = await f.run('b', 'open', { url: 'https://example.com/held' });
  await f.run('b', 'handoff', { reason: 'manual_review' });
  const shot = await f.run('a', 'screenshot');
  const workspace = f.lane.workspaceId;
  const get = f.lane.api.windows.get;
  f.lane.api.windows.get = async () => {
    throw Error('Synthetic internal window error');
  };
  const click = () => f.run('a', 'click', { frame: shot.frame, x: 41, y: 42 });
  const error = await click().then(
    () => null,
    (reason) => reason,
  );
  assert.equal(f.lane.sessions.size, 2);
  assert.equal(f.lane.workspaceId, workspace);
  assert.equal(error.details.code, 'SESSION_RECOVERY_REQUIRED');
  assert.equal(error.details.mayHaveExecuted, false);
  assert.doesNotMatch(error.message, /Synthetic internal|window is closed/);
  assert(!f.calls.some(([method]) => method.startsWith('Input.')));
  f.lane.api.windows.get = get;
  assert.equal((await f.run('a', 'status')).surface.id, first.id);
  const second = (await f.run('b', 'status')).surface;
  assert.equal(second.id, held.id);
  assert.equal(second.control, 'HUMAN_CONTROL');
  await assert.rejects(click(), /Stale/);
  const fresh = await f.run('a', 'screenshot');
  await f.run('a', 'click', { frame: fresh.frame, x: 41, y: 42 });
  assert.deepEqual(
    f.calls.filter(([method]) => method === 'Input.dispatchMouseEvent').map(([, id]) => id),
    [1, 1, 1],
  );
});

test('late failure of an old window check cannot revoke a replacement with the same ID', async () => {
  const f = fixture();
  const started = Promise.withResolvers(),
    delayed = Promise.withResolvers();
  f.lane.api.windows.get = async () => {
    started.resolve();
    return delayed.promise;
  };
  const pending = f.run('a', 'open', { url: 'https://example.com/' });
  await started.promise;
  f.lane.windowRemoved(7);
  f.lane.configure(7, ['https://example.com']);
  const replacement = f.lane.workspaceId;
  delayed.reject(Error('Old window removed'));
  await assert.rejects(pending);
  assert.equal(f.lane.workspaceId, replacement);
  assert.equal(f.lane.windowId, 7);
  assert.equal(f.tabs.size, 0);
});

function observeRuleTargets(f) {
  const api = f.lane.api.declarativeNetRequest;
  let rules = [];
  api.getSessionRules = async () => [...rules];
  api.updateSessionRules = async ({ addRules = [], removeRuleIds = [] }) => {
    rules = rules.filter((rule) => !removeRuleIds.includes(rule.id)).concat(addRules);
  };
  return async () => {
    await f.lane.safety.rulesTail;
    return rules.map((rule) => rule.condition.tabIds[0]).sort();
  };
}

test('a reconciled tab moved during the target check rejects debugger attachment', async () => {
  const f = fixture();
  await f.run('a', 'open', { url: 'https://example.com/' });
  const owner = f.lane.sessions.get('a');
  Object.assign(owner, { detached: true, reconciled: true, detachReason: 'target_closed' });
  const api = f.lane.api.debugger;
  api.sendCommand = async ({ tabId }, method) => {
    assert.equal(method, 'Page.enable');
    f.tabs.get(tabId).windowId = 99;
    throw Error('Not attached');
  };
  let attempts = 0;
  api.attach = async () => attempts++;
  await assert.rejects(f.run('a', 'screenshot'), /moved outside/);
  assert.equal(attempts, 0);
  assert.equal(f.tabs.get(1).windowId, 99);
  assert.equal(f.lane.sessions.size, 0);
});

test('opening cannot attach a debugger to a tab moved while its rules were installing', async () => {
  const f = fixture();
  const targets = observeRuleTargets(f);
  const install = f.lane.safety.installRules.bind(f.lane.safety);
  f.lane.safety.installRules = async (tabId, ...args) => {
    await install(tabId, ...args);
    f.tabs.get(tabId).windowId = 99;
  };
  let attempts = 0;
  f.lane.api.debugger.attach = async () => attempts++;
  await assert.rejects(f.run('a', 'open', { url: 'https://example.com/' }), /moved outside/);
  assert.equal(attempts, 0);
  assert.equal(f.tabs.get(1).windowId, 99);
  assert.equal(f.lane.sessions.size, 0);
  assert.deepEqual(await targets(), []);
  assert(!f.calls.length);
});

function stallSetup(f, method) {
  const api = method === 'attach' ? f.lane.api.debugger : f.lane.api.tabs;
  const original = api[method];
  const started = Promise.withResolvers();
  const late = Promise.withResolvers();
  let attempts = 0;
  api[method] = (...args) => {
    const id = method === 'attach' ? args[0].tabId : args[0];
    if (id !== 1) return original(...args);
    attempts++;
    started.resolve();
    return late.promise;
  };
  return { started: started.promise, late, attempts: () => attempts };
}

async function expireSetup(t, f) {
  t.mock.timers.tick(f.lane.commandTimeoutMs);
  await new Promise((done) => setImmediate(done));
  assert.equal(f.lane.queued, 0, 'Missing setup acknowledgement is blocking queued work');
}

for (const method of ['attach', 'update']) {
  for (const outcome of ['success', 'refusal', 'draft']) {
    test('missing ' + method + ' reply frees a peer and fences late ' + outcome, async (t) => {
      const f = fixture();
      const targets = observeRuleTargets(f);
      const { started, late, attempts } = stallSetup(f, method);
      const detaches = [];
      f.lane.api.debugger.detach = async ({ tabId }) => detaches.push(tabId);
      t.mock.timers.enable({ apis: ['setTimeout'] });
      const slow = f.run('a', 'open', openURL);
      await started;
      if (outcome === 'draft') f.tabs.get(1).url = 'https://example.com/draft';
      const result = Promise.allSettled([slow, f.run('b', 'open', openURL)]);
      await expireSetup(t, f);
      const [failed, peer] = await result;
      assert(peer.value.opened);
      const details = failed.reason.details;
      assert.equal(
        details.code,
        method === 'attach' ? 'DEBUGGER_ATTACH_TIMEOUT' : 'TAB_UPDATE_TIMEOUT',
      );
      assert(!details.mayHaveExecuted && !details.retrySafe);
      assert(!f.calls.some(([command, id]) => id === 1 && command === 'Page.navigate'));
      if (outcome === 'draft') {
        assert(details.humanActionRequired && f.lane.sessions.get('a').releaseOnly);
        assert.equal(f.tabs.get(1).url, 'https://example.com/draft');
        assert((await targets()).includes(1));
        await f.lane.release('a');
      } else {
        assert(!f.tabs.has(1));
        assert(!f.lane.sessions.has('a'));
      }
      assert(!(await targets()).includes(1));
      const replacement = await f.run('a', 'open', openURL);
      const count = f.calls.length;
      if (outcome === 'refusal') late.reject(Error('Tabs cannot be edited right now'));
      else late.resolve();
      await new Promise((done) => setImmediate(done));
      assert.equal(f.calls.length, count);
      assert.equal(attempts(), 1);
      assert.deepEqual(detaches, [1]);
      assert.equal(f.lane.sessions.get('a').surfaceId, replacement.id);
      assert.equal(f.lane.sessions.get('b').surfaceId, peer.value.id);
      if (outcome === 'draft') assert.equal(f.tabs.get(1).url, 'https://example.com/draft');
    });
  }
}

test('an attachment still pending cannot be cleared by a currently unattached target', async (t) => {
  const f = fixture();
  const targets = observeRuleTargets(f);
  const { started, late } = stallSetup(f, 'attach');
  let attached = false;
  f.lane.api.debugger.getTargets = async () => [{ tabId: 1, type: 'page', attached }];
  f.lane.api.debugger.detach = async () => {
    if (!attached) throw Error('Not yet attached');
    attached = false;
  };
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const slow = assert.rejects(f.run('a', 'open', openURL), (e) => e.details.humanActionRequired);
  await started;
  await expireSetup(t, f);
  await slow;
  await assert.rejects(f.lane.release('a'), /Retry releasing/);
  assert((await targets()).includes(1));
  assert(f.lane.sessions.get('a').releaseOnly);
  attached = true;
  late.resolve();
  await new Promise((done) => setImmediate(done));
  assert(!f.calls.length);
  await f.lane.release('a');
  assert(!attached && f.tabs.has(1));
  assert.deepEqual(await targets(), []);
});

for (const replacement of [false, true]) {
  test(
    'a late attach after the tab moves respects replacement ownership ' + replacement,
    async (t) => {
      const f = fixture();
      const { started, late } = stallSetup(f, 'attach');
      let attached = false;
      f.lane.api.debugger.detach = async () => {
        if (!attached) throw Error('Not yet attached');
        attached = false;
      };
      t.mock.timers.enable({ apis: ['setTimeout'] });
      const slow = assert.rejects(f.run('a', 'open', openURL));
      await started;
      f.tabs.get(1).windowId = 99;
      assert(f.lane.tabDetached(1));
      await expireSetup(t, f);
      await slow;
      if (replacement) f.lane.sessions.set('other', { tabId: 1 });
      attached = true;
      late.resolve();
      await new Promise((done) => setImmediate(done));
      assert.equal(attached, replacement);
      assert.equal(f.tabs.get(1).windowId, 99);
      assert(!f.calls.length);
    },
  );
}

test('an unconfirmed debugger reattach cannot trigger a second attach or resume input', async (t) => {
  const f = fixture();
  await f.run('a', 'open', openURL);
  await f.run('a', 'screenshot');
  const owner = f.lane.sessions.get('a');
  Object.assign(owner, { detached: true, detachReason: 'target_closed' });
  const { started, late, attempts } = stallSetup(f, 'attach');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const pending = f.run('a', 'screenshot').catch((e) => e.details);
  await started;
  await expireSetup(t, f);
  const details = await pending;
  assert.equal(details.code, 'DEBUGGER_ATTACH_TIMEOUT');
  assert(details.humanActionRequired && !details.retrySafe);
  assert(owner.releaseOnly && !owner.frame);
  assert.equal(owner.control, 'HUMAN_CONTROL');
  await assert.rejects(f.run('a', 'screenshot'));
  const count = f.calls.length;
  late.resolve();
  await new Promise((done) => setImmediate(done));
  assert.equal(f.calls.length, count);
  assert.equal(attempts(), 1);
  await f.lane.release('a');
  assert.equal(f.tabs.get(1).url, openURL.url);
});

test('a debugger attachment that finishes after movement cannot outlive its owner', async () => {
  const f = fixture();
  let attached = false;
  f.lane.api.debugger.attach = async ({ tabId }) => {
    f.tabs.get(tabId).windowId = 99;
    assert(f.lane.tabDetached(tabId));
    attached = true;
  };
  f.lane.api.debugger.detach = async () => {
    if (!attached) throw Error('No attachment yet');
    attached = false;
  };
  await assert.rejects(f.run('a', 'open', { url: 'https://example.com/' }));
  assert(!attached);
  assert.equal(f.tabs.get(1).windowId, 99);
  assert.equal(f.lane.sessions.size, 0);
  assert(!f.calls.length);
});

for (const outcome of ['transient', 'persistent', 'new owner']) {
  test('retired debugger cleanup is bounded after a failure with ' + outcome, async () => {
    const f = fixture();
    await f.run('a', 'open', { url: 'https://example.com/' });
    await f.run('b', 'open', { url: 'https://example.com/' });
    const attempts = [];
    f.lane.api.debugger.detach = async ({ tabId }) => {
      attempts.push(tabId);
      if (outcome === 'new owner') f.lane.sessions.set('other', { tabId });
      if (attempts.length === 1 || outcome === 'persistent') throw Error('Detach failed');
    };
    f.tabs.get(1).windowId = 99;
    assert(f.lane.tabDetached(1));
    assert(!f.lane.sessions.has('a'));
    await new Promise((done) => setImmediate(done));
    assert.deepEqual(attempts, outcome === 'new owner' ? [1] : [1, 1]);
    assert.equal(f.tabs.get(1).windowId, 99);
    assert(f.lane.sessions.has('b'));
  });
}

test('a pending rule retirement cannot strip guards from a current owner', async () => {
  const f = fixture();
  const targets = observeRuleTargets(f);
  await f.run('a', 'open', { url: 'https://example.com/' });
  const api = f.lane.api.declarativeNetRequest;
  const get = api.getSessionRules;
  api.getSessionRules = async () => {
    const rules = await get();
    f.lane.sessions.set('different', { tabId: 1 });
    return rules;
  };
  assert(f.lane.tabDetached(1));
  assert.deepEqual(await targets(), [1, 1, 1]);
  assert(f.lane.sessions.has('different'));
});

for (const stage of ['query', 'remove', 'lost response']) {
  test('retiring an owner retries only its rule cleanup after a failed ' + stage, async () => {
    const f = fixture();
    const targets = observeRuleTargets(f);
    await f.run('a', 'open', { url: 'https://example.com/' });
    await f.run('b', 'open', { url: 'https://example.com/' });
    const api = f.lane.api.declarativeNetRequest;
    const get = api.getSessionRules;
    const update = api.updateSessionRules;
    let queries = 0,
      removals = 0;
    api.getSessionRules = async () => {
      queries++;
      if (stage === 'query' && queries === 1) throw Error('Query unavailable');
      return get();
    };
    api.updateSessionRules = async (changes) => {
      removals++;
      if (stage === 'remove' && removals === 1) throw Error('Update unavailable');
      await update(changes);
      if (stage === 'lost response' && removals === 1) throw Error('Receipt unavailable');
    };
    f.tabs.get(1).windowId = 99;
    assert(f.lane.tabDetached(1));
    assert.deepEqual(await targets(), [2, 2, 2]);
    assert.equal(queries, 2);
    assert.equal(removals, stage === 'remove' ? 2 : 1);
    assert.equal(f.tabs.get(1).windowId, 99);
    assert.equal(f.lane.sessions.size, 1);
    assert(!f.lane.tabDetached(1));
    assert(f.lane.sessions.has('b'));
  });
}

for (const during of ['input', 'command', 'status'])
  test(
    'a move seen by ' + during + ' before detach revokes the owner and only its browser rules',
    async () => {
      const f = fixture();
      const targets = observeRuleTargets(f);
      const first = await f.run('a', 'open', { url: 'https://example.com/one' });
      const second = await f.run('b', 'open', { url: 'https://example.com/two' });
      const owner = f.lane.sessions.get('a');
      const shot = await f.run('a', 'screenshot');
      assert.deepEqual(await targets(), [1, 1, 1, 2, 2, 2]);
      f.tabs.get(1).windowId = 99;
      let checkpoint;
      f.lane.checkpoint = async () => {
        checkpoint = [...f.lane.sessions.values()].map((s) => s.surfaceId);
      };
      if (during === 'status') assert.equal((await f.run('a', 'status')).surface, null);
      else
        await assert.rejects(
          during === 'command'
            ? f.lane.command(owner, 'Page.enable')
            : f.run('a', 'click', { frame: shot.frame, x: 2, y: 2 }),
          /moved outside/,
        );
      assert(!f.lane.sessions.has('a'));
      assert.equal(owner.frame, null);
      assert(!f.calls.some(([op]) => op.startsWith('Input.')));
      // The delayed event cannot find the old owner. Its rules must already be retired.
      f.lane.tabDetached(1);
      assert.deepEqual(await targets(), [2, 2, 2]);
      assert.deepEqual(checkpoint, [second.id]);
      assert.equal((await f.run('b', 'status')).surface.id, second.id);
      assert.notEqual(first.id, second.id);
      assert.equal(f.tabs.get(1).windowId, 99);
    },
  );

test('a tab lookup failure invalidates the attempted frame without leaking Chrome diagnostics or revoking ownership', async () => {
  const f = fixture();
  const opened = await f.run('a', 'open', { url: 'https://example.com/' });
  const shot = await f.run('a', 'screenshot');
  const get = f.lane.api.tabs.get;
  f.lane.api.tabs.get = async () => {
    throw Error('No tab with id: 109238.');
  };
  const click = () => f.run('a', 'click', { frame: shot.frame, x: 2, y: 2 });
  const error = await click().then(
    () => null,
    (e) => e,
  );
  assert.doesNotMatch(error.message, /109238/);
  assert.equal(error.details.code, 'SESSION_RECOVERY_REQUIRED');
  assert.equal(error.details.mayHaveExecuted, false);
  assert.equal((await f.run('a', 'status')).surfaceLookupUnavailable, true);
  f.lane.api.tabs.get = get;
  assert.equal((await f.run('a', 'status')).surface.id, opened.id);
  await assert.rejects(click(), /Stale/);
  assert(!f.calls.some(([op]) => op.startsWith('Input.')));
});

test('failed opening cannot close a tab after detachment even if it returns to the same window', async () => {
  const f = fixture();
  const started = Promise.withResolvers(),
    release = Promise.withResolvers();
  f.lane.safety.installRules = async () => {
    started.resolve();
    await release.promise;
  };
  const pending = f.run('a', 'open', { url: 'https://example.com/' });
  await started.promise;
  const tab = f.tabs.get(1);
  tab.windowId = 99;
  assert(f.lane.tabDetached(1));
  tab.windowId = 7;
  release.resolve();
  await assert.rejects(pending);
  assert.equal(f.tabs.get(1), tab);
  assert.equal(f.lane.sessions.size, 0);
  assert(!f.calls.some(([op]) => op === 'Page.navigate'));
});

for (const timing of ['rules', 'preparation', 'checkpoint', 'failed preparation', 'detachment']) {
  test('a document appearing during ' + timing + ' survives unfinished tab setup', async () => {
    const f = fixture();
    const targets = observeRuleTargets(f);
    const opened = Promise.withResolvers();
    const resume = Promise.withResolvers();
    const intercept = async () => {
      opened.resolve();
      await resume.promise;
    };
    const api = f.lane.api.debugger;
    const attached = [];
    api.attach = async ({ tabId }) => attached.push(tabId);
    if (timing === 'rules') {
      const install = f.lane.safety.installRules.bind(f.lane.safety);
      f.lane.safety.installRules = async (...args) => {
        await install(...args);
        await intercept();
      };
    }
    if (timing === 'preparation' || timing === 'failed preparation')
      f.lane.prepareTarget = async () => {
        await intercept();
        if (timing === 'failed preparation') throw Error('Interrupted preparation');
      };
    if (timing === 'checkpoint') f.lane.checkpoint = intercept;
    if (timing === 'detachment') {
      f.lane.prepareTarget = async () => {
        throw Error('Interrupted preparation');
      };
      api.detach = intercept;
    }
    const request = f.run('a', 'open', openURL);
    await opened.promise;
    const owner = f.lane.sessions.get('a');
    const tab = f.tabs.get(owner.tabId);
    const draft = 'https://example.com/draft';
    if (timing === 'preparation') tab.pendingUrl = draft;
    else tab.url = draft;
    resume.resolve();
    const [result] = await Promise.allSettled([request]);
    assert.equal(f.calls.filter(([op]) => op === 'Page.navigate').length, 0);
    assert(f.tabs.has(owner.tabId), 'Cleanup closed a changed document');
    assert.equal(tab.pendingUrl ?? tab.url, draft);
    if (timing === 'rules') assert.deepEqual(attached, []);
    assert.equal(result.status, 'rejected');
    assert.match(result.reason.message, /Release tab to me/);
    assert.equal(result.reason.message, result.reason.details.message);
    assert.equal(result.reason.details.mayHaveExecuted, false);
    assert(result.reason.details.humanActionRequired);
    assert.match(result.reason.details.recovery, /Release tab to me/);
    assert(owner.releaseOnly && owner.control === 'HUMAN_CONTROL');
    assert.equal(f.lane.sessions.get('a'), owner);
    assert.deepEqual(await targets(), [1, 1, 1]);
    await f.lane.cancel('a');
    await f.lane.release('a');
    assert.equal(f.tabs.get(owner.tabId), tab);
    assert.deepEqual(await targets(), []);
  });
}

test('an observed page change during preparation cannot be undone by a return to blank', async () => {
  const f = fixture();
  f.lane.prepareTarget = async (owner) => {
    const tab = f.tabs.get(owner.tabId);
    tab.url = 'https://example.com/draft';
    await f.lane.lookupTab(owner);
    tab.url = 'about:blank';
  };
  await assert.rejects(f.run('a', 'open', openURL), (e) => e.details.humanActionRequired);
  assert.equal(f.lane.sessions.get('a').releaseOnly, true);
  assert(f.tabs.has(1));
  assert(!f.calls.some(([op]) => op === 'Page.navigate'));
});

test('failed opening keeps ownership checks active while debugger cleanup waits', async () => {
  const f = fixture();
  const started = Promise.withResolvers(),
    release = Promise.withResolvers();
  f.lane.prepareTarget = async () => {
    throw Error('Synthetic setup failure');
  };
  f.lane.api.debugger.detach = async () => {
    started.resolve();
    await release.promise;
  };
  const pending = f.run('a', 'open', { url: 'https://example.com/' });
  await started.promise;
  const tab = f.tabs.get(1);
  tab.windowId = 99;
  assert(f.lane.tabDetached(1));
  tab.windowId = 7;
  release.resolve();
  await assert.rejects(pending, /Synthetic setup failure/);
  assert.equal(f.tabs.get(1), tab);
  assert.equal(f.lane.sessions.size, 0);
});

for (const change of ['movement', 'takeover', 'lookup failure']) {
  test('resume cannot confirm a surface after ' + change + ' during checkpoint', async () => {
    const f = fixture();
    const targets = observeRuleTargets(f);
    const opened = await f.run('a', 'open', { url: 'https://example.com/' });
    f.lane.suspend('a');
    const original = f.lane.api.tabs.get;
    let pause;
    f.lane.checkpoint = async () => {
      f.lane.checkpoint = async () => {};
      if (change === 'movement') f.tabs.get(1).windowId = 99;
      if (change === 'takeover') pause = f.lane.pause('a');
      if (change === 'lookup failure')
        f.lane.api.tabs.get = async () => {
          throw Error('Synthetic missing tab');
        };
    };
    const resumed = await f.run('a', 'open', { resumeOnly: true }).then(
      (r) => r,
      (e) => e.details,
    );
    await pause;
    assert.notEqual(resumed.recovered, true);
    assert.equal(resumed.code, 'OPERATION_OUTCOME_UNKNOWN');
    assert.equal(resumed.mayHaveExecuted, true);
    assert.equal(resumed.retrySafe, false);
    f.lane.api.tabs.get = original;
    const { surface } = await f.run('a', 'status');
    if (change === 'movement') {
      assert.equal(surface, null);
      assert.deepEqual(await targets(), []);
    } else {
      assert.equal(surface.id, opened.id);
      assert.equal(surface.control, change === 'takeover' ? 'HUMAN_CONTROL' : 'AGENT_CONTROL');
      assert.deepEqual(await targets(), [1, 1, 1]);
    }
    assert(f.tabs.has(1));
    assert.equal(f.calls.filter(([method]) => method === 'Page.navigate').length, 1);
    assert(!f.calls.some(([method]) => method.startsWith('Input.')));
  });
}

function holdFirstNavigation(f) {
  const entered = Promise.withResolvers(),
    reply = Promise.withResolvers();
  const send = f.lane.api.debugger.sendCommand;
  let waited = false;
  f.lane.api.debugger.sendCommand = async (target, method, params) => {
    if (method === 'Page.navigate' && !waited) {
      waited = true;
      entered.resolve(target.tabId);
      const result = await send(target, method, params);
      await reply.promise;
      return result;
    }
    return send(target, method, params);
  };
  return { entered: entered.promise, reply };
}
const openURL = { url: 'https://example.com/task' };
// Resolve the simulated browser call only after checking that the
// operation and an independent waiter already finished at the deadline.
function missingRead(t, lane, object, name, match = () => true) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const original = object[name].bind(object);
  const started = Promise.withResolvers();
  const reply = Promise.withResolvers();
  object[name] = (...args) => {
    if (!match(...args)) return original(...args);
    object[name] = original;
    started.resolve();
    return reply.promise;
  };
  return {
    started: started.promise,
    expire: async () => {
      t.mock.timers.tick(lane.commandTimeoutMs);
      await new Promise((resolve) => setImmediate(resolve));
    },
    late: async (value) => {
      reply.resolve(value);
      await new Promise((resolve) => setImmediate(resolve));
    },
  };
}

for (const source of ['windows', 'tabs']) {
  test('a missing ' + source + ' read stops one close and lets the peer finish', async (t) => {
    const f = fixture();
    const first = await f.run('a', 'open', openURL);
    await f.run('b', 'open', openURL);
    const { frame } = await f.run('a', 'screenshot');
    const held = missingRead(t, f.lane, f.lane.api[source], 'get');
    const slow = f.run('a', 'close');
    await held.started;
    const closed = Promise.allSettled([slow, f.run('b', 'close')]);
    await held.expire();
    assert.equal(f.lane.queued, 0, 'The staging queue is still blocked');
    const [failed, peer] = await closed;
    assert.equal(failed.reason.details.code, 'SESSION_RECOVERY_REQUIRED');
    assert.equal(failed.reason.details.mayHaveExecuted, false);
    assert(peer.value.closed);
    assert.deepEqual([...f.tabs.keys()], [1]);
    await held.late(source === 'tabs' ? { id: 1, windowId: 99 } : f.window);
    assert.equal((await f.run('a', 'status')).surface.id, first.id);
    await assert.rejects(f.run('a', 'click', { frame, x: 5, y: 5 }), /Stale/);
    assert(!f.calls.some(([op]) => op.startsWith('Input.')));
  });
}

for (const source of ['start document', 'anchor tab']) {
  test('handback preserves human control after a missing ' + source + ' read', async (t) => {
    const f = await heldSelection();
    const held =
      source === 'start document'
        ? missingRead(t, f.lane, f.lane.api.runtime, 'getContexts')
        : missingRead(t, f.lane, f.lane.api.tabs, 'get', (id) => id === f.anchor.id);
    const rejected = assert.rejects(
      f.lane.resume('a', f.expected),
      (error) => error.details.code === 'BACKGROUND_TAB_REQUIRED',
    );
    await held.started;
    let passed = false;
    const peer = f.lane.stage(() => {
      passed = true;
    });
    await held.expire();
    assert(passed, 'The start page lookup blocked staging');
    await Promise.all([rejected, peer]);
    await held.late(source === 'start document' ? f.contexts : f.anchor);
    assert.equal(f.s.control, 'HUMAN_CONTROL');
    assert.equal(f.s.returning, false);
    assert.deepEqual(f.switched, []);
    assert.equal((await f.lane.resume('a', f.expected)).control, 'AGENT_CONTROL');
    assert.deepEqual(f.switched, [f.anchor.id]);
  });
}

test('missing target evidence keeps release available without certifying detachment', async (t) => {
  const f = await heldSelection();
  const api = f.lane.api.debugger;
  api.detach = async () => {
    throw Error('Detach was not confirmed');
  };
  api.getTargets = async () => [{ tabId: 1, type: 'page', attached: false }];
  const held = missingRead(t, f.lane, api, 'getTargets');
  const rejected = assert.rejects(f.lane.release('a'), /Retry releasing/);
  await held.started;
  await held.expire();
  const pending = f.lane.sessions.get('a');
  assert.equal(pending.releasing, false);
  await rejected;
  assert(pending.releaseOnly && pending.releaseFailed);
  await held.late(await api.getTargets());
  assert.equal(f.lane.sessions.get('a'), pending);
  assert(!pending.debuggerReleased);
  assert((await f.lane.release('a')).released);
  assert(f.tabs.has(1));
});

test('the first navigation releases staging to a peer but retains the owner FIFO', async () => {
  const f = fixture();
  const hold = holdFirstNavigation(f);
  const opening = f.run('slow', 'open', openURL);
  const id = await hold.entered;
  const same = f.run('slow', 'status');
  let sawStatus = false;
  same.then(() => {
    sawStatus = true;
  });
  const operations = f.run('peer', 'open', openURL).then(async (opened) => {
    const shot = await f.run('peer', 'screenshot');
    assert(shot.frame);
    assert((await f.run('peer', 'close')).closed);
    return opened;
  });
  // The fixture dispatches immediately. Let Chrome's promise callbacks
  // run before inspecting the second dispatch, without a timing target.
  await new Promise((resolve) => setImmediate(resolve));
  const reached = f.calls.some(([op, tab]) => op === 'Page.navigate' && tab !== id);
  if (reached) await operations;
  assert(!sawStatus);
  assert.equal(f.lane.sessions.get('slow').tabId, id);
  hold.reply.resolve();
  const [slow, peer, status] = await Promise.all([opening, operations, same]);
  assert.equal(status.surface.id, slow.id);
  assert.notEqual(peer.id, slow.id);
  assert.deepEqual([...f.tabs.keys()], [id]);
  assert.equal(f.calls.filter(([op]) => op === 'Page.navigate').length, 2);
  assert.equal(f.lane.queued, 0);
  assert.equal(await f.lane.stagingTail, undefined);
  assert(reached, 'the peer must finish before the server answers the slow open');
});

for (const change of [
  'focus',
  'return',
  'minimized',
  'selection',
  'lookup',
  'remove',
  'focus during detach',
  'activation during final lookup',
]) {
  test('an interrupted open preserves a guarded release handle after ' + change, async () => {
    const f = fixture();
    const targets = observeRuleTargets(f);
    const hold = holdFirstNavigation(f);
    const opening = assert.rejects(
      f.run('slow', 'open', openURL),
      (error) =>
        error.details?.code === 'OPERATION_OUTCOME_UNKNOWN' &&
        error.details.mayHaveExecuted &&
        error.details.humanActionRequired &&
        error.details.recovery.includes('Release tab to me'),
    );
    const id = await hold.entered;
    const owner = f.lane.sessions.get('slow');
    let attempts = 0;
    const remove = f.lane.api.tabs.remove;
    f.lane.api.tabs.remove = async (tabId) => {
      attempts++;
      if (change === 'remove') throw Error('Unknown removal result');
      return remove(tabId);
    };
    if (change === 'focus') f.window.focused = true;
    if (change === 'return') f.lane.focusChanged(f.window.id);
    if (change === 'minimized') f.window.state = 'minimized';
    if (change === 'selection') f.tabs.get(id).active = true;
    const get = f.lane.api.tabs.get;
    let detached = false;
    f.lane.api.debugger.detach = async () => {
      detached = true;
      if (change === 'focus during detach') f.lane.focusChanged(f.window.id);
    };
    if (change === 'lookup')
      f.lane.api.tabs.get = async () => {
        throw Error('Metadata unavailable');
      };
    if (change === 'activation during final lookup')
      f.lane.api.tabs.get = async (tabId) => {
        const previous = await get(tabId);
        if (detached) f.lane.tabActivated(tabId, f.window.id);
        return previous;
      };
    hold.reply.reject(Error('Lost response to navigation'));
    await opening;
    assert.equal(attempts, change === 'remove' ? 1 : 0);
    assert.equal(
      detached,
      ['focus during detach', 'activation during final lookup', 'remove'].includes(change),
    );
    assert(f.tabs.has(id));
    assert.equal(f.lane.sessions.get('slow'), owner);
    assert.equal(owner.control, 'HUMAN_CONTROL');
    assert(owner.releaseOnly && owner.uncertain);
    assert((await targets()).includes(id));
    f.lane.api.tabs.get = get;
    await assert.rejects(
      f.lane.resume('slow'),
      (error) =>
        error.details?.code === 'GRANT_REVOKED' &&
        error.details.recovery.includes('Release tab to me') &&
        !error.message.includes('owner stopped access'),
    );
    await f.lane.release('slow');
    assert.deepEqual(await targets(), []);
    assert(f.tabs.has(id));
    assert.equal(f.calls.filter(([method]) => method === 'Page.navigate').length, 1);
  });
}

for (const change of ['none', 'move', 'reassignment', 'stop', 'replacement']) {
  test('late initial navigation cleanup waits for staging and respects ' + change, async () => {
    const f = fixture(),
      hold = holdFirstNavigation(f);
    const detached = [];
    f.lane.api.debugger.detach = async ({ tabId }) => {
      detached.push(tabId);
    };
    const opening = f.run('slow', 'open', openURL).then(
      () => assert.fail('unexpected open'),
      (err) => err.details,
    );
    const id = await hold.entered;
    const original = f.lane.sessions.get('slow');
    const stage = Promise.withResolvers();
    let editing = false;
    const edit = f.lane.stage(async () => {
      editing = true;
      await stage.promise;
    });
    await new Promise((resolve) => setImmediate(resolve));
    assert(editing);
    let stopped;
    if (change === 'stop') stopped = f.lane.stopAccess();
    if (change === 'reassignment') {
      // Model the identity rotation used for an explicitly offered surface.
      f.lane.sessions.delete('slow');
      original.session = 'new-owner';
      original.controlEpoch++;
      f.lane.sessions.set(original.session, original);
    }
    if (change === 'replacement') {
      f.lane.windowRemoved(7);
      f.lane.configure(8, ['https://example.com']);
      f.lane.sessions.set('slow', {
        ...original,
        generation: f.lane.generation,
        surfaceId: crypto.randomUUID(),
      });
    }
    hold.reply.reject(Error('Controlled reply loss'));
    await new Promise((resolve) => setImmediate(resolve));
    assert(f.tabs.has(id));
    assert.deepEqual(detached, []);
    if (change === 'move') {
      f.tabs.get(id).windowId = 99;
      assert(f.lane.tabDetached(id));
      f.tabs.get(id).windowId = 7;
    }
    stage.resolve();
    await edit;
    const failed = await opening;
    await stopped;
    assert.equal(failed.code, 'OPERATION_OUTCOME_UNKNOWN');
    assert(failed.mayHaveExecuted && !failed.retrySafe);
    assert.equal(f.tabs.has(id), change !== 'none');
    assert.deepEqual(detached, ['none', 'move'].includes(change) ? [id] : []);
    if (change === 'reassignment') assert.equal(f.lane.sessions.get('new-owner'), original);
    if (change === 'stop') assert(original.releaseOnly && !original.failed);
    if (change === 'replacement')
      assert.notEqual(f.lane.sessions.get('slow').surfaceId, original.surfaceId);
    assert.equal(f.calls.filter(([method]) => method === 'Page.navigate').length, 1);
    assert.equal(f.lane.queued, 0);
  });
}

test('a failed initial setup retains staging until pre-dispatch cleanup finishes', async () => {
  const f = fixture();
  const entered = Promise.withResolvers(),
    finish = Promise.withResolvers();
  const prepare = f.lane.prepareTarget.bind(f.lane);
  f.lane.prepareTarget = async (owner) => {
    if (owner.session === 'slow') throw Error('Controlled target failure');
    return prepare(owner);
  };
  f.lane.api.debugger.detach = async () => {
    entered.resolve();
    await finish.promise;
  };
  const refused = assert.rejects(f.run('slow', 'open', openURL), /Controlled target failure/);
  await entered.promise;
  const peer = f.run('peer', 'open', openURL);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(f.tabs.size, 1);
  assert(!f.lane.sessions.has('peer'));
  finish.resolve();
  await refused;
  assert((await peer).opened);
  assert.deepEqual([...f.tabs.keys()], [2]);
  assert.equal(f.calls.filter(([method]) => method === 'Page.navigate').length, 1);
});
