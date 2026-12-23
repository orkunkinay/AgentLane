// Validates the static website: local links, anchors, assets, repository file links,
// and that documented tool names match the MCP server.
import { readFile, access } from 'node:fs/promises';
import { dirname, join, normalize } from 'node:path';
import { sitePaths } from './site.mjs';

const GH = 'https://github.com/orkunkinay/AgentLane/';
const PAGES = 'https://orkunkinay.github.io/AgentLane/';
const pages = ['index.html', 'docs/index.html', 'privacy/index.html'];
const html = Object.fromEntries(
  await Promise.all(pages.map(async (p) => [p, await readFile(p, 'utf8')])),
);
const ids = Object.fromEntries(
  pages.map((p) => [p, new Set([...html[p].matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]))]),
);
const exists = (p) =>
  access(p).then(
    () => true,
    () => false,
  );
const problems = [];

for (const page of pages) {
  const refs = [...html[page].matchAll(/\s(?:href|src)="([^"]*)"/g)].map((m) => m[1]);
  for (const ref of refs) {
    if (!ref || ref.startsWith('mailto:')) continue;
    if (ref.startsWith(GH + 'blob/main/') || ref.startsWith(GH + 'tree/main/')) {
      const path = ref.replace(/^.*\/(?:blob|tree)\/main\//, '').split('#')[0];
      if (!(await exists(path))) problems.push(`${page}: repo file missing for ${ref}`);
      continue;
    }
    if (ref === GH.slice(0, -1) || ref.startsWith(GH)) continue; // repo root, issues
    if (ref.startsWith(PAGES)) continue; // canonical/social metadata
    if (
      ref === 'https://chromewebstore.google.com/detail/agentlane/mpiigaljakpfmmihkahppdaaccmpgmmk'
    )
      continue; // official store item
    if (/^https?:/.test(ref)) {
      problems.push(`${page}: unexpected external link ${ref}`);
      continue;
    }
    const [pathWithQuery, hash] = ref.split('#');
    const path = pathWithQuery.split('?')[0];
    const target = path ? normalize(join(dirname(page), path)) : page;
    const resolved = /\.[a-z0-9]+$/i.test(target) ? target : join(target, 'index.html');
    if (!sitePaths.includes(resolved) || !(await exists(resolved))) {
      problems.push(`${page}: missing ${ref} (${resolved})`);
      continue;
    }
    if (hash && ids[resolved] && !ids[resolved].has(hash))
      problems.push(`${page}: no #${hash} in ${resolved}`);
  }
  const dup = [...html[page].matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);
  dup
    .filter((v, i) => dup.indexOf(v) !== i)
    .forEach((d) => problems.push(`${page}: duplicate id ${d}`));
  for (const tag of html[page].matchAll(/<img\b[^>]*>/g))
    if (!/\salt="/.test(tag[0])) problems.push(`${page}: image without alt ${tag[0].slice(0, 60)}`);
}
for (const path of sitePaths)
  if (!(await exists(path))) problems.push('Missing public site file ' + path);
const guide = await readFile('llms.txt', 'utf8');
for (const [, url] of guide.matchAll(/\]\(([^)]+)\)/g)) {
  if (url.startsWith(GH + 'blob/main/')) {
    const path = url.slice((GH + 'blob/main/').length);
    if (!(await exists(path))) problems.push('Missing local guide link ' + path);
  } else if (!url.startsWith(PAGES) || !sitePaths.includes(url.slice(PAGES.length))) {
    problems.push('Unknown guide link ' + url);
  }
}
const css = await readFile('assets/style.css', 'utf8');
for (const [, url] of css.matchAll(/url\(['"]?([^)'"]+)/g))
  if (!sitePaths.includes(join('assets', url))) problems.push('Undeclared stylesheet asset ' + url);

// User setup retains the recommended store route and an explicit manual alternative.
const storeId = 'mpiigaljakpfmmihkahppdaaccmpgmmk';
for (const page of ['index.html', 'docs/index.html']) {
  if (!html[page].includes(`https://chromewebstore.google.com/detail/agentlane/${storeId}`))
    problems.push(`${page}: store installation link missing`);
  if (!html[page].includes(`node scripts/install-host.mjs ${storeId}`))
    problems.push(`${page}: store native-host command missing`);
  if (!html[page].includes('manual-install'))
    problems.push(`${page}: optional manual installation link/section missing`);
}

const mcp = await readFile('src/mcp.js', 'utf8');
const tools = [...mcp.matchAll(/tool\(\s*'(lane_[a-z]+)'/g)].map((m) => m[1]);
for (const t of tools)
  if (!html['docs/index.html'].includes(`<code>${t}</code>`))
    problems.push(`docs: tool ${t} undocumented`);
for (const m of html['docs/index.html'].matchAll(/<code>(lane_[a-z]+)<\/code>/g))
  if (!tools.includes(m[1])) problems.push(`docs: unknown tool ${m[1]}`);

// Constants the pages state must match the code that enforces them.
const lane = await readFile('extension/lane.js', 'utf8');
const pkg = JSON.parse(await readFile('package.json', 'utf8'));
const viewport = lane.match(/width: (\d+),\s*height: (\d+),\s*deviceScaleFactor: 1/);
if (!viewport) problems.push('extension/lane.js: viewport override not found');
else if (!html['docs/index.html'].includes(`${viewport[1]}×${viewport[2]}`))
  problems.push(`docs: viewport ${viewport[1]}×${viewport[2]} not documented`);
const nodeMinimum = pkg.engines.node.replace(/^>=/, '').replace(/\.0$/, '');
const nodeVersion = nodeMinimum.replaceAll('.', '\\.');
for (const page of ['index.html', 'docs/index.html'])
  if (
    !new RegExp(`Node(?:\\.js)?\\s*${nodeVersion}\\+|Node(?:\\.js)? ${nodeVersion} or newer`).test(
      html[page],
    )
  )
    problems.push(`${page}: Node ${nodeMinimum} requirement missing or outdated`);
const manifest = JSON.parse(await readFile('extension/manifest.json', 'utf8'));
// A matching footer does not make a stale requirement in the install table safe.
const nodeRow = html['docs/index.html'].match(/<tr>\s*<td>Node\.js<\/td>(.*?)<\/tr>/s)?.[1];
if (!nodeRow?.replace(/<[^>]*>/g, ' ').includes(`${nodeMinimum} or newer`))
  problems.push(`docs: Node.js support table must specify ${nodeMinimum} or newer`);

const setup = JSON.parse(await readFile('scripts/setup-manifest.json', 'utf8'));
if (
  setup.minimumNode !== pkg.engines.node.replace(/^>=/, '') ||
  setup.personal.storeExtensionId !== storeId
)
  problems.push('setup: site requirements disagree with setup manifest');
for (const page of ['index.html', 'docs/index.html']) {
  const install = html[page].split('id="install"')[1]?.split('<ol')[0] || '';
  if (!install.includes(GH + 'blob/main/' + setup.guide))
    problems.push(`${page}: no agent setup guide at the installation step`);
  if (!install.includes(manifest.version))
    problems.push(`${page}: show the required extension version before setup`);
}
for (const perm of manifest.permissions)
  if (!html['docs/index.html'].includes(`<code>${perm}</code>`))
    problems.push(`docs: extension permission ${perm} undocumented`);

for (const script of [
  'install-host.mjs',
  'install-skill.mjs',
  'setup.mjs',
  'demo-server.mjs',
  'concurrency-demo.mjs',
])
  if (!(await exists(join('scripts', script)))) problems.push(`scripts/${script} missing`);

if (problems.length) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log(`Site OK: ${pages.length} pages, ${tools.length} tools match src/mcp.js.`);
