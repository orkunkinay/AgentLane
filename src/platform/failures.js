import { CoordinationError } from '../../extension/errors.js';

const lifecycleCodes = new Set(['BROWSER_CLEANUP_FAILED', 'BROWSER_LAUNCH_FAILED']);
const recovery = {
  BROWSER_CLEANUP_FAILED:
    'Stop accepting work and terminate the isolated worker or controlling process. Preserve previous operation receipts and never replay uncertain effects. Do not close unrelated human browser resources.',
  BROWSER_LAUNCH_FAILED:
    'Terminate the isolated worker or controlling process before accepting more work. Browser process cleanup could not be confirmed.',
  APPROVAL_REQUIRED:
    'Review the exact action in the extension or provide an operator decision in the isolated worker.',
  APPROVAL_DENIED: 'Respect the operator decision. Stop this action.',
  APPROVAL_EXPIRED: 'Review expired or control changed. Inspect the current state.',
  GRANT_REVOKED: 'Request a new scoped session from the operator.',
  BUDGET_EXHAUSTED:
    'Stop the run. Reconcile the last acknowledged step before allocating another budget.',
  MODEL_USAGE_UNKNOWN:
    'Provider usage could not be confirmed. Further inference is disabled for this session.',
  OPERATION_OUTCOME_UNKNOWN:
    'Check the application receipt or reconcile the attempt. Never repeat the action blindly.',
  CHECKPOINT_REFUSED:
    'Check objective identity, policy, profile, store ownership and attempt state.',
  VERIFICATION_REQUIRED:
    'Check the expected marker and any required application receipt before continuing.',
  RECEIPT_CONFLICT:
    'Another operation reserved this receipt. Check the application ledger and expected marker. Do not repeat this action.',
  RECEIPT_REQUIRED:
    'Check the exact operation in the trusted application ledger. Wait for committed evidence before continuing. Never retry input on a missing or uncertain receipt.',
  HUMAN_CONTROL: 'Wait for explicit handback. Do not capture during private entry.',
  BACKGROUND_TAB_REQUIRED:
    'Ask the browser owner to select the blank AgentLane tab in the lane window, return to their usual window, then take a fresh observation.',
  FOCUS_ISOLATION_UNSUPPORTED: 'Wait for a safe background workspace or request a human handoff.',
  RENDERER_TIMEOUT:
    'Chrome did not reply in time. Review the affected session and its receipts. Close only that session after reconciling possible effects. Never focus or restore a window to retry.',
  SESSION_BUSY: 'Finish the current operation or use another independent session.',
  OBSERVATION_REQUIRED: 'Read the current page again before choosing another action.',
  OBSERVATION_INCOMPLETE:
    'Inspect fewer roles or a simpler view. Do not infer a missing action or outcome from a partial list.',
  NO_ELIGIBLE_ACTION: 'Inspect current targets and preconditions. Do not widen the grant.',
  TARGET_CHANGED: 'Resolve the action again using a current observation.',
  DOCUMENT_BLOCKED_BY_BROWSER:
    'Inspect the grant and document destination. Do not bypass the browser restriction.',
  RESOURCE_BUSY: 'Wait for capacity and check the last receipt before submitting more work.',
  MODEL_DENIED: 'Check the permitted adapter, roles and image disclosure.',
  UNGROUNDED_RESULT: 'Inspect the selected page items and verify the field values independently.',
  INVALID_GRANT:
    'Use the documented policy and check origin, expiration, roles and target declarations.',
  SESSION_RECOVERY_REQUIRED: 'Confirm the correct Chrome environment and open a new session.',
  BROWSER_BRIDGE_UPGRADE_REQUIRED: 'Reload the matching extension and restart its local host.',
  ENGINE_UNAVAILABLE:
    'Verify the isolated browser with node scripts/prepare-isolated.mjs --check. Use the reviewed matching build.',
};
const accepted = new Set([
  ...Object.keys(recovery),
  'INVALID_CONDITION',
  'INVALID_INSTRUCTION',
  'INVALID_OBSERVATION_SCOPE',
  'INVALID_REQUEST',
  'OBSERVATION_INVALID',
  'OPERATION_CANCELLED',
  'CAPABILITY_DENIED',
  'MODEL_FAILED',
  'MODEL_OUTPUT_INVALID',
  'EXTRACTION_INVALID',
  'EXTRACTION_UNSUPPORTED',
  'FIELD_NOT_READY',
  'BROWSER_BROKER_CAPACITY',
  'BROWSER_CONNECTION_LOST',
  'ATTENTION_PAUSED',
  'GRANT_CAPACITY',
  'HANDOFF_FAILED',
  'TARGET_OWNERSHIP_CONFLICT',
  'NAVIGATION_BLOCKED_BY_POLICY',
  'SESSION_CLOSED',
  'SESSION_NOT_OPEN',
  'SESSION_ALREADY_OPEN',
  'OPERATION_FAILED',
  'TIMEOUT',
  'RESOURCE_EXHAUSTED',
]);
export function safeError(error, { unknown = false, cancelled = false } = {}) {
  const source = error?.details?.code ?? error?.code;
  const lifecycle = lifecycleCodes.has(source)
    ? source
    : lifecycleCodes.has(error?.details?.lifecycleFailure)
      ? error.details.lifecycleFailure
      : undefined;
  const code =
    unknown || source === 'OPERATION_OUTCOME_UNKNOWN' || error?.details?.mayHaveExecuted === true
      ? 'OPERATION_OUTCOME_UNKNOWN'
      : lifecycle
        ? lifecycle
        : cancelled
          ? 'OPERATION_CANCELLED'
          : accepted.has(source)
            ? source
            : error?.message === 'CHECKPOINT_REFUSED'
              ? 'CHECKPOINT_REFUSED'
              : 'OPERATION_FAILED';
  const message = code.toLowerCase().replaceAll('_', ' ');
  const result = new CoordinationError(
    code,
    message.charAt(0).toUpperCase() + message.slice(1) + '.',
    {
      recovery:
        recovery[code] ?? 'Check session status, scope and current page state before continuing.',
      mayHaveExecuted: code === 'OPERATION_OUTCOME_UNKNOWN',
      humanActionRequired: [
        'HUMAN_CONTROL',
        'APPROVAL_REQUIRED',
        'FOCUS_ISOLATION_UNSUPPORTED',
        'BACKGROUND_TAB_REQUIRED',
      ].includes(code),
    },
  );
  if (lifecycle) {
    result.details.lifecycleFailure = lifecycle;
    result.details.workerTerminationRequired = true;
    result.details.recovery =
      (code === 'OPERATION_OUTCOME_UNKNOWN'
        ? 'Reconcile the uncertain operation without replay. '
        : '') + recovery[lifecycle];
  }
  // Preserve just this known reason through repeated sanitization. Never
  // copy the underlying browser message, target or arbitrary reason text.
  if (
    code === 'OPERATION_OUTCOME_UNKNOWN' &&
    (source === 'RENDERER_TIMEOUT' || error?.details?.reasonCode === 'RENDERER_TIMEOUT')
  )
    result.details.reasonCode = 'RENDERER_TIMEOUT';
  result.code = code;
  return result;
}
