import { chromium } from 'playwright';
import { randomUUID, createHash } from 'node:crypto';
import { lstatSync, mkdtempSync, rmdirSync, statfsSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { roles as semanticRoles } from './roles.js';
import { validateRecords } from './fields.js';
import { semanticDocument } from '../../extension/semantic.js';
import { parseOrigins, parseProxy, parseDocumentPaths } from './egress.js';
import { isolatedEngine, engineVersion } from './engine.js';

const cleanupFailure = () =>
  Object.assign(
    Error(
      'Browser cleanup could not be confirmed. Terminate this worker before accepting more work.',
    ),
    { code: 'BROWSER_CLEANUP_FAILED' },
  );
// Internal lifecycle helper. Every caller joins the same bounded teardown.
export function browserCloser(browser, onClosing, signal, afterClose) {
  let pending;
  const close = () => {
    if (pending) return pending;
    onClosing();
    signal?.removeEventListener('abort', abort);
    pending = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(cleanupFailure()), 10000);
      Promise.resolve()
        .then(() => browser.close())
        .then(afterClose)
        .then(
          () => {
            clearTimeout(timer);
            resolve();
          },
          () => {
            clearTimeout(timer);
            reject(cleanupFailure());
          },
        );
    });
    return pending;
  };
  const abort = () => {
    void close().catch(() => {});
  };
  signal?.addEventListener('abort', abort, { once: true });
  if (signal?.aborted) abort();
  return close;
}

// Playwright provisions a fresh profile. Chromium also consults HOME for
// trust and platform configuration, independently of the profile directory.
function browserHome() {
  const rootPath = tmpdir();
  if (!isAbsolute(rootPath)) throw Error('Use an absolute worker temporary directory');
  if (process.env.AGENTLANE_WORKER_TMPFS !== undefined) {
    // The single-tenant worker can provision its own ephemeral CA store.
    // Do not accept an arbitrary path, host home or shared Unix /tmp.
    const root = lstatSync('/tmp');
    if (
      process.env.AGENTLANE_WORKER_TMPFS !== '1' ||
      process.platform !== 'linux' ||
      rootPath !== '/tmp' ||
      !root.isDirectory() ||
      !root.uid ||
      root.uid !== process.getuid() ||
      (root.mode & 0o777) !== 0o700 ||
      statfsSync('/tmp').type !== 0x01021994 // Linux TMPFS_MAGIC
    )
      throw Error('A private worker tmpfs is required');
    return { path: '/tmp' };
  }
  const path = mkdtempSync(join(rootPath, 'al-isolated-'));
  const created = lstatSync(path);
  const check = () => {
    const current = lstatSync(path);
    if (
      !current.isDirectory() ||
      current.uid !== process.getuid() ||
      current.mode & 0o077 ||
      current.dev !== created.dev ||
      current.ino !== created.ino
    )
      throw cleanupFailure();
  };
  check();
  return {
    path,
    discardEmpty() {
      // A failed launch may still be running. Leave nonempty data for the
      // supervisor rather than deleting a live process's files.
      try {
        check();
        rmdirSync(path);
      } catch {}
    },
    async remove() {
      check();
      await rm(path, { recursive: true, maxRetries: 2, retryDelay: 30 });
    },
  };
}

