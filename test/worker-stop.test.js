// Exercise the actual message listener while both extension stores are controlled.
// No Chrome profile, native messaging connection or network is used.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';

function fixture(t) {
  const local = {
    browserEnvironmentId: randomUUID(),
    startingPolicy: { mode: 'selected', websites: ['https://fixture.test'] },
    accessConsentVersion: 4,
    semanticConsentVersion: 4,
  };
  const session = {};
  const setup = { id: 'fixture', url: 'chrome-extension://fixture/setup.html' };
  const ignore = { addListener() {}, removeListener() {} };
  const event = () => ({
    addListener(handler) {
      this.emit = handler;
    },
  });
  let received,
    gate,
    refuseLocal = true,
    connections = 0;
  globalThis.chrome = {
    storage: {
      local: {
        async get() {
          const before = structuredClone(local);
          await gate?.promise;
          return before;
        },
        async set(data) {
          if (refuseLocal && data.lastBrowserStop) throw Error('Controlled local failure');
          Object.assign(local, structuredClone(data));
        },
      },
      session: {
        async get() {
          return structuredClone(session);
        },
        async set(data) {
          Object.assign(session, structuredClone(data));
        },
      },
    },
    action: { async setBadgeText() {} },
    runtime: {
      id: setup.id,
      getURL: (path) => 'chrome-extension://fixture/' + path,
      async sendMessage() {},
      onMessage: {
        addListener(cb) {
          received = cb;
        },
      },
      connectNative() {
        connections++;
        throw Error('Unexpected native connection');
      },
    },
    debugger: { onEvent: ignore, onDetach: ignore },
    tabs: {
      onActivated: ignore,
      onDetached: event(),
      onRemoved: event(),
      onUpdated: ignore,
      onReplaced: event(),
    },
    windows: { onRemoved: event(), onFocusChanged: ignore, onBoundsChanged: ignore },
  };
  t.after(() => {
    delete globalThis.chrome;
  });
  return {
    get connections() {
      return connections;
    },
    get listener() {
      return received;
    },
    local,
    session,
    setup,
    allowSave() {
      refuseLocal = false;
    },
    blockStartup() {
      gate = Promise.withResolvers();
      return gate.resolve;
    },
    async boot() {
      return (await import('../extension/worker.js?worker=' + randomUUID())).lane;
    },
    send(op, extra = {}) {
      return new Promise((resolve) =>
        assert.equal(received({ op, ...extra }, setup, resolve), true),
      );
    },
    async settled() {
      for (let i = 0; i < 50; i++) {
        const state = await this.send('status');
        if (!state.stopping) return state;
        await new Promise((resolve) => setImmediate(resolve));
      }
      throw Error('Stop never completed');
    },
  };
}
test(
  'a failed stop before startup is visible immediately and survives repeated worker loss',
  { timeout: 3000 },
  async (t) => {
    const f = fixture(t);
    const unblock = f.blockStartup();
    const lane = await f.boot();
    const pending = f.send('stopAccess');
    assert(lane.accessStopped);
    const partial = await pending;
    assert(partial.accessStopped && partial.stopSaveFailed && partial.stopping);
    assert.equal(partial.bridge, 'disconnected');
    assert((await f.send('status')).stopSaveFailed);
    unblock();
    const after = await f.settled();
    assert(after.accessStopped && after.stopSaveFailed && after.consentRequired);
    assert.equal(f.local.accessConsentVersion, 4);
    assert(f.session.continuity.stopped);
    assert.deepEqual(f.session.continuity.owners, []);
    for (let i = 0; i < 2; i++) {
      const next = await f.boot();
      const state = await f.settled();
      assert(state.stopSaveFailed && state.accessStopped && state.consentRequired);
      assert(!state.semanticConsent && !next.documentConsent);
      const reply = await f.send('prepare', {
        mode: 'selected',
        origins: state.websites,
        consent: true,
        settingsVersion: state.settingsVersion,
      });
      assert.match(reply.error, /stop to be saved/);
      await assert.rejects(
        next.run({ op: 'status', session: 'a' }),
        (e) => e.details?.code === 'GRANT_REVOKED',
      );
    }
    f.allowSave();
    const retry = await f.send('stopAccess');
    assert(retry.accessStopped && !retry.stopSaveFailed);
    assert.equal(f.local.accessConsentVersion, 0);
    assert.equal(f.local.semanticConsentVersion, 0);
    assert(f.local.lastBrowserStop);
    await f.boot();
    const restored = await f.settled();
    assert(restored.accessStopped && restored.consentRequired && !restored.stopSaveFailed);
    assert.equal(f.connections, 0);
  },
);

test('only the packaged setup origin may stop or modify consent', async (t) => {
  const f = fixture(t);
  const lane = await f.boot();
  await f.settled();
  for (const sender of [
    { ...f.setup, id: 'other' },
    { ...f.setup, url: 'https://fixture.test/setup.html' },
    { ...f.setup, url: f.setup.url + '?action=stop' },
    { ...f.setup, url: 'chrome-extension://fixture/anchor.html' },
  ])
    for (const op of ['stopAccess', 'prepare', 'status', 'release']) {
      assert.equal(
        f.listener({ op }, sender, () => assert.fail('Unexpected response')),
        undefined,
      );
    }
  assert(!lane.accessStopped);
  assert(lane.semanticConsent && lane.documentConsent);
  assert.equal(f.local.lastBrowserStop, undefined);
  assert.equal(f.connections, 0);
});

test('ambiguous or malformed consent markers cannot enable the broker', async (t) => {
  const f = fixture(t);
  const a = randomUUID(),
    b = randomUUID();
  for (const [last, accepted, failed] of [
    [null, null, true],
    ['broken', 'broken', true],
    [undefined, a, true],
    [a, b, false],
    [a, undefined, false],
  ]) {
    Object.assign(f.local, { lastBrowserStop: last, acceptedBrowserStop: accepted });
    delete f.session.continuity;
    const lane = await f.boot();
    const state = await f.settled();
    assert(state.accessStopped && state.consentRequired && !lane.semanticConsent);
    assert.equal(state.stopSaveFailed, failed);
  }
  Object.assign(f.local, { lastBrowserStop: a, acceptedBrowserStop: a });
  delete f.session.continuity;
  await f.boot();
  const state = await f.settled();
  assert(!state.accessStopped && !state.stopSaveFailed && state.semanticConsent);
  assert.equal(f.connections, 0);
});

