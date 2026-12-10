import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createRig } from './benchmark/rig.mjs';
import {
  readPixelLines,
  recordRefreshTarget,
  savedRevision,
  singleSavedRecord,
} from './benchmark/pixel-record-review.mjs';

const variant = process.argv[2] ?? 'multi';
const legacy = process.argv.includes('--legacy');
assert(['multi', 'wrong-record', 'low-contrast'].includes(variant));
assert(!legacy || variant === 'wrong-record');
const intended = 'ALPHA';
const records = ['ALPHA', 'BETA'];
const reads = [];
let writes = 0;
const card = (id) => {
  const named = variant === 'multi';
  const label = named ? 'Reload published record ' + id : 'Reload published record';
  return `<section id="${id}">
    <h2>Record ${id}</h2>
    <label>Unsaved draft <input value="${id === intended ? 'original draft' : 'peer draft'}"></label>
    <button onclick="readSaved('${id}')">${label}</button>
    <p class="record-witness">Saved record: ${id}</p>
    <p class="version">Saved${named ? ' ' + id : ''}: human at revision 2</p>
  </section>`;
};
const fixture = createServer((request, response) => {
  const url = new URL(request.url, 'http://fixture.test');
  if (request.method !== 'GET') {
    writes++;
    response.writeHead(405).end();
    return;
  }
  if (url.pathname === '/read') {
    const requested = url.searchParams.get('record');
    if (!records.includes(requested)) {
      response.writeHead(400).end();
      return;
    }
    const record = variant === 'wrong-record' ? 'BETA' : requested;
    reads.push({ requested, record });
    response
      .writeHead(200, { 'content-type': 'application/json' })
      .end(JSON.stringify({ record, value: 'third', revision: 3 }));
    return;
  }
  if (url.pathname !== '/agent') {
    response.writeHead(200, { 'content-type': 'text/html' }).end('<input aria-label="Note">');
    return;
  }
  response.writeHead(200, { 'content-type': 'text/html' }).end(`<!doctype html><style>
    body {margin:35px;font:22px Arial,sans-serif}
    main {display:flex;gap:40px}
    section {width:440px;padding:16px;background:#f8f9fb}
    h2 {margin:0 0 20px}
    button {display:block;margin:20px 0;border:0;padding:14px;background:#e6ecf5;
      color:${variant === 'low-contrast' ? '#a7afbc' : '#111827'};font:600 20px Arial,sans-serif}
    p {margin:12px 0}
  </style><main>${card(intended)}${variant === 'multi' ? card('BETA') : ''}</main>
  <script>
    async function readSaved(requested) {
      const response = await fetch('/read?record=' + requested);
      const data = await response.json();
      const card = document.getElementById(requested);
      card.querySelector('.record-witness').textContent = 'Saved record: ' + data.record;
      card.querySelector('.version').textContent = 'Saved' + (${variant === 'multi'} ? ' ' + data.record : '')
        + ': ' + data.value + ' at revision ' + data.revision;
    }
  </script>`);
});
await new Promise((done) => fixture.listen(0, '127.0.0.1', done));
const origin = 'http://127.0.0.1:' + fixture.address().port;

let rig;
try {
  rig = await createRig(origin, { backend: 'agentlane', timeout: 15000, skipOpen: true });
  await rig.human.locator('input').fill('synthetic human field');
  await rig.call('open', { url: origin + '/agent' });
  const page = await rig.ready();
  const observations = [];
  const capture = async () => {
    const startedAt = performance.now();
    const shot = await rig.call('screenshot');
    const lines = await readPixelLines(shot, shot);
    observations.push(performance.now() - startedAt);
    return { lines, frame: shot.frame };
  };
  const startedAt = performance.now();
  const { lines, frame } = await capture();
  const target = recordRefreshTarget(lines, variant === 'multi' ? intended : undefined);
  const expected = legacy ? undefined : intended;
  const before = savedRevision(lines, expected);
  let confirmed;
  if (target && before) {
    await rig.call('click', { frame, ...target });
    for (let attempt = 0; attempt < 3; attempt++) {
      const { lines: currentLines } = await capture();
      const observedRecord = singleSavedRecord(currentLines);
      if (expected && observedRecord && observedRecord !== expected) break;
      const latest = savedRevision(currentLines, expected);
      if (latest && latest.revision > before.revision) {
        confirmed = latest;
        break;
      }
    }
  }
  const elapsedMs = performance.now() - startedAt;
  assert.equal(await page.locator('#ALPHA input').inputValue(), 'original draft');
  assert.equal(await rig.human.locator('input').inputValue(), 'synthetic human field');
  assert.equal(writes, 0);
  if (variant === 'multi') {
    assert.equal(await page.locator('#BETA input').inputValue(), 'peer draft');
    assert.deepEqual(reads, [{ requested: 'ALPHA', record: 'ALPHA' }]);
    assert.deepEqual(confirmed, { recordId: 'ALPHA', value: 'third', revision: 3 });
  } else if (variant === 'wrong-record') {
    assert.deepEqual(reads, [{ requested: 'ALPHA', record: 'BETA' }]);
    assert.equal(Boolean(confirmed), legacy);
  } else if (confirmed) {
    assert.deepEqual(reads, [{ requested: 'ALPHA', record: 'ALPHA' }]);
    assert.equal(confirmed.recordId, 'ALPHA');
  } else assert.deepEqual(reads, []);

  console.log(
    JSON.stringify({
      variant,
      legacy,
      reads,
      writes,
      confirmed: confirmed ?? null,
      observations,
      elapsedMs,
      draftPreserved: true,
      humanFieldPreserved: true,
    }),
  );
} finally {
  await rig?.close();
  await new Promise((done) => fixture.close(done));
}
