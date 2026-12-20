import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';
import { prepareReadinessTrace } from '../experiments/native-readiness-trace.mjs';
import { nativeFrame } from '../src/framing.js';
test('optional readiness trace preserves native bytes and excludes message contents', async (t) => {
  const profile = await mkdtemp(join(tmpdir(), 'al-ready-trace-'));
  t.after(() => rm(profile, { recursive: true, force: true }));
  const trace = await prepareReadinessTrace(profile);
  const marker = 'SYNTHETIC_UNRETAINED_ARGUMENT';
  const ready = nativeFrame({ event: 'ready' }),
    extra = nativeFrame({ event: 'other', args: { text: marker } }),
    input = nativeFrame({ event: 'disclosure' });
  const child = spawn(
    process.execPath,
    [
      '--import',
      trace.preload,
      '--eval',
      `process.stdout.write(Buffer.from(${JSON.stringify(ready.toString('base64'))},'base64'));process.stdout.write(Buffer.from(${JSON.stringify(extra.toString('base64'))},'base64'));process.stdin.once('data',()=>process.exit());`,
    ],
    { stdio: ['pipe', 'pipe', 'pipe'] },
  );
  const output = [];
  child.stdout.on('data', (chunk) => output.push(chunk));
  child.stdin.end(input);
  assert.equal(await new Promise((resolve) => child.on('close', resolve)), 0);
  assert.deepEqual(Buffer.concat(output), Buffer.concat([ready, extra]));
  const log = join(profile, 'stderr');
  await writeFile(log, marker + ' ENOENT');
  const report = await trace.collect(
    { evaluate: async () => [] },
    join(profile, 'absent-pid'),
    join(profile, 'state'),
    log,
  );
  assert(report.native.some((row) => row.stage === 'native-preload'));
  assert(report.native.some((row) => row.stage === 'native-output' && row.event === 'ready'));
  assert(report.native.some((row) => row.stage === 'native-input' && row.event === 'disclosure'));
  assert(!JSON.stringify(report).includes(marker));
  assert.deepEqual(report.nativeErrorCodes, ['ENOENT']);
});