test('setup keeps held owners and refuses replacement on an unavailable window lookup', async (t) => {
  const f = fixture(t);
  const lane = await f.boot();
  const { settingsVersion } = await f.settled();
  lane.configure(7, ['https://fixture.test']);
  const owner = {
    session: 'held',
    generation: lane.generation,
    control: 'HUMAN_CONTROL',
    tabId: 9,
    surfaceId: randomUUID(),
    controlEpoch: 3,
  };
  lane.sessions.set(owner.session, owner);
  const workspace = lane.workspaceId;
  let creates = 0;
  chrome.windows.create = async () => {
    creates++;
    return { id: 17 };
  };
  chrome.windows.get = async () => {
    throw Error('Transient window lookup');
  };
  chrome.tabs.get = async () => ({
    id: 9,
    windowId: 7,
    url: 'https://fixture.test/',
    active: false,
  });
  const unavailable = await f.send('status');
  assert.equal(lane.sessions.get('held'), owner);
  assert.equal(lane.workspaceId, workspace);
  assert.equal(unavailable.windowLookupUnavailable, true);
  assert.equal(unavailable.windowOpen, false);
  assert.equal(unavailable.activeSessions, 1);
  assert.equal(unavailable.sessions[0].control, 'HUMAN_CONTROL');
  const before = structuredClone(f.local);
  const attempt = await f.send('prepare', {
    origins: ['https://fixture.test'],
    settingsVersion,
    semanticConsent: true,
  });
  assert.match(attempt.error, /check the agent window/i);
  assert.deepEqual(f.local, before);
  assert.equal(creates, 0);
  assert.equal(f.connections, 0);
  chrome.windows.get = async () => ({ id: 7, focused: false, state: 'normal' });
  const fresh = await f.send('status');
  assert(!fresh.windowLookupUnavailable);
  assert(fresh.windowOpen);
  assert.equal(fresh.sessions[0].surfaceId, owner.surfaceId);
  assert.equal(lane.sessions.get('held'), owner);
});

for (const outcome of ['late failure', 'stale success']) {
  test('setup ' + outcome + ' cannot clear or describe a replacement window', async (t) => {
    const f = fixture(t);
    const lane = await f.boot();
    await f.settled();
    lane.configure(7, ['https://fixture.test']);
    const started = Promise.withResolvers(),
      delayed = Promise.withResolvers();
    chrome.windows.get = async () => {
      started.resolve();
      return delayed.promise;
    };
    const status = f.send('status');
    await started.promise;
    lane.windowRemoved(7);
    lane.configure(17, ['https://fixture.test']);
    const replacement = lane.workspaceId;
    if (outcome === 'late failure') delayed.reject(Error('Old lookup failed'));
    else delayed.resolve({ id: 7, focused: true });
    const reply = await status;
    assert.equal(lane.windowId, 17);
    assert.equal(lane.workspaceId, replacement);
    assert.match(reply.error, /window changed/i);
    chrome.windows.get = async () => ({ id: 17, focused: false, state: 'normal' });
    const fresh = await f.send('status');
    assert(fresh.windowOpen && !fresh.focused);
  });
}

test('setup must not show a moved tab title or offer its controls before detach delivery', async (t) => {
  const f = fixture(t);
  const lane = await f.boot();
  await f.settled();
  lane.configure(7, ['https://fixture.test']);
  lane.sessions.set('held', {
    session: 'held',
    generation: lane.generation,
    control: 'HUMAN_CONTROL',
    tabId: 9,
    surfaceId: randomUUID(),
    controlEpoch: 3,
  });
  chrome.windows.get = async () => ({ id: 7, focused: false, state: 'normal' });
  chrome.tabs.get = async () => ({
    id: 9,
    windowId: 8,
    url: 'https://fixture.test/',
    title: 'MOVED_TITLE',
    active: false,
  });
  chrome.debugger.detach = async () => {};
  const state = await f.send('status');
  assert(!JSON.stringify(state).includes('MOVED_TITLE'));
  assert.deepEqual(state.sessions, []);
  assert.equal(state.activeSessions, 0);
  assert.equal(lane.sessions.size, 0);
  assert.deepEqual(f.session.continuity.owners, []);
});

test('a replaced tab loses its witness without granting authority over the replacement', async (t) => {
  const f = fixture(t);
  const lane = await f.boot();
  await f.settled();
  lane.configure(7, ['https://fixture.test']);
  for (const [session, tabId] of [
    ['old', 9],
    ['peer', 10],
  ]) {
    lane.sessions.set(session, {
      session,
      generation: lane.generation,
      control: 'AGENT_CONTROL',
      access: 'interact',
      persistent: true,
      tabId,
      surfaceId: randomUUID(),
      controlEpoch: 3,
      frame: 'usable',
    });
  }
  const old = lane.sessions.get('old');
  const peer = lane.sessions.get('peer');
  const detached = [],
    removed = [];
  chrome.debugger.getTargets = async () =>
    [9, 10, 11].map((tabId) => ({
      tabId,
      type: 'page',
      id: 'target-' + tabId,
    }));
  chrome.debugger.detach = async ({ tabId }) => detached.push(tabId);
  chrome.declarativeNetRequest = {
    async getSessionRules() {
      return [9, 10, 11].map((id) => ({ id, condition: { tabIds: [id] } }));
    },
    async updateSessionRules({ removeRuleIds }) {
      removed.push(...removeRuleIds);
    },
  };
  await lane.checkpoint();
  assert.equal(f.session.continuity.owners.length, 2);
  const saved = Promise.withResolvers();
  const set = chrome.storage.session.set;
  chrome.storage.session.set = async (data) => {
    await set(data);
    saved.resolve();
  };
  chrome.tabs.onReplaced.emit?.(11, 9);
  assert(!lane.sessions.has('old'));
  assert.equal(old.frame, null);
  assert.deepEqual([...lane.sessions.values()], [peer]);
  assert.equal(peer.frame, 'usable');
  await saved.promise;
  await lane.safety.rulesTail;
  assert.deepEqual(
    f.session.continuity.owners.map((s) => s.tabId),
    [10],
  );
  assert.deepEqual(removed, [9]);
  assert.deepEqual(detached, [9]);
});

async function savedPair(t, sessions = ['old', 'peer']) {
  const f = fixture(t);
  const lane = await f.boot();
  await f.settled();
  const origin = 'https://fixture.test';
  lane.configure(7, [origin]);
  const detached = [];
  let rules = [];
  chrome.declarativeNetRequest = {
    getSessionRules: async () => structuredClone(rules),
    async updateSessionRules({ addRules = [], removeRuleIds = [] }) {
      rules = rules.filter((r) => !removeRuleIds.includes(r.id)).concat(addRules);
    },
  };
  chrome.windows.get = async () => ({ id: 7, focused: false, state: 'normal' });
  chrome.tabs.get = async (id) => ({
    id,
    windowId: 7,
    url: origin + '/',
    active: false,
    status: 'complete',
  });
  chrome.debugger.detach = async ({ tabId }) => detached.push(tabId);
  chrome.debugger.getTargets = async () =>
    [9, 10].map((tabId) => ({ tabId, type: 'page', id: 'target-' + tabId }));
  for (const [session, tabId] of [
    [sessions[0], 9],
    [sessions[1], 10],
  ]) {
    await lane.safety.installRules(tabId);
    lane.sessions.set(session, {
      session,
      generation: lane.generation,
      control: 'AGENT_CONTROL',
      access: 'interact',
      persistent: true,
      tabId,
      surfaceId: randomUUID(),
      controlEpoch: 3,
      frame: 'usable',
    });
  }
  await lane.checkpoint();
  assert.equal(f.session.continuity.owners.length, 2);
  return { f, lane, detached, ruleTabs: () => rules.map((r) => r.condition.tabIds[0]) };
}

