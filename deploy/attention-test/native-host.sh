#!/bin/sh
[ "$AGENTLANE_PRIVATE_DISPLAY" = '1' ] && [ "$DISPLAY" = ':99' ] && [ -f /run/agentlane-attention-test ] && [ -f /.dockerenv ] || exit 90
[ -n "$AGENTLANE_STATE_DIR" ] && [ -n "$AGENTLANE_NATIVE_LOG" ] && [ -n "$AGENTLANE_NATIVE_PID_FILE" ] || exit 91
echo $$ > "$AGENTLANE_NATIVE_PID_FILE"
exec /usr/local/bin/node /app/src/native-host.js "$@" 2> "$AGENTLANE_NATIVE_LOG"
