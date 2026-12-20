#!/bin/sh
# Optional executable entry point for disposable fixtures on noexec temporary storage.
set -eu
: "${AGENTLANE_TEST_NATIVE_NODE:?Private fixture Node path required}"
: "${AGENTLANE_TEST_NATIVE_MODULE:?Private fixture module required}"
: "${AGENTLANE_TEST_NATIVE_PROFILE:?Private fixture profile required}"
exec "$AGENTLANE_TEST_NATIVE_NODE" "$AGENTLANE_TEST_NATIVE_MODULE" --host "$@"
