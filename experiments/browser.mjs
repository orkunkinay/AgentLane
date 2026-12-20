import { fixtureBrowserEnvironment, registerFixtureNativeHost } from './native-host-fixture.mjs';
import { chromium } from 'playwright';
import { mkdtemp, rm, mkdir, writeFile, cp, appendFile, chmod, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createServer } from 'node:http';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';

// Synthetic session values remain local; never accesses a real profile.
const fixture = `<!doctype html><style>body{margin:0;font:24px system-ui}input{position:absolute;left:40px;top:60px;width:320px;height:40px}button{position:absolute;left:40px;top:140px;width:180px;height:50px}canvas{position:absolute;top:250px}#result{position:absolute;top:210px}#long{height:2500px}</style><input aria-label="Text"><button onclick="document.querySelector('#result').textContent='Saved '+document.querySelector('input').value">Save</button><div id="result"></div><button id="menu" style="left:400px;top:60px;width:220px" onclick="document.querySelector('#option').hidden=false">Open actions</button><button id="option" hidden style="left:400px;top:140px;width:220px" onclick="document.querySelector('#result').textContent='Ready';this.hidden=true">Mark ready</button><a style="position:absolute;left:750px;top:70px" href="/next">Continue</a><a href="/next" target="_blank" style="position:absolute;left:750px;top:500px">New window</a><a href="/report" download="report.txt" style="position:absolute;left:480px;top:530px">Download report</a><a href="/binary" download="fixture.bin" style="position:absolute;left:750px;top:550px">Bytes</a><div draggable="true" style="position:absolute;left:480px;top:580px" ondragstart="event.dataTransfer.setData('text/plain','moved')">Move</div><div id="drop" style="position:absolute;left:680px;top:580px" ondragover="event.preventDefault()" ondrop="this.textContent=event.dataTransfer.getData('text/plain')">Drop here</div><input id="upload" type="file" onchange="fetch('/upload',{method:'POST',body:this.files[0]})" style="left:480px;top:470px"><div id="hover" style="position:absolute;left:420px;top:350px;width:200px;height:80px" onmouseenter="this.textContent='Hovered'" onclick="this.textContent='Clicked'">Idle</div><div contenteditable="true" id="editor" style="position:absolute;left:350px;top:260px;width:400px;height:80px"><b>Draft</b></div><canvas width="300" height="150"></canvas><div id="long"></div><script>window.trusted=[];for(const t of ['click','keydown','input','wheel'])addEventListener(t,e=>trusted.push({type:t,trusted:e.isTrusted}));let c=document.querySelector('canvas').getContext('2d');c.fillStyle='teal';c.fillRect(0,0,300,150);c.fillStyle='white';c.fillText('Real compositor pixels',20,60);</script>`;
const receivedUploads = [];
const server = createServer((req, res) => {
  if (req.url === '/upload' && req.method === 'POST') {
    const body = [];
    req.on('data', (chunk) => {
      body.push(chunk);
    });
    req.on('end', () => {
      receivedUploads.push(Buffer.concat(body));
      res.end('ok');
    });
    return;
  }
  if (req.url === '/binary') {
    res.setHeader('Content-Type', 'application/octet-stream');
    res.end(Buffer.from([0, 255, 128, 10]));
  } else if (req.url === '/report') {
    res.setHeader('Content-Type', 'text/plain');
    res.end('Synthetic report');
  } else if (req.url === '/seed') {
    res.setHeader('Set-Cookie', 'agentlane_fixture=local-session; HttpOnly; SameSite=Lax; Path=/');
    res.end('Synthetic human session established');
  } else if (req.url === '/auth') {
    res.setHeader('Content-Type', 'text/plain');
    res.end(
      req.headers.cookie?.includes('agentlane_fixture=local-session')
        ? 'AUTHENTICATED'
        : 'LOGGED OUT',
    );
  } else if (req.url === '/next') {
    res.setHeader('Content-Type', 'text/html');
    res.end(
      req.headers.cookie?.includes('agentlane_fixture=local-session')
        ? '<h1>Authenticated next page</h1>'
        : 'Logged out',
    );
  } else {
    res.setHeader('Content-Type', 'text/html');
    res.end(fixture);
  }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const origin = `http://127.0.0.1:${server.address().port}`;
const profile = await mkdtemp(join(tmpdir(), 'agentlane-experiment-'));
let context;
let bridge;
let observer;
const nativeEvents = [];
const operationStates = [];
await (async () => {
  try {
    const extension = join(profile, 'test-extension');
    await cp(resolve(process.env.AGENTLANE_TEST_EXTENSION || 'extension'), extension, {
      recursive: true,
    });
    await appendFile(
      join(extension, 'worker.js'),
      '\nglobalThis.testLane = lane; globalThis.testConnect = connect; globalThis.testPort = () => port; chrome.runtime.onConnect.addListener(()=>{}); // Instrumented disposable test build only\n',
    );
    const opts = {
      env: await fixtureBrowserEnvironment(profile),
      chromiumSandbox: true,
      headless: !process.env.AGENTLANE_HEADED,
      channel: 'chromium',
      args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
    };
    if (process.env.AGENTLANE_CHROME) {
      delete opts.channel;
      opts.executablePath = process.env.AGENTLANE_CHROME;
    }
    context = await chromium.launchPersistentContext(profile, opts);
    const human = context.pages()[0];
    await human.goto(origin + '/seed');
    await human.goto(origin + '/');
    const worker = context.serviceWorkers()[0] || (await context.waitForEvent('serviceworker'));
    const init = await worker.evaluate(
      async ({ origin }) => {
        const lane = globalThis.testLane;
        const w = await chrome.windows.create({
          url: chrome.runtime.getURL('anchor.html'),
          focused: false,
          type: 'normal',
          state: 'normal',
          left: 0,
          top: 0,
          width: 1100,
          height: 760,
        });
        lane.configure(w.id, [origin]);
        globalThis.testLane = lane;
        return { version: navigator.userAgent, windowId: w.id };
      },
      { origin },
    );
    if (process.env.AGENTLANE_NATIVE || process.env.AGENTLANE_MCP) {
      const id = new URL(worker.url()).host;
      const hosts = join(profile, 'NativeMessagingHosts');
      await mkdir(hosts, { recursive: true });
      const state = join(profile, 'bridge');
      const launcher = join(profile, 'host-launcher');
      const quote = (s) => "'" + s.replaceAll("'", "'\\''") + "'";
      await writeFile(
        launcher,
        `#!/bin/sh\nAGENTLANE_STATE_DIR=${quote(state)} exec ${quote(process.execPath)} ${quote(resolve('src/native-host.js'))} \"$@\"\n`,
        { mode: 0o700 },
      );
      await chmod(launcher, 0o700);
      await registerFixtureNativeHost({
        profile,
        extensionId: id,
        launcher,
        stateDir: state,
        script: resolve('src/native-host.js'),
      });
      await worker.evaluate(() => {
        globalThis.testLane.documentConsent = true;
        globalThis.testConnect();
        globalThis.testPort().onDisconnect.addListener(() => {
          globalThis.testNativeError = chrome.runtime.lastError?.message;
        });
      });
      for (let i = 0; i < 100; i++) {
        try {
          await stat(join(state, 'browser.sock'));
          break;
        } catch {
          await new Promise((r) => setTimeout(r, 30));
        }
      }
      const nativeError = await worker.evaluate(() => globalThis.testNativeError);
      if (nativeError) throw Error('Native connect: ' + nativeError);
      process.env.AGENTLANE_STATE_DIR = state;
      if (process.env.AGENTLANE_MCP) {
        const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
        const { StdioClientTransport } = await import('@modelcontextprotocol/sdk/client/stdio.js');
        const protocol = new Client({ name: 'agentlane-live-test', version: '1.0' });
        await protocol.connect(
          new StdioClientTransport({
            command: process.execPath,
            args: [resolve('src/mcp.js')],
            env: { ...process.env, AGENTLANE_STATE_DIR: state },
          }),
        );
        bridge = {
          call: async (op, args) => {
            const r = await protocol.callTool({ name: 'lane_' + op, arguments: args });
            if (r.isError) throw Error(r.content[0].text);
            if (op === 'screenshot' && args?.format !== 'structure')
              return {
                ...JSON.parse(r.content[1].text),
                data: r.content[0].data,
                mimeType: r.content[0].mimeType,
              };
            return JSON.parse(r.content[0].text);
          },
          close: () => protocol.close(),
        };
      } else {
        const { BrowserClient } = await import('../src/client.js');
        bridge = new BrowserClient();
        await bridge.connect();
      }
    }
    const call = async (op, args = {}) => {
      if (process.env.AGENTLANE_VERBOSE) process.stderr.write('experiment: ' + op + '\n');
      let deadline;
      try {
        const result = await Promise.race([
          bridge
            ? bridge.call(op, args)
            : worker.evaluate(
                async ({ op, args }) =>
                  globalThis.testLane.run({ session: 'experiment', op, args }),
                { op, args },
              ),
          new Promise((_, reject) => {
            deadline = setTimeout(() => reject(Error('Timed out: ' + op)), 8000);
          }),
        ]);
        if (process.env.AGENTLANE_HEADED)
          operationStates.push({
            op,
            windows: await worker.evaluate(() => chrome.windows.getAll()),
          });
        return result;
      } finally {
        clearTimeout(deadline);
      }
    };
    // Real native/OS focus is outside a headless experiment's observable surface.
    if (process.env.AGENTLANE_OBSERVER) {
      observer = spawn(resolve(process.env.AGENTLANE_OBSERVER), [], {
        stdio: ['ignore', 'pipe', 'inherit'],
      });
      let partial = '';
      observer.stdout.on('data', (chunk) => {
        partial += chunk;
        let n;
        while ((n = partial.indexOf('\n')) >= 0) {
          nativeEvents.push(JSON.parse(partial.slice(0, n)));
          partial = partial.slice(n + 1);
        }
      });
      await new Promise((r) => observer.stdout.once('data', r));
    }
    const before = await worker.evaluate(async () => ({
      windows: await chrome.windows.getAll(),
      tabs: await chrome.tabs.query({ active: true }),
    }));
    await call('open', { url: origin + '/auth' });
    let agent;
    for (let i = 0; i < 200; i++) {
      agent = context.pages().find((p) => p.url() === origin + '/auth');
      if (agent) break;
      await new Promise((r) => setTimeout(r, 20));
    }
    assert(agent, 'Agent page discovered by fixture URL, excluding delayed anchor events');
    await agent.waitForLoadState();
    assert.equal(await agent.locator('body').innerText(), 'AUTHENTICATED');
    await call('navigate', { url: origin + '/' });
    await agent.waitForURL(origin + '/');
    await agent.waitForLoadState();
    await human.locator('input:not([type=file])').fill('human-keeps-this');
    async function act(op, args) {
      const shot = await call('screenshot');
      assert(Buffer.from(shot.data, 'base64').subarray(1, 4).equals(Buffer.from('PNG')));
      return call(op, { ...args, frame: shot.frame });
    }
    if (process.env.AGENTLANE_MCP) {
      const structure = await call('screenshot', { format: 'structure' });
      assert.ok(structure.roles.some((node) => node.role === 'button'));
      assert.ok(structure.roles.length <= 128);
      assert.ok(
        structure.roles.every((node) => Object.keys(node).sort().join(',') === 'depth,parent,role'),
      );
    }
    await act('click', { x: 100, y: 80 });
    await act('type', { text: 'agent-only' });
    await act('click', { x: 100, y: 165 });
    assert.equal(await agent.locator('#result').innerText(), 'Saved agent-only');
    assert.equal(await human.locator('input:not([type=file])').inputValue(), 'human-keeps-this');
    if (process.env.AGENTLANE_MCP) {
      const download = await act('click', { gesture: 'downloadText', origin, x: 500, y: 545 });
      assert.deepEqual(download.document, {
        name: 'report.txt',
        bytes: 16,
        text: 'Synthetic report',
      });
      await act('click', { gesture: 'drag', origin, x: 500, y: 592, endX: 707, endY: 592 });
      assert.equal(await agent.locator('#drop').innerText(), 'moved');
      assert.equal(await human.locator('#drop').innerText(), 'Drop here');
      const file = { name: 'note.txt', origin, x: 520, y: 490 };
      await assert.rejects(
        act('type', {
          text: 'must not transfer',
          file: { ...file, origin: 'https://unapproved.example' },
        }),
        /approved/,
      );
      const uploaded = agent.waitForResponse(
        (r) => r.url() === origin + '/upload' && r.status() === 200,
      );
      await act('type', { text: 'synthetic attachment', file });
      await uploaded;
      assert.deepEqual(receivedUploads, [Buffer.from('synthetic attachment')]);
      const content = await agent.locator('#upload').evaluate(async (input) => ({
        name: input.files[0].name,
        body: await input.files[0].text(),
      }));
      assert.deepEqual(content, { name: 'note.txt', body: 'synthetic attachment' });
      const binary = await act('click', { gesture: 'downloadBytes', origin, x: 775, y: 562 });
      assert.deepEqual(binary.document, { name: 'fixture.bin', bytes: 4, base64: 'AP+ACg==' });
      const binaryFile = { ...file, name: 'fixture.bin', base64: binary.document.base64 };
      await assert.rejects(act('type', { text: '', file: { ...binaryFile, base64: '@@@' } }));
      const posted = agent.waitForResponse(
        (r) => r.url() === origin + '/upload' && r.status() === 200,
      );
      await act('type', { text: '', file: binaryFile });
      await posted;
      assert.deepEqual(receivedUploads, [
        Buffer.from('synthetic attachment'),
        Buffer.from([0, 255, 128, 10]),
      ]);
      const largest = Buffer.alloc(65536, 0xff);
      const lastPosted = agent.waitForResponse(
        (r) => r.url() === origin + '/upload' && r.status() === 200,
      );
      await act('type', { text: '', file: { ...binaryFile, base64: largest.toString('base64') } });
      await lastPosted;
      assert.deepEqual(receivedUploads.at(-1), largest);
      assert.equal(await human.locator('#upload').evaluate((input) => input.files.length), 0);
      await act('click', { x: 460, y: 380, gesture: 'hover' });
      assert.equal(await agent.locator('#hover').innerText(), 'Hovered');
      assert.equal(await human.locator('#hover').innerText(), 'Idle');
    }
    await act('click', { x: 460, y: 280 });
    await act('type', { text: ' revision' });
    assert.match(await agent.locator('#editor').innerText(), /revision/);
    assert.equal(await human.locator('#editor').innerText(), 'Draft');
    assert.equal(await human.locator('input:not([type=file])').inputValue(), 'human-keeps-this');
    await act('click', { x: 480, y: 85 });
    await agent.locator('#option').waitFor({ state: 'visible' });
    await act('click', { x: 480, y: 165 });
    assert.equal(await agent.locator('#result').innerText(), 'Ready');
    if (process.env.AGENTLANE_MCP) {
      const count = context.pages().length;
      await act('click', { gesture: 'followHere', origin, x: 800, y: 515 });
      assert.equal(context.pages().length, count);
    } else await act('click', { x: 800, y: 80 });
    await agent.waitForURL(origin + '/next');
    assert.equal(await agent.locator('h1').innerText(), 'Authenticated next page');
    await call('navigate', { url: origin + '/' });
    await agent.waitForURL(origin + '/');
    await agent.waitForLoadState();
    await act('click', { x: 100, y: 80 });
    await act('type', { text: 'workflow complete' });
    await act('click', { x: 100, y: 165 });
    const visibleShot = await call('screenshot');
    await mkdir('artifacts', { recursive: true });
    await writeFile('artifacts/workflow.png', Buffer.from(visibleShot.data, 'base64'));
    const navigationProbes = [];
    if (process.env.AGENTLANE_NAVIGATION_PROBE) {
      for (const kind of ['iframe', 'history']) {
        // Keep the first capture in flight until a real navigation reaches the lane.
        // This verifies recapture after an observed change independent of renderer timing.
        await worker.evaluate((kind) => {
          const lane = globalThis.testLane;
          const original = lane.command.bind(lane);
          globalThis.restoreProbeCommand = () => {
            lane.command = original;
          };
          let scheduled = false;
          lane.command = async (session, method, params) => {
            const result = await original(session, method, params);
            if (method === 'Page.captureScreenshot' && !scheduled) {
              scheduled = true;
              const before = session.navigationRevision;
              const expression =
                kind === 'iframe'
                  ? "new Promise(resolve=>{const child=document.createElement('iframe');child.src='/?child-probe=1';child.onload=resolve;document.body.append(child);})"
                  : "history.replaceState(null,'',location.pathname+'?history-probe=1')";
              const navigation = await original(session, 'Runtime.evaluate', {
                expression,
                awaitPromise: true,
              });
              if (navigation.exceptionDetails)
                throw Error('Navigation probe could not change the document');
              const deadline = performance.now() + 1500;
              while (session.navigationRevision === before && performance.now() < deadline)
                await new Promise((resolve) => setTimeout(resolve, 10));
              if (session.navigationRevision === before)
                throw Error('Navigation probe event did not reach the lane');
            }
            return result;
          };
        }, kind);
        try {
          const observed = await call('screenshot');
          assert(observed.captureAttempts >= 2, kind + ' navigation must cause recapture');
          await call('scroll', { frame: observed.frame, x: 600, y: 450, deltaX: 0, deltaY: 50 });
          navigationProbes.push({
            kind,
            captureAttempts: observed.captureAttempts,
            inputAccepted: true,
          });
        } finally {
          await worker.evaluate(() => globalThis.restoreProbeCommand());
        }
      }
    }
    await act('scroll', { x: 600, y: 450, deltaX: 0, deltaY: 300 });
    await agent.waitForFunction(() => scrollY > 0, {}, { timeout: 5000 });
    if (process.env.AGENTLANE_KEY_PROBE) {
      const keyResults = [];
      for (const key of ['Enter', 'Escape', 'Backspace', 'ArrowDown', 'Tab']) {
        await worker.evaluate(
          async (id) => chrome.windows.update(id, { focused: true }),
          before.tabs.find((t) => t.windowId !== init.windowId).windowId,
        );
        // Deliberately bypass production key allowlist to reproduce the unsafe Tab boundary.
        await worker.evaluate(async (key) => {
          const s = globalThis.testLane.sessions.get('experiment');
          const code = { Enter: 13, Escape: 27, Backspace: 8, ArrowDown: 40, Tab: 9 }[key];
          for (const type of ['rawKeyDown', 'keyUp'])
            await globalThis.testLane.command(s, 'Input.dispatchKeyEvent', {
              type,
              key,
              windowsVirtualKeyCode: code,
            });
        }, key);
        keyResults.push({ key, windows: await worker.evaluate(() => chrome.windows.getAll()) });
      }
      console.log(JSON.stringify(keyResults, null, 2));
      await writeFile('artifacts/key-probe.json', JSON.stringify(keyResults, null, 2));
      return;
    }
    const trusted = await agent.evaluate(() => window.trusted);
    assert(trusted.some((e) => e.type === 'click' && e.trusted));
    assert(trusted.some((e) => e.type === 'input' && e.trusted));
    const rounds = Number(process.env.AGENTLANE_ROUNDS || 30);
    assert(Number.isInteger(rounds) && rounds > 0 && rounds <= 10000);
    let recreatedTabs = 0;
    for (let i = 0; i < rounds; i++) {
      if (process.env.AGENTLANE_DURABILITY && i > 0 && i % 25 === 0) {
        await call('close');
        await call('open', { url: origin + '/' });
        recreatedTabs++;
        for (let j = 0; j < 200; j++) {
          agent = context
            .pages()
            .find((p) => p !== human && !p.isClosed() && p.url() === origin + '/');
          if (agent) break;
          await new Promise((r) => setTimeout(r, 20));
        }
        assert(agent, 'Recreated owned target discovered');
        await agent.waitForLoadState();
      } else if (process.env.AGENTLANE_DURABILITY && i > 0 && i % 10 === 0) {
        await call('navigate', { url: origin + '/?round=' + i });
        await agent.waitForURL(origin + '/?round=' + i);
        await agent.waitForLoadState();
      }
      await Promise.all([
        human.locator('input:not([type=file])').fill('human-' + i),
        act('key', { key: 'ArrowDown' }),
      ]);
      assert.equal(await human.locator('input:not([type=file])').inputValue(), 'human-' + i);
    }
    const shot = await call('screenshot');
    await assert.rejects(call('click', { x: 1, y: 1, frame: crypto.randomUUID() }), /Stale/);
    await assert.rejects(call('navigate', { url: 'https://unapproved.example/' }), /approved/);
    await assert.rejects(
      call('Runtime.evaluate', { expression: 'document.cookie' }),
      /Unsupported|not found|Unknown|Invalid/i,
    );
    await mkdir('artifacts', { recursive: true });
    await writeFile('artifacts/agent.png', Buffer.from(shot.data, 'base64'));
    const after = await worker.evaluate(async () => ({
      windows: await chrome.windows.getAll(),
      tabs: await chrome.tabs.query({ active: true }),
    }));
    const humanWindow = before.tabs.find((t) => t.windowId !== init.windowId)?.windowId;
    assert(humanWindow, 'Human fixture window known');
    assert.equal(
      after.tabs.find((t) => t.windowId === humanWindow)?.id,
      before.tabs.find((t) => t.windowId === humanWindow)?.id,
    );
    if (observer) {
      observer.kill();
      assert.equal(
        nativeEvents.length,
        1,
        'No foreground PID, pointer or Space change during measured workload',
      );
    }
    const report = {
      ...init,
      mode: opts.headless ? 'headless' : 'headed',
      backend: bridge
        ? process.env.AGENTLANE_MCP
          ? 'MCP stdio + native messaging + Unix socket + real chrome.debugger'
          : 'native messaging + Unix socket + real chrome.debugger'
        : 'real chrome.debugger extension API',
      syntheticHttpOnlySession: true,
      visualCoordinateWorkflow: true,
      trustedClickAndText: true,
      contentEditableMutationIsolated: true,
      concurrentRendererRounds: rounds,
      recreatedTabs,
      dynamicMenuAndLinkNavigation: true,
      navigationProbes,
      humanFieldUnchanged: true,
      humanSelectedTabPreserved: true,
      nativeMonitor: observer
        ? { sampleMs: 10, changes: nativeEvents.length - 1, events: nativeEvents }
        : 'NOT RUN',
      osKeyboardMouseSpaces: 'Physical human participation NOT TESTED',
      realExistingAccount: 'NOT TESTED',
    };
    console.log(JSON.stringify(report, null, 2));
    await writeFile('artifacts/browser-report.json', JSON.stringify(report, null, 2) + '\n');
    await call('close');
    await worker.evaluate(() =>
      globalThis.testLane.configure(globalThis.testLane.windowId, [], 'any'),
    );
    const otherOrigin = origin.replace('127.0.0.1', 'localhost');
    for (const url of [
      'file:///private',
      'chrome://settings',
      'javascript:alert(1)',
      'https://user:pass@example.com',
    ]) {
      await assert.rejects(call('open', { url }));
    }
    await call('open', { url: otherOrigin + '/' });
    await call('navigate', { url: origin + '/any-mode' });
    for (const url of [
      'file:///private',
      'chrome://settings',
      'data:text/html,hi',
      'https://user:pass@example.com',
    ]) {
      await assert.rejects(call('navigate', { url }));
    }
    await call('close');
    console.log(
      'Explicit any policy: cross-origin HTTP open/navigation passed; unsafe URLs rejected.',
    );
  } catch (e) {
    await mkdir('artifacts', { recursive: true });
    let windows;
    try {
      windows = await context.serviceWorkers()[0].evaluate(() => chrome.windows.getAll());
    } catch {}
    await writeFile(
      'artifacts/browser-failure.json',
      JSON.stringify({ message: e.message, nativeEvents, windows, operationStates }, null, 2),
    );
    throw e;
  } finally {
    await bridge?.close();
    observer?.kill();
    await context?.close();
    server.close();
    await rm(profile, { recursive: true, force: true });
  }
})();
