import { readFile, writeFile, mkdir, cp, access } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
const exec = promisify(execFile);
export const root = resolve(import.meta.dirname, '../..');
export const cache = join(root, 'artifacts/benchmark-cache');
export const npmRoot = join(cache, 'npm/node_modules');
export const python = join(cache, 'python/bin/python');
export async function prepare(ids, offline = false, skipBrowser = false) {
  const result = {};
  await mkdir(cache, { recursive: true });
  if (!skipBrowser) {
    try {
      const { chromium } = await import('playwright');
      await access(chromium.executablePath());
    } catch {
      if (offline) throw Error('Offline cache missing Playwright browser');
      await exec(
        process.execPath,
        [join(root, 'node_modules/playwright/cli.js'), 'install', 'chromium'],
        { timeout: 300000, maxBuffer: 1024 * 1024 },
      );
    }
  }
  const deps = join(root, 'benchmarks/dependencies');
  const digest = createHash('sha256')
    .update(await readFile(join(deps, 'package-lock.json')))
    .digest('hex');
  if (ids.some((id) => ['playwright-mcp', 'chrome-devtools-mcp', 'stagehand'].includes(id))) {
    try {
      const marker = await readFile(join(cache, 'npm/lock.sha256'), 'utf8').catch(() => null);
      // Adopt only a cache whose actual lock matches the tracked lock; npm ci is the canonical preparation.
      if (marker !== digest) {
        if (offline) throw Error('Offline npm lock cache missing/mismatched');
        await mkdir(join(cache, 'npm'), { recursive: true });
        for (const n of ['package.json', 'package-lock.json'])
          await cp(join(deps, n), join(cache, 'npm', n));
        await exec('npm', ['ci', '--no-audit', '--no-fund', '--prefix', join(cache, 'npm')], {
          timeout: 300000,
          maxBuffer: 1024 * 1024,
        });
        await writeFile(join(cache, 'npm/lock.sha256'), digest);
      }
      for (const id of ids.filter((id) =>
        ['playwright-mcp', 'chrome-devtools-mcp', 'stagehand'].includes(id),
      ))
        result[id] = { status: 'PASS', lockSha256: digest };
    } catch (e) {
      for (const id of ids.filter((id) =>
        ['playwright-mcp', 'chrome-devtools-mcp', 'stagehand'].includes(id),
      ))
        result[id] = {
          status: 'ERROR',
          reason: 'Dependency preparation: ' + e.message.slice(0, 600),
        };
    }
  }
  if (ids.includes('browser-use')) {
    try {
      const req = join(deps, 'browser-use.requirements.txt'),
        hash = createHash('sha256')
          .update(await readFile(req))
          .digest('hex');
      const marker = await readFile(join(cache, 'python/lock.sha256'), 'utf8').catch(() => null);
      if (marker !== hash) {
        if (offline) throw Error('Offline Python cache missing/mismatched');
        const { stdout } = await exec('python3', [
          '-c',
          'import sys; assert sys.version_info >= (3,11); print(sys.version)',
        ]);
        await exec('python3', ['-m', 'venv', join(cache, 'python')]);
        await exec(python, ['-m', 'pip', 'install', '--require-hashes', '-r', req], {
          timeout: 300000,
          maxBuffer: 1024 * 1024,
        });
        await writeFile(join(cache, 'python/lock.sha256'), hash);
        result.pythonRuntime = stdout.trim();
      }
      result['browser-use'] = { status: 'PASS', lockSha256: hash };
    } catch (e) {
      result['browser-use'] = {
        status: 'ERROR',
        reason: 'Dependency preparation: ' + e.message.slice(0, 600),
      };
    }
  }
  const packages = {
    'playwright-mcp': '@playwright/mcp',
    'chrome-devtools-mcp': 'chrome-devtools-mcp',
    stagehand: '@browserbasehq/stagehand',
  };
  const expected = {
    'playwright-mcp': '0.0.85',
    'chrome-devtools-mcp': '1.13.0',
    stagehand: '4.4.0',
  };
  for (const id of ids.filter((id) => packages[id]))
    if (result[id]?.status === 'PASS') {
      const observed = JSON.parse(
        await readFile(join(npmRoot, packages[id], 'package.json'), 'utf8'),
      ).version;
      result[id].observedVersion = observed;
      if (observed !== expected[id])
        result[id] = { status: 'ERROR', reason: 'Installed version does not match benchmark lock' };
    }
  if (result['browser-use']?.status === 'PASS') {
    const { stdout } = await exec(python, [
      '-c',
      'import sys,importlib.metadata; print(sys.version.split()[0]); print(importlib.metadata.version("browser-use"))',
    ]);
    result['browser-use'].pythonVersion = stdout.trim().split('\n')[0];
    result['browser-use'].observedVersion = stdout.trim().split('\n')[1];
    if (result['browser-use'].observedVersion !== '1.0.6')
      result['browser-use'] = {
        status: 'ERROR',
        reason: 'Installed Python distribution does not match lock',
      };
  }
  return result;
}
