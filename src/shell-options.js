// These arguments are consumed inside the isolated container. No host environment is inherited.
export function shellCommand(flags, options = {}) {
  const entries = Object.entries(options.environment ?? {});
  if (
    entries.length > 16 ||
    entries.some(
      ([k, v]) =>
        !/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(k) ||
        typeof v !== 'string' ||
        v.includes('\0') ||
        Buffer.byteLength(v) > 512,
    )
  )
    throw Error('Invalid container environment.');
  const dir = options.directory;
  if (
    dir !== undefined &&
    (typeof dir !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(dir))
  )
    throw Error('Select one scratch directory name.');
  if (!entries.length && !dir) return ['/bin/sh', flags];
  return [
    '/bin/sh',
    '-c',
    'dir=$1; mode=$2; shift 2; umask 077; mkdir -p "$dir" && cd "$dir" && exec env "$@" /bin/sh "$mode"',
    'agentlane',
    dir ? '/tmp/' + dir : '/tmp',
    flags,
    ...entries.map(([k, v]) => k + '=' + v),
  ];
}
