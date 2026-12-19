import test from 'node:test';
import assert from 'node:assert/strict';
import { captureCapacity } from '../src/memory-budget.js';

test('capture capacity distinguishes cached files from exhaustion and overlapping page counts', () => {
  const report = `Mach Virtual Memory Statistics: (page size of 16384 bytes)
Pages speculative: 1024.
File-backed pages: 132096.
Pages inactive: 500000.
Pages occupied by compressor: 700000.
Swapouts: 100000.
Pages purgeable: 4.`;
  const free = 64 * 1024 ** 2;
  assert.equal(captureCapacity(free, 1, report), 4);
  assert.equal(captureCapacity(free, 2, report), 2);
  assert.equal(captureCapacity(free, 2, report.replace('132096', '66560')), 1);
  assert.equal(captureCapacity(free, 2, report.replace('132096', '66559')), 0);
  assert.equal(captureCapacity(free, 2, report.replace('132096', '1024')), 0);
  assert.equal(captureCapacity(free, 1, ''), 0);
  assert.equal(captureCapacity(10 * free, 4, report), 0);
  assert.equal(captureCapacity(10 * free, NaN, report), 0);
});
