import { setTimeout as delay } from 'node:timers/promises';
import { admissionTarget } from './managed-admission.js';

export async function superviseManaged(queue, firewall, { backend, config, execute }, stopping) {
  const policy = config.admission;
  const history = queue.admission().history;
  const recent = history && Date.now() - history.recorded < 86400000;
  let controller = {
    target:
      policy.warmStart && recent ? Math.max(1, Math.min(policy.max, history?.target ?? 1)) : 1,
    healthy: 0,
  };
  let nextSample = 0,
    nextLaunch = 0,
    changedAt = performance.now(),
    success = 0,
    lastOom,
    learned;
  let observation,
    pressure = 'unavailable';
  const tickMs = Math.min(policy.launchIntervalMs, 150);
  while (!stopping()) {
    const now = performance.now();
    const counts = new Map();
    let live = 0,
      uncertain = 0;
    for (const attempt of queue.activeAttempts()) {
      let status;
      try {
        status = backend.inspect(attempt);
      } catch {
        uncertain++;
        live++;
        if (attempt.resource) counts.set(attempt.resource, (counts.get(attempt.resource) ?? 0) + 1);
        continue;
      }
      if (status.alive) {
        live++;
        if (attempt.resource) counts.set(attempt.resource, (counts.get(attempt.resource) ?? 0) + 1);
      } else {
        if (status.state === 'unstarted') queue.returnUnstarted(attempt);
        else {
          queue.finish(attempt, status.result, status.state);
          if (status.state === 'completed' && status.result?.verified === true) success++;
        }
        backend.forget(attempt);
      }
    }
    const waiting = queue.hasWork();
    const state = queue.admission();
    if (now >= nextSample) {
      nextSample = now + policy.windowMs;
      try {
        observation = backend.observe();
        const oom =
          observation.oom !== undefined && lastOom !== undefined && observation.oom > lastOom;
        lastOom = observation.oom;
        pressure =
          oom || observation.critical || observation.available <= policy.reserveBytes
            ? 'critical'
            : observation.high
              ? 'high'
              : 'healthy';
      } catch {
        observation = undefined;
        pressure = 'unavailable';
      }
      const priorTarget = controller.target;
      controller = admissionTarget(policy, controller, {
        pressure,
        active: live,
        waiting,
        mature: now - changedAt >= policy.windowMs,
        successes: success,
      });
      if (
        policy.mode === 'adaptive' &&
        pressure === 'healthy' &&
        success > 0 &&
        live >= controller.target
      )
        learned = { target: controller.target, recorded: Date.now() };
      if (pressure === 'critical' || pressure === 'high')
        learned =
          policy.mode === 'adaptive'
            ? { target: controller.target, recorded: Date.now() }
            : undefined;
      queue.recordAdmission(
        { at: Date.now(), target: controller.target, live, uncertain, pressure, observation },
        learned,
      );
      if (controller.target !== priorTarget) changedAt = now;
      success = 0;
      learned = undefined;
    }
    const blocked = Object.entries(config.resources)
      .filter(([name, max]) => (counts.get(name) ?? 0) >= max)
      .map(([name]) => name);
    const canLaunch =
      pressure === 'healthy' &&
      waiting &&
      !state.paused &&
      uncertain === 0 &&
      nextLaunch <= now &&
      live < controller.target;
    if (canLaunch) {
      const generation = firewall.pauseGeneration();
      if (generation !== undefined && !firewall.admissionFence(generation)) {
        const job = queue.claimManaged(blocked);
        if (job) {
          // The SQLite writer lock can delay a claim. Check the native pressure,
          // durable pause generation and cancellation after the claim returns.
          let safe = false;
          try {
            const current = backend.observe();
            safe = !current.critical && !current.high && current.available > policy.reserveBytes;
          } catch {
            /* Missing observations block admission. */
          }
          if (
            !safe ||
            firewall.admissionFence(generation) ||
            queue.admission().generation !== state.generation ||
            queue.status(job.id).state === 'cancelling'
          )
            queue.returnUnstarted(job);
          else {
            // Leave a claim outstanding on exceptions. Recovery must win the durable
            // dispatch fence or find evidence before making this task eligible again.
            backend.launch(job, execute(job));
            nextLaunch = now + policy.launchIntervalMs;
          }
        }
      }
    }
    await delay(waiting || live ? tickMs : 350);
  }
}
