import type { Fleet } from './fleet.js';
export interface FleetMetricsConfig {
  readonly tenant: string;
  readonly origin: string;
  readonly proxy: string;
  readonly directory: string;
  readonly capacity: number;
  readonly paths: readonly string[];
  readonly leaseMs?: number;
  readonly maxJobs?: number;
}
export interface FleetMetricsResources {
  readonly free: number;
  readonly total: number;
  readonly cpus: number;
  readonly load: number;
  readonly memoryPressure?: number;
  readonly cpuPressure?: number;
}
/** Trusted local projection. Fixed labels contain no job identifiers or page values. */
export function fleetMetrics(
  fleet: Fleet,
  config: FleetMetricsConfig,
  sample?: FleetMetricsResources,
): string;
/** Atomically replace a private .prom file within an existing owner-only directory. */
export function writeMetricsFile(path: string, text: string): void;
