/// <reference types="node" />
export type Role =
  | 'button'
  | 'checkbox'
  | 'link'
  | 'textbox'
  | 'select'
  | 'text'
  | 'heading'
  | 'status'
  | 'listitem'
  | 'cell';
export type Marker = Readonly<{ role: Role; name: string }>;
export type PageItem = Marker & Readonly<{ ref: string; x: number; y: number; enabled: boolean }>;
type RuleBase = Readonly<{
  id: string;
  name: string;
  when?: Marker;
}> &
  Readonly<
    | { receipt?: never; expect?: Marker; approval?: 'required' | 'routine'; limit?: number }
    | { receipt: string; expect: Marker; approval?: 'required'; limit?: 1 }
  >;
export type ActionRule = RuleBase &
  (
    | { mode: 'click'; role: 'link'; destination: string; value?: never }
    | { mode: 'click'; role: 'button'; destination?: string; value?: never }
    | { mode: 'click'; role: 'checkbox'; destination?: never; value?: never }
    | { mode: 'fill'; role: 'textbox'; value: string; destination?: never }
    | { mode: 'select'; role: 'select'; value: string; destination?: never }
  );
export interface Budgets {
  ms: number;
  operations: number;
  steps: number;
  modelCalls: number;
  tokens: number;
  outputTokens: number;
}
export interface ModelGrant {
  readonly choice?: 'index' | 'label';
  readonly id: string;
  readonly vision?: boolean;
  readonly roles: readonly Role[];
}
export interface Policy {
  /** Application scope. Browser login and website permissions are independent. */
  readonly tenant: string;
  /** Caller-supplied identity. Enforce the intended account at the application write. */
  readonly user: string;
  readonly agent: string;
  readonly objective: string;
  readonly origin: string;
  readonly urls: readonly string[];
  readonly expiresAt: number;
  readonly actions?: readonly ActionRule[];
  /** Default empty. List every role needed for observations and action conditions. */
  readonly readRoles?: readonly Role[];
  /** Explicit permission to group visible fields by native article. Max 16. */
  readonly records?: Readonly<{ container: 'article'; limit: number }>;
  readonly pixels?: boolean;
  readonly maxScrolls?: number;
  readonly models?: readonly ModelGrant[];
  readonly budgets?: Partial<Budgets>;
}
export type NormalizedPolicy = Required<Omit<Policy, 'maxScrolls' | 'records'>> & {
  readonly records?: Policy['records'];
  readonly maxScrolls?: number;
  readonly budgets: Readonly<Budgets>;
};
export function policyFor(input: Policy): NormalizedPolicy;
export function needsReview(action: ActionRule): boolean;

export type Field = Readonly<{
  name: string;
  role: 'heading' | 'text' | 'listitem' | 'cell' | 'status' | 'link';
  type: 'string' | 'number' | 'boolean';
  index?: number;
  prefix?: string;
  required?: boolean;
}>;
type FieldValue<F extends Field> =
  | (F['type'] extends 'string' ? string : F['type'] extends 'number' ? number : boolean)
  | (F['required'] extends false ? null : never);
export type Collection<T extends readonly Field[]> = {
  [F in T[number] as F['name']]: FieldValue<F>;
};
/** Supply one title field and one or more distinct labelled fields. */
export type RecordField = Readonly<
  { name: string; required?: true } & (
    | { role: 'heading'; type: 'string'; index?: 0; prefix?: never }
    | {
        role: Exclude<Field['role'], 'heading'>;
        type: Field['type'];
        prefix: string;
        index?: never;
      }
  )
>;
export type ViewportRecords<T extends readonly RecordField[]> = Readonly<{
  extent: 'viewport';
  records: readonly Readonly<Collection<T>>[];
}>;
export interface ObjectSchema {
  readonly type: 'object';
  readonly properties: Readonly<Record<string, ExtractionSchema>>;
  readonly required: readonly string[];
  readonly additionalProperties: false;
}
export type ExtractionSchema =
  | ObjectSchema
  | { readonly type: 'array'; readonly items: ExtractionSchema; readonly maxItems?: number }
  | { readonly type: 'string'; readonly maxLength?: number }
  | { readonly type: 'integer' | 'number' | 'boolean' };
