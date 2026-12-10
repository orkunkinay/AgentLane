import assert from 'node:assert/strict';
import { cp, readFile, symlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

// Instrument only the disposable fixture copy. Forward stage durations on the
// existing status response so the capture can correlate timings without IDs.
export async function createTimedRecoverySource(source, destination) {
  for (const name of ['extension', 'src', 'package.json'])
    await cp(join(source, name), join(destination, name), { recursive: true });
  await symlink(resolve(source, 'node_modules'), join(destination, 'node_modules'), 'dir');

  async function edit(name, edits) {
    const path = join(destination, name);
    let contents = await readFile(path, 'utf8');
    for (const [anchor, replacement] of edits) {
      assert.equal(
        contents.split(anchor).length,
        2,
        `Missing or duplicate timing anchor in ${name}`,
      );
      contents = contents.replace(anchor, replacement);
    }
    await writeFile(path, contents);
  }

  await edit('src/native-host.js', [
    [
      "decoder.on('data', (m) => {",
      "decoder.on('data', (m) => {\n  const receivedFromBrowser = performance.now();",
    ],
    [
      '  if (!p.socket.destroyed) p.socket.write',
      `  if (p.op === 'status' && m.result) {
    m.result.coordination.recoveryTiming = {
      admissionMs: p.forwarded - p.received,
      admissionJournalMs: p.journalMs,
      browserRoundTripMs: receivedFromBrowser - p.forwarded,
      browserWorkMs: m.browserWorkMs,
      policyMs: p.policyMs,
      receiptMs: performance.now() - receivedFromBrowser,
      brokerMs: performance.now() - p.received,
    };
  }
  if (!p.socket.destroyed) p.socket.write`,
    ],
    [
      "  socket.on('data', (chunk) => {",
      "  socket.on('data', (chunk) => {\n    const socketReceived = performance.now();",
    ],
    [
      '        const m = JSON.parse(line);',
      '        const received = performance.now();\n        const m = JSON.parse(line);',
    ],
    [
      '        const guarded = browserPauseRequired(m.op);',
      '        const policyStarted = performance.now();\n        const guarded = browserPauseRequired(m.op);',
    ],
    [
      '        let journaled = journalEnabled;',
      '        const policyMs = performance.now() - policyStarted;\n        let journaled = journalEnabled;',
    ],
    [
      '        if (journaled) {\n          try {',
      '        const journalStarted = performance.now();\n        if (journaled) {\n          try {',
    ],
    [
      '        id ??= randomUUID();',
      '        const journalMs = performance.now() - journalStarted;\n        id ??= randomUUID();',
    ],
    [
      '          journaled,\n        });',
      '          journaled, received, journalMs, policyMs,\n        });',
    ],
    [
      "          socket.write(JSON.stringify({ id: m.id, event: 'accepted', operationId: id }) + '\\n');",
      `          socket.write(JSON.stringify({
            id: m.id, event: 'accepted', operationId: id,
            ...(m.op === 'status' ? { clock: { brokerReceive: socketReceived, brokerSend: performance.now() } } : {}),
          }) + '\\n');`,
    ],
    [
      '        send({\n          id,\n          session,',
      '        pending.get(id).forwarded = performance.now();\n        send({\n          id,\n          session,',
    ],
  ]);
  await edit('extension/worker.js', [
    [
      '        const result = await lane.run(m);\n        connection.postMessage({ id: m.id, result });',
      `        const started = performance.now();
        const result = await lane.run(m);
        connection.postMessage({
          id: m.id, result,
          ...(m.op === 'status' ? { browserWorkMs: performance.now() - started } : {}),
        });`,
    ],
  ]);
  await edit('src/client.js', [
    [
      '    const { signal } = options;',
      '    const { signal } = options;\n    const clientStarted = performance.now();',
    ],
    [
      '      const claimsTab =',
      '      const connected = performance.now();\n      let socketSent;\n      let admissionReceived;\n      let brokerClock;\n      const claimsTab =',
    ],
    [
      "            readOnly: ['screenshot', 'structure', 'status'].includes(op),",
      "            readOnly: ['screenshot', 'structure', 'status'].includes(op),\n            traceAccepted: (clock, received) => { admissionReceived = received; brokerClock = clock; },",
    ],
    [
      "    socket.on('data', (chunk) => {",
      "    socket.on('data', (chunk) => {\n      const socketReceived = performance.now();",
    ],
    [
      '          socket.write(\n            JSON.stringify({ id, op, args, protocol: 2, pauseGeneration, expectedSurface })',
      '          socketSent = performance.now();\n          socket.write(\n            JSON.stringify({ id, op, args, protocol: 2, pauseGeneration, expectedSurface })',
    ],
    [
      '            p.operationId = m.operationId;',
      '            p.operationId = m.operationId;\n            p.traceAccepted?.(m.clock, socketReceived);',
    ],
    [
      "        if (op === 'close') {",
      `        if (op === 'status' && result.coordination?.recoveryTiming) {
          result.coordination.recoveryTiming.connectionMs = connected - clientStarted;
          result.coordination.recoveryTiming.socketMs = performance.now() - socketSent;
          if (admissionReceived !== undefined) {
            result.coordination.recoveryTiming.socketUntilAcceptedMs = admissionReceived - socketSent;
            if (brokerClock) result.coordination.recoveryTiming.socketClock = {
              clientSend: socketSent, clientReceive: admissionReceived, ...brokerClock,
            };
          }
          result.coordination.recoveryTiming.clientMs = performance.now() - clientStarted;
        }
        if (op === 'close') {`,
    ],
  ]);
  await edit('src/mcp.js', [
    [
      '  server.registerTool(name, { description, inputSchema: schema }, (args, extra) =>\n    serial(async (generation) => {',
      '  server.registerTool(name, { description, inputSchema: schema }, (args, extra) => {\n    const received = performance.now();\n    return serial(async (generation) => {\n      const started = performance.now();',
    ],
    [
      "        return op === 'open' ? { ...text(r), structuredContent: r } : text(r);",
      `        if (operation === 'status' && r.coordination?.recoveryTiming) {
          r.coordination.recoveryTiming.mcpQueueMs = started - received;
          r.coordination.recoveryTiming.mcpWorkMs = performance.now() - started;
        }
        return op === 'open' ? { ...text(r), structuredContent: r } : text(r);`,
    ],
    ['    }),\n  );\n}\nconst frame', '    });\n  });\n}\nconst frame'],
  ]);
}
