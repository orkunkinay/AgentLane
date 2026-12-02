import { Workspace } from '../src/workspace.js';
import { WorkspaceJobs } from '../src/workspace-jobs.js';
const [action, directory, ...args] = process.argv.slice(2);
if (!directory) throw Error('Supply an action and a workspace directory.');
if (action === 'init') {
  if (!args.length) throw Error('Supply initial text files.');
  new Workspace(directory, args).close();
} else {
  const workspace = new Workspace(directory);
  try {
    const jobs = new WorkspaceJobs(workspace);
    if (action === 'takeover' || action === 'handback') workspace.hold(action === 'takeover');
    else if (action === 'review-on' || action === 'review-off')
      workspace.setReview(action === 'review-on');
    else if (action === 'review') console.log(JSON.stringify(jobs.review(args[0]), null, 2));
    else if (action === 'approve' || action === 'deny')
      jobs.decide(args[0], args[1], action === 'approve');
    else if (['pause', 'resume', 'cancel', 'priority'].includes(action))
      jobs.control(args[0], action, Number(args[1]));
    else if (action !== 'status') throw Error('Unknown workspace command.');
    console.log(
      JSON.stringify(
        {
          humanControl: workspace.isHeld(),
          requiresReview: workspace.requiresReview(),
          worker: jobs.workerStatus(),
          documents: workspace.list(),
          jobs: jobs.list(),
        },
        null,
        2,
      ),
    );
  } finally {
    workspace.close();
  }
}
