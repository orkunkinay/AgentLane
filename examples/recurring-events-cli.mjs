// Explicit one-shot operator invocation. No scheduler or browser is launched here.
import { read } from '../src/platform/operator-file.js';
import { openFleet, validateConfig } from '../src/platform/worker.js';
import { openEventLedger } from './recurring-events.mjs';
const [configPath, directory, manifestPath, ...extra] = process.argv.slice(2);
let fleet, ledger;
try {
  if (!configPath || !directory || !manifestPath || extra.length) throw Error('Invalid arguments');
  const config = validateConfig(read(configPath));
  fleet = openFleet(config);
  ledger = openEventLedger({ directory, config });
  const result = ledger.batch(fleet, read(manifestPath));
  // Only bounded summary metadata goes to stdout. Event and receipt values stay private.
  console.log(JSON.stringify(result));
} catch {
  console.error('Recurring batch stopped. Review the private manifest, queue and ledger.');
  process.exitCode = 1;
} finally {
  try {
    ledger?.close();
  } finally {
    fleet?.close();
  }
}
