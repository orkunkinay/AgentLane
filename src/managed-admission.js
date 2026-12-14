// Resource observations and process capacity are independent of adapter grants.
export function admissionTarget(
  policy,
  previous,
  { pressure, active, waiting, mature, successes },
) {
  if (policy.mode === 'fixed') return { target: policy.max, healthy: 0 };
  const current = Math.max(1, Math.min(policy.max, previous.target));
  if (pressure === 'critical' || pressure === 'high')
    return {
      target: Math.max(1, policy.decrease === 'additive' ? current - 1 : Math.floor(current * 0.7)),
      healthy: 0,
    };
  if (pressure !== 'healthy' || !waiting || active < current)
    return { target: current, healthy: 0 };
  if (!mature) return { target: current, healthy: previous.healthy };
  // A backlog of long-running attempts must not prevent all probes. Completions
  // can shorten the dwell but never substitute for pressure or launch settling.
  const healthy = previous.healthy + 1;
  if (healthy < (successes ? 2 : 4)) return { target: current, healthy };
  return { target: Math.min(policy.max, current + 1), healthy: 0 };
}
