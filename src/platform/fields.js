const object = (v, keys) => {
  if (
    !v ||
    typeof v !== 'object' ||
    Array.isArray(v) ||
    Object.keys(v).some((k) => !keys.includes(k))
  )
    throw Error('Invalid collection field');
};
const name = (v) => typeof v === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(v);
export function validateFields(fields) {
  if (!Array.isArray(fields) || !fields.length || fields.length > 16)
    throw Error('Invalid collection field');
  const clean = fields.map((f) => {
    object(f, ['name', 'role', 'type', 'index', 'required', 'prefix']);
    const { name: n, role, type, index = 0, required = true, prefix } = f;
    if (
      !name(n) ||
      ['constructor', '__proto__', 'prototype'].includes(n) ||
      (prefix !== undefined &&
        (f.index !== undefined ||
          typeof prefix !== 'string' ||
          prefix.length < 1 ||
          prefix.length > 120 ||
          /[\p{Cc}\p{Cf}]/u.test(prefix) ||
          prefix !== prefix.trim().replace(/\s+/gu, ' '))) ||
      !['heading', 'text', 'listitem', 'cell', 'status', 'link'].includes(role) ||
      !['string', 'number', 'boolean'].includes(type) ||
      !Number.isInteger(index) ||
      index < 0 ||
      index > 95 ||
      typeof required !== 'boolean'
    )
      throw Error('Invalid collection field');
    return { name: n, role, type, ...(prefix === undefined ? { index } : { prefix }), required };
  });
  if (new Set(clean.map((f) => f.name)).size !== clean.length)
    throw Error('Duplicate collection field');
  return clean;
}
export function collectionResult(observation, fields, origin) {
  if (
    observation?.origin !== origin ||
    !Array.isArray(observation.items) ||
    observation.items.length > 96
  )
    throw Error('Invalid observation');
  const result = Object.create(null);
  for (const field of fields) {
    const items = observation.items.filter((i) => i.role === field.role);
    let value;
    if (field.prefix !== undefined) {
      const start = field.prefix + ' ';
      const matching = items.filter((i) => typeof i.name === 'string' && i.name.startsWith(start));
      if (observation.truncated || matching.length > 1)
        throw Object.assign(Error('Field not unique'), { code: 'FIELD_NOT_READY' });
      value = matching[0]?.name.slice(start.length);
    } else value = items[field.index]?.name;
    if (value === undefined) {
      if (field.required)
        throw Object.assign(Error('Required field absent'), { code: 'FIELD_NOT_READY' });
      result[field.name] = null;
      continue;
    }
    if (typeof value !== 'string' || value.length > 160) throw Error('Invalid observation value');
    if (field.type === 'string') result[field.name] = value;
    else if (field.type === 'number') {
      if (
        !/^-?(?:\d+\.?\d*|\.\d+)$/.test(value) ||
        !Number.isFinite(Number(value)) ||
        (Number.isInteger(Number(value)) && !Number.isSafeInteger(Number(value)))
      )
        throw Object.assign(Error('Field type mismatch'), { code: 'FIELD_NOT_READY' });
      result[field.name] = Number(value);
    } else {
      if (!['true', 'false'].includes(value))
        throw Object.assign(Error('Field type mismatch'), { code: 'FIELD_NOT_READY' });
      result[field.name] = value === 'true';
    }
  }
  return result;
}
// Article membership is supplied by the trusted browser reader, never by a model.
export function validateRecords(records) {
  object(records, ['container', 'limit']);
  if (
    Object.keys(records).length !== 2 ||
    records.container !== 'article' ||
    !Number.isInteger(records.limit) ||
    records.limit < 1 ||
    records.limit > 16
  )
    throw Error('Invalid collection records');
  return Object.freeze({ container: 'article', limit: records.limit });
}
export function validateRecordFields(fields) {
  if (!Array.isArray(fields) || fields.length < 2 || fields.length > 16)
    throw Error('Invalid record fields');
  const headings = fields.filter((f) => f?.role === 'heading');
  if (
    headings.length !== 1 ||
    headings[0].type !== 'string' ||
    headings[0].prefix !== undefined ||
    (headings[0].index !== undefined && headings[0].index !== 0)
  )
    throw Error('Invalid record heading');
  for (const field of fields) {
    if (
      field?.required === false ||
      (field?.role !== 'heading' && (field?.prefix === undefined || field?.index !== undefined))
    )
      throw Error('Invalid record field');
  }
  const clean = validateFields(fields);
  const prefixes = clean.filter((f) => f.role !== 'heading').map((f) => f.prefix);
  if (
    prefixes.some((prefix, i) =>
      prefixes.some(
        (other, j) =>
          i !== j && (prefix === other || prefix.startsWith(other) || other.startsWith(prefix)),
      ),
    )
  )
    throw Error('Overlapping record prefixes');
  return Object.freeze(clean.map((field) => Object.freeze(field)));
}
export function recordResult(observation, fields, origin, records) {
  const config = validateRecords(records),
    selected = validateRecordFields(fields);
  const bad = () => {
    throw Object.assign(Error('Record evidence not ready'), { code: 'FIELD_NOT_READY' });
  };
  if (
    observation?.origin !== origin ||
    observation.truncated !== false ||
    !Array.isArray(observation.items) ||
    !observation.items.length ||
    observation.items.length > 96 ||
    !Array.isArray(observation.groupSizes) ||
    !observation.groupSizes.length ||
    observation.groupSizes.length > config.limit
  )
    bad();
  const sizes = observation.groupSizes;
  if (
    sizes.some((n) => !Number.isInteger(n) || n < 1 || n > 96) ||
    sizes.reduce((a, b) => a + b, 0) !== observation.items.length
  )
    bad();
  const refs = new Set(),
    roles = new Set(selected.map((f) => f.role));
  for (const item of observation.items) {
    if (
      !item ||
      typeof item !== 'object' ||
      Array.isArray(item) ||
      !roles.has(item.role) ||
      typeof item.ref !== 'string' ||
      !/^[0-9a-f]{32}$/.test(item.ref) ||
      refs.has(item.ref) ||
      typeof item.name !== 'string' ||
      !item.name.length ||
      item.name.length > 160 ||
      /[\p{Cc}\p{Cf}]/u.test(item.name) ||
      item.name !== item.name.trim().replace(/\s+/gu, ' ')
    )
      bad();
    refs.add(item.ref);
  }
  const output = [];
  let offset = 0;
  for (const size of sizes) {
    const items = observation.items.slice(offset, offset + size);
    offset += size;
    if (items.filter((i) => i.role === 'heading').length !== 1) bad();
    try {
      output.push(
        Object.freeze(collectionResult({ origin, items, truncated: false }, selected, origin)),
      );
    } catch {
      bad();
    }
  }
  const result = Object.freeze({ extent: 'viewport', records: Object.freeze(output) });
  if (Buffer.byteLength(JSON.stringify(result)) > 65536) bad();
  return result;
}

