export async function invalidateNextSemanticRead(rig) {
  // Reproduce the event-order race at a deterministic boundary in the
  // disposable test worker, without navigating again or faking a receipt.
  await rig.worker.evaluate(() => {
    const lane = globalThis.benchLane;
    const command = lane.command;
    lane.command = async function (owner, method, ...args) {
      const reply = await command.call(this, owner, method, ...args);
      if (method === 'Runtime.callFunctionOn' && owner.operation?.op === 'semantic') {
        lane.command = command;
        lane.invalidate(owner.tabId, 'synthetic late navigation event');
        globalThis.invalidatedRead = true;
      }
      return reply;
    };
  });
}
