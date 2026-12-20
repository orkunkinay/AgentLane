import { existsSync, statSync, readFileSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
export function assertPrivateDisplay() {
  if (
    process.platform !== 'linux' ||
    !existsSync('/.dockerenv') ||
    process.env.AGENTLANE_PRIVATE_DISPLAY !== '1' ||
    process.env.DISPLAY !== ':99' ||
    !existsSync('/run/agentlane-attention-test') ||
    statSync('/run/agentlane-attention-test').uid !== 0 ||
    process.getuid() === 0
  )
    throw Error('This experiment requires its dedicated non-root private-display container');
}

export function assertEditingDisplay() {
  assertPrivateDisplay();
  if (
    process.env.AGENTLANE_ATTENTION_EDITING !== '1' ||
    !Object.values(networkInterfaces())
      .flat()
      .every((row) => row.internal)
  )
    throw Error('Explicit private editing fixture required');
  const mounts = readFileSync('/proc/self/mountinfo', 'utf8').split('\n');
  for (const path of ['/tmp', '/tmp/.X11-unix'])
    if (!mounts.some((line) => line.split(' ')[4] === path && line.includes(' - tmpfs ')))
      throw Error('Dedicated private display tmpfs required');
  if (mounts.some((line) => line.split(' ')[4]?.startsWith('/tmp/.X11-unix/')))
    throw Error('Nested display mounts are forbidden');
}
