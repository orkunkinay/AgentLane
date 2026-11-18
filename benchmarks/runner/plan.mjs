import { shuffle } from '../../experiments/benchmark/statistics.mjs';
export const scenarios = [
  'performance',
  'screenshots',
  'concurrency',
  'authentication',
  'recovery',
  'mutations',
  'security',
  'e2e',
  'focus',
  'longrun',
  'renderer-crash',
  'browser-crash',
  'tab-close',
];
export const states = [
  'PASS',
  'FAIL',
  'UNSUPPORTED',
  'NOT_APPLICABLE',
  'SKIPPED',
  'ERROR',
  'NOT_TESTED',
];
export function plan({ competitors, clients, trials, seed, selected }) {
  const jobs = [];
  let sequence = 0;
  for (let trial = 1; trial <= trials; trial++)
    for (const scenario of selected)
      for (const competitor of competitors)
        for (const count of ['screenshots', 'concurrency'].includes(scenario)
          ? clients
          : [scenario === 'e2e' ? Math.min(5, Math.max(...clients)) : 1])
          jobs.push({
            id: 'trial-' + ++sequence,
            competitor,
            scenario,
            clients: count,
            trial,
            seed,
            kind: 'trial',
          });
  return shuffle(jobs, seed);
}
export function exclusion(job, { headed, observer }, entry) {
  if (entry.blocker) return { status: 'NOT_TESTED', reason: entry.blocker };
  if (job.scenario === 'security' && !job.competitor.startsWith('agentlane'))
    return {
      status: 'UNSUPPORTED',
      reason:
        'Selected default configuration does not claim AgentLane document-origin denial. Not a security failure; restricted-policy configurations need separate adapters.',
    };
  if (job.scenario === 'recovery' && job.competitor !== 'agentlane-persistent')
    return {
      status: job.competitor === 'agentlane' ? 'UNSUPPORTED' : 'NOT_TESTED',
      reason:
        'Native logical client/session restart restoration is not asserted by this adapter/configuration. Harness tab-ID reattachment would not be credited as native recovery.',
    };
  if (job.scenario === 'focus' && (!headed || !observer))
    return {
      status: 'NOT_TESTED',
      reason:
        'Requires explicit --headed --observer path; physical-human and macOS Space participation remain separate/manual.',
    };
  return null;
}
export function validateRow(row) {
  if (
    !row ||
    row.kind !== 'trial' ||
    typeof row.id !== 'string' ||
    !states.includes(row.status) ||
    !Number.isInteger(row.trial) ||
    row.trial < 1 ||
    !Number.isInteger(row.clients) ||
    row.clients < 1
  )
    throw Error('Invalid benchmark result row');
  return row;
}
