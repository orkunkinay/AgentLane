import { randomUUID } from 'node:crypto';
import { runWorkspaceHelper } from './workspace-helper.js';
import { fileURLToPath } from 'node:url';
import { AttentionFirewall } from './attention-firewall.js';
import { CoordinationError } from '../extension/errors.js';
export const editorBinary = fileURLToPath(
  new URL('../artifacts/native/staged-editor', import.meta.url),
);
function expiredRevision() {
  return new CoordinationError(
    'OBSERVATION_REQUIRED',
    'Editor frame expired after an ownership or version change. Capture a fresh editor frame.',
  );
}
export class AppKitEditor {
  constructor(
    workspace,
    edit = (name, version, body, epoch) => workspace.edit(name, version, body, false, epoch),
    attention = new AttentionFirewall('workspace'),
  ) {
    this.workspace = workspace;
    this.edit = edit;
    this.attention = attention;
  }
  async render(request, signal) {
    const result = await runWorkspaceHelper(editorBinary, [], {
      input: JSON.stringify(request),
      signal,
      timeout: 3000,
      env: {},
      encoding: 'utf8',
      maxBuffer: 4 * 1024 * 1024,
    });
    if (result.status !== 0) throw Error('The native editor failed to render staged text.');
    return JSON.parse(result.stdout);
  }
  async observe(name, top, generation = this.attention.pauseGeneration(), signal) {
    this.frame = null;
    this.attention.requireAdmissionFence(generation);
    const doc = this.workspace.editorSnapshot(name);
    const { epoch } = doc;
    const sameDocument = this.name === name && this.version === doc.version && this.epoch === epoch;
    const selection = sameDocument ? this.selection : { offset: 0, length: 0 };
    const {
      data,
      top: actualTop,
      height,
    } = await this.render(
      {
        body: doc.body,
        ...selection,
        action: 'observe',
        top: top ?? (sameDocument ? this.top : 0),
      },
      signal,
    );
    signal?.throwIfAborted();
    this.attention.requireAdmissionFence(generation);
    if (!this.workspace.editorRevisionMatches(name, doc.version, epoch)) throw expiredRevision();
    this.name = name;
    this.version = doc.version;
    this.epoch = epoch;
    this.top = actualTop;
    this.selection = selection;
    if (!sameDocument) this.anchor = 0;
    this.frame = randomUUID();
    this.frameGeneration = generation;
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
  async input(
    { frame, action, x, y, text },
    generation = this.attention.pauseGeneration(),
    signal,
  ) {
    if (!this.frame || frame !== this.frame)
      throw new CoordinationError('OBSERVATION_REQUIRED', 'Capture a fresh editor frame.');
    this.frame = null;
    this.attention.requireAdmissionFence(generation);
    if (this.frameGeneration !== generation)
      throw new CoordinationError(
        'OBSERVATION_REQUIRED',
        'Emergency pause invalidated this editor frame. Capture a fresh editor frame.',
      );
    const doc = this.workspace.editorSnapshot(this.name);
    if (doc.held)
      throw new CoordinationError('HUMAN_CONTROL', 'Human has taken over this workspace.');
    if (this.epoch !== doc.epoch || this.version !== doc.version) throw expiredRevision();
    const request = { body: doc.body, top: this.top, ...this.selection };
    if (action === 'click' || action === 'extend') {
      const { offset } = await this.render({ ...request, action: 'hit', x, y }, signal);
      signal?.throwIfAborted();
      this.attention.requireAdmissionFence(generation);
      if (!this.workspace.editorRevisionMatches(this.name, doc.version, doc.epoch))
        throw expiredRevision();
      const anchor = action === 'extend' ? (this.anchor ?? this.selection.offset) : offset;
      this.anchor = anchor;
      this.selection = { offset: Math.min(offset, anchor), length: Math.abs(anchor - offset) };
      return { selection: this.selection };
    }
    if (action !== 'insert' || typeof text !== 'string') throw Error('Invalid editor action.');
    const result = await this.render({ ...request, action: 'insert', insert: text }, signal);
    signal?.throwIfAborted();
    this.attention.requireAdmissionFence(generation);
    const { version } = await this.edit(
      this.name,
      doc.version,
      result.body,
      this.epoch,
      generation,
      signal,
    );
    this.version = version;
    this.anchor = result.offset;
    this.selection = { offset: result.offset, length: 0 };
    return { version, selection: this.selection };
  }
}
