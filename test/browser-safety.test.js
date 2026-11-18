import { test } from 'node:test';
import assert from 'node:assert/strict';
import { approvedDocument, BrowserSafety } from '../extension/browser-safety.js';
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
