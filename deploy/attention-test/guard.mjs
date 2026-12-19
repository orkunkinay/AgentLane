import { existsSync, statSync } from 'node:fs';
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
