const vscode = require('vscode');
const { basename } = require('node:path');

// Keep a pause witness, never expressions, source paths or program output.
class DebugObservation {
  constructor() {
    this.pauses = new WeakMap();
    this.registration = vscode.debug.registerDebugAdapterTrackerFactory('*', {
      createDebugAdapterTracker: (session) => {
        if (!['node', 'pwa-node'].includes(session.type)) return;
        const clear = () => this.pauses.delete(session);
        return {
          onWillReceiveMessage(message) {
            if (
              message.type === 'request' &&
              [
                'continue',
                'next',
                'stepIn',
                'stepOut',
                'restart',
                'terminate',
                'disconnect',
                'restartFrame',
                'goto',
                'reverseContinue',
                'stepBack',
              ].includes(message.command)
            )
              clear();
          },
          onDidSendMessage: (message) => {
            if (message.type !== 'event') return;
            if (message.event === 'stopped' && Number.isSafeInteger(message.body?.threadId)) {
              this.pauses.set(session, { thread: message.body.threadId });
            } else if (
              ['continued', 'terminated', 'exited', 'invalidated', 'stopped'].includes(
                message.event,
              )
            )
              clear();
          },
          onExit: clear,
          onError: clear,
        };
      },
    });
  }
  async snapshot(session) {
    const witness = session && this.pauses.get(session);
    if (!witness)
      throw Error('Pause a local Node debugging session started after AgentLane activation.');
    let timer;
    let trace;
    try {
      trace = await Promise.race([
        session.customRequest('stackTrace', {
          threadId: witness.thread,
          startFrame: 0,
          levels: 32,
        }),
        new Promise((_, reject) => {
          timer = setTimeout(
            () => reject(Error('Debug adapter did not return the paused stack in time.')),
            3000,
          );
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
    if (this.pauses.get(session) !== witness)
      throw Error('Debug session changed while inspecting its stack.');
    if (!Array.isArray(trace?.stackFrames) || !trace.stackFrames.length)
      throw Error('Paused stack unavailable.');
    return {
      frames: trace.stackFrames.slice(0, 32).map((frame) => ({
        function: String(frame.name ?? '').slice(0, 160),
        source: basename(String(frame.source?.name ?? '')).slice(0, 160),
        line: Number.isSafeInteger(frame.line) ? frame.line : null,
        column: Number.isSafeInteger(frame.column) ? frame.column : null,
      })),
    };
  }
  dispose() {
    this.registration.dispose();
  }
}
exports.DebugObservation = DebugObservation;
