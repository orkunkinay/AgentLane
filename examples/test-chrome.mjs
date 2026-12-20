// Run each example in its own Node process. Only this disposable profile
// accepts synthetic consent. Real settings belong to the browser owner.
import { createServer } from 'node:http';
import { chromeEnvironment } from 'agentlane/platform';
import { createRig } from '../experiments/benchmark/rig.mjs';

export async function withTestChrome(page, work, record) {
  const server = createServer((req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (req.method === 'POST' && record) {
      record(req.url);
      return res.writeHead(204).end();
    }
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    if (req.url !== '/agent') return res.end('<title>Synthetic work</title><input value="Draft">');
    res.end(page);
  });
  let rig;
  try {
    await new Promise((resolve, reject) =>
      server.once('error', reject).listen(0, '127.0.0.1', resolve),
    );
    const origin = 'http://127.0.0.1:' + server.address().port;
    rig = await createRig(origin, { backend: 'agentlane', skipOpen: true, timeout: 15000 });
    process.env.AGENTLANE_STATE_DIR = rig.bridgeState;
    // Refuse to connect if another import already selected a different bridge.
    const { stateDir } = await import('../src/paths.js');
    if (stateDir !== rig.bridgeState) throw Error('Test bridge unavailable');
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
    await work({ environment, origin, human: rig.human });
  } finally {
    try {
      await rig?.close();
    } finally {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
  }
}
