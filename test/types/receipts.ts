import type { ActionRule, ReceiptRequest, ReceiptVerifier } from '../../src/platform/index.js';
const base = {
  id: 'save',
  role: 'button',
  mode: 'click',
  name: 'Save',
  receipt: 'intent-1',
} as const;
const rule: ActionRule = { ...base, expect: { role: 'status', name: 'Saved' } };
const verifier: ReceiptVerifier = async ({ id, key, phase }, signal) => {
  signal.throwIfAborted();
  return { id, key, state: phase === 'before' ? 'absent' : 'pending' };
};
void verifier;
// @ts-expect-error A protected action cannot be designated routine.
const automatic: ActionRule = { ...rule, approval: 'routine' };
// @ts-expect-error A protected action requires a completion marker.
const incomplete: ActionRule = base;
// @ts-expect-error Receipt keys represent one application operation.
const repeated: ActionRule = { ...rule, limit: 2 };
// @ts-expect-error An unbound boolean cannot clear a hold.
const unsupported: ReceiptVerifier = () => true;
declare const request: ReceiptRequest;
// @ts-expect-error Page content is not part of the verification challenge.
void request.target;
