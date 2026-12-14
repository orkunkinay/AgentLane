import { z } from 'zod';
import { isAbsolute } from 'node:path';
import { createHash } from 'node:crypto';

const bytes = z
  .number()
  .int()
  .min(64 * 1024 ** 2)
  .max(Number.MAX_SAFE_INTEGER);
const optionalArgs = z.array(z.string().max(4096)).max(64).default([]);
const absolute = z.string().min(1).refine(isAbsolute);
const profile = z
  .object({
    command: absolute,
    cwd: absolute,
    args: optionalArgs,
    mode: z.enum(['argv', 'codex', 'claude']).default('argv'),
    environment: z
      .array(z.string().regex(/^[A-Za-z_][A-Za-z_0-9]*$/))
      .max(64)
      .default([]),
    cancelGraceMs: z.number().int().min(1000).max(120000).optional(),
    resources: z
      .array(z.string().regex(/^[a-z][a-z0-9_-]{0,79}$/))
      .max(8)
      .default([]),
  })
  .strict();
export const configSchema = z
  .object({
    profiles: z
      .record(z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/), profile)
      .refine((profiles) => Object.keys(profiles).length > 0),
    resources: z
      .record(z.string().regex(/^[a-z][a-z0-9_-]{0,79}$/), z.number().int().min(1).max(64))
      .default({}),
    admission: z
      .object({
        mode: z.enum(['fixed', 'adaptive']).default('fixed'),
        max: z.number().int().min(1).max(64).default(2),
        warmStart: z.boolean().default(false),
        decrease: z.enum(['multiplicative', 'additive']).default('multiplicative'),
        windowMs: z.number().int().min(200).max(60000).default(2000),
        launchIntervalMs: z.number().int().min(50).max(60000).default(250),
        reserveBytes: bytes.default(128 * 1024 ** 2),
      })
      .strict()
      .default({
        mode: 'fixed',
        max: 2,
        warmStart: false,
        decrease: 'multiplicative',
        windowMs: 2000,
        launchIntervalMs: 250,
        reserveBytes: 128 * 1024 ** 2,
      }),
    linux: z
      .object({
        slice: z.string().regex(/^[a-zA-Z0-9_]+\.slice$/),
        memoryMax: bytes,
        memoryHigh: bytes,
        attemptMemoryMax: bytes,
        tasksMax: z.number().int().min(8).max(65536),
        attemptTasksMax: z.number().int().min(4).max(65536),
        cpuPercent: z.number().int().min(10).max(10000),
        attemptCpuPercent: z.number().int().min(10).max(10000).optional(),
      })
      .strict()
      .optional(),
  })
  .strict()
  .superRefine((config, ctx) => {
    const limits = config.linux;
    if (
      limits &&
      (limits.memoryHigh >= limits.memoryMax ||
        limits.attemptMemoryMax > limits.memoryMax ||
        limits.attemptTasksMax > limits.tasksMax ||
        (limits.attemptCpuPercent ?? limits.cpuPercent) > limits.cpuPercent)
    )
      ctx.addIssue({
        code: 'custom',
        message: 'Linux child and high-water limits must fit under the slice budget.',
      });
    if (
      Object.values(config.profiles).some(({ resources }) =>
        resources.some((resource) => !Object.hasOwn(config.resources, resource)),
      )
    )
      ctx.addIssue({
        code: 'custom',
        message: 'Every profile reservation must name a configured resource.',
      });
  });
export const submittedTask = z
  .object({
    id: z.string().uuid(),
    profile: z.string(),
    input: z.union([z.string().max(12000), optionalArgs]),
    priority: z.number().int().min(-5).max(5).default(0),
    // An optional exact stdout digest checks the result independently of exit status.
    stdoutSha256: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
  })
  .strict();

export function execution(task, config) {
  const profile = Object.hasOwn(config.profiles, task.profile) && config.profiles[task.profile];
  if (!profile) throw Error('Unknown execution profile.');
  const args = [...profile.args];
  if (profile.mode === 'argv') {
    if (!Array.isArray(task.input)) throw Error('An argv profile requires an argument array.');
    args.push(...task.input);
  } else {
    if (typeof task.input !== 'string' || !task.input.length)
      throw Error('An agent profile requires a prompt.');
    if (profile.mode === 'codex') args.unshift('exec');
    else args.push('--print');
    args.push('--', task.input);
  }
  if ([profile.command, profile.cwd, ...args].some((value) => value.includes('\0')))
    throw Error('Command arguments contain a NUL byte.');
  return {
    ...profile,
    args,
    resources: [...new Set(profile.resources)],
    stdoutSha256: task.stdoutSha256,
  };
}
export const configDigest = (config) =>
  createHash('sha256').update(JSON.stringify(config)).digest('hex');
