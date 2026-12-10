import { Transform } from 'node:stream';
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
    this.body = Buffer.alloc(0);
    this.bodyBytes = 0;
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

        const end = Math.min(chunk.length, offset + this.expectedBytes - this.bodyBytes);
        const required = this.bodyBytes + end - offset;
        if (required > this.body.length) {
          // Grow from bytes received, not the declared size of a partial frame.
          const capacity = Math.min(this.expectedBytes, Math.max(required, this.body.length * 2));
          const grown = Buffer.alloc(capacity);
          this.body.copy(grown, 0, 0, this.bodyBytes);
          this.body = grown;
        }
        this.bodyBytes += chunk.copy(this.body, this.bodyBytes, offset, end);
        offset = end;
        if (this.bodyBytes === this.expectedBytes) {
          const value = JSON.parse(this.body.subarray(0, this.bodyBytes));
          this.headerBytes = 0;
          this.body = Buffer.alloc(0);
          this.bodyBytes = 0;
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
