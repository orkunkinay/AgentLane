const lifetimeMs = 1500;
const captureDeadlineMs = 30000;
const inputs = new Set(['click', 'type', 'key', 'scroll']);

// This module is copied into the disposable broker. It reserves budget, never authority.
export function frameReservations(firewall, record = () => {}) {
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

  return {
    pause,
    admit(message, owner, session, competing) {
      if (firewall.suspension()) pause();
      const { op, args } = message;
      const entry = held.get(owner);
      const prepaid =
        inputs.has(op) && !args?.gesture && entry?.frame && entry.frame === args?.frame;
      if (!prepaid && !['status', 'structure'].includes(op)) finish(owner, 'replaced');
      const reserve = op === 'screenshot';
      firewall.require(op, {
        owner,
        competing,
        prepaid: Boolean(prepaid),
        extraCost: Number(reserve),
      });
      if (prepaid) finish(owner, 'used');
      if (reserve) {
        firewall.heldCredits++;
        const timer = setTimeout(() => finish(owner, 'captureTimedOut'), captureDeadlineMs);
        timer.unref();
        held.set(owner, { session, timer });
        record('reserved');
      }
    },
    screenshot(owner, frame) {
      const entry = held.get(owner);
      if (!entry) return;
      if (!frame) return finish(owner, 'captureFailed');
      clearTimeout(entry.timer);
      entry.frame = frame;
      entry.timer = setTimeout(() => finish(owner, 'expired'), lifetimeMs);
      entry.timer.unref();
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
