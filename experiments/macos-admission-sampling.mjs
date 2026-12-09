import { execFileSync } from 'node:child_process';
import { freemem, release } from 'node:os';
import { resourcePolicy } from '../src/resource-policy.js';

if (process.platform !== 'darwin') throw Error('This probe requires macOS');

const phases = [
  { name: 'pmset', args: ['-g', 'batt'], timeout: 350 },
  { name: 'vm_stat', args: [], timeout: 250 },
];
const samples = Object.fromEntries(phases.map(({ name }) => [name, []]));
const elapsed = (start) => Number((performance.now() - start).toFixed(3));
const initial = performance.now();
const firstPolicy = resourcePolicy();
const firstPolicyMs = elapsed(initial);
const warmPolicyMs = [];
const powerSources = new Set();

for (let round = 0; round < 20; round++) {
  for (const { name, args, timeout } of phases) {
    const began = performance.now();
    try {
      const output = execFileSync(`/usr/bin/${name}`, args, {
        encoding: 'utf8',
        env: { LC_ALL: 'C' },
        timeout,
        maxBuffer: 8192,
      });
      samples[name].push({ durationMs: elapsed(began), status: 'ok' });
      if (name === 'pmset') {
        const source = output.match(/Now drawing from '([^']+)'/i)?.[1];
        powerSources.add(
          source === 'Battery Power' ? 'battery' : source === 'AC Power' ? 'ac' : 'unknown',
        );
      }
    } catch (error) {
      samples[name].push({ durationMs: elapsed(began), status: error.code || 'failed' });
    }
  }
  const began = performance.now();
  resourcePolicy();
  warmPolicyMs.push(elapsed(began));
}

console.log(
  JSON.stringify({
    os: release(),
    node: process.versions.node,
    powerSources: [...powerSources],
    freeMemoryMiBAtEnd: Math.round(freemem() / 1048576),
    firstPolicyMs,
    firstPolicyMode: firstPolicy.mode,
    warmPolicyMs,
    samples,
  }),
);
