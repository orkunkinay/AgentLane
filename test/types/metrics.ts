import type { Fleet } from 'agentlane/fleet';
import {
  fleetMetrics,
  writeMetricsFile,
  type FleetMetricsConfig,
} from '../../src/platform/metrics.js';
function project(fleet: Fleet, config: FleetMetricsConfig) {
  fleetMetrics(fleet, config) satisfies string;
  fleet.monitoring().events.recovery_after_dispatch satisfies number;
  writeMetricsFile('/private-collector/fleet.prom', fleetMetrics(fleet, config));
  // @ts-expect-error Resource samples are numeric accounting values.
  fleetMetrics(fleet, config, { free: 'private text', total: 1, cpus: 1, load: 0 });
  // @ts-expect-error Dynamic event labels are excluded from the typed projection.
  fleet.monitoring().events.arbitrary_private_event;
}
void project;
