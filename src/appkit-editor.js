import { randomUUID } from 'node:crypto';
import { runWorkspaceHelper } from './workspace-helper.js';
import { fileURLToPath } from 'node:url';
import { AttentionFirewall } from './attention-firewall.js';
import { CoordinationError } from '../extension/errors.js';
export const editorBinary = fileURLToPath(
  new URL('../artifacts/native/staged-editor', import.meta.url),
);
export const maximumEditorHeight = 10_000_000;
function expiredRevision() {
  return new CoordinationError(
    'OBSERVATION_REQUIRED',
    'Editor frame expired after an ownership or version change. Capture a fresh editor frame.',
  );
}
const helperFailures = Object.freeze({
  timeout: ['EDITOR_RENDER_TIMEOUT', 'Native editor rendering exceeded its bounded time limit.'],
  unavailable: ['EDITOR_RENDER_UNAVAILABLE', 'The native editor helper is unavailable.'],
  output_limit: ['EDITOR_OUTPUT_LIMIT', 'Native editor output exceeded its bounded size.'],
  rejected: ['EDITOR_RENDER_REJECTED', 'The native editor rejected the staged render request.'],
  transport: ['EDITOR_RENDER_FAILED', 'The native editor helper did not complete.'],
  protocol: ['EDITOR_PROTOCOL_INVALID', 'The native editor returned an invalid result.'],
});
function renderFailure(kind) {
  const [code, message] = helperFailures[kind] ?? helperFailures.transport;
  return new CoordinationError(code, message, {
    recovery:
      'No staged edit was committed. Capture a fresh editor frame before another operation.',
  });
}
function editorBitmap(data) {
  if (
    typeof data !== 'string' ||
    data.length > 2796204 ||
    data.length % 4 !== 0 ||
    !/^iVBORw0KGgo[A-Za-z0-9+/]*={0,2}$/.test(data)
  )
    return false;
  const bytes = Buffer.from(data, 'base64');
  return (
    bytes.length > 45 &&
    bytes.length <= 2097152 &&
    bytes.readUInt32BE(8) === 13 &&
    bytes.toString('latin1', 12, 16) === 'IHDR' &&
    bytes.readUInt32BE(16) === 1000 &&
    bytes.readUInt32BE(20) === 760 &&
    bytes.subarray(-12).toString('hex') === '0000000049454e44ae426082'
  );
}
function validateRender(value, request) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw renderFailure('protocol');
  const integer = (n, max) => Number.isSafeInteger(n) && n >= 0 && n <= max;
  const shape = (keys) => Object.keys(value).sort().join(',') === keys.sort().join(',');
  if (request.action === 'observe') {
    if (
      !shape(['data', 'top', 'height']) ||
      !editorBitmap(value.data) ||
      !integer(value.top, maximumEditorHeight) ||
      !integer(value.height, maximumEditorHeight) ||
      value.height < 760 ||
      value.top !== Math.min(request.top, value.height - 760)
    )
      throw renderFailure('protocol');
  } else if (request.action === 'hit') {
    if (
      !shape(['offset', 'top']) ||
      !integer(value.offset, request.body.length) ||
      value.top !== request.top ||
      // The workspace accepts well-formed UTF-16. Never split a surrogate pair.
      /[\uDC00-\uDFFF]/.test(request.body.charAt(value.offset))
    )
      throw renderFailure('protocol');
  } else if (request.action === 'insert') {
    if (
      !shape(['body', 'offset']) ||
      typeof value.body !== 'string' ||
      Buffer.byteLength(value.body) > 65536 ||
      value.offset !== request.offset + request.insert.length ||
      value.body !==
        request.body.slice(0, request.offset) +
          request.insert +
          request.body.slice(request.offset + request.length)
    )
      throw renderFailure('protocol');
  } else throw renderFailure('protocol');
  return value;
}
export class AppKitEditor {
  constructor(
    workspace,
    edit = (name, version, body, epoch) => workspace.edit(name, version, body, false, epoch),
    attention = new AttentionFirewall('workspace'),
    helper = runWorkspaceHelper,
  ) {
    this.workspace = workspace;
    this.edit = edit;
    this.attention = attention;
    this.helper = helper;
  }
  async render(request, signal) {
    const result = await this.helper(editorBinary, [], {
      input: JSON.stringify(request),
      signal,
      timeout: 3000,
      diagnostic: true,
      env: {},
      encoding: 'utf8',
      maxBuffer: 4 * 1024 * 1024,
    }).catch((error) => {
      if (error instanceof CoordinationError && error.details.code === 'OPERATION_CANCELLED')
        throw error;
      throw renderFailure('transport');
    });
    if (result.status !== 0) throw renderFailure(result.failure);
    let value;
    try {
      value = JSON.parse(result.stdout);
    } catch {
      throw renderFailure('protocol');
    }
    return validateRender(value, request);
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
