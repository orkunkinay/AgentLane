import test from 'node:test';
import assert from 'node:assert/strict';
import { Lane } from '../extension/lane.js';
import { Continuity } from '../extension/continuity.js';
const origin = 'https://safe.test';
const deferred = () => {
  let resolve;
  const promise = new Promise((r) => {
    resolve = r;
  });
  return { promise, resolve };
};
function fixture() {
  let serial = 0,
    rules = [],
    saved;
  const tabs = new Map(),
    calls = [];
  const window = { id: 7, focused: false, state: 'normal' };
  const api = {
    runtime: { getURL: (p) => 'chrome-extension://fixture/' + p },
    windows: { get: async () => window },
    storage: {
      session: {
        get: async () => structuredClone(saved ?? {}),
        set: async (value) => {
          saved = structuredClone(value);
        },
      },
    },
    declarativeNetRequest: {
      getSessionRules: async () => structuredClone(rules),
      updateSessionRules: async ({ addRules = [], removeRuleIds = [] }) => {
        rules = rules
          .filter((r) => !removeRuleIds.includes(r.id))
          .concat(structuredClone(addRules));
      },
    },
    tabs: {
      create: async () => {
        const tab = { id: ++serial, windowId: 7, active: false };
        tabs.set(tab.id, tab);
        calls.push(['create', tab.id]);
        return tab;
      },
      get: async (id) => {
        if (!tabs.has(id)) throw Error('No fixture tab');
        return tabs.get(id);
      },
      query: async () => [...tabs.values()],
      update: async (id, p) => {
        Object.assign(tabs.get(id), p);
        calls.push(['update', id, p]);
      },
      remove: async (id) => {
        calls.push(['remove', id]);
        tabs.delete(id);
      },
    },
    debugger: {
      attach: async () => {},
      detach: async (target) => {
        calls.push(['detach', target.tabId]);
      },
      getTargets: async () =>
        [...tabs.values()].map((t) => ({ id: 'target-' + t.id, tabId: t.id, type: 'page' })),
      sendCommand: async (target, method, params) => {
        calls.push([method, target.tabId, params]);
        if (method === 'Page.navigate')
          Object.assign(tabs.get(target.tabId), { url: params.url, status: 'complete' });
        if (method === 'Runtime.evaluate') return { result: { value: true } };
        return method === 'Page.captureScreenshot' ? { data: 'cG5n' } : {};
      },
    },
  };
  const lane = new Lane(api);
  lane.captureSettleMs = 0;
  lane.confirmScope = async () => true;
  lane.documentConsent = true;
  lane.semanticConsent = true;
  lane.configure(7, [origin]);
  const run = (session, op, args = {}, extra = {}) => lane.run({ session, op, args, ...extra });
  const open = (session, extra = {}) => run(session, 'open', { url: origin + '/start' }, extra);
  return {
    api,
    lane,
    tabs,
    calls,
    run,
    open,
    get saved() {
      return saved;
    },
    get rules() {
      return rules;
    },
  };
}
const refused = (error) => {
  assert.equal(error.details?.mayHaveExecuted, false);
  return true;
};

test('stop latches synchronously and retires legacy, scoped and staged authority without releasing browser guards', async () => {
  const f = fixture();
  await f.open('legacy', { persistent: true });
  await f.open('scoped', {
    scope: {
      id: 'a'.repeat(64),
      origin,
      urls: [origin + '/start'],
      expiresAt: Date.now() + 60000,
      settingsVersion: f.lane.settingsVersion,
    },
  });
  await f.open('staged', { staged: true });
  const before = new Map([...f.lane.sessions].map(([id, s]) => [id, s.controlEpoch]));
  for (const s of f.lane.sessions.values()) {
    s.frame = 'old-frame';
    s.review = { request: 'private synthetic review' };
    s.authReturn = { url: origin + '/private' };
    s.offered = true;
    s.offerId = 'old-offer';
  }
  const generation = f.lane.generation,
    settings = f.lane.settingsVersion,
    guardCount = f.rules.length;
  const stopped = f.lane.stopAccess();
  assert.equal(f.lane.accessStopped, true);
  assert(f.lane.generation > generation);
  assert.notEqual(f.lane.settingsVersion, settings);
  for (const [id, s] of f.lane.sessions) {
    assert.equal(s.releaseOnly, true);
    assert(s.controlEpoch > before.get(id));
    assert.equal(s.frame, null);
    assert.equal(s.review, undefined);
    assert.equal(s.authReturn, undefined);
    assert(!s.offered);
    assert(!s.offerId);
  }
  await stopped;
  assert(f.rules.length === guardCount && guardCount > 0);
  assert(!f.calls.some(([m]) => ['detach', 'remove'].includes(m)));
  for (const s of f.lane.sessions.values()) assert.equal(s.control, 'HUMAN_CONTROL');
  await f.lane.cancel('legacy');
  assert.equal(f.lane.sessions.has('legacy'), true);
  for (const op of [
    'open',
    'status',
    'screenshot',
    'semantic',
    'click',
    'navigate',
    'adopt',
    'close',
  ])
    await assert.rejects(
      f.run('legacy', op, { url: origin + '/start', frame: 'old-frame', x: 5, y: 5 }),
      refused,
    );
});

test('a late screenshot cannot publish pixels or an input frame after stop', async () => {
  const f = fixture();
  await f.open('a');
  const entered = deferred(),
    release = deferred();
  const command = f.api.debugger.sendCommand;
  f.api.debugger.sendCommand = async (t, m, p) => {
    if (m === 'Page.captureScreenshot') {
      entered.resolve();
      await release.promise;
    }
    return command(t, m, p);
  };
  const capture = f.run('a', 'screenshot');
  const rejected = assert.rejects(capture, refused);
  await entered.promise;
  const stopped = f.lane.stopAccess();
  assert.equal(f.lane.sessions.get('a').frame, null);
  release.resolve();
  await rejected;
  await stopped;
  assert.equal(f.lane.sessions.get('a').frame, null);
  assert.equal(f.lane.sessions.get('a').control, 'HUMAN_CONTROL');
});

