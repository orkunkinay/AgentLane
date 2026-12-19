import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { editorBinary } from '../src/appkit-editor.js';
import { runWorkspaceHelper } from '../src/workspace-helper.js';
const enabled = process.platform === 'darwin' && existsSync(editorBinary);
async function invoke(request) {
  const result = await runWorkspaceHelper(editorBinary, [], {
    input: JSON.stringify({
      body: 'abcdef\nsecond line',
      offset: 0,
      length: 0,
      top: 0,
      ...request,
    }),
    timeout: 3000,
    env: {},
    maxBuffer: 4 * 1024 * 1024,
    encoding: 'utf8',
    diagnostic: true,
  });
  assert.equal(
    result.status,
    0,
    JSON.stringify({ failure: result.failure, status: result.status }),
  );
  return JSON.parse(result.stdout);
}
function bitmap(result) {
  const bytes = Buffer.from(result.data, 'base64');
  assert(bytes.length <= 2097152);
  assert.equal(bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  assert.equal(bytes.readUInt32BE(16), 1000);
  assert.equal(bytes.readUInt32BE(20), 760);
}
test(
  'offscreen native editor preserves UTF16 insertion and replacement without application services',
  { skip: !enabled },
  async () => {
    for (const [body, offset, length, insert, expected, end] of [
      ['before', 0, 0, 'after', 'afterbefore', 5],
      ['A😀Z', 1, 2, 'e\u0301', 'Ae\u0301Z', 3],
      ['a\nb', 1, 1, '\n\n', 'a\n\nb', 3],
      ['', 0, 0, '😀', '😀', 2],
      ['abcd', 4, 0, 'x', 'abcdx', 5],
    ]) {
      assert.deepEqual(await invoke({ body, offset, length, insert, action: 'insert' }), {
        body: expected,
        offset: end,
      });
    }
  },
);
test(
  'offscreen native layout shares hit coordinates with its bounded image and supports scroll/selection',
  { skip: !enabled },
  async () => {
    const original = await invoke({ action: 'observe' });
    bitmap(original);
    assert.equal(original.top, 0);
    assert.equal(original.height, 760);
    for (const [x, y, offset] of [
      [17, 20, 0],
      [46, 20, 3],
      [17, 39, 7],
      [55, 39, 11],
    ])
      assert.equal((await invoke({ action: 'hit', x, y })).offset, offset);
    const selected = await invoke({ action: 'observe', offset: 1, length: 3 });
    bitmap(selected);
    assert.notEqual(selected.data, original.data);
    bitmap(await invoke({ action: 'observe', body: '' }));
    const long = 'line 😀\n'.repeat(200);
    const scrolled = await invoke({ action: 'observe', body: long, top: 1000000 });
    bitmap(scrolled);
    assert(scrolled.height > 760);
    assert.equal(scrolled.top, scrolled.height - 760);
    const hit = await invoke({ action: 'hit', body: long, top: scrolled.top, x: 17, y: 20 });
    assert(hit.offset > 0 && hit.offset <= long.length);
    assert.equal(hit.top, scrolled.top);
    const wrapped = await invoke({ action: 'observe', body: 'abcdefghij '.repeat(500) });
    bitmap(wrapped);
    assert(wrapped.height > 760);
  },
);
test(
  'repeated offscreen native requests finish inside the unchanged helper deadline',
  { skip: !enabled },
  async (t) => {
    const elapsed = { observe: [], hit: [], insert: [] };
    for (let i = 0; i < 10; i++)
      for (const action of ['observe', 'hit', 'insert']) {
        const started = performance.now();
        const result = await invoke({ action, x: 17, y: 20, insert: 'x' });
        elapsed[action].push(Math.round(performance.now() - started));
        if (action === 'observe') bitmap(result);
        else if (action === 'insert') assert.equal(result.body, 'xabcdef\nsecond line');
        else assert.equal(result.offset, 0);
      }
    t.diagnostic(JSON.stringify({ helperElapsedMs: elapsed }));
  },
);
test(
  'native editor rejects invalid ranges and oversized text without returning contents',
  { skip: !enabled },
  async () => {
    for (const request of [
      { body: 'x', offset: 2, length: 0, top: 0, action: 'observe' },
      { body: 'x'.repeat(65537), offset: 0, length: 0, top: 0, action: 'observe' },
    ]) {
      const r = await runWorkspaceHelper(editorBinary, [], {
        input: JSON.stringify(request),
        timeout: 3000,
        env: {},
        maxBuffer: 4 * 1024 * 1024,
        encoding: 'utf8',
        diagnostic: true,
      });
      assert.equal(r.status, 1);
      assert.equal(r.stdout, '');
    }
  },
);
