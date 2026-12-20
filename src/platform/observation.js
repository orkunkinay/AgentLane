import { createHash, randomUUID } from 'node:crypto';
import { denied, targetSchema, conditionSchema } from './policy.js';

export function fingerprint(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('base64url');
}
export function condition(policy, input) {
  const parsed = conditionSchema.safeParse(input);
  if (!parsed.success || !policy.readRoles.includes(parsed.data.role))
    throw denied('INVALID_CONDITION');
  return Object.freeze(parsed.data);
}
export function matching(state, item) {
  return state.items.filter(
    (candidate) => candidate.role === item.role && candidate.name === item.name,
  );
}
export function observed(state, expected) {
  return !!expected && matching(state, expected).length > 0;
}
export function observationRoles(policy, roles = policy.readRoles) {
  if (!Array.isArray(roles) || !roles.length || roles.length > policy.readRoles.length)
    throw denied('INVALID_OBSERVATION_SCOPE');
  const copy = [...roles];
  if (copy.some((role) => !policy.readRoles.includes(role)) || new Set(copy).size !== copy.length)
    throw denied('INVALID_OBSERVATION_SCOPE');
  return Object.freeze(copy);
}
export function resolve(state, rule) {
  if (rule.when && !observed(state, rule.when)) return;
  if (observed(state, rule.expect)) return;
  const candidates = matching(state, rule);
  if (candidates.length === 1 && candidates[0].enabled) return candidates[0];
}
export function validateObservation(raw, policy) {
  if (
    !raw ||
    raw.origin !== policy.origin ||
    typeof raw.revision !== 'string' ||
    raw.revision.length < 1 ||
    raw.revision.length > 160 ||
    typeof raw.truncated !== 'boolean' ||
    !Array.isArray(raw.items) ||
    raw.items.length > 96
  )
    throw denied('OBSERVATION_INVALID');
  const refs = new Set();
  const items = [];
  for (const value of raw.items) {
    const item = targetSchema.safeParse(value);
    if (!item.success || refs.has(item.data.ref)) throw denied('OBSERVATION_INVALID');
    refs.add(item.data.ref);
    if (policy.readRoles.includes(item.data.role)) items.push(Object.freeze(item.data));
  }
  return Object.freeze({
    origin: policy.origin,
    revision: raw.revision,
    truncated: raw.truncated,
    items: Object.freeze(items),
  });
}

// Cursors are session-local. Store fingerprints and opaque references only, never
// labels, typed text or pixels. A missing cursor or a changed surface yields a
// complete bounded observation. Consumers must explicitly opt into deltas.
export function observationHistory(policy) {
  const history = new Map();
  return {
    clear: () => history.clear(),
    inspect(state, { since, roles = policy.readRoles } = {}) {
      roles = observationRoles(policy, roles);
      const items = state.items.filter((item) => roles.includes(item.role));
      const cursor = randomUUID();
      const scope = fingerprint([state.revision, [...roles].sort()]);
      const previous = history.get(since);
      const hashes = new Map(items.map((item) => [item.ref, fingerprint(item)]));
      history.set(cursor, { hashes, scope });
      if (history.size > 16) history.delete(history.keys().next().value);
      const base = { cursor, truncated: state.truncated };
      if (previous?.scope !== scope) return { ...base, kind: 'snapshot', items };
      const removed = [...previous.hashes.keys()].filter((ref) => !hashes.has(ref));
      const changed = items.filter(
        (item) => hashes.get(item.ref) !== previous.hashes.get(item.ref),
      );
      const order = [...hashes.keys()];
      const unchangedOrder =
        order.length === previous.hashes.size &&
        [...previous.hashes.keys()].every((ref, i) => order[i] === ref);
      return {
        ...base,
        kind: 'delta',
        items: changed,
        removed,
        ...(unchangedOrder ? {} : { order }),
      };
    },
  };
}
