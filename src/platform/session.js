import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { policyFor, denied, needsReview, ruleFor, proposalSchema } from './policy.js';
import { guarded, inference, instructionText } from './inference.js';
import {
  compileExtraction,
  validateFields,
  collectionResult,
  validateRecordFields,
  recordResult,
} from './fields.js';
import {
  condition,
  observed,
  resolve,
  validateObservation,
  observationRoles,
  observationHistory,
  fingerprint,
} from './observation.js';
import { safeError } from './failures.js';
import { applicationReceipts, sameMarker } from './receipts.js';
import { observeOptions, mutationOptions } from './catalog.js';

function checkedOptions(method, value) {
  const parsed = mutationOptions[method].safeParse(value);
  if (!parsed.success) throw denied('INVALID_REQUEST');
  return parsed.data;
}

function duration(value = 2000) {
  if (!Number.isInteger(value) || value < 0 || value > 30000) throw denied('INVALID_REQUEST');
  return value;
}
const outcome = (rule, status) => ({
  id: rule.id,
  status,
  performed: ['dispatched', 'verified', 'unverified'].includes(status),
  verified: status === 'verified' || status === 'already_satisfied',
  ...(rule.receipt && ['verified', 'already_satisfied'].includes(status)
    ? { evidence: 'application' }
    : {}),
});
const normalize = (value) => value.toLowerCase().replace(/\s+/gu, ' ').trim();
const exact = (instruction, rule) =>
  [rule.name, rule.mode + ' ' + rule.name].some((s) => normalize(s) === normalize(instruction));
// An explicit unknown-outcome code cannot become a retryable refusal just
// because a transport supplied its default false flag.
const refusedMutation = (error) =>
  error?.details?.mayHaveExecuted === false &&
  safeError(error).code !== 'OPERATION_OUTCOME_UNKNOWN';
const refusedRead = (error) =>
  error?.details?.code === 'OBSERVATION_REQUIRED' && error.details.mayHaveExecuted === false;

