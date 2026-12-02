import { importGit, exportGit } from '../src/git-stage.js';
const [op, dir, repo, revision, ...files] = process.argv.slice(2);
if (op === 'import' && dir && repo && revision)
  console.log(JSON.stringify(importGit(dir, repo, revision, files)));
else if (op === 'export' && dir && !repo) console.log(JSON.stringify(exportGit(dir)));
else throw Error('Use import NEW_DIRECTORY REPOSITORY REVISION FILE... or export DIRECTORY.');
