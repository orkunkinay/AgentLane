import { removeOwned } from './container-ownership.js';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { isolationOptions } from './isolated-shell.js';
import { AttentionFirewall, attentionPauseReason } from './attention-firewall.js';
import { CoordinationError } from '../extension/errors.js';
const environment = [
  '-e',
  'DISPLAY=:90',
  '-e',
  'XAUTHORITY=/tmp/agentlane.auth',
  '-e',
  'HOME=/tmp',
];
export class VirtualDisplay {
  constructor(engine, image) {
    this.engine = engine;
    this.image = image;
    this.attention = new AttentionFirewall('display');
  }
  confirmAdmission(generation, mayHaveExecuted = false) {
    const reason = this.attention.admissionFence(generation);
    if (reason)
      throw new CoordinationError('OPERATION_CANCELLED', 'Attention Firewall: ' + reason + '.', {
        mayHaveExecuted,
        pauseReason: attentionPauseReason(reason),
      });
  }
  async open({
    lease,
    onSubmitting,
    onCreated,
    generation = this.attention.pauseGeneration(),
  } = {}) {
    if (this.name) throw Error('This connection already owns a display.');
    this.confirmAdmission(generation);
    const name = 'agentlane-display-' + (lease ?? randomUUID());
    const owner = randomUUID();
    const args = [
      'run',
      '--detach',
      '--rm',
      '--pull=never',
      '--name',
      name,
      '--label',
      'org.agentlane.ephemeral=true',
      '--label',
      'org.agentlane.owner=' + owner,
      ...(lease ? ['--label', 'org.agentlane.lease=' + lease] : []),
      ...isolationOptions,
      this.image,
      '-k',
      '1',
      '300',
      '/usr/local/bin/agentlane-display',
    ];
    onSubmitting?.();
    this.confirmAdmission(generation);
    this.name = name;
    this.owner = owner;
    this.lease = lease;
    this.onCreated = onCreated;
    try {
      const { stdout } = await this.engine.control(args);
      const id = stdout.trim();
      if (!/^[a-f0-9]{64}$/.test(id)) throw Error('Invalid display identity.');
      this.name = id;
      onCreated?.(id);
      const deadline = performance.now() + 5000;
      do {
        this.confirmAdmission(generation, true);
        try {
          await this.engine.control([
            'exec',
            ...environment,
            this.name,
            'xdotool',
            'search',
            '--onlyvisible',
            '--name',
            '^AgentLane isolated terminal$',
          ]);
        } catch {
          await delay(100);
          continue;
        }
        this.confirmAdmission(generation, true);
        return { width: 1000, height: 760, lifetimeSeconds: 300 };
      } while (performance.now() < deadline);
      throw Error('Isolated application did not become ready.');
    } catch (e) {
      await this.close();
      throw e;
    }
  }
  async pause() {
    if (!this.name) throw Error('Open a display first.');
    this.frame = null;
    if (!this.paused) {
      await this.engine.control(['pause', this.name]);
      this.paused = true;
    }
    return { paused: true };
  }
  async resume(generation = this.attention.pauseGeneration()) {
    if (!this.name || !this.paused) throw Error('No paused display.');
    this.confirmAdmission(generation);
    await this.engine.control(['unpause', this.name]);
    this.paused = false;
    this.frame = null;
    this.confirmAdmission(generation, true);
    return { resumed: true, observationRequired: true };
  }
  async observe(generation = this.attention.pauseGeneration()) {
    if (!this.name || this.paused) throw Error('An active isolated display is required.');
    this.confirmAdmission(generation);
    this.frame = null;
    const result = await this.engine.capture([
      'exec',
      ...environment,
      this.name,
      '/bin/sh',
      '-c',
      'xwd -root -silent | magick xwd:- -strip png:-',
    ]);
    const bytes = result.stdout;
    if (
      bytes.length < 24 ||
      !bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) ||
      bytes.readUInt32BE(16) !== 1000 ||
      bytes.readUInt32BE(20) !== 760
    )
      throw Error('Invalid isolated display capture.');
    this.confirmAdmission(generation);
    this.frame = randomUUID();
    this.frameGeneration = generation;
    return { frame: this.frame, data: bytes.toString('base64') };
  }
  async input({ frame, action, x, y, text, key }, generation = this.attention.pauseGeneration()) {
    if (!this.name || !this.frame || frame !== this.frame)
      throw Error('A current single-use display frame is required.');
    this.frame = null;
    this.confirmAdmission(generation);
    if (this.frameGeneration !== generation)
      throw new CoordinationError(
        'OBSERVATION_REQUIRED',
        'Emergency pause invalidated this display frame. Observe before sending input.',
      );
    let args;
    if (
      action === 'click' &&
      Number.isInteger(x) &&
      x >= 0 &&
      x < 1000 &&
      Number.isInteger(y) &&
      y >= 0 &&
      y < 760
    )
      args = ['mousemove', String(x), String(y), 'click', '1'];
    else if (
      action === 'type' &&
      typeof text === 'string' &&
      Buffer.byteLength(text) <= 2048 &&
      !text.includes('\0')
    )
      args = ['type', '--delay', '0', '--', text];
    else if (
      action === 'key' &&
      ['Return', 'BackSpace', 'Up', 'Down', 'Left', 'Right', 'Escape', 'Tab'].includes(key)
    )
      args = ['key', key];
    else throw Error('Unsupported isolated display action.');
    await this.engine.control(['exec', ...environment, this.name, 'xdotool', ...args]);
    return { dispatched: true };
  }
  async close() {
    this.frame = null;
    if (!this.name) return { closed: false };
    await removeOwned(this.engine.control, {
      id: /^[a-f0-9]{64}$/.test(this.name) ? this.name : undefined,
      name: this.name,
      owner: this.owner,
      image: this.image,
      requireWitness: Boolean(this.lease),
      onVerified: this.onCreated,
    });
    this.name = null;
    this.paused = false;
    this.lease = undefined;
    this.onCreated = undefined;
    return { closed: true };
  }
}