test('stop between pointer down and up preserves uncertainty and never compensates input', async () => {
  const f = fixture();
  await f.open('a');
  const shot = await f.run('a', 'screenshot');
  const entered = deferred(),
    release = deferred();
  const command = f.api.debugger.sendCommand;
  f.api.debugger.sendCommand = async (t, m, p) => {
    const result = await command(t, m, p);
    if (m === 'Input.dispatchMouseEvent' && p.type === 'mousePressed') {
      entered.resolve();
      await release.promise;
    }
    return result;
  };
  const input = f.run('a', 'click', { frame: shot.frame, x: 30, y: 30 });
  const rejected = assert.rejects(
    input,
    (e) => e.details?.mayHaveExecuted === true && e.details.retrySafe === false,
  );
  await entered.promise;
  const stopped = f.lane.stopAccess();
  const owner = f.lane.sessions.get('a');
  assert.equal(owner.releaseOnly, true);
  assert.equal(owner.releasePending, true);
  assert.equal(owner.control, 'HANDOFF_PENDING');
  release.resolve();
  await rejected;
  await stopped;
  assert.equal(owner.control, 'HUMAN_CONTROL');
  assert.equal(owner.releasePending, true);
  assert.equal(owner.uncertain, true);
  assert.deepEqual(
    f.calls.filter(([m]) => m === 'Input.dispatchMouseEvent').map(([, , p]) => p.type),
    ['mouseMoved', 'mousePressed'],
  );
  await assert.rejects(f.lane.resume('a'), refused);
  await f.lane.release('a');
  assert.equal(f.lane.sessions.has('a'), false);
  assert.equal(f.tabs.size, 1);
  assert(!f.calls.some(([m]) => m === 'Input.dispatchKeyEvent'));
});

test('queued input from an old observation cannot begin after stop', async () => {
  const f = fixture();
  await f.open('a');
  const shot = await f.run('a', 'screenshot');
  const entered = deferred(),
    release = deferred();
  const command = f.api.debugger.sendCommand;
  f.api.debugger.sendCommand = async (t, m, p) => {
    if (m === 'Page.captureScreenshot') {
      entered.resolve();
      await release.promise;
    }
    return command(t, m, p);
  };
  const capture = f.run('a', 'screenshot');
  const readRejected = assert.rejects(capture, refused);
  await entered.promise;
  const input = f.run('a', 'type', { frame: shot.frame, text: 'synthetic' });
  const inputRejected = assert.rejects(input, refused);
  const stopped = f.lane.stopAccess();
  release.resolve();
  await Promise.all([readRejected, inputRejected, stopped]);
  assert(!f.calls.some(([m]) => m.startsWith('Input.')));
});

test('pending tab creation cannot navigate after stop and a moved new target survives', async () => {
  const f = fixture();
  const created = deferred(),
    release = deferred();
  const create = f.api.tabs.create;
  f.api.tabs.create = async (...args) => {
    const tab = await create(...args);
    created.resolve(tab);
    await release.promise;
    return tab;
  };
  const opening = f.open('late');
  const rejected = assert.rejects(opening);
  const tab = await created.promise;
  await f.lane.stopAccess();
  tab.windowId = 99;
  release.resolve();
  await rejected;
  assert.equal(f.tabs.has(tab.id), true);
  assert(!f.calls.some(([m]) => m === 'Page.navigate'));
  assert(!f.calls.some(([m, id]) => m === 'remove' && id === tab.id));
});

test('stale offers, handback and access changes cannot revive a stopped owner', async () => {
  const f = fixture();
  await f.open('prepared', { staged: true });
  await f.lane.offer('prepared');
  const owner = f.lane.sessions.get('prepared'),
    expected = { surfaceId: owner.surfaceId, controlEpoch: owner.controlEpoch };
  const offer = owner.offerId;
  await f.lane.stopAccess();
  await assert.rejects(f.lane.offer('prepared', origin, expected), refused);
  await assert.rejects(f.lane.resume('prepared', expected), refused);
  assert.throws(() => f.lane.setAccess('prepared', 'interact'), refused);
  await assert.rejects(f.run('other', 'adopt', { offerId: offer, url: origin }), refused);
  assert.equal(owner.control, 'HUMAN_CONTROL');
  assert.equal(owner.releaseOnly, true);
});

test('stopped targets keep browser safety interception until explicit human release', async () => {
  const f = fixture();
  await f.open('a');
  const owner = f.lane.sessions.get('a');
  await f.lane.stopAccess();
  await f.lane.safety.event({ tabId: owner.tabId }, 'Fetch.authRequired', {
    requestId: 'challenge',
  });
  assert(
    f.calls.some(
      ([m, , p]) =>
        m === 'Fetch.continueWithAuth' && p.authChallengeResponse.response === 'CancelAuth',
    ),
  );
  await f.lane.safety.event({ tabId: owner.tabId }, 'Fetch.requestPaused', {
    requestId: 'forbidden',
    resourceType: 'Document',
    request: { url: 'https://forbidden.test/' },
  });
  assert(f.calls.some(([m, , p]) => m === 'Fetch.failRequest' && p.requestId === 'forbidden'));
  assert(f.rules.length > 0);
  assert.equal(owner.control, 'HUMAN_CONTROL');
  await f.lane.release('a');
  assert.equal(f.rules.length, 0);
  assert(f.tabs.has(owner.tabId));
});

for (const persistent of [false, true]) {
  test(`early takeover retains only a release record after worker loss (persistent=${persistent})`, async () => {
    const f = fixture();
    const continuity = new Continuity(f.lane, f.api, 'fixture');
    f.lane.checkpoint = () => continuity.save();
    const preparing = deferred();
    const proceed = deferred();
    const prepare = f.lane.prepareTarget.bind(f.lane);
    f.lane.prepareTarget = async (s) => {
      preparing.resolve();
      await proceed.promise;
      return prepare(s);
    };
    const opening = f.open('a', { persistent }).catch((error) => error);
    await preparing.promise;
    const owner = f.lane.sessions.get('a');
    const takeover = f.lane.pause('a');
    proceed.resolve();
    const error = await opening;
    assert.equal((await takeover).control, 'HUMAN_CONTROL');
    assert.equal(error.details.code, 'HUMAN_CONTROL');
    assert.equal(error.details.mayHaveExecuted, false);
    assert(!f.calls.some(([method]) => method === 'Page.navigate' || method === 'remove'));
    assert(f.rules.length);
    const replacement = new Lane(f.api);
    const recovery = await new Continuity(replacement, f.api, 'fixture').restore();
    assert.equal(recovery.restored, 1);
    const held = replacement.sessions.get('a');
    assert.equal(held.surfaceId, owner.surfaceId);
    assert(held.releaseOnly && !held.uncertain);
    assert.equal(held.control, 'HUMAN_CONTROL');
    assert.match(error.details.recovery, /Release tab to me/);
    assert.match(error.message, /Release tab to me/);
    assert.doesNotMatch(error.message, /handback is required/);
    assert.equal(error.details.message, error.message);
    await assert.rejects(replacement.resume('a'), /held for human release/);
    await replacement.release('a');
    assert.equal(f.rules.length, 0);
    assert(f.tabs.has(owner.tabId));
  });
}

