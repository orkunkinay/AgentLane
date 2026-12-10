import { testPayload } from './test-bundle.js';
import { removeOwned } from './container-ownership.js';
import { shellCommand } from './shell-options.js';
import { request } from 'node:http';
import { randomUUID } from 'node:crypto';
import { isolationOptions } from './isolated-shell.js';
import { AttentionFirewall, attentionPauseReason } from './attention-firewall.js';
import { CoordinationError } from '../extension/errors.js';

// A raw PTY stream never goes to the operator's terminal. MCP serializes output as text.
function attach(socketPath, id) {
  return new Promise((resolve, reject) => {
    const req = request({
      socketPath,
      method: 'POST',
      path: '/containers/' + id + '/attach?stream=1&stdin=1&stdout=1&stderr=1',
      headers: { Connection: 'Upgrade', Upgrade: 'tcp' },
    });
    const timer = setTimeout(() => req.destroy(Error('Container attach timeout.')), 3000);
    req.once('upgrade', (response, socket, head) => {
      clearTimeout(timer);
      if (response.statusCode !== 101) {
        socket.destroy();
        reject(Error('Container attach refused.'));
        return;
      }
      resolve({ socket, head });
    });
    req.on('response', (res) => {
      clearTimeout(timer);
      res.resume();
      reject(Error('Container attach unavailable.'));
    });
    req.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    req.end();
  });
}
export class ContainerPty {
  constructor(engine, socketPath, image) {
    this.engine = engine;
    this.socketPath = socketPath;
    this.image = image;
    this.attention = new AttentionFirewall('terminal');
  }
  async open(
    options,
    { lease, debug, generation = this.attention.pauseGeneration(), onSubmitting, onCreated } = {},
  ) {
    if (this.session) throw Error('A PTY already belongs to this connection.');
    this.attention.requireAdmissionFence(generation);
    const staged = debug ? testPayload(debug.files, debug.entry) : null;
    const s = {
      name: 'agentlane-' + (lease ?? randomUUID()),
      owner: randomUUID(),
      output: Buffer.alloc(0),
      received: 0,
      revision: 0,
      frame: null,
      ready: false,
      lease,
      onCreated,
    };
    const createArgs = [
      'create',
      '--rm',
      '--pull=never',
      '--name',
      s.name,
      '--label',
      'org.agentlane.ephemeral=true',
      '--label',
      'org.agentlane.owner=' + s.owner,
      ...(lease ? ['--label', 'org.agentlane.pty-lease=' + lease] : []),
      '--tty',
      ...isolationOptions,
      this.image,
      '-k',
      '1',
      '300',
      ...(debug
        ? [
            '/bin/sh',
            '-c',
            'while [ ! -f .debug-ready ]; do sleep 0.1; done; exec node inspect "./$1"',
            'agentlane',
            debug.entry,
          ]
        : shellCommand('-i', options)),
    ];
    this.session = s;
    try {
      onSubmitting?.();
      this.attention.requireAdmissionFence(generation);
      s.createSubmitted = true;
      const { stdout } = await this.engine.control(createArgs);
      const id = stdout.trim();
      if (!/^[0-9a-f]{64}$/.test(id)) throw Error('Invalid container identity.');
      s.id = id;
      onCreated?.(id);
      this.attention.requireAdmissionFence(generation);
      await this.connect(s);
      this.attention.requireAdmissionFence(generation);
      await this.engine.control(['start', id]);
      if (staged) {
        // The inspector waits for the staged entry. Check before sending any files.
        this.attention.requireAdmissionFence(generation);
        await this.engine.supply(
          [
            'exec',
            '-i',
            id,
            'node',
            '-e',
            `
        const fs=require('node:fs');
        for(const file of JSON.parse(fs.readFileSync(0,'utf8')).files)
          fs.writeFileSync(file.name,file.body,{flag:'wx',mode:0o600});
        fs.writeFileSync('.debug-ready','',{flag:'wx'});
      `,
          ],
          staged,
        );
      }
      const interruption = this.attention.admissionFence(generation);
      if (interruption)
        throw new CoordinationError(
          'OPERATION_CANCELLED',
          'Attention Firewall: ' + interruption + '. PTY startup was interrupted.',
          { mayHaveExecuted: true, pauseReason: attentionPauseReason(interruption) },
        );
      s.ready = true;
      return { opened: true, lifetimeSeconds: 300 };
    } catch (error) {
      await this.close();
      throw error;
    }
  }
  async connect(s) {
    const { socket, head } = await attach(this.socketPath, s.id);
    s.socket = socket;
    const collect = (chunk) => {
      if (this.session !== s) return;
      s.received += chunk.length;
      s.revision++;
      s.output = Buffer.concat([s.output, chunk.subarray(-32768)]).subarray(-32768);
      if (s.received > 1024 * 1024 && !s.closing) {
        s.limit = true;
        this.close().catch(() => {});
      }
    };
    socket.on('data', collect);
    socket.on('error', () => {
      s.ended = true;
    });
    socket.on('close', () => {
      s.ended = true;
    });
    if (head.length) collect(head);
  }
  async recover(id, generation = this.attention.pauseGeneration()) {
    if (this.session) throw Error('A PTY already belongs to this connection.');
    this.attention.requireAdmissionFence(generation);
    const s = {
      id,
      output: Buffer.alloc(0),
      received: 0,
      revision: 0,
      frame: null,
      ready: false,
      recovered: true,
    };
    this.session = s;
    try {
      await this.connect(s);
      this.attention.requireAdmissionFence(generation);
      s.ready = true;
    } catch (error) {
      this.detach();
      throw error;
    }
  }
  detach() {
    const s = this.session;
    if (!s) return;
    s.ready = false;
    s.frame = null;
    s.socket?.destroy();
    this.session = null;
  }
  read(generation = this.attention.pauseGeneration()) {
    const s = this.session;
    if (!s?.ready || s.closing) throw Error('No active PTY.');
    this.attention.requireAdmissionFence(generation);
    s.frame = randomUUID();
    s.frameGeneration = generation;
    return {
      frame: s.frame,
      revision: s.revision,
      bytesReceived: s.received,
      ...(s.recovered ? { priorOutputUnavailable: true } : {}),
      truncated: s.received > s.output.length,
      text: s.output.toString('utf8'),
      ended: Boolean(s.ended),
    };
  }
  async input(frame, revision, data, generation = this.attention.pauseGeneration()) {
    const s = this.session;
    if (
      !s?.ready ||
      s.ended ||
      s.closing ||
      !s.frame ||
      frame !== s.frame ||
      s.revision !== revision
    )
      throw Error('Read the current PTY before sending input.');
    if (typeof data !== 'string' || Buffer.byteLength(data) > 4096)
      throw Error('PTY input limit exceeded.');
    s.frame = null;
    this.attention.requireAdmissionFence(generation);
    if (s.frameGeneration !== generation)
      throw new CoordinationError(
        'OBSERVATION_REQUIRED',
        'Emergency pause invalidated this PTY frame. Read its output before sending input.',
      );
    await new Promise((resolve, reject) => {
      s.socket.write(data, (error) => (error ? reject(error) : resolve()));
    });
    return { dispatched: true };
  }
  async close() {
    const s = this.session;
    if (!s) return { closed: false };
    if (!s.createSubmitted && !s.id) {
      this.detach();
      return { closed: true };
    }
    if (s.closing) return s.closing;
    s.frame = null;
    s.socket?.destroy();
    s.closing = removeOwned(this.engine.control, {
      id: s.id,
      name: s.name,
      owner: s.owner,
      image: this.image,
      requireWitness: Boolean(s.lease),
      onVerified: s.onCreated,
    })
      .catch(() => {
        throw Error('Container cleanup uncertain for ' + s.name);
      })
      .then(() => {
        if (this.session === s) this.session = null;
        return { closed: true };
      });
    try {
      return await s.closing;
    } catch (e) {
      s.closing = null;
      throw e;
    }
  }
}
