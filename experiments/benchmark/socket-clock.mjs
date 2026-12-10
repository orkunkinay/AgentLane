// Each exchange bounds broker time minus client time by message causality.
function offsetRange(exchange) {
  const { clientSend, brokerReceive, brokerSend, clientReceive } = exchange ?? {};
  if (![clientSend, brokerReceive, brokerSend, clientReceive].every(Number.isFinite)) return null;
  const min = brokerSend - clientReceive;
  const max = brokerReceive - clientSend;
  if (clientSend > clientReceive || brokerReceive > brokerSend || min > max) return null;
  return { min, max };
}

export function calibrateSocketClock(before, after) {
  const early = before.map(offsetRange).filter(Boolean);
  const late = after.map(offsetRange).filter(Boolean);
  if (!early.length || !late.length) return null;
  const min = Math.max(...early.map((row) => row.min), ...late.map((row) => row.min));
  const max = Math.min(...early.map((row) => row.max), ...late.map((row) => row.max));
  return min <= max ? { min, max } : null;
}

export function boundSocketDelay(exchange, calibration) {
  const observed = offsetRange(exchange);
  if (!observed || !calibration) return null;
  const min = Math.max(calibration.min, observed.min);
  const max = Math.min(calibration.max, observed.max);
  if (min > max) return null;
  return {
    beforeBrokerMs: { min: observed.max - max, max: observed.max - min },
    afterBrokerMs: { min: min - observed.min, max: max - observed.min },
    brokerBeforeReceiptMs: exchange.brokerSend - exchange.brokerReceive,
  };
}
