import { chromium } from 'playwright';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { mkdtemp, readFile, mkdir, writeFile, rm, access } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { createRig } from '../../experiments/benchmark/rig.mjs';
import { createSessionKey } from '../../src/session-key.js';
import { root, npmRoot, python } from '../runner/prepare.mjs';
import { safeEnv } from '../runner/processes.mjs';
export const capabilities = (id) =>
  id === 'agent-lanes'
    ? {
        execution: 'NOT_TESTED',
        declaredByProject: {
          authenticatedProfileReuse: true,
          exclusiveTabs: true,
          backgroundVirtualDisplay: true,
          maxAgents: 64,
        },
        evidence: 'pinned README; no disposable adapter executed',
      }
    : {
        screenshot: true,
        authentication: true,
        concurrency: true,
        dom: id !== 'agentlane' && id !== 'agentlane-persistent',
        policy: ['agentlane', 'agentlane-persistent'].includes(id),
        nativeSessionResume: id === 'agentlane-persistent',
        humanTakeover: ['agentlane', 'agentlane-persistent'].includes(id),
        physicalHuman: false,
        localBrowserConnection: true,
        headedOperation: true,
        multipleIndependentClients:
          id === 'stagehand'
            ? 'single SDK connection; harness Page multiplexing'
            : id === 'agent-lanes'
              ? 'not evaluated'
              : 'separate protocol processes',
        tabLevelIsolation: ['agentlane', 'agentlane-persistent'].includes(id)
          ? 'enforced opaque ownership'
          : 'not enforced/claimed by tested configuration',
        browserRestartRecovery:
          'not established by common adapter; AgentLane specialist fails closed',
        rawEvaluation: !id.startsWith('agentlane'),
        downloads: id.startsWith('agentlane') ? 'denied' : 'not evaluated',
        backgroundOperation:
          id === 'playwright-mcp'
            ? 'CDP mode tested; extension background/default-profile not tested'
            : 'see selected configuration and measured observation',
        exactDefaultHumanProfile: 'NOT_TESTED',
      };
