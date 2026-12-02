#!/bin/sh
set -eu
umask 077
export DISPLAY=:90 XAUTHORITY=/tmp/agentlane.auth HOME=/tmp
cookie=$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n')
touch "$XAUTHORITY"
xauth -f "$XAUTHORITY" add "$DISPLAY" . "$cookie"
Xvfb "$DISPLAY" -screen 0 1000x760x24 -nolisten tcp -auth "$XAUTHORITY" &
server=$!
trap 'kill "$server" 2>/dev/null || true' EXIT
i=0
until xdotool getdisplaygeometry >/dev/null 2>&1; do
  i=$((i+1))
  [ "$i" -lt 50 ] || exit 1
  sleep 0.1
done
xterm -bg '#202c23' -fg '#f7f2e9' -cr '#ef773c' -geometry 110x38+0+0 -fa 'DejaVu Sans Mono' -fs 11 -title 'AgentLane isolated terminal' -e /bin/sh