test('continuity retains exact release-only targets including ephemeral owners without private authority', async () => {
  const f = fixture();
  await f.open('persistent', { persistent: true });
  await f.open('ephemeral');
  await f.open('moved');
  const marker = 'PRIVATE-SYNTHETIC-STOP-CONTENT';
  for (const s of f.lane.sessions.values()) {
    s.frame = marker;
    s.review = { value: marker };
    s.authReturn = { url: origin + '/' + marker };
    s.scope = { objective: marker };
  }
  f.lane.sessions.get('ephemeral').releasePending = true;
  const moved = f.lane.sessions.get('moved');
  f.tabs.get(moved.tabId).windowId = 99;
  await f.lane.stopAccess();
  const continuity = new Continuity(f.lane, f.api, 'fixture');
  await continuity.save();
  assert.equal(f.saved.continuity.owners.length, 3);
  assert(!JSON.stringify(f.saved).includes(marker));
  for (const s of f.saved.continuity.owners) {
    assert.equal(s.releaseOnly, true);
    for (const key of ['frame', 'review', 'scope', 'authReturn', 'scopedShot'])
      assert(!Object.hasOwn(s, key));
  }
  const restored = new Lane(f.api);
  const receipt = await new Continuity(restored, f.api, 'fixture').restore();
  assert.equal(receipt.restored, 2);
  for (const [id, s] of restored.sessions) {
    assert.equal(s.releaseOnly, true);
    assert.equal(s.control, 'HUMAN_CONTROL');
    assert.equal(s.frame, null);
    assert(!s.persistent);
    assert(!s.scope);
    assert(!s.review);
    assert(!s.authReturn);
    await assert.rejects(restored.resume(id), refused);
    await assert.rejects(restored.run({ session: id, op: 'screenshot' }), refused);
  }
  assert.equal(restored.sessions.get('ephemeral').releasePending, true);
  assert.equal(restored.sessions.has('moved'), false);
  assert(f.tabs.has(moved.tabId));
  await restored.release('ephemeral');
  assert.equal(restored.sessions.has('ephemeral'), false);
});

test('release-only continuity cannot adopt a replaced or unguarded target by persisted tab ID', async () => {
  const f = fixture();
  for (const id of ['exact', 'replaced', 'unguarded']) await f.open(id);
  await f.lane.stopAccess();
  await new Continuity(f.lane, f.api, 'fixture').save();
  const replaced = f.lane.sessions.get('replaced'),
    unguarded = f.lane.sessions.get('unguarded');
  const targets = f.api.debugger.getTargets;
  f.api.debugger.getTargets = async () =>
    (await targets()).map((t) =>
      t.tabId === replaced.tabId ? { ...t, id: 'replacement-target' } : t,
    );
  await f.api.declarativeNetRequest.updateSessionRules({
    removeRuleIds: f.rules
      .filter(
        (r) => r.condition.tabIds?.includes(unguarded.tabId) && r.action.type === 'modifyHeaders',
      )
      .map((r) => r.id),
  });
  const restored = new Lane(f.api);
  const result = await new Continuity(restored, f.api, 'fixture').restore();
  assert.equal(result.restored, 1);
  assert.deepEqual([...restored.sessions.keys()], ['exact']);
  assert.equal(restored.sessions.get('exact').releaseOnly, true);
  assert.equal(f.tabs.size, 3);
  assert(!f.calls.some(([m]) => m === 'remove'));
});

for (const change of [
  'missing block',
  'missing allow',
  'broader destination',
  'partial resources',
  'missing header',
  'changed priority',
  'additional allow',
  'restricted condition',
]) {
  test('retained policy with ' + change + ' permits only human cleanup', async () => {
    const f = fixture();
    await f.open('damaged', { persistent: true });
    await f.open('intact', { persistent: true });
    const first = f.lane.sessions.get('damaged').tabId;
    const second = f.lane.sessions.get('intact').tabId;
    await new Continuity(f.lane, f.api, 'fixture').save();
    const rule = (type) =>
      f.rules.find((r) => r.condition.tabIds.includes(first) && r.action.type === type);
    const block = rule('block'),
      allow = rule('allow'),
      headers = rule('modifyHeaders');
    if (change === 'missing block') f.rules.splice(f.rules.indexOf(block), 1);
    if (change === 'missing allow') f.rules.splice(f.rules.indexOf(allow), 1);
    if (change === 'broader destination') allow.condition.regexFilter = '^https?://';
    if (change === 'partial resources') block.condition.resourceTypes = ['sub_frame'];
    if (change === 'missing header') headers.action.responseHeaders.pop();
    if (change === 'changed priority') allow.priority = 4;
    if (change === 'additional allow')
      f.rules.push({
        ...allow,
        id: 101,
        priority: 4,
        condition: { ...allow.condition, regexFilter: '^https?://' },
      });
    if (change === 'restricted condition') block.condition.requestDomains = ['fixture.test'];
    // Chrome chooses key and rule order. Neither establishes identity.
    f.rules.reverse();
    const peerRules = structuredClone(f.rules.filter((r) => r.condition.tabIds.includes(second)));
    const next = new Lane(f.api);
    const recovery = await new Continuity(next, f.api, 'fixture').restore();
    assert.equal(recovery.restored, 2);
    const owner = next.sessions.get('damaged');
    assert.equal(owner.control, 'HUMAN_CONTROL');
    assert.equal(owner.releaseOnly, true);
    assert.equal(owner.uncertain, true);
    assert(!next.accessStopped);
    assert(!next.sessions.get('intact').releaseOnly);
    await assert.rejects(next.resume('damaged'), refused);
    await assert.rejects(next.offer('damaged', origin), refused);
    assert.deepEqual(await next.release('damaged'), { released: true });
    assert(f.tabs.has(first));
    assert.deepEqual(f.rules, peerRules);
  });
}

