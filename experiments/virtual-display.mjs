import { writeFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { VirtualDisplay } from '../src/virtual-display.js';
import { openEngine } from '../src/isolated-shell.js';
import { setTimeout as delay } from 'node:timers/promises';
const [socket, image] = process.argv.slice(2);
const engine = await openEngine(socket, image),
  display = new VirtualDisplay(engine, image);
try {
  await display.open();
  const before = await display.observe();
  await display.input({ frame: before.frame, action: 'click', x: 100, y: 50 });
  await assert.rejects(
    display.input({ frame: before.frame, action: 'key', key: 'Return' }),
    /single-use/,
  );
  const current = await display.observe();
  await display.input({
    frame: current.frame,
    action: 'type',
    text: 'echo agentlane > /tmp/visual-test',
  });
  await display.input({ frame: (await display.observe()).frame, action: 'key', key: 'Return' });
  await delay(100);
  assert.equal(
    (await engine.control(['exec', display.name, 'cat', '/tmp/visual-test'])).stdout.trim(),
    'agentlane',
  );
  assert.notEqual((await display.observe()).data, before.data);
  await display.pause();
  await assert.rejects(display.observe(), /active isolated display/);
  await display.resume();
  await display.input({
    frame: (await display.observe()).frame,
    action: 'type',
    text: 'pwd; id -un; xdotool getdisplaygeometry; cat /tmp/visual-test',
  });
  await display.input({ frame: (await display.observe()).frame, action: 'key', key: 'Return' });
  await delay(150);
  const final = await display.observe();
  if (process.env.AGENTLANE_CAPTURE_DISPLAY)
    writeFileSync(process.env.AGENTLANE_CAPTURE_DISPLAY, Buffer.from(final.data, 'base64'));
  console.log(
    'Verified Xvfb capture, isolated X11 click, keyboard, text, stale token and command outcome.',
  );
} finally {
  await display.close();
}
