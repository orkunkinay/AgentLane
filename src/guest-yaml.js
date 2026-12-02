// Self-contained guest entry point. The operator installs the provider in the pinned image.
export async function runYamlProvider() {
  const { fork } = require('node:child_process');
  const { readFileSync } = require('node:fs');
  const { name, body, action } = JSON.parse(readFileSync(0, 'utf8'));
  const uri = 'file:///tmp/' + encodeURIComponent(name);
  const child = fork('/opt/agentlane-yaml/languageserver.js', ['--node-ipc'], {
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    env: { HOME: '/tmp', PATH: '/usr/local/bin:/usr/bin:/bin' },
    execArgv: ['--max-old-space-size=48'],
  });
  const requests = new Map();
  let next = 0;
  const send = (message) => child.send({ jsonrpc: '2.0', ...message });
  const request = (method, params) =>
    new Promise((resolve, reject) => {
      const id = ++next;
      requests.set(id, { resolve, reject });
      send({ id, method, params });
    });
  function fail() {
    for (const waiter of requests.values()) waiter.reject(Error('YAML provider unavailable.'));
    requests.clear();
  }
  child.on('error', fail);
  child.on('exit', fail);
  child.on('message', (m) => {
    if (m.method && m.id !== undefined) {
      send({ id: m.id, error: { code: -32601, message: 'Client operation unavailable' } });
    } else if (!m.method && requests.has(m.id)) {
      const waiter = requests.get(m.id);
      requests.delete(m.id);
      if (m.error) waiter.reject(Error('Provider rejected request'));
      else waiter.resolve(m.result);
    }
  });
  const timer = setTimeout(() => child.kill('SIGKILL'), 5500);
  try {
    const init = await request('initialize', {
      processId: process.pid,
      rootUri: null,
      initializationOptions: { l10nPath: '/opt/agentlane-yaml' },
      capabilities: {},
    });
    const capability =
      action === 'format' ? 'documentFormattingProvider' : 'documentSymbolProvider';
    if (!init?.capabilities?.[capability]) throw Error('Provider capability unavailable');
    send({ method: 'initialized', params: {} });
    send({
      method: 'textDocument/didOpen',
      params: { textDocument: { uri, languageId: 'yaml', version: 1, text: body } },
    });
    const method = action === 'format' ? 'textDocument/formatting' : 'textDocument/documentSymbol';
    const result = await request(method, {
      textDocument: { uri },
      ...(action === 'format' ? { options: { tabSize: 2, insertSpaces: true } } : {}),
    });
    const output = JSON.stringify(result ?? []);
    if (Buffer.byteLength(output) > 48000) throw Error('Provider result exceeded the budget');
    process.stdout.write(output);
  } finally {
    clearTimeout(timer);
    child.kill('SIGKILL');
  }
}
