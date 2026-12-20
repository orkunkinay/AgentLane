import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { Lane } from '../extension/lane.js';
import { issueGrant, claimGrant } from './grant-fixture.js';

function rig() {
  const calls = [],
    tabs = new Map();
  let serial = 0,
    intercept;
  const window = { id: 7, focused: false, state: 'normal' };
  const api = {
    declarativeNetRequest: { getSessionRules: async () => [], updateSessionRules: async () => {} },
    windows: { get: async () => window },
    tabs: {
      create: async () => {
        const tab = { id: ++serial, windowId: 7, active: false };
        tabs.set(tab.id, tab);
        return tab;
      },
      get: async (id) => tabs.get(id),
      update: async (id, value) => Object.assign(tabs.get(id), value),
      remove: async (id) => tabs.delete(id),
    },
    debugger: {
      attach: async () => {},
      detach: async () => {},
      sendCommand: async (target, method, params) => {
        calls.push({ target, method, params });
        if (intercept) {
          const value = await intercept(target, method, params);
          if (value !== undefined) return value;
        }
        if (method === 'Page.navigate')
          Object.assign(tabs.get(target.tabId), { url: params.url, status: 'complete' });
        if (method === 'Runtime.evaluate') return { result: { value: true } };
        if (method === 'Page.captureScreenshot') return { data: 'cG5n' };
        if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main' } } };
        if (method === 'Page.createIsolatedWorld') return { executionContextId: 21 };
        if (method === 'Runtime.callFunctionOn') return { result: { value: true } };
        return {};
      },
    },
  };
  const lane = new Lane(api);
  lane.captureSettleMs = 0;
  lane.configure(7, ['https://example.com']);
  lane.documentConsent = true;
  const run = (op, args = {}) => lane.run({ session: 'owner', op, args });
  const file = { name: 'synthetic.txt', origin: 'https://example.com', x: 50, y: 50 };
  return {
    lane,
    calls,
    tabs,
    window,
    run,
    file,
    intercept: (f) => {
      intercept = f;
    },
    shot: async () => (await run('screenshot')).frame,
    dispatched: () => calls.filter((c) => c.method === 'Runtime.callFunctionOn'),
  };
}

test('legacy attachment supplies only in-memory bytes to one owned main document and consumes its frame', async () => {
  const f = rig();
  await f.run('open', { url: 'https://example.com/' });
  const frame = await f.shot();
  const result = await f.run('attachText', {
    frame,
    text: 'supplied-only',
    file: { ...f.file, path: '/private/not-read' },
  });
  assert.equal(result.performed, 'attachText');
  assert.equal(f.dispatched().length, 1);
  const command = f.dispatched()[0];
  assert.deepEqual(command.target, { tabId: 1 });
  assert.deepEqual(
    command.params.arguments.map((a) => a.value),
    [50, 50, 'https://example.com', 'synthetic.txt', 'supplied-only', false],
  );
  assert(!JSON.stringify(command.params).includes('/private/not-read'));
  await assert.rejects(f.run('attachText', { frame, text: 'replay', file: f.file }), /Stale/);
  assert.equal(f.dispatched().length, 1);
});

test('invalid filenames, recipient origins, byte mode and consent never reach document transfer', async () => {
  const f = rig();
  await f.run('open', { url: 'https://example.com/' });
  for (const file of [
    { ...f.file, name: '../private.txt' },
    { ...f.file, name: 'C:\\private.txt' },
    { ...f.file, origin: 'https://other.invalid' },
    { ...f.file, origin: 'https://example.com/path' },
  ])
    await assert.rejects(f.run('attachText', { frame: await f.shot(), text: 'not sent', file }));
  await assert.rejects(
    f.run('attachBytes', {
      frame: await f.shot(),
      text: 'not-empty',
      file: { ...f.file, base64: 'AA==' },
    }),
  );
  f.lane.documentConsent = false;
  await assert.rejects(
    f.run('downloadText', { frame: await f.shot(), x: 50, y: 50, origin: f.file.origin }),
    /disclosure/,
  );
  assert.equal(f.dispatched().length, 0);
});

test('target movement, read-only access and navigation fence file operations before dispatch', async () => {
  for (const mutate of [
    (f) => (f.tabs.get(1).windowId = 99),
    (f) => f.lane.setAccess('owner', 'observe'),
    (f) => f.lane.invalidate(1),
  ]) {
    const f = rig();
    await f.run('open', { url: 'https://example.com/' });
    const frame = await f.shot();
    mutate(f);
    await assert.rejects(f.run('downloadBytes', { frame, x: 50, y: 50, origin: f.file.origin }));
    assert.equal(f.dispatched().length, 0);
  }
});

test('revocation during isolated-world preparation prevents a file from reaching the page', async () => {
  const f = rig();
  await f.run('open', { url: 'https://example.com/' });
  const frame = await f.shot();
  let release, entered;
  const ready = new Promise((resolve) => (entered = resolve)),
    pending = new Promise((resolve) => (release = resolve));
  f.intercept(async (_target, method) => {
    if (method === 'Page.createIsolatedWorld') {
      entered();
      await pending;
      return { executionContextId: 21 };
    }
  });
  const action = f.run('attachText', { frame, text: 'private-pending', file: f.file });
  await ready;
  f.lane.setAccess('owner', 'observe');
  release();
  await assert.rejects(action);
  assert.equal(f.dispatched().length, 0);
});

test('late download reply after ownership loss does not release returned private bytes', async () => {
  const f = rig();
  await f.run('open', { url: 'https://example.com/' });
  const frame = await f.shot();
  let release, entered;
  const ready = new Promise((resolve) => (entered = resolve)),
    pending = new Promise((resolve) => (release = resolve));
  f.intercept(async (_target, method) => {
    if (method === 'Runtime.callFunctionOn') {
      entered();
      await pending;
      return { result: { value: { name: 'private.txt', bytes: 17, text: 'private-canary-42' } } };
    }
  });
  const action = f.run('downloadText', { frame, x: 50, y: 50, origin: f.file.origin });
  await ready;
  f.lane.tabDetached(1);
  release();
  await assert.rejects(action, (error) => !String(error.message).includes('private-canary-42'));
});

test('scoped grants deny every legacy transfer operation without spending page authority', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'al-file-grant-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const environment = randomUUID();
  const ticket = issueGrant(directory, environment, {
    tenant: 'fixture',
    user: 'operator',
    agent: 'reader',
    objective: 'no-files',
    origin: 'https://example.com',
    urls: ['https://example.com/'],
    expiresAt: Date.now() + 60000,
  });
  const lease = claimGrant(directory, environment, ticket);
  lease.allow('open', { url: 'https://example.com/' });
  for (const op of ['attachText', 'attachBytes', 'downloadText', 'downloadBytes', 'type', 'click'])
    assert.throws(
      () => lease.allow(op, { file: { path: '/private/not-read' } }),
      (error) => error.details?.code === 'CAPABILITY_DENIED',
    );
  lease.cleanup();
});
