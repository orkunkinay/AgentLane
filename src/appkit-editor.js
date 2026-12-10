import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
export const editorBinary = fileURLToPath(
  new URL('../artifacts/native/staged-editor', import.meta.url),
);
export class AppKitEditor {
  constructor(
    workspace,
    edit = (name, version, body, epoch) => workspace.edit(name, version, body, false, epoch),
  ) {
    this.workspace = workspace;
    this.edit = edit;
  }
  render(request) {
    return JSON.parse(
      execFileSync(editorBinary, [], {
        input: JSON.stringify(request),
        timeout: 3000,
        killSignal: 'SIGKILL',
        env: {},
        encoding: 'utf8',
        maxBuffer: 4 * 1024 * 1024,
        stdio: ['pipe', 'pipe', 'pipe'],
      }),
    );
  }
  observe(name, top) {
    this.frame = null;
    const epoch = this.workspace.ownershipEpoch();
    const doc = this.workspace.read(name);
    if (this.name !== name || this.version !== doc.version || this.epoch !== epoch) {
      this.selection = { offset: 0, length: 0 };
      this.anchor = 0;
      this.top = 0;
    }
    const {
      data,
      top: actualTop,
      height,
    } = this.render({ body: doc.body, ...this.selection, action: 'observe', top: top ?? this.top });
    this.name = name;
    this.version = doc.version;
    this.epoch = epoch;
    this.top = actualTop;
    this.frame = randomUUID();
    return {
      data,
      frame: this.frame,
      name,
      version: this.version,
      selection: this.selection,
      top: actualTop,
      documentHeight: height,
      width: 1000,
      height: 760,
    };
  }
  input({ frame, action, x, y, text }, generation) {
    if (!this.frame || frame !== this.frame) throw Error('Capture a fresh editor frame.');
    this.frame = null;
    this.workspace.requireAgentControl();
    const doc = this.workspace.read(this.name);
    if (this.epoch !== this.workspace.ownershipEpoch() || this.version !== doc.version)
      throw Error('Editor frame expired after an ownership or version change.');
    const request = { body: doc.body, top: this.top, ...this.selection };
    if (action === 'click' || action === 'extend') {
      const { offset } = this.render({ ...request, action: 'hit', x, y });
      const anchor = action === 'extend' ? (this.anchor ?? this.selection.offset) : offset;
      this.anchor = anchor;
      this.selection = { offset: Math.min(offset, anchor), length: Math.abs(anchor - offset) };
      return { selection: this.selection };
    }
    if (action !== 'insert' || typeof text !== 'string') throw Error('Invalid editor action.');
    const result = this.render({ ...request, action: 'insert', insert: text });
    const { version } = this.edit(this.name, doc.version, result.body, this.epoch, generation);
    this.version = version;
    this.anchor = result.offset;
    this.selection = { offset: result.offset, length: 0 };
    return { version, selection: this.selection };
  }
}
