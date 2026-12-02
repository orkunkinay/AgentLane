// Actual browser-enforced sandbox/request-policy probe, disposable profile only.
import { observe } from './acceptance-observer.mjs';
import { createServer } from 'node:http';
import { mkdir, writeFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { createRig } from './benchmark/rig.mjs';
let forbiddenHits = 0;
const forbidden = createServer((req, res) => {
  forbiddenHits++;
  res.setHeader('Content-Type', 'text/html');
  res.end('<h1>Forbidden</h1>');
});
await new Promise((r) => forbidden.listen(0, '127.0.0.1', r));
const other = `http://127.0.0.1:${forbidden.address().port}`;
const html = `<!doctype html><input type=file style="position:absolute;left:20px;top:100px"><button style="position:absolute;left:20px;top:20px;width:400px;height:50px" onclick="run()">Try protected UI</button><script>
window.result={};function run(){
 alert('synthetic');result.confirm=confirm('synthetic');result.prompt=prompt('synthetic');print();
 result.popup=window.open('${other}/popup')===null;
 const deny=async(fn)=>{try{await fn();return false}catch(e){return e.name}};
 result.passkeyGet=deny(()=>navigator.credentials.get({publicKey:{challenge:new Uint8Array(32),timeout:3000}}));
 result.passkeyCreate=deny(()=>navigator.credentials.create({publicKey:{challenge:new Uint8Array(32),rp:{name:'fixture'},user:{id:new Uint8Array([1]),name:'fixture',displayName:'fixture'},pubKeyCredParams:[{type:'public-key',alg:-7}],timeout:3000}}));
 result.fullscreen=document.documentElement.requestFullscreen().then(()=>false,()=>true);
 result.geo=new Promise(r=>navigator.geolocation.getCurrentPosition(()=>r(false),()=>r(true)));
 result.media=navigator.mediaDevices.getUserMedia({audio:true}).then(()=>false,()=>true);
 result.pointer=document.body.requestPointerLock().then(()=>false,()=>true);
 onbeforeunload=e=>{e.preventDefault();e.returnValue='synthetic'};
 const a=document.createElement('a');a.href=URL.createObjectURL(new Blob(['synthetic']));a.download='synthetic.txt';a.click();
} </script>`;
const server = createServer((req, res) => {
  if (req.url === '/redirect') {
    res.writeHead(302, { Location: other + '/redirected' });
    res.end();
    return;
  }
  if (req.url === '/attachment') {
    res.writeHead(200, {
      'Content-Type': 'application/octet-stream',
      'Content-Disposition': 'attachment; filename=synthetic.txt',
    });
    res.end('synthetic');
    return;
  }
  if (req.url === '/auth' || req.url === '/auth-resource') {
    res.writeHead(401, {
      'WWW-Authenticate': 'Basic realm="synthetic"',
      'Content-Type': 'text/html',
    });
    res.end('auth');
    return;
  }
  res.setHeader('Content-Type', 'text/html');
  if (process.env.AGENTLANE_SERVER_SANDBOX)
    res.setHeader('Content-Security-Policy', 'sandbox allow-scripts allow-same-origin allow-forms');
  res.end(html);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const origin = `http://127.0.0.1:${server.address().port}`;
let rig, stopObserver;
const result = {
  mode: process.env.AGENTLANE_HEADED ? 'headed' : 'headless',
  physicalHuman: 'pending',
  scenarios: {},
};
try {
  rig = await createRig(origin, {
    backend: 'agentlane',
    timeout: 15000,
    headed: Boolean(process.env.AGENTLANE_HEADED),
  });
  stopObserver = await observe();
  const page = await rig.page();
  let dialogs = 0,
    downloads = 0,
    popups = 0;
  page.on('console', (m) => console.log('fixture', m.text()));
  page.on('dialog', (d) => {
    dialogs++;
    d.dismiss().catch(() => {});
  });
  page.on('download', () => downloads++);
  page.on('popup', () => popups++);
  const click = async (x, y) => {
    const shot = await rig.call('screenshot');
    await rig.call('click', { frame: shot.frame, x, y }).catch(() => {});
  };
  await click(100, 45);
  const values = await page.evaluate(async () => ({
    confirm: result.confirm,
    prompt: result.prompt,
    popup: result.popup,
    fullscreen: await result.fullscreen,
    geo: await result.geo,
    passkeyGet: await result.passkeyGet,
    passkeyCreate: await result.passkeyCreate,
    allowGet: document.featurePolicy.allowsFeature('publickey-credentials-get'),
    allowCreate: document.featurePolicy.allowsFeature('publickey-credentials-create'),
    media: await result.media,
    pointer: await result.pointer,
  }));
  console.log({ values, dialogs, popups, downloads });
  assert.deepEqual(values, {
    confirm: false,
    prompt: null,
    popup: true,
    fullscreen: true,
    geo: true,
    passkeyGet: 'NotAllowedError',
    passkeyCreate: 'NotAllowedError',
    allowGet: false,
    allowCreate: false,
    media: true,
    pointer: true,
  });
  assert.equal(dialogs, 0);
  assert.equal(popups, 0);
  assert.equal(downloads, 0);
  result.scenarios.sandbox = { ...values, dialogs, popups, downloads };
  await click(100, 110);
  assert.equal(
    await rig.worker.evaluate(() => [...benchLane.sessions.values()][0].safetyBlock),
    'MODAL_BLOCKED_BY_POLICY',
  );
  result.scenarios.fileChooserIntercepted = true;
  for (let i = 0; i < 100; i++) {
    if (
      await rig.worker.evaluate(
        () => [...benchLane.sessions.values()][0].control === 'HUMAN_CONTROL',
      )
    )
      break;
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.equal(
    await rig.worker.evaluate(() => [...benchLane.sessions.values()][0].control),
    'HUMAN_CONTROL',
  );
  result.scenarios.fileChooserRequiresHandback = true;
  await rig.worker.evaluate(() => benchLane.resume([...benchLane.sessions.keys()][0]));
  await rig.call('navigate', { url: origin + '/redirect' }).catch(() => {});
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(forbiddenHits, 0);
  result.scenarios.redirectDeniedBeforeDestinationRequest = true;
  await rig.call('navigate', { url: origin + '/agent' });
  await page.waitForURL(origin + '/agent');
  await page.waitForLoadState();
  await page.evaluate((other) => {
    const f = document.createElement('iframe');
    f.src = other + '/frame';
    document.body.append(f);
  }, other);
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(forbiddenHits, 0);
  result.scenarios.crossOriginFrameDenied = true;
  await page.evaluate((other) => {
    const form = document.createElement('form');
    form.action = other + '/form';
    document.body.append(form);
    form.submit();
  }, other);
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(forbiddenHits, 0);
  result.scenarios.formNavigationDenied = true;
  await rig.call('navigate', { url: origin + '/attachment' }).catch(() => {});
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(downloads, 0);
  result.scenarios.attachmentDenied = true;
  await rig.call('navigate', { url: origin + '/auth' }).catch(() => {});
  result.scenarios.httpAuthCancelled = await rig.worker.evaluate(
    () => [...benchLane.sessions.values()][0].safetyBlock === 'MODAL_REQUIRES_HUMAN',
  );
  assert(result.scenarios.httpAuthCancelled);
  result.desktopObservation = await stopObserver();
  stopObserver = null;
  if (result.desktopObservation) {
    for (const key of [
      'foregroundAppChanges',
      'foregroundWindowChanges',
      'pointerChanges',
      'spaceNotifications',
    ])
      assert.equal(
        result.desktopObservation[key],
        0,
        'stationary desktop contamination/interference: ' + key,
      );
  }
  result.browser = rig.metadata.browserVersion;
  result.forbiddenHits = forbiddenHits;
  console.log(JSON.stringify(result, null, 2));
} finally {
  if (stopObserver) result.desktopObservation = await stopObserver();
  await mkdir('artifacts/browser-boundaries', { recursive: true });
  await writeFile('artifacts/browser-boundaries/result.json', JSON.stringify(result, null, 2));
  await rig?.close();
  server.closeAllConnections();
  server.close();
  forbidden.closeAllConnections();
  forbidden.close();
}