test('64 missing first tab replies consume one recovery deadline, with no partial owners', async (t) => {
  const f = fixture();
  const names = Array.from({ length: 64 }, (_, i) => 'owner-' + i);
  for (const name of names) await f.open(name, { persistent: true });
  await new Continuity(f.lane, f.api, 'fixture').save();
  const next = new Lane(f.api);
  const get = f.api.tabs.get;
  const seen = new Set();
  const missing = deferred();
  let reads = 0;
  f.api.tabs.get = async (id) => {
    reads++;
    if (seen.has(id)) return get(id);
    seen.add(id);
    await missing.promise;
    return { id, windowId: 99 };
  };
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let result;
  const restore = new Continuity(next, f.api, 'fixture').restore().then((r) => (result = r));
  let deadlines = 0;
  await new Promise((resolve) => setImmediate(resolve));
  while (!result && deadlines < names.length) {
    assert.equal(next.sessions.size, 0);
    t.mock.timers.tick(next.commandTimeoutMs);
    deadlines++;
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.equal(result?.restored, names.length);
  await restore;
  missing.resolve();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual([...next.sessions.keys()], names);
  for (const owner of next.sessions.values()) {
    assert.equal(owner.control, 'HUMAN_CONTROL');
    assert(owner.suspended && !owner.releaseOnly);
  }
  assert.equal(reads, 2 * names.length);
  assert.equal(deadlines, 1);
});

test('an unexpected shared rule cannot be removed during a single-tab release', async () => {
  const f = fixture();
  await f.open('a', { persistent: true });
  await f.open('b', { persistent: true });
  await new Continuity(f.lane, f.api, 'fixture').save();
  const block = f.rules.find((rule) => rule.action.type === 'block');
  block.condition = { ...block.condition, tabIds: [1, 2] };
  const before = structuredClone(f.rules);
  const next = new Lane(f.api);
  await new Continuity(next, f.api, 'fixture').restore();
  assert(next.sessions.get('a').releaseOnly);
  assert(next.sessions.get('b').releaseOnly);
  await assert.rejects(next.release('a'), /Retry releasing/);
  assert(next.sessions.get('a').releaseFailed);
  assert.deepEqual(f.rules, before);
  assert.equal(f.tabs.size, 2);
});

test('retained policy tolerates browser field order, rule ID and resource type order', async () => {
  for (const mode of ['selected', 'any']) {
    const f = fixture();
    if (mode === 'any') f.lane.configure(7, [], 'any');
    await f.open('a', { persistent: true });
    await new Continuity(f.lane, f.api, 'fixture').save();
    const rules = f.rules
      .map((rule) => ({
        action: rule.action,
        condition: {
          ...rule.condition,
          resourceTypes: [...rule.condition.resourceTypes].reverse(),
        },
        id: rule.id + 12,
        priority: rule.priority,
      }))
      .reverse();
    f.api.declarativeNetRequest.getSessionRules = async () => structuredClone(rules);
    const next = new Lane(f.api);
    await new Continuity(next, f.api, 'fixture').restore();
    const owner = next.sessions.get('a');
    assert.equal(owner.control, 'HUMAN_CONTROL');
    assert(!owner.releaseOnly);
    assert.equal(owner.recoveryLevel, 'EXACT_TARGET_REQUIRES_HANDBACK');
  }
});

for (const failure of ['initial record', 'debugger', 'browser rules', 'final record']) {
  test('retry release after failed ' + failure + ' retains a human-only handle', async () => {
    const f = fixture();
    await f.open('held');
    await f.open('peer');
    await f.lane.pause('held');
    const owner = f.lane.sessions.get('held');
    const peer = f.lane.sessions.get('peer');
    const peerRules = () => f.rules.filter((r) => r.condition.tabIds?.includes(peer.tabId));
    const originals = peerRules();
    assert(originals.length);
    const save = new Continuity(f.lane, f.api, 'fixture');
    let checkpoints = 0,
      fail = true;
    f.lane.checkpoint = async () => {
      checkpoints++;
      if (
        fail &&
        ((failure === 'initial record' && checkpoints === 1) ||
          (failure === 'final record' && checkpoints === 2))
      )
        throw Error('Synthetic failure');
      await save.save();
    };
    const detach = f.api.debugger.detach;
    f.api.debugger.detach = async (t) => {
      if (fail && failure === 'debugger') throw Error('Controlled debugger failure');
      await detach(t);
    };
    const update = f.api.declarativeNetRequest.updateSessionRules;
    f.api.declarativeNetRequest.updateSessionRules = async (r) => {
      if (fail && failure === 'browser rules') throw Error('Controlled rule failure');
      await update(r);
    };
    await assert.rejects(f.lane.release('held'), /Retry releasing/);
    const held = f.lane.sessions.get('held');
    assert(held.releaseOnly && held.releaseFailed && !held.releasing);
    assert.equal(held.tabId, owner.tabId);
    assert.notEqual(held, owner);
    await assert.rejects(f.lane.resume('held'), refused);
    await assert.rejects(f.lane.offer('held', origin), refused);
    await assert.rejects(f.run('held', 'screenshot'), refused);
    assert.equal(f.lane.accessStopped, false);
    assert.equal(f.lane.sessions.get('peer'), peer);
    assert.deepEqual(peerRules(), originals);
    if (failure === 'debugger') {
      const next = new Lane(f.api);
      await new Continuity(next, f.api, 'fixture').restore();
      assert(!next.accessStopped);
      assert(next.sessions.get('held').releaseOnly);
      await assert.rejects(next.resume('held'), refused);
    }
    fail = false;
    assert.deepEqual(await f.lane.release('held'), { released: true });
    assert(!f.lane.sessions.has('held'));
    assert.equal(f.tabs.size, 2);
    assert.deepEqual(f.rules, originals);
    assert.equal(f.calls.filter(([m]) => m === 'detach').length, 1);
    assert.equal(f.saved.continuity.owners.length, 0);
  });
}
function holdRuleUpdate(f, phase) {
  const api = f.api.declarativeNetRequest;
  const update = api.updateSessionRules;
  const started = deferred();
  const late = Promise.withResolvers();
  const writes = [];
  api.updateSessionRules = async (changes) => {
    writes.push(changes);
    if (writes.length !== 1) return update(changes);
    if (phase === 'applied') await update(changes);
    started.resolve();
    await late.promise;
    if (phase === 'pending') await update(changes);
  };
  return { started: started.promise, late, writes };
}

async function passRuleDeadline(t, f) {
  t.mock.timers.tick(f.lane.commandTimeoutMs);
  await new Promise((done) => setImmediate(done));
  assert.equal(f.lane.queued, 0, 'Missing rule change reply blocked a different owner');
}

for (const operation of ['install', 'release']) {
  for (const phase of ['applied', 'pending']) {
    test('missing rule write reply during ' + operation + ' with change ' + phase, async (t) => {
      const f = fixture();
      if (operation === 'release') {
        await f.open('a');
        await f.lane.pause('a');
      }
      const { started, late, writes } = holdRuleUpdate(f, phase);
      t.mock.timers.enable({ apis: ['setTimeout'] });
      const slow = operation === 'install' ? f.open('a') : f.lane.release('a');
      await started;
      const results = Promise.allSettled([slow, f.open('peer')]);
      await passRuleDeadline(t, f);
      const [first, peer] = await results;
      assert(peer.value.opened);
      assert.equal(writes.length, 2);
      const reserved = writes[0].removeRuleIds ?? writes[0].addRules.map((rule) => rule.id);
      const peerRules = f.rules.filter((rule) => rule.condition.tabIds.includes(2));
      assert.equal(peerRules.length, 3);
      assert(!peerRules.some((rule) => reserved.includes(rule.id)));
      if (phase === 'applied') {
        assert(operation === 'install' ? first.value.opened : first.value.released);
      } else {
        assert.equal(first.status, 'rejected');
        if (operation === 'install') {
          assert.equal(first.reason.details.code, 'BROWSER_RULE_UPDATE_TIMEOUT');
          assert(first.reason.details.humanActionRequired);
          assert(!first.reason.details.retrySafe && !first.reason.details.mayHaveExecuted);
          assert(!f.calls.some(([method, id]) => method === 'Page.navigate' && id === 1));
        }
        assert(f.lane.sessions.get('a').releaseOnly);
        await assert.rejects(f.lane.release('a'), /Retry releasing/);
        assert.equal(writes.length, 2);
      }
      const count = f.calls.length;
      late.resolve();
      await new Promise((done) => setImmediate(done));
      assert.equal(f.calls.length, count);
      if (phase === 'pending') assert((await f.lane.release('a')).released);
      if (operation === 'install' && phase === 'applied') {
        assert.equal(f.rules.length, 6);
        await f.lane.pause('a');
        await f.lane.release('a');
      }
      assert(f.tabs.has(1));
      assert.deepEqual(f.rules, peerRules);
      assert.equal(writes.length, operation === 'install' ? 3 : 2);
    });
  }
}

for (const mismatch of ['ID', 'target', 'policy'])
  test(
    'missing rule write reply rejects a mismatched ' + mismatch + ' before navigation',
    async (t) => {
      const f = fixture();
      const { started, late, writes } = holdRuleUpdate(f, 'applied');
      t.mock.timers.enable({ apis: ['setTimeout'] });
      const result = f.open('a').catch((error) => error.details);
      await started;
      if (mismatch === 'ID') f.rules[1].id = 89;
      else if (mismatch === 'target') f.rules[1].condition.tabIds = [89];
      else f.rules[1].condition.regexFilter = '^https://other.invalid/';
      await passRuleDeadline(t, f);
      assert.equal((await result).code, 'BROWSER_RULE_UPDATE_TIMEOUT');
      assert(!f.calls.some(([method]) => method === 'Page.navigate'));
      assert.equal(writes.length, 1);
      late.resolve();
      await new Promise((done) => setImmediate(done));
      await f.lane.release('a');
      assert.deepEqual(
        f.rules.map((r) => r.condition.tabIds),
        mismatch === 'target' ? [[89]] : [],
      );
    },
  );

test('missing rule write reply keeps the tab held when the verification read fails', async (t) => {
  const f = fixture();
  const { started, late, writes } = holdRuleUpdate(f, 'applied');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const opening = assert.rejects(
    f.open('a'),
    (e) => e.details.code === 'BROWSER_RULE_UPDATE_TIMEOUT',
  );
  await started;
  const api = f.api.declarativeNetRequest;
  const list = api.getSessionRules;
  api.getSessionRules = async () => {
    api.getSessionRules = list;
    throw Error('No verification evidence');
  };
  await passRuleDeadline(t, f);
  await opening;
  assert(f.lane.sessions.get('a').releaseOnly);
  assert(!f.calls.some(([op]) => op === 'Page.navigate'));
  assert(f.lane.safety.hasDocumentPolicy(1, f.rules));
  // Explicit release can confirm the installation by reading the full
  // policy even if its own original acknowledgement never returned.
  assert((await f.lane.release('a')).released);
  assert.equal(f.rules.length, 0);
  const peer = await f.open('peer');
  assert(peer.opened);
  late.resolve();
  await new Promise((done) => setImmediate(done));
  assert.equal(writes.length, 3);
  assert(f.lane.safety.hasDocumentPolicy(2, f.rules));
});

test('missing rule write reply arriving during a release read disqualifies the older snapshot', async (t) => {
  const f = fixture();
  const { started, late, writes } = holdRuleUpdate(f, 'pending');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const opening = assert.rejects(f.open('a'));
  await started;
  await passRuleDeadline(t, f);
  await opening;
  const lookup = holdRuleList(f);
  const release = f.lane.release('a');
  await lookup.started;
  late.resolve();
  await new Promise((done) => setImmediate(done));
  assert.equal(f.rules.length, 3);
  lookup.finish();
  assert((await release).released);
  assert.equal(writes.length, 2);
  assert.equal(f.rules.length, 0);
  assert(f.tabs.has(1));
});

test('missing rule write reply permits one fresh cleanup after a late refusal on a moved tab', async (t) => {
  const f = fixture();
  await f.open('a');
  await f.open('b');
  const { started, late, writes } = holdRuleUpdate(f, 'pending');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  f.tabs.get(1).windowId = 99;
  assert(f.lane.tabDetached(1));
  await started;
  await passRuleDeadline(t, f);
  await f.lane.safety.rulesTail;
  assert.equal(writes.length, 1);
  // The rule IDs can have changed. Never repeat the old removal list.
  f.rules[1].id = 90;
  late.reject(Error('Chrome refused the first cleanup'));
  await new Promise((done) => setImmediate(done));
  await f.lane.safety.rulesTail;
  assert.equal(writes.length, 2);
  assert.deepEqual(writes[1].removeRuleIds, [1, 90, 3]);
  assert(f.lane.safety.hasDocumentPolicy(2, f.rules));
  assert.equal(f.rules.length, 3);
  assert.equal(f.tabs.get(1).windowId, 99);
});

test('missing rule write reply leaves no automatic retry loop after a second late refusal', async (t) => {
  const f = fixture();
  await f.open('a');
  const previous = holdRuleUpdate(f, 'pending');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  assert(f.lane.tabDetached(1));
  await previous.started;
  await passRuleDeadline(t, f);
  const final = holdRuleUpdate(f, 'pending');
  previous.late.reject(Error('First refusal'));
  await new Promise((done) => setImmediate(done));
  assert.equal(final.writes.length, 1);
  await passRuleDeadline(t, f);
  final.late.reject(Error('Final refusal'));
  await new Promise((done) => setImmediate(done));
  await f.lane.safety.rulesTail;
  assert.equal(final.writes.length, 1);
  assert.equal(f.rules.length, 3);
  assert(!f.lane.sessions.has('a'));
});

test('missing rule write reply keeps a moved target retired when the original change arrives', async (t) => {
  const f = fixture();
  const { started, late } = holdRuleUpdate(f, 'pending');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const slow = assert.rejects(f.open('a'));
  await started;
  f.tabs.get(1).windowId = 99;
  assert(f.lane.tabDetached(1));
  const peer = f.open('b');
  await passRuleDeadline(t, f);
  await slow;
  assert((await peer).opened);
  late.resolve();
  await new Promise((done) => setImmediate(done));
  await f.lane.safety.rulesTail;
  assert.equal(f.tabs.get(1).windowId, 99);
  assert.deepEqual(
    f.rules.map((rule) => rule.condition.tabIds),
    [[2], [2], [2]],
  );
  assert(!f.calls.some(([method, id]) => method === 'Page.navigate' && id === 1));
});

test('missing rule write reply cannot strip another tab’s guards across two worker restarts', async (t) => {
  const f = fixture();
  const original = new Continuity(f.lane, f.api, 'fixture');
  f.lane.checkpoint = () => original.save();
  await f.open('a', { persistent: true });
  await f.lane.pause('a');
  const { started, late } = holdRuleUpdate(f, 'pending');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const release = assert.rejects(f.lane.release('a'), /Retry releasing/);
  await started;
  await passRuleDeadline(t, f);
  await release;
  const restart = async () => {
    const lane = new Lane(f.api);
    const continuity = new Continuity(lane, f.api, 'fixture');
    await continuity.restore();
    lane.checkpoint = () => continuity.save();
    return lane;
  };
  const next = await restart();
  assert(next.sessions.get('a').releaseOnly);
  await next.release('a');
  assert.equal(f.rules.length, 0);
  const final = await restart();
  const peer = await final.run({ session: 'b', op: 'open', args: { url: origin + '/peer' } });
  assert(peer.opened);
  assert(final.safety.hasDocumentPolicy(2, f.rules));
  late.resolve();
  await new Promise((done) => setImmediate(done));
  assert(
    final.safety.hasDocumentPolicy(2, f.rules),
    'A late removal stripped the replacement rules',
  );
});

test('missing rule write reply protection carries live IDs from older checkpoints after the final release', async () => {
  const f = fixture();
  await f.open('a', { persistent: true });
  await new Continuity(f.lane, f.api, 'fixture').save();
  delete f.saved.continuity.ruleIdLimit;
  for (const rule of f.rules) rule.id += 47;
  const lane = new Lane(f.api);
  const continuity = new Continuity(lane, f.api, 'fixture');
  await continuity.restore();
  assert.equal(lane.sessions.get('a').control, 'HUMAN_CONTROL');
  lane.checkpoint = () => continuity.save();
  await lane.release('a');
  assert.equal(f.rules.length, 0);
  lane.windowRemoved(7);
  await lane.checkpoint();
  assert.equal(f.saved.continuity.ruleIdLimit, 50);
  const after = new Lane(f.api);
  await new Continuity(after, f.api, 'fixture').restore();
  assert.equal(after.sessions.size, 0);
  after.configure(8, [origin]);
  await after.safety.installRules(15);
  assert.deepEqual(
    f.rules.map((rule) => rule.id),
    [51, 52, 53],
  );
});

test('missing rule write reply backlog stops new installs without blocking existing releases', async () => {
  const f = fixture();
  await f.open('a');
  await f.lane.pause('a');
  const api = f.api.declarativeNetRequest;
  const update = api.updateSessionRules;
  const blocked = deferred();
  let attempts = 0;
  api.updateSessionRules = (changes) => {
    if (!changes.addRules) return update(changes);
    attempts++;
    return blocked.promise;
  };
  const wait = f.lane.browserChangeReply.bind(f.lane);
  f.lane.browserChangeReply = (request, timeout) =>
    request === blocked.promise ? Promise.reject(timeout()) : wait(request, timeout);
  for (let id = 2; id <= 65; id++) {
    await assert.rejects(
      f.lane.safety.installRules(id),
      (e) => e.details.code === 'BROWSER_RULE_UPDATE_TIMEOUT',
    );
  }
  await assert.rejects(
    f.lane.safety.installRules(66),
    (e) => e.details.code === 'QUEUE_FULL' && !e.details.mayHaveExecuted && !e.details.retrySafe,
  );
  assert.equal(attempts, 64);
  assert((await f.lane.release('a')).released);
  assert.equal(f.rules.length, 0);
});

test('missing rule write reply protection rejects malformed or exhausted counters and allows human release', async () => {
  for (const limit of [-1, 1.5, null, '3', 0x7ffffffe, 0x80000000]) {
    const f = fixture();
    await f.open('a', { persistent: true });
    await new Continuity(f.lane, f.api, 'fixture').save();
    f.saved.continuity.ruleIdLimit = limit;
    const next = new Lane(f.api);
    await new Continuity(next, f.api, 'fixture').restore();
    await assert.rejects(
      next.safety.installRules(3),
      (error) => error.details.code === 'BROWSER_RULE_CAPACITY',
    );
    assert(next.safety.hasDocumentPolicy(1, f.rules));
    await next.release('a');
    assert.equal(f.rules.length, 0);
  }
});

function holdRuleList(f) {
  const api = f.api.declarativeNetRequest;
  const list = api.getSessionRules;
  const change = api.updateSessionRules;
  const started = deferred(),
    late = deferred();
  const updates = [];
  api.getSessionRules = async () => {
    api.getSessionRules = list;
    const rules = await list();
    started.resolve();
    await late.promise;
    return rules;
  };
  api.updateSessionRules = (changes) => {
    updates.push(changes);
    return change(changes);
  };
  return { started: started.promise, finish: late.resolve, updates };
}

for (const phase of ['open', 'release', 'retire']) {
  test(
    'a missing rule list during ' + phase + ' cannot block a peer or supply late evidence',
    async (t) => {
      const f = fixture();
      if (phase !== 'open') await f.open('a');
      if (phase === 'release') await f.lane.pause('a');
      const { started, finish, updates } = holdRuleList(f);
      t.mock.timers.enable({ apis: ['setTimeout'] });
      const operation =
        phase === 'open'
          ? f.open('a')
          : phase === 'release'
            ? f.lane.release('a')
            : f.lane.tabDetached(1);
      await started;
      const result = Promise.allSettled([operation, f.open('b')]);
      t.mock.timers.tick(f.lane.commandTimeoutMs);
      await new Promise((resolve) => setImmediate(resolve));
      assert.equal(f.lane.queued, 0, 'Missing rule list blocked the independent client');
      const [first, peer] = await result;
      assert(peer.value.opened);
      if (phase === 'open') {
        assert.equal(first.reason.details.code, 'BROWSER_RULES_UNAVAILABLE');
        assert(!first.reason.details.mayHaveExecuted && !first.reason.details.retrySafe);
        assert(!f.tabs.has(1));
        assert.equal(updates.length, 1);
      } else if (phase === 'release') {
        assert.match(first.reason.message, /Retry releasing/);
        assert(f.lane.sessions.get('a').releaseFailed);
        assert.equal(f.rules.length, 6);
        await f.lane.release('a');
        assert(f.tabs.has(1));
      } else {
        assert.equal(first.value, true);
        assert(f.tabs.has(1));
      }
      const before = f.rules;
      const count = updates.length;
      finish();
      await new Promise((resolve) => setImmediate(resolve));
      assert.equal(updates.length, count);
      assert.deepEqual(f.rules, before);
      assert.deepEqual(
        before.map((r) => r.condition.tabIds),
        [[2], [2], [2]],
      );
    },
  );
}

for (const signal of ['event', 'lookup', 'return']) {
  test(
    'a rule list arriving after movement never installs on the displaced tab via ' + signal,
    async () => {
      const f = fixture();
      const { started, finish, updates } = holdRuleList(f);
      const slow = f.open('a');
      await started;
      f.tabs.get(1).windowId = 99;
      if (signal !== 'lookup') assert(f.lane.tabDetached(1));
      if (signal === 'return') f.tabs.get(1).windowId = 7;
      let unownedReads = 0;
      const get = f.api.tabs.get;
      f.api.tabs.get = (id) => {
        if (!f.lane.ownsTab(id)) unownedReads++;
        return get(id);
      };
      finish();
      await assert.rejects(slow);
      await f.lane.safety.rulesTail;
      assert.deepEqual(updates, []);
      assert.equal(unownedReads, 0);
      assert(f.tabs.has(1));
      assert(!f.lane.sessions.has('a'));
      assert.equal(f.rules.length, 0);
    },
  );
}

for (const change of [
  'draft',
  'pending page',
  'selected',
  'selection seen once',
  'selection event',
  'takeover',
  'focus',
]) {
  test('a delayed rule list cannot prepare an interrupted tab after ' + change, async () => {
    const f = fixture();
    const { started, finish, updates } = holdRuleList(f);
    const attachments = [];
    f.api.debugger.attach = async ({ tabId }) => attachments.push(tabId);
    const opening = assert.rejects(f.open('a'), (error) => {
      assert.match(error.message, /Release tab to me/);
      assert(error.details.humanActionRequired && !error.details.retrySafe);
      return refused(error);
    });
    await started;
    const tab = f.tabs.get(1);
    const pause = change === 'takeover' ? f.lane.pause('a') : undefined;
    if (change === 'draft') tab.url = origin + '/draft';
    if (change === 'pending page') tab.pendingUrl = origin + '/draft';
    if (change === 'selected') tab.active = true;
    if (change === 'selection seen once') {
      const get = f.api.tabs.get;
      f.api.tabs.get = async (id) => {
        f.api.tabs.get = get;
        return { ...(await get(id)), active: true };
      };
    }
    if (change === 'selection event') f.lane.tabActivated(1, 7);
    if (change === 'focus') f.lane.focusChanged(7);
    finish();
    await opening;
    if (pause) assert.equal((await pause).control, 'HUMAN_CONTROL');
    assert.equal(f.tabs.get(1), tab);
    assert.equal(f.lane.sessions.get('a').control, 'HUMAN_CONTROL');
    assert.deepEqual(
      {
        rules: updates.flatMap(({ addRules }) => addRules ?? []).length,
        attachments: attachments.length,
        edits: f.calls.filter(([op]) =>
          ['update', 'Page.navigate', 'remove', 'Emulation.setDeviceMetricsOverride'].includes(op),
        ).length,
      },
      { rules: 0, attachments: 0, edits: 0 },
    );
    assert((await f.lane.release('a')).released);
    assert.equal(f.tabs.get(1), tab);
  });
}

for (const attached of [true, false, undefined]) {
  test(
    'missing release acknowledgement checks debugger attachment reported as ' + attached,
    async (t) => {
      const f = fixture();
      await f.open('held');
      await f.lane.pause('held');
      const before = f.lane.sessions.get('held');
      const requested = deferred();
      const late = deferred();
      const detach = f.api.debugger.detach;
      const targets = f.api.debugger.getTargets;
      let attempts = 0;
      f.api.debugger.detach = async (target) => {
        attempts++;
        if (attempts > 1) return detach(target);
        requested.resolve();
        return late.promise;
      };
      f.api.debugger.getTargets = async () =>
        (await targets()).map((target) => ({ ...target, attached }));
      t.mock.timers.enable({ apis: ['setTimeout'] });
      let result;
      const release = f.lane.release('held').then(
        (r) => (result = r),
        (e) => (result = e),
      );
      await requested.promise;
      t.mock.timers.tick(f.lane.commandTimeoutMs);
      await new Promise((resolve) => setImmediate(resolve));
      assert(result, 'A missing detach reply blocked release indefinitely');
      await release;
      assert.equal(attempts, 1);
      if (attached === false) assert.equal(result.released, true);
      else {
        assert.match(result.message, /Retry releasing/);
        const held = f.lane.sessions.get('held');
        assert(held.releaseOnly && held.releaseFailed && !held.releasing);
        assert.equal(held.surfaceId, before.surfaceId);
        assert.equal(f.rules.length, 3);
        await assert.rejects(f.lane.resume('held'), refused);
        assert((await f.lane.release('held')).released);
      }
      assert.equal(f.rules.length, 0);
      const replacement = await f.open('held');
      late.resolve();
      await new Promise((resolve) => setImmediate(resolve));
      assert.equal(f.lane.sessions.get('held').surfaceId, replacement.id);
      assert.equal(f.rules.length, 3);
      assert(f.tabs.has(before.tabId));
      assert.equal(attempts, attached === false ? 1 : 2);
    },
  );
}

test('stalled detach during failed opening retains the tab and lets another owner open', async (t) => {
  const f = fixture();
  const requested = deferred();
  const late = deferred();
  const prepare = f.lane.prepareTarget.bind(f.lane);
  f.lane.prepareTarget = async (owner) => {
    if (owner.session === 'slow') throw Error('Initial preparation failed');
    await prepare(owner);
  };
  const detach = f.api.debugger.detach;
  f.api.debugger.detach = async () => {
    requested.resolve();
    await late.promise;
  };
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const failed = f.open('slow');
  await requested.promise;
  const replies = Promise.allSettled([failed, f.open('peer')]);
  t.mock.timers.tick(f.lane.commandTimeoutMs);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(f.lane.queued, 0, 'A stalled debugger blocks the staging queue');
  const [slow, peer] = await replies;
  assert(peer.value.opened);
  assert.equal(slow.reason.details.humanActionRequired, true);
  assert.match(slow.reason.details.recovery, /Release tab to me/);
  const held = f.lane.sessions.get('slow');
  assert(held.releaseOnly && held.control === 'HUMAN_CONTROL');
  assert.equal(f.rules.length, 6);
  late.resolve();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(f.lane.sessions.get('slow'), held);
  assert(!f.calls.some(([method]) => method === 'remove'));
  f.api.debugger.detach = detach;
  assert((await f.lane.release('slow')).released);
  assert.equal(f.lane.sessions.get('peer').surfaceId, peer.value.id);
  assert.equal(f.rules.length, 3);
  assert(f.tabs.has(held.tabId));
});

test('a retired debugger with an unanswered detach is never detached a second time', async (t) => {
  const f = fixture();
  const late = deferred();
  let attempts = 0;
  f.api.debugger.detach = async () => {
    attempts++;
    await late.promise;
  };
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let finished = false;
  const retired = f.lane.retireDebugger(7).then(() => {
    finished = true;
  });
  t.mock.timers.tick(f.lane.commandTimeoutMs);
  await new Promise((resolve) => setImmediate(resolve));
  assert(finished, 'A missing detach reply blocked retirement');
  await retired;
  late.resolve();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(attempts, 1);
});

test('failed setup never requests a detach before debugger attachment', async () => {
  const f = fixture();
  let attempts = 0;
  f.lane.safety.installRules = async () => {
    throw Error('Rules unavailable');
  };
  f.api.debugger.detach = async () => {
    attempts++;
    throw Error('No such attachment');
  };
  await assert.rejects(f.open('a'), /Rules unavailable/);
  assert.equal(attempts, 0);
  assert.equal(f.tabs.size, 0);
  assert.equal(f.lane.sessions.size, 0);
});

test('human release reuses the confirmed detach from interrupted cleanup', async () => {
  const f = fixture();
  f.lane.prepareTarget = async () => {
    throw Error('Setup interrupted');
  };
  let attempts = 0;
  f.api.debugger.detach = async () => {
    if (++attempts > 1) throw Error('Already detached');
    f.lane.focusChanged(7);
  };
  await assert.rejects(f.open('a'), /Setup interrupted/);
  assert(f.lane.sessions.get('a').releaseOnly);
  assert((await f.lane.release('a')).released);
  assert.equal(attempts, 1);
  assert.equal(f.tabs.size, 1);
  assert.equal(f.rules.length, 0);
});

test('release accepts verified prior debugger detach, never a concurrent release', async () => {
  const f = fixture();
  await f.open('held');
  await f.lane.stopAccess();
  const started = deferred(),
    clear = deferred();
  f.api.debugger.detach = async () => {
    started.resolve();
    await clear.promise;
    throw Error('Debugger already disconnected');
  };
  const targets = f.api.debugger.getTargets;
  f.api.debugger.getTargets = async () => (await targets()).map((t) => ({ ...t, attached: false }));
  const release = f.lane.release('held');
  await started.promise;
  await assert.rejects(f.lane.release('held'), /current release/);
  clear.resolve();
  assert.deepEqual(await release, { released: true });
  assert.equal(f.rules.length, 0);
  assert.equal(f.tabs.size, 1);
});

test('a stop during a detached-target check prevents a late debugger reattach', async () => {
  const f = fixture();
  await f.open('held');
  const owner = f.lane.sessions.get('held');
  owner.detached = true;
  owner.detachReason = 'target_closed';
  const entered = deferred(),
    ready = deferred();
  const get = f.api.tabs.get;
  f.api.tabs.get = async (id) => {
    entered.resolve();
    await ready.promise;
    return get(id);
  };
  let attempts = 0;
  f.api.debugger.attach = async () => {
    attempts++;
  };
  const check = assert.rejects(f.lane.owned('held'), refused);
  await entered.promise;
  await f.lane.stopAccess();
  ready.resolve();
  await check;
  assert.equal(attempts, 0);
});

for (const action of ['pause', 'stop', 'release', 'deadline', 'staged', 'disconnected']) {
  test('first document response cannot delay or reverse human control on ' + action, async () => {
    const f = fixture();
    const continuity = new Continuity(f.lane, f.api, 'fixture');
    f.lane.checkpoint = () => continuity.save();
    const entered = deferred(),
      reply = deferred();
    const send = f.api.debugger.sendCommand;
    f.api.debugger.sendCommand = async (t, m, p) => {
      const value = await send(t, m, p);
      if (m === 'Page.navigate') {
        entered.resolve();
        await reply.promise;
      }
      return value;
    };
    if (action === 'deadline') f.lane.commandTimeoutMs = 40;
    const interrupted = assert.rejects(
      f.open(
        'first',
        action === 'staged' ? { staged: true } : { persistent: action !== 'release' },
      ),
      (error) =>
        error.details.code === 'OPERATION_OUTCOME_UNKNOWN' &&
        error.details.mayHaveExecuted &&
        error.details.retrySafe === false,
    );
    await entered.promise;
    const owner = f.lane.sessions.get('first');
    const queued = assert.rejects(f.run('first', 'close'), refused);
    if (action === 'disconnected') f.lane.suspend('first');
    const transfer = action === 'stop' ? f.lane.stopAccess() : f.lane.pause('first');
    try {
      assert.equal(owner.control, 'HUMAN_CONTROL');
      assert(owner.uncertain && owner.releaseOnly && !owner.staged);
      await transfer;
      const restored = new Lane(f.api);
      const receipt = await new Continuity(restored, f.api, 'fixture').restore();
      assert.equal(receipt.restored, 1);
      assert.equal(restored.accessStopped, action === 'stop');
      const held = restored.sessions.get('first');
      assert(held.uncertain && held.releaseOnly && !held.staged);
      await assert.rejects(restored.resume('first'), refused);
      await assert.rejects(f.lane.resume('first'), refused);
      await f.lane.cancel('first');
      assert.equal(f.lane.sessions.get('first'), owner);
      if (action === 'deadline') await interrupted;
      if (action === 'release') await f.lane.release('first');
    } finally {
      reply.resolve();
      await Promise.all([interrupted, queued, transfer]);
    }
    assert.equal(f.lane.sessions.has('first'), action !== 'release');
    assert.equal(f.calls.filter(([method]) => method === 'Page.navigate').length, 1);
    assert.equal(
      f.calls.filter(([method]) => method === 'detach').length,
      action === 'release' ? 1 : 0,
    );
    assert(!f.calls.some(([method]) => method === 'remove' || method.startsWith('Input.')));
    if (action !== 'release') {
      assert(!owner.failed && owner.releaseOnly && owner.uncertain);
      assert(f.rules.length > 0);
      await f.lane.release('first');
    }
    assert(f.tabs.has(owner.tabId));
    assert.equal(f.rules.length, 0);
    assert.equal(f.saved.continuity.owners.length, 0);
  });
}
