// Run with npm run example:platform. No model or existing profile is used.
import assert from 'node:assert/strict';
import { connectChrome } from 'agentlane/platform';
import { eventPolicy, readEvent } from './event-details.mjs';
import { withTestChrome } from './test-chrome.mjs';

const page = `<!doctype html><h1>Community concert</h1>
    <button>Show details</button><section hidden>
      <p>Venue North Hall</p><p>Ticket price 42</p><output role="status">Details ready</output>
    </section>
    <script>
    document.querySelector('button').onclick = () => {
      document.querySelector('section').hidden = false;
    };
    </script>`;
await withTestChrome(page, async ({ environment, origin, human }) => {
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
    assert.equal(await human.locator('input').inputValue(), 'Draft');
    // These results are synthetic. Keep private results out of production logs.
    console.log(JSON.stringify({ listing, verified, modelCalls: inference.calls }));
  } finally {
    await session.close();
  }
});
