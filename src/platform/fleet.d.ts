/** Trusted local operator API. Same-UID processes and same-tenant workers share authority.
 * This API provides no remote authorization boundary or isolation against its operator.
 */
export type FleetJSON =
  null | boolean | number | string | readonly FleetJSON[] | { readonly [key: string]: FleetJSON };
export type FleetState =
  'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled' | 'blocked' | 'unknown';
export type FleetOutcome = 'succeeded' | 'failed' | 'unknown';
export interface FleetOptions {
  readonly maxJobs?: number;
  readonly leaseMs?: number;
  readonly capacity?: number;
}
export interface FleetJob {
  readonly id: string;
  readonly payload: FleetJSON;
  readonly dependencies?: readonly string[];
  readonly resources?: readonly string[];
  readonly priority?: number;
  readonly timeoutMs?: number;
  /** Absolute expiry in Unix milliseconds, including time in queue. */
  readonly deadline?: number;
  readonly cost?: number;
}
export interface FleetLease {
  readonly id: string;
  readonly token: string;
  readonly attempt: string;
  readonly epoch: number;
  readonly payload: FleetJSON;
  readonly deadline: number;
}
export interface FleetStatus {
  readonly id: string;
  readonly state: FleetState;
  readonly created: number;
  readonly priority: number;
  readonly cost: number;
  readonly deadline: number | null;
  readonly dispatched: 0 | 1;
  readonly attempt: string | null;
  readonly epoch: number | null;
  readonly evidence: string | null;
}
export interface FleetPrivateStatus extends FleetStatus {
  readonly payload: FleetJSON;
  readonly result: FleetJSON;
}
export interface FleetListItem {
  readonly cursor: number;
  readonly id: string;
  readonly state: FleetState;
  readonly created: number;
  readonly priority: number;
  readonly cost: number;
  readonly deadline: number | null;
}
export interface FleetStats {
  readonly paused: boolean;
  readonly revoked: boolean;
  readonly epoch: number;
  readonly oldestQueuedMs: number;
  readonly activeCost: number;
  readonly states: Readonly<Partial<Record<FleetState, number>>>;
}
export interface FleetReconciliation {
  readonly id: string;
  readonly outcome: 'succeeded' | 'failed';
  readonly attempt: string;
  readonly epoch: number;
  readonly evidenceDigest: string;
}
export interface FleetPurgeResult {
  readonly disposed: number;
  readonly audits: number;
  readonly checkpointPending: boolean;
  readonly checkpoint: null | {
    readonly busy: number;
    readonly frames: number;
    readonly checkpointed: number;
  };
}
export interface FleetRetentionStatus {
  readonly lastPurge: null | {
    readonly time: number;
    readonly disposed: number;
    readonly audits: number;
    readonly checkpointPending: 0 | 1;
  };
  readonly privateTerminalJobs: number;
  readonly protectedJobs: number;
  readonly databaseBytes: number;
  readonly freePages: number;
}
export class FleetError extends Error {
  constructor(code: string);
  readonly code: string;
}
/** Caller must protect the directory and configuration fingerprint as operator authority. */
export class Fleet {
  static init(directory: string, tenant: string, configHash: string, options?: FleetOptions): Fleet;
  constructor(directory: string, tenant: string, configHash: string);
  submit(job: FleetJob): FleetStatus;
  claim(options: { readonly workerId: string; readonly capacity?: number }): FleetLease | null;
  heartbeat(lease: FleetLease): FleetStatus;
  dispatched(lease: FleetLease): FleetStatus;
  finish(lease: FleetLease, outcome: FleetOutcome, result?: FleetJSON): FleetStatus;
  control(action: 'pause' | 'resume' | 'revoke'): FleetStats;
  control(action: 'cancel', options: { readonly id: string }): FleetStats;
  control(action: 'reconcile', options: FleetReconciliation): FleetStats;
  status(id: string, options: { readonly includePrivate: true }): FleetPrivateStatus | null;
  status(id: string, options?: { readonly includePrivate?: false }): FleetStatus | null;
  status(
    id: string,
    options: { readonly includePrivate: boolean },
  ): FleetStatus | FleetPrivateStatus | null;
  list(options?: { readonly limit?: number; readonly before?: number }): readonly FleetListItem[];
  stats(): FleetStats;
  timeline(
    id: string,
  ): readonly { readonly state: FleetState | 'dispatched' | 'disposed'; readonly time: number }[];
  dispose(
    options:
      | { readonly id: string; readonly before?: never }
      | { readonly before: number; readonly id?: never },
  ): {
    readonly disposed: number;
  };
  purge(options: { readonly before: number; readonly auditBefore?: number }): FleetPurgeResult;
  monitoring(): {
    readonly stats: FleetStats;
    readonly retention: FleetRetentionStatus;
    readonly events: Readonly<
      Record<
        | 'queued'
        | 'running'
        | 'succeeded'
        | 'failed'
        | 'cancelled'
        | 'blocked'
        | 'unknown'
        | 'disposed'
        | 'dispatched'
        | 'recovery_before_dispatch'
        | 'recovery_after_dispatch',
        number
      >
    >;
    readonly startedAt: number;
  };
  retentionStatus(): FleetRetentionStatus;
  cleanup(options: { readonly before: number }): { readonly removed: number };
  close(): void;
}