export type Extracted<S extends ExtractionSchema> = S extends ObjectSchema
  ? { readonly [K in keyof S['properties']]: Extracted<S['properties'][K]> }
  : S extends { type: 'array'; items: infer A extends ExtractionSchema }
    ? readonly Extracted<A>[]
    : S extends { type: 'boolean' }
      ? boolean
      : S extends { type: 'string' }
        ? string
        : number;
export function compileExtraction<const S extends ObjectSchema>(
  schema: S,
): Readonly<{
  schema: ObjectSchema;
  parse(output: unknown, items: readonly { name: string }[]): Extracted<S>;
}>;

export interface Usage {
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
}
export interface ModelRequest {
  task: 'act' | 'observe' | 'extract' | 'agent';
  instruction: string;
  items: readonly Readonly<{ index: number; role: Role; name: string; enabled: boolean }>[];
  image?: string;
  schema: Readonly<Record<string, unknown>>;
  signal: AbortSignal;
  maxOutputTokens: number;
}
export interface ModelUsageEvent {
  readonly format: 'agentlane-model-usage-1';
  readonly sessionId: string;
  readonly call: number;
  readonly attempt: number;
  readonly task: ModelRequest['task'];
  readonly startedAt: string;
  readonly elapsedMs: number;
  readonly visual: boolean;
  readonly provider: 'openai' | 'anthropic' | 'custom';
  readonly model?: string;
  readonly usage: Readonly<Usage> | null;
  readonly pricing: Readonly<{
    serviceTier: 'default' | 'standard' | 'priority' | 'flex' | null;
    input_tokens: number;
    output_tokens: number;
    cached_input_tokens: number;
    cache_write_tokens: number;
    cache_write_1h_tokens: number;
    reasoning_tokens: number;
  }> | null;
}
export interface ModelAdapter {
  readonly id: string;
  infer(request: ModelRequest): Promise<{ output: unknown; usage: Usage; model?: string }>;
}
interface Provider {
  model: string;
  apiKey: string;
}
export function openAI(
  config: Provider & { reasoningEffort?: 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' },
): ModelAdapter;
export function anthropic(config: Provider): ModelAdapter;
export function estimateCost(
  usage: Usage,
  rates: {
    effectiveDate: string;
    currency: 'USD';
    inputPerMillion: number;
    outputPerMillion: number;
    cachedInputPerMillion: number;
  },
): {
  amount: number;
  currency: 'USD';
  effectiveDate: string;
  classification: 'estimate_from_reported_usage';
};
export interface ExtractOptions extends ModelOptions {
  /** Optional subset of client and every eligible model's role grants. Pixels are separately authorized. */
  roles?: readonly Role[];
}
export interface ModelOptions {
  model?: string;
  fallback?: string;
  visual?: boolean;
  retry?: boolean;
}
export interface ObserveOptions extends ModelOptions {
  /** Ordered subset of the operator's action IDs. Never supplies a new action or approval. */
  actionIds?: readonly string[];
}
export interface VerifyOptions {
  expect?: Marker;
  timeoutMs?: number;
}
export interface ActionProposal {
  readonly id: string;
  readonly role: ActionRule['role'];
  readonly name: string;
  readonly mode: ActionRule['mode'];
  readonly review: boolean;
  readonly token: string;
  readonly expiresAt: number;
}
export interface ActionReceipt {
  id: string;
  status: 'already_satisfied' | 'dispatched' | 'verified' | 'unverified' | 'refused';
  performed: boolean;
  /** Without application evidence, this can mean only that a page marker matched. */
  verified: boolean;
  /** A matching marker and an independent confirmation from the trusted verifier. */
  evidence?: 'application';
  verificationError?: string;
}
export type ActionWithFields<T extends readonly Field[]> = ActionReceipt & {
  /** Present only for a new, verified input with complete evidence and current authority. */
  returned?: Readonly<Collection<T>>;
  /** Collection failed independently of a verified effect. Never repeat input to recover fields. */
  returnError?: 'FIELD_NOT_READY' | 'OBSERVATION_INCOMPLETE' | 'ACCESS_ENDED';
};
export interface ObjectiveReceipt {
  status: 'verified' | 'unknown' | 'blocked' | 'refused' | 'unverified' | 'budget_exhausted';
  verified: boolean;
  /** Lower bound when checkpoint metadata is unavailable. */
  steps: number;
  /** Inspect durable state before continuing. This never authorizes a retry. */
  checkpointError?: 'CHECKPOINT_REFUSED';
  attempt?: string;
  evidence?: 'checkpoint' | 'observation' | 'application';
  verificationError?: string;
  stopReason?: string;
  budget?: ObjectiveBudget;
}
export type Observation = { cursor: string; truncated: boolean; items: PageItem[] } & (
  { kind: 'snapshot' } | { kind: 'delta'; removed: string[]; order?: string[] }
);
export interface SessionStats {
  sessionId: string;
  operations: number;
  steps: number;
  elapsedMs: number;
  unknown: boolean;
  pendingVerification: boolean;
  captureAdmission?: {
    admitted: number;
    rateLimited: number;
    rateDeferrals: number;
    queueMs: number;
    maxQueueMs: number;
  };
  reads: number;
  captures: number;
  scrollAttempts: number;
  cacheHits: number;
  verified: number;
  refusals: number;
  reviewRequests: number;
  denials: number;
  regrounded: number;
  inference: { calls: number; tokens: number; uncertain: boolean; usage: Record<string, Usage> };
}
export interface ExecutionEvent {
  readonly event: string;
  readonly sessionId: string;
  readonly elapsedMs: number;
  readonly operation?: string;
  readonly ms?: number;
  readonly code?: string;
  readonly phase?: 'before' | 'verify';
  readonly confirmed?: boolean;
  readonly inputTokens?: number;
  readonly outputTokens?: number;
  readonly cachedInputTokens?: number;
  readonly items?: number;
  readonly attempt?: number;
  readonly visual?: boolean;
}
export interface BrowserSession extends AsyncDisposable {
  open(url?: string): Promise<{ status: 'navigated' }>;
  navigate(url: string): Promise<{ status: 'navigated' }>;
  scroll(
    direction: 'up' | 'down',
  ): Promise<
    { status: 'moved' | 'unchanged'; performed: true } | { status: 'refused'; performed: false }
  >;
  inspect(options?: { since?: string; roles?: readonly Role[] }): Promise<Observation>;
  screenshot(): Promise<{ mimeType: 'image/png'; data: string }>;
  waitFor(expected: Marker, timeoutMs?: number): Promise<boolean>;
  observe(instruction?: string, options?: ObserveOptions): Promise<ActionProposal[]>;
  execute<const T extends readonly Field[]>(
    id: string | ActionProposal,
    options: VerifyOptions & { returning: T },
  ): Promise<ActionWithFields<T>>;
  execute(id: string | ActionProposal, options?: VerifyOptions): Promise<ActionReceipt>;
  act(
    instruction: string,
    options?: ModelOptions & VerifyOptions & { reuse?: boolean },
  ): Promise<ActionReceipt & { reused: boolean }>;
  collect<const T extends readonly Field[]>(fields: T): Promise<Collection<T>>;
  collectRecords<const T extends readonly RecordField[]>(fields: T): Promise<ViewportRecords<T>>;
  extract<const S extends ObjectSchema>(
    instruction: string,
    schema: S,
    options?: ExtractOptions,
  ): Promise<Extracted<S>>;
  agent(
    instruction: string,
    options: ModelOptions & { goal: Marker; runId?: string; timeoutMs?: number },
  ): Promise<ObjectiveReceipt>;
  /** Chrome control transfer. A confirmed receipt may survive cancellation of this session. */
  handoff(): Promise<{ state: 'human' }>;
  waitForHandback(): Promise<{ state: 'agent' }>;
  stats(): SessionStats;
  revoke(): Promise<void>;
  /** Withdraw authority and await cleanup. Chrome disconnects a confirmed human hold
   * without requesting tab removal. Observed handback restores ordinary cleanup of the owned tab. */
  close(): Promise<void>;
}
export interface OperatorRequest {
  readonly id: string;
  readonly expiresAt: number;
  readonly tenant: string;
  readonly user: string;
  readonly agent: string;
  readonly origin: string;
  readonly objective: string;
  readonly action: ActionRule;
  readonly revision: string;
  readonly target: PageItem;
}
export interface ObjectiveBudget {
  readonly deadline: number;
  readonly operations: number;
  readonly attempts: number;
  readonly modelCalls: number;
  readonly tokens: number;
  readonly usageUnknown: boolean;
}
export interface CheckpointAttempt {
  readonly state: 'ready' | 'dispatched' | 'verified' | 'unknown';
  readonly steps: number;
  readonly attempt: string;
  readonly awaiting: string | undefined;
  readonly budget: ObjectiveBudget;
  chargeOperation(): void;
  readonly outstandingInference: string | undefined;
  reserveModel(estimate: number): string;
  recordUsage(request: string, inputTokens: number, outputTokens: number): void;
  used(id: string): boolean;
  before(id: string): void;
  refused(): void;
  conflicted?(): void;
  committed(): void;
  stepVerified(actionId: string): void;
  verified(): void;
  close(): void;
}
export interface Checkpoints {
  begin(input: {
    id: string;
    policy: Policy;
    objective: string;
    goal: Marker;
    boundary?: string;
  }): CheckpointAttempt;
  reconcile(input: {
    id: string;
    attempt: string;
    evidenceSha256: string;
    state: 'verified' | 'dispatched';
  }): void;
  retention(): Readonly<{
    detail: number;
    tombstones: number;
    live: number;
    detailLimit: 512;
    identityLimit: 65536;
  }>;
  retire(input: {
    id: string;
    attempt: string;
    evidenceSha256: string;
    disposition?: 'retired' | 'abandoned_unknown';
  }): Readonly<{
    attempt: string;
    disposition: 'retired' | 'abandoned_unknown';
    replayBlocked: true;
  }>;
  compact(): Readonly<{ compacted: true }>;
  close(): void;
}
export function openCheckpoints(options: { directory: string; secret: Buffer }): Checkpoints;
export interface ReceiptRequest {
  readonly id: string;
  readonly key: string;
  readonly phase: 'before' | 'verify';
  readonly actionId: string;
  readonly tenant: string;
  readonly user: string;
  readonly agent: string;
  readonly objective: string;
  readonly origin: string;
  readonly expiresAt: number;
}
export type ReceiptState = 'absent' | 'pending' | 'committed';
export type ReceiptAnswer = Readonly<{ id: string; key: string; state: ReceiptState }>;
export type ReceiptVerifier = (
  request: ReceiptRequest,
  signal: AbortSignal,
) => Promise<ReceiptAnswer> | ReceiptAnswer;
export interface SessionOptions {
  policy: Policy;
  models?: readonly ModelAdapter[];
  signal?: AbortSignal;
  onEvent?: (event: ExecutionEvent) => void;
  onUsage?: (event: ModelUsageEvent) => void;
  checkpoints?: Checkpoints;
  /** Required when any action declares an application receipt key. */
  verifyReceipt?: ReceiptVerifier;
}
export function chromeEnvironment(options?: { signal?: AbortSignal }): Promise<string>;
export function connectChrome(
  options: SessionOptions & { environment: string; approve?: never; proxy?: never },
): Promise<BrowserSession>;
export function createIsolatedSession(
  options: SessionOptions & {
    proxy: string;
    environment?: never;
    approve?: (
      request: OperatorRequest,
      signal: AbortSignal,
    ) => Promise<{ id: string; approved: boolean }>;
  },
): Promise<BrowserSession>;

export function grantSchema(): Record<string, unknown>;
export function capabilities(): {
  format: 'agentlane-capabilities-1';
  sdk: 'agentlane/platform';
  grantSchema: string;
  docs: string;
  enforcement: string;
  applicationReceipts: {
    ruleField: 'receipt';
    operatorCallback: 'verifyReceipt';
    requires: string[];
    states: { before: 'absent'; verify: 'committed' };
    docs: string;
  };
  modes: Record<'chrome' | 'isolated', Record<string, unknown>>;
  operations: {
    name: Exclude<keyof BrowserSession, symbol>;
    summary: string;
    modes: ('chrome' | 'isolated')[];
    input: Record<string, unknown>;
  }[];
  mcp: string[];
};
