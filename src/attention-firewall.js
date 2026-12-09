import { CoordinationError } from '../extension/errors.js';
import { lstatSync } from 'node:fs';
import { availableMemory, minimumAvailable } from './memory-budget.js';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { stateDir } from './paths.js';

import { resourcePolicy } from './resource-policy.js';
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
export class AttentionFirewall {
  constructor(
    adapter,
    {
      directory = stateDir,
      free = availableMemory,
      policy = resourcePolicy,
      clock = () => performance.now(),
    } = {},
  ) {
    if (!Object.hasOwn(policies, adapter)) throw Error('Unsupported adapter');
    this.rules = policies[adapter];
    this.marker = join(directory, 'attention-paused');
    this.free = free;
    this.clock = clock;
    this.policy = policy;
    this.budget = 48;
    this.last = clock();
    this.recent = [];
    this.observations = 0;
  }
  suspension() {
    try {
      lstatSync(this.marker);
      return 'suspended';
    } catch (error) {
      if (error.code !== 'ENOENT') return 'unavailable';
    }
  }
  inspect(operation) {
    if (!Object.hasOwn(this.rules, operation)) return 'unsupported';
    // Zero-cost observations, job stops and owned-target cleanup remain available during suspension.
    const cost = this.rules[operation];
    if (!cost) return 'allowed';
    const suspension = this.suspension();
    if (suspension) return suspension;
    const policy = this.policy();
    if ((cost >= 2 || operation === 'job_step') && !policy.allowExpensive)
      return policy.mode === 'thermal limit' ? 'thermal limit' : 'battery reserve';
    if (cost >= 2 && this.free() < minimumAvailable) return 'memory pressure';
    const now = this.clock();
    this.budget = Math.min(
      48,
      this.budget + (Math.max(0, now - this.last) * policy.unitsPerSecond) / 1000,
    );
    this.last = now;
    if (this.budget < cost) return 'rate limited';
    this.budget -= cost;
    return 'allowed';
  }
  async admitObservation(operation, signal) {
    // Refusals here occur before the adapter dispatches any action.
    if (this.observations >= 4)
      throw new CoordinationError('RESOURCE_BUSY', 'Observation admission capacity reached.');
    this.observations++;
    try {
      for (let attempt = 0; ; attempt++) {
        signal?.throwIfAborted();
        try {
          this.require(operation);
          return;
        } catch (error) {
          if (attempt >= 3 || error.details?.code !== 'RESOURCE_BUSY') throw error;
          await delay(250 * 2 ** attempt, undefined, { signal });
        }
      }
    } finally {
      this.observations--;
    }
  }
  requireJobControl(operation, action) {
    this.require(action === 'pause' || action === 'cancel' ? 'job_stop' : operation);
  }
  require(operation) {
    const decision = this.inspect(operation);
    this.recent.push({
      time: Date.now(),
      operation: Object.hasOwn(this.rules, operation) ? operation : 'unknown',
      decision,
    });
    if (this.recent.length > 128) this.recent.shift();
    if (decision === 'rate limited' || decision === 'memory pressure')
      throw new CoordinationError('RESOURCE_BUSY', 'Attention Firewall: ' + decision, {
        retrySafe: true,
        recovery: 'Wait for resources before submitting again.',
      });
    if (decision !== 'allowed')
      throw Error(
        decision === 'unsupported' ? 'Unsupported operation' : 'Attention Firewall: ' + decision,
      );
  }
}
