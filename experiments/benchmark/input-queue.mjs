import { CoordinationError } from '../../extension/errors.js';

const capacity = 8;
const maximumWaitMs = 500;
const sharedRefill = (error) => {
  const { code, mayHaveExecuted, retrySafe, resource } = error?.details ?? {};
  const ms = resource?.retryAfterMs;
  return code === 'RESOURCE_BUSY' &&
    mayHaveExecuted === false &&
    retrySafe === true &&
    resource?.scope === 'shared' &&
    Number.isInteger(ms) &&
    ms > 0
    ? ms
    : null;
};

export function inputQueue({
  paused,
  pauseGeneration = () => null,
  record,
  clock = () => performance.now(),
  schedule = setTimeout,
  unschedule = clearTimeout,
}) {
  const pending = new Map();
  let timer;

  function arm() {
    unschedule(timer);
    timer = undefined;
    const now = clock();
    const [next] = pending.values();
    if (!next) return;
    timer = schedule(drain, Math.max(0, Math.ceil(Math.min(next.readyAt, next.deadline) - now)));
    timer?.unref?.();
  }

  function discard(owner, event, error) {
    const entry = pending.get(owner);
    if (!entry) return;
    pending.delete(owner);
    record(event);
    if (error) entry.reject(error);
  }

  function pause() {
    for (const owner of pending.keys())
      discard(
        owner,
        'inputPaused',
        new CoordinationError(
          'OPERATION_CANCELLED',
          'Input cancelled before dispatch by emergency pause.',
        ),
      );
    arm();
  }

  function drain() {
    if (paused()) return pause();
    for (const [owner, entry] of pending) {
      const now = clock();
      if (entry.generation !== pauseGeneration()) {
        discard(
          owner,
          'inputPauseGeneration',
          new CoordinationError(
            'OPERATION_CANCELLED',
            'Input cancelled before dispatch by a newer emergency pause.',
          ),
        );
        continue;
      }
      if (now >= entry.deadline) {
        discard(owner, 'inputExpired', entry.error);
        continue;
      }
      if (now < entry.readyAt) break;
      try {
        entry.dispatch();
        discard(owner, 'inputAdmitted');
      } catch (error) {
        const ms = sharedRefill(error);
        if (!ms) {
          discard(owner, 'inputRefused', error);
          continue;
        }
        entry.error = error;
        entry.readyAt = clock() + ms;
        break;
      }
    }
    arm();
  }

  return {
    add(owner, { dispatch, reject, error, session, frame }) {
      const ms = sharedRefill(error);
      if (!ms || ms >= maximumWaitMs || pending.size >= capacity || pending.has(owner))
        return false;
      const now = clock();
      pending.set(owner, {
        dispatch,
        reject,
        error,
        session,
        frame,
        generation: pauseGeneration(),
        deadline: now + maximumWaitMs,
        readyAt: now + ms,
      });
      record('inputQueued');
      arm();
      return true;
    },
    pause,
    syncPause: drain,
    disconnect(owner) {
      discard(owner, 'inputDisconnected');
      arm();
    },
    invalidate(session, frame) {
      for (const [owner, entry] of pending)
        if (entry.session === session && entry.frame === frame)
          discard(
            owner,
            'inputStale',
            new CoordinationError(
              'OBSERVATION_REQUIRED',
              'Screenshot invalidated before dispatch.',
            ),
          );
      arm();
    },
  };
}
