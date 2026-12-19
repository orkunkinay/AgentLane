import { assertPrivateDisplay } from './guard.mjs';
assertPrivateDisplay();
const { spawn } = await import('node:child_process');
const { mkdir, access } = await import('node:fs/promises');
await mkdir('/tmp/home', { recursive: true });
const xvfb = spawn(
  'Xvfb',
  [':99', '-screen', '0', '1600x1000x24', '-nolisten', 'tcp', '-noreset'],
  { stdio: ['ignore', 'ignore', 'inherit'] },
);
let wm;
try {
  for (let i = 0; i < 100; i++) {
    try {
      await access('/tmp/.X11-unix/X99');
      break;
    } catch {
      await new Promise((r) => setTimeout(r, 50));
    }
  }
  wm = spawn('openbox', [], { stdio: ['ignore', 'ignore', 'inherit'] });
  await new Promise((r) => setTimeout(r, 500));
  await import('./run.mjs');
} finally {
  wm?.kill();
  xvfb.kill();
}
