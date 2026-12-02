import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ExecutionQueue } from '../src/execution-queue.js';

test(
  'terminal LaunchAgent preserves a separately granted socket and immutable image as individual arguments',
  { skip: process.platform !== 'darwin' },
  (t) => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'queue & service-')));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const directory = join(root, 'queue'),
      socket = join(root, 'engine.sock'),
      image = 'sha256:' + 'a'.repeat(64);
    new ExecutionQueue(directory, socket, image, true).close();
    const plist = execFileSync(process.execPath, ['scripts/queue-service.mjs', directory], {
      env: { ...process.env, AGENTLANE_STATE_DIR: root },
    });
    const service = JSON.parse(
      execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', '-'], { input: plist }),
    );
    assert.match(service.Label, /^org\.agentlane\.terminal-[0-9a-f]{24}$/);
    assert.deepEqual(service.ProgramArguments.slice(2), ['run', directory, socket, image]);
    assert.equal(service.EnvironmentVariables.AGENTLANE_STATE_DIR, root);
  },
);
