import { stageExtension } from '../stage-fixture.mjs';
import { prepareReadinessTrace } from '../native-readiness-trace.mjs';
import { fixtureBrowserEnvironment, registerFixtureNativeHost } from '../native-host-fixture.mjs';
import { chromium } from 'playwright';
import { mkdtemp, mkdir, writeFile, chmod, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
const root = resolve(import.meta.dirname, '../..');
const quote = (s) => "'" + s.replaceAll("'", "'\\''") + "'";
// Installed only in a disposable, instrumented copy. Hold a cold worker
// after it reads its witness so a test can deliver real Chrome events.
function holdWitnessRead() {
  const store = chrome.storage.session;
  const get = store.get.bind(store);
  store.get = async (...keys) => {
    const result = await get(...keys);
    if (keys[0] === 'continuity' || (Array.isArray(keys[0]) && keys[0].includes('continuity'))) {
      store.get = get;
      if (!result.continuity) return result;
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(Error('Recovery barrier timed out')), 30000);
        globalThis.benchFinishRestore = () => {
          clearTimeout(timer);
          resolve();
          return runtimeReady;
        };
      });
    }
    return result;
  };
}
export async function createRig(origin, options) {
  const sourceRoot = resolve(options.sourceRoot ?? root);
  const profile = await mkdtemp(join(tmpdir(), 'al-bench-'));
  let context, protocol, cdp, agent, transport, bridgeState, nativePidFile, admissionTrace;
  let readiness;
  const traceDirectory = process.env.AGENTLANE_FIXTURE_TRACE_DIR;
  if (traceDirectory) readiness = await prepareReadinessTrace(profile);
  try {
    const extension = join(profile, 'extension');
    const supplied = sourceRoot === root && process.env.AGENTLANE_TEST_EXTENSION;
    const bundle = supplied ? resolve(supplied) : join(sourceRoot, 'extension');
    const evidence = await stageExtension(
      bundle,
      extension,
      (readiness?.workerSource ?? '') +
        '\nglobalThis.benchLane=lane; globalThis.benchConnect=connect; globalThis.benchDisconnect=()=>port.disconnect(); globalThis.benchBridge=()=>bridge;\n' +
        (options.retireNativePort ? 'globalThis.benchRetirePort=()=>retirePort();\n' : '') +
        (options.holdWitnessRead ? '(' + holdWitnessRead.toString() + ')();\n' : ''),
      { record: options.recordExtension },
    );
    context = await chromium.launchPersistentContext(profile, {
      env: await fixtureBrowserEnvironment(profile),
      chromiumSandbox: true,
      headless: !options.headed,
      channel: 'chromium',
      viewport: { width: 1100, height: 760 },
      args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
    });
    context.setDefaultTimeout(options.timeout);
    const human = context.pages()[0];
    await human.goto(origin + '/seed');
    const human2 = await context.newPage();
    await human2.goto(origin + '/human-two');
    const worker = context.serviceWorkers()[0] || (await context.waitForEvent('serviceworker'));
    const { windowId, humanWindow } = await worker.evaluate(async (origin) => {
      const humanWindow = (await chrome.tabs.query({}))[0].windowId;
      const w = await chrome.windows.create({
        url: chrome.runtime.getURL('anchor.html'),
        focused: false,
        type: 'normal',
        state: 'normal',
        width: 1100,
        height: 760,
      });
      globalThis.benchLane.configure(w.id, [origin]);
      await chrome.storage.local.set({ startingPolicy: { mode: 'selected', websites: [origin] } });
      return { windowId: w.id, humanWindow };
    }, origin);
    let call;
    if (options.backend === 'agentlane') {
      const state = join(profile, 'bridge'),
        hosts = join(profile, 'NativeMessagingHosts'),
        launcher = join(profile, 'host');
      await mkdir(hosts, { recursive: true });
      nativePidFile = join(profile, 'native-host.pid');
      const nativeLog = join(profile, 'native-stderr.log');
      let preload = readiness ? `--import ${quote(readiness.preload)} ` : '';
      if (options.traceAdmission) {
        admissionTrace = join(profile, 'admission.jsonl');
        const preloadPath = join(profile, 'trace-admission.mjs');
        const tracer = new URL('./admission-trace.mjs', import.meta.url).href;
        const firewall = pathToFileURL(join(sourceRoot, 'src/attention-firewall.js')).href;
        await writeFile(admissionTrace, '', { mode: 0o600 });
        await writeFile(
          preloadPath,
          `import { traceAdmission } from ${JSON.stringify(tracer)};\nawait traceAdmission(${JSON.stringify(firewall)}, ${JSON.stringify(admissionTrace)});\n`,
          { mode: 0o600 },
        );
        preload += `--import ${quote(preloadPath)} `;
      }
      await writeFile(
        launcher,
        `#!/bin/sh\necho $$ > ${quote(nativePidFile)}\nAGENTLANE_STATE_DIR=${quote(state)} ${options.resourceMode ? `AGENTLANE_RESOURCE_MODE=${quote(options.resourceMode)} ` : ''}exec ${quote(process.execPath)} ${preload}${quote(join(sourceRoot, 'src/native-host.js'))} "$@" 2>${quote(nativeLog)}\n`,
        { mode: 0o700 },
      );
      await chmod(launcher, 0o700);
      await registerFixtureNativeHost({
        profile,
        extensionId: new URL(worker.url()).host,
        launcher,
        stateDir: state,
        script: join(sourceRoot, 'src/native-host.js'),
        pidFile: nativePidFile,
        nativeLog,
        preload: [
          ...(readiness ? ['--import', readiness.preload] : []),
          ...(options.traceAdmission ? ['--import', join(profile, 'trace-admission.mjs')] : []),
        ],
        resourceMode: options.resourceMode,
      });
      bridgeState = state;
      readiness?.startSampling(nativePidFile);
      try {
        await worker.evaluate(() => globalThis.benchConnect());
      } finally {
        if (readiness) {
          const report = await readiness.collect(worker, nativePidFile, state, nativeLog);
          await mkdir(traceDirectory, { recursive: true, mode: 0o700 });
          await writeFile(
            join(traceDirectory, 'readiness-' + process.pid + '-' + Date.now() + '.json'),
            JSON.stringify(report, null, 2),
            { mode: 0o600 },
          );
        }
      }
      await stat(join(state, 'browser.sock'));
      protocol = new Client({ name: 'agentlane-benchmark', version: '1.0.0' });
      transport = new StdioClientTransport({
        command: process.execPath,
        args: [join(sourceRoot, 'src/mcp.js')],
        env: { AGENTLANE_STATE_DIR: state },
        stderr: 'pipe',
      });
      await protocol.connect(transport);
      call = async (op, args = {}) => {
        const r = await protocol.callTool({ name: 'lane_' + op, arguments: args }, undefined, {
          timeout: options.timeout,
        });
        if (r.isError) {
          const text = r.content?.[0]?.text ?? '';
          const error = Error(
            /timeout|timed out/i.test(text)
              ? 'Tool timeout'
              : /owns|session/i.test(text)
                ? 'Ownership/session refused'
                : /stale/i.test(text)
                  ? 'Stale frame'
                  : /focus|minimiz/i.test(text)
                    ? 'Focus guard refused'
                    : 'AgentLane tool failure',
          );
          // Preserve broker codes and distinguish local MCP schema refusals
          // without recording arguments, validation messages or page text.
          const code = r.structuredContent?.code;
          if (typeof code === 'string' && /^[A-Z][A-Z_]{1,63}$/.test(code)) error.name = code;
          else if (text.startsWith('MCP error -32602: Input validation error:'))
            error.name = 'MCP_INVALID_PARAMS';
          error.assistanceRequested = r.structuredContent?.humanActionRequired === true;
          throw error;
        }
        return op === 'screenshot'
          ? { ...JSON.parse(r.content[1].text), data: r.content[0].data }
          : JSON.parse(r.content[0].text);
      };
    } else {
      // Diagnostic only. Deliberately no MCP/ownership checks: never call this Codex.
      call = async (op, args = {}) => {
        if (op === 'open') {
          agent = await context.newPage();
          cdp = await context.newCDPSession(agent);
          return cdp.send('Page.navigate', { url: args.url });
        }
        if (op === 'close') {
          await agent.close();
          agent = null;
          return {};
        }
        if (op === 'navigate') return cdp.send('Page.navigate', { url: args.url });
        if (op === 'screenshot')
          return cdp.send('Page.captureScreenshot', { format: 'png', fromSurface: true });
        if (op === 'click') {
          for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased'])
            await cdp.send('Input.dispatchMouseEvent', {
              type,
              x: args.x,
              y: args.y,
              button: type === 'mouseMoved' ? 'none' : 'left',
              clickCount: type === 'mouseMoved' ? 0 : 1,
            });
          return {};
        }
        if (op === 'type') return cdp.send('Input.insertText', { text: args.text });
        if (op === 'scroll')
          return cdp.send('Input.dispatchMouseEvent', {
            type: 'mouseWheel',
            x: args.x,
            y: args.y,
            deltaX: args.deltaX,
            deltaY: args.deltaY,
          });
        throw Error('Unsupported diagnostic operation');
      };
    }
    let ownsTab = false;
    const rawCall = call;
    call = async (op, args = {}) => {
      const result = await rawCall(op, args);
      if (op === 'open') ownsTab = true;
      if (op === 'close') ownsTab = false;
      return result;
    };
    const browserSession = await context.browser().newBrowserCDPSession();
    const info = await browserSession.send('SystemInfo.getProcessInfo').catch(() => null);
    const browserPid = info?.processInfo.find((p) => p.type === 'browser')?.id ?? null;
    const rig = {
      call,
      bridgeState,
      nativePidFile,
      admissionTrace,
      context,
      human,
      human2,
      worker,
      origin,
      browserPid,
      mcpPid: transport?.pid ?? null,
      metadata: {
        browserVersion: await browserSession.send('Browser.getVersion'),
        ...(evidence
          ? {
              extension: {
                source: supplied ? 'supplied' : sourceRoot === root ? 'checkout' : 'alternate',
                ...evidence,
              },
            }
          : {}),
        windowId,
        humanWindow,
        browserPid,
        viewport: { width: 1100, height: 760 },
      },
      async page() {
        if (options.backend !== 'agentlane') return agent;
        for (const p of context.pages()) {
          if (
            p !== human &&
            p !== human2 &&
            !p.isClosed() &&
            ['/agent', '/next', '/auth'].includes(new URL(p.url()).pathname) &&
            p.url().startsWith(origin)
          )
            return p;
        }
        throw Error('Owned fixture not ready');
      },
      async ready(path = '/agent') {
        const deadline = performance.now() + options.timeout;
        let p;
        while (!p) {
          try {
            p = await rig.page();
          } catch (e) {
            if (performance.now() > deadline) throw e;
            await new Promise((r) => setTimeout(r, 10));
          }
        }
        await p.waitForURL(origin + path);
        await p.waitForLoadState('load');
        return p;
      },
      async reset() {
        if (ownsTab) await call('close');
        await call('open', { url: origin + '/agent' });
        return rig.ready();
      },
      async close() {
        await protocol?.close();
        await context.close();
        await rm(profile, { recursive: true, force: true });
      },
    };
    if (!options.skipOpen) {
      await call('open', { url: origin + '/agent' });
      await rig.ready();
    }
    return rig;
  } catch (e) {
    await protocol?.close().catch(() => {});
    await context?.close().catch(() => {});
    await rm(profile, { recursive: true, force: true });
    throw e;
  }
}
