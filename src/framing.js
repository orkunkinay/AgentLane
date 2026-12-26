import { Transform } from 'node:stream';
// Includes the terminating newline. Overflow negotiations have a smaller private budget.
export const browserRequestBytes = 128 * 1024;
const empty = Buffer.alloc(0);

class BufferedMessage {
  storage = empty;
  length = 0;

  append(chunk, offset, end, limit) {
    const required = this.length + end - offset;
    if (required > limit) throw Error('Browser bridge message too large');
    if (required > this.storage.length) {
      // Grow from bytes received, not the declared size of a partial frame.
      const grown = Buffer.alloc(Math.min(limit, Math.max(required, this.storage.length * 2)));
      this.storage.copy(grown, 0, 0, this.length);
      this.storage = grown;
    }
    this.length += chunk.copy(this.storage, this.length, offset, end);
  }

  take() {
    const message = this.storage.subarray(0, this.length);
    this.storage = empty;
    this.length = 0;
    return message;
  }
}

export class ReplyLineDecoder {
  constructor(limit = 16 * 1024 * 1024) {
    this.limit = limit;
    this.partial = new BufferedMessage();
  }

  *read(chunk) {
    let offset = 0;
    while (offset < chunk.length) {
      const newline = chunk.indexOf(0x0a, offset);
      if (newline === -1) {
        this.partial.append(chunk, offset, chunk.length, this.limit);
        return;
      }
      if (this.partial.length) {
        this.partial.append(chunk, offset, newline, this.limit);
        yield this.partial.take().toString('utf8');
      } else {
        if (newline - offset > this.limit) throw Error('Browser bridge message too large');
        yield chunk.toString('utf8', offset, newline);
      }
      offset = newline + 1;
    }
  }
}

export function nativeFrame(value) {
  const data = Buffer.from(JSON.stringify(value));
  const size = Buffer.alloc(4);
  size.writeUInt32LE(data.length);
  if (data.length > 1024 * 1024) throw Error('Native outbound message too large');
  return Buffer.concat([size, data]);
}
export class NativeDecoder extends Transform {
  constructor() {
    super({ readableObjectMode: true });
    this.header = Buffer.alloc(4);
    this.headerBytes = 0;
    this.body = new BufferedMessage();
    this.expectedBytes = null;
  }
  _transform(chunk, _, done) {
    try {
      let offset = 0;
      while (offset < chunk.length) {
        if (this.expectedBytes === null) {
          const end = Math.min(chunk.length, offset + this.header.length - this.headerBytes);
          this.headerBytes += chunk.copy(this.header, this.headerBytes, offset, end);
          offset = end;
          if (this.headerBytes < this.header.length) break;
          this.expectedBytes = this.header.readUInt32LE();
          if (this.expectedBytes > 16 * 1024 * 1024)
            throw Error('Native inbound message too large');
        }

        const end = Math.min(chunk.length, offset + this.expectedBytes - this.body.length);
        this.body.append(chunk, offset, end, this.expectedBytes);
        offset = end;
        if (this.body.length === this.expectedBytes) {
          const value = JSON.parse(this.body.take());
          this.headerBytes = 0;
          this.expectedBytes = null;
          this.push(value);
        }
      }
      done();
    } catch (e) {
      done(e);
    }
  }
}
