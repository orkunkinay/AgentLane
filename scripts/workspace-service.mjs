// Print a launchd job for explicit installation by the operator.
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { stateDir } from '../src/paths.js';
import { Workspace } from '../src/workspace.js';
const directories = process.argv.slice(2).map((dir) => resolve(dir));
if (!directories.length || directories.length > 16)
  throw Error('Supply 1 to 16 initialized workspaces.');
for (const dir of directories) new Workspace(dir).close();
function xml(value) {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}
const args = [
  process.execPath,
  fileURLToPath(new URL('./workspace-worker.mjs', import.meta.url)),
  ...directories,
];
console.log(`<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>org.agentlane.workspace-worker</string>
<key>ProgramArguments</key><array>${args.map((x) => '<string>' + xml(x) + '</string>').join('')}</array>
<key>EnvironmentVariables</key><dict><key>AGENTLANE_STATE_DIR</key><string>${xml(resolve(stateDir))}</string></dict>
<key>ProcessType</key><string>Background</string>
<key>Nice</key><integer>10</integer>
<key>RunAtLoad</key><true/><key>KeepAlive</key><true/>
<key>ThrottleInterval</key><integer>15</integer>
</dict></plist>`);
