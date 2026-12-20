import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { attentionControl } from '../src/attention-control.js';
import { ControlRegistry } from '../src/control-registry.js';
import { Workspace, sqliteBusy } from '../src/workspace.js';

const source = resolve(process.env.AGENTLANE_TEST_SOURCE ?? '.');
const requireRetry = process.argv.includes('--require-retry');
const injectParentContention = process.argv.includes('--inject-parent-contention');
const root = await mkdtemp(join(tmpdir(), 'al-workspace-commit-retry-'));

async function waitFor(check) {
  const deadline = performance.now() + 3500;
  while (performance.now() < deadline) {
    if (check()) return;
    await delay(2);
  }
  assert.fail('Fixture witness was not observed.');
}

async function exercise(mode) {
  const directory = await mkdtemp(join(root, mode + '-'));
  const control = join(directory, 'control');
  const documents = join(directory, 'workspace');
  const config = join(directory, 'config.json');
  const router = join(directory, 'router.mjs');
  const adapter = join(directory, 'adapter.mjs');
  const reached = join(directory, 'reached');
  const attempt = join(directory, 'attempt');
  const busy = join(directory, 'busy');
  const pauseCycleDone = join(directory, 'pause-cycle-done');
  const registry = new ControlRegistry(control, true);
  const workspace = new Workspace(documents, [
    { name: 'target', body: 'original' },
    { name: 'peer', body: 'original' },
  ]);
  const client = new Client({ name: 'staged-commit-fence-fixture', version: '1' });
  let locked = false,
    parentTransaction = false,
    parentBusyRefusals = 0,
    blocker,
    releaseBlocker;
  const originalHold = workspace.hold.bind(workspace);
  workspace.hold = (...args) => {
    assert(parentTransaction, 'Fixture takeover must share the peer commit transaction.');
    return originalHold(...args);
  };
  try {
    await writeFile(config, JSON.stringify({ control, workspace: documents }), { mode: 0o600 });
    await writeFile(
      router,
      `
      import child from 'node:child_process';
      import { syncBuiltinESMExports } from 'node:module';
      const spawn = child.spawn;
      child.spawn = (command, args, options) => spawn(command,
        args?.[0]?.endsWith('/workspace-mcp.js') ? ['--import', ${JSON.stringify(adapter)}, ...args] : args,
        options);
      syncBuiltinESMExports();
    `,
    );
    await writeFile(
      adapter,
      `
      import { existsSync, writeFileSync } from 'node:fs';
      import { ControlRegistry } from ${JSON.stringify(pathToFileURL(join(source, 'src/control-registry.js')).href)};
      import { Workspace } from ${JSON.stringify(pathToFileURL(join(source, 'src/workspace.js')).href)};
      const pauseCycleDone = ${JSON.stringify(mode === 'global-pause' ? pauseCycleDone : null)};
      if (pauseCycleDone) {
        const transaction = Workspace.prototype.transactionWhenAvailable;
        Workspace.prototype.transactionWhenAvailable = function (run, signal, options = {}) {
          return transaction.call(this, run, signal, {
            ...options,
            retryAfterRollback(error) {
              if (!options.retryAfterRollback?.(error)) return false;
              // The failed write has rolled back. Let the parent finish the entire
              // pause cycle before the next admission check can sample the marker.
              const memory = new Int32Array(new SharedArrayBuffer(4));
              const deadline = performance.now() + 3000;
              while (!existsSync(pauseCycleDone) && performance.now() < deadline)
                Atomics.wait(memory, 0, 0, 2);
              if (!existsSync(pauseCycleDone)) throw Error('Missing pause-cycle completion witness.');
              return true;
            },
          });
        };
      }
      const original = ControlRegistry.prototype.lockActiveConnection;
      let first = true;
      let refusals = 0;
      ControlRegistry.prototype.lockActiveConnection = function (...args) {
        if (first) {
          first = false;
          writeFileSync(${JSON.stringify(reached)}, '');
          const memory = new Int32Array(new SharedArrayBuffer(4));
          const deadline = performance.now() + 3000;
          while (!existsSync(${JSON.stringify(attempt)}) && performance.now() < deadline)
            Atomics.wait(memory, 0, 0, 2);
          if (!existsSync(${JSON.stringify(attempt)})) throw Error('Missing contention witness.');
        }
        try { return original.apply(this, args); }
        catch (error) {
          if (error.details?.code === 'RESOURCE_BUSY')
            writeFileSync(${JSON.stringify(busy)}, String(++refusals));
          throw error;
        }
      };
    `,
    );
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: ['--import', router, join(source, 'src/runtime-mcp.js'), config],
        env: { ...process.env, AGENTLANE_STATE_DIR: directory },
        stderr: 'pipe',
      }),
    );
    await waitFor(() => registry.list().length === 1);
    const [{ id }] = registry.list();
    const edit = () =>
      client.callTool(
        {
          name: 'runtime_execute',
          arguments: {
            adapter: 'workspace',
            intent: 'edit',
            arguments: {
              name: 'target',
              version: 1,
              body: 'intended',
            },
          },
        },
        undefined,
        { timeout: 5500 },
      );

    const result = edit();
    result.catch(() => {});
    await waitFor(() => existsSync(reached));
    assert.equal(workspace.read('target').version, 1);
    registry.db.exec('BEGIN IMMEDIATE');
    locked = true;
    await writeFile(attempt, '');
    await waitFor(() => existsSync(busy));
    workspace.db.exec('PRAGMA busy_timeout=0');
    if (mode === 'workspace-takeover' && injectParentContention) {
      blocker = new Workspace(documents);
      blocker.db.exec('PRAGMA busy_timeout=0');
      await waitFor(() => {
        try {
          blocker.db.exec('BEGIN IMMEDIATE');
          return true;
        } catch (error) {
          if (!sqliteBusy(error)) throw error;
          return false;
        }
      });
      releaseBlocker = setTimeout(() => blocker.db.exec('ROLLBACK'), 10);
    }
    await waitFor(() => {
      try {
        // Own one writer transaction for all parent-side mutations. Releasing
        // the peer commit before hold() let the child reacquire the writer and
        // turn this fixture's zero-timeout takeover into an unhandled BUSY.
        workspace.transaction(() => {
          parentTransaction = true;
          try {
            assert.equal(workspace.read('target').version, 1);
            workspace.edit('peer', 1, 'peer committed');
            if (mode === 'workspace-takeover') {
              workspace.hold(true);
              workspace.hold(false);
            }
            if (mode === 'version-changed') workspace.edit('target', 1, 'newer author');
          } finally {
            parentTransaction = false;
          }
        });
        return true;
      } catch (error) {
        if (!sqliteBusy(error)) throw error;
        parentBusyRefusals++;
        return false;
      }
    });
    assert.equal(workspace.read('target').version, mode === 'version-changed' ? 2 : 1);
    if (mode === 'global-pause') {
      assert.equal(attentionControl('pause', directory), true);
      assert.equal(attentionControl('resume', directory), false);
      await writeFile(pauseCycleDone, '');
    }
    if (mode === 'sustained' && requireRetry)
      await waitFor(() => Number(readFileSync(busy, 'utf8')) === 4);
    registry.db.exec('ROLLBACK');
    locked = false;
    const answer = await result;
    const target = workspace.read('target');
    const history = registry.history(id).filter(({ intent }) => intent === 'edit');
    assert.equal(history.length, 1);
    if (!requireRetry || mode === 'sustained') {
      assert.equal(answer.structuredContent?.code, 'RESOURCE_BUSY', answer.content[0].text);
      assert.equal(answer.structuredContent?.retrySafe, true);
    } else if (mode === 'release') {
      assert(!answer.isError, answer.content[0].text);
      assert.deepEqual({ ...target }, { version: 2, body: 'intended' });
      assert.equal(history[0].outcome, 'acknowledged');
    } else if (mode === 'global-pause') {
      assert.equal(answer.structuredContent?.code, 'OPERATION_CANCELLED', answer.content[0].text);
      assert.equal(answer.structuredContent?.pauseReason, 'generation_changed');
      assert.match(answer.content[0].text, /paused during admission/i);
      assert.equal(history[0].outcome, 'global pause');
    } else if (mode === 'workspace-takeover') {
      assert.equal(answer.structuredContent?.code, 'OPERATION_CANCELLED', answer.content[0].text);
      assert.match(answer.content[0].text, /ownership changed/i);
    } else {
      assert(answer.isError);
      assert.match(answer.content[0].text, /version changed|ownership changed/i);
    }
    if (mode !== 'release' || !requireRetry)
      assert.equal(target.body, mode === 'version-changed' ? 'newer author' : 'original');
    return {
      mode,
      targetVersion: target.version,
      originalEditCommitted: target.body === 'intended',
      peerCommitted: workspace.read('peer').version === 2,
      code: answer.structuredContent?.code ?? (answer.isError ? 'REFUSED' : 'OK'),
      outcome: history[0].outcome,
      lateFenceRefusals: Number(readFileSync(busy, 'utf8')),
      parentBusyRefusals,
      ownershipEpoch: workspace.ownershipEpoch(),
    };
  } finally {
    if (releaseBlocker) clearTimeout(releaseBlocker);
    blocker?.close();
    if (locked) registry.db.exec('ROLLBACK');
    await client.close();
    registry.close();
    workspace.close();
  }
}

try {
  const outcomes = await Promise.allSettled(
    ['release', 'global-pause', 'workspace-takeover', 'version-changed', 'sustained'].map(exercise),
  );
  const failure = outcomes.find(({ status }) => status === 'rejected');
  if (failure) throw failure.reason;
  console.log(JSON.stringify({ cases: outcomes.map(({ value }) => value) }));
} finally {
  await rm(root, { recursive: true, force: true });
}
