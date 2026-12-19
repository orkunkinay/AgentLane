import { startEgress } from '../src/platform/egress.js';
import { read } from '../src/platform/operator-file.js';
import { checkGateway, serveGateway } from '../src/platform/private-egress.js';
import { validateConfig } from '../src/platform/worker.js';

async function main() {
  const [path, mode] = process.argv.slice(2);
  if (
    !path ||
    process.argv.length > 4 ||
    ![undefined, '--health', '--internal-network'].includes(mode)
  )
    throw Error('Invalid invocation');
  const config = read(path);
  if (mode === '--health') return checkGateway(validateConfig(config));
  const proxy =
    mode === '--internal-network'
      ? await startEgress({
          origins: [config.origin],
          host: '0.0.0.0',
          port: 8080,
          internalNetwork: true,
        })
      : await serveGateway(validateConfig(config));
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