async function policyPair(t) {
  const first = randomUUID(),
    second = randomUUID();
  const { f, lane } = await savedPair(t, [first, second]);
  const state = await f.settled();
  const change = (id, access) => {
    const owner = lane.sessions.get(id);
    return f.send('access', {
      session: id,
      surfaceId: owner.surfaceId,
      controlEpoch: owner.controlEpoch,
      setupInstance: state.setupVersion.instance,
      access,
    });
  };
  const block = (area = 'local') => {
    const store = chrome.storage[area];
    const set = store.set;
    const entered = Promise.withResolvers();
    const gate = Promise.withResolvers();
    store.set = async (data) => {
      if (data.accessPolicies || data.continuity) {
        store.set = set;
        entered.resolve();
        await gate.promise;
      }
      await set(data);
    };
    return {
      entered: entered.promise,
      release: gate.resolve,
      fail: () => gate.reject(Error('PRIVATE_SAVE_DETAILS')),
    };
  };
  return { first, second, f, lane, change, block };
}

test('a rejected access grant never permits input or leaks into the next policy write', async (t) => {
  const { first, second, lane, f, change, block } = await policyPair(t);
  assert(!(await change(first, 'observe')).error);
  const owner = lane.sessions.get(first);
  const gate = block();
  const grant = change(first, 'interact');
  await gate.entered;
  const pending = owner.access;
  gate.fail();
  const outcome = await grant;
  assert(outcome.error);
  assert.equal(pending, 'observe');
  assert.equal(owner.access, 'observe');
  assert.equal(lane.policies.get(first), 'observe');
  assert(!(await change(second, 'observe')).error);
  assert.deepEqual(f.local.accessPolicies, { [first]: 'observe', [second]: 'observe' });
  assert(!(await change(first, 'interact')).error);
  assert.equal(owner.access, 'interact');
  assert.deepEqual(f.local.accessPolicies, { [second]: 'observe' });
});

test('an unsaved restriction fences input immediately and survives worker loss', async (t) => {
  const { first, lane, f, change, block } = await policyPair(t);
  const owner = lane.sessions.get(first);
  const gate = block();
  const request = change(first, 'observe');
  await gate.entered;
  assert.equal(owner.access, 'observe');
  assert.equal(owner.frame, null);
  gate.fail();
  assert.match((await request).error, /Observe only is active/);
  const restored = await f.boot();
  const state = await f.settled();
  assert(state.sessions.find((s) => s.id === first).accessUnsaved);
  assert.equal(restored.sessions.get(first)?.access, 'observe');
  assert.equal(restored.policies.get(first), 'observe');
});

test('losing the tab cannot erase an unsaved restriction for a returning client', async (t) => {
  const { first, lane, f, change, block } = await policyPair(t);
  const gate = block();
  const restrict = change(first, 'observe');
  await gate.entered;
  assert(lane.tabDetached(9));
  await lane.checkpoint();
  gate.fail();
  assert((await restrict).error);
  const restored = await f.boot();
  await f.settled();
  assert(!restored.sessions.has(first));
  assert.equal(restored.policies.get(first), 'observe');
  await assert.rejects(
    restored.run({ op: 'open', session: first, args: { url: 'https://fixture.test/' } }),
    (error) => error.details?.code === 'CAPABILITY_DENIED',
  );
});

test('a grant cannot go live if its session checkpoint fails', async (t) => {
  const { first, lane, f, change, block } = await policyPair(t);
  assert(!(await change(first, 'observe')).error);
  const gate = block('session');
  const grant = change(first, 'interact');
  await gate.entered;
  const pending = lane.sessions.get(first).access;
  gate.fail();
  const result = await grant;
  assert(result.error && !result.error.includes('PRIVATE_SAVE_DETAILS'));
  assert.equal(pending, 'observe');
  assert.equal(lane.sessions.get(first).access, 'observe');
  assert.equal(f.local.accessPolicies[first], 'observe');
  const restored = await f.boot();
  await f.settled();
  assert.equal(restored.sessions.get(first).access, 'observe');
});

test('losing the worker between grant writes retains the restriction on the logical session', async (t) => {
  const { first, lane, f, change, block } = await policyPair(t);
  assert(!(await change(first, 'observe')).error);
  await lane.checkpoint();
  const gate = block();
  const grant = change(first, 'interact');
  await gate.entered;
  // Boot from the exact pair of records available at the instant of loss.
  const interrupted = structuredClone({ local: f.local, session: f.session });
  assert.equal(interrupted.local.accessPolicies[first], 'observe');
  assert.equal(
    interrupted.session.continuity.owners.find((s) => s.session === first).access,
    'interact',
  );
  assert.equal(lane.sessions.get(first).access, 'observe');
  gate.release();
  assert(!(await grant).error);
  Object.assign(f.local, interrupted.local);
  Object.assign(f.session, interrupted.session);
  const restored = await f.boot();
  await f.settled();
  assert.equal(restored.sessions.get(first).access, 'observe');
  assert.equal(restored.policies.get(first), 'observe');
});

test('a concurrent peer checkpoint cannot overwrite an acknowledged grant', async (t) => {
  const { first, lane, f, change, block } = await policyPair(t);
  assert(!(await change(first, 'observe')).error);
  const gate = block('session');
  const grant = change(first, 'interact');
  await gate.entered;
  const peer = lane.checkpoint();
  gate.release();
  assert(!(await grant).error);
  await peer;
  const restored = await f.boot();
  await f.settled();
  assert.equal(restored.sessions.get(first).access, 'interact');
  assert(!restored.policies.has(first));
});

test('closing the surface during a grant cannot weaken its returning identity', async (t) => {
  const { first, lane, f, change, block } = await policyPair(t);
  assert(!(await change(first, 'observe')).error);
  const gate = block();
  const grant = change(first, 'interact');
  await gate.entered;
  assert(lane.tabDetached(9));
  await lane.checkpoint();
  const during = structuredClone(f.session);
  gate.release();
  assert((await grant).error);
  assert.equal(f.local.accessPolicies[first], 'observe');
  // Simulate loss after Chrome applied the stale write but before repair.
  f.local.accessPolicies = {};
  Object.assign(f.session, during);
  const restored = await f.boot();
  await f.settled();
  assert(!restored.sessions.has(first));
  assert.equal(restored.policies.get(first), 'observe');
});

