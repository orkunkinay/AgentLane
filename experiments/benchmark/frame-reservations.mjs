export const reservationLifetimeMs = 1500;
const captureDeadlineMs = 30000;
const inputs = new Set(['click', 'type', 'key', 'scroll']);

// This module is copied into the disposable broker. It reserves budget, never authority.
export function frameReservations(
  firewall,
  record = () => {},
  { selective = false, maxHeldCredits = Infinity } = {},
) {
  const held = new Map();

  function finish(owner, reason) {
    const entry = held.get(owner);
    if (!entry) return;
    clearTimeout(entry.timer);
    held.delete(owner);
    firewall.heldCredits--;
    if (reason !== 'used') {
      firewall.budget++;
      firewall.owners.get(owner).units++;
    }
    record(reason);
  }

  function pause() {
    for (const client of held.keys()) finish(client, 'paused');
  }

  function arm(owner, entry, duration, reason) {
    clearTimeout(entry.timer);
    entry.expiresAt = performance.now() + duration;
    entry.expiryReason = reason;
    entry.timer = setTimeout(() => finish(owner, reason), duration);
    entry.timer.unref();
  }

  return {
    pause,
    admit(message, owner, session, competing) {
      if (firewall.suspension()) pause();
      const now = performance.now();
      for (const [client, reservation] of held) {
        if (now >= reservation.expiresAt) finish(client, reservation.expiryReason);
      }
      const { op, args } = message;
      const entry = held.get(owner);
      const prepaid =
        inputs.has(op) && !args?.gesture && entry?.frame && entry.frame === args?.frame;
      if (!prepaid && !['status', 'structure'].includes(op)) finish(owner, 'replaced');
      const requested = op === 'screenshot' && (!selective || args?.benchmarkReserveInput === true);
      const reserve = requested && held.size < maxHeldCredits;
      firewall.require(op, {
        owner,
        competing,
        prepaid: Boolean(prepaid),
        extraCost: Number(reserve),
      });
      if (prepaid) finish(owner, 'used');
      if (reserve) {
        firewall.heldCredits++;
        const entry = { session };
        arm(owner, entry, captureDeadlineMs, 'captureTimedOut');
        held.set(owner, entry);
        record('reserved');
      } else if (requested) record('capacitySkipped');
    },
    screenshot(owner, frame) {
      const entry = held.get(owner);
      if (!entry) return false;
      if (performance.now() >= entry.expiresAt) {
        finish(owner, entry.expiryReason);
        return false;
      }
      if (!frame) {
        finish(owner, 'captureFailed');
        return false;
      }
      entry.frame = frame;
      arm(owner, entry, reservationLifetimeMs, 'expired');
      return true;
    },
    invalidate(session, frame) {
      for (const [owner, entry] of held) {
        if (entry.session === session && entry.frame === frame) finish(owner, 'invalidated');
      }
    },
    disconnect: (owner) => finish(owner, 'disconnected'),
    has: (owner) => held.has(owner),
  };
}
