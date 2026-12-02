import { ContainerPty } from '../src/container-pty.js';
import { openEngine } from '../src/isolated-shell.js';
import { setTimeout as delay } from 'node:timers/promises';
import { stripVTControlCharacters } from 'node:util';
import assert from 'node:assert/strict';
const [socket, image] = process.argv.slice(2);
const pty = new ContainerPty(await openEngine(socket, image), socket, image);
try {
  await pty.open();
  async function see(pattern) {
    for (let i = 0; i < 100; i++) {
      const observation = pty.read();
      if (pattern.test(stripVTControlCharacters(observation.text))) return observation;
      await delay(25);
    }
    throw Error(
      'Synthetic PTY output missing for ' +
        pattern +
        ' ' +
        JSON.stringify(stripVTControlCharacters(pty.read().text).slice(-800)),
    );
  }
  let shot = await see(/[$#] /);
  await pty.input(shot.frame, shot.revision, 'export FIXTURE=retained\n');
  await assert.rejects(pty.input(shot.frame, shot.revision, 'invalid'), /Read the current/);
  shot = await see(/retained[\r\n]+[$#] /);
  await pty.input(shot.frame, shot.revision, 'printf "result %s\\n" "$FIXTURE"; tty\n');
  await see(/result retained[\r\n]+\/dev\/pts\/0/);
  shot = await see(/\/dev\/pts\/0[\r\n]+[$#] /);
  await pty.input(
    shot.frame,
    shot.revision,
    "node inspect -e 'const sample=3; debugger; console.log(sample*2)'\n",
  );
  shot = await see(/Break on start[\s\S]*debug> /);
  await pty.input(shot.frame, shot.revision, 'cont\n');
  shot = await see(/break in|break at/i);
  // The real inspector pauses at the debugger statement after initialization.
  await delay(75);
  shot = pty.read();
  await pty.input(shot.frame, shot.revision, 'exec sample * 2\n');
  await see(/6[\r\n]+debug> /);
  console.log(
    'Verified isolated PTY, persistent shell variable, command output and stale-token rejection.',
  );
} finally {
  await pty.close();
}