export function fixtureOrigin(value) {
  const url = new URL(value);
  if (url.origin !== value || url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !url.port)
    throw Error('Invalid fixture origin');
  return value;
}
export async function launchIsolated({ origin, proxy, signal, allowedPaths }) {
  parseOrigins([origin]);
  const server = parseProxy(proxy);
  return launch(origin, { server }, signal, allowedPaths, { stable: true });
}
export async function launchFixture({
  origin,
  signal,
  allowedPaths,
  useBundledChrome = false,
  stable = false,
}) {
  return launch(fixtureOrigin(origin), undefined, signal, allowedPaths, {
    useBundledChrome,
    stable,
  });
}
export function documentPaths(origin, values) {
  if (values === undefined) return () => true;
  const paths = new Set(parseDocumentPaths(origin, values));
  return (value) => {
    try {
      const url = new URL(value);
      return url.origin === origin && paths.has(url.pathname) && !url.search && !url.hash;
    } catch {
      return false;
    }
  };
}
async function launch(origin, proxy, signal, allowedPaths, { useBundledChrome, stable }) {
  const documentAllowed = documentPaths(origin, allowedPaths);
  signal?.throwIfAborted();
  const executablePath = stable
    ? await isolatedEngine()
    : useBundledChrome
      ? chromium.executablePath()
      : undefined;
  signal?.throwIfAborted();
  const home = browserHome();
  let browser;
  try {
    browser = await chromium.launch({
      headless: true,
      executablePath,
      chromiumSandbox: true,
      proxy,
      env: { PATH: process.env.PATH || '/usr/bin:/bin', HOME: home.path, TMPDIR: home.path },
      args: ['--disable-quic'],
      timeout: 15000,
    });
  } catch {
    home.discardEmpty?.();
    // The library attempted a launch but returned no owned handle. A supervisor
    // must terminate this worker before trusting that process capacity is free.
    throw Object.assign(
      Error(
        'Browser launch did not return an owned handle. Terminate this worker before accepting more work.',
      ),
      { code: 'BROWSER_LAUNCH_FAILED' },
    );
  }

  let context, page, cdp;
  let frameAt = 0,
    frameDigest,
    internalFrame;
  const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
  let unsafeSurface = false;
  let closed = false,
    busy = false,
    revision = randomUUID(),
    frame;
  const counts = { reads: 0, captures: 0, actions: 0, deniedRequests: 0 };
  const fence = (ctx) => {
    signal?.throwIfAborted();
    ctx?.signal?.throwIfAborted();
    if (typeof ctx?.check !== 'function') throw Error('Execution fence required');
    ctx.check();
    if (
      page &&
      page.url() !== 'about:blank' &&
      (!allowed(page.url()) || !documentAllowed(page.url()))
    )
      throw Error('Document denied');
    if (closed) throw Error('Worker closed');
    if (unsafeSurface) throw Error('Unsupported browser surface');
  };
  const allowed = (value) => {
    try {
      const u = new URL(value);
      return (
        ['http:', 'https:'].includes(u.protocol) &&
        u.origin === origin &&
        !u.username &&
        !u.password
      );
    } catch {
      return false;
    }
  };
  const invalidate = () => {
    revision = randomUUID();
    frame = undefined;
  };
  const close = browserCloser(
    browser,
    () => {
      closed = true;
      frame = undefined;
      frameDigest = undefined;
    },
    signal,
    home.remove,
  );
  try {
    signal?.throwIfAborted();
    if (stable && browser.version() !== engineVersion)
      throw Object.assign(Error('Browser version mismatch'), { code: 'ENGINE_UNAVAILABLE' });
    context = await browser.newContext({
      viewport: { width: 1100, height: 760 },
      serviceWorkers: 'block',
      acceptDownloads: false,
    });
    await context.route('**/*', (route) => {
      if (
        !allowed(route.request().url()) ||
        (route.request().isNavigationRequest() && !documentAllowed(route.request().url())) ||
        (proxy && !['GET', 'HEAD'].includes(route.request().method())) ||
        (page && route.request().isNavigationRequest() && route.request().frame().page() !== page)
      ) {
        counts.deniedRequests++;
        return route.abort('blockedbyclient').catch(() => {});
      }
      return route.continue().catch(() => {});
    });
    await context.routeWebSocket('**/*', (route) => {
      counts.deniedRequests++;
      route.close();
    });
    page = await context.newPage();
    context.on('page', (popup) => {
      if (popup !== page) void popup.close().catch(() => {});
    });
    page.on('dialog', (dialog) => {
      unsafeSurface = true;
      invalidate();
      void dialog.dismiss().catch(() => {});
    });
    page.on('download', (download) => {
      unsafeSurface = true;
      invalidate();
      void download.cancel().catch(() => {});
    });
    page.on('framenavigated', invalidate);
    cdp = await context.newCDPSession(page);
    await cdp.send('Page.enable');
    await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*', requestStage: 'Request' }] });
    cdp.on('Fetch.requestPaused', (event) => {
      const permitted =
        allowed(event.request.url) &&
        (event.resourceType !== 'Document' || documentAllowed(event.request.url)) &&
        (!proxy || ['GET', 'HEAD'].includes(event.request.method));
      if (!permitted) counts.deniedRequests++;
      void cdp
        .send(permitted ? 'Fetch.continueRequest' : 'Fetch.failRequest', {
          requestId: event.requestId,
          ...(!permitted ? { errorReason: 'BlockedByClient' } : {}),
        })
        .catch(() => {});
    });
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
      source: 'void 0',
      worldName: 'agentlane-semantics',
    });
    context.setDefaultTimeout(10000);
    // Action-only frames never leave the trusted backend. Use the same
    // lossless encoding on both sides of a single-use digest comparison.
    async function pixels(internal) {
      if (!internal) return page.screenshot({ type: 'png', timeout: 10000 });
      let timer;
      try {
        const { data } = await Promise.race([
          cdp.send('Page.captureScreenshot', {
            format: 'png',
            fromSurface: true,
            captureBeyondViewport: false,
            optimizeForSpeed: true,
          }),
          new Promise((_, reject) => {
            timer = setTimeout(() => reject(Error('Capture timeout')), 10000);
          }),
        ]);
        if (
          typeof data !== 'string' ||
          !data.startsWith('iVBORw0KGgo') ||
          data.length > 8 * 1024 * 1024
        )
          throw Error('Invalid browser frame');
        return data;
      } catch (error) {
        await close();
        throw error;
      } finally {
        clearTimeout(timer);
      }
    }
    async function run(ctx, fn, receipt = false) {
      fence(ctx);
      if (busy) throw Error('Worker busy');
      busy = true;
      try {
        const result = await fn();
        if (!receipt) fence(ctx);
        return result;
      } finally {
        busy = false;
      }
    }
    async function semantic(request, ctx) {
      const before = revision;
      fence(ctx);
      const { frameTree } = await cdp.send('Page.getFrameTree');
      fence(ctx);
      const { executionContextId } = await cdp.send('Page.createIsolatedWorld', {
        frameId: frameTree.frame.id,
        worldName: 'agentlane-semantics',
      });
      fence(ctx);
      if (before !== revision || !allowed(page.url())) throw Error('Observation stale');
      if (request.mode !== 'read' && performance.now() - frameAt > 5000)
        return { performed: false };
      const result = await cdp.send('Runtime.callFunctionOn', {
        executionContextId,
        functionDeclaration: semanticDocument.toString(),
        arguments: [{ value: { ...request, url: page.url() } }],
        returnByValue: true,
      });
      if (result.exceptionDetails) throw Error('Browser operation outcome unknown');
      if (request.mode !== 'read') {
        if (typeof result.result?.value?.performed !== 'boolean')
          throw Error('Browser operation outcome unknown');
        if (request.mode === 'scroll' && result.result.value.performed) {
          if (typeof result.result.value.moved !== 'boolean')
            throw Error('Browser operation outcome unknown');
          return { performed: true, moved: result.result.value.moved };
        }
        return { performed: result.result.value.performed };
      }
      fence(ctx);
      return result.result.value;
    }
    async function navigate(url, ctx) {
      return run(
        ctx,
        async () => {
          if (!allowed(url) || !documentAllowed(url)) throw Error('Origin denied');
          invalidate();
          fence(ctx);
          await page.goto(url, { timeout: 10000, waitUntil: 'domcontentloaded' });
          if (!allowed(page.url()) || !documentAllowed(page.url()) || unsafeSurface)
            throw Error('Document denied');
          return { navigated: true };
        },
        true,
      );
    }
    return {
      open: navigate,
      navigate,
      read: (ctx) =>
        run(ctx, async () => {
          const before = revision;
          const requested = ctx.readRoles;
          const roles = Array.isArray(requested) ? [...requested] : requested;
          if (
            !Array.isArray(roles) ||
            !roles.length ||
            roles.length > semanticRoles.length ||
            new Set(roles).size !== roles.length ||
            roles.some((role) => !semanticRoles.includes(role))
          )
            throw Error('Semantic read scope required');
          const records = ctx.records === undefined ? undefined : validateRecords(ctx.records);
          if (records && !roles.includes('heading')) throw Error('Record heading required');
          const result = await semantic(
            { origin, mode: 'read', roles, ...(records ? { records } : {}) },
            ctx,
          );
          if (!result || before !== revision) throw Error('Observation stale');
          const items = result.items.filter((item) => roles.includes(item.role));
          if (
            records &&
            (items.length !== result.items.length ||
              !Array.isArray(result.groupSizes) ||
              result.groupSizes.length > records.limit)
          )
            throw Error('Observation stale');
          counts.reads++;
          return {
            origin: result.origin,
            truncated: result.truncated,
            items,
            ...(records ? { groupSizes: result.groupSizes } : {}),
            revision,
          };
        }),
      capture: (ctx) =>
        run(ctx, async () => {
          frame = undefined;
          if (!allowed(page.url())) throw Error('Origin denied');
          const before = revision;
          fence(ctx);
          internalFrame = ctx.frameOnly === true;
          const bytes = await pixels(internalFrame);
          if (
            before !== revision ||
            (!internalFrame && bytes.length > 6 * 1024 * 1024) ||
            !allowed(page.url())
          )
            throw Error('Observation stale');
          frameDigest = digest(bytes);
          frame = randomUUID();
          frameAt = performance.now();
          counts.captures++;
          return { frame, revision, ...(internalFrame ? {} : { data: bytes.toString('base64') }) };
        }),
      perform: (request, ctx) =>
        run(
          ctx,
          async () => {
            if (
              !frame ||
              performance.now() - frameAt > 5000 ||
              request.frame !== frame ||
              request.revision !== revision
            )
              return { performed: false };
            frame = undefined;
            if (!['click', 'fill', 'select', 'scroll'].includes(request.mode))
              return { performed: false };
            const expectedRevision = revision;
            const comparison = await pixels(internalFrame);
            fence(ctx);
            if (
              expectedRevision !== revision ||
              performance.now() - frameAt > 5000 ||
              digest(comparison) !== frameDigest
            )
              return { performed: false };
            if (
              request.destination !== undefined &&
              (!allowed(request.destination) || !documentAllowed(request.destination))
            )
              return { performed: false };
            const result = await semantic(
              {
                origin,
                mode: request.mode,
                direction: request.direction,
                target: request.target,
                value: request.value,
                destination: request.destination,
                when: request.when,
                expect: request.expect,
              },
              ctx,
            );
            if (result?.performed) counts.actions++;
            return result;
          },
          true,
        ),
      close,
      stats: () => ({ ...counts, closed }),
    };
  } catch (error) {
    await close();
    throw error;
  }
}
