import { capabilities, grantSchema } from '../src/platform/catalog.js';
import { policyFor } from '../src/platform/policy.js';
const [command = 'capabilities', ...rest] = process.argv.slice(2);
try {
  if (rest.length) throw Error();
  let value;
  if (command === 'capabilities') value = capabilities();
  else if (command === 'schema') value = grantSchema();
  else if (command === 'environment') {
    const { chromeEnvironment } = await import('../src/platform/index.js');
    value = { environment: await chromeEnvironment({ signal: AbortSignal.timeout(6000) }) };
  } else if (command === 'check-grant') {
    // Never put application input in process arguments, terminal history or errors.
    const chunks = [];
    let size = 0;
    for await (const chunk of process.stdin) {
      size += chunk.length;
      if (size > 65536) throw Error();
      chunks.push(chunk);
    }
    const policy = policyFor(
      JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))),
    );
    value = {
      valid: true,
      actions: policy.actions.length,
      urls: policy.urls.length,
      models: policy.models.length,
      pixels: policy.pixels,
    };
  } else throw Error();
  console.log(JSON.stringify(value, null, 2));
} catch {
  const code =
    command === 'check-grant'
      ? 'INVALID_GRANT'
      : command === 'environment'
        ? 'ENVIRONMENT_UNAVAILABLE'
        : 'INVALID_COMMAND';
  console.error(
    JSON.stringify({ code, commands: ['capabilities', 'schema', 'check-grant', 'environment'] }),
  );
  process.exitCode = 1;
}
