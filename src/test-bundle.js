// Sent as a fixed program to the trusted Node image. All user-supplied text arrives over stdin.
export function traceTestLine() {
  const { Session } = require('node:inspector');
  const { pathToFileURL } = require('node:url');
  const { resolve } = require('node:path');
  const fs = require('node:fs');
  const { name, line } = JSON.parse(process.env.AGENTLANE_TEST_BREAKPOINT);
  const session = new Session();
  session.connect();
  let hits = 0;
  session.on('Debugger.paused', ({ params }) => {
    try {
      if (params.hitBreakpoints?.length && hits++ < 16) {
        const frame = params.callFrames[0];
        fs.writeSync(
          2,
          '[AgentLane breakpoint] ' +
            JSON.stringify({
              name,
              line: frame.location.lineNumber + 1,
              function: frame.functionName.slice(0, 128),
            }) +
            '\n',
        );
      }
    } finally {
      if (hits >= 16) session.disconnect();
      else session.post('Debugger.resume');
    }
  });
  session.post('Debugger.enable', (error) => {
    if (error) throw error;
    session.post(
      'Debugger.setBreakpointByUrl',
      { url: pathToFileURL(resolve(name)).href, lineNumber: line - 1 },
      (error) => {
        if (error) throw error;
      },
    );
  });
}

export function runNodeTests() {
  const fs = require('node:fs');
  const { spawnSync } = require('node:child_process');
  const bundle = JSON.parse(fs.readFileSync(0, 'utf8'));
  for (const file of bundle.files)
    fs.writeFileSync(file.name, file.body, { flag: 'wx', mode: 0o600 });
  const args = ['--test', bundle.entry];
  if (bundle.breakpoint) {
    const preload = '.agentlane-trace.cjs';
    fs.writeFileSync(preload, process.argv[1], { flag: 'wx', mode: 0o400 });
    process.env.AGENTLANE_TEST_BREAKPOINT = JSON.stringify(bundle.breakpoint);
    args.splice(0, 1, '--require', './' + preload);
  }
  const child = spawnSync(process.execPath, args, {
    stdio: ['ignore', 'inherit', 'inherit'],
  });
  process.exit(child.status ?? 1);
}
export function testPayload(files, entry, breakpoint) {
  if (!Array.isArray(files) || !files.length || files.length > 16)
    throw Error('Select up to 16 staged files.');
  const names = new Set();
  for (const file of files) {
    if (
      typeof file.name !== 'string' ||
      !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,99}$/.test(file.name) ||
      names.has(file.name) ||
      typeof file.body !== 'string' ||
      Buffer.byteLength(file.body) > 65536
    )
      throw Error('Invalid test file.');
    names.add(file.name);
  }
  if (!names.has(entry) || !/[.](cjs|mjs|js)$/.test(entry))
    throw Error('Select a staged JavaScript test entry.');
  if (breakpoint !== undefined) {
    const source = files.find((file) => file.name === breakpoint?.name);
    if (
      !source ||
      !Number.isSafeInteger(breakpoint.line) ||
      breakpoint.line < 1 ||
      breakpoint.line > source.body.split('\n').length
    )
      throw Error('Select a valid line in one of the staged files.');
  }
  return JSON.stringify({ files, entry, breakpoint });
}
