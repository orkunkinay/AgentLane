import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { grantCapture } from '../src/native-grant.js';
const [path, ...target] = process.argv.slice(2);
if (!path || target.length !== 3)
  throw Error(
    'Supply a new private grant path followed by PID, process start witness and window ID.',
  );
const helper = fileURLToPath(new URL('../artifacts/native/window-observer', import.meta.url));
const record = JSON.parse(
  execFileSync(helper, ['observe', ...target], { encoding: 'utf8', timeout: 2000 }),
);
if (!record.onScreen) throw Error('Select a visible dedicated window.');
grantCapture(path, target);
console.log('Issued one capture of the selected window. The grant expires in two minutes.');
