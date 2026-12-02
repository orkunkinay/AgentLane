import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Workspace } from '../src/workspace.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
const [socket, image] = process.argv.slice(2);
const root = await mkdtemp(join(tmpdir(), 'lane-yaml-')),
  directory = join(root, 'stage');
const client = new Client({ name: 'provider-fixture', version: '1' }),
  body = 'release:   42\n';
const ws = new Workspace(directory, [{ name: 'app.yaml', body }]);
try {
  const cfg = join(root, 'config.json');
  await writeFile(
    cfg,
    JSON.stringify({ workspace: directory, terminal: { socket, image, yamlProvider: true } }),
  );
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ['src/runtime-mcp.js', cfg],
      env: { AGENTLANE_STATE_DIR: root },
    }),
  );
  const call = (action, name = 'app.yaml') =>
    client.callTool({ name: 'runtime_yaml', arguments: { action, name } });
  for (const action of ['symbols', 'format']) {
    const r = await call(action);
    assert.ok(!r.isError, r.content[0].text);
    const v = JSON.parse(r.content[0].text);
    assert.equal(v.version, 1);
    assert.equal(v.name, 'app.yaml');
    if (action === 'symbols') assert.equal(v.result[0].name, 'release');
    else assert.equal(v.result[0].newText, 'release: 42\n');
  }
  assert.ok((await call('symbols', 'other.yaml')).isError);
  assert.equal(ws.read('app.yaml').body, body);
  console.log(
    'Verified isolated YAML symbols and versioned format proposal; ungranted file refused.',
  );
} finally {
  await client.close();
  ws.close();
  await rm(root, { recursive: true, force: true });
}
