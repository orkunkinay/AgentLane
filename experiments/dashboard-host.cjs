const vscode = require('vscode');
const fs = require('node:fs/promises');
const path = require('node:path');
exports.run = async () => {
  const root = process.env.AGENTLANE_EDITOR_FIXTURE;
  await vscode.commands.executeCommand('agentlane.dashboard');
  await fs.writeFile(path.join(root, 'ready'), '');
  const end = Date.now() + 40000;
  while (Date.now() < end) {
    try {
      await fs.stat(path.join(root, 'done'));
      return;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw Error('Dashboard fixture timed out.');
};