test('a failed restriction needs a saved retry before a new grant', async (t) => {
  const { first, lane, f, change, block } = await policyPair(t);
  const gate = block();
  const restrict = change(first, 'observe');
  await gate.entered;
  gate.fail();
  assert((await restrict).error);
  assert.match((await change(first, 'interact')).error, /Save observe only/);
  assert.equal(lane.sessions.get(first).access, 'observe');
  const retry = await change(first, 'observe');
  assert(!retry.error && !retry.sessions.find((s) => s.id === first).accessUnsaved);
  assert.equal(f.local.accessPolicies[first], 'observe');
  assert(!(await change(first, 'interact')).error);
});

test('staged handles cannot enter the local policy index', async (t) => {
  const { first, lane, f, change } = await policyPair(t);
  const owner = lane.sessions.get(first);
  owner.staged = true;
  const result = await change(first, 'observe');
  assert.match(result.error, /Offer this tab/);
  assert.equal(lane.policies.size, 0);
  assert.equal(f.local.accessPolicies, undefined);
});

test('a delayed grant cannot override a newer restriction on the same surface', async (t) => {
  const { first, lane, f, change, block } = await policyPair(t);
  assert(!(await change(first, 'observe')).error);
  const gate = block();
  const grant = change(first, 'interact');
  await gate.entered;
  const restrict = change(first, 'observe');
  await new Promise((resolve) => setImmediate(resolve));
  gate.release();
  const results = await Promise.all([grant, restrict]);
  assert(results[0].error);
  assert(!results[1].error);
  assert.equal(lane.sessions.get(first).access, 'observe');
  assert.equal(f.local.accessPolicies[first], 'observe');
});

test('concurrent grants serialize the complete policy map without restoring a peer restriction', async (t) => {
  const { first, second, lane, f, change, block } = await policyPair(t);
  assert(!(await change(first, 'observe')).error);
  assert(!(await change(second, 'observe')).error);
  const gate = block();
  const grant = change(first, 'interact');
  await gate.entered;
  const peer = change(second, 'interact');
  gate.release();
  const results = await Promise.all([grant, peer]);
  assert(results.every((x) => !x.error));
  assert.equal(lane.sessions.get(first).access, 'interact');
  assert.equal(lane.sessions.get(second).access, 'interact');
  assert.deepEqual(f.local.accessPolicies, {});
});

for (const timing of ['settings', 'own lookup', 'peer lookup']) {
  test(
    'a detach and return during worker ' + timing + ' cannot restore the prior tab',
    async (t) => {
      const { f, detached, ruleTabs } = await savedPair(t);
      const get = chrome.tabs.get;
      const begin = f.blockStartup();
      const next = await f.boot();
      let moved = false;
      function move() {
        moved = true;
        chrome.tabs.onDetached.emit(9, { oldWindowId: 7, oldPosition: 1 });
        // The very same target returns. All subsequent reads see the old window.
      }
      chrome.tabs.get = async (id) => {
        const tab = await get(id);
        if (!moved && timing === (id === 9 ? 'own lookup' : 'peer lookup')) move();
        return tab;
      };
      if (timing === 'settings') move();
      begin();
      const state = await f.settled();
      await next.safety.rulesTail;
      assert(moved);
      assert.deepEqual([...next.sessions.keys()], ['peer']);
      assert.deepEqual(
        state.sessions.map((row) => row.id),
        ['peer'],
      );
      assert.equal(next.sessions.get('peer').control, 'HUMAN_CONTROL');
      assert.deepEqual(
        f.session.continuity.owners.map((row) => row.tabId),
        [10],
      );
      assert.deepEqual(ruleTabs(), [10, 10, 10]);
      assert.deepEqual(detached, [9]);
      const reboot = await f.boot();
      await f.settled();
      assert.deepEqual([...reboot.sessions.keys()], ['peer']);
    },
  );
}

test('a replacement during reconciliation cannot detach or adopt an unverified target', async (t) => {
  const { f, detached } = await savedPair(t);
  const begin = f.blockStartup();
  const next = await f.boot();
  chrome.debugger.getTargets = async () => [
    { id: 'different', tabId: 9, type: 'page' },
    { id: 'target-10', tabId: 10, type: 'page' },
    { id: 'target-9', tabId: 11, type: 'page' },
  ];
  chrome.tabs.onReplaced.emit(11, 9);
  begin();
  await f.settled();
  assert.deepEqual([...next.sessions.keys()], ['peer']);
  assert.deepEqual(
    f.session.continuity.owners.map((row) => row.tabId),
    [10],
  );
  assert.deepEqual(detached, []);
});

test('a window removed while restoring cannot leave live entries or an old witness', async (t) => {
  const { f, detached } = await savedPair(t);
  const begin = f.blockStartup();
  const next = await f.boot();
  const get = chrome.tabs.get;
  chrome.tabs.get = async (id) => {
    if (id === 10) chrome.windows.onRemoved.emit(7);
    return get(id);
  };
  begin();
  await f.settled();
  assert.equal(next.windowId, null);
  assert.equal(next.sessions.size, 0);
  assert.deepEqual(f.session.continuity.owners, []);
  assert.deepEqual(detached, []);
});

test('restoration ignores unrelated early movement and discards its startup history', async (t) => {
  const { f, detached, ruleTabs } = await savedPair(t);
  const begin = f.blockStartup();
  const next = await f.boot();
  chrome.tabs.onDetached.emit(99, { oldWindowId: 8 });
  chrome.windows.onRemoved.emit(8);
  begin();
  await f.settled();
  assert.equal(next.sessions.size, 2);
  assert.deepEqual(detached, []);
  assert.deepEqual(ruleTabs(), [9, 9, 9, 10, 10, 10]);
  chrome.tabs.onDetached.emit(10, { oldWindowId: 7 });
  await next.safety.rulesTail;
  assert.deepEqual([...next.sessions.keys()], ['old']);
  assert.deepEqual(detached, [10]);
});

test('an event overflow while restoring cannot revive uncertain authority or bypass a stop', async (t) => {
  const { f, detached } = await savedPair(t);
  f.session.continuity.stopped = true;
  const begin = f.blockStartup();
  const next = await f.boot();
  for (let id = 100; id <= 356; id++) chrome.tabs.onDetached.emit(id, { oldWindowId: 8 });
  begin();
  await f.settled();
  assert(next.accessStopped);
  assert.equal(next.sessions.size, 0);
  assert(f.session.continuity.stopped);
  assert.deepEqual(f.session.continuity.owners, []);
  assert.deepEqual(detached, []);
});