export async function environment(id, fixture, config) {
  const box = config.box;
  let context, rig, stageBrowser, stagehand;
  const clients = [],
    pids = [];
  const started = performance.now();
  try {
    let endpoint;
    if (id.startsWith('agentlane')) {
      rig = await createRig(fixture.origin, {
        backend: 'agentlane',
        timeout: config.timeout,
        headed: config.headed,
        profileParent: box,
      });
      context = rig.context;
      await rig.call('close');
    } else if (id === 'stagehand') {
      const { localBrowser } = await import(
        pathToFileURL(join(npmRoot, '@browserbasehq/stagehand/dist/index.mjs')).href
      );
      stageBrowser = await localBrowser.launch({
        userDataDir: join(box, 'profile'),
        executablePath: chromium.executablePath(),
        headless: !config.headed,
        viewport: { width: 1100, height: 760 },
        deviceScaleFactor: 1,
      });
      stagehand = await (
        await import(pathToFileURL(join(npmRoot, '@browserbasehq/stagehand/dist/index.mjs')).href)
      ).Stagehand.create({ browser: stageBrowser });
      endpoint = stageBrowser.cdpUrl;
      if (!endpoint) throw Error('Stagehand did not return its owned CDP endpoint');
      context = (await chromium.connectOverCDP(endpoint)).contexts()[0];
    } else {
      const profile = join(box, 'profile');
      context = await chromium.launchPersistentContext(profile, {
        headless: !config.headed,
        channel: 'chromium',
        viewport: { width: 1100, height: 760 },
        deviceScaleFactor: 1,
        args: ['--remote-debugging-port=0'],
      });
      const port = await readFile(join(profile, 'DevToolsActivePort'), 'utf8');
      const [number, path] = port.trim().split('\n');
      endpoint = `ws://127.0.0.1:${number}${path}`;
    }
    if (endpoint && /^http:\/\/(127\.0\.0\.1|localhost):[0-9]+\/?$/.test(endpoint))
      endpoint = (await (await fetch(endpoint.replace(/\/$/, '') + '/json/version')).json())
        .webSocketDebuggerUrl;
    // Endpoints are generated from this run's owned browser; no endpoint/profile CLI option exists.
    if (endpoint && !/^ws:\/\/127\.0\.0\.1:\d+\/devtools\/browser\//.test(endpoint))
      throw Error('Not an owned loopback endpoint');
    const human = rig?.human2 || context.pages()[0] || (await context.newPage());
    await human.goto(fixture.origin + '/seed');
    await human.locator('input').fill('human-preserved');
    const oracle = await context.newCDPSession(human);
    const info = await oracle.send('SystemInfo.getProcessInfo').catch(() => null);
    const browserCDP = await context.browser().newBrowserCDPSession();
    const processInfo = await browserCDP.send('SystemInfo.getProcessInfo');
    const browserPid = processInfo.processInfo.find((p) => p.type === 'browser')?.id;
    const tabs = await browserCDP.send('Target.getTargets');
    const initialTargets = tabs.targetInfos.filter((t) => t.type === 'page').map((t) => t.targetId);
    const humanTarget = (await oracle.send('Target.getTargetInfo')).targetInfo.targetId;
    const initialVisibility = await human.evaluate(() => document.visibilityState);
    let humanSelected;
    if (rig)
      humanSelected = await rig.worker.evaluate(
        async (windowId) => (await chrome.tabs.query({ windowId, active: true }))[0]?.id,
        rig.metadata.humanWindow,
      );
    const env = {
      context,
      rig,
      human,
      browserCDP,
      browserPid,
      pids,
      clients,
      stageBrowser,
      endpoint,
      metadata: {
        browser: await browserCDP.send('Browser.getVersion'),
        startupMs: performance.now() - started,
        authenticationClass:
          'same disposable profile seeded before agent control; no cookie transfer; not a personal/default-profile test',
        boundary: ['stagehand', 'browser-use'].includes(id) ? 'native-sdk' : 'mcp-tool-result',
        configuration: id,
        clientModel:
          id === 'stagehand'
            ? 'one native SDK connection; independent per-task Page handles (harness multiplexing); not independent native connections'
            : 'independent protocol processes',
        viewport: { width: 1100, height: 760 },
        format: 'png',
      },
      async oraclePage(url) {
        for (let i = 0; i < 100; i++) {
          const page = context.pages().find((p) => p.url() === url);
          if (page) {
            await page.waitForLoadState('load');
            return page;
          }
          await new Promise((r) => setTimeout(r, 20));
        }
        throw Error('Fixture page did not appear at exact synthetic URL');
      },
      async humanInvariant() {
        const text = await human.locator('input').inputValue();
        let selected = null;
        if (rig)
          selected = await rig.worker.evaluate(
            async (windowId) => (await chrome.tabs.query({ windowId, active: true }))[0]?.id,
            rig.metadata.humanWindow,
          );
        return {
          inputPreserved: text === 'human-preserved',
          visibleAtBoundary: await human.evaluate(() => document.visibilityState),
          initialVisibility,
          visibilityCaveat:
            'Boundary observation, not continuous active-tab/window measurement; activation may be allowed by selected configuration',
          selectedTabPreserved: rig ? selected === humanSelected : null,
          humanTargetUnchanged:
            (await oracle.send('Target.getTargetInfo')).targetInfo.targetId === humanTarget,
          tabObservation: rig
            ? 'Chrome extension API'
            : 'not measured continuously; CDP page visibility is not active-tab state',
        };
      },
      async createClient(index) {
        const home = join(box, 'client-' + index);
        await mkdir(home, { recursive: true, mode: 0o700 });
        let c;
        if (id.startsWith('agentlane')) {
          const key = join(home, 'session.json');
          if (id === 'agentlane-persistent') {
            try {
              await access(key);
            } catch {
              await createSessionKey(key);
            }
          }
          c = await mcp(
            'src/mcp.js',
            [],
            safeEnv(home, {
              AGENTLANE_STATE_DIR: rig.bridgeState,
              ...(id === 'agentlane-persistent' ? { AGENTLANE_SESSION_FILE: key } : {}),
            }),
            true,
          );
        } else if (id === 'playwright-mcp')
          c = await mcp(
            join(npmRoot, '@playwright/mcp/cli.js'),
            ['--cdp-endpoint', endpoint, '--background', '--caps', 'vision', '--output-dir', home],
            safeEnv(home, { PWTEST_SOCKETS_DIR: join(box, 's') }),
          );
        else if (id === 'chrome-devtools-mcp')
          c = await mcp(
            join(npmRoot, 'chrome-devtools-mcp/out/Default/gen/src/bin/chrome-devtools-mcp.js'),
            ['--wsEndpoint', endpoint, '--no-usage-statistics', '--no-performance-crux'],
            safeEnv(home),
          );
        else if (id === 'stagehand')
          c = {
            sdk: stageBrowser,
            async disconnect() {
              if (config.job?.scenario === 'mutations') await stageBrowser.disconnect();
            },
          };
        else if (id === 'browser-use') c = await pythonClient(endpoint, home);
        c.index = index;
        c.id = id;
        if (c.pid) pids.push(c.pid);
        clients.push(c);
        return c;
      },
      async close() {
        await Promise.allSettled(clients.map((c) => c.disconnect()));
        if (stageBrowser) {
          await stageBrowser.close().catch(() => {});
          await browserCDP.send('Browser.close').catch(() => {});
        }
        if (rig) await rig.close();
        else await context.close().catch(() => {});
      },
    };
    return env;
  } catch (e) {
    await Promise.allSettled(clients.map((c) => c.disconnect()));
    await stageBrowser?.close().catch(() => {});
    await (rig ? rig.close() : context?.close())?.catch(() => {});
    throw e;
  }
}
async function mcp(path, args, env, agentlane = false) {
  const protocol = new Client({ name: 'browser-infrastructure-benchmark', version: '1.0.0' });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [resolve(root, path), ...args],
    env,
    cwd: env.HOME,
    stderr: 'pipe',
  });
  let stderr = '';
  transport.stderr?.on('data', (b) => {
    if (stderr.length < 50000) stderr += b;
  });
  let tools;
  try {
    await protocol.connect(transport);
    tools = (await protocol.listTools()).tools;
  } catch (error) {
    await protocol.close().catch(() => {});
    throw error;
  }
  return {
    protocol,
    transport,
    pid: transport.pid,
    tools: tools.map((t) => ({ name: t.name, schema: t.inputSchema })),
    agentlane,
    async call(name, args = {}) {
      const r = await protocol.callTool({ name, arguments: args }, undefined, { timeout: 30000 });
      if (r.isError) {
        const e = Error(r.content?.[0]?.text || 'MCP tool error');
        e.details = r.structuredContent;
        throw e;
      }
      return r;
    },
    async disconnect() {
      await protocol.close();
    },
    diagnostic: () => stderr.slice(-2000),
  };
}
async function pythonClient(endpoint, home) {
  const child = spawn(python, [join(root, 'benchmarks/adapters/browser-use.py'), endpoint, home], {
    env: safeEnv(home),
    cwd: home,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let n = 0,
    pending = new Map(),
    stderr = '';
  child.stderr.on('data', (b) => {
    if (stderr.length < 50000) stderr += b;
  });
  let ready, rejectReady;
  const starting = new Promise((a, b) => {
    ready = a;
    rejectReady = b;
  });
  const lines = createInterface({ input: child.stdout });
  lines.on('line', (line) => {
    let q;
    try {
      q = JSON.parse(line);
    } catch {
      return;
    }
    if (q.ready) return ready();
    const p = pending.get(q.id);
    if (!p) return;
    pending.delete(q.id);
    clearTimeout(p.timer);
    if (q.error || q.result?.error) p.reject(Error(q.error || q.result.error));
    else p.resolve(q.result);
  });
  child.on('error', rejectReady);
  child.on('exit', () => {
    rejectReady(Error('Browser Use exited: ' + stderr.slice(-1000)));
    for (const p of pending.values()) {
      clearTimeout(p.timer);
      p.reject(Error('Browser Use disconnected'));
    }
  });
  let timer;
  try {
    await Promise.race([
      starting,
      new Promise((_, r) => {
        timer = setTimeout(
          () => r(Error('Browser Use startup timeout: ' + stderr.slice(-1000))),
          30000,
        );
      }),
    ]);
  } catch (e) {
    child.kill('SIGTERM');
    throw e;
  } finally {
    clearTimeout(timer);
  }
  return {
    pid: child.pid,
    async request(op, args = {}) {
      const id = ++n;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(Error('Browser Use request timeout'));
        }, 30000);
        pending.set(id, { resolve, reject, timer });
        child.stdin.write(JSON.stringify({ id, op, ...args }) + '\n');
      });
    },
    async disconnect() {
      child.stdin.end(JSON.stringify({ id: ++n, op: 'stop' }) + '\n');
      await new Promise((r) => {
        child.once('exit', r);
        setTimeout(() => {
          child.kill('SIGTERM');
          r();
        }, 3000).unref();
      });
    },
  };
}
const text = (r) =>
  (r.content || [])
    .filter((c) => c.type === 'text')
    .map((c) => c.text)
    .join('\n');
