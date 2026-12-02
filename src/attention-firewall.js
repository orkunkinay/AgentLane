import { lstatSync } from 'node:fs';
import { freemem } from 'node:os';
import { join } from 'node:path';
import { stateDir } from './paths.js';

const policies = {
  native: { window_state: 2 },
  browser: {
    open: 1,
    close: 0,
    screenshot: 2,
    click: 1,
    hover: 1,
    type: 1,
    key: 1,
    scroll: 1,
    navigate: 1,
  },
  workspace: {
    workspace_list: 0,
    workspace_read: 0,
    workspace_changes: 0,
    workspace_diff: 2,
    workspace_edit: 1,
    workspace_preview: 3,
    job_submit: 1,
    job_inspect: 0,
    job_control: 1,
    job_step: 1,
  },
  terminal: { shell_run: 6 },
};
export class AttentionFirewall {
  constructor(
    adapter,
    { directory = stateDir, free = freemem, clock = () => performance.now() } = {},
  ) {
    if (!Object.hasOwn(policies, adapter)) throw Error('Unsupported adapter');
    this.rules = policies[adapter];
    this.marker = join(directory, 'attention-paused');
    this.free = free;
    this.clock = clock;
    this.budget = 48;
    this.last = clock();
    this.recent = [];
  }
  inspect(operation) {
    if (!Object.hasOwn(this.rules, operation)) return 'unsupported';
    // Zero-cost observations and owned-target cleanup remain available during emergency suspension.
    const cost = this.rules[operation];
    if (!cost) return 'allowed';
    try {
      lstatSync(this.marker);
      return 'suspended';
    } catch (error) {
      if (error.code !== 'ENOENT') return 'unavailable';
    }
    if (cost >= 2 && this.free() < 128 * 1024 * 1024) return 'memory pressure';
    const now = this.clock();
    this.budget = Math.min(48, this.budget + Math.max(0, now - this.last) * 0.04);
    this.last = now;
    if (this.budget < cost) return 'rate limited';
    this.budget -= cost;
    return 'allowed';
  }
  require(operation) {
    const decision = this.inspect(operation);
    this.recent.push({
      time: Date.now(),
      operation: Object.hasOwn(this.rules, operation) ? operation : 'unknown',
      decision,
    });
    if (this.recent.length > 128) this.recent.shift();
    if (decision !== 'allowed')
      throw Error(
        decision === 'unsupported' ? 'Unsupported operation' : 'Attention Firewall: ' + decision,
      );
  }
}