test('a partial retained policy stays release-only even if rules return after another worker loss', async (t) => {
  const { f } = await savedPair(t);
  const rules = await chrome.declarativeNetRequest.getSessionRules();
  const block = rules.find((r) => r.condition.tabIds.includes(9) && r.action.type === 'block');
  await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [block.id] });
  for (let i = 0; i < 2; i++) {
    const next = await f.boot();
    const state = await f.settled();
    assert(state.sessions.find((s) => s.id === 'old').releaseOnly);
    assert(!state.sessions.find((s) => s.id === 'peer').releaseOnly);
    assert(f.session.continuity.owners.find((s) => s.tabId === 9).releaseOnly);
    await assert.rejects(next.resume('old'), (error) => error.details?.code === 'GRANT_REVOKED');
    if (i === 0) await chrome.declarativeNetRequest.updateSessionRules({ addRules: [block] });
  }
});

for (const source of ['window', 'tab', 'targets', 'rules', 'witness']) {
  test(
    'one unavailable recovery read of ' + source + ' preserves exact handback after a recheck',
    async (t) => {
      const { f, detached, ruleTabs } = await savedPair(t);
      const begin = f.blockStartup();
      const next = await f.boot();
      const [api, method] = {
        window: [chrome.windows, 'get'],
        tab: [chrome.tabs, 'get'],
        targets: [chrome.debugger, 'getTargets'],
        rules: [chrome.declarativeNetRequest, 'getSessionRules'],
        witness: [chrome.storage.session, 'get'],
      }[source];
      const original = api[method];
      let refused = false;
      api[method] = async (...args) => {
        if (!refused) {
          refused = true;
          throw Error('PRIVATE_CONTROLLED_DIAGNOSTIC');
        }
        return original.apply(api, args);
      };
      begin();
      const state = await f.settled();
      assert(refused);
      assert(!JSON.stringify(state).includes('PRIVATE_CONTROLLED_DIAGNOSTIC'));
      assert.equal(state.windowOpen, true);
      assert.deepEqual([...next.sessions.keys()], ['old', 'peer']);
      assert(state.sessions.every((s) => s.control === 'HUMAN_CONTROL' && !s.releaseOnly));
      assert.deepEqual(ruleTabs(), [9, 9, 9, 10, 10, 10]);
      assert.deepEqual(detached, []);
    },
  );
}

test('a live worker finishes stopping after settings timeout and ignores late consent', async (t) => {
  const { f } = await savedPair(t);
  const release = f.blockStartup();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const next = await f.boot();
  const stopped = await f.send('stopAccess');
  assert(stopped.stopping && stopped.accessStopped && stopped.stopSaveFailed);
  t.mock.timers.tick(next.commandTimeoutMs);
  const after = await f.settled();
  assert(after.accessStopped && after.stopSaveFailed && after.consentRequired);
  assert.equal(f.session.continuityStop, true);
  release();
  await new Promise((resolve) => setImmediate(resolve));
  assert(!next.documentConsent && !next.semanticConsent);
  assert.equal(next.sessions.size, 0);
  const reboot = await f.boot();
  await f.settled();
  assert(reboot.accessStopped);
  assert.equal(reboot.sessions.size, 2);
  assert([...reboot.sessions.values()].every((s) => s.releaseOnly));
  assert.equal(f.connections, 0);
});

test('a missing settings reply fails closed and late consent cannot start the worker', async (t) => {
  const { f } = await savedPair(t);
  const release = f.blockStartup();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const next = await f.boot();
  let result;
  const status = f.send('status').then((state) => (result = state));
  t.mock.timers.tick(next.commandTimeoutMs);
  await new Promise((resolve) => setImmediate(resolve));
  assert.match(result?.error ?? '', /browser settings/);
  release();
  await status;
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(next.sessions.size, 0);
  assert(!next.documentConsent && !next.semanticConsent);
  assert.equal(f.connections, 0);
  assert.equal(f.session.continuity.owners.length, 2);
});

for (const source of ['window', 'tab', 'targets', 'rules', 'witness']) {
  test('a late startup ' + source + ' read cannot undo a move during recovery', async (t) => {
    const { f, detached, ruleTabs } = await savedPair(t);
    const [api, method] = {
      window: [chrome.windows, 'get'],
      tab: [chrome.tabs, 'get'],
      targets: [chrome.debugger, 'getTargets'],
      rules: [chrome.declarativeNetRequest, 'getSessionRules'],
      witness: [chrome.storage.session, 'get'],
    }[source];
    const original = api[method];
    const held = Promise.withResolvers();
    const entered = Promise.withResolvers();
    api[method] = async (...args) => {
      api[method] = original;
      const value = await original.apply(api, args);
      entered.resolve();
      await held.promise;
      return value;
    };
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const next = await f.boot();
    await entered.promise;
    let state;
    const response = f.send('status').then((s) => (state = s));
    chrome.tabs.onDetached.emit(9, { oldWindowId: 7, oldPosition: 1 });
    assert.equal(next.sessions.size, 0);
    t.mock.timers.tick(next.commandTimeoutMs);
    await new Promise((resolve) => setImmediate(resolve));
    assert(state?.windowOpen, 'Missing startup evidence left setup blocked');
    assert.deepEqual(
      state.sessions.map((row) => row.id),
      ['peer'],
    );
    held.resolve();
    await response;
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual([...next.sessions.keys()], ['peer']);
    assert.equal(next.sessions.get('peer').control, 'HUMAN_CONTROL');
    assert.deepEqual(ruleTabs(), [10, 10, 10]);
    assert.deepEqual(detached, [9]);
    const reboot = await f.boot();
    await f.settled();
    assert.deepEqual([...reboot.sessions.keys()], ['peer']);
  });
}

