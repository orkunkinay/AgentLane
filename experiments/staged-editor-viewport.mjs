// Serial offscreen measurements at the unchanged 3-second helper deadline.
// Optional arguments select a saved binary and one shape for paired comparisons.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import assert from 'node:assert/strict';
import { editorBinary } from '../src/appkit-editor.js';
import { createReportOutput } from './report-output.mjs';
const binary = process.argv[2] ? resolve(process.argv[2]) : editorBinary;
const output = createReportOutput('staged-editor-viewport');
const mixedLine = 'line 😀 e\u0301 אבג\tlong text\r\n';
const mixedCount = Math.floor(65536 / Buffer.byteLength(mixedLine));
const bodies = {
  linefeeds: '\n'.repeat(65535) + 'Z',
  ascii: 'A'.repeat(65536),
  mixed: mixedLine.repeat(mixedCount) + 'Z'.repeat(65536 % Buffer.byteLength(mixedLine)),
};
const selectedShape = process.argv[3];
assert(process.argv.length <= 4 && (!selectedShape || Object.hasOwn(bodies, selectedShape)));
const results = [];
for (const [shape, body] of Object.entries(bodies)) {
  if (selectedShape && shape !== selectedShape) continue;
  assert.equal(Buffer.byteLength(body), 65536);
  for (const sample of [0, 1]) {
    for (const action of ['observe', 'hit', 'selection']) {
      const request = {
        body,
        action: action === 'selection' ? 'observe' : action,
        top: 10000000,
        offset: 0,
        length: action === 'selection' ? body.length : 0,
        ...(action === 'hit' ? { x: 990, y: 748 } : {}),
      };
      const started = performance.now();
      const child = spawnSync('/usr/bin/nice', ['-n', '10', binary], {
        input: JSON.stringify(request),
        encoding: 'utf8',
        timeout: 3000,
        maxBuffer: 4 * 1024 * 1024,
        env: {},
      });
      const elapsedMs = Math.round(performance.now() - started);
      const result = child.status === 0 ? JSON.parse(child.stdout) : undefined;
      results.push({
        shape,
        sample,
        action,
        bytes: Buffer.byteLength(body),
        elapsedMs,
        status: child.status,
        error: child.error?.code,
        ...(result
          ? {
              top: result.top,
              height: result.height,
              offset: result.offset,
              ...(result.data
                ? {
                    pngSha256: createHash('sha256')
                      .update(Buffer.from(result.data, 'base64'))
                      .digest('hex'),
                  }
                : {}),
            }
          : {}),
      });
    }
  }
}
output.write({ binary, results });
console.log(JSON.stringify({ report: output.path, results }, null, 2));
