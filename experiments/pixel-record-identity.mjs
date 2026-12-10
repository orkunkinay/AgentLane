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
const scroll = process.argv.includes('--scroll');
const wrongLocale = process.argv.includes('--wrong-locale');
const spanish = variant === 'spanish';
const spanishModel = process.argv.includes('--spanish-model');
const cachedControl = process.argv.includes('--cached-control');
const reordered = variant === 'reordered';
const truncated = variant === 'truncated';
const offscreen = variant === 'offscreen';
const locale = spanish && !wrongLocale ? 'es' : 'en';
const multi = variant === 'multi' || reordered || truncated;
const named = multi || spanish;
assert(
  [
    'multi',
    'wrong-record',
    'low-contrast',
    'offscreen',
    'spanish',
    'reordered',
    'truncated',
  ].includes(variant),
);
assert(!cachedControl || reordered);
assert(!legacy || variant === 'wrong-record');
assert(!scroll || offscreen);
assert(!wrongLocale || spanish);
assert(!spanishModel || spanish);
const intended = 'ALPHA';
const peer = truncated ? 'ALPHB' : 'BETA';
const records = [intended, peer];
const reads = [];
let writes = 0;
const witnessLabel = spanish ? 'Registro guardado:' : 'Saved record:';
const versionLabel = spanish ? 'Guardado' : 'Saved';
const versionJoin = spanish ? ' en revisión ' : ' at revision ';
const card = (id) => {
  const refresh = spanish ? 'Consultar registro guardado' : 'Reload published record';
  const visibleId = truncated ? 'ALPH…' : id;
  const label = named ? refresh + ' ' + visibleId : refresh;
  const witness = `<p class="record-witness">${witnessLabel} ${visibleId}</p>`;
  return `<section id="${id}">
    <h2>${spanish ? 'Registro' : 'Record'} ${visibleId}</h2>
    <label>Unsaved draft <input value="${id === intended ? 'original draft' : 'peer draft'}"></label>
    <button onclick="readSaved('${id}')">${label}</button>
    ${offscreen ? '' : witness}
    <p class="version">${versionLabel}${named ? ' ' + visibleId : ''}: ${spanish ? 'humano' : 'human'}${versionJoin}2</p>
    ${offscreen ? '<div class="spacer"></div>' + witness : ''}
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
      .end(JSON.stringify({ record, value: spanish ? 'tercero' : 'third', revision: 3 }));
    return;
  }
  if (url.pathname !== '/agent') {
    response
      .writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      .end('<input aria-label="Note">');
    return;
  }
  response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    .end(`<!doctype html><style>
    body {margin:35px;font:22px Arial,sans-serif}
    main {display:flex;gap:40px}
    section {width:440px;padding:16px;background:#f8f9fb}
    h2 {margin:0 0 20px}
    button {display:block;margin:20px 0;border:0;padding:14px;background:#e6ecf5;
      color:${variant === 'low-contrast' ? '#a7afbc' : '#111827'};font:600 20px Arial,sans-serif}
    p {margin:12px 0}
    ${offscreen ? 'button,.version {position:sticky;background:#e6ecf5} button {top:16px} .version {top:76px} .spacer {height:820px}' : ''}
    ${reordered ? 'body {min-height:1400px} main {position:sticky;top:35px} main[data-reordered=true] {flex-direction:row-reverse}' : ''}
  </style><main>${card(intended)}${multi ? card(peer) : ''}</main>
  <script>
    ${reordered ? "addEventListener('scroll', () => {document.querySelector('main').dataset.reordered = String(scrollY > 100);});" : ''}
    async function readSaved(requested) {
      const response = await fetch('/read?record=' + requested);
      const data = await response.json();
      const card = document.getElementById(requested);
      card.querySelector('.record-witness').textContent = ${JSON.stringify(witnessLabel + ' ')} + data.record;
      card.querySelector('.version').textContent = ${JSON.stringify(versionLabel)} + (${named} ? ' ' + data.record : '')
        + ': ' + data.value + ${JSON.stringify(versionJoin)} + data.revision;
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
    const lines = await readPixelLines(shot, shot, spanishModel ? 'spa' : 'eng');
    if (process.env.AGENTLANE_DEBUG_PIXEL_OCR === '1') console.error(JSON.stringify(lines));
    observations.push(performance.now() - startedAt);
    return { lines, frame: shot.frame };
  };
  const startedAt = performance.now();
  let { lines, frame } = await capture();
  const expected = legacy ? undefined : intended;
  if (offscreen) {
    assert(recordRefreshTarget(lines));
    assert(savedRevision(lines), 'The incomplete view still shows a generic revision.');
    assert.equal(savedRevision(lines, intended), null);
    assert.deepEqual(reads, []);
    if (scroll) {
      await rig.call('scroll', { frame, x: 360, y: 510, deltaX: 0, deltaY: 700 });
      await page.waitForFunction(() => window.scrollY > 0);
      ({ lines, frame } = await capture());
    }
  }
  let capturedTarget;
  if (reordered) {
    capturedTarget = recordRefreshTarget(lines, intended, locale);
    assert(capturedTarget);
    await rig.call('scroll', { frame, x: 360, y: 510, deltaX: 0, deltaY: 700 });
    await page.locator('main[data-reordered=true]').waitFor();
    ({ lines, frame } = await capture());
  }
  const currentTarget = recordRefreshTarget(lines, named ? intended : undefined, locale);
  if (reordered) assert(currentTarget && Math.abs(currentTarget.x - capturedTarget.x) > 300);
  const target = cachedControl ? capturedTarget : currentTarget;
  const before = savedRevision(lines, expected, locale);
  let confirmed;
  if (target && before) {
    await rig.call('click', { frame, ...target });
    for (let attempt = 0; attempt < 3; attempt++) {
      const { lines: currentLines } = await capture();
      const observedRecord = singleSavedRecord(currentLines, locale);
      if (expected && observedRecord && observedRecord !== expected) break;
      const latest = savedRevision(currentLines, expected, locale);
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
  if (multi) assert.equal(await page.locator('#' + peer + ' input').inputValue(), 'peer draft');
  if (cachedControl) {
    assert.deepEqual(reads, [{ requested: 'BETA', record: 'BETA' }]);
    assert.equal(confirmed, undefined);
  } else if (truncated) {
    assert.deepEqual(reads, []);
    assert.equal(confirmed, undefined);
  } else if (multi) {
    assert.deepEqual(reads, [{ requested: 'ALPHA', record: 'ALPHA' }]);
    assert.deepEqual(confirmed, { recordId: 'ALPHA', value: 'third', revision: 3 });
  } else if (variant === 'wrong-record') {
    assert.deepEqual(reads, [{ requested: 'ALPHA', record: 'BETA' }]);
    assert.equal(Boolean(confirmed), legacy);
  } else if ((spanishModel && !wrongLocale) || scroll) {
    assert.deepEqual(reads, [{ requested: 'ALPHA', record: 'ALPHA' }]);
    assert.deepEqual(confirmed, {
      recordId: 'ALPHA',
      value: spanish ? 'tercero' : 'third',
      revision: 3,
    });
  } else if (offscreen || wrongLocale) {
    assert.deepEqual(reads, []);
    assert.equal(confirmed, undefined);
  } else if (confirmed) {
    assert.deepEqual(reads, [{ requested: 'ALPHA', record: 'ALPHA' }]);
    assert.equal(confirmed.recordId, 'ALPHA');
  } else assert.deepEqual(reads, []);

  console.log(
    JSON.stringify({
      variant,
      legacy,
      scroll,
      wrongLocale,
      spanishModel,
      cachedControl,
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
