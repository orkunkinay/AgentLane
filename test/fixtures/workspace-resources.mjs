// Opt-in child-only resource samples for workspace protocol fixtures. The real
// admission, pause generation, ownership, editor and helper lifecycle code runs.
import os from 'node:os';
import child from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { appendFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { EventEmitter } from 'node:events';
import { promisify } from 'node:util';
import { basename } from 'node:path';
const marker = process.env.AGENTLANE_WORKSPACE_FIXTURE_SAMPLES;
if (!marker) throw Error('Workspace resource fixture requires a disposable sample witness');
const mode = process.env.AGENTLANE_WORKSPACE_FIXTURE_PRESSURE ?? 'normal';
if (!['normal', 'high'].includes(mode)) throw Error('Unknown workspace fixture pressure');
let records = 0;
function witness(sensor, value) {
  if (records++ < 128)
    appendFileSync(marker, JSON.stringify({ sensor, value }) + '\n', { mode: 0o600 });
}
os.freemem = () => {
  const value = mode === 'high' ? 0 : 1024 ** 3;
  witness('free', value);
  return value;
};
os.loadavg = () => [0, 0, 0];
os.availableParallelism = () => 4;
const original = child.execFile;
const runOriginal = promisify(original);
const sampler = fileURLToPath(new URL('../../artifacts/native/resource-sample', import.meta.url));
child.execFile = function (file, args, ...rest) {
  let stdout;
  if (file === '/usr/bin/pmset' && JSON.stringify(args) === '["-g","batt"]')
    stdout = "Now drawing from 'AC Power'\n";
  else if (file === sampler)
    stdout = JSON.stringify({ networkBytes: 0, thermal: 0, lowPower: false, gpuPercent: 0 });
  else if (file === '/usr/bin/vm_stat')
    stdout = 'Mach Virtual Memory Statistics: (page size of 16384 bytes)\nPages purgeable: 0.\n';
  if (stdout === undefined) return original.call(this, file, args, ...rest);
  const callback = rest.at(-1);
  if (typeof callback !== 'function') throw Error('Expected resource sample callback');
  witness(
    'sampler',
    file === '/usr/bin/vm_stat'
      ? 'purgeable-zero'
      : file === '/usr/bin/pmset'
        ? 'ac-power'
        : 'normal-thermal',
  );
  const processFixture = new EventEmitter();
  processFixture.kill = () => false;
  process.nextTick(() => callback(null, stdout, ''));
  return processFixture;
};
// Preserve Node's native promise.child, binary output and cancellation behavior.
// Only sampler callbacks above are synthetic. Every actual helper still executes.
child.execFile[promisify.custom] = (file, args, options) => {
  witness('helper', basename(file));
  return runOriginal(file, args, options);
};
syncBuiltinESMExports();
