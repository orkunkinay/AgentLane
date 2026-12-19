// Run fresh children serially and alternate which framework goes first. Never
// pass the parent's secrets, browser profile, proxy credentials or CI override.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { join, resolve, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtemp, mkdir, rm, readFile, writeFile } from 'node:fs/promises';
import { chromium } from 'playwright';
const execute = promisify(execFile);
if (process.env.CI) throw Error('Run locally. This fixture requires the Chromium sandbox.');
const rounds = Number(process.env.AGENTLANE_COMPARISON_ROUNDS ?? 4);
if (!Number.isInteger(rounds) || rounds < 1 || rounds > 12) throw Error('Invalid round count');
const binary = chromium.executablePath();
const [platform, arch] = [process.platform, process.arch];
const report = {
  recorded: new Date().toISOString(),
  platform,
  arch,
  node: process.version,
  browser: (await execute(binary, ['--version'])).stdout.trim(),
  rounds,
  tasksPerProcess: 6,
  realInference: false,
  physicalEffectsMeasured: false,
  billedCost: null,
  results: [],
};
const out = 'artifacts/platform/comparison-paired.json';
await mkdir(dirname(out), { recursive: true });
const prefix = resolve(
  process.env.STAGEHAND_PREFIX ?? 'artifacts/platform-research/stagehand/installed',
);
const pinned = await readFile('experiments/comparison/package-lock.json', 'utf8');
if (pinned !== (await readFile(join(prefix, 'package-lock.json'), 'utf8')))
  throw Error('Install the pinned fixture lock');
const stagehand = JSON.parse(
  await readFile(join(prefix, 'node_modules/@browserbasehq/stagehand/package.json'), 'utf8'),
);
if (stagehand.version !== '4.5.0') throw Error('Unexpected fixture version');
for (let round = 0; round < rounds; round++) {
  for (const tool of round % 2 ? ['agentlane', 'stagehand'] : ['stagehand', 'agentlane']) {
    const home = await mkdtemp(join(tmpdir(), 'pair-'));
    const env = {
      HOME: home,
      PATH: process.env.PATH,
      TMPDIR: home,
      STAGEHAND_PREFIX: prefix,
      AGENTLANE_TEST_CHROME: binary,
      PLAYWRIGHT_BROWSERS_PATH: binary.split(/[/\\]chromium-\d+[/\\]/)[0],
    };
    let result;
    try {
      const { stdout } = await execute(
        process.execPath,
        ['experiments/comparison/' + tool + '.mjs'],
        { env, timeout: 90000 },
      );
      result = JSON.parse(stdout);
    } catch (error) {
      try {
        result = JSON.parse(error.stdout);
      } catch {}
      result = { ...result, success: false, exitCode: error.code ?? null };
      await writeFile(
        'artifacts/platform/paired-' + round + '-' + tool + '.log',
        error.stderr ?? 'Driver failed',
      );
      process.exitCode = 1;
    } finally {
      await rm(home, { recursive: true, force: true });
    }
    report.results.push({ round, tool, ...result });
    console.log({
      round,
      tool,
      success: result.success,
      trials: result.trials?.length,
      ms: result.totalMs,
    });
    await writeFile(out, JSON.stringify(report, null, 2) + '\n');
  }
}
