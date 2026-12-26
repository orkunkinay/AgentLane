import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

for (const adapter of ['shell', 'display', 'native']) {
  test(
    adapter + ' stdio rejects discarded fields before synthetic backend invocation',
    async (t) => {
      const home = await mkdtemp(join(tmpdir(), 'al-adapter-intent-'));
      const witness = join(home, 'witness');
      const preload = join(home, 'mock.mjs');
      const url = (name) => pathToFileURL(resolve('src', name)).href;
      await writeFile(
        preload,
        `
   import fs from 'node:fs';
   import child from 'node:child_process';
   import {syncBuiltinESMExports} from 'node:module';
   import {EventEmitter} from 'node:events';
   import {promisify} from 'node:util';
   const mark=()=>fs.appendFileSync(${JSON.stringify(witness)},'called');
   const stat=fs.lstatSync;
   fs.lstatSync=(path,...rest)=>path==='/synthetic-engine'?{isSocket:()=>true}:stat(path,...rest);
   const originalExec=child.execFile;
   const resource=(file)=>file==='/usr/bin/pmset'||file==='/usr/bin/vm_stat'||file.endsWith('/resource-sample');
   child.execFile=function(file,args,...rest){
    if(file!=='/usr/local/bin/docker') {
     if(!resource(file)) throw Error('Unexpected subprocess');
     return originalExec.call(this,file,args,...rest);
    }
    if(!args.includes('inspect')) throw Error('Unexpected subprocess');
    const callback=rest.at(-1);
    process.nextTick(()=>callback(null,'null',''));
    return new EventEmitter();
   };
   child.execFile[promisify.custom]=async function(file,args){
    if(file!=='/usr/local/bin/docker') {
     if(!resource(file)) throw Error('Unexpected subprocess');
     return new Promise((resolve,reject)=>originalExec(file,args,(error,stdout,stderr)=>
       error?reject(error):resolve({stdout,stderr})));
    }
    if(!args.includes('inspect')) throw Error('Unexpected subprocess');
    return {stdout:'null',stderr:''};
   };
   child.execFileSync=function(file,args){
    if(!file.endsWith('/window-observer')) throw Error('Unexpected native command');
    if(args[0]==='permissions') mark();
    return '{}';
   };
   syncBuiltinESMExports();
   const {ShellProcess}=await import(${JSON.stringify(url('shell-process.js'))});
   ShellProcess.prototype.start=function(){mark();return {synthetic:true};};
   const {ContainerPty}=await import(${JSON.stringify(url('container-pty.js'))});
   ContainerPty.prototype.close=async()=>({});
   const {VirtualDisplay}=await import(${JSON.stringify(url('virtual-display.js'))});
   VirtualDisplay.prototype.open=async()=>{mark();return {synthetic:true};};
   VirtualDisplay.prototype.input=async()=>{mark();return {synthetic:true};};
   VirtualDisplay.prototype.close=async()=>({});
  `,
      );
      const client = new Client({ name: 'adapter-intent', version: '1' });
      t.after(async () => {
        await client.close();
        await rm(home, { recursive: true, force: true });
      });
      await client.connect(
        new StdioClientTransport({
          command: process.execPath,
          args: [
            '--import',
            resolve('test/fixtures/workspace-resources.mjs'),
            '--import',
            preload,
            resolve('src/' + adapter + '-mcp.js'),
            ...(adapter === 'native'
              ? ['1', '1', '1']
              : ['/synthetic-engine', 'sha256:' + 'a'.repeat(64)]),
          ],
          env: {
            HOME: home,
            AGENTLANE_STATE_DIR: home,
            AGENTLANE_WORKSPACE_FIXTURE_SAMPLES: join(home, 'samples'),
          },
        }),
      );
      const name =
        adapter === 'shell'
          ? 'shell_start'
          : adapter === 'display'
            ? 'display_open'
            : 'native_permissions';
      const valid = adapter === 'shell' ? { script: 'synthetic' } : {};
      const invalid = [{ ...valid, PRIVATE_EFFECT_FIELD: true }];
      if (adapter === 'shell')
        invalid.push({
          files: [{ name: 'x.js', body: '', PRIVATE_EFFECT_FIELD: true }],
          entry: 'x.js',
        });
      for (const arguments_ of invalid) {
        const result = await client.callTool({
          name: arguments_.files ? 'shell_test' : name,
          arguments: arguments_,
        });
        assert.equal(result.isError, true, JSON.stringify(result));
        assert.doesNotMatch(JSON.stringify(result), /PRIVATE_EFFECT_FIELD/);
        await assert.rejects(readFile(witness), { code: 'ENOENT' });
      }
      const answer = await client.callTool({ name, arguments: valid });
      assert(!answer.isError, JSON.stringify(answer));
      assert.equal(await readFile(witness, 'utf8'), 'called');
      if (adapter === 'display') {
        const input = (fields) =>
          client.callTool({
            name: 'display_input',
            arguments: { frame: '00000000-0000-4000-8000-000000000001', ...fields },
          });
        for (const fields of [
          { action: 'click', x: 5, y: 5, key: 'Return' },
          { action: 'type', text: 'draft', x: 5 },
          { action: 'key', key: 'Tab', text: 'draft' },
          { action: 'click', y: 5 },
          { action: 'type' },
          { action: 'key' },
        ]) {
          assert.equal((await input(fields)).isError, true);
          assert.equal(await readFile(witness, 'utf8'), 'called');
        }
        for (const fields of [
          { action: 'click', x: 5, y: 5 },
          { action: 'type', text: 'draft' },
          { action: 'key', key: 'Tab' },
        ])
          assert(!(await input(fields)).isError);
        assert.equal(await readFile(witness, 'utf8'), 'called'.repeat(4));
      }
    },
  );
}
