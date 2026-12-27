// Keep task data, identifiers and incoming error prose out of failure receipts.
const modes = new Set(['conserve', 'balanced', 'battery reserve', 'thermal limit']);
const codes = new Set([
  'RESOURCE_PAUSED',
  'RESOURCE_BUSY',
  'OPERATION_CANCELLED',
  'OPERATION_OUTCOME_UNKNOWN',
  'INVALID_REQUEST',
  'OBSERVATION_REQUIRED',
  'HUMAN_CONTROL',
  'CAPABILITY_DENIED',
  'OPERATION_FAILED',
  'RENDERER_TIMEOUT',
  'FOCUS_ISOLATION_UNSUPPORTED',
  'TARGET_OWNERSHIP_CONFLICT',
  'SESSION_RECOVERY_REQUIRED',
  'SESSION_RECOVERY_FAILED',
]);

function safeDetails(details) {
  return {
    code: codes.has(details?.code) ? details.code : 'unclassified',
    resource: modes.has(details?.resource?.mode) ? { mode: details.resource.mode } : undefined,
    mayHaveExecuted:
      typeof details?.mayHaveExecuted === 'boolean' ? details.mayHaveExecuted : undefined,
  };
}

export function idleToolError(owner, operation, details) {
  const safe = safeDetails(details);
  const error = Error(owner + ' ' + operation + ' ' + safe.code);
  error.operation = operation;
  error.details = safe;
  return error;
}

export function idleFailure(round, results, effects) {
  const outcome = (result) => {
    if (result.status === 'fulfilled') return { returned: true };
    const { operation } = result.reason ?? {};
    const { code, resource, mayHaveExecuted } = safeDetails(result.reason?.details);
    return {
      returned: false,
      operation: ['screenshot', 'click'].includes(operation) ? operation : undefined,
      code,
      mode: resource?.mode,
      mayHaveExecuted,
    };
  };
  const left = effects.filter((path) => path === '/left/' + round).length;
  const right = effects.filter((path) => path === '/right/' + round).length;
  return {
    failedRound: round,
    left: outcome(results[0]),
    right: outcome(results[1]),
    draftFillReturned: results[2].status === 'fulfilled',
    observedPosts: { left, right, unexpected: effects.length - left - right },
  };
}
