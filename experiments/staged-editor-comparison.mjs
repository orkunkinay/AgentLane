// Run two locally built helpers in alternating order with synthetic text.
// Include completed and failed calls. Compare all reply fields, replacing
// only the PNG bytes with their digest. A timeout is never an equal pair.
import { spawnSync } from 'node:child_process';
import { isDeepStrictEqual } from 'node:util';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { editorBinary } from '../src/appkit-editor.js';
import { createReportOutput } from './report-output.mjs';
const words = process.argv.at(-1) === '--words';
const args = process.argv.slice(2, words ? -1 : undefined);
if (process.platform !== 'darwin' || args.length < 1 || args.length > 2)
  throw Error(
    'Usage on macOS: node experiments/staged-editor-comparison.mjs <prior-binary> [current-binary] [--words]',
  );
const before = resolve(args[0]),
  after = resolve(args[1] ?? editorBinary);
const digest = (path) => createHash('sha256').update(readFileSync(path)).digest('hex');
const binarySha256 = { before: digest(before), after: digest(after) };
const output = createReportOutput('staged-editor-comparison');
const identifier = 'uPr2AzBc99ZZabc77Y9'.repeat(3450);
const bodies = words
  ? [
      ...[99, 100, 101, 200, 4095, 4096, 4097, 65536].map((size) => identifier.slice(0, size)),
      '0'.repeat(6700),
      'fifl'.repeat(2100),
      'Z'.repeat(70) + ' ' + 'AB6'.repeat(2100),
      'a'.repeat(60) + '-' + 'b'.repeat(6200),
      'L'.repeat(65) + '中' + '8'.repeat(5010),
    ]
  : [
      '',
      'a',
      '\n'.repeat(42),
      '\r\n'.repeat(49),
      '\r'.repeat(49) + 'x',
      'A '.repeat(3200),
      'Z'.repeat(6600),
      'A\n'.repeat(75) + '👋🏻',
      '👩🏿‍🎨 中文 カナ 🧑‍🧑‍🧒‍🧒\n'.repeat(73),
      'abc אבג  مرحبا שָׁלוֹם e\u0301 😀\t\n'.repeat(72),
      '\u200e\u200f\u2066\u2069\u2028'.repeat(200),
      '🌙. 🧑‍💻. 🍎🙂'.repeat(640),
      'â\u0301\u0301\u0301\u0301\n'.repeat(58),
      'खेल में छात्र काम करते हैं\n'.repeat(120),
      'abcdef라면\u2028'.repeat(64),
      '国界'.repeat(5000),
      'a\r\n\r\n\r\n\r\n'.repeat(154) + '\n',
      '👾'.repeat(3555) + '\n\n',
      '🌻\n'.repeat(46) + '最後\n',
      'אֲבָל\t'.repeat(1100),
    ];
const trials = [];
let different = 0,
  failed = 0;
const call = (binary, input) => {
  const start = performance.now();
  const child = spawnSync(binary, [], {
    input: JSON.stringify(input),
    encoding: 'utf8',
    timeout: 3000,
    maxBuffer: 4 * 1024 * 1024,
    env: {},
  });
  const elapsedMs = Math.round(performance.now() - start);
  if (child.status !== 0)
    return { elapsedMs, status: child.status, failure: child.error?.code ?? 'process' };
  const result = JSON.parse(child.stdout);
  if (result.data) {
    result.pngSha256 = createHash('sha256')
      .update(Buffer.from(result.data, 'base64'))
      .digest('hex');
    delete result.data;
  }
  return { elapsedMs, status: 0, result };
};
for (const [i, body] of bodies.entries()) {
  let no = 0;
  for (const input of [
    { action: 'observe', offset: 0, length: 0, top: 0 },
    { action: 'observe', offset: 0, length: body.length, top: 413 },
    { action: 'observe', offset: body.length, length: 0, top: 10000000 },
    { action: 'hit', offset: 0, length: 0, x: 904, y: 730, top: 10000000 },
    { action: 'hit', offset: 0, length: 0, top: 483, x: 447, y: 136 },
  ]) {
    const request = { ...input, body };
    const first = (i + no) % 2 === 0;
    const one = call(first ? before : after, request),
      two = call(first ? after : before, request);
    const [a, b] = first ? [one, two] : [two, one];
    const equal = a.status === 0 && b.status === 0 ? isDeepStrictEqual(a.result, b.result) : null;
    if (equal === false) different++;
    if (equal === null) failed++;
    trials.push({
      shape: i,
      request: no,
      beforeMs: a.elapsedMs,
      afterMs: b.elapsedMs,
      equal,
      ...(!equal ? { before: a, after: b } : {}),
    });
    no++;
  }
}
const summary = { shapes: bodies.length, trials: trials.length, different, failed };

const times = (key) => {
  const ordered = trials
    .filter((t) => t.equal === true)
    .map((t) => t[key])
    .sort((a, b) => a - b);
  const rank = (q) => ordered[Math.ceil(ordered.length * q) - 1] ?? null;
  return { pairs: ordered.length, p50: rank(0.5), p95: rank(0.95) };
};
const result = {
  node: process.version,
  arch: process.arch,
  binarySha256,
  timeoutMs: 3000,
  corpus: words ? 'words' : 'mixed',
  ...summary,
  matchedMs: { before: times('beforeMs'), after: times('afterMs') },
};
output.write({ ...result, trials });
console.log(JSON.stringify(result));
if (different || failed) process.exitCode = 1;
