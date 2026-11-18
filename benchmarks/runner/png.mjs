import { inflateSync } from 'node:zlib';
// Bounded RGB/RGBA PNG decoder for real screenshot pixel checks. Palette/interlaced
// encodings are explicit infrastructure errors, never counted as tool failures.
export function pixelCheck(bytes, expected) {
  const b = Buffer.from(bytes);
  if (b.length > 32 * 1024 * 1024 || b.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a')
    throw Error('Not a bounded PNG image');
  let width, height, channels;
  const parts = [];
  for (let at = 8; at + 12 <= b.length;) {
    const n = b.readUInt32BE(at),
      type = b.toString('ascii', at + 4, at + 8);
    if (at + n + 12 > b.length) throw Error('Truncated PNG');
    const data = b.subarray(at + 8, at + 8 + n);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      channels = data[9] === 2 ? 3 : data[9] === 6 ? 4 : 0;
      if (
        data[8] !== 8 ||
        data[12] !== 0 ||
        !channels ||
        width > 4096 ||
        height > 4096 ||
        width < 9 ||
        height < 9
      )
        throw Error('Unsupported PNG encoding/dimensions');
    }
    if (type === 'IDAT') parts.push(data);
    at += n + 12;
  }
  if (!channels) throw Error('Missing PNG header');
  const stride = width * channels,
    raw = inflateSync(Buffer.concat(parts), { maxOutputLength: (stride + 1) * height }),
    rows = [];
  if (raw.length !== (stride + 1) * height) throw Error('Bad PNG scanline size');
  const paeth = (a, b, c) => {
    const p = a + b - c,
      pa = Math.abs(p - a),
      pb = Math.abs(p - b),
      pc = Math.abs(p - c);
    return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
  };
  for (let y = 0; y <= 8; y++) {
    const row = Buffer.alloc(stride),
      filter = raw[y * (stride + 1)];
    for (let x = 0; x < stride; x++) {
      const v = raw[y * (stride + 1) + x + 1],
        a = x >= channels ? row[x - channels] : 0,
        up = rows[y - 1]?.[x] || 0,
        c = x >= channels ? rows[y - 1]?.[x - channels] || 0 : 0;
      const add = [0, a, up, Math.floor((a + up) / 2), paeth(a, up, c)][filter];
      if (add === undefined) throw Error('Unknown PNG filter');
      row[x] = (v + add) & 255;
    }
    rows.push(row);
  }
  const actual = [...rows[8].subarray(8 * channels, 8 * channels + 3)];
  return {
    width,
    height,
    bytes: b.length,
    actual,
    expected,
    exact: actual.every((v, i) => v === expected[i]),
    maxChannelError: Math.max(...actual.map((v, i) => Math.abs(v - expected[i]))),
    identityTolerance: 6,
    correct: actual.every((v, i) => Math.abs(v - expected[i]) <= 6),
  };
}
