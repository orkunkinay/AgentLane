// Run with npm run example:platform. The setup interactions below are for a
// brand new fixture profile only. Real consent belongs to the browser owner.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { chromeEnvironment, connectChrome } from 'agentlane/platform';
import { createRig } from '../experiments/benchmark/rig.mjs';
import { eventPolicy, readEvent } from './event-details.mjs';

const server = createServer((req, res) => {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  if (req.url !== '/agent') return res.end('<title>Synthetic work</title><input value="Draft">');
  res.end(`<!doctype html><h1>Community concert</h1>
    <button>Show details</button><section hidden>
      <p>Venue North Hall</p><p>Ticket price 42</p><output role="status">Details ready</output>
    </section>
    <script>
    document.querySelector('button').onclick = () => {
      document.querySelector('section').hidden = false;
    };
    </script>`);
});
let rig;
try {
  await new Promise((resolve, reject) =>
    server.once('error', reject).listen(0, '127.0.0.1', resolve),
  );
  const origin = 'http://127.0.0.1:' + server.address().port;
  rig = await createRig(origin, { backend: 'agentlane', skipOpen: true, timeout: 15000 });
  process.env.AGENTLANE_STATE_DIR = rig.bridgeState;
  const setup = rig.human2;
  await setup.goto(new URL('setup.html', rig.worker.url()).href);
  await setup.locator('#origins').fill(origin);
  await setup.locator('#consent').check();
  await setup.locator('#sdk-access > summary').click();
  await setup.locator('#semantic-consent').check();
  await setup.locator('#prepare').click();
  await setup.locator('#access-consent').waitFor({ state: 'hidden' });

  // Real applications pin the operator-confirmed environment in private config.
  const environment = await chromeEnvironment();
  const session = await connectChrome({ environment, policy: eventPolicy(origin) });
  try {
    const listing = await readEvent(session);
    const { inference, steps, verified } = session.stats();
    assert.deepEqual(
      { ...listing },
      { title: 'Community concert', venue: 'North Hall', price: 42 },
    );
    assert.equal(steps, 1);
    assert.equal(verified, 1);
    assert.equal(inference.calls, 0);
    assert.equal(await rig.human.locator('input').inputValue(), 'Draft');
    // These results are synthetic. Keep private results out of production logs.
    console.log(JSON.stringify({ listing, verified, modelCalls: inference.calls }));
  } finally {
    await session.close();
  }
} finally {
  await rig?.close();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
}
