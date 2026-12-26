import type { ChildProcess } from 'node:child_process';
import type {
  BrowserSession,
  Field,
  RecordField,
  Marker,
  ModelOptions,
  ObserveOptions,
  ExtractOptions,
  ObjectSchema,
  Role,
  VerifyOptions,
} from './index.js';
type Options = ModelOptions;
export type PortTemplate =
  | { readonly method: 'open'; readonly input?: { readonly url?: string }; readonly uses: number }
  | {
      readonly method: 'inspect';
      readonly input?: { readonly since?: string; readonly roles?: readonly Role[] };
      readonly uses: number;
    }
  | {
      readonly method: 'collect';
      readonly input: { readonly fields: readonly Field[] };
      readonly uses: number;
    }
  | {
      readonly method: 'collectRecords';
      readonly input: { readonly fields: readonly RecordField[] };
      readonly uses: number;
    }
  | {
      readonly method: 'waitFor';
      readonly input: { readonly expected: Marker; readonly timeoutMs?: number };
      readonly uses: number;
    }
  | {
      readonly method: 'observe';
      readonly input?: ObserveOptions & { readonly instruction?: string };
      readonly uses: number;
    }
  | {
      readonly method: 'execute';
      readonly input: VerifyOptions & {
        readonly id: string;
        readonly returning?: readonly Field[];
      };
      readonly uses: number;
    }
  | {
      readonly method: 'act';
      readonly input: Options &
        VerifyOptions & { readonly instruction: string; readonly reuse?: boolean };
      readonly uses: number;
    }
  | {
      readonly method: 'agent';
      readonly input: Options & {
        readonly instruction: string;
        readonly goal: Marker;
        readonly runId?: string;
        readonly timeoutMs?: number;
      };
      readonly uses: number;
    }
  | {
      readonly method: 'extract';
      readonly input: ExtractOptions & {
        readonly instruction: string;
        readonly schema: ObjectSchema;
      };
      readonly uses: number;
    }
  | {
      readonly method: 'stats';
      readonly input?: Readonly<Record<string, never>>;
      readonly uses: number;
    };
export interface PortLimits {
  readonly frameBytes?: number;
  readonly resultBytes?: number;
  readonly inputBytes?: number;
  readonly outputBytes?: number;
  readonly requests?: number;
  readonly operationMs?: number;
  readonly writeMs?: number;
  readonly cleanupMs?: number;
  readonly lifetimeMs?: number;
}
export interface PortReport {
  readonly reason:
    | 'revoked'
    | 'cancelled'
    | 'peer-exit'
    | 'peer-error'
    | 'pipe-loss'
    | 'input-limit'
    | 'pipelining-denied'
    | 'invalid-request'
    | 'operation-failed'
    | 'deadline';
  readonly requests: number;
  readonly successful: number;
  readonly inputBytes: number;
  readonly outputBytes: number;
  readonly mayHaveExecuted: boolean;
  readonly cleanupComplete: boolean;
}
export interface PortController {
  readonly closed: Promise<PortReport>;
  revoke(): Promise<PortReport>;
}
/** Trusted parent only. ChildProcess must use stdin/stdout pipes, no IPC or extra descriptors,
 * and stderr ignored or routed to a parent-selected private sink. Parent confines and reaps child.
 */
export function createPort(options: {
  readonly session: BrowserSession;
  readonly child: ChildProcess;
  readonly capabilities: Readonly<Record<string, PortTemplate>>;
  readonly limits?: PortLimits;
  readonly signal?: AbortSignal;
}): PortController;
