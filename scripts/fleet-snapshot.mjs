// Optional stopped-queue utility. Importing performs no I/O.
import { DatabaseSync } from 'node:sqlite';
import {
  constants,
  openSync,
  closeSync,
  fstatSync,
  lstatSync,
  readdirSync,
  mkdirSync,
  realpathSync,
  mkdtempSync,
  rmSync,
  chmodSync,
  linkSync,
  unlinkSync,
  fsyncSync,
  readSync,
  writeSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve, isAbsolute, relative } from 'node:path';
import { createHash } from 'node:crypto';
const fail = () => {
  throw Error('SNAPSHOT_REFUSED');
};
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
// Fingerprint normalization only. Existing workers remain the authority for
// destination validation. Matching the retained fingerprint grants no new access.
function configuration(input) {
  const keys = [
    'tenant',
    'origin',
    'proxy',
    'directory',
    'capacity',
    'paths',
    'leaseMs',
    'maxJobs',
  ];
  if (!input || Array.isArray(input) || Object.keys(input).some((key) => !keys.includes(key)))
    fail();
  const {
    tenant,
    origin,
    proxy,
    directory,
    capacity,
    paths,
    leaseMs = 30000,
    maxJobs = 4096,
  } = input;
  if (
    typeof tenant !== 'string' ||
    !/^[a-zA-Z0-9_-]{1,128}$/.test(tenant) ||
    typeof directory !== 'string' ||
    !isAbsolute(directory) ||
    directory !== resolve(directory) ||
    !Number.isInteger(capacity) ||
    capacity < 1 ||
    capacity > 16 ||
    !Number.isInteger(leaseMs) ||
    leaseMs < 1000 ||
    leaseMs > 300000 ||
    !Number.isInteger(maxJobs) ||
    maxJobs < 1 ||
    maxJobs > 10000 ||
    typeof origin !== 'string' ||
    typeof proxy !== 'string'
  )
    fail();
  const site = new URL(origin),
    relay = new URL(proxy);
  if (
    site.origin !== origin ||
    site.protocol !== 'https:' ||
    site.username ||
    site.password ||
    relay.origin !== proxy ||
    relay.protocol !== 'http:' ||
    !relay.port ||
    relay.username ||
    relay.password
  )
    fail();
  if (
    !Array.isArray(paths) ||
    !paths.length ||
    paths.length > 128 ||
    new Set(paths).size !== paths.length
  )
    fail();
  for (const path of paths) {
    if (
      typeof path !== 'string' ||
      !path.startsWith('/') ||
      path.length > 2048 ||
      /[%?#\\\u0000-\u0020]/.test(path)
    )
      fail();
    const url = new URL(path, origin);
    if (url.origin !== origin || url.pathname !== path) fail();
  }
  return {
    tenant,
    origin,
    proxy: relay.origin,
    directory,
    capacity,
    paths: [...paths].sort(),
    leaseMs,
    maxJobs,
  };
}
const configHash = (config) => sha(Buffer.from(JSON.stringify(configuration(config))));
function directory(path) {
  if (!isAbsolute(path)) fail();
  const s = lstatSync(path);
  if (!s.isDirectory() || s.isSymbolicLink() || s.uid !== process.getuid() || s.mode & 0o077)
    fail();
}
function file(path, max = 65536) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const s = fstatSync(fd);
    if (
      !s.isFile() ||
      s.nlink !== 1 ||
      s.uid !== process.getuid() ||
      s.mode & 0o077 ||
      s.size > max
    )
      fail();
    const buffer = Buffer.alloc(max + 1);
    let used = 0,
      n;
    while (used < buffer.length && (n = readSync(fd, buffer, used, buffer.length - used, null)))
      used += n;
    if (used > max) fail();
    return buffer.subarray(0, used);
  } finally {
    closeSync(fd);
  }
}
function fingerprint(path, destination) {
  const source = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  let output;
  try {
    const stat = fstatSync(source);
    if (
      !stat.isFile() ||
      stat.nlink !== 1 ||
      stat.uid !== process.getuid() ||
      stat.mode & 0o077 ||
      !Number.isSafeInteger(stat.size) ||
      stat.size < 0
    )
      fail();
    if (destination) output = openSync(destination, 'wx', 0o600);
    const hash = createHash('sha256'),
      buffer = Buffer.alloc(65536);
    let size = 0,
      n;
    while ((n = readSync(source, buffer, 0, buffer.length, null))) {
      size += n;
      if (size > stat.size) fail();
      hash.update(buffer.subarray(0, n));
      if (output !== undefined) {
        let offset = 0;
        while (offset < n) offset += writeSync(output, buffer, offset, n - offset);
      }
    }
    if (size !== stat.size) fail();
    if (output !== undefined) fsyncSync(output);
    return { bytes: size, sha256: hash.digest('hex') };
  } finally {
    closeSync(source);
    if (output !== undefined) closeSync(output);
  }
}
function noLinks(path) {
  for (let current = resolve(path); current !== dirname(current); current = dirname(current))
    if (lstatSync(current).isSymbolicLink()) fail();
}
function safeDatabase(path) {
  fingerprint(path);
  for (const suffix of ['-wal', '-shm', '-journal'])
    try {
      fingerprint(path + suffix);
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
    }
}
function checked(db, config) {
  if (db.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok') fail();
  const g = db.prepare('SELECT * FROM grant_record').get();
  if (
    g.tenant !== config.tenant ||
    g.hash !== configHash(config) ||
    g.capacity !== config.capacity ||
    g.max_jobs !== config.maxJobs ||
    g.lease_ms !== config.leaseMs ||
    (!g.paused && !g.revoked) ||
    db
      .prepare(
        "SELECT 1 FROM jobs WHERE state='running' OR token IS NOT NULL OR expires IS NOT NULL LIMIT 1",
      )
      .get()
  )
    fail();
  return g;
}
function syncDirectory(path) {
  const fd = openSync(path, 'r');
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}
function publish(stage, target, names) {
  for (const name of names) {
    const path = join(stage, name);
    const fd = openSync(path, 'r');
    try {
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    linkSync(path, join(target, name));
    unlinkSync(path);
  }
  const fd = openSync(target, 'r');
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}
export function fleetSnapshot({ action, configPath, source, target, expectedDigest, stopped }) {
  if (
    !stopped ||
    !['backup', 'restore'].includes(action) ||
    ![configPath, source, target].every(
      (path) => typeof path === 'string' && isAbsolute(path) && path === resolve(path),
    ) ||
    resolve(source) === resolve(target)
  )
    fail();
  noLinks(configPath);
  noLinks(source);
  noLinks(dirname(target));
  const relation = relative(source, target);
  if (relation !== '..' && !relation.startsWith('../')) fail();
  const config = configuration(JSON.parse(file(configPath, 65536).toString('utf8')));
  directory(source);
  directory(dirname(target));
  if (action === 'backup' && resolve(source) !== resolve(config.directory)) fail();
  if (
    action === 'restore' &&
    (resolve(target) !== resolve(config.directory) || !/^[a-f0-9]{64}$/.test(expectedDigest))
  )
    fail();
  // Exclusive root reservation and hard-link publication never replace a target.
  mkdirSync(target, { mode: 0o700 });
  syncDirectory(dirname(target));
  const stage = mkdtempSync(join(target, '.stage-'));
  let db;
  try {
    if (action === 'backup') {
      const path = join(source, 'fleet.sqlite');
      safeDatabase(path); // Check descriptors before SQLite opens.
      db = new DatabaseSync(path, { readOnly: true });
      checked(db, config);
      closeSync(openSync(join(stage, 'fleet.sqlite'), 'wx', 0o600));
      db.prepare('VACUUM INTO ?').run(join(stage, 'fleet.sqlite'));
      checked(db, config);
      db.close();
      db = undefined;
    } else {
      if (readdirSync(source).sort().join(',') !== 'fleet.sqlite,manifest.json') fail();
      const raw = file(join(source, 'manifest.json'), 65536);
      if (sha(raw) !== expectedDigest) fail();
      const m = JSON.parse(raw);
      if (
        !m ||
        Object.keys(m).sort().join(',') !==
          'bytes,configuration,createdAt,file,format,sha256,tenant' ||
        !Number.isSafeInteger(m.bytes) ||
        m.bytes <= 0 ||
        !Number.isSafeInteger(m.createdAt) ||
        m.createdAt <= 0 ||
        m.format !== 1 ||
        m.configuration !== configHash(config) ||
        m.tenant !== config.tenant ||
        m.file !== 'fleet.sqlite' ||
        !/^[a-f0-9]{64}$/.test(m.sha256)
      )
        fail();
      const copied = fingerprint(join(source, 'fleet.sqlite'), join(stage, 'fleet.sqlite'));
      if (copied.bytes !== m.bytes || copied.sha256 !== m.sha256) fail();
    }
    chmodSync(join(stage, 'fleet.sqlite'), 0o600);
    db = new DatabaseSync(join(stage, 'fleet.sqlite'));
    checked(db, config);
    db.exec(
      'PRAGMA synchronous=FULL; PRAGMA journal_mode=DELETE; BEGIN IMMEDIATE; UPDATE grant_record SET paused=1; COMMIT;',
    );
    checked(db, config);
    db.close();
    db = undefined;
    const copied = fingerprint(join(stage, 'fleet.sqlite'));
    const manifest = {
      format: 1,
      configuration: configHash(config),
      tenant: config.tenant,
      file: 'fleet.sqlite',
      bytes: copied.bytes,
      sha256: copied.sha256,
      createdAt: Date.now(),
    };
    const encoded = Buffer.from(JSON.stringify(manifest) + '\n');
    writeFileSync(join(stage, 'manifest.json'), encoded, { flag: 'wx', mode: 0o600 });
    publish(stage, target, ['fleet.sqlite', 'manifest.json']);
    return {
      ok: true,
      action,
      paused: true,
      manifestSha256: sha(encoded),
      requiresExternalReview: true,
    };
  } finally {
    db?.close();
    rmSync(stage, { recursive: true, force: true });
    syncDirectory(target);
  }
}
// This stopped-queue recovery utility must also work as a standalone file.
const entry = process.argv[1];
if (
  import.meta.main ??
  (entry &&
    isAbsolute(entry) &&
    (entry === import.meta.filename || realpathSync(entry) === import.meta.filename))
) {
  const [action, configPath, source, target, digestOrFlag, flag, ...extra] = process.argv.slice(2);
  try {
    if (extra.length) fail();
    const stopped =
      action === 'backup'
        ? digestOrFlag === '--stopped' && flag === undefined
        : flag === '--stopped';
    console.log(
      JSON.stringify(
        fleetSnapshot({
          action,
          configPath,
          source,
          target,
          expectedDigest: action === 'restore' ? digestOrFlag : undefined,
          stopped,
        }),
      ),
    );
  } catch {
    console.error(JSON.stringify({ ok: false, code: 'SNAPSHOT_REFUSED' }));
    process.exitCode = 1;
  }
}