export async function open(c, url) {
  if (c.agentlane) {
    await c.call('lane_open', { url });
    return;
  }
  if (c.id === 'stagehand') {
    c.page = await c.sdk.context.newPage(url);
    await c.page.setViewportSize(1100, 760);
    return;
  }
  if (c.id === 'browser-use') {
    await c.request('open', { url });
    return;
  }
  if (c.id === 'playwright-mcp') {
    await c.call('browser_tabs', { action: 'new', url });
    return;
  }
  const r = await c.call('new_page', { url, background: true });
  const t = text(r);
  c.pageId = pageIdForUrl(t, url);
}
export async function navigate(c, url) {
  if (c.agentlane) return c.call('lane_navigate', { url });
  if (c.id === 'stagehand') return c.page.goto(url);
  if (c.id === 'browser-use') return c.request('navigate', { url });
  if (c.id === 'playwright-mcp') return c.call('browser_navigate', { url });
  return c.call('navigate_page', { pageId: c.pageId, type: 'url', url });
}
export async function screenshot(c) {
  if (c.id === 'stagehand') return Buffer.from(await c.page.screenshot({ type: 'png' }));
  if (c.id === 'browser-use') {
    const r = await c.request('screenshot');
    const data =
      r.screenshot ||
      (r.output || '')
        .trim()
        .split('\n')
        .findLast((l) => /^[A-Za-z0-9+/=]+$/.test(l) && l.length > 100);
    if (!data) throw Error('Browser Use screenshot payload missing');
    return Buffer.from(data, 'base64');
  }
  const r = await c.call(
    c.agentlane
      ? 'lane_screenshot'
      : c.id === 'playwright-mcp'
        ? 'browser_take_screenshot'
        : 'take_screenshot',
    c.agentlane
      ? {}
      : c.id === 'playwright-mcp'
        ? { type: 'png', scale: 'css', fullPage: false }
        : { pageId: c.pageId, format: 'png', fullPage: false },
  );
  if (c.agentlane) c.frame = JSON.parse(r.content.find((x) => x.type === 'text').text).frame;
  const img = r.content.find((x) => x.type === 'image');
  if (!img) throw Error('No inline screenshot image; tool text: ' + text(r).slice(0, 200));
  return Buffer.from(img.data, 'base64');
}
export async function snapshot(c) {
  if (c.id === 'stagehand') return JSON.stringify(await c.page.snapshot());
  if (c.id === 'browser-use') return (await c.request('snapshot')).output;
  if (c.agentlane) throw Error('UNSUPPORTED: DOM/a11y inspection');
  return text(
    await c.call(
      c.id === 'playwright-mcp' ? 'browser_snapshot' : 'take_snapshot',
      c.id === 'playwright-mcp' ? {} : { pageId: c.pageId },
    ),
  );
}
export async function fill(c, value) {
  if (c.agentlane) {
    await screenshot(c);
    await c.call('lane_click', { frame: c.frame, x: 160, y: 90 });
    await screenshot(c);
    return c.call('lane_type', { frame: c.frame, text: value });
  }
  if (c.id === 'stagehand') return c.page.locator('#value').fill(value);
  if (c.id === 'browser-use') {
    await c.request('click', { x: 160, y: 90 });
    return c.request('type', { text: value });
  }
  if (c.id === 'playwright-mcp') return c.call('browser_type', { target: '#value', text: value });
  const s = await snapshot(c);
  c.field = s.match(/uid=([^\s]+).*textbox "Record value"/)?.[1];
  c.button = s.match(/uid=([^\s]+).*button "Commit record"/)?.[1];
  if (!c.field || !c.button) throw Error('Fixture controls missing from actual DevTools snapshot');
  return c.call('fill', { pageId: c.pageId, uid: c.field, value });
}
export async function commit(c) {
  if (c.agentlane) {
    await screenshot(c);
    return c.call('lane_click', { frame: c.frame, x: 130, y: 160 });
  }
  if (c.id === 'stagehand') return c.page.locator('#commit').click();
  if (c.id === 'browser-use') return c.request('click', { x: 130, y: 160 });
  if (c.id === 'playwright-mcp') return c.call('browser_click', { target: '#commit' });
  return c.call('click', { pageId: c.pageId, uid: c.button });
}

export function pageIdForUrl(text, url) {
  const line = text
    .split('\n')
    .find((line) => line.split(/\s+/).some((token) => token === url || token === '(' + url + ')'));
  const match = line?.match(/^\s*(\d+)[\s:]/);
  if (!match) throw Error('Exact fixture URL missing from DevTools page list');
  return Number(match[1]);
}
