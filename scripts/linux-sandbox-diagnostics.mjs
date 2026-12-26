// Read-only host facts. This does not launch Chrome or establish sandbox usability.
import { open, lstat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { chromium } from 'playwright';
import { engineRelease } from '../src/platform/engine.js';
import { isEntrypoint } from './entrypoint.mjs';

async function smallFile(path) {
  const handle = await open(path, 'r');
  try {
    const buffer = Buffer.alloc(4097);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    if (bytesRead > 4096) return undefined;
    return buffer.subarray(0, bytesRead).toString('utf8').trim();
  } finally {
    await handle.close();
  }
}
export async function linuxSandboxDiagnostics({
  platform = process.platform,
  read = smallFile,
  stat = lstat,
  executable = chromium.executablePath(),
  pinnedExecutable = join(engineRelease().path, 'chrome-headless-shell'),
} = {}) {
  if (platform !== 'linux') return { schemaVersion: 1, platform, state: 'not-applicable' };
  async function value(path, pattern) {
    try {
      const text = await read(path);
      return typeof text === 'string' && pattern.test(text) ? text : 'unavailable';
    } catch {
      return 'unavailable';
    }
  }
  async function entry(path) {
    try {
      const info = await stat(path);
      return {
        state: info.isFile() && !info.isSymbolicLink() ? 'file' : 'other',
        rootOwned: info.uid === 0,
        mode: (info.mode & 0o7777).toString(8),
      };
    } catch {
      return { state: 'unavailable' };
    }
  }
  return {
    schemaVersion: 1,
    platform,
    state: 'observed',
    apparmorEnabled: await value('/sys/module/apparmor/parameters/enabled', /^[YN]$/),
    restrictedUserNamespaces: await value(
      '/proc/sys/kernel/apparmor_restrict_unprivileged_userns',
      /^[01]$/,
    ),
    unprivilegedUserNamespaces: await value('/proc/sys/kernel/unprivileged_userns_clone', /^[01]$/),
    maximumUserNamespaces: await value('/proc/sys/user/max_user_namespaces', /^\d{1,12}$/),
    // Report metadata only. Executable paths, profile contents and environment values stay private.
    playwrightExecutable: await entry(executable),
    adjacentSandboxHelper: await entry(join(dirname(executable), 'chrome-sandbox')),
    adjacentUnderscoreSandboxHelper: await entry(join(dirname(executable), 'chrome_sandbox')),
    systemSandboxHelper: await entry('/opt/google/chrome/chrome-sandbox'),
    systemChromeApparmorProfile: await entry('/etc/apparmor.d/chrome'),
    pinnedHeadlessExecutable: await entry(pinnedExecutable),
    interpretation:
      'Host facts only. AppArmor attachment, namespace access and browser sandbox operation remain unverified.',
  };
}
if (isEntrypoint(import.meta)) console.log(JSON.stringify(await linuxSandboxDiagnostics()));
