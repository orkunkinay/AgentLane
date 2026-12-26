// Ten bounded edit pairs through real stdio MCP clients and private SQLite.
// Admission gates preserve the observed epoch, including takeover and handback.
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { Workspace } from '../src/workspace.js';
import { createReportOutput, gitText } from './report-output.mjs';

const output = createReportOutput('workspace-edit-contention');
const root = mkdtempSync(join(tmpdir(), 'workspace-edit-contention-'));
const directory = join(root, 'workspace');
const workspace = new Workspace(directory, [{ name: 'note', body: 'before' }]);
const sampler = fileURLToPath(new URL('../test/fixtures/workspace-resources.mjs', import.meta.url));
const preload = join(root, 'preload.mjs');
const modeFile = join(root, 'mode');
const clients = ['one', 'two'].map((name) => new Client({ name, version: '1' }));
writeFileSync(
  preload,
  `
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { Workspace } from ${JSON.stringify(new URL('../src/workspace.js', import.meta.url).href)};
const original = Workspace.prototype.admissionEpoch;
const transaction = Workspace.prototype.transaction;
let waiting;
Workspace.prototype.transaction = function (...args) {
  try {
    return transaction.apply(this,args);
  } catch(error) {
    if(waiting && error.details?.code==='RESOURCE_BUSY') {
      writeFileSync(waiting, '');
      waiting=undefined;
    }
    throw error;
  }
};
Workspace.prototype.admissionEpoch = function () {
  const { mode, round } = JSON.parse(readFileSync(${JSON.stringify(modeFile)}, 'utf8'));
  const epoch = original.call(this);
  if (mode !== 'normal') {
    const marker = ${JSON.stringify(root)} + '/' + round + '-' + process.env.CONTENTION_CLIENT;
    waiting=marker+'-busy';
    writeFileSync(marker, '');
    const deadline = performance.now() + 5000;
    const sleep = new Int32Array(new SharedArrayBuffer(4));
    while (!existsSync(${JSON.stringify(root)} + '/' + round + '-go')) {
      if (performance.now() > deadline) throw Error('Admission gate timeout');
      Atomics.wait(sleep, 0, 0, 5);
    }
  }
  return epoch;
};
`,
);
const results = [];
const report = {
  sourceCommit: gitText(['status', '--porcelain']) === '' ? gitText(['rev-parse', 'HEAD']) : null,
  node: process.version,
  platform: process.platform,
  status: 'incomplete',
  results,
};
try {
  await Promise.all(
    clients.map((client, index) =>
      client.connect(
        new StdioClientTransport({
          command: process.execPath,
          args: [
            '--import',
            sampler,
            '--import',
            preload,
            fileURLToPath(new URL('../src/workspace-mcp.js', import.meta.url)),
            directory,
          ],
          env: {
            HOME: root,
            AGENTLANE_STATE_DIR: root,
            CONTENTION_CLIENT: String(index),
            AGENTLANE_WORKSPACE_FIXTURE_SAMPLES: join(root, 'samples-' + index),
          },
        }),
      ),
    ),
  );
  for (const mode of [
    'normal',
    'reserved',
    'exclusive-before',
    'exclusive-after',
    'takeover-after',
  ]) {
    for (let sample = 0; sample < 2; sample++) {
      const round = results.length;
      writeFileSync(modeFile, JSON.stringify({ mode, round }));
      const before = workspace.read('note');
      const started = performance.now();
      if (mode === 'reserved') workspace.db.exec('BEGIN IMMEDIATE');
      if (mode === 'exclusive-before') workspace.db.exec('BEGIN EXCLUSIVE');
      const proposals = ['first-' + round, 'second-' + round];
      const edits = clients.map((client, index) =>
        client.callTool({
          name: 'workspace_edit',
          arguments: {
            name: 'note',
            version: before.version,
            body: proposals[index],
          },
        }),
      );
      if (!['normal', 'exclusive-before'].includes(mode)) {
        const deadline = performance.now() + 5000;
        while (![0, 1].every((index) => existsSync(join(root, round + '-' + index)))) {
          assert(
            performance.now() < deadline,
            'Both clients must capture ownership before release',
          );
          await delay(5);
        }
        if (mode === 'exclusive-after' || mode === 'takeover-after')
          workspace.db.exec('BEGIN EXCLUSIVE');
        if (mode === 'takeover-after') {
          workspace.hold(true);
          workspace.hold(false);
        }
        writeFileSync(join(root, round + '-go'), '');
        while (![0, 1].every((index) => existsSync(join(root, round + '-' + index + '-busy')))) {
          assert(performance.now() < deadline, 'Both edits must encounter the competing writer');
          await delay(5);
        }
        workspace.db.exec('COMMIT');
      }
      const replies = await Promise.all(edits);
      const elapsedMs = Math.round(performance.now() - started);
      if (mode === 'exclusive-before') workspace.db.exec('ROLLBACK');
      const after = workspace.read('note');
      const successes = replies.filter((reply) => !reply.isError).length;
      assert.equal(after.version - before.version, successes);
      assert.ok(successes <= 1);
      if (['exclusive-before', 'takeover-after'].includes(mode)) assert.equal(successes, 0);
      else assert.equal(successes, 1);
      if (successes)
        assert.equal(after.body, proposals[replies.findIndex((reply) => !reply.isError)]);
      let postCommitRefusal;
      if (successes) {
        const stale = await clients[0].callTool({
          name: 'workspace_edit',
          arguments: {
            name: 'note',
            version: before.version,
            body: 'stale-after-commit',
          },
        });
        assert(stale.isError);
        assert.match(stale.content[0].text, /version changed/);
        assert.equal(workspace.read('note').version, after.version);
        postCommitRefusal = 'VERSION_CONFLICT';
      }
      const outcomes = replies.map((reply) => {
        if (!reply.isError) return 'COMMITTED';
        if (/version changed/.test(reply.content[0].text)) return 'VERSION_CONFLICT';
        const code = reply.structuredContent?.code;
        assert(['RESOURCE_BUSY', 'OPERATION_CANCELLED'].includes(code));
        assert.equal(reply.structuredContent.mayHaveExecuted, false);
        return code;
      });
      if (mode === 'exclusive-before')
        assert(outcomes.every((outcome) => outcome === 'RESOURCE_BUSY'));
      if (mode === 'takeover-after')
        assert(outcomes.every((outcome) => outcome === 'OPERATION_CANCELLED'));
      if (['reserved', 'exclusive-after'].includes(mode))
        assert(outcomes.includes('VERSION_CONFLICT'));
      results.push({
        mode,
        sample,
        elapsedMs,
        effects: successes,
        version: after.version,
        outcomes,
        ...(postCommitRefusal ? { postCommitRefusal } : {}),
      });
    }
  }
  report.pairs = results.length;
  report.effects = results.reduce((n, result) => n + result.effects, 0);
  report.finalVersion = workspace.read('note').version;
  assert.equal(report.pairs, 10);
  assert.equal(report.effects, 6);
  assert.equal(report.finalVersion, 1 + report.effects);
  report.status = 'passed';
  console.log(JSON.stringify(report));
} finally {
  await Promise.allSettled(clients.map((client) => client.close()));
  workspace.close();
  rmSync(root, { recursive: true, force: true });
  output.write(report);
}
