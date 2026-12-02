import { Workspace } from '../src/workspace.js';
const [action, directory, ...args] = process.argv.slice(2);
if (action !== 'init' || !directory || !args.length)
  throw Error('Usage: node scripts/workspace.mjs init NEW_DIRECTORY SOURCE_FILE...');
new Workspace(directory, args).close();
