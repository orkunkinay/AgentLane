import type { ChildProcess } from 'node:child_process';
import type { BrowserSession } from 'agentlane/platform';
import { createPort, type PortTemplate } from 'agentlane/port';

function attach(child: ChildProcess, session: BrowserSession) {
  const port = createPort({
    session,
    child,
    capabilities: {
      start: { method: 'open', uses: 1 },
      details: { method: 'execute', uses: 1, input: { id: 'details' } },
      read: {
        method: 'collect',
        uses: 1,
        input: {
          fields: [{ name: 'venue', type: 'string', role: 'text', prefix: 'Venue' }],
        },
      },
    },
    limits: { requests: 4 },
  });
  void port.closed.then((report) => {
    report.mayHaveExecuted satisfies boolean;
    report.cleanupComplete satisfies boolean;
    // @ts-expect-error No request or page content crosses in diagnostic reports.
    report.result;
  });
  // @ts-expect-error Only named templates in the bounded vocabulary are supported.
  const image: PortTemplate = { method: 'screenshot', uses: 1 };
  // @ts-expect-error The parent must bind the ID for execute.
  const unbound: PortTemplate = { method: 'execute', uses: 1 };
  const edited: PortTemplate = {
    method: 'execute',
    uses: 1,
    // @ts-expect-error Action inputs cannot include typed content.
    input: { id: 'details', value: 'changed' },
  };
  return port;
}
void attach;
