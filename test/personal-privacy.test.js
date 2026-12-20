import test from 'node:test';
import assert from 'node:assert/strict';
import { Lane } from '../extension/lane.js';

const marker = 'synthetic-private-observation';
function fixture() {
  const tabs = new Map(),
    calls = [];
  let next = 0,
    intercept;
  const window = { id: 7, focused: false, state: 'normal' };
  const api = {
    declarativeNetRequest: { getSessionRules: async () => [], updateSessionRules: async () => {} },
    windows: { get: async () => window },
    tabs: {
      create: async () => {
        const tab = { id: ++next, windowId: 7 };
        tabs.set(tab.id, tab);
        return tab;
      },
      get: async (id) => tabs.get(id),
      update: async (id, p) => Object.assign(tabs.get(id), p),
      remove: async (id) => tabs.delete(id),
    },
    debugger: {
      attach: async () => {},
      detach: async () => {},
      sendCommand: async (target, method, params) => {
        calls.push({ target, method, params });
        if (intercept) {
          const result = await intercept(target, method, params);
          if (result !== undefined) return result;
        }
        if (method === 'Page.navigate')
          Object.assign(tabs.get(target.tabId), { url: params.url, status: 'complete' });
        if (method === 'Runtime.evaluate') return { result: { value: true } };
        if (method === 'Page.getFrameTree')
          return { frameTree: { frame: { id: 'main', url: tabs.get(target.tabId).url } } };
        if (method === 'Page.createIsolatedWorld') return { executionContextId: 12 };
        if (method === 'Page.captureScreenshot')
          return { data: Buffer.from(marker).toString('base64') };
        if (method === 'Accessibility.getRootAXNode')
          return {
            node: {
              nodeId: 'root',
              role: { value: 'button' },
              name: { value: marker },
              value: { value: marker },
            },
          };
        if (method === 'Runtime.callFunctionOn')
          return {
            result: {
              value: {
                origin: 'https://example.com',
                items: [
                  {
                    role: 'heading',
                    name: marker,
                    ref: 'a'.repeat(32),
                    x: 10,
                    y: 10,
                    enabled: true,
                  },
                ],
                truncated: false,
              },
            },
          };
        return {};
      },
    },
  };
  const lane = new Lane(api);
  lane.captureSettleMs = 0;
  lane.configure(7, ['https://example.com']);
  lane.documentConsent = true;
  lane.semanticConsent = true;
  lane.confirmScope = async () => true;
  const scope = {
    id: 'a'.repeat(64),
    origin: 'https://example.com',
    urls: ['https://example.com/'],
    pixels: false,
    readRoles: ['heading'],
    expiresAt: Date.now() + 60000,
  };
  const run = (op, args = {}, scoped = true) =>
    lane.run({ session: 'owner', op, args, ...(scoped ? { scope } : {}) });
  return {
    lane,
    tabs,
    calls,
    scope,
    run,
    window,
    intercept: (f) => {
      intercept = f;
    },
  };
}
function gate(f, method) {
  let enter, release;
  const entered = new Promise((resolve) => (enter = resolve)),
    pending = new Promise((resolve) => (release = resolve));
  f.intercept(async (_target, current) => {
    if (current === method) {
      enter();
      await pending;
    }
  });
  return { entered, release };
}

test('semantic return revalidates actual tab membership after the last protocol reply', async () => {
  const f = fixture();
  await f.run('open', { url: f.scope.urls[0] });
  const pending = gate(f, 'Runtime.callFunctionOn');
  const read = f.run('semantic');
  await pending.entered;
  f.tabs.get(1).windowId = 99;
  pending.release();
  await assert.rejects(read, (error) => !error.message.includes(marker));
});

test('semantic return revalidates the exact current document after the last reply', async () => {
  const f = fixture();
  await f.run('open', { url: f.scope.urls[0] });
  const pending = gate(f, 'Runtime.callFunctionOn');
  const read = f.run('semantic');
  await pending.entered;
  f.tabs.get(1).url = 'https://example.com/private';
  pending.release();
  await assert.rejects(read, (error) => !error.message.includes(marker));
});

test('legacy structure return revalidates tab membership after accessibility cleanup', async () => {
  const f = fixture();
  await f.run('open', { url: f.scope.urls[0] }, false);
  const pending = gate(f, 'Accessibility.disable');
  const read = f.run('structure', {}, false);
  await pending.entered;
  f.tabs.get(1).windowId = 99;
  pending.release();
  await assert.rejects(read);
});

test('pending screenshots and semantic observations never escape cancellation or human lifecycle changes', async () => {
  for (const op of ['screenshot', 'semantic'])
    for (const change of [
      'pause',
      'suspend',
      'cancel',
      'detach',
      'window',
      'access',
      'consent',
      'focus',
    ]) {
      const f = fixture();
      await f.run('open', { url: f.scope.urls[0] });
      const pending = gate(
        f,
        op === 'screenshot' ? 'Page.captureScreenshot' : 'Runtime.callFunctionOn',
      );
      const read = f.run(op);
      await pending.entered;
      let control;
      if (change === 'pause') control = f.lane.pause('owner');
      if (change === 'suspend') f.lane.suspend('owner');
      if (change === 'cancel') control = f.lane.cancel('owner');
      if (change === 'detach') f.lane.tabDetached(1);
      if (change === 'window') f.lane.windowRemoved(7);
      if (change === 'access') f.lane.setAccess('owner', 'observe');
      if (change === 'consent') f.lane.semanticConsent = false;
      if (change === 'focus') f.lane.focusChanged(7);
      pending.release();
      await assert.rejects(
        read,
        (error) => !String(error.message).includes(marker),
        `${op}/${change}`,
      );
      if (control) await Promise.allSettled([control]);
    }
});

test('pixel-disabled scopes withhold image bytes and structure never returns AX names or values', async () => {
  const f = fixture();
  await f.run('open', { url: f.scope.urls[0] });
  const shot = await f.run('screenshot');
  assert(!Object.hasOwn(shot, 'data'));
  assert(!JSON.stringify(shot).includes(marker));
  assert(f.lane.sessions.get('owner').scopedShot.digest);
  const legacy = fixture();
  await legacy.run('open', { url: legacy.scope.urls[0] }, false);
  const structure = await legacy.run('structure', {}, false);
  assert.deepEqual(structure.roles, [{ role: 'button', depth: 0, parent: null }]);
  assert(!JSON.stringify(structure).includes(marker));
});

test('the actual focused-window state withholds final observations before focus events arrive', async () => {
  for (const op of ['semantic', 'structure', 'screenshot']) {
    const f = fixture();
    const scoped = op !== 'structure';
    await f.run('open', { url: f.scope.urls[0] }, scoped);
    const pending = gate(
      f,
      op === 'semantic'
        ? 'Runtime.callFunctionOn'
        : op === 'structure'
          ? 'Accessibility.disable'
          : 'Page.captureScreenshot',
    );
    const read = f.run(op, {}, scoped);
    await pending.entered;
    f.window.focused = true;
    pending.release();
    await assert.rejects(read, (error) => !error.message.includes(marker));
  }
});
