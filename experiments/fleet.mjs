import { Fleet } from '../src/platform/fleet.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const root = mkdtempSync(join(tmpdir(), 'agentlane-fleet-bench-'));
const f = Fleet.init(join(root, 'queue'), 'fixture', '0'.repeat(64));
try {
  const start = performance.now();
  for (let i = 0; i < 500; i++) f.submit({ id: `job${i}`, payload: { fixture: true } });
  const submitted = performance.now();
  let job;
  while ((job = f.claim({ workerId: 'synthetic', capacity: 4 }))) {
    f.dispatched(job);
    f.finish(job, 'succeeded');
  }
  console.log(
    JSON.stringify({
      fixture: 'sqlite-control-only',
      jobs: 500,
      submitMs: submitted - start,
      executeMs: performance.now() - submitted,
      stats: f.stats(),
      browserTasks: 0,
    }),
  );
} finally {
  f.close();
  rmSync(root, { recursive: true, force: true });
}