// Only trusted factories choose a backend or operator approval channel. The
// returned object contains no protocol client, grant file, model key or CDP ID.
export function executionSession({
  policy: source,
  backend,
  boundary,
  models,
  approve,
  verifyReceipt,
  onEvent,
  onUsage,
  checkpoints,
  signal: parent,
}) {
  const policy = policyFor(source);
  const sessionId = randomUUID();
  const start = performance.now();
  const control = new AbortController(),
    signal = control.signal;
  let busy = false,
    opened = false,
    operations = 0,
    navigationOperation,
    steps = 0,
    acknowledgements = 0,
    pendingVerification,
    activeCheckpoint,
    objectiveDeadline,
    uncertain = false,
    closePromise,
    terminal;
  const counts = new Map(),
    history = observationHistory(policy),
    proposals = new Map(),
    cache = new Map();
  const totals = {
    reads: 0,
    captures: 0,
    scrollAttempts: 0,
    cacheHits: 0,
    verified: 0,
    refusals: 0,
    reviewRequests: 0,
    denials: 0,
    regrounded: 0,
  };
  const elapsed = () => Math.round(performance.now() - start);
  const emit = (event, metadata = {}) => {
    if (!onEvent) return;
    try {
      const result = onEvent(
        Object.freeze({ sessionId, event, elapsedMs: elapsed(), ...metadata }),
      );
      Promise.resolve(result).catch(() => {});
    } catch {}
  };
  const check = () => {
    if (terminal || signal.aborted) throw denied(terminal ?? 'OPERATION_CANCELLED');
    if (Date.now() >= policy.expiresAt) throw denied('GRANT_REVOKED');
    if (
      performance.now() - start >= policy.budgets.ms ||
      (objectiveDeadline !== undefined && Date.now() >= objectiveDeadline)
    )
      throw denied('BUDGET_EXHAUSTED');
  };
  const ctx = Object.freeze({ signal, check });
  // Read-only calls may outlive their adapter cancellation. End the caller wait
  // with authority while preserving the terminal reason and observing late errors.
  async function observationResult(promise) {
    try {
      return await guarded(promise, signal);
    } catch (error) {
      if (signal.aborted) check();
      throw error;
    }
  }
  const charge = () => {
    check();
    if (operations >= policy.budgets.operations) throw denied('BUDGET_EXHAUSTED');
    activeCheckpoint?.chargeOperation();
    operations++;
  };
  const receipts = applicationReceipts({
    policy,
    verifyReceipt,
    check,
    charge,
    signal,
    emit,
    remaining: () =>
      Math.min(
        policy.budgets.ms - (performance.now() - start),
        policy.expiresAt - Date.now(),
        (objectiveDeadline ?? Infinity) - Date.now(),
      ),
  });
  async function confirmMarker(expected) {
    const rule = receipts.forMarker(expected);
    if (!rule) return 'observation';
    await receipts.requireState(rule, 'verify');
    check();
    if (sameMarker(expected, pendingVerification)) pendingVerification = undefined;
    return 'application';
  }
  async function satisfied(rule, expected) {
    await confirmMarker(expected);
    return outcome(rule, 'already_satisfied');
  }
  const requireOpen = () => {
    if (!opened) throw denied('SESSION_NOT_OPEN');
  };
  const allowMutation = () => {
    if (uncertain) throw denied('OPERATION_OUTCOME_UNKNOWN');
    if (pendingVerification) throw denied('VERIFICATION_REQUIRED');
  };
  // Proposals describe a concrete observation, not durable permission. Keep
  // only the latest set of fingerprints and opaque tokens in this session.
  const binding = (revision, target) => fingerprint([revision, target]);
  function proposal({ rule, target, revision }) {
    const token = randomUUID();
    const remaining = Math.min(5000, policy.budgets.ms - elapsed(), policy.expiresAt - Date.now());
    const expiresAt = Date.now() + remaining;
    const item = Object.freeze({
      id: rule.id,
      role: rule.role,
      name: rule.name,
      mode: rule.mode,
      review: needsReview(rule),
      token,
      expiresAt,
    });
    proposals.set(token, {
      expiresAt,
      deadline: performance.now() + remaining,
      target: binding(revision, target),
      rule,
    });
    return item;
  }
  function takeProposal(value) {
    const parsed = proposalSchema.safeParse(value);
    if (!parsed.success) throw denied('TARGET_CHANGED');
    const item = parsed.data;
    const prior = proposals.get(item.token);
    if (
      !prior ||
      prior.expiresAt !== item.expiresAt ||
      prior.rule.id !== item.id ||
      prior.rule.name !== item.name ||
      prior.rule.role !== item.role ||
      prior.rule.mode !== item.mode ||
      needsReview(prior.rule) !== item.review
    )
      throw denied('TARGET_CHANGED');
    return prior;
  }
  function requireCurrent(prior) {
    if (prior && (Date.now() >= prior.expiresAt || performance.now() >= prior.deadline))
      throw denied('TARGET_CHANGED');
  }
  async function read(roles, records, settle = true) {
    requireOpen();
    const readRoles = observationRoles(policy, roles);
    const request = Object.freeze({ ...ctx, readRoles, ...(records ? { records } : {}) });
    // Chrome can acknowledge navigation before its last document event.
    // Only the immediately following read can settle. Never repeat the visit,
    // a capture, or any part of input, and keep the exact original projection.
    const settling = settle && operations === navigationOperation;
    let raw;
    for (let attempt = 0; ; attempt++) {
      charge();
      try {
        raw = await observationResult(backend.read(request));
        break;
      } catch (error) {
        if (!settling || attempt >= 2 || !refusedRead(error)) throw error;
        check();
        emit('observation.retry', { attempt: attempt + 1 });
        await sleep(60 * (attempt + 1), undefined, { signal });
      }
    }
    check();
    totals.reads++;
    const state = validateObservation(raw, { origin: policy.origin, readRoles });
    if (records) {
      // A projected record cannot serve as evidence for an earlier action.
      // Never reassign adjacent labels after a backend scope mismatch.
      if (state.items.length !== raw.items.length) throw denied('OBSERVATION_INVALID');
      return { ...state, groupSizes: raw.groupSizes };
    }
    if (observed(state, pendingVerification) && !receipts.forMarker(pendingVerification)) {
      pendingVerification = undefined;
    }
    return state;
  }
  async function capture(frameOnly = false) {
    requireOpen();
    charge();
    const shot = await observationResult(
      backend.capture(frameOnly ? { ...ctx, frameOnly: true } : ctx),
    );
    check();
    if (
      !shot ||
      typeof shot.revision !== 'string' ||
      typeof shot.frame !== 'string' ||
      !shot.frame ||
      (shot.data !== undefined &&
        (typeof shot.data !== 'string' ||
          shot.data.length > 8 * 1024 * 1024 ||
          !/^iVBORw0KGgo[A-Za-z0-9+/]*={0,2}$/.test(shot.data)))
    )
      throw denied('OBSERVATION_INVALID');
    totals.captures++;
    return shot;
  }
  const reasoning = inference({ policy, models, check, signal, emit, capture, onUsage, sessionId });
  async function waitForEvidence(expected, timeoutMs, returning) {
    const stop = performance.now() + duration(timeoutMs);
    let interval = 60,
      narrowed = false;
    let roles = [...new Set([expected.role, ...(returning ?? []).map((field) => field.role)])];
    do {
      let state;
      try {
        state = await read(roles, undefined, false);
      } catch (e) {
        if (!refusedRead(e)) throw e;
      }
      if (state && observed(state, expected)) {
        await confirmMarker(expected);
        return { state, narrowed };
      }
      if (performance.now() >= stop) return;
      // Prioritize confirmation if the additional roles crowd out the
      // marker. Never splice values from an earlier read into a later one.
      if (state?.truncated && roles.length > 1) {
        narrowed = true;
        roles = [expected.role];
        emit('observation.narrowed');
      }
      await sleep(Math.min(interval, Math.max(1, stop - performance.now())), undefined, { signal });
      interval = Math.min(500, interval * 2);
    } while (performance.now() <= stop + 5);
  }
  function candidates(state, used, rules = policy.actions) {
    const choices = [];
    for (const rule of rules) {
      if (used?.(rule.id) || (counts.get(rule.id) ?? 0) >= rule.limit) continue;
      const target = resolve(state, rule);
      if (target) choices.push({ target, rule, revision: state.revision });
    }
    // Identical page controls with different operator inputs are never
    // distinguished by guessing an input. Require an explicit action ID.
    return choices.filter((c) => choices.filter((x) => x.target.ref === c.target.ref).length === 1);
  }
  function cacheKey(instruction, choices, options, state) {
    return fingerprint([
      instruction,
      options.model,
      options.fallback,
      options.retry,
      options.visual,
      options.expect,
      // More than one granted URL can present identical controls with
      // different effects. Do not infer an address from the visible labels.
      policy.urls.length > 1 ? state.revision : null,
      state.items.map(({ role, name, enabled }) => [role, name, enabled]),
      choices.map((c) => [c.rule.id, c.target.name, c.target.role]),
    ]);
  }
  async function plan(task, instruction, state, choices, options) {
    if (!choices.length) return;
    // An exact instruction for an absent or ambiguous authorized control
    // must never be reassigned to another control by a model.
    if (task !== 'agent') {
      const declared = policy.actions.filter((rule) => exact(instruction, rule));
      if (declared.length)
        return declared.length === 1
          ? choices.find((c) => c.rule.id === declared[0].id)
          : undefined;
    }
    return reasoning.run({
      task,
      instruction,
      state,
      choices,
      options,
      checkpoint: activeCheckpoint,
    });
  }
  async function review(request, rule) {
    if (!needsReview(rule)) return;
    totals.reviewRequests++;
    emit('approval.requested');
    charge();
    let accepted, approvalExpires;
    if (backend.review) accepted = await backend.review(request, ctx);
    else {
      if (typeof approve !== 'function') throw denied('APPROVAL_REQUIRED');
      const id = randomUUID();
      const expiresAt = Math.min(Date.now() + 5000, policy.expiresAt);
      approvalExpires = () => Date.now() >= expiresAt;
      const { tenant, user, agent, origin, objective } = policy;
      const approval = new AbortController();
      const cancel = () => approval.abort();
      signal.addEventListener('abort', cancel, { once: true });
      let expired = false;
      const timer = setTimeout(
        () => {
          expired = true;
          cancel();
        },
        Math.max(1, expiresAt - Date.now()),
      );
      let answer;
      try {
        answer = await guarded(
          Promise.resolve().then(() => {
            check();
            if (approval.signal.aborted || Date.now() >= expiresAt)
              throw denied('APPROVAL_EXPIRED');
            return approve(
              Object.freeze({
                id,
                expiresAt,
                tenant,
                user,
                agent,
                origin,
                objective,
                action: Object.freeze({
                  ...rule,
                  ...(request.expect ? { expect: request.expect } : {}),
                }),
                revision: request.revision,
                target: request.target,
              }),
              approval.signal,
            );
          }),
          approval.signal,
        );
      } catch (error) {
        check();
        if (expired || Date.now() >= expiresAt) throw denied('APPROVAL_EXPIRED');
        throw error;
      } finally {
        clearTimeout(timer);
        signal.removeEventListener('abort', cancel);
        approval.abort();
      }
      if (Date.now() >= expiresAt) throw denied('APPROVAL_EXPIRED');
      accepted = answer?.id === id && answer.approved === true;
    }
    check();
    emit(accepted === true ? 'approval.granted' : 'approval.denied');
    if (accepted !== true) throw denied('APPROVAL_DENIED');
    return approvalExpires;
  }
  async function sendInput(request, checkpoint) {
    // Charge before dispatch. Unknown input can never be retried automatically.
    steps++;
    let reply;
    try {
      reply = await backend.perform(request, ctx);
      if (
        typeof reply?.performed !== 'boolean' ||
        (request.mode === 'scroll' && reply.performed && typeof reply.moved !== 'boolean')
      )
        throw Error('Missing input receipt');
    } catch (error) {
      if (refusedMutation(error)) {
        if (error.details.code === 'RECEIPT_CONFLICT' && receipts.forMarker(request.expect)) {
          // This request was refused, but another attempt may be in flight.
          // Avoid alternative input until both sources of evidence agree.
          pendingVerification = request.expect;
          totals.denials++;
          emit('action.refused', { code: 'RECEIPT_CONFLICT' });
          checkpoint?.conflicted();
        } else checkpoint?.refused();
        throw error;
      }
      uncertain = true;
      throw safeError(error, { unknown: true });
    }
    if (reply.performed) acknowledgements++;
    else {
      checkpoint?.refused();
      totals.refusals++;
      emit('action.refused');
    }
    return reply;
  }
  async function scroll(direction) {
    proposals.clear();
    allowMutation();
    if (!['up', 'down'].includes(direction) || totals.scrollAttempts >= (policy.maxScrolls ?? 0))
      throw denied();
    if (steps >= policy.budgets.steps) throw denied('BUDGET_EXHAUSTED');
    const { frame, revision } = await capture(true);
    charge();
    totals.scrollAttempts++;
    const reply = await sendInput(Object.freeze({ mode: 'scroll', direction, frame, revision }));
    if (!reply.performed) return { status: 'refused', performed: false };
    emit('action.dispatched');
    return { status: reply.moved ? 'moved' : 'unchanged', performed: true };
  }
  function expectation(rule, options) {
    if (
      rule.expect &&
      options.expect &&
      (options.expect.name !== rule.expect.name || options.expect.role !== rule.expect.role)
    )
      throw denied();
    const expected =
      rule.expect ?? (options.expect ? condition(policy, options.expect) : undefined);
    const owner = receipts.forMarker(expected);
    if (owner && owner !== rule) throw denied();
    return expected;
  }
  const actionRoles = (rule, expected) => [
    ...new Set([rule.role, rule.when?.role, expected?.role].filter(Boolean)),
  ];
  const rolesForActions = (rules) => [
    ...new Set(rules.flatMap((rule) => actionRoles(rule, rule.expect))),
  ];
  const choiceRoles = rolesForActions(policy.actions);
  // Retry an incomplete *read* at most once, dropping optional context.
  // Never merge two document snapshots or let a partial view seed the cache.
  async function planningView(essential, context, goal) {
    let state = await read(context);
    const incomplete = state.truncated;
    if (incomplete) cache.clear();
    if (incomplete && essential.length < context.length && !observed(state, goal)) {
      state = await read(essential);
      emit('observation.narrowed');
    }
    return { state, incomplete };
  }
  async function dispatch(choice, options = {}, checkpoint, current, returning) {
    allowMutation();
    const { rule } = choice;
    const expected = expectation(rule, options);
    duration(options.timeoutMs);
    if ((counts.get(rule.id) ?? 0) >= rule.limit) throw denied();
    if (steps >= policy.budgets.steps) throw denied('BUDGET_EXHAUSTED');
    const state = current ?? (await read(actionRoles(rule, expected)));
    if (observed(state, expected)) return satisfied(rule, expected);
    if (rule.receipt && checkpoint && typeof checkpoint.conflicted !== 'function')
      throw denied('CHECKPOINT_REFUSED');
    const target = resolve(state, rule);
    if (!target || choice.revision !== state.revision || target.ref !== choice.target.ref)
      throw denied('TARGET_CHANGED');
    if (target.x !== choice.target.x || target.y !== choice.target.y) {
      if (needsReview(rule)) throw denied('TARGET_CHANGED');
      totals.regrounded++;
      emit('target.moved');
    }
    const { revision, frame } = await capture(true);
    requireCurrent(choice.proposal);
    if (revision !== state.revision) throw denied('TARGET_CHANGED');
    const request = Object.freeze({
      id: rule.id,
      mode: rule.mode,
      target,
      revision,
      frame,
      value: rule.value,
      destination: rule.destination,
      when: rule.when,
      expect: expected,
    });
    const approvalExpired = await review(request, rule);
    if (needsReview(rule) && !backend.review) {
      // An operator may finish reviewing after the application changes. Recheck
      // semantic identity before handing the existing frame to the executor.
      const latest = await read(actionRoles(rule, expected));
      const nowTarget = resolve(latest, rule);
      if (
        latest.revision !== request.revision ||
        !nowTarget ||
        fingerprint(nowTarget) !== fingerprint(request.target) ||
        observed(latest, request.expect)
      )
        throw denied('TARGET_CHANGED');
    }
    // Never dispatch a protected action on silence, on an outstanding
    // application attempt, or on an earlier commit with a missing UI marker.
    if (rule.receipt) {
      await receipts.requireState(rule, 'before');
      requireCurrent(choice.proposal);
      if (approvalExpired?.()) throw denied('APPROVAL_EXPIRED');
    }
    charge();
    checkpoint?.before(rule.id);
    counts.set(rule.id, (counts.get(rule.id) ?? 0) + 1);
    const reply = await sendInput(request, checkpoint);
    if (!reply.performed) return outcome(rule, 'refused');
    pendingVerification = expected;
    try {
      checkpoint?.committed();
    } catch (error) {
      uncertain = true;
      throw safeError(error, { unknown: true });
    }
    emit('action.dispatched');
    if (!expected) return outcome(rule, 'dispatched');
    let verificationError;
    try {
      const evidence = await waitForEvidence(expected, options.timeoutMs, returning);
      if (evidence) {
        const receipt = outcome(rule, 'verified');
        if (returning) {
          if (evidence.narrowed || evidence.state.truncated)
            receipt.returnError = 'OBSERVATION_INCOMPLETE';
          else {
            try {
              receipt.returned = Object.freeze(
                collectionResult(evidence.state, returning, policy.origin),
              );
            } catch {
              receipt.returnError = 'FIELD_NOT_READY';
            }
          }
        }
        totals.verified++;
        emit('action.verified');
        return receipt;
      }
      verificationError = 'TIMEOUT';
    } catch (error) {
      // An input acknowledgement is still valid if verification is interrupted.
      // A caller must never receive a pre-dispatch refusal in this case.
      verificationError = safeError(error, { cancelled: terminal === 'OPERATION_CANCELLED' }).code;
    }
    emit('action.unverified', { code: verificationError });
    return { ...outcome(rule, 'unverified'), verificationError };
  }
  async function execute(id, options = {}) {
    allowMutation();
    let prior;
    try {
      if (typeof id !== 'string') prior = takeProposal(id);
    } finally {
      proposals.clear();
    }
    requireCurrent(prior);
    const rule = prior?.rule ?? ruleFor(policy, id);
    options = checkedOptions('execute', options);
    const expected = expectation(rule, options);
    const timeoutMs = duration(options.timeoutMs);
    const recipe = options.returning;
    let returning;
    if (recipe !== undefined) {
      if (!expected) throw denied('INVALID_CONDITION');
      try {
        returning = validateFields(recipe);
      } catch {
        throw denied('INVALID_REQUEST');
      }
      if (returning.some((field) => !policy.readRoles.includes(field.role))) throw denied();
    }
    const state = await read(actionRoles(rule, expected));
    const target = resolve(state, rule);
    requireCurrent(prior);
    if (prior && prior.target !== binding(state.revision, target)) throw denied('TARGET_CHANGED');
    if (observed(state, expected)) return satisfied(rule, expected);
    if (!target) throw denied('NO_ELIGIBLE_ACTION');
    return dispatch(
      { rule, target, revision: state.revision, proposal: prior },
      { expect: expected, timeoutMs },
      undefined,
      state,
      returning,
    );
  }
  async function act(instruction, options = {}) {
    proposals.clear();
    instructionText(instruction);
    allowMutation();
    options = checkedOptions('act', options);
    const matches = policy.actions.filter((rule) => exact(instruction, rule));
    requireOpen();
    if (!choiceRoles.length || matches.length > 1) throw denied('NO_ELIGIBLE_ACTION');
    const expected = matches.length === 1 ? expectation(matches[0], options) : undefined;
    const exactRoles = matches.length === 1 && actionRoles(matches[0], expected);
    const context = exactRoles || (options.reuse === false ? choiceRoles : policy.readRoles);
    const { state, incomplete } = await planningView(exactRoles || choiceRoles, context);
    if (matches.length === 1 && observed(state, expected)) {
      const rule = matches[0];
      return { ...(await satisfied(rule, expected)), reused: false };
    }
    if (state.truncated && !matches.length) throw denied('OBSERVATION_INCOMPLETE');
    const choices = candidates(state);
    const key = cacheKey(instruction, choices, options, state);
    const mayReuse = options.reuse !== false && !incomplete && !matches.length;
    const cached = mayReuse ? choices.find((c) => c.rule.id === cache.get(key)) : undefined;
    if (cached) {
      totals.cacheHits++;
      emit('plan.reused');
    }
    const choice = cached ?? (await plan('act', instruction, state, choices, options));
    if (!choice) throw denied('NO_ELIGIBLE_ACTION');
    cache.delete(key);
    const receipt = await dispatch(choice, options, undefined, cached ? state : undefined);
    if (!terminal && receipt.status === 'verified' && !needsReview(choice.rule) && mayReuse) {
      if (cache.size >= 64) cache.delete(cache.keys().next().value);
      cache.set(key, choice.rule.id);
    }
    return { ...receipt, reused: !!cached };
  }
  async function agent(instruction, options = {}) {
    proposals.clear();
    instructionText(instruction);
    options = checkedOptions('agent', options);
    const goal = condition(policy, options.goal);
    duration(options.timeoutMs);
    if ((checkpoints && !options.runId) || (options.runId && !checkpoints))
      throw denied('CHECKPOINT_REFUSED');
    const checkpoint = checkpoints?.begin({
      id: options.runId,
      policy,
      objective: instruction,
      goal,
      boundary,
    });
    let deadlineTimer, result;
    const local = new Set();
    function checkpointFailure(event) {
      if (result) result.checkpointError = 'CHECKPOINT_REFUSED';
      emit(event, { code: 'CHECKPOINT_REFUSED' });
    }
    function finish(status, details = {}) {
      // The browser outcome is primary. A failed metadata read or handle
      // release cannot turn an acknowledged or uncertain effect into a refusal.
      result = { status, verified: status === 'verified', steps: local.size, ...details };
      if (checkpoint) {
        try {
          result.attempt = checkpoint.attempt;
          result.steps = checkpoint.steps;
          result.budget = checkpoint.budget;
        } catch {
          checkpointFailure('checkpoint.receipt.failed');
        }
      }
      return result;
    }
    try {
      if (checkpoint?.state === 'unknown') {
        uncertain = true;
        return finish('unknown');
      }
      if (checkpoint?.state === 'verified') return finish('verified', { evidence: 'checkpoint' });
      if (uncertain) throw denied('OPERATION_OUTCOME_UNKNOWN');
      if (checkpoint) {
        // Rebuild the hold from the authenticated attempt before any new
        // observation. A different visible goal cannot settle this step.
        const awaiting = checkpoint.awaiting && ruleFor(policy, checkpoint.awaiting);
        if (awaiting?.receipt) {
          if (pendingVerification && !sameMarker(pendingVerification, awaiting.expect))
            throw denied('VERIFICATION_REQUIRED');
          pendingVerification = awaiting.expect;
        }
        activeCheckpoint = checkpoint;
        objectiveDeadline = checkpoint.budget.deadline;
        const remaining = objectiveDeadline - Date.now();
        if (remaining <= 0) return finish('budget_exhausted');
        deadlineTimer = setTimeout(() => {
          void close('BUDGET_EXHAUSTED').catch(() => {});
        }, remaining).unref();
      }
      const essential = [...new Set([goal.role, ...choiceRoles])];
      const context = choiceRoles.length
        ? [...new Set([...essential, ...reasoning.contextRoles(options)])]
        : essential;
      for (;;) {
        const { state } = await planningView(essential, context, goal);
        let confirmed;
        if (receipts.forMarker(pendingVerification)) {
          confirmed = pendingVerification;
          if (!observed(state, confirmed))
            return finish('unverified', { verificationError: 'VERIFICATION_REQUIRED' });
          await confirmMarker(confirmed);
          const prior = checkpoint?.awaiting;
          if (prior && sameMarker(ruleFor(policy, prior).expect, confirmed))
            checkpoint.stepVerified(prior);
        }
        if (observed(state, goal)) {
          const evidence = sameMarker(goal, confirmed) ? 'application' : await confirmMarker(goal);
          check();
          checkpoint?.verified();
          return finish('verified', { evidence });
        }
        // A missing goal or alternative cannot be inferred from a partial
        // list. The caller can inspect a narrower scope before continuing.
        if (state.truncated) return finish('blocked', { stopReason: 'OBSERVATION_INCOMPLETE' });
        const awaiting = checkpoint?.awaiting;
        if (awaiting) {
          const expected = ruleFor(policy, awaiting).expect ?? goal;
          if (!observed(state, expected)) {
            pendingVerification = expected;
            return finish('unverified', { verificationError: 'VERIFICATION_REQUIRED' });
          }
          checkpoint.stepVerified(awaiting);
        }
        allowMutation();
        if (steps >= policy.budgets.steps || checkpoint?.budget.attempts >= policy.budgets.steps)
          return finish('budget_exhausted');
        const eligible = candidates(state, (id) => local.has(id) || checkpoint?.used(id));
        const choice = await plan('agent', instruction, state, eligible, options);
        if (!choice) return finish('blocked');
        const rule = choice.rule;
        const expect = rule.expect ?? (rule.mode === 'click' ? goal : undefined);
        const receipt = await dispatch(
          choice,
          { expect, timeoutMs: options.timeoutMs },
          checkpoint,
        );
        if (receipt.status === 'refused') return finish('refused');
        if (receipt.performed) local.add(rule.id);
        if (receipt.status === 'unverified')
          return finish('unverified', { verificationError: receipt.verificationError });
        if (receipt.verified && expect?.role === goal.role && expect.name === goal.name) {
          checkpoint?.verified();
          return finish('verified', { evidence: receipt.evidence ?? 'observation' });
        }
        if (receipt.status === 'verified') checkpoint?.stepVerified(rule.id);
      }
    } catch (e) {
      if (e?.details?.mayHaveExecuted) return finish('unknown');
      if (['RECEIPT_REQUIRED', 'RECEIPT_CONFLICT'].includes(e?.details?.code))
        return finish('unverified', { verificationError: e.details.code });
      if (e?.details?.code === 'BUDGET_EXHAUSTED' || terminal === 'BUDGET_EXHAUSTED')
        return finish('budget_exhausted');
      if (local.size) return finish('blocked', { stopReason: safeError(e).code });
      throw e;
    } finally {
      clearTimeout(deadlineTimer);
      activeCheckpoint = undefined;
      objectiveDeadline = undefined;
      try {
        checkpoint?.close();
      } catch {
        checkpointFailure('checkpoint.close.failed');
      }
    }
  }
  async function visit(url, first) {
    proposals.clear();
    if (first && opened) throw denied('SESSION_ALREADY_OPEN');
    if (!first) requireOpen();
    if (!policy.urls.includes(url)) throw denied();
    allowMutation();
    charge();
    try {
      await (first ? backend.open(url, ctx) : backend.navigate(url, ctx));
      acknowledgements++;
      opened = true;
      navigationOperation = operations;
      history.clear();
    } catch (error) {
      if (refusedMutation(error)) throw error;
      uncertain = true;
      throw safeError(error, { unknown: true });
    }
    return { status: 'navigated' };
  }
  const methods = {
    open: (url = policy.urls[0]) => visit(url, true),
    navigate: (url) => visit(url, false),
    scroll,
    inspect: async ({ since, roles } = {}) => {
      const scope = observationRoles(policy, roles);
      return history.inspect(await read(scope), { since, roles: scope });
    },
    screenshot: async () => {
      if (!policy.pixels) throw denied();
      const { data } = await capture();
      if (!data) throw denied('OBSERVATION_INVALID');
      return { mimeType: 'image/png', data };
    },
    waitFor: async (expected, timeoutMs) =>
      !!(await waitForEvidence(condition(policy, expected), timeoutMs)),
    observe: async (instruction, options = {}) => {
      proposals.clear();
      if (instruction !== undefined) instructionText(instruction);
      const parsed = observeOptions.safeParse(options);
      if (!parsed.success) throw denied('INVALID_REQUEST');
      const request = parsed.data;
      const rules = request.actionIds?.map((id) => ruleFor(policy, id)) ?? policy.actions;
      requireOpen();
      if (!choiceRoles.length) return [];
      const matches =
        instruction === undefined ? [] : policy.actions.filter((rule) => exact(instruction, rule));
      if (matches.length > 1 || (matches.length && !rules.includes(matches[0]))) return [];
      // Omitting a competing rule must never turn two possible values for
      // one control into an inferred input. Such controls need execute(id).
      const selected = request.actionIds
        ? rules.filter(
            (rule) =>
              !policy.actions.some(
                (other) => other !== rule && other.role === rule.role && other.name === rule.name,
              ),
          )
        : rules;
      if (!selected.length) return [];
      const state = await read(
        matches.length ? actionRoles(matches[0], matches[0].expect) : rolesForActions(selected),
      );
      if (state.truncated && (request.actionIds || (instruction !== undefined && !matches.length)))
        throw denied('OBSERVATION_INCOMPLETE');
      const choices = candidates(state, undefined, selected);
      if (instruction === undefined) return choices.map(proposal);
      const candidate = await plan('observe', instruction, state, choices, request);
      return candidate ? [proposal(candidate)] : [];
    },
    collect: async (fields) => {
      const selected = validateFields(fields);
      if (selected.some((f) => !policy.readRoles.includes(f.role))) throw denied();
      const roles = [...new Set(selected.map((field) => field.role))];
      return collectionResult(await read(roles), selected, policy.origin);
    },
    collectRecords: async (fields) => {
      if (!policy.records) throw denied();
      let selected;
      try {
        selected = validateRecordFields(fields);
      } catch {
        throw denied('INVALID_REQUEST');
      }
      if (selected.some((field) => !policy.readRoles.includes(field.role))) throw denied();
      const roles = [...new Set(selected.map((field) => field.role))];
      const state = await read(roles, policy.records);
      return recordResult(state, selected, policy.origin, policy.records);
    },
    extract: async (instruction, schema, options = {}) => {
      instructionText(instruction);
      options = reasoning.extractionOptions(options);
      const extraction = compileExtraction(schema);
      return reasoning.run({
        task: 'extract',
        instruction,
        state: await read(reasoning.readRoles(options)),
        options,
        extraction,
      });
    },
    handoff: async () => {
      if (!backend.handoff) throw denied();
      requireOpen();
      charge();
      history.clear();
      cache.clear();
      proposals.clear();
      const result = await backend.handoff(ctx);
      if (result?.state !== 'human') throw denied('HANDOFF_FAILED');
      // A confirmed control transfer remains useful after authority ends.
      // Retain only its fixed metadata, as for other acknowledged effects.
      acknowledgements++;
      return { state: 'human' };
    },
    waitForHandback: async () => {
      proposals.clear();
      if (!backend.waitForHandback) throw denied();
      requireOpen();
      charge();
      return backend.waitForHandback(ctx);
    },
    execute,
    act,
    agent,
  };
  function close(reason = 'SESSION_CLOSED') {
    if (closePromise) return closePromise;
    terminal = reason;
    clearTimeout(expiry);
    parent?.removeEventListener('abort', abort);
    history.clear();
    cache.clear();
    proposals.clear();
    closePromise = Promise.resolve()
      .then(() => backend.close())
      .then(
        () => emit('session.cleanup.complete'),
        (error) => {
          const failure = safeError(error);
          // Automatic cancellation has no awaiting caller. Signal the outcome
          // now and retain the same rejection for every later close or revoke.
          emit('session.cleanup.failed', { code: failure.code });
          throw failure;
        },
      );
    control.abort();
    if (reason !== 'SESSION_CLOSED' || busy) {
      try {
        backend.revoke?.();
      } catch {}
    }
    emit('session.closed', { code: reason });
    return closePromise;
  }
  const abort = () => {
    void close('OPERATION_CANCELLED').catch(() => {});
  };
  const expiry = setTimeout(
    () => {
      void close(Date.now() >= policy.expiresAt ? 'GRANT_REVOKED' : 'BUDGET_EXHAUSTED').catch(
        () => {},
      );
    },
    Math.min(policy.expiresAt - Date.now(), policy.budgets.ms),
  );
  expiry.unref();
  parent?.addEventListener('abort', abort, { once: true });
  if (parent?.aborted) abort();
  const api = {
    stats: () => ({
      sessionId,
      operations,
      steps,
      elapsedMs: elapsed(),
      unknown: uncertain,
      pendingVerification: !!pendingVerification,
      ...(backend.captureAdmission ? { captureAdmission: backend.captureAdmission() } : {}),
      ...totals,
      inference: reasoning.stats(),
    }),
    close: () => close(),
    revoke: () => close('GRANT_REVOKED'),
    [Symbol.asyncDispose]: () => close(),
  };
  for (const [operation, fn] of Object.entries(methods)) {
    api[operation] = async (...args) => {
      if (busy) throw safeError(denied('SESSION_BUSY'));
      busy = true;
      const began = elapsed();
      const prior = acknowledgements;
      try {
        check();
        emit('operation.start', { operation });
        check();
        const result = await fn(...args);
        // Only metadata-only receipts survive a late cancellation. Always
        // withhold page data, images and proposed actions after revocation.
        const receipt =
          acknowledgements > prior ||
          (operation === 'agent' && ['unknown', 'budget_exhausted'].includes(result.status));
        if (!receipt) check();
        emit('operation.end', { operation, ms: elapsed() - began });
        if (!receipt) check();
        if (operation === 'execute' && result.returned) {
          // An event handler can withdraw the session even after verification.
          // Keep the acknowledgement and withhold every page field together.
          try {
            check();
          } catch {
            delete result.returned;
            result.returnError = 'ACCESS_ENDED';
          }
        }
        return result;
      } catch (error) {
        const failure = safeError(error, { cancelled: terminal === 'OPERATION_CANCELLED' });
        if (
          ['CAPABILITY_DENIED', 'APPROVAL_DENIED', 'GRANT_REVOKED', 'MODEL_DENIED'].includes(
            failure.code,
          )
        )
          totals.denials++;
        emit('operation.failed', { operation, ms: elapsed() - began, code: failure.code });
        throw failure;
      } finally {
        busy = false;
      }
    };
  }
  return Object.freeze(api);
}
