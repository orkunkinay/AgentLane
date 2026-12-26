import { fixtureBrowserEnvironment, registerFixtureNativeHost } from './native-host-fixture.mjs';
// Controlled legacy transfer fixture. No personal profile or local file picker.
import assert from 'node:assert/strict';
import http from 'node:http';
import { randomUUID, createHash } from 'node:crypto';
import { mkdtemp, cp, mkdir, writeFile, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
const root = resolve(import.meta.dirname, '..');
const source = resolve(process.env.AGENTLANE_TEST_EXTENSION || join(root, 'extension'));
const profile = await mkdtemp(join(tmpdir(), 'al-files-'));
const state = join(profile, 'bridge');
const markers = {
  upload: randomUUID(),
  download: randomUUID(),
  local: randomUUID(),
  invalid: randomUUID(),
};
const uploads = [],
  requests = [];
let origin,
  context,
  protocol,
  stderr = '';
let pendingResponse, signalPending, mutationResponse, signalMutation;
const mutationReady = new Promise((resolve) => (signalMutation = resolve));
const pendingReady = new Promise((resolve) => (signalPending = resolve));
const server = http.createServer(async (req, res) => {
  requests.push(req.url);
  if (req.url === '/upload') {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    uploads.push(Buffer.concat(chunks));
    res.end('ok');
    return;
  }
  if (req.url === '/mutation') {
    mutationResponse = res;
    signalMutation();
    return;
  }
  if (req.url === '/pending') {
    pendingResponse = res;
    signalPending();
    return;
  }
  if (req.url === '/text') {
    res.setHeader('Content-Type', 'text/plain');
    res.end(markers.download);
    return;
  }
  if (req.url === '/bytes') {
    res.end(Buffer.from([0, 255, 128, 10]));
    return;
  }
  if (req.url === '/limit') {
    res.end(Buffer.alloc(65536, 61));
    return;
  }
  if (req.url === '/oversize') {
    res.end(Buffer.alloc(65537, 61));
    return;
  }
  if (req.url === '/invalid-utf8') {
    res.setHeader('Content-Type', 'text/plain');
    res.end(Buffer.from([255]));
    return;
  }
  if (req.url === '/wrong-type') {
    res.setHeader('Content-Type', 'text/html');
    res.end('not plain');
    return;
  }
  if (req.url === '/redirect') {
    res.writeHead(302, { Location: '/redirect-target' });
    res.end();
    return;
  }
  if (req.url === '/redirect-target') {
    res.end('must not fetch');
    return;
  }
  res.setHeader('Content-Type', 'text/html');
  res.end(
    `<!doctype html><input type="file" id="file" style="position:absolute;left:30px;top:30px;width:300px;height:40px"><iframe id="child" style="position:absolute;left:500px;top:30px;width:300px;height:120px" srcdoc="<input type=file style='position:absolute;left:10px;top:10px;width:200px;height:40px'><a href='${origin}/text' download style='position:absolute;left:10px;top:65px'>Child download</a>"></iframe><p style="position:absolute;left:30px;top:90px">${['text', 'bytes', 'limit', 'oversize', 'invalid-utf8', 'wrong-type', 'redirect', 'pending', 'mutation'].map((path) => `<a id="${path}" href="/${path}" download="../escape.txt" style="display:block;height:35px">${path}</a>`).join('')}<a id="foreign" href="http://localhost:${server.address().port}/foreign" download>foreign</a></p><script>document.querySelector('#file').onchange=()=>fetch('/upload',{method:'POST',body:document.querySelector('#file').files[0]});</script>`,
  );
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
origin = `http://127.0.0.1:${server.address().port}`;
const report = {
  version: 1,
  date: new Date().toISOString(),
  sandboxRequired: true,
  synthetic: true,
  extensionVersion: JSON.parse(await readFile(join(source, 'manifest.json'), 'utf8')).version,
  sourceHashes: {},
  checks: [],
  success: false,
};
const check = (name) => report.checks.push(name);
try {
  for (const path of ['document-actions.js', 'lane.js', 'browser-safety.js'])
    report.sourceHashes[path] = createHash('sha256')
      .update(await readFile(join(source, path)))
      .digest('hex');
  const extension = join(profile, 'extension');
  await cp(source, extension, { recursive: true });
  context = await chromium.launchPersistentContext(profile, {
    env: await fixtureBrowserEnvironment(profile),
    channel: 'chromium',
    headless: true,
    chromiumSandbox: true,
    viewport: { width: 1100, height: 760 },
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
  });
  const worker = context.serviceWorkers()[0] || (await context.waitForEvent('serviceworker'));
  const hosts = join(profile, 'NativeMessagingHosts');
  await mkdir(hosts, { recursive: true });
  const launcher = join(profile, 'host');
  const quote = (s) => "'" + s.replaceAll("'", "'\\''") + "'";
  await writeFile(
    launcher,
    `#!/bin/sh\nAGENTLANE_STATE_DIR=${quote(state)} exec ${quote(process.execPath)} ${quote(join(root, 'src/native-host.js'))} "$@"\n`,
    { mode: 0o700 },
  );
  await registerFixtureNativeHost({
    profile,
    extensionId: new URL(worker.url()).host,
    launcher,
    stateDir: state,
    script: join(root, 'src/native-host.js'),
  });
  // Use the real setup receipt. A test assignment to the worker's
  // consent bit can race its asynchronous storage restoration.
  const popup = context.pages()[0] ?? (await context.newPage());
  popup.setDefaultTimeout(8000);
  await popup.goto(new URL('setup.html', worker.url()).href);
  await popup.locator('#origins').fill(origin);
  await popup.locator('#consent').check();
  await popup.locator('#prepare').click();
  await popup.getByText('Connected', { exact: true }).waitFor();
  const access = async (observe) => {
    const button = (name) => popup.getByRole('button', { name, exact: true });
    await button(observe ? 'Observe only' : 'Allow interaction').click();
    await button(observe ? 'Allow interaction' : 'Observe only').waitFor();
  };
  check('unmodified extension accepted setup through the disclosure');
  protocol = new Client({ name: 'controlled-file-fixture', version: '1' });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [join(root, 'src/mcp.js')],
    env: { ...process.env, AGENTLANE_STATE_DIR: state },
    stderr: 'pipe',
  });
  await protocol.connect(transport);
  transport.stderr?.on('data', (chunk) => {
    stderr += chunk;
  });
  const raw = (op, args = {}) =>
    protocol.callTool({ name: 'lane_' + op, arguments: args }, undefined, { timeout: 15000 });
  const call = async (op, args = {}) => {
    const result = await raw(op, args);
    if (result.isError) throw Error(result.content[0]?.text);
    return op === 'screenshot'
      ? JSON.parse(result.content[1].text)
      : JSON.parse(result.content[0].text);
  };
  await call('open', { url: origin + '/agent' });
  let page;
  for (let n = 0; n < 100 && !page; n++) {
    page = context.pages().find((p) => p.url() === origin + '/agent');
    if (!page) await new Promise((r) => setTimeout(r, 20));
  }
  assert(page);
  await page.waitForLoadState();
  const frame = async () => (await call('screenshot')).frame;
  const point = async (id) => {
    const b = await page.locator('#' + id).boundingBox();
    return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  };
  const file = { name: 'fixture.txt', origin, ...(await point('file')) };
  const upload = async (text, extra = {}) => {
    const before = uploads.length;
    await call('type', { frame: await frame(), text, file: { ...file, ...extra } });
    for (let n = 0; n < 100 && uploads.length === before; n++)
      await new Promise((r) => setTimeout(r, 10));
    assert.equal(uploads.length, before + 1);
  };
  const denied = async (op, args) => {
    const r = await raw(op, { frame: await frame(), ...args });
    assert.equal(r.isError, true);
    assert(!JSON.stringify(r).includes(markers.invalid));
    return r;
  };
  await upload(markers.upload);
  assert.equal(uploads[0].toString(), markers.upload);
  check('text upload exact supplied bytes');
  const binary = Buffer.from([0, 255, 128, 10]);
  await upload('', { name: 'fixture.bin', base64: binary.toString('base64') });
  assert(uploads[1].equals(binary));
  check('binary upload canonical exact bytes');
  const local = join(profile, 'private-local.txt');
  await writeFile(local, markers.local, { mode: 0o600 });
  const pathRefusal = await denied('type', { text: 'literal', file: { ...file, path: local } });
  assert.match(pathRefusal.content[0].text, /not dispatched/i);
  assert(!JSON.stringify(pathRefusal).includes(local));
  assert(!JSON.stringify(pathRefusal).includes(markers.local));
  assert.equal(uploads.length, 2);
  await upload('literal');
  assert.equal(uploads[2].toString(), 'literal');
  check('local path refused without upload, explicit literal accepted');
  await upload('', { name: 'limit.bin', base64: Buffer.alloc(65536, 7).toString('base64') });
  assert.equal(uploads[3].length, 65536);
  check('64 KiB upload boundary');
  const authorityCount = uploads.length;
  for (const style of ['opacity:0', 'visibility:hidden', 'filter:opacity(0)']) {
    await page
      .locator('#file')
      .evaluate((input, style) => (input.style.cssText += ';' + style), style);
    await denied('type', { text: markers.invalid, file });
    await page.locator('#file').evaluate((input) => {
      input.style.opacity = '';
      input.style.visibility = '';
      input.style.filter = '';
    });
  }
  for (const attribute of ['inert', 'hidden', 'aria-hidden']) {
    await page
      .locator('body')
      .evaluate(
        (body, attribute) =>
          body.setAttribute(attribute, attribute === 'aria-hidden' ? 'true' : ''),
        attribute,
      );
    await denied('type', { text: markers.invalid, file });
    await page
      .locator('body')
      .evaluate((body, attribute) => body.removeAttribute(attribute), attribute);
  }
  await page.locator('body').evaluate((body) => (body.style.opacity = '0'));
  await denied('type', { text: markers.invalid, file });
  await page.locator('body').evaluate((body) => (body.style.opacity = ''));
  assert.equal(uploads.length, authorityCount);
  check('hidden inert filtered and transparent ancestor uploads denied');
  await page.locator('#file').evaluate((input) => {
    const fieldset = document.createElement('fieldset');
    fieldset.disabled = true;
    input.replaceWith(fieldset);
    fieldset.append(input);
  });
  await denied('type', { text: markers.invalid, file });
  await page.locator('#file').evaluate((input) => input.parentElement.replaceWith(input));
  check('disabled fieldset refuses attachment');
  await page.frameLocator('#child').locator('input[type=file]').waitFor({ state: 'visible' });
  await page.frameLocator('#child').locator('a[download]').waitFor({ state: 'visible' });
  const child = await page.locator('#child').boundingBox();
  await denied('type', {
    text: markers.invalid,
    file: { ...file, x: child.x + 30, y: child.y + 30 },
  });
  await denied('click', { gesture: 'downloadText', origin, x: child.x + 30, y: child.y + 75 });
  assert.equal(uploads.length, authorityCount);
  check('child document controls cannot receive top-level transfers');

  const before = uploads.length;
  await denied('type', {
    text: '',
    file: { ...file, name: 'oversize.bin', base64: Buffer.alloc(65537, 7).toString('base64') },
  });
  await denied('type', { text: '', file: { ...file, base64: '@@' + markers.invalid } });
  await denied('type', { text: '', file: { ...file, base64: 'AA' } });
  await denied('type', { text: markers.invalid, file: { ...file, name: '../private.txt' } });
  await denied('type', {
    text: markers.invalid,
    file: { ...file, origin: 'https://not-approved.invalid' },
  });
  assert.equal(uploads.length, before);
  check('oversize malformed noncanonical path and recipient denied');
  const take = async (id, gesture) =>
    call('click', { frame: await frame(), gesture, origin, ...(await point(id)) });
  assert.equal((await take('text', 'downloadText')).document.text, markers.download);
  const returned = await take('bytes', 'downloadBytes');
  assert.equal(returned.document.base64, binary.toString('base64'));
  assert.equal(returned.document.name, 'download.bin');
  assert.equal((await take('limit', 'downloadBytes')).document.bytes, 65536);
  check('authorized bounded download response and safe filename');
  const textPoint = await point('text');
  await page.locator('#text').evaluate((link) => (link.style.opacity = '0'));
  await denied('click', { gesture: 'downloadText', origin, ...textPoint });
  await page.locator('#text').evaluate((link) => (link.style.opacity = ''));
  await page.locator('body').evaluate((body) => (body.style.opacity = '0'));
  await denied('click', { gesture: 'downloadText', origin, ...textPoint });
  await page.locator('body').evaluate((body) => (body.style.opacity = ''));
  check('transparent download target and ancestor denied');
  const mutating = raw('click', {
    frame: await frame(),
    gesture: 'downloadText',
    origin,
    ...(await point('mutation')),
  });
  await Promise.race([
    mutationReady,
    new Promise((_, reject) =>
      setTimeout(() => reject(Error('Mutation fixture not reached')), 3000),
    ),
  ]);
  await page.locator('#mutation').evaluate((link) => (link.href = '/text'));
  mutationResponse.setHeader('Content-Type', 'text/plain');
  mutationResponse.end(markers.download);
  const changed = await mutating;
  assert.equal(changed.isError, true);
  assert(!JSON.stringify(changed).includes(markers.download));
  check('changed download target withholds late response');

  for (const [id, gesture] of [
    ['oversize', 'downloadBytes'],
    ['invalid-utf8', 'downloadText'],
    ['wrong-type', 'downloadText'],
    ['redirect', 'downloadBytes'],
    ['foreign', 'downloadBytes'],
  ])
    await denied('click', { gesture, origin, ...(await point(id)) });
  assert(!requests.includes('/redirect-target'));
  assert(!requests.includes('/foreign'));
  check('download overflow type UTF-8 redirect and foreign origin denied');
  const once = await frame();
  await call('type', { frame: once, text: 'once', file });
  for (let n = 0; n < 100 && uploads.length === before; n++)
    await new Promise((r) => setTimeout(r, 10));
  const reuse = await raw('type', { frame: once, text: markers.invalid, file });
  assert.equal(reuse.isError, true);
  check('upload frame is single-use');
  const stale = await frame();
  await call('navigate', { url: origin + '/agent?fresh=1' });
  assert.equal((await raw('type', { frame: stale, text: markers.invalid, file })).isError, true);
  check('navigation invalidates transfer frame');
  await call('navigate', { url: origin + '/agent' });
  await page.waitForURL(origin + '/agent');
  await page.waitForLoadState();
  const observed = await frame();
  await access(true);
  assert.equal((await raw('type', { frame: observed, text: markers.invalid, file })).isError, true);
  check('read-only change fences pending file transfer');
  await access(false);
  const delayed = raw('click', {
    frame: await frame(),
    gesture: 'downloadText',
    origin,
    ...(await point('pending')),
  });
  await Promise.race([
    pendingReady,
    new Promise((_, reject) =>
      setTimeout(() => reject(Error('Pending fixture not reached')), 3000),
    ),
  ]);
  await access(true);
  pendingResponse.setHeader('Content-Type', 'text/plain');
  pendingResponse.end(markers.download);
  const delayedResult = await delayed;
  assert.equal(delayedResult.isError, true);
  assert(!JSON.stringify(delayedResult).includes(markers.download));
  check('late download bytes withheld after read authority change');

  await call('close');
  await protocol.close();
  protocol = null;
  await context.close();
  context = null;
  const inspect = async (dir) => {
    for (const item of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, item.name);
      if (item.isDirectory()) await inspect(path);
      else {
        const bytes = await readFile(path);
        for (const marker of Object.values(markers))
          assert(!bytes.includes(marker), `Private marker in broker state ${item.name}`);
      }
    }
  };
  await inspect(state);
  for (const marker of Object.values(markers)) assert(!stderr.includes(marker));
  check('private markers absent from broker state and MCP stderr');
  report.uploads = uploads.length;
  report.downloadRequests = requests.filter((p) =>
    [
      '/text',
      '/bytes',
      '/limit',
      '/oversize',
      '/invalid-utf8',
      '/wrong-type',
      '/redirect',
    ].includes(p),
  ).length;
  report.success = true;
} catch (error) {
  report.error = String(error.message).slice(0, 700);
  process.exitCode = 1;
} finally {
  pendingResponse?.destroy();
  mutationResponse?.destroy();
  await protocol?.close().catch(() => {});
  await context?.close().catch(() => {});
  await new Promise((r) => server.close(r));
  await rm(profile, { recursive: true, force: true });
  console.log(JSON.stringify(report, null, 2));
}
