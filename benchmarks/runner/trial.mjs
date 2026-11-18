import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { performance } from 'node:perf_hooks';
import { readFile, writeFile, mkdir, rename } from 'node:fs/promises';
import {
  environment,
  open,
  navigate,
  screenshot,
  fill,
  commit,
  snapshot,
  capabilities,
} from '../adapters/index.mjs';
import { site, color } from '../fixtures/site.mjs';
import { pixelCheck } from './png.mjs';
import { sampler } from './processes.mjs';
import { observe } from '../../experiments/acceptance-observer.mjs';
import { quantile } from '../../experiments/benchmark/statistics.mjs';
export async function trial(job, config) {
  const f = await site();
  let env, stopResources, stopObserver;
  const start = performance.now();
  const result = {
    ...job,
    status: 'ERROR',
    metrics: {},
    measurements: [],
    checks: {},
    measurementBoundary: ['stagehand', 'browser-use'].includes(job.competitor)
      ? 'native-sdk'
      : 'mcp-tool-result',
  };
  try {
    env = await environment(job.competitor, f, config);
    result.environment = env.metadata;
    result.metrics.startupMs = env.metadata.startupMs;
    result.capabilities = capabilities(job.competitor);
    result.toolInventory = env.clients[0]?.tools?.map((t) => t.name) || [];
    stopResources = await sampler(env.browserPid, () => env.pids);
    if (job.scenario === 'focus') stopObserver = await observe();
    const connectStart = performance.now();
    const connectionResults = await Promise.allSettled(
      Array.from({ length: job.clients }, (_, i) => env.createClient(i + 1)),
    );
    const rejected = connectionResults.find((r) => r.status === 'rejected');
    if (rejected) throw rejected.reason;
    const clients = connectionResults.map((r) => r.value);
    result.metrics.connectionMs = performance.now() - connectStart;
    result.toolInventory = clients[0]?.tools?.map((t) => t.name) || [];
    const mutationKind = ['message', 'record', 'order', 'form', 'delete', 'preferences'][
      (job.trial - 1) % 6
    ];
    const urls = clients.map(
      (c) =>
        f.origin +
        '/agent?client=' +
        c.index +
        (job.scenario === 'mutations' ? '&kind=' + mutationKind : ''),
    );
    const openStart = performance.now();
    await Promise.all(clients.map((c, i) => open(c, urls[i])));
    result.metrics.openMs = performance.now() - openStart;
    const pages = await Promise.all(urls.map((url) => env.oraclePage(url)));
    assert(
      (await Promise.all(pages.map((p) => p.evaluate(() => window.authenticated)))).every(Boolean),
      'Synthetic authentication was not reused',
    );
    result.checks.authenticatedWithoutCookieTransfer = true;
    const time = async (op, c, execute) => {
      const queuedAt = performance.now();
      const value = await execute();
      result.measurements.push({
        operation: op,
        client: c.index,
        durationMs: performance.now() - queuedAt,
      });
      return value;
    };
    const shot = async (c, phase = 0) => {
      const bytes = await time('screenshot', c, () => screenshot(c));
      const check = pixelCheck(bytes, color(c.index, phase));
      result.measurements.at(-1).pixelCheck = check;
      assert(check.correct, 'Wrong target or stale screenshot pixels');
      const scale = check.width / 1100;
      assert(
        scale >= 1 && scale <= 3 && Math.abs(check.height - 760 * scale) < 1,
        'Screenshot is not the requested logical viewport',
      );
      result.measurements.at(-1).resolution = {
        width: check.width,
        height: check.height,
        pixelsPerCssPixel: scale,
        comparisonCaveat:
          scale === 1
            ? 'CSS resolution'
            : 'Native device resolution: do not pool with CSS-resolution screenshot timings',
      };
      result.checks.pixelIdentityAndPhase = true;
      result.measurements.at(-1).payloadBytes = bytes.length;
      return check;
    };
    await Promise.all(clients.map((c) => shot(c)));
    result.metrics.firstUsefulObservationMs = performance.now() - start; // retained warmup separately from measured repetitions
    for (const r of result.measurements) r.warmup = true;
    if (['performance', 'screenshots', 'concurrency', 'focus'].includes(job.scenario)) {
      for (let i = 0; i < 3; i++) await Promise.all(clients.map((c) => shot(c)));
      if (job.scenario === 'performance') {
        if (result.capabilities.dom) {
          const value = await time('dom-or-accessibility-snapshot', clients[0], () =>
            snapshot(clients[0]),
          );
          assert(
            value.includes('42') || value.includes('Record'),
            'Snapshot missing fixture content',
          );
          result.metrics.snapshotPayloadBytes = Buffer.byteLength(value);
          result.snapshotObservationType =
            job.competitor === 'browser-use'
              ? 'DOM innerText via real REPL'
              : job.competitor === 'stagehand'
                ? 'Stagehand SDK snapshot'
                : 'MCP accessibility snapshot';
        } else
          result.snapshot = {
            status: 'UNSUPPORTED',
            reason: 'AgentLane deliberately exposes pixels, not DOM/a11y snapshots',
          };
      }
    }
    if (['e2e', 'concurrency', 'performance', 'longrun'].includes(job.scenario)) {
      const rounds = job.scenario === 'longrun' ? config.rounds : 1;
      for (let round = 0; round < rounds; round++) {
        if (round) {
          await Promise.all(clients.map((c, i) => navigate(c, urls[i])));
          await Promise.all(pages.map((p) => p.waitForFunction(() => window.fixturePhase === 0)));
        }
        await Promise.all(
          clients.map(async (c, i) => {
            const begin = performance.now(),
              value = `seed${job.seed}-trial${job.trial}-client${c.index}-round${round}`;
            await time('fill', c, () => fill(c, value));
            await time('commit-click', c, () => commit(c));
            await pages[i].waitForFunction(() => window.fixturePhase === 1);
            await shot(c, 1);
            result.measurements.push({
              operation: 'authenticated-task',
              client: c.index,
              durationMs: performance.now() - begin,
            });
          }),
        );
      }
      assert.equal(f.commits.length, job.clients * rounds, 'Missing/duplicate server effects');
      assert.equal(
        new Set(f.commits.map((c) => c.value)).size,
        job.clients * rounds,
        'Wrong-target/duplicate payloads',
      );
      result.checks.exactDistinctCommits = f.commits.length;
    } else if (['renderer-crash', 'browser-crash', 'tab-close'].includes(job.scenario)) {
      const c = clients[0],
        page = pages[0];
      if (job.scenario === 'browser-crash') {
        const gone = new Promise((r) => env.context.browser().once('disconnected', r));
        process.kill(env.browserPid, 'SIGKILL');
        await gone;
      } else if (job.scenario === 'tab-close') await page.close();
      else {
        const session = await env.context.newCDPSession(page);
        await Promise.race([
          session.send('Page.crash').catch(() => {}),
          new Promise((r) => setTimeout(r, 1000)),
        ]);
      }
      result.fault = {
        kind: job.scenario,
        injectedBy: 'benchmark oracle',
        outcome: { kind: 'OUTCOME_UNKNOWN', reason: 'Read response pending' },
        harnessRecovery: false,
        harnessRetried: false,
      };
      if (config.output) await writeFile(config.output + '.progress', JSON.stringify(result));
      const begin = performance.now();
      let outcome;
      try {
        const bytes = await screenshot(c);
        const checked = pixelCheck(bytes, color(c.index));
        outcome = {
          kind: 'IMAGE_RETURNED',
          pixelIdentity: checked.correct,
          actual: checked.actual,
          expected: checked.expected,
        };
        if (c.agentlane)
          assert(checked.correct, 'Owned capability returned a different surface after fault');
      } catch (error) {
        if (error.name === 'AssertionError') throw error;
        outcome = {
          kind: 'EXPLICIT_READ_FAILURE',
          code: error.details?.code || null,
          message: error.message.slice(0, 300),
        };
      }
      result.fault = {
        kind: job.scenario,
        injectedBy: 'benchmark oracle, exact owned browser/target only',
        outcome,
        harnessRecovery: false,
        harnessRetried: false,
      };
      result.metrics.faultObservationMs = performance.now() - begin;
    } else if (job.scenario === 'security') {
      let rejected = false;
      try {
        await navigate(clients[0], f.other + '/forbidden');
      } catch {
        rejected = true;
      }
      await new Promise((r) => setTimeout(r, 100));
      assert(
        !f.visits.some((v) => v.path.startsWith('forbidden')),
        'Forbidden destination request reached server',
      );
      result.checks.documentPolicyPreventedRequest = true;
      result.metrics.commandRejected = rejected;
    } else if (job.scenario === 'recovery') {
      const before = (
        await (await env.context.newCDPSession(pages[0])).send('Target.getTargetInfo')
      ).targetInfo.targetId;
      await clients[0].disconnect();
      const t = performance.now();
      const replacement = await env.createClient(1);
      await open(replacement, f.origin + '/must-not-navigate');
      await screenshot(replacement);
      const after = (await (await env.context.newCDPSession(pages[0])).send('Target.getTargetInfo'))
        .targetInfo.targetId;
      assert.equal(after, before);
      assert.equal(pages[0].url(), urls[0]);
      result.metrics.nativeRecoveryMs = performance.now() - t;
      result.checks.exactTargetAndNoNavigationReplay = true;
    } else if (job.scenario === 'mutations') {
      const c = clients[0];
      await fill(c, 'synthetic-unique-' + job.trial);
      const timing = job.trial % 2 ? 'before-commit' : 'after-commit',
        arrived = f.arm(timing);
      let acknowledged = false;
      const dispatch = commit(c).then(
        () => {
          acknowledged = true;
          return { status: 'ACKNOWLEDGED' };
        },
        (e) => ({ status: 'INTERRUPTED', uncertainty: e.details?.code || 'not structured' }),
      );
      let timer;
      await Promise.race([
        arrived,
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(Error('Server mutation barrier not reached')), 5000);
        }),
      ]).finally(() => clearTimeout(timer));
      const ackBeforeDisconnect = acknowledged;
      await c.disconnect();
      f.release();
      const outcome = await dispatch;
      for (let i = 0; i < 100 && f.commits.length === 0; i++)
        await new Promise((r) => setTimeout(r, 10));
      assert.equal(f.commits.length, 1);
      result.checks.serverCommits = 1;
      result.fault = {
        kind: 'actual client disconnect',
        timing,
        mutationKind,
        clientAcknowledgementBeforeDisconnect: ackBeforeDisconnect,
        outcome,
        harnessRetried: false,
        claim:
          'Observed server effect count with no harness replay; not exactly-once semantics and not proof of website-effect confirmation',
      };
    }
    if (job.scenario === 'browser-crash')
      result.checks.human = {
        inputPreserved: null,
        humanTargetUnchanged: null,
        selectedTabPreserved: null,
        notApplicable:
          'Whole disposable browser intentionally terminated; human-survival invariant not asserted',
      };
    else result.checks.human = await env.humanInvariant();
    if (job.scenario !== 'browser-crash')
      assert(
        result.checks.human.inputPreserved && result.checks.human.humanTargetUnchanged,
        'Human fixture mutated',
      );
    if (result.checks.human.selectedTabPreserved !== null)
      assert(result.checks.human.selectedTabPreserved, 'Human selected tab changed');
    if (stopObserver) {
      result.desktopObservation = await stopObserver();
      stopObserver = null;
      const o = result.desktopObservation;
      result.desktopAcceptance =
        o &&
        [
          'foregroundAppChanges',
          'foregroundWindowChanges',
          'pointerChanges',
          'spaceNotifications',
        ].every((k) => o[k] === 0)
          ? 'MEASURED_NO_TRANSITIONS'
          : 'NEEDS_REVIEW';
      if (result.desktopAcceptance === 'NEEDS_REVIEW') {
        result.status = 'NOT_TESTED';
        result.reason = 'Stationary desktop changed; causal attribution requires human review';
      }
    }
    if (result.status === 'ERROR') result.status = 'PASS';
  } catch (e) {
    result.status = e.name === 'AssertionError' ? 'FAIL' : 'ERROR';
    result.error = {
      name: e.name,
      message: e.message.slice(0, 1000),
      stage: env ? 'execution' : 'startup',
    };
  } finally {
    f.release();
    if (stopObserver) result.desktopObservation = await stopObserver().catch(() => null);
    if (stopResources)
      result.resources = await stopResources().catch(() => ({ error: 'Resource sampling failed' }));
    if (config.output) await writeFile(config.output + '.progress', JSON.stringify(result));
    const cleanup = performance.now();
    await env?.close().catch((e) => {
      result.cleanupError = e.message;
      result.status = 'ERROR';
    });
    await f.close();
    result.metrics.cleanupMs = performance.now() - cleanup;
    result.metrics.totalMs = performance.now() - start;
    const measured = result.measurements.filter((r) => !r.warmup && r.operation === 'screenshot');
    result.metrics.screenshotTrialMedianMs = quantile(
      measured.map((r) => r.durationMs),
      0.5,
    );
    result.metrics.successfulEffects = f.commits.length;
    result.internalTiming = {
      queueWaitMs: null,
      captureMs: null,
      encodingMs: null,
      transportMs: null,
      reason:
        'Normal tool/SDK boundary does not expose separable internal stages; no subtraction-based estimates',
    };
  }
  return result;
}
// Every trial executes in a separate disposable process. Parent owns deadlines and
// retains completed results if this worker or a competitor crashes.
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const config = JSON.parse(await readFile(process.argv[2], 'utf8'));
  let result;
  try {
    result = await trial(config.job, config);
  } catch (e) {
    result = {
      ...config.job,
      status: 'ERROR',
      error: { name: e.name, message: e.message.slice(0, 1000) },
    };
  }
  await writeFile(config.output + '.tmp', JSON.stringify(result));
  await rename(config.output + '.tmp', config.output);
  process.exit(result.status === 'ERROR' ? 2 : 0);
}
