import { CoordinationError } from '../extension/errors.js';
import { captureCost } from './capture-queue.js';
import { availableMemory, minimumAvailable } from './memory-budget.js';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { stateDir } from './paths.js';
import { isAttentionPaused, pauseMarker, readPauseGeneration } from './attention-control.js';

import { resourcePolicy } from './resource-policy.js';
const burst = 48;
const ownerBurst = burst / 2;
const policies = {
  display: {
    display_open: 6,
    display_observe: 3,
    display_input: 1,
    display_pause: 0,
    display_resume: 2,
    display_close: 0,
  },
  native: { native_permissions: 0, window_state: 2, window_capture: 4, window_roles: 2 },
  browser: {
    open: 1,
    status: 0,
    adopt: 1,
    handoff: 0,
    close: 0,
    screenshot: 2,
    structure: 2,
    semantic: 2,
    semanticAction: 2,
    semanticReview: 1,
    click: 1,
    hover: 1,
    type: 1,
    attachText: 1,
    attachBytes: 1,
    workflowClick: 1,
    workflowFill: 1,
    browser_submit: 1,
    browser_status: 0,
    browser_control: 1,
    job_stop: 0,
    drag: 1,
    downloadText: 2,
    downloadBytes: 2,
    followHere: 1,
    key: 1,
    scroll: 1,
    navigate: 1,
  },
  workspace: {
    workspace_list: 0,
    workspace_read: 0,
    workspace_snapshot: 1,
    workspace_language: 4,
    workspace_changes: 0,
    workspace_diff: 2,
    workspace_edit: 1,
    workspace_preview: 3,
    workspace_editor_observe: 3,
    workspace_editor_input: 2,
    job_submit: 1,
    job_inspect: 0,
    job_control: 1,
    job_stop: 0,
    job_step: 1,
  },
  terminal: {
    shell_submit: 1,
    shell_status: 0,
    shell_control: 1,
    job_stop: 0,
    shell_run: 6,
    shell_start: 6,
    shell_output: 1,
    shell_cancel: 0,
    pty_open: 6,
    pty_debug: 6,
    pty_read: 1,
    pty_input: 1,
    pty_close: 0,
  },
};
export function browserPauseRequired(operation) {
  return policies.browser[operation] > 0;
}

export function attentionPauseReason(reason) {
  if (reason === 'suspended') return 'active';
  if (reason === 'paused during admission') return 'generation_changed';
}

