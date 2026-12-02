import { importGit, exportGit, reviewWorktree } from '../src/git-stage.js';
const [op, dir, repo, revision, ...files] = process.argv.slice(2);
if (op === 'import' && dir && repo && revision)
  console.log(JSON.stringify(importGit(dir, repo, revision, files)));
else if (op === 'export' && dir && !repo) console.log(JSON.stringify(exportGit(dir)));
else if (op === 'review-worktree' && dir && repo && !revision)
  console.log(JSON.stringify(reviewWorktree(dir, repo)));
else
  throw Error(
    'Use import NEW_DIRECTORY REPOSITORY REVISION FILE... or export DIRECTORY or review-worktree DIRECTORY PRIVATE_PARENT.',
  );
