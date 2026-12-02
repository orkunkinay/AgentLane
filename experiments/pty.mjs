import { ContainerPty } from '../src/container-pty.js';
import { openEngine } from '../src/isolated-shell.js';
import { setTimeout as delay } from 'node:timers/promises';
import assert from 'node:assert/strict';
const [socket, image] = process.argv.slice(2);
const pty = new ContainerPty(await openEngine(socket, image), socket, image);
try {
  await pty.open();
  async function see(pattern) {
    for (let i = 0; i < 100; i++) {
      const observation = pty.read();
      if (pattern.test(observation.text)) return observation;
      await delay(25);
    }
    throw Error('PTY output missing.');
  }
  let shot = await see(/[$#] /);
  await pty.input(shot.frame, shot.revision, 'export FIXTURE=retained\n');
  await assert.rejects(pty.input(shot.frame, shot.revision, 'invalid'), /Read the current/);
  shot = await see(/retained[\r\n]+[$#] /);
  await pty.input(shot.frame, shot.revision, 'printf "result %s\\n" "$FIXTURE"; tty\n');
  await see(/result retained[\r\n]+\/dev\/pts\/0/);
  console.log(
    'Verified isolated PTY, persistent shell variable, command output and stale-token rejection.',
  );
} finally {
  await pty.close();
}
