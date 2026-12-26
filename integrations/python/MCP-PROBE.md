# Official Python MCP client probe

`probe_mcp.py` exercises AgentLane through the optional official Python MCP SDK.
It uses Python 3.10+ and `mcp==1.27.0` with its dependencies. These packages are
separate from the standard-library `AgentLanePort` client and AgentLane's Node
installation. The probe never installs packages or changes browser configuration.

From a Python environment containing the SDK and this checkout with its Node
dependencies, run

```sh
python -I integrations/python/probe_mcp.py --node /absolute/path/to/node
```

The default fixture creates a temporary Unix socket and private child home. It
starts the real Node MCP server and discovers all eight tools. Assertions cover
strict schemas, argument refusal, structured open responses, PNG content, image
hashes, explicit cancellation, local timeout and lost action acknowledgements.
Its three synthetic clicks exercise distinct failure cases. It never launches a
browser. The output contains checks and version metadata, with no screenshot data.

The SDK's local read timeout raises a timeout error while the server action can
continue. Explicit MCP cancellation suppresses the request response. Neither is
a receipt proving that input had no effect. The fixture confirms one dispatch per
attempt, waits for the interrupted transport to close, and takes fresh observations
before further input. Production applications must reconcile effects and must not
repeat an uncertain action automatically.

For a separately prepared disposable AgentLane browser, supply its exact private
state directory and an approved synthetic URL

```sh
python -I integrations/python/probe_mcp.py --node /absolute/path/to/node \
  --state-dir /absolute/path/to/disposable-state --url http://127.0.0.1:8741
```

This mode opens a task tab, captures and validates one screenshot, and closes the
tab. It sends no click or text input. Use a matching extension/native host and the
browser's existing permissions. The probe does not prepare or modify them. A single
run has a thirty-second outer deadline. Browser failures retain their original
uncertainty and must be inspected before repeating a task.

A distribution metadata entry alone does not establish that the SDK can import.
For example, an installed `mcp` package missing `pydantic-settings` cannot start the
client. The probe reports incomplete optional dependencies before starting Node.
