import { test } from 'node:test';
import assert from 'node:assert/strict';
import { approvedDocument, BrowserSafety } from '../extension/browser-safety.js';
import { Continuity } from '../extension/continuity.js';
import { Lane } from '../extension/lane.js';
test('document approval rejects schemes, credentials, ports and lookalike origins', () => {
  for (const url of [
    'https://safe.test.evil/',
    'https://safe.test:8443/',
    'https://u:p@safe.test/',
    'file:///tmp/a',
    'data:text/html,a',
    'blob:https://safe.test/id',
  ])
    assert.equal(approvedDocument(url, 'selected', ['https://safe.test']), false, url);
  assert(approvedDocument('https://safe.test/path', 'selected', ['https://safe.test']));
});
test('security interception never continues a revoked owner request', async () => {
  const calls = [];
  const s = { session: 'a', tabId: 1, generation: 1 };
  const lane = {
    sessions: new Map([['a', s]]),
    generation: 2,
    mode: 'any',
    origins: [],
    invalidate() {},
    api: { debugger: { sendCommand: async (...p) => calls.push(p) } },
  };
  await new BrowserSafety(lane).event({ tabId: 1 }, 'Fetch.requestPaused', {
    requestId: 'x',
    request: { url: 'https://safe.test/' },
  });
  assert.deepEqual(calls, []);
});
test('continuity requires browser target, window and live policy witness and always human handback', async () => {
  const snapshot = {
    schema: 1,
    environment: 'env',
    windowId: 7,
    mode: 'selected',
    origins: ['https://safe.test'],
    owners: [
      {
        session: 'a',
        tabId: 1,
        target: 'original',
        access: 'interact',
        controlEpoch: 4,
        failed: false,
      },
      {
        session: 'b',
        tabId: 2,
        target: 'stale',
        access: 'interact',
        controlEpoch: 1,
        failed: false,
      },
    ],
  };
  const api = {
    storage: { session: { get: async () => ({ continuity: snapshot }) } },
    windows: { get: async () => ({ id: 7 }) },
    tabs: { get: async () => ({ windowId: 7 }) },
    debugger: {
      getTargets: async () => [
        { id: 'original', tabId: 1, type: 'page' },
        { id: 'replacement', tabId: 2, type: 'page' },
      ],
    },
    declarativeNetRequest: {
      getSessionRules: async () => [
        { condition: { tabIds: [1, 2] }, action: { type: 'modifyHeaders' } },
      ],
    },
  };
  const lane = new Lane(api);
  const continuity = new Continuity(lane, api, 'env');
  await continuity.restore();
  assert.equal(lane.sessions.size, 1);
  assert.equal(lane.sessions.get('a').control, 'HUMAN_CONTROL');
  assert.equal(lane.sessions.get('a').frame, null);
  assert.equal(lane.sessions.get('a').suspended, true);
  const wrong = new Continuity(new Lane(api), api, 'another');
  await assert.rejects(wrong.restore(), /Invalid/);
  snapshot.owners.push({ ...snapshot.owners[0] });
  await assert.rejects(
    new Continuity(new Lane(api), api, 'env').restore(),
    /Invalid browser-session owner/,
  );
});
