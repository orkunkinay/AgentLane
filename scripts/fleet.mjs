import { readFileSync, lstatSync } from 'node:fs';
import { validateConfig, openFleet, submitCollection, workOnce } from '../src/platform/worker.js';
function read(path) {
  if (lstatSync(path).size > 65536) throw Error('Configuration file too large');
  return JSON.parse(readFileSync(path, 'utf8'));
}
const [action, path, arg, extra] = process.argv.slice(2);
let fleet;
try {
  const config = validateConfig(read(path));
  fleet = openFleet(config, { init: action === 'init' });
  let result;
  if (action === 'init' || action === 'health' || action === 'status')
    result = arg ? fleet.status(arg) : fleet.stats();
  else if (action === 'submit') result = submitCollection(fleet, config, read(arg));
  else if (['pause', 'resume', 'revoke'].includes(action)) result = fleet.control(action);
  else if (action === 'cancel') result = fleet.control(action, { id: arg });
  else if (action === 'reconcile') result = fleet.control(action, { id: arg, outcome: extra });
  else if (action === 'cleanup') result = fleet.cleanup({ before: arg ? Number(arg) : undefined });
  else if (action === 'result') result = fleet.status(arg, { includePrivate: true });
  else if (action === 'timeline') result = fleet.timeline(arg);
  else if (action === 'work') {
    const abort = new AbortController();
    process.once('SIGINT', () => abort.abort());
    process.once('SIGTERM', () => abort.abort());
    while (!abort.signal.aborted) {
      const outcomes = await Promise.all(
        Array.from({ length: config.capacity }, () =>
          workOnce(fleet, config, { signal: abort.signal }),
        ),
      );
      if (outcomes.every((r) => !r.worked))
        await new Promise((r) => {
          const timer = setTimeout(done, 1000);
          function done() {
            clearTimeout(timer);
            abort.signal.removeEventListener('abort', done);
            r();
          }
          abort.signal.addEventListener('abort', done, { once: true });
        });
    }
    result = fleet.stats();
  } else throw Error('Unknown fleet command');
  console.log(JSON.stringify(result));
} catch {
  console.error('Fleet command failed. Check private configuration, grants and operation state.');
  process.exitCode = 1;
} finally {
  fleet?.close();
}
