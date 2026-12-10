import { cp, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Exact anchors keep an incompatible source revision from silently running another treatment.
async function patch(root, file, changes) {
  const path = join(root, file);
  let source = await readFile(path, 'utf8');
  for (const [anchor, replacement, all = false] of changes) {
    const count = source.split(anchor).length - 1;
    if (!count || (!all && count !== 1))
      throw Error(`Reservation fixture anchor changed in ${file}: ${anchor}`);
    source = all ? source.replaceAll(anchor, replacement) : source.replace(anchor, replacement);
  }
  await writeFile(path, source);
}

export async function reservationOverlay(
  source,
  { selective = false, maxHeldCredits = Infinity } = {},
) {
  if (maxHeldCredits !== Infinity && (!Number.isSafeInteger(maxHeldCredits) || maxHeldCredits < 1))
    throw Error('Reservation capacity must be a positive whole number.');
  const root = await mkdtemp(join(tmpdir(), 'al-reserve-src-'));
  try {
    await Promise.all(
      ['extension', 'src', 'package.json'].map((path) =>
        cp(join(source, path), join(root, path), { recursive: true }),
      ),
    );
    await symlink(join(source, 'node_modules'), join(root, 'node_modules'), 'dir');
    await cp(
      new URL('./frame-reservations.mjs', import.meta.url),
      join(root, 'src/frame-reservations.mjs'),
    );
    if (selective) {
      await patch(root, 'src/mcp.js', [
        [
          '    allowLaneSelection: z.boolean().optional(),',
          '    allowLaneSelection: z.boolean().optional(),\n    benchmarkReserveInput: z.boolean().optional(),',
        ],
        [
          '                  frame: r.frame,',
          '                  frame: r.frame,\n                  benchmarkInputHeld: r.benchmarkInputHeld,',
        ],
      ]);
    }
    await patch(root, 'src/attention-firewall.js', [
      ['this.budget = burst;', 'this.budget = burst;\n    this.heldCredits = 0;'],
      [
        '{ owner, competing = false } = {})',
        '{ owner, competing = false, extraCost = 0, prepaid = false } = {})',
      ],
      [
        'const cost = this.rules[operation];\n    if (!cost)',
        'const baseCost = this.rules[operation];\n    const cost = baseCost + extraCost - Number(prepaid);\n    if (!baseCost)',
      ],
      ['      burst,\n', '      burst - this.heldCredits,\n'],
      [
        '        ownerBurst,\n',
        '        ownerBurst - Number(this.hasReservation?.(owner) ?? false),\n',
      ],
    ]);
    await patch(root, 'src/native-host.js', [
      [
        "import net from 'node:net';",
        "import net from 'node:net';\nimport { appendFileSync, watch } from 'node:fs';\nimport { join } from 'node:path';\nimport { frameReservations } from './frame-reservations.mjs';",
      ],
      [
        'const store = await openBrokerStore(stateDir);',
        `const store = await openBrokerStore(stateDir);
const reservations = frameReservations(firewall, (reason) => appendFileSync(join(stateDir, 'reservations.jsonl'), JSON.stringify(reason) + '\\n'), { selective: ${selective}, maxHeldCredits: ${maxHeldCredits} });
firewall.hasReservation = reservations.has;
watch(stateDir, { persistent: false }, (_, file) => {
  if ((!file || file === 'attention-paused') && firewall.suspension()) reservations.pause();
});`,
      ],
      [
        "decoder.on('data', (m) => {",
        "decoder.on('data', (m) => {\n  if (m.event === 'frameInvalidated') return reservations.invalidate(m.session, m.frame);",
      ],
      [
        '  p.client.busy = false;',
        `  if (p.op === 'screenshot') {
    const inputHeld = reservations.screenshot(p.client, m.result?.frame);
    if (${selective} && m.result?.frame) m.result.benchmarkInputHeld = inputHeld;
  }
  p.client.busy = false;`,
      ],
      [
        'firewall.require(m.op, { owner: client, competing: clients.size > 1 });',
        "reservations.admit(m, client, session, clients.size > 1);\n        if (m.op === 'screenshot') delete m.args?.benchmarkReserveInput;",
      ],
      [
        '    clients.delete(socket);',
        '    clients.delete(socket);\n    reservations.disconnect(client);',
      ],
    ]);
    await patch(root, 'extension/worker.js', [
      [
        'let port;',
        `let port;
lane.frameInvalidated = (session, frame) => {
  try { port?.postMessage({ event: 'frameInvalidated', session, frame }); } catch {}
};`,
      ],
    ]);
    await patch(root, 'extension/lane.js', [
      [
        's.frame = null;',
        '{ if (s.frame) this.frameInvalidated?.(s.session, s.frame); s.frame = null; }',
        true,
      ],
      [
        '    this.sessions.clear();',
        '    for (const s of this.sessions.values()) if (s.frame) this.frameInvalidated?.(s.session, s.frame);\n    this.sessions.clear();',
      ],
      [
        'this.sessions.delete(session);',
        '{ const removed = this.sessions.get(session); if (removed?.frame) this.frameInvalidated?.(session, removed.frame); this.sessions.delete(session); }',
        true,
      ],
      [
        'this.sessions.delete(owner.session);',
        '{ if (owner.frame) this.frameInvalidated?.(owner.session, owner.frame); this.sessions.delete(owner.session); }',
      ],
    ]);
    return root;
  } catch (error) {
    await rm(root, { recursive: true, force: true });
    throw error;
  }
}
