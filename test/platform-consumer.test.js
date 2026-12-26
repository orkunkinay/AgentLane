import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, cp, mkdir, symlink, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const exec = promisify(execFile);
const root = fileURLToPath(new URL('../', import.meta.url));

test('external ESM and TypeScript consumers resolve the local package and delegated options', async (t) => {
  const temporary = await mkdtemp(join(tmpdir(), 'al-consumer-'));
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const source = join(temporary, 'package'),
    project = join(temporary, 'project');
  await mkdir(source);
  await mkdir(join(project, 'node_modules'), { recursive: true });
  await mkdir(join(temporary, 'home'), { mode: 0o700 });
  for (const entry of ['src', 'extension', 'package.json'])
    await cp(join(root, entry), join(source, entry), { recursive: true });
  await symlink(join(root, 'node_modules'), join(source, 'node_modules'), 'dir');
  await symlink(source, join(project, 'node_modules', 'agentlane'), 'dir');
  await symlink(
    join(root, 'node_modules', '@types'),
    join(project, 'node_modules', '@types'),
    'dir',
  );
  await cp(join(root, 'test/fixtures/consumer/index.mts'), join(project, 'index.mts'));
  await writeFile(
    join(project, 'tsconfig.json'),
    JSON.stringify({
      compilerOptions: {
        target: 'ES2023',
        lib: ['ES2023', 'ESNext.Disposable'],
        module: 'NodeNext',
        moduleResolution: 'NodeNext',
        strict: true,
        exactOptionalPropertyTypes: true,
        noEmit: true,
      },
      files: ['index.mts'],
    }),
  );
  const options = {
    cwd: project,
    env: { ...process.env, HOME: join(temporary, 'home') },
    timeout: 20000,
  };
  const runtime = await exec(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
    import { policyFor } from 'agentlane/platform';
    import { createPort } from 'agentlane/port';
    import { Fleet } from 'agentlane/fleet';
    import { spawn } from 'node:child_process';
    import { once } from 'node:events';
    import assert from 'node:assert/strict';
    const policy = policyFor({ tenant:'fixture', user:'fixture', agent:'fixture', objective:'fixture',
      origin:'https://fixture.invalid', urls:['https://fixture.invalid/'], expiresAt:Date.now()+10000 });
    const calls = [];
    const session = {
      observe: async (instruction, options) => { calls.push(options.actionIds); return []; },
      extract: async (instruction, schema, options) => { calls.push(options.roles); return {title:'Fixture'}; },
      close: async () => {}, revoke: async () => {},
    };
    const program = "import readline from 'node:readline';let n=1;console.log(JSON.stringify({n,action:'observe'}));readline.createInterface({input:process.stdin}).on('line',line=>{if(!JSON.parse(line).ok)process.exit(4);if(n++===1)console.log(JSON.stringify({n,action:'extract'}));else process.exit(0);});";
    const child = spawn(process.execPath, ['--input-type=module','-e',program], {stdio:['pipe','pipe','ignore']});
    const exited = once(child, 'close');
    const port = createPort({ session, child, capabilities: {
      observe: {method:'observe', uses:1, input:{actionIds:['details']}},
      extract: {method:'extract', uses:1, input:{instruction:'Read title', roles:['heading'],
        schema:{type:'object',properties:{title:{type:'string'}},required:['title'],additionalProperties:false}}},
    }});
    const [[code], report] = await Promise.all([exited, port.closed]);
    assert.equal(code,0);
    assert.equal(report.successful,2);
    assert.deepEqual(calls,[['details'],['heading']]);
    console.log(JSON.stringify({origin:policy.origin, port:typeof createPort, fleet:typeof Fleet, delegated:true}));
  `,
    ],
    options,
  );
  assert.deepEqual(JSON.parse(runtime.stdout), {
    origin: 'https://fixture.invalid',
    port: 'function',
    fleet: 'function',
    delegated: true,
  });
  await exec(
    process.execPath,
    [join(root, 'node_modules/typescript/bin/tsc'), '-p', project],
    options,
  );
});
