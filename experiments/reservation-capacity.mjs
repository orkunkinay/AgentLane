import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { AttentionFirewall } from '../src/attention-firewall.js';
import { frameReservations } from './benchmark/frame-reservations.mjs';
import { reservationOverlay } from './benchmark/reservation-overlay.mjs';

const root = await reservationOverlay(process.cwd(), { selective: true });
try {
  const { AttentionFirewall: ReservationFirewall } = await import(
    pathToFileURL(join(root, 'src/attention-firewall.js')).href
  );
  const runs = ['ordinary', 'uncapped', 'capped'].map((treatment) => {
    let now = 0;
    const options = {
      directory: root,
      clock: () => now,
      free: () => Infinity,
      policy: () => ({ mode: 'conserve', unitsPerSecond: 12, allowExpensive: true }),
    };
    const writers = Array.from({ length: 16 }, () => ({}));
    const reader = {};
    const ordinary = treatment === 'ordinary';
    const firewall = new (ordinary ? AttentionFirewall : ReservationFirewall)('browser', options);
    const reservations = ordinary
      ? null
      : frameReservations(firewall, undefined, {
          selective: true,
          maxHeldCredits: treatment === 'capped' ? 12 : Infinity,
        });
    if (reservations) firewall.hasReservation = reservations.has;
    const admit = (owner, args) => {
      if (reservations) reservations.admit({ op: 'screenshot', args }, owner, owner, true);
      else firewall.require('screenshot', { owner, competing: true });
    };
    try {
      // Model a burst of valid captures with their browser acknowledgements still pending.
      for (const writer of writers) admit(writer, { benchmarkReserveInput: true });
      const beforeReader = firewall.budget;
      const held = firewall.heldCredits ?? 0;
      try {
        admit(reader);
      } catch (error) {
        assert.equal(error.details?.code, 'RESOURCE_BUSY');
        assert.equal(error.details.resource?.scope, 'shared');
        assert.equal(error.details.mayHaveExecuted, false);
        now = error.details.resource.retryAfterMs;
        assert(now > 0 && now < 1000);
        admit(reader);
      }
      return { treatment, captureRequests: writers.length, beforeReader, held, readerWaitMs: now };
    } finally {
      for (const writer of writers) reservations?.disconnect(writer);
    }
  });
  assert.deepEqual(
    runs.map(({ held, readerWaitMs }) => [held, readerWaitMs]),
    [
      [0, 0],
      [16, 167],
      [12, 0],
    ],
  );
  console.log(JSON.stringify(runs, null, 2));
} finally {
  await rm(root, { recursive: true, force: true });
}
