#!/usr/bin/env node
// Invoked by the disposable native-window fixture with its own never-ordered target.
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { grantCapture } from '../src/native-grant.js';
const [action, pid, launch, id] = process.argv.slice(2);
assert.ok(['verify', 'observe'].includes(action));
const dir = mkdtempSync(join(tmpdir(), 'native-tcc-fixture-'));
const grant = join(dir, 'permit'),
  config = join(dir, 'runtime.json');
const client = new Client({ name: 'native-permission-fixture', version: '1' });
try {
  grantCapture(grant, [pid, launch, id]);
  writeFileSync(
    config,
    JSON.stringify({
      native: { pid: Number(pid), launch, id: Number(id), roles: true, captureGrant: grant },
    }),
  );
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [resolve('src/runtime-mcp.js'), config],
      env: { AGENTLANE_STATE_DIR: dir },
    }),
  );
  const call = (intent) =>
    client.callTool({
      name: 'runtime_execute',
      arguments: { adapter: 'native', intent, arguments: {} },
    });
  const read = async (intent) => {
    const r = await call(intent);
    assert.ok(!r.isError, r.content[0].text);
    return JSON.parse(r.content[0].text);
  };
  const status = await read('permissions');
  assert.equal(typeof status.accessibility, 'boolean');
  assert.equal(typeof status.screenRecording, 'boolean');
  if (!status.screenRecording) {
    const denied = await call('preview');
    assert.equal(denied.isError, true);
    assert.match(denied.content[0].text, /permission.*unused/);
    assert.equal(existsSync(grant + '.used'), false);
  }
  if (!status.accessibility) {
    const denied = await call('roles');
    assert.equal(denied.isError, true);
    assert.match(denied.content[0].text, /Accessibility permission/);
  }
  if (action === 'verify' && status.screenRecording) {
    const r = await call('preview');
    assert.ok(!r.isError, r.content[0].text);
    assert.equal(r.content[0].type, 'image');
    assert.equal(Buffer.from(r.content[0].data, 'base64').readUInt32BE(0), 0x89504e47);
    assert.equal(existsSync(grant + '.used'), true);
    assert.equal((await call('preview')).isError, true);
  }
  if (action === 'verify' && status.accessibility) {
    assert.ok((await read('roles')).roles.includes('AXWindow'));
  }
  console.error(JSON.stringify(status));
  console.log(JSON.stringify(await read('observe')));
} finally {
  await client.close();
  rmSync(dir, { recursive: true, force: true });
}
