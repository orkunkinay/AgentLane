import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { CoordinationError } from '../extension/errors.js';

const exec = promisify(execFile);

function requireActive(signal) {
  if (signal?.aborted)
    throw new CoordinationError('OPERATION_CANCELLED', 'The workspace helper was cancelled.');
}

export async function runWorkspaceHelper(
  file,
  args,
  { input, signal, diagnostic = false, ...options },
) {
  requireActive(signal);
  const command = exec(file, args, { ...options, signal, killSignal: 'SIGKILL' });
  // Cancellation can reject the result before the process and its pipes close.
  const closed = new Promise((resolve) => command.child.once('close', resolve));
  command.child.stdin.on('error', () => {}); // A child can exit before reading its input.
  command.child.stdin.end(input);
  const [result] = await Promise.allSettled([command, closed]);
  requireActive(signal);
  if (result.status === 'fulfilled') return { status: 0, stdout: result.value.stdout };
  const { code, killed, stdout } = result.reason;
  const status = !killed && Number.isInteger(code) ? code : null;
  const failure =
    code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER'
      ? 'output_limit'
      : killed
        ? 'timeout'
        : ['ENOENT', 'EACCES', 'ENOEXEC'].includes(code)
          ? 'unavailable'
          : Number.isInteger(code)
            ? 'rejected'
            : 'transport';
  return { status, stdout, ...(diagnostic ? { failure } : {}) };
}
