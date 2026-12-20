// Application code shared by a scoped Chrome session and an isolated worker.
// The trusted operator provisions the session and its grant before this runs.
export function eventPolicy(origin) {
  return {
    tenant: 'events',
    user: 'operator',
    agent: 'listing-reader',
    objective: 'event-details',
    origin,
    urls: [origin + '/agent'],
    readRoles: ['heading', 'button', 'text', 'status'],
    actions: [
      {
        id: 'details',
        mode: 'click',
        role: 'button',
        name: 'Show details',
        approval: 'routine',
        when: { role: 'heading', name: 'Community concert' },
        expect: { role: 'status', name: 'Details ready' },
      },
    ],
    budgets: { operations: 60, steps: 1, ms: 30000 },
    expiresAt: Date.now() + 30000,
  };
}

export async function readEvent(session) {
  await session.open();
  const ready = { role: 'status', name: 'Details ready' };
  const fields = [
    { name: 'title', role: 'heading', type: 'string' },
    { name: 'venue', role: 'text', prefix: 'Venue', type: 'string' },
    { name: 'price', role: 'text', prefix: 'Ticket price', type: 'number' },
  ];
  if (!(await session.waitFor({ role: 'heading', name: 'Community concert' }, 5000)))
    throw Error('The expected listing is unavailable.');
  if (await session.waitFor(ready, 0)) return session.collect(fields);

  const [proposal] = await session.observe('Click Show details');
  if (!proposal) throw Error('The listing control is unavailable.');
  const receipt = await session.execute(proposal, { timeoutMs: 3000, returning: fields });
  if (receipt.status === 'already_satisfied') return session.collect(fields);
  if (!receipt.returned)
    throw Error('Check the listing and action receipt. Do not repeat the click.');
  return receipt.returned;
}
