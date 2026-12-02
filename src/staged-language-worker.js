import { createRequire } from 'node:module';
import { readFileSync, existsSync } from 'node:fs';
import { posix, dirname } from 'node:path';
import { compiler } from './staged-language.js';
const ts = createRequire(import.meta.url)(compiler);
const { files, query } = JSON.parse(readFileSync(0, 'utf8'));
const library = dirname(compiler);
const documents = new Map(files.map((file) => ['/stage/' + file.name, file]));
const options = {
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  allowJs: true,
  checkJs: true,
  strict: true,
  skipLibCheck: true,
  noEmit: true,
  types: [],
};
function trustedLibrary(path) {
  return dirname(path) === library && /^lib(?:\.[a-z\d.]+)?\.d\.ts$/.test(posix.basename(path));
}
const load = (path) =>
  documents.get(path)?.body ??
  (trustedLibrary(path) && existsSync(path) ? readFileSync(path, 'utf8') : undefined);
const service = ts.createLanguageService({
  getCompilationSettings: () => options,
  getScriptFileNames: () => [...documents.keys()],
  getScriptVersion: (path) => String(documents.get(path)?.version ?? 0),
  getScriptSnapshot: (path) => {
    const text = load(path);
    return text === undefined ? undefined : ts.ScriptSnapshot.fromString(text);
  },
  getCurrentDirectory: () => '/stage',
  getDefaultLibFileName: (opts) => ts.getDefaultLibFilePath(opts),
  fileExists: (path) => documents.has(path) || (trustedLibrary(path) && existsSync(path)),
  readFile: load,
  readDirectory: () => [],
  directoryExists: (path) => path === '/stage' || path === library,
});
const path = '/stage/' + query.name;
const document = documents.get(path);
const offset = query.offset ?? 0;
if (!document || offset < 0 || offset > document.body.length)
  throw Error('Invalid source position.');
let result;
function location(entry) {
  return {
    name: documents.get(entry.fileName).name,
    start: entry.textSpan.start,
    length: entry.textSpan.length,
  };
}
if (query.action === 'diagnostics') {
  result = [...service.getSyntacticDiagnostics(path), ...service.getSemanticDiagnostics(path)]
    .slice(0, 64)
    .map((d) => ({
      code: d.code,
      start: d.start,
      length: d.length,
      message: ts.flattenDiagnosticMessageText(d.messageText, '\n').slice(0, 512),
    }));
} else if (query.action === 'symbols') {
  result = service
    .getNavigateToItems(query.search ?? '', 128)
    .filter((x) => documents.has(x.fileName))
    .slice(0, 64)
    .map((x) => ({ ...location(x), symbol: x.name.slice(0, 128), kind: x.kind }));
} else if (query.action === 'hover') {
  const info = service.getQuickInfoAtPosition(path, offset);
  result = info
    ? {
        start: info.textSpan.start,
        length: info.textSpan.length,
        type: ts.displayPartsToString(info.displayParts).slice(0, 1024),
      }
    : null;
} else if (query.action === 'renameLocations') {
  const info = service.getRenameInfo(path, offset);
  if (!info.canRename) throw Error('Select a renameable staged symbol.');
  const locations = service.findRenameLocations(path, offset, false, false, true) ?? [];
  if (locations.length > 128 || locations.some((item) => !documents.has(item.fileName)))
    throw Error('The complete rename exceeds the selected workspace or result budget.');
  result = locations.map((item) => ({
    ...location(item),
    prefix: item.prefixText ?? '',
    suffix: item.suffixText ?? '',
  }));
} else if (query.action === 'definition' || query.action === 'references') {
  const entries =
    query.action === 'definition'
      ? service.getDefinitionAtPosition(path, offset)
      : service.getReferencesAtPosition(path, offset);
  result = (entries ?? [])
    .filter((x) => documents.has(x.fileName))
    .slice(0, 64)
    .map(location);
} else throw Error('Unsupported language action.');
process.stdout.write(
  JSON.stringify({ versions: Object.fromEntries(files.map((f) => [f.name, f.version])), result }),
);
