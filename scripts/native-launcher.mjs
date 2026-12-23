export function nativeLauncher(runtime, node, source) {
  const quote = (s) => "'" + s.replaceAll("'", "'\\''") + "'";
  return `#!/bin/sh
export AGENTLANE_STATE_DIR=${quote(runtime)}
NODE=${quote(node)}
if [ ! -x "$NODE" ]; then
  for candidate in /opt/homebrew/bin/node /usr/local/bin/node "$(command -v node)"; do
    if [ -n "$candidate" ] && [ -x "$candidate" ]; then NODE="$candidate"; break; fi
  done
fi
if [ ! -x "$NODE" ]; then
  echo "AgentLane: Node.js was not found (it may have been upgraded or removed). Follow docs/MANUAL-SETUP.md#repair-a-moved-or-outdated-bridge; review and back up the existing registration before reinstalling." >&2
  exit 127
fi
if [ ! -f ${quote(source)} ]; then
  echo "AgentLane: source checkout moved. Follow docs/MANUAL-SETUP.md#repair-a-moved-or-outdated-bridge from the current checkout; review and back up the existing registration before reinstalling." >&2
  exit 127
fi
exec "$NODE" ${quote(source)} "$@"
`;
}
