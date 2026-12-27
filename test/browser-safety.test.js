import { test } from 'node:test';
import assert from 'node:assert/strict';
import { approvedDocument, BrowserSafety } from '../extension/browser-safety.js';
import { Continuity } from '../extension/continuity.js';
import { Lane } from '../extension/lane.js';
import { checkDocument } from '../extension/scoped.js';

test('scoped document rules preserve exact case, query and fragment at each boundary', async () => {
  const origin = 'https://safe.test';
  const path = origin + '/Docs/a.b?key=x+y&value=*';
  const scope = { origin, urls: [path + '#one', path + '#two'] };
  const session = { session: 'a', tabId: 8, generation: 1, scope };
  const calls = [];
  let rules;
  const safety = new BrowserSafety({
    readMetadata: (read) => read(),
    browserChangeReply: (request) => request,
    generation: 1,
    sessions: new Map([['a', session]]),
    mode: 'any',
    invalidate() {},
    api: {
      declarativeNetRequest: {
        getSessionRules: async () => [],
        updateSessionRules: async ({ addRules }) => (rules = addRules),
      },
      debugger: { sendCommand: async (_, method) => calls.push(method) },
    },
  });
  await safety.installRules(session.tabId, origin, scope.urls);
  assert.equal(rules.filter((r) => r.action.type === 'allow').length, 1);
  const condition = rules.find((r) => r.action.type === 'allow').condition;
  assert.equal(condition.isUrlFilterCaseSensitive, true);
  assert.deepEqual(condition.tabIds, [8]);
  assert.deepEqual(condition.resourceTypes, ['main_frame', 'sub_frame']);
  const regex = new RegExp(condition.regexFilter);
  const intercept = async (url) => {
    await safety.event({ tabId: 8 }, 'Fetch.requestPaused', {
      requestId: 'synthetic',
      request: { url },
      resourceType: 'Document',
    });
    return calls.pop();
  };
  assert(regex.test(path));
  assert.equal(await intercept(path), 'Fetch.continueRequest');
  for (const url of scope.urls) assert.doesNotThrow(() => checkDocument(scope, url));
  for (const url of [path, path + '#other']) assert.throws(() => checkDocument(scope, url));
  for (const url of [
    path.toLowerCase(),
    path.replace('.b', 'ab'),
    path + '&leak=y',
    path.replace('*', 'all'),
    origin + '/other',
    'https://other.test/Docs/',
  ]) {
    assert(!regex.test(url));
    assert.equal(await intercept(url), 'Fetch.failRequest');
    assert.throws(() => checkDocument(scope, url));
  }
});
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
  const rules = [];
  const api = {
    storage: { session: { get: async () => ({ continuity: snapshot }) } },
    windows: { get: async () => ({ id: 7 }) },
    tabs: { get: async (id) => ({ id, windowId: 7 }) },
    debugger: {
      getTargets: async () => [
        { id: 'original', tabId: 1, type: 'page' },
        { id: 'replacement', tabId: 2, type: 'page' },
      ],
    },
    declarativeNetRequest: {
      getSessionRules: async () => structuredClone(rules),
      updateSessionRules: async ({ addRules }) => rules.push(...addRules),
    },
  };
  const previous = new Lane(api);
  previous.configure(7, snapshot.origins);
  await previous.safety.installRules(1);
  await previous.safety.installRules(2);
  const lane = new Lane(api);
  const continuity = new Continuity(lane, api, 'env');
  await continuity.restore();
  assert.equal(lane.sessions.size, 1);
  assert.equal(lane.sessions.get('a').control, 'HUMAN_CONTROL');
  assert(!lane.sessions.get('a').releaseOnly);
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
