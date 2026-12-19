import { chromium } from 'playwright';
import { randomUUID } from 'node:crypto';
import { semanticDocument } from '../../extension/semantic.js';
import { parseOrigins } from './egress.js';

export function fixtureOrigin(value) {
  const url = new URL(value);
  if (url.origin !== value || url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !url.port)
    throw Error('Invalid fixture origin');
  return value;
}
export async function launchIsolated({ origin, proxy, signal }) {
  parseOrigins([origin]);
  const p = new URL(proxy);
  if (
    p.protocol !== 'http:' ||
    p.username ||
    p.password ||
    p.pathname !== '/' ||
    p.search ||
    p.hash
  )
    throw Error('Invalid internal proxy');
  return launch(origin, { server: p.origin }, signal);
}
export async function launchFixture({ origin, signal }) {
  return launch(fixtureOrigin(origin), undefined, signal);
}
async function launch(origin, proxy, signal) {
  signal?.throwIfAborted();
  const browser = await chromium.launch({
    headless: true,
    chromiumSandbox: true,
    proxy,
    env: { PATH: process.env.PATH || '/usr/bin:/bin', HOME: process.env.TMPDIR || '/tmp' },
    args: ['--disable-quic'],
    timeout: 15000,
  });
  let context, page, cdp;
  let closed = false,
    busy = false,
    revision = randomUUID(),
    frame;
  const counts = { reads: 0, captures: 0, actions: 0, deniedRequests: 0 };
  const fence = (ctx) => {
    signal?.throwIfAborted();
    ctx?.signal?.throwIfAborted();
    ctx?.check?.();
    if (closed) throw Error('Worker closed');
  };
  const allowed = (value) => {
    try {
      const u = new URL(value);
      return u.origin === origin && !u.username && !u.password;
    } catch {
      return false;
    }
  };
  const invalidate = () => {
    revision = randomUUID();
    frame = undefined;
  };
  const close = async () => {
    if (closed) return;
    closed = true;
    signal?.removeEventListener('abort', abort);
    await browser.close();
  };
  const abort = () => {
    void close();
  };
  signal?.addEventListener('abort', abort, { once: true });
  try {
    context = await browser.newContext({
      viewport: { width: 1100, height: 760 },
      serviceWorkers: 'block',
      acceptDownloads: false,
    });
    await context.route('**/*', (route) => {
      if (!allowed(route.request().url())) {
        counts.deniedRequests++;
        return route.abort('blockedbyclient');
      }
      return route.continue();
    });
    await context.routeWebSocket('**/*', (route) => {
      counts.deniedRequests++;
      route.close();
    });
    page = await context.newPage();
    context.on('page', (popup) => {
      if (popup !== page) void popup.close();
    });
    page.on('dialog', (dialog) => {
      void dialog.dismiss();
    });
    page.on('download', (download) => {
      void download.cancel();
    });
    page.on('framenavigated', invalidate);
    cdp = await context.newCDPSession(page);
    await cdp.send('Page.enable');
    async function run(ctx, fn) {
      fence(ctx);
      if (busy) throw Error('Worker busy');
      busy = true;
      try {
        const result = await fn();
        fence(ctx);
        return result;
      } finally {
        busy = false;
      }
    }
    async function semantic(request, ctx) {
      fence(ctx);
      const { frameTree } = await cdp.send('Page.getFrameTree');
      fence(ctx);
      const { executionContextId } = await cdp.send('Page.createIsolatedWorld', {
        frameId: frameTree.frame.id,
        worldName: 'agentlane-semantics',
      });
      fence(ctx);
      const result = await cdp.send('Runtime.callFunctionOn', {
        executionContextId,
        functionDeclaration: semanticDocument.toString(),
        arguments: [{ value: request }],
        returnByValue: true,
      });
      if (result.exceptionDetails) throw Error('Browser operation outcome unknown');
      fence(ctx);
      return result.result.value;
    }
    async function navigate(url, ctx) {
      return run(ctx, async () => {
        if (!allowed(url)) throw Error('Origin denied');
        invalidate();
        fence(ctx);
        await page.goto(url, { timeout: 10000, waitUntil: 'domcontentloaded' });
        if (!allowed(page.url())) throw Error('Origin denied');
        return { navigated: true };
      });
    }
    return {
      open: navigate,
      navigate,
      read: (ctx) =>
        run(ctx, async () => {
          const before = revision;
          const result = await semantic({ origin, mode: 'read' }, ctx);
          if (!result || before !== revision) throw Error('Observation stale');
          counts.reads++;
          return { ...result, revision };
        }),
      capture: (ctx) =>
        run(ctx, async () => {
          frame = undefined;
          const before = revision;
          fence(ctx);
          const bytes = await page.screenshot({ type: 'png', timeout: 10000 });
          if (before !== revision || bytes.length > 6 * 1024 * 1024 || !allowed(page.url()))
            throw Error('Observation stale');
          frame = randomUUID();
          counts.captures++;
          return { frame, revision, data: bytes.toString('base64') };
        }),
      perform: (request, ctx) =>
        run(ctx, async () => {
          if (!frame || request.frame !== frame || request.revision !== revision)
            return { performed: false };
          frame = undefined;
          if (!['click', 'fill', 'select'].includes(request.mode)) return { performed: false };
          const result = await semantic(
            { origin, mode: request.mode, target: request.target, value: request.value },
            ctx,
          );
          if (result?.performed) counts.actions++;
          return result || { performed: false };
        }),
      close,
      stats: () => ({ ...counts, closed }),
    };
  } catch (error) {
    await close();
    throw error;
  }
}