export class AttentionFirewall {
  constructor(
    adapter,
    {
      directory = stateDir,
      free = availableMemory,
      policy = resourcePolicy,
      clock = () => performance.now(),
      wait = delay,
    } = {},
  ) {
    if (!Object.hasOwn(policies, adapter)) throw Error('Unsupported adapter');
    this.rules = policies[adapter];
    this.directory = directory;
    this.marker = join(directory, pauseMarker);
    this.free = free;
    this.clock = clock;
    this.wait = wait;
    this.policy = policy;
    this.budget = burst;
    this.last = clock();
    this.owners = new WeakMap();
    this.recent = [];
    this.observations = 0;
  }
  suspension() {
    try {
      if (isAttentionPaused(this.directory, this.marker)) return 'suspended';
    } catch {
      return 'unavailable';
    }
  }
  pauseGeneration() {
    try {
      return readPauseGeneration(this.directory);
    } catch {
      return undefined;
    }
  }
  admissionFence(generation) {
    const suspension = this.suspension();
    if (suspension) return suspension;
    const current = this.pauseGeneration();
    if (generation === undefined || current === undefined) return 'unavailable';
    if (current !== generation) return 'paused during admission';
  }
  requireAdmissionFence(generation) {
    const reason = this.admissionFence(generation);
    if (reason)
      throw new CoordinationError(
        'OPERATION_CANCELLED',
        'Attention Firewall: ' + reason + '. Operation was not dispatched.',
        { pauseReason: attentionPauseReason(reason) },
      );
  }
  inspect(operation, ownerContext) {
    return this.#assess(operation, ownerContext).decision;
  }
  #assess(
    operation,
    {
      owner,
      competing = false,
      captureReserved = false,
      visualFrame = false,
      multiplePeers = false,
    } = {},
  ) {
    if (!Object.hasOwn(this.rules, operation)) return { decision: 'unsupported' };
    // Zero-cost observations, job stops and owned-target cleanup remain available during suspension.
    const cost = this.rules[operation];
    if (!cost) return { decision: 'allowed' };
    const suspension = this.suspension();
    if (suspension) return { decision: suspension };
    const policy = this.policy();
    if ((cost >= 2 || operation === 'job_step') && !policy.allowExpensive)
      return { decision: policy.mode === 'thermal limit' ? 'thermal limit' : 'battery reserve' };
    const resource = { mode: policy.mode, scope: 'shared' };
    if (cost >= 2 && !(captureReserved && captureCost(operation)) && this.free() < minimumAvailable)
      return { decision: 'memory pressure', resource };
    const now = this.clock();
    // Keep the aggregate bucket unchanged. Charge live browser owners even when they are alone
    // so a connection cannot spend a fresh burst as soon as a peer arrives.
    this.budget = Math.min(
      burst,
      this.budget + (Math.max(0, now - this.last) * policy.unitsPerSecond) / 1000,
    );
    this.last = now;
    let allowance;
    if (owner) {
      allowance = this.owners.get(owner) ?? { units: ownerBurst, at: now };
      allowance.units = Math.min(
        ownerBurst,
        allowance.units + (Math.max(0, now - allowance.at) * policy.unitsPerSecond) / 2000,
      );
      allowance.at = now;
      this.owners.set(owner, allowance);
    }
    // A visual input immediately following a frame costs one more unit.
    // Pace the observation before it exists. Debit only the actual cost and
    // leave the remaining unit available to other work. Never queue a key
    // or click, promise a reserved credit, or skip policy on the next input.
    const paced = visualFrame && captureReserved && operation === 'screenshot';
    const threshold = paced ? cost + 1 : cost;
    // Two independent reads can be settling at once. With other clients
    // drawing on the shared bucket, allow room for both following inputs.
    // This is a threshold only. No owner is assigned a future credit.
    const sharedThreshold = paced && multiplePeers ? threshold + 1 : threshold;
    const sharedMissing = Math.max(0, sharedThreshold - this.budget);
    const ownerMissing = competing && allowance ? Math.max(0, threshold - allowance.units) : 0;
    if (sharedMissing || ownerMissing) {
      // The longer refill determines eligibility. Treating any shared deficit
      // as a shared wait would block ready peers for this owner's private
      // refill too. Preserve FIFO on a tie and recheck both on every wake.
      const sharedMs = Math.ceil((1000 * sharedMissing) / policy.unitsPerSecond);
      const ownerMs = Math.ceil((2000 * ownerMissing) / policy.unitsPerSecond);
      const sharedLimited = sharedMs >= ownerMs;
      resource.scope = sharedLimited ? 'shared' : 'owner';
      resource.retryAfterMs = Math.max(sharedMs, ownerMs);
      return { decision: sharedLimited ? 'rate limited' : 'owner rate limited', resource };
    }
    this.budget -= cost;
    if (allowance) allowance.units = Math.max(0, allowance.units - cost);
    return { decision: 'allowed' };
  }
  admitObservation(operation, signal) {
    return this.admitBeforeDispatch(operation, signal);
  }
  async admitBeforeDispatch(operation, signal) {
    // This only waits for admission. No adapter invocation or input is retried.
    if (this.observations >= 4)
      throw new CoordinationError('RESOURCE_BUSY', 'Resource admission capacity reached.');
    const generation = this.pauseGeneration();
    this.observations++;
    const deadline = this.clock() + 1750;
    let refusal;
    try {
      for (let attempt = 0; ; attempt++) {
        signal?.throwIfAborted();
        if (refusal && this.clock() >= deadline) throw refusal;
        try {
          this.requireAdmissionFence(generation);
          this.require(operation);
          return generation;
        } catch (error) {
          const remaining = deadline - this.clock();
          if (error.details?.code !== 'RESOURCE_BUSY' || remaining <= 0 || attempt >= 255)
            throw error;
          refusal = error;
          // Only rate refusals carry a refill estimate. Memory pressure retains
          // its bounded backoff. Every wake repeats the original policy/fence.
          const refill = error.details?.resource?.retryAfterMs;
          const waitMs =
            Number.isFinite(refill) && refill > 0
              ? Math.max(10, refill)
              : 250 * 2 ** Math.min(attempt, 2);
          await this.wait(Math.min(waitMs, remaining), undefined, { signal });
        }
      }
    } finally {
      this.observations--;
    }
  }
  requireJobControl(operation, action) {
    this.require(action === 'pause' || action === 'cancel' ? 'job_stop' : operation);
  }
  require(operation, ownerContext) {
    const { decision, resource } = this.#assess(operation, ownerContext);
    this.recent.push({
      time: Date.now(),
      operation: Object.hasOwn(this.rules, operation) ? operation : 'unknown',
      decision,
    });
    if (this.recent.length > 128) this.recent.shift();
    // A short refill wait cannot clear a system power or thermal limit.
    // Keep this distinct from both client mistakes and retryable rate limits.
    if (decision === 'thermal limit' || decision === 'battery reserve') {
      const battery = decision === 'battery reserve';
      const error = new CoordinationError('RESOURCE_PAUSED', 'Attention Firewall: ' + decision, {
        humanActionRequired: battery,
        recovery: battery
          ? 'Connect the computer to power and wait for battery reserve to clear before continuing.'
          : 'Wait for the computer to cool and the thermal limit to clear before continuing.',
      });
      error.details.resource = { mode: decision, scope: 'shared' };
      throw error;
    }
    if (resource) {
      const error = new CoordinationError('RESOURCE_BUSY', 'Attention Firewall: ' + decision, {
        retrySafe: true,
        recovery: 'Wait for resources before submitting again.',
      });
      error.details.resource = resource;
      throw error;
    }
    if (decision === 'suspended')
      throw new CoordinationError('OPERATION_CANCELLED', 'Attention Firewall: suspended', {
        pauseReason: attentionPauseReason(decision),
      });
    if (decision !== 'allowed')
      throw Error(
        decision === 'unsupported' ? 'Unsupported operation' : 'Attention Firewall: ' + decision,
      );
  }
}
