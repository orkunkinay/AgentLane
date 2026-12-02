import { resolve } from 'node:path';
function xml(value) {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}
export function workerService(label, args, directory) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>${xml(label)}</string>
<key>ProgramArguments</key><array>${args.map((x) => '<string>' + xml(x) + '</string>').join('')}</array>
<key>EnvironmentVariables</key><dict><key>AGENTLANE_STATE_DIR</key><string>${xml(resolve(directory))}</string></dict>
<key>ProcessType</key><string>Background</string>
<key>Nice</key><integer>10</integer>
<key>RunAtLoad</key><true/><key>KeepAlive</key><true/>
<key>ThrottleInterval</key><integer>15</integer>
</dict></plist>`;
}
