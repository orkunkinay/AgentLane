// Hold one write before or after Chrome applies it. Exercise two real
// native clients and count the actual requests at a loopback server.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createRig } from './benchmark/rig.mjs';

const mode = process.argv[2];
if (
  !['--install', '--release', '--pending-install', '--pending-release'].includes(mode) ||
  process.argv.length !== 3
)
  throw Error(
    'Usage: node experiments/browser-rule-reply.mjs --install|--release|--pending-install|--pending-release',
  );
const release = mode.endsWith('release');
const pending = mode.startsWith('--pending-');
let visits = 0,
  peerVisits = 0;
const server = createServer((req, res) => {
  if (req.url === '/agent') visits++;
  if (req.url === '/peer') peerVisits++;
  res.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' });
  res.end('<title>Local</title><input aria-label="Draft">');
});
let rig, client;
try {
  await new Promise((resolve, reject) =>
    server.once('error', reject).listen(0, '127.0.0.1', resolve),
  );
  const origin = 'http://127.0.0.1:' + server.address().port;
  rig = await createRig(origin, { backend: 'agentlane', skipOpen: true, timeout: 20000 });
  process.env.AGENTLANE_STATE_DIR = rig.bridgeState;
  const { BrowserClient } = await import('../src/client.js');
  client = new BrowserClient({ ephemeral: true });
  const { worker } = rig;
  const url = origin + '/agent';
  let draft;
  if (release) {
    await client.call('open', { url });
    draft = await rig.ready();
    await draft.locator('input').fill('preserved draft');
    await worker.evaluate(async () => {
      const lane = globalThis.benchLane;
      const [session] = lane.sessions.keys();
      await lane.pause(session);
    });
  }
  await worker.evaluate(
    ({ pending, release }) => {
      const lane = globalThis.benchLane;
      const api = lane.api.declarativeNetRequest;
      const update = api.updateSessionRules.bind(api);
      const start = Promise.withResolvers();
      const late = Promise.withResolvers();
      const done = Promise.withResolvers();
      let writes = 0;
      globalThis.started = start.promise;
      globalThis.finish = () => {
        late.resolve();
        return done.promise;
      };
      api.updateSessionRules = async (changes) => {
        if (++writes > 1) return update(changes);
        if (release !== Boolean(changes.removeRuleIds)) throw Error('Unexpected first change');
        const [owner] = lane.sessions.values();
        const { session, tabId } = owner;
        const ids = changes.removeRuleIds ?? changes.addRules.map((rule) => rule.id);
        globalThis.releaseOriginal = async () => {
          if (lane.sessions.get(session)?.control === 'AGENT_CONTROL') await lane.pause(session);
          return lane.release(session);
        };
        globalThis.evidence = async () => {
          const rules = await api.getSessionRules();
          const live = await chrome.tabs.get(tabId).catch(() => null);
          const other = [...lane.sessions.values()].find((s) => s.tabId !== tabId);
          return {
            writes,
            held: Boolean(lane.sessions.get(session)?.releaseOnly),
            originalPresent: live?.windowId === lane.windowId,
            originalOwned: lane.sessions.has(session),
            originalRules: rules.filter((rule) => rule.condition.tabIds?.includes(tabId)).length,
            peerGuarded: Boolean(other && lane.safety.hasDocumentPolicy(other.tabId, rules)),
            reused: Boolean(
              other &&
              rules.some(
                (rule) => rule.condition.tabIds?.includes(other.tabId) && ids.includes(rule.id),
              ),
            ),
          };
        };
        if (!pending) await update(changes);
        start.resolve();
        await late.promise;
        try {
          if (pending) await update(changes);
          done.resolve();
        } catch (error) {
          done.reject(error);
          throw error;
        }
      };
    },
    { pending, release },
  );
  const slow = release
    ? worker.evaluate(async () => {
        const lane = globalThis.benchLane;
        const [session] = lane.sessions.keys();
        try {
          return await lane.release(session);
        } catch (error) {
          return { retryRelease: /Retry releasing/.test(error.message) };
        }
      })
    : client.call('open', { url }).then(
        ({ opened }) => ({ opened }),
        ({ details }) => ({
          code: details?.code,
          human: details?.humanActionRequired,
          dispatched: details?.mayHaveExecuted,
          retry: details?.retrySafe,
        }),
      );
  await Promise.race([
    worker.evaluate(() => globalThis.started),
    slow.then(() => assert.fail('Rule write never started')),
  ]);
  const start = performance.now();
  const peer = await rig.call('open', { url: origin + '/peer' }).then(
    ({ opened }) => ({ opened }),
    (error) => ({ opened: false, error: error.name }),
  );
  const waitMs = Math.round(performance.now() - start);
  if (peer.opened && pending) {
    const first = await slow;
    if (release) assert.deepEqual(first, { retryRelease: true });
    else
      assert.deepEqual(first, {
        code: 'BROWSER_RULE_UPDATE_TIMEOUT',
        human: true,
        dispatched: false,
        retry: false,
      });
    const blocked = await worker.evaluate(async () => {
      try {
        await globalThis.releaseOriginal();
        return false;
      } catch (error) {
        return /Retry releasing/.test(error.message);
      }
    });
    assert(blocked, 'Release must wait for evidence of the first change');
    const proof = await worker.evaluate(() => globalThis.evidence());
    assert(proof.held && proof.originalPresent && proof.peerGuarded);
    assert.equal(proof.writes, 2);
    assert.equal(proof.originalRules, release ? 3 : 0);
    assert(!proof.reused);
  }
  await worker.evaluate(() => globalThis.finish());
  const outcome = await slow;
  console.log(JSON.stringify({ mode, peer, waitMs, outcome }));
  assert(peer.opened, 'An independent client could not open while the reply was missing');
  if (!pending) assert.deepEqual(outcome, release ? { released: true } : { opened: true });
  if (!release || pending)
    assert((await worker.evaluate(() => globalThis.releaseOriginal())).released);
  const receipt = await worker.evaluate(() => globalThis.evidence());
  assert.deepEqual(receipt, {
    writes: release ? 2 : 3,
    held: false,
    originalPresent: true,
    originalOwned: false,
    originalRules: 0,
    peerGuarded: true,
    reused: false,
  });
  if (release) assert.equal(await draft.locator('input').inputValue(), 'preserved draft');
  assert((await rig.call('screenshot')).frame);
  assert((await rig.call('close')).closed);
  assert.equal(visits, pending && !release ? 0 : 1);
  assert.equal(peerVisits, 1);
  console.log(JSON.stringify({ ...receipt, visits, peerVisits }));
} finally {
  await client?.close();
  await rig?.close();
  server.closeAllConnections();
  server.close();
}
