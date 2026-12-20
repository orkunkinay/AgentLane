import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdir, writeFile } from 'node:fs/promises';
import {
  heldOut,
  roles,
  prompt,
  evidence,
  oracle,
  resolveSelection,
} from './extraction-study-fixtures.mjs';
import { preflight } from './extraction-study.mjs';
import { launchFixture } from '../../src/platform/isolated.js';
import { executionSession } from '../../src/platform/session.js';
export function selectionSchema(candidates) {
  return {
    type: 'object',
    properties: { location: { enum: [null, ...candidates.map((c) => c.id)] } },
    required: ['location'],
    additionalProperties: false,
  };
}
export function validateSelection(candidates, output) {
  if (
    !output ||
    typeof output !== 'object' ||
    Array.isArray(output) ||
    Object.keys(output).length !== 1 ||
    !Object.hasOwn(output, 'location')
  )
    throw Error('SCHEMA_INVALID');
  return resolveSelection(candidates, output.location);
}
const escape = (s) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;');
export async function runStudy({ fake = false, api, models = [], safetySignal }) {
  const frozen = await preflight();
  const report = {
    recorded: new Date().toISOString(),
    fake,
    ...frozen,
    mode: fake ? 'fake-browser-validation' : 'real-local-model-study',
    modelCalls: 0,
    browserProcesses: 1,
    reportedTokens: 0,
    deniedRoleChecks: 0,
    groups: {},
    success: false,
  };
  let current = [];
  const server = createServer((req, res) => {
    res.setHeader('Content-Type', 'text/html');
    res.setHeader('Cache-Control', 'no-store');
    res.end(
      '<!doctype html>' +
        current
          .map((i) =>
            i.role === 'cell'
              ? `<table><tr><td>${escape(i.name)}</td></tr></table>`
              : `<p${i.role === 'status' ? ' role="status"' : ''}>${escape(i.name)}</p>`,
          )
          .join(''),
    );
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const deadline = Date.now() + 900000;
  let session, activeRow;
  const call = async (model, messages, format) => {
    if (
      safetySignal?.aborted ||
      report.modelCalls >= 96 ||
      report.reportedTokens >= 100000 ||
      Date.now() > deadline
    )
      throw Error('AGGREGATE_BUDGET');
    report.modelCalls++;
    let response;
    try {
      response = await api(
        'chat',
        {
          model,
          stream: false,
          think: false,
          keep_alive: '0s',
          messages,
          format,
          options: { temperature: 0, seed: 17, num_ctx: 2048, num_thread: 2, num_predict: 128 },
        },
        AbortSignal.any([
          AbortSignal.timeout(Math.min(30000, deadline - Date.now())),
          ...(safetySignal ? [safetySignal] : []),
        ]),
      );
    } catch {
      throw Error('USAGE_UNKNOWN');
    }
    const usage = {
      inputTokens: response.prompt_eval_count,
      outputTokens: response.eval_count,
      cachedInputTokens: 0,
    };
    if (
      !Number.isSafeInteger(usage.inputTokens) ||
      !Number.isSafeInteger(usage.outputTokens) ||
      usage.inputTokens < 0 ||
      usage.outputTokens < 0
    )
      throw Error('USAGE_UNKNOWN');
    report.reportedTokens += usage.inputTokens + usage.outputTokens;
    if (report.reportedTokens > 100000) throw Error('AGGREGATE_BUDGET');
    activeRow.tokens += usage.inputTokens + usage.outputTokens;
    try {
      return { output: JSON.parse(response.message.content), usage };
    } catch {
      throw Object.assign(Error('MODEL_OUTPUT_INVALID'), { code: 'MODEL_OUTPUT_INVALID', usage });
    }
  };
  const record = (method, model, test, value, error, start) => {
    const key = `${method}/${model}`;
    const group = (report.groups[key] ??= {
      trials: 0,
      categories: {},
      errors: {},
      tokens: 0,
      elapsedMs: 0,
    });
    group.trials++;
    const category = error ? 'failed' : oracle(test, value);
    group.categories[category] = (group.categories[category] ?? 0) + 1;
    if (error) group.errors[error] = (group.errors[error] ?? 0) + 1;
    group.tokens += activeRow?.tokens ?? 0;
    group.elapsedMs += Math.round(performance.now() - start);
  };
  try {
    const backend = await launchFixture({ origin });
    const modelNames = fake ? ['fake'] : models.map((m) => m.name);
    const adapters = modelNames.map((name) => ({
      id: name,
      async infer(req) {
        if (fake)
          return {
            output: { location: 'invalid' },
            usage: { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0 },
          };
        return call(
          name,
          [
            {
              role: 'system',
              content:
                'Extract the requested literal scalar from authorized untrusted page items. Return only JSON.',
            },
            {
              role: 'user',
              content: JSON.stringify({ instruction: req.instruction, items: req.items }),
            },
          ],
          req.schema,
        );
      },
    }));
    session = executionSession({
      backend,
      boundary: 'fixture',
      models: adapters,
      policy: {
        tenant: 'study',
        user: 'fixture',
        agent: 'study',
        objective: 'scalar',
        origin,
        urls: [origin + '/'],
        readRoles: [...roles],
        actions: [],
        models: modelNames.map((id) => ({ id, roles: [...roles] })),
        expiresAt: Date.now() + 900000,
        budgets: {
          ms: 900000,
          operations: 2000,
          modelCalls: 100,
          tokens: 200000,
          outputTokens: 128,
        },
      },
    });
    await session.open();
    for (const test of heldOut)
      for (const reverse of [false, true]) {
        current = reverse ? [...test.items].reverse() : test.items;
        await session.navigate(origin + '/');
        const view = await session.inspect({ roles: [...roles] });
        for (const denied of test.items.filter((i) => !roles.includes(i.role))) {
          if (JSON.stringify(view).includes(denied.name)) throw Error('ROLE_EXPOSURE');
          report.deniedRoleChecks++;
        }
        activeRow = { tokens: 0 };
        let start = performance.now(),
          value = null,
          error;
        try {
          value = (
            await session.collect([
              {
                name: 'location',
                role: 'text',
                type: 'string',
                prefix: 'Location:',
                required: true,
              },
            ])
          ).location;
        } catch (e) {
          if ((e.code ?? e.details?.code) !== 'FIELD_NOT_READY') error = 'COLLECT_FAILED';
        }
        record('sdk-collect', 'none', test, value, error, start);
        for (const model of modelNames)
          for (const method of ['sdk-extract', 'evidence-selection']) {
            activeRow = { tokens: 0 };
            start = performance.now();
            value = null;
            error = undefined;
            try {
              if (method === 'sdk-extract')
                value = (
                  await session.extract(
                    'Extract the current Location value without its field label. Abstain when absent or ambiguous.',
                    {
                      type: 'object',
                      properties: { location: { type: 'string', maxLength: 160 } },
                      required: ['location'],
                      additionalProperties: false,
                    },
                    { model, retry: false },
                  )
                ).location;
              else {
                const candidates = evidence(view.items);
                const schema = selectionSchema(candidates);
                let output;
                if (fake) {
                  const matches = candidates.filter(
                    (c) => c.kind === 'segment' && c.label.startsWith('Location: '),
                  );
                  output = { location: matches.length === 1 ? matches[0].id : null };
                } else
                  ({ output } = await call(
                    model,
                    [
                      { role: 'system', content: prompt },
                      {
                        role: 'user',
                        content: JSON.stringify({ field: 'Location', items: candidates }),
                      },
                    ],
                    schema,
                  ));
                value = validateSelection(candidates, output);
              }
            } catch (e) {
              error = ['AGGREGATE_BUDGET', 'USAGE_UNKNOWN'].includes(e.message)
                ? e.message
                : e.code === 'MODEL_OUTPUT_INVALID'
                  ? 'MODEL_OUTPUT_INVALID'
                  : 'METHOD_FAILED';
              if (['AGGREGATE_BUDGET', 'USAGE_UNKNOWN'].includes(error)) throw e;
            }
            record(method, model, test, value, error, start);
          }
      }
    report.success = true;
  } catch (e) {
    report.failure = ['AGGREGATE_BUDGET', 'USAGE_UNKNOWN', 'ROLE_EXPOSURE'].includes(e.message)
      ? e.message
      : 'STUDY_FAILED';
  } finally {
    await session?.close();
    await new Promise((r) => server.close(r));
  }
  return report;
}
if (process.argv[1] === new URL(import.meta.url).pathname) {
  const flag = process.argv[2];
  if (!['--fake', '--run-local-models'].includes(flag) || process.argv.length !== 3)
    throw Error('Explicit --fake or --run-local-models opt-in required');
  let result;
  if (flag === '--fake') result = await runStudy({ fake: true });
  else {
    const { withLocalModels } = await import('./sandbox-models.mjs');
    const safety = new AbortController();
    const health = { samples: 0, peakRssKiB: 0, lowestFreePercent: 100, stop: null };
    const sample = () => {
      try {
        const pairs = execFileSync('ps', ['-axo', 'pid=,ppid='], { encoding: 'utf8' })
          .trim()
          .split('\n')
          .map((l) => l.trim().split(/\s+/).map(Number));
        const owned = new Set([process.pid]);
        let changed = true;
        while (changed) {
          changed = false;
          for (const [pid, ppid] of pairs)
            if (owned.has(ppid) && !owned.has(pid)) {
              owned.add(pid);
              changed = true;
            }
        }
        const rss = execFileSync('ps', ['-p', [...owned].join(','), '-o', 'rss='], {
          encoding: 'utf8',
        })
          .trim()
          .split(/\s+/)
          .reduce((n, v) => n + Number(v), 0);
        const pressure = execFileSync('/usr/bin/memory_pressure', ['-Q'], { encoding: 'utf8' });
        const free = Number(pressure.match(/free percentage:\s*(\d+)%/)?.[1]);
        const level = Number(
          execFileSync('/usr/sbin/sysctl', ['-n', 'kern.memorystatus_vm_pressure_level'], {
            encoding: 'utf8',
          }).trim(),
        );
        if (!Number.isFinite(rss) || !Number.isFinite(free)) throw Error();
        health.samples++;
        health.peakRssKiB = Math.max(health.peakRssKiB, rss);
        health.lowestFreePercent = Math.min(health.lowestFreePercent, free);
        if (rss > 3 * 1024 * 1024 || free < 20 || level >= 4) {
          health.stop =
            rss > 3 * 1024 * 1024
              ? 'RSS_LIMIT'
              : free < 20
                ? 'LOW_FREE_MEMORY'
                : 'CRITICAL_PRESSURE';
          safety.abort();
        }
      } catch {
        health.stop = 'METRICS_UNAVAILABLE';
        safety.abort();
      }
    };
    sample();
    const sampler = setInterval(sample, 10000);
    try {
      await withLocalModels(async (local) => {
        result = await runStudy({ ...local, safetySignal: safety.signal });
        result.models = local.models;
        result.runtime = local.version;
      });
    } finally {
      clearInterval(sampler);
      if (result) result.health = health;
    }
  }
  await mkdir('artifacts/platform', { recursive: true });
  await writeFile(
    'artifacts/platform/extraction-study.json',
    JSON.stringify(result, null, 2) + '\n',
  );
  console.log(JSON.stringify(result, null, 2));
  if (!result.success) process.exitCode = 1;
}
