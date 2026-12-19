import { readFile } from 'node:fs/promises';
import { startEgress } from '../src/platform/egress.js';

async function main() {
  const path = process.argv[2];
  if (!path || process.argv.length !== 3) throw Error('Invalid invocation');
  const config = JSON.parse(await readFile(path, 'utf8'));
  if (!config || typeof config.origin !== 'string') throw Error('Invalid config');
  const proxy = await startEgress({
    origins: [config.origin],
    host: '0.0.0.0',
    port: 8080,
    internalNetwork: true,
  });
  let closing = false;
  for (const signal of ['SIGTERM', 'SIGINT'])
    process.once(signal, () => {
      if (closing) return;
      closing = true;
      proxy.close().catch(() => {
        process.exitCode = 1;
      });
    });
  console.log(JSON.stringify({ event: 'egress_ready' }));
}
main().catch(() => {
  console.error(JSON.stringify({ event: 'egress_start_failed' }));
  process.exitCode = 1;
});
