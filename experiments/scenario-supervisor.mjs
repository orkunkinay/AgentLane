// Private POSIX group leader for disposable scenarios. No host process discovery.
import { spawn } from 'node:child_process';

if (!process.connected) process.exitCode = 1;
else supervise();

function supervise() {
  let started = false;
  let stopping = false;
  let finished = false;
  function stop() {
    if (stopping || finished) return;
    stopping = true;
    // The sender is still this group's leader at each signal. No saved PID is reused.
    process.kill(-process.pid, 'SIGTERM');
    setTimeout(() => process.kill(-process.pid, 'SIGKILL'), 3000);
  }
  process.stdout.on('error', stop);
  process.stderr.on('error', stop);
  process.on('SIGTERM', stop);
  process.on('disconnect', stop);
  process.on('message', (message) => {
    if (message?.type === 'stop') return stop();
    if (message?.type !== 'start' || started || stopping) return;
    started = true;
    const env = { ...process.env };
    delete env.NODE_CHANNEL_FD;
    delete env.NODE_CHANNEL_SERIALIZATION_MODE;
    const target = spawn(process.execPath, process.argv.slice(2), {
      env,
      detached: false,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    target.stdout.pipe(process.stdout);
    target.stderr.pipe(process.stderr);
    let startError = false;
    target.once('error', () => {
      startError = true;
    });
    target.once('close', (exitCode, signal) => {
      if (process.connected)
        process.send({ type: 'exit', exitCode, signal, startError }, (error) => {
          if (error) return stop();
          if (stopping) return;
          finished = true;
          process.exitCode = startError ? 1 : (exitCode ?? 1);
          process.disconnect();
        });
    });
  });
  process.send({ type: 'ready' });
}
