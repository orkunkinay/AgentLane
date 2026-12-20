import { assertPrivateDisplay, assertEditingDisplay } from './guard.mjs';
assertPrivateDisplay();
const { spawn } = await import('node:child_process');
const { mkdir, access } = await import('node:fs/promises');
const editing = process.env.AGENTLANE_ATTENTION_EDITING === '1';
if (
  process.env.AGENTLANE_ATTENTION_EDITING !== undefined &&
  !['0', '1'].includes(process.env.AGENTLANE_ATTENTION_EDITING)
)
  throw Error('Invalid editing mode');
if (editing) {
  assertEditingDisplay();
  for (const path of ['/tmp/.X11-unix/X99', '/tmp/.X99-lock']) {
    try {
      await access(path);
      throw Error('Private display must be fresh');
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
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
  if (editing) {
    await access('/tmp/.X11-unix/X99');
    if (xvfb.exitCode !== null || xvfb.signalCode) throw Error('Private Xvfb did not start');
  }
  wm = spawn('openbox', [], { stdio: ['ignore', 'ignore', 'inherit'] });
  await new Promise((r) => setTimeout(r, 500));
  await import(process.env.AGENTLANE_ATTENTION_EDITING === '1' ? './editing.mjs' : './run.mjs');
} finally {
  wm?.kill();
  xvfb.kill();
}
