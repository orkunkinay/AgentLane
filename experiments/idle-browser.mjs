// A private Chrome for Testing process for the worker retirement test.
// No listening port or auto-attach. Only the explicit comparison phase
// opens a worker session. It never runs a command against the worker.
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';
import { fixtureBrowserEnvironment } from './native-host-fixture.mjs';

export async function idleBrowser(profile, extension, origin) {
  const browser = spawn(
    chromium.executablePath(),
    [
      '--headless=new',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-background-networking',
      '--disable-component-update',
      '--disable-sync',
      '--use-mock-keychain',
      '--remote-debugging-pipe',
      '--user-data-dir=' + profile,
      '--disable-extensions-except=' + extension,
      '--load-extension=' + extension,
      origin + '/human',
    ],
    {
      env: await fixtureBrowserEnvironment(profile),
      stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'],
    },
  );
  const input = browser.stdio[3];
  const output = browser.stdio[4];
  const pending = new Map();
  let serial = 0,
    buffer = '',
    failure;
  function disconnect() {
    if (failure) return;
    failure = Error('The disposable browser pipe closed');
    for (const { reject } of pending.values()) reject(failure);
    pending.clear();
  }
  const done = new Promise((resolve) => {
    browser.once('error', resolve);
    browser.once('exit', resolve);
  });
  done.then(disconnect);
  input.on('error', disconnect);
  output.on('error', disconnect);
  output.once('end', disconnect);
  output.setEncoding('utf8');
  output.on('data', (chunk) => {
    if (failure) return;
    buffer += chunk;
    if (buffer.length > 4 * 1024 * 1024) return disconnect();
    let end;
    while ((end = buffer.indexOf('\0')) >= 0) {
      let row;
      try {
        row = JSON.parse(buffer.slice(0, end));
      } catch {
        return disconnect();
      }
      buffer = buffer.slice(end + 1);
      pending.get(row?.id)?.resolve(row);
    }
  });
  async function send(method, params = {}, sessionId) {
    if (failure) throw failure;
    const id = ++serial;
    const reply = Promise.withResolvers();
    pending.set(id, reply);
    const timer = setTimeout(() => reply.reject(Error('Timeout in ' + method)), 15000);
    try {
      input.write(JSON.stringify({ id, method, params, sessionId }) + '\0');
      const row = await reply.promise;
      if (row.error) throw Error('Fixture command failed: ' + method);
      return row.result;
    } finally {
      clearTimeout(timer);
      pending.delete(id);
    }
  }
  async function until(read) {
    const end = performance.now() + 15000;
    do {
      const result = await read();
      if (result) return result;
      await delay(70);
    } while (performance.now() < end);
    throw Error('Disposable browser target was not ready');
  }
  const targets = async () => (await send('Target.getTargets')).targetInfos;
  const page = async (url, targetId) => {
    const target = await until(async () =>
      (await targets()).find(
        (info) =>
          info.type === 'page' && info.url === url && (!targetId || info.targetId === targetId),
      ),
    );
    const { sessionId } = await send('Target.attachToTarget', {
      targetId: target.targetId,
      flatten: true,
    });
    const read = async (expression) => {
      const evaluation = await send(
        'Runtime.evaluate',
        { expression, awaitPromise: true, returnByValue: true },
        sessionId,
      );
      if (evaluation.exceptionDetails) throw Error('Disposable page check failed');
      return evaluation.result.value;
    };
    await until(() =>
      read('location.href === ' + JSON.stringify(url) + " && document.readyState === 'complete'"),
    );
    return {
      draft: () => read("document.querySelector('input').value"),
      fill: () => read("document.querySelector('input').value='human draft'"),
      message: (payload) => read('chrome.runtime.sendMessage(' + JSON.stringify(payload) + ')'),
      close: () => send('Target.closeTarget', { targetId: target.targetId }),
    };
  };
  let initialWorker;
  return {
    async workerUrl() {
      const worker = await until(async () =>
        (await targets()).find(
          (info) =>
            info.type === 'service_worker' &&
            /^chrome-extension:\/\/[a-p]{32}\/worker\.js$/.test(info.url),
        ),
      );
      if (worker.attached) throw Error('Worker debugger would bias the idle control');
      initialWorker = worker.targetId;
      return new URL(worker.url);
    },
    async attachControl() {
      if (!initialWorker) throw Error('Expected the disposable extension worker');
      const { sessionId } = await send('Target.attachToTarget', {
        targetId: initialWorker,
        flatten: true,
      });
      return async () => {
        await send('Target.detachFromTarget', { sessionId });
        await until(async () =>
          (await targets()).some((info) => info.targetId === initialWorker && !info.attached),
        );
      };
    },
    human: () => page(origin + '/human'),
    async setup(url) {
      const { targetId } = await send('Target.createTarget', { url, background: true });
      return page(url, targetId);
    },
    async releasedDraft() {
      const url = origin + '/owned';
      const matches = (await targets()).filter((info) => info.type === 'page' && info.url === url);
      if (matches.length !== 1) throw Error('Expected one released tab');
      return (await page(url, matches[0].targetId)).draft();
    },
    async close() {
      const timer = setTimeout(() => browser.kill('SIGKILL'), 5000);
      try {
        await send('Browser.close').catch(() => {});
        await done;
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