test('a missing checkpoint target read preserves the veto after a late success', async (t) => {
  const { f, lane } = await savedPair(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const targets = chrome.debugger.getTargets;
  const held = Promise.withResolvers();
  const entered = Promise.withResolvers();
  chrome.debugger.getTargets = () => {
    entered.resolve();
    return held.promise;
  };
  lane.setAccess('old', 'observe');
  const saving = assert.rejects(lane.checkpoint(), /could not save the browser session/);
  await entered.promise;
  t.mock.timers.tick(lane.commandTimeoutMs);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(f.session.continuityVeto, ['target-9']);
  await saving;
  chrome.debugger.getTargets = targets;
  held.resolve(await targets());
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(f.session.continuityVeto, ['target-9']);
  const next = await f.boot();
  await f.settled();
  assert.deepEqual([...next.sessions.keys()], ['peer']);
  assert.equal(next.sessions.get('peer').control, 'HUMAN_CONTROL');
});

test('unavailable recovery window metadata cannot erase a live peer or revive a returned tab at the next boot', async (t) => {
  const { f, detached, ruleTabs } = await savedPair(t);
  const begin = f.blockStartup();
  const next = await f.boot();
  const original = chrome.windows.get;
  chrome.windows.get = async () => {
    throw Error('PRIVATE_CONTROLLED_DIAGNOSTIC');
  };
  chrome.tabs.onDetached.emit(9, { oldWindowId: 7 });
  begin();
  const state = await f.settled();
  assert(!JSON.stringify(state).includes('PRIVATE_CONTROLLED_DIAGNOSTIC'));
  assert.equal(state.windowLookupUnavailable, true);
  assert(!state.windowOpen);
  assert.equal(f.connections, 0);
  assert(!next.sessions.has('old'));
  const peer = next.sessions.get('peer');
  const epoch = peer.controlEpoch;
  await assert.rejects(
    next.resume('peer'),
    (error) => error.details?.code === 'SESSION_RECOVERY_REQUIRED',
  );
  assert.equal(peer.control, 'HUMAN_CONTROL');
  assert.equal(peer.controlEpoch, epoch);
  const before = structuredClone(f.local);
  const attempt = await f.send('prepare', {
    origins: state.websites,
    settingsVersion: state.settingsVersion,
  });
  assert.match(attempt.error, /check the agent window/i);
  assert.deepEqual(f.local, before);
  assert.equal(f.connections, 0);
  chrome.windows.get = original;
  const checked = await f.send('status');
  assert(checked.windowOpen);
  assert.deepEqual(
    checked.sessions.map((s) => s.id),
    ['peer'],
  );
  await next.safety.rulesTail;
  assert.deepEqual(ruleTabs(), [10, 10, 10]);
  assert.deepEqual(detached, [9]);
  const reboot = await f.boot();
  await f.settled();
  assert.deepEqual([...reboot.sessions.keys()], ['peer']);
});

for (const source of ['targets', 'rules', 'witness']) {
  test(
    'failed recovery of ' + source + ' cannot revive a returned tab on another worker',
    async (t) => {
      const { f, detached, ruleTabs } = await savedPair(t);
      const begin = f.blockStartup();
      const next = await f.boot();
      const [api, method] = {
        targets: [chrome.debugger, 'getTargets'],
        rules: [chrome.declarativeNetRequest, 'getSessionRules'],
        witness: [chrome.storage.session, 'get'],
      }[source];
      const original = api[method];
      let attempts = 0;
      api[method] = async () => {
        attempts++;
        throw Error('PRIVATE_CONTROLLED_DIAGNOSTIC');
      };
      chrome.tabs.onDetached.emit(9, { oldWindowId: 7 });
      begin();
      const state = await f.settled();
      assert.match(state.error, /could not (verify|read)/);
      assert(!JSON.stringify(state).includes('PRIVATE_CONTROLLED_DIAGNOSTIC'));
      assert.equal(attempts, 2);
      assert.equal(next.sessions.size, 0);
      assert.equal(f.connections, 0);
      assert.deepEqual(detached, []);
      assert.deepEqual(f.session.continuityVeto, source === 'witness' ? true : ['target-9']);
      api[method] = original;
      const recovered = await f.boot();
      await f.settled();
      assert(!recovered.sessions.has('old'));
      await recovered.safety.rulesTail;
      if (source !== 'witness') {
        assert.deepEqual([...recovered.sessions.keys()], ['peer']);
        assert.equal(recovered.sessions.get('peer').control, 'HUMAN_CONTROL');
        assert.deepEqual(ruleTabs(), [10, 10, 10]);
        assert.deepEqual(detached, [9]);
      } else {
        assert.equal(recovered.sessions.size, 0);
        assert.deepEqual(ruleTabs(), []);
        assert.deepEqual(detached, [9, 10]);
      }
      assert.equal(f.session.continuityVeto, null);
      assert(!f.session.continuity.owners.some((s) => s.tabId === 9));
    },
  );
}

test('failed recovery remembers later moves without persisting unrelated tab IDs or granting access', async (t) => {
  const { f, ruleTabs, detached } = await savedPair(t);
  const begin = f.blockStartup();
  const failed = await f.boot();
  const get = chrome.debugger.getTargets;
  chrome.debugger.getTargets = async () => {
    throw Error('private target diagnostic');
  };
  chrome.tabs.onDetached.emit(55, { oldWindowId: 32 });
  begin();
  assert.match((await f.settled()).error, /targets/);
  assert.equal(f.session.continuityVeto, null);
  chrome.tabs.onDetached.emit(68, { oldWindowId: 32 });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(f.session.continuityVeto, null);
  const first = Promise.withResolvers(),
    finish = Promise.withResolvers();
  const set = chrome.storage.session.set;
  const writes = [];
  chrome.storage.session.set = async (record) => {
    writes.push(structuredClone(record));
    if (writes.length === 1) {
      first.resolve();
      await finish.promise;
    }
    return set(record);
  };
  chrome.tabs.onDetached.emit(9, { oldWindowId: 7 });
  await first.promise;
  chrome.tabs.onDetached.emit(10, { oldWindowId: 7 });
  chrome.tabs.onDetached.emit(9, { oldWindowId: 7 });
  finish.resolve();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(writes, [
    { continuityVeto: ['target-9'] },
    { continuityVeto: ['target-9', 'target-10'] },
  ]);
  assert.equal(failed.sessions.size, 0);
  assert.deepEqual(detached, []);
  chrome.storage.session.set = set;
  chrome.debugger.getTargets = get;
  const recovered = await f.boot();
  await f.settled();
  await recovered.safety.rulesTail;
  assert.equal(recovered.sessions.size, 0);
  assert.deepEqual(detached, [9, 10]);
  assert.deepEqual(ruleTabs(), []);
  assert.equal(f.session.continuityVeto, null);
  assert.deepEqual(f.session.continuity.owners, []);
});

for (const failures of [1, 2]) {
  test(
    'failed recovery with ' + failures + ' rejected veto writes reports only durable outcomes',
    async (t) => {
      const { f } = await savedPair(t);
      const begin = f.blockStartup();
      await f.boot();
      const get = chrome.declarativeNetRequest.getSessionRules;
      const set = chrome.storage.session.set;
      chrome.declarativeNetRequest.getSessionRules = async () => {
        throw Error('PRIVATE_BROWSER_DIAGNOSTIC');
      };
      let writes = 0;
      chrome.storage.session.set = async (record) => {
        assert.deepEqual(record, { continuityVeto: ['target-9'] });
        if (++writes <= failures) throw Error('PRIVATE_STORAGE_DIAGNOSTIC');
        return set(record);
      };
      chrome.tabs.onDetached.emit(9, { oldWindowId: 7 });
      begin();
      const state = await f.settled();
      assert(!JSON.stringify(state).includes('PRIVATE_'));
      assert.equal(writes, 2);
      assert.equal(f.connections, 0);
      chrome.declarativeNetRequest.getSessionRules = get;
      chrome.storage.session.set = set;
      if (failures === 2) {
        assert.match(state.error, /could not save.*recovery/i);
        return;
      }
      assert.match(state.error, /rules/);
      const recovered = await f.boot();
      await f.settled();
      assert.deepEqual([...recovered.sessions.keys()], ['peer']);
    },
  );
}

test('failed recovery preserves a stopped witness through repeated metadata loss', async (t) => {
  const { f } = await savedPair(t);
  f.session.continuity.stopped = true;
  const get = chrome.debugger.getTargets;
  chrome.debugger.getTargets = async () => {
    throw Error('PRIVATE_BROWSER_DIAGNOSTIC');
  };
  for (let i = 0; i < 2; i++) {
    const begin = f.blockStartup();
    const held = await f.boot();
    if (i === 0) chrome.tabs.onDetached.emit(9, { oldWindowId: 7 });
    begin();
    const state = await f.settled();
    assert(held.accessStopped);
    assert(state.accessStopped && state.consentRequired);
    assert(f.session.continuity.stopped);
    assert.deepEqual(f.session.continuityVeto, ['target-9']);
  }
  chrome.debugger.getTargets = get;
  const recovered = await f.boot();
  const state = await f.settled();
  assert(state.accessStopped && state.consentRequired);
  assert(f.session.continuity.stopped);
  assert.deepEqual([...recovered.sessions.keys()], ['peer']);
  assert(recovered.sessions.get('peer').releaseOnly);
  assert.equal(f.connections, 0);
});

for (const source of ['tab', 'target', 'guard', 'window ID']) {
  test(
    'uncertain startup ' + source + ' cannot leave an older handback after a second boot',
    async (t) => {
      const { f, detached } = await savedPair(t);
      const begin = f.blockStartup();
      const held = await f.boot();
      const [api, method] = {
        tab: [chrome.tabs, 'get'],
        target: [chrome.debugger, 'getTargets'],
        guard: [chrome.declarativeNetRequest, 'getSessionRules'],
        'window ID': [chrome.windows, 'get'],
      }[source];
      const original = api[method];
      api[method] = async (...args) => {
        const result = await original.apply(api, args);
        if (source === 'tab' && args[0] === 9) throw Error('PRIVATE_CONTROLLED_DIAGNOSTIC');
        if (source === 'target') return result.filter((t) => t.tabId !== 9);
        if (source === 'guard') return result.filter((r) => !r.condition.tabIds.includes(9));
        if (source === 'window ID') return { ...result, id: 77 };
        return result;
      };
      begin();
      await f.settled();
      assert(!held.sessions.has('old'));
      assert.deepEqual(detached, []);
      chrome.tabs.onDetached.emit(9, { oldWindowId: 7 });
      api[method] = original;
      const retry = await f.boot();
      await f.settled();
      assert(!retry.sessions.has('old'));
      if (source !== 'window ID') assert.deepEqual([...retry.sessions.keys()], ['peer']);
      assert.equal(f.connections, 0);
    },
  );
}

for (const source of ['targets', 'session', 'partial policy', 'window identity']) {
  test(
    'failed replacement checkpoint at ' + source + ' cannot restore a previous handback',
    async (t) => {
      const { f } = await savedPair(t);
      const begin = f.blockStartup();
      const worker = await f.boot();
      const getTab = chrome.tabs.get,
        getTargets = chrome.debugger.getTargets,
        set = chrome.storage.session.set,
        getRules = chrome.declarativeNetRequest.getSessionRules,
        getWindow = chrome.windows.get;
      let failures = 0,
        reads = 0;
      if (source === 'window identity') chrome.windows.get = async () => ({ id: 17 });
      else if (source === 'partial policy') {
        chrome.declarativeNetRequest.getSessionRules = async () =>
          (await getRules()).filter(
            (rule) => !(rule.condition.tabIds.includes(9) && rule.action.type === 'block'),
          );
      } else chrome.tabs.get = async (id) => (id === 9 ? undefined : getTab(id));
      const fail = () => {
        failures++;
        throw Error('PRIVATE_CHECKPOINT_DETAILS');
      };
      if (source === 'targets') {
        chrome.debugger.getTargets = async () => (++reads === 1 ? getTargets() : fail());
      } else chrome.storage.session.set = async (data) => (data.continuity ? fail() : set(data));
      begin();
      const status = await f.settled();
      assert(failures > 0);
      assert.equal(worker.documentConsent, false);
      assert(!worker.sessions.has('old') || worker.sessions.get('old').releaseOnly);
      // A lost owner no longer receives this event. Its tab and original
      // debugger target are back in the same window by the following boot.
      if (source === 'targets' || source === 'session')
        chrome.tabs.onDetached.emit(9, { oldWindowId: 7 });
      chrome.tabs.get = getTab;
      chrome.debugger.getTargets = getTargets;
      chrome.storage.session.set = set;
      chrome.declarativeNetRequest.getSessionRules = getRules;
      chrome.windows.get = getWindow;
      const retry = await f.boot();
      await f.settled();
      assert(
        !retry.sessions.has('old') || retry.sessions.get('old').releaseOnly,
        'previous handback revived',
      );
      assert.equal(retry.sessions.has('peer'), source !== 'window identity');
      assert(!JSON.stringify(status).includes('PRIVATE_CHECKPOINT_DETAILS'));
      assert.match(status.error, /could not save|persist/i);
      assert.equal(f.session.continuityVeto, null);
      assert.equal(f.connections, 0);
    },
  );
}

for (const attempt of [1, 2]) {
  test(
    'live move remains retired when veto write ' + attempt + ' succeeds after a failed checkpoint',
    async (t) => {
      const { f } = await savedPair(t);
      const active = await f.boot();
      await f.settled();
      const set = chrome.storage.session.set;
      const update = chrome.declarativeNetRequest.updateSessionRules;
      let writes = 0;
      chrome.storage.session.set = async (data) => {
        if (data.continuity) throw Error('PRIVATE_CHECKPOINT_DETAILS');
        assert.deepEqual(data, { continuityVeto: ['target-9'] });
        if (++writes < attempt) throw Error('PRIVATE_RETRY_DETAILS');
        return set(data);
      };
      // A simultaneous guard removal failure means the prior rules still
      // look valid at restart. Recovery must rely on the recorded veto.
      chrome.declarativeNetRequest.updateSessionRules = async () => {
        throw Error('fixture');
      };
      chrome.tabs.onDetached.emit(9, { oldWindowId: 7 });
      await active.safety.rulesTail;
      await new Promise((resolve) => setImmediate(resolve));
      assert(!active.sessions.has('old'));
      assert(active.failed);
      chrome.storage.session.set = set;
      chrome.declarativeNetRequest.updateSessionRules = update;
      const retry = await f.boot();
      await f.settled();
      assert.deepEqual([...retry.sessions.keys()], ['peer']);
      assert.equal(writes, attempt);
      assert.equal(f.session.continuityVeto, null);
    },
  );
}

test('multiple failed checkpoints keep earlier exclusions until the next complete save', async (t) => {
  const { f } = await savedPair(t);
  const held = await f.boot();
  await f.settled();
  const set = chrome.storage.session.set;
  const written = [];
  chrome.storage.session.set = async (data) => {
    if (data.continuity) throw Error('PRIVATE_STATE');
    written.push(structuredClone(data));
    return set(data);
  };
  const old = held.sessions.get('old');
  old.access = 'observe';
  await assert.rejects(held.checkpoint(), /could not save/);
  old.access = 'interact';
  held.sessions.delete('peer');
  await assert.rejects(held.checkpoint(), /could not save/);
  assert.deepEqual(written, [
    { continuityVeto: ['target-9'] },
    { continuityVeto: ['target-9', 'target-10'] },
  ]);
  chrome.storage.session.set = set;
  const restored = await f.boot();
  await f.settled();
  assert.equal(restored.sessions.size, 0);
  assert.equal(f.session.continuityVeto, null);
  assert.equal(f.connections, 0);
});

test('uncertain recovery after two denied fallback writes reports the need for manual review', async (t) => {
  const { f } = await savedPair(t);
  const worker = await f.boot();
  await f.settled();
  worker.sessions.delete('old');
  let refusals = 0;
  chrome.storage.session.set = async () => {
    refusals++;
    throw Error('PRIVATE_STORAGE_FAILURE');
  };
  await assert.rejects(worker.checkpoint(), /Stop access and review/);
  assert.equal(refusals, 3);
  assert(!worker.failed.includes('PRIVATE_'));
  assert.equal(f.session.continuityVeto, null);
  assert.equal((await f.settled()).needsReload, true);
  // No receipt was saved. This result cannot establish restart safety.
});

for (const source of ['settings', 'targets', 'stalled startup', 'checkpoint', 'empty profile']) {
  test('emergency stop survives local refusal and ' + source + ' loss', async (t) => {
    const f = source === 'empty profile' ? fixture(t) : (await savedPair(t)).f;
    const targets = chrome.debugger.getTargets,
      settings = chrome.storage.local.get,
      set = chrome.storage.session.set;
    const stalled = source === 'stalled startup' || source === 'empty profile';
    if (stalled) {
      t.mock.timers.enable({ apis: ['setTimeout'] });
      f.blockStartup();
    }
    if (source === 'settings')
      chrome.storage.local.get = async () => {
        throw Error('PRIVATE_SETTINGS_DIAGNOSTIC');
      };
    if (source === 'targets')
      chrome.debugger.getTargets = async () => {
        throw Error('PRIVATE_TARGET_DIAGNOSTIC');
      };
    if (source === 'checkpoint')
      chrome.storage.session.set = async (data) => {
        if (data.continuity) throw Error('PRIVATE_CHECKPOINT_DIAGNOSTIC');
        return set(data);
      };
    const worker = await f.boot();
    const status = stalled ? null : await f.settled();
    const stopped = await f.send('stopAccess');
    assert(worker.accessStopped && stopped.stopSaveFailed);
    if (!stalled) await f.settled();
    else {
      // Drop this worker with its initial read still outstanding. The
      // next instance can read the same stores and real target table.
      await new Promise((done) => setImmediate(done));
      // Chrome discards the terminated worker's timers along with it.
      t.mock.timers.reset();
      f.blockStartup()();
    }
    chrome.debugger.getTargets = targets;
    chrome.storage.local.get = settings;
    chrome.storage.session.set = set;
    assert.equal(f.local.accessConsentVersion, 4);
    for (let i = 0; i < 2; i++) {
      const next = await f.boot();
      const after = await f.settled();
      assert(
        after.accessStopped && after.stopSaveFailed && after.consentRequired,
        'old consent revived',
      );
      assert(!next.documentConsent && !next.semanticConsent);
      assert.equal(next.sessions.size, source === 'empty profile' ? 0 : 2);
      for (const owner of next.sessions.values()) {
        assert.equal(owner.control, 'HUMAN_CONTROL');
        assert(owner.releaseOnly);
        await assert.rejects(
          next.resume(owner.session),
          (e) => e.details?.code === 'GRANT_REVOKED',
        );
      }
      assert(f.session.continuity.stopped);
      assert.equal(f.connections, 0);
    }
    assert(!JSON.stringify(status).includes('PRIVATE_'));
    f.allowSave();
    const retry = await f.send('stopAccess');
    assert(retry.accessStopped && !retry.stopSaveFailed);
    await f.boot();
    const latest = await f.settled();
    assert(latest.accessStopped && !latest.stopSaveFailed);
    assert.equal(f.local.accessConsentVersion, 0);
    assert.equal(f.connections, 0);
  });
}

test('cold consent diagnostics never expose local settings read or write errors', async (t) => {
  const f = fixture(t);
  const get = chrome.storage.local.get;
  for (const op of ['get', 'set']) {
    const restore = chrome.storage.local[op];
    if (op === 'set') delete f.local.browserEnvironmentId;
    chrome.storage.local[op] = async () => {
      throw Error('PRIVATE_BROWSER_DETAILS');
    };
    const current = await f.boot();
    const state = await f.settled();
    assert.match(state.error, /browser settings/);
    assert(!JSON.stringify(state).includes('PRIVATE_'));
    assert(!current.documentConsent && !current.semanticConsent);
    chrome.storage.local[op] = restore;
  }
  assert.equal(chrome.storage.local.get, get);
  assert.equal(f.connections, 0);
});

test('a confirmed local stop is visible while the first settings read is still pending', async (t) => {
  const f = fixture(t);
  f.allowSave();
  const release = f.blockStartup();
  const lane = await f.boot();
  const stop = f.send('stopAccess');
  let state;
  try {
    state = await Promise.race([stop, new Promise((resolve) => setImmediate(() => resolve(null)))]);
  } finally {
    release();
    await stop;
  }
  assert(
    state?.accessStopped && state.stopping && !state.stopSaveFailed,
    'stop response waited on the old startup read',
  );
  assert.equal(f.local.accessConsentVersion, 0);
  assert(!lane.documentConsent && !lane.semanticConsent);
  const settled = await f.settled();
  assert(settled.accessStopped && !settled.stopSaveFailed);
  assert.equal(f.session.continuity.stopped, true);
  assert.equal(f.connections, 0);
});
