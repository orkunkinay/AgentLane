// Browser entry points retain the private-container guard. Pure plan helpers
// can be inspected by unit tests without opening a browser or display.
import assert from 'node:assert/strict';
import { assertPrivateDisplay } from './guard.mjs';

export const scopedRounds = 20;
export function scopedValues(rounds = scopedRounds) {
  assert.equal(rounds, scopedRounds, 'The scoped attention workload requires twenty rounds');
  return Array.from({ length: rounds }, (_, round) => `agent-1-round-${round}`);
}
export function scopedPlan(origin, rounds = scopedRounds) {
  const values = scopedValues(rounds);
  const url = new URL(origin);
  assert.equal(url.origin, origin);
  assert.equal(url.protocol, 'http:');
  assert.equal(url.hostname, '127.0.0.1');
  return {
    values,
    policy: {
      tenant: 'attention-fixture',
      user: 'synthetic-human',
      agent: 'scoped-owner',
      objective: 'record-samples',
      origin,
      urls: [origin + '/scoped'],
      readRoles: ['textbox', 'button', 'status'],
      models: [],
      pixels: false,
      expiresAt: Date.now() + 240000,
      budgets: { ms: 180000, operations: 1500, steps: rounds * 2 },
      actions: [
        ...values.map((value, round) => ({
          id: 'fill-' + round,
          mode: 'fill',
          role: 'textbox',
          name: 'Sample value',
          value,
          approval: 'routine',
          limit: 1,
        })),
        {
          id: 'record',
          mode: 'click',
          role: 'button',
          name: 'Record sample',
          approval: 'routine',
          limit: rounds,
        },
      ],
    },
  };
}
export function scopedPage() {
  return `<!doctype html><title>Private scoped agent fixture</title>
    <input aria-label="Sample value" style="position:absolute;left:40px;top:60px;width:240px;height:40px">
    <button type="button" style="position:absolute;left:40px;top:140px;width:180px;height:40px">Record sample</button>
    <p role="status" style="position:absolute;left:40px;top:210px">Ready</p><script>
    const input=document.querySelector('input'),button=document.querySelector('button'),status=document.querySelector('[role=status]');
    input.addEventListener('input',()=>{status.textContent='Prepared '+input.value});
    button.onclick=async()=>{
      button.disabled=true;
      try{
        const response=await fetch('/scoped-submit',{method:'POST',body:input.value});
        if(!response.ok)throw Error('Synthetic recording refused');
        const recorded=await response.text();
        input.value='';status.textContent='Recorded '+recorded;
      }catch{status.textContent='Fixture error';}
      finally{button.disabled=false;}
    };</script>`;
}
export async function createScopedOwner(rig, origin, rounds = scopedRounds) {
  assertPrivateDisplay();
  assert.equal(process.env.AGENTLANE_ATTENTION_SCOPED, '1');
  assert.equal(origin, rig.origin);
  const plan = scopedPlan(origin, rounds);
  process.env.AGENTLANE_STATE_DIR = rig.bridgeState;
  const { stateDir } = await import('../../src/paths.js');
  assert.equal(stateDir, rig.bridgeState, 'Scoped attention must use only its private bridge');
  const popup = rig.human2;
  await popup.goto(new URL('setup.html', rig.worker.url()).href);
  await popup.locator('#origins').fill(origin);
  await popup.locator('#consent').check();
  await popup.locator('#sdk-access > summary').click();
  await popup.locator('#semantic-consent').check();
  await popup.locator('#prepare').click();
  await popup.locator('#access-consent').waitFor({ state: 'hidden' });
  const { connectChrome, chromeEnvironment } = await import('../../src/platform/index.js');
  const environment = await chromeEnvironment();
  const controller = new AbortController();
  let session,
    ran = false;
  const metadata = {
    interface: 'scoped-sdk',
    rounds,
    fills: 0,
    clicks: 0,
    markerChecks: 0,
    models: 0,
    pixelGrant: false,
    events: {},
  };
  try {
    session = await connectChrome({
      environment,
      policy: plan.policy,
      signal: controller.signal,
      onEvent: (event) => {
        metadata.events[event.event] = (metadata.events[event.event] ?? 0) + 1;
        if (event.code && ['action.unverified', 'operation.failed'].includes(event.event))
          metadata.failure = { event: event.event, code: event.code };
      },
    });
    await session.open();
    return {
      metadata,
      async run() {
        assertPrivateDisplay();
        assert.equal(ran, false, 'The scoped workload cannot be replayed');
        ran = true;
        for (const [round, value] of plan.values.entries()) {
          metadata.phase = 'fill';
          const prepared = { role: 'status', name: 'Prepared ' + value };
          const filled = await session.execute('fill-' + round, {
            expect: prepared,
            timeoutMs: 3000,
          });
          assert.equal(filled.status, 'verified');
          assert.equal(filled.performed, true);
          metadata.fills++;
          metadata.phase = 'check-fill';
          assert.equal(await session.waitFor(prepared, 0), true);
          metadata.markerChecks++;
          const recorded = { role: 'status', name: 'Recorded ' + value };
          metadata.phase = 'click';
          const clicked = await session.execute('record', { expect: recorded, timeoutMs: 3000 });
          assert.equal(clicked.status, 'verified');
          assert.equal(clicked.performed, true);
          metadata.clicks++;
          metadata.phase = 'check-click';
          assert.equal(await session.waitFor(recorded, 0), true);
          metadata.markerChecks++;
        }
        metadata.phase = 'complete';
        return metadata;
      },
      async close() {
        metadata.captureAdmission = session.stats().captureAdmission;
        controller.abort();
        await session.close();
      },
    };
  } catch (error) {
    controller.abort();
    await session?.close();
    throw error;
  }
}
