import { appendFileSync } from 'node:fs';

// Loaded only in the disposable benchmark host. Omit protocol identifiers and input data.
export async function traceAdmission(firewallUrl, path) {
  const { AttentionFirewall } = await import(firewallUrl);
  const original = AttentionFirewall.prototype.require;
  const owners = new WeakMap();
  let ownerCount = 0;
  let rows = 0;
  AttentionFirewall.prototype.require = function (operation, context) {
    if (context?.owner && !owners.has(context.owner)) owners.set(context.owner, ++ownerCount);
    const owner = context?.owner && owners.get(context.owner);
    const policy = this.policy;
    const at = performance.now();
    const previous = this.recent.at(-1);
    let mode, error;
    this.policy = () => {
      const result = policy();
      mode = result.mode;
      return result;
    };
    try {
      return original.call(this, operation, context);
    } catch (failure) {
      error = failure;
      throw failure;
    } finally {
      this.policy = policy;
      if (rows++ < 4096) {
        const latest = this.recent.at(-1);
        appendFileSync(
          path,
          JSON.stringify({
            at,
            operation: latest !== previous ? latest.operation : 'unknown',
            decision: latest !== previous ? latest.decision : 'unavailable',
            owner,
            competing: context?.competing,
            mode,
            availableAfter: this.budget,
            refusal: error?.details?.resource,
          }) + '\n',
        );
      }
    }
  };
}

export function inputRefusalGaps(trace) {
  const result = [];
  for (const [index, entry] of trace.entries()) {
    if (!entry.refusal || !['click', 'type', 'key', 'scroll'].includes(entry.operation)) continue;
    const previous = trace.findLastIndex(
      (candidate, i) =>
        i < index &&
        candidate.owner === entry.owner &&
        candidate.operation === 'screenshot' &&
        candidate.decision === 'allowed',
    );
    if (previous === -1) continue;
    const screenshot = trace[previous];
    const intervening = trace
      .slice(previous + 1, index)
      .filter(
        (candidate) =>
          candidate.owner !== entry.owner && candidate.decision === 'allowed' && candidate.mode,
      );
    result.push({
      owner: entry.owner,
      operation: entry.operation,
      observationToInputMs: Math.round(entry.at - screenshot.at),
      budgetAfterObservation: Number(screenshot.availableAfter.toFixed(2)),
      budgetAtRefusal: Number(entry.availableAfter.toFixed(2)),
      otherAdmissions: intervening.length,
      otherScreenshots: intervening.filter(({ operation }) => operation === 'screenshot').length,
      refusal: entry.refusal,
    });
  }
  return result;
}
