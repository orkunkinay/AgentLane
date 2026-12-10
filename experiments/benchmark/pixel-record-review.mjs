import { spawn } from 'node:child_process';

export async function readPixelLines(content, { width, height }, language = 'eng') {
  const image = Buffer.from(content.data, 'base64');
  const scaleX = width / image.readUInt32BE(16);
  const scaleY = height / image.readUInt32BE(20);
  const child = spawn(
    'tesseract',
    ['stdin', 'stdout', '-l', language, '--psm', '11', '-c', 'tessedit_create_tsv=1'],
    {
      stdio: ['pipe', 'pipe', 'inherit'],
      env: { ...process.env, OMP_THREAD_LIMIT: '1' },
      timeout: 5000,
    },
  );
  let output = '';
  child.stdout.setEncoding('utf8').on('data', (text) => {
    output += text;
    if (output.length > 65536) child.kill();
  });
  child.stdin.on('error', () => {});
  child.stdin.end(image);
  await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code) => {
      if (code === 0) resolve();
      else reject(Error('Tesseract did not return a bounded page reading.'));
    });
  });
  const lines = new Map();
  for (const row of output.trimEnd().split('\n').slice(1)) {
    const fields = row.split('\t');
    if (fields[0] !== '5' || !fields[11]?.trim()) continue;
    const key = fields.slice(1, 5).join(':');
    const [left, top, width, height, confidence] = fields.slice(6, 11).map(Number);
    const line = lines.get(key) ?? { words: [], confidence: 100, left, top, right: 0, bottom: 0 };
    line.words.push(fields[11].trim());
    line.confidence = Math.min(line.confidence, confidence);
    line.left = Math.min(line.left, left);
    line.top = Math.min(line.top, top);
    line.right = Math.max(line.right, left + width);
    line.bottom = Math.max(line.bottom, top + height);
    lines.set(key, line);
  }
  return [...lines.values()].map((line) => ({
    text: line.words.join(' '),
    confidence: line.confidence,
    x: Math.round(((line.left + line.right) * scaleX) / 2),
    y: Math.round(((line.top + line.bottom) * scaleY) / 2),
  }));
}

const labels = new Map([
  [
    'en',
    {
      refresh:
        /^(?:refresh|reload|update) (?:the )?(?:saved|published|server) (?:version|record|details)(?: ([a-z0-9-]+))?$/i,
      witness: /^saved record:\s+([a-z0-9-]+)$/i,
      revision: /^saved(?: ([a-z0-9-]+))?:\s+(\w+) at revision (\d+)$/i,
    },
  ],
  [
    'es',
    {
      refresh: /^consultar registro guardado(?: ([a-z0-9-]+))?$/i,
      witness: /^registro guardado:\s+([a-z0-9-]+)$/i,
      revision: /^guardado(?: ([a-z0-9-]+))?:\s+(\w+) en revisi[oó]n (\d+)$/i,
    },
  ],
]);

export function recordRefreshTarget(lines, recordId, locale = 'en') {
  const pattern = labels.get(locale)?.refresh;
  if (!pattern) return null;
  const matches = lines.filter(({ text }) => {
    const match = pattern.exec(text);
    return match && match[1]?.toUpperCase() === recordId;
  });
  if (matches.length !== 1 || matches[0].confidence < 75) return null;
  const { x, y } = matches[0];
  return { x, y };
}

export function singleSavedRecord(lines, locale = 'en') {
  const pattern = labels.get(locale)?.witness;
  if (!pattern) return null;
  const witnesses = lines
    .map(({ text, confidence }) => ({ match: pattern.exec(text), confidence }))
    .filter(({ match }) => match);
  if (witnesses.length !== 1 || witnesses[0].confidence < 75) return null;
  return witnesses[0].match[1].toUpperCase();
}

export function savedRevision(lines, recordId, locale = 'en') {
  const pattern = labels.get(locale)?.revision;
  if (!pattern) return null;
  const readings = lines
    .map(({ text, confidence }) => ({ match: pattern.exec(text), confidence }))
    .filter(({ match }) => match);
  const named = readings.some(({ match }) => match[1]);
  let matches = readings.filter(({ match }) => match[1]?.toUpperCase() === recordId);
  if (recordId && !named) {
    if (singleSavedRecord(lines, locale) !== recordId) return null;
    matches = readings;
  }
  if (matches.length !== 1 || matches[0].confidence < 75) return null;
  const [, , value, revisionText] = matches[0].match;
  const revision = Number(revisionText);
  if (!Number.isSafeInteger(revision)) return null;
  return { ...(recordId ? { recordId } : {}), value: value.toLowerCase(), revision };
}
