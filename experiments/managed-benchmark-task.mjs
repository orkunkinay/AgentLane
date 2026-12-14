import { setTimeout as delay } from 'node:timers/promises';
import { unlinkSync, writeFileSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const [kind, ...args] = process.argv.slice(2);
if (kind === 'browser') {
  const [state, url] = args;
  process.env.AGENTLANE_STATE_DIR = state;
  const { BrowserClient } = await import('../src/client.js');
  const browser = new BrowserClient({ ephemeral: true });
  try {
    await browser.call('open', { url });
    const shot = await browser.call('screenshot', {});
    if (
      !shot.frame ||
      !Buffer.from(shot.data, 'base64')
        .subarray(0, 8)
        .equals(Buffer.from('89504e470d0a1a0a', 'hex'))
    )
      throw Error('No usable browser observation.');
    await browser.call('click', { frame: shot.frame, x: 100, y: 80 });
    process.stdout.write('observed');
  } finally {
    try {
      await browser.call('close', {});
    } finally {
      browser.close();
    }
  }
} else {
  const [job, token, first, last, mib, cpu] = args;
  const working = fileURLToPath(new URL('./fixture-' + token, 'file://' + job + '/'));
  await delay(Number(first));
  const data = Buffer.alloc(Number(mib) * 1024 ** 2, 0x2a);
  if (data.length) {
    writeFileSync(working, data.subarray(0, 1024 ** 2), { mode: 0o600 });
    if (readFileSync(working)[0] !== 0x2a) throw Error('I/O oracle mismatch.');
    unlinkSync(working);
  }
  const deadline = performance.now() + Number(cpu);
  let checksum = 0;
  while (performance.now() < deadline) checksum += Math.sqrt((checksum % 199) + 17);
  await delay(Number(last));
  if (checksum < 0 || (data.length && data.at(-1) !== 0x2a)) throw Error('Memory oracle mismatch.');
  process.stdout.write(token);
}
