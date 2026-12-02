import { openShell } from '../src/isolated-shell.js';
import assert from 'node:assert/strict';
const execute = await openShell(...process.argv.slice(2));
const result = await execute('id -u; pwd; wc -l < /proc/net/route; echo error >&2; exit 7');
assert.equal(result.stdout, '65534\n/tmp\n1\n');
assert.equal(result.stderr, 'error\n');
assert.equal(result.exit, 7);
assert.equal((await execute('touch /etc/forbidden')).exit, 1);
assert.equal((await execute('echo ephemeral > /tmp/test')).exit, 0);
assert.equal((await execute('test ! -e /tmp/test')).exit, 0);
await assert.rejects(execute('yes output'), /Output limit/);
const abort = new AbortController();
const pending = execute('sleep 9', abort.signal);
await assert.rejects(execute('true'), /busy/);
setTimeout(() => abort.abort(), 800);
await assert.rejects(pending, /Cancelled/);
assert.equal((await execute('true')).exit, 0);
console.log(
  'Verified isolated uid, working directory, empty IPv4 routing table, stderr, exit status, read-only root, ephemeral scratch, bounded output, cancellation and reuse.',
);
