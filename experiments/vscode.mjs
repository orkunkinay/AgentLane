import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runEditor } from './benchmark/editor.mjs';
const root = await mkdtemp(join(tmpdir(), 'agentlane-editor-'));
try {
  console.log(JSON.stringify(await runEditor(root, 'experiments/vscode-host.cjs')));
} finally {
  await rm(root, { recursive: true, force: true, maxRetries: 3 });
}