const fail = (code) => {
  throw Object.assign(Error(code), { code });
};
const plain = (v) =>
  v &&
  typeof v === 'object' &&
  !Array.isArray(v) &&
  [Object.prototype, null].includes(Object.getPrototypeOf(v));
const forbidden = new Set(['__proto__', 'prototype', 'constructor']);
const normalize = (s) => s.replace(/\s+/g, ' ').trim();
const freeze = (v) => {
  if (v && typeof v === 'object') {
    for (const x of Object.values(v)) freeze(x);
    Object.freeze(v);
  }
  return v;
};
export function compileExtraction(input) {
  let properties = 0;
  const build = (s, depth) => {
    if (
      !plain(s) ||
      depth > 4 ||
      !['object', 'array', 'string', 'number', 'integer', 'boolean'].includes(s.type)
    )
      fail('EXTRACTION_UNSUPPORTED');
    const keys = {
      object: ['type', 'properties', 'required', 'additionalProperties'],
      array: ['type', 'items', 'maxItems'],
      string: ['type', 'maxLength'],
      number: ['type'],
      integer: ['type'],
      boolean: ['type'],
    }[s.type];
    if (Object.keys(s).some((k) => !keys.includes(k))) fail('EXTRACTION_UNSUPPORTED');
    if (s.type === 'object') {
      if (!plain(s.properties) || s.additionalProperties !== false || !Array.isArray(s.required))
        fail('EXTRACTION_UNSUPPORTED');
      const names = Object.keys(s.properties);
      properties += names.length;
      if (
        properties > 64 ||
        names.some((k) => forbidden.has(k) || !/^[a-zA-Z][a-zA-Z0-9_]{0,63}$/.test(k)) ||
        names.length !== s.required.length ||
        new Set(s.required).size !== names.length ||
        names.some((k) => !s.required.includes(k))
      )
        fail('EXTRACTION_UNSUPPORTED');
      return {
        type: 'object',
        properties: Object.fromEntries(names.map((k) => [k, build(s.properties[k], depth + 1)])),
        required: [...names],
        additionalProperties: false,
      };
    }
    if (s.type === 'array') {
      const maxItems = s.maxItems ?? 32;
      if (!Number.isInteger(maxItems) || maxItems < 1 || maxItems > 96)
        fail('EXTRACTION_UNSUPPORTED');
      return { type: 'array', items: build(s.items, depth + 1), maxItems };
    }
    if (s.type === 'string') {
      const maxLength = s.maxLength ?? 160;
      if (!Number.isInteger(maxLength) || maxLength < 1 || maxLength > 160)
        fail('EXTRACTION_UNSUPPORTED');
      return { type: 'string', maxLength };
    }
    return { type: s.type };
  };
  const schema = freeze(build(input, 0));
  if (schema.type !== 'object') fail('EXTRACTION_UNSUPPORTED');
  return Object.freeze({
    schema,
    parse(output, items) {
      if (
        !Array.isArray(items) ||
        items.length > 96 ||
        items.some(
          (i) =>
            !plain(i) ||
            typeof i.name !== 'string' ||
            i.name.length > 160 ||
            /[\p{Cf}]/u.test(i.name),
        )
      )
        fail('EXTRACTION_INVALID');
      const texts = items.map((i) => normalize(i.name));
      let nodes = 0,
        bytes = 0;
      const parse = (v, s) => {
        if (++nodes > 1024) fail('EXTRACTION_INVALID');
        if (s.type === 'object') {
          if (
            !plain(v) ||
            Object.keys(v).length !== s.required.length ||
            Object.keys(v).some((k) => !Object.hasOwn(s.properties, k))
          )
            fail('EXTRACTION_INVALID');
          const out = Object.create(null);
          for (const k of s.required) {
            if (!Object.hasOwn(v, k)) fail('EXTRACTION_INVALID');
            out[k] = parse(v[k], s.properties[k]);
          }
          return Object.freeze(out);
        }
        if (s.type === 'array') {
          if (!Array.isArray(v) || v.length > s.maxItems) fail('EXTRACTION_INVALID');
          return Object.freeze(v.map((x) => parse(x, s.items)));
        }
        if (
          (s.type === 'string' &&
            (typeof v !== 'string' ||
              !normalize(v) ||
              v.length > s.maxLength ||
              /[\p{Cf}]/u.test(v))) ||
          (['number', 'integer'].includes(s.type) &&
            (typeof v !== 'number' ||
              !Number.isFinite(v) ||
              (Number.isInteger(v) && !Number.isSafeInteger(v)))) ||
          (s.type === 'boolean' && typeof v !== 'boolean')
        )
          fail('EXTRACTION_INVALID');
        const literal = normalize(String(v));
        bytes += literal.length;
        if (bytes > 16384) fail('EXTRACTION_INVALID');
        const grounded = texts.some((t) => {
          let offset = t.indexOf(literal);
          while (offset >= 0) {
            const before = t[offset - 1] || '',
              after = t[offset + literal.length] || '';
            const word = /[\p{L}\p{N}\p{M}_]/u;
            const numeric = /[\p{L}\p{N}\p{M}_.+,\-/:％%‰−–—'’]/u;
            const left =
              s.type === 'number' || s.type === 'integer'
                ? numeric.test(before)
                : word.test(literal[0]) && word.test(before);
            const right =
              s.type === 'number' || s.type === 'integer'
                ? numeric.test(after)
                : word.test(literal.at(-1)) && word.test(after);
            const grouped =
              ['number', 'integer'].includes(s.type) &&
              (/[\p{N}]\s+$/u.test(t.slice(0, offset)) ||
                /^\s+[\p{N}]/u.test(t.slice(offset + literal.length)));
            if (!left && !right && !grouped) return true;
            offset = t.indexOf(literal, offset + 1);
          }
          return false;
        });
        if (!grounded) fail('UNGROUNDED_RESULT');
        return v;
      };
      return parse(output, schema);
    },
  });
}
