import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createRig } from './benchmark/rig.mjs';
import { sampleResources } from './benchmark/resources.mjs';
import { availableMemory } from '../src/memory-budget.js';
import { execFileSync } from 'node:child_process';
const server = createServer((req, res) =>
  res
    .writeHead(200, { 'Content-Type': 'text/html' })
    .end(
      '<input><canvas width="500" height="340"></canvas><script>const c=document.querySelector("canvas").getContext("2d"),a=c.createImageData(500,340);for(let i=0;i<a.data.length;i++) a.data[i]=i%4===3?255:Math.random()*256;c.putImageData(a,0,0)</script>',
    ),
);
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const url = 'http://127.0.0.1:' + server.address().port;
let rig, stop;
const clients = [],
  pids = [],
  samples = [],
  times = [];
try {
  rig = await createRig(url, { backend: 'agentlane', skipOpen: true, timeout: 15000 });
  await rig.human.locator('input').fill('draft');
  for (let i = 0; i < Number(process.argv[2] ?? 3); i++) {
    const client = new Client({ name: 'memory-probe', version: '1' });
    clients.push(client);
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: ['src/mcp.js'],
      env: { AGENTLANE_STATE_DIR: rig.bridgeState },
    });
    await client.connect(transport);
    pids.push(transport.pid);
    const reply = await client.callTool({ name: 'lane_open', arguments: { url } });
    assert(!reply.isError, reply.content[0]?.text);
  }
  const host = Number(await readFile(rig.nativePidFile, 'utf8'));
  stop = sampleResources(
    { browserPid: rig.browserPid, mcpPids: pids },
    (s) => {
      const pressure =
        process.platform === 'darwin'
          ? execFileSync('/usr/sbin/sysctl', ['-n', 'kern.memorystatus_vm_pressure_level'], {
              encoding: 'utf8',
            }).trim()
          : null;
      samples.push([
        availableMemory() / 2 ** 20,
        pressure,
        s.browserTree?.rssKiB / 1024,
        s.mcpTree?.rssKiB / 1024,
        Number(execFileSync('ps', ['-o', 'rss=', '-p', String(host)])) / 1024,
      ]);
    },
    200,
  );
  const start = performance.now();
  await Promise.all(
    clients.map(async (client, i) => {
      for (let j = 0; j < Number(process.argv[3] ?? 50); j++) {
        const t = performance.now();
        const reply = await client.callTool({ name: 'lane_screenshot', arguments: {} });
        if (!reply.isError) assert(JSON.parse(reply.content[1].text).frame);
        times.push([
          i,
          performance.now() - t,
          reply.isError ? reply.content[0].text : reply.content[0].data.length,
        ]);
      }
    }),
  );
  assert.equal(await rig.human.locator('input').inputValue(), 'draft');
  console.log(JSON.stringify({ ms: performance.now() - start, times, samples }));
} finally {
  await stop?.();
  await Promise.allSettled(clients.map((c) => c.close()));
  await rig?.close();
  server.close();
}
