// Only the operator can configure this read-only application channel. It
// receives identities from the grant, never text, parameters or URLs from a
// page observation or model. Application-side idempotency remains essential.
import { randomUUID } from 'node:crypto';
import { guarded } from './inference.js';
import { denied } from './policy.js';

export function requireVerifier(policy, verifyReceipt) {
  if (typeof verifyReceipt === 'function') return;
  if (policy.actions.some((rule) => rule.receipt)) throw denied('RECEIPT_REQUIRED');
  if (verifyReceipt !== undefined) throw denied('INVALID_REQUEST');
}

export const sameMarker = (left, right) =>
  !!left && !!right && left.role === right.role && left.name === right.name;

function confirmed(answer, request) {
  if (
    !answer ||
    typeof answer !== 'object' ||
    ![null, Object.prototype].includes(Object.getPrototypeOf(answer))
  )
    return false;
  const fields = Object.getOwnPropertyDescriptors(answer);
  if (Reflect.ownKeys(fields).length !== 3) return false;
  return ['id', 'key', 'state'].every(
    (key) =>
      Object.hasOwn(fields, key) &&
      Object.hasOwn(fields[key], 'value') &&
      fields[key].value ===
        (key === 'state' ? (request.phase === 'before' ? 'absent' : 'committed') : request[key]),
  );
}

export function applicationReceipts({
  policy,
  verifyReceipt,
  check,
  charge,
  signal,
  emit,
  remaining,
}) {
  requireVerifier(policy, verifyReceipt);
  const { tenant, user, agent, objective, origin } = policy;
  const protectedRules = policy.actions.filter((rule) => rule.receipt);
  const forMarker = (expected) => protectedRules.find((rule) => sameMarker(rule.expect, expected));

  async function requireState(rule, phase) {
    charge();
    const ms = Math.min(2500, Math.floor(remaining()));
    if (ms <= 0) throw denied('BUDGET_EXHAUSTED');
    const deadline = performance.now() + ms;
    const request = Object.freeze({
      id: randomUUID(),
      key: rule.receipt,
      phase,
      actionId: rule.id,
      tenant,
      user,
      agent,
      objective,
      origin,
      expiresAt: Date.now() + ms,
    });
    const controller = new AbortController();
    const cancel = () => controller.abort();
    signal.addEventListener('abort', cancel, { once: true });
    const timer = setTimeout(cancel, ms);
    let accepted = false;
    try {
      const response = await guarded(
        Promise.resolve().then(() => {
          check();
          if (!controller.signal.aborted) return verifyReceipt(request, controller.signal);
        }),
        controller.signal,
      );
      accepted = confirmed(response, request) && !controller.signal.aborted;
    } catch {
      // A failed, timed-out or malformed answer proves neither absence nor
      // completion. Never propagate an application's error or its payload.
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', cancel);
      cancel();
    }
    check();
    const current = () => performance.now() < deadline && Date.now() < request.expiresAt;
    emit('receipt.checked', { phase, confirmed: accepted && current() });
    check();
    if (!accepted || !current()) throw denied('RECEIPT_REQUIRED');
  }
  return { forMarker, requireState };
}
