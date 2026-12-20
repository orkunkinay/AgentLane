import { assertPrivateDisplay, attentionMode } from './guard.mjs';
assertPrivateDisplay();
const { spawn } = await import('node:child_process');
const { mkdir, access } = await import('node:fs/promises');
const mode = attentionMode(process.env);
for (const path of ['/tmp/.X11-unix/X99', '/tmp/.X99-lock']) {
  try {
    await access(path);
    throw Error('Private display must be fresh');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}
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
  await access('/tmp/.X11-unix/X99');
  if (xvfb.exitCode !== null || xvfb.signalCode) throw Error('Private Xvfb did not start');
  wm = spawn('openbox', [], { stdio: ['ignore', 'ignore', 'inherit'] });
  await new Promise((r) => setTimeout(r, 500));
  if (wm.exitCode !== null || wm.signalCode) throw Error('Private window manager did not start');
  if (mode === 'TAKEOVER') {
    const { createRig } = await import('./rig.mjs');
    const { runTakeoverScope } = await import('../../experiments/takeover-scope.mjs');
    await runTakeoverScope(createRig, process.env.AGENTLANE_ATTENTION_OBSERVE === '1');
  } else await import(mode === 'EDITING' ? './editing.mjs' : './run.mjs');
} finally {
  wm?.kill();
  xvfb.kill();
}
