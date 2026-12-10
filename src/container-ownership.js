// Docker names can be reused. Destructive cleanup always uses an immutable full container ID.
export function containerId(output) {
  const id = output.trim();
  if (!/^[0-9a-f]{64}$/.test(id)) throw Error('Engine did not return an exact container ID.');
  return id;
}
export async function removeOwned(
  control,
  { id, name, owner, image, requireWitness = false, onVerified },
) {
  try {
    if (!id) {
      const { stdout } = await control([
        'inspect',
        '--type',
        'container',
        '--format',
        '{{.Id}} {{.Image}} {{index .Config.Labels "org.agentlane.owner"}}',
        name,
      ]);
      const [found, actualImage, actualOwner] = stdout.trim().split(' ');
      if (actualImage !== image || actualOwner !== owner)
        throw Error('Container name is occupied by another resource. It was preserved.');
      id = containerId(found);
      onVerified?.(id);
    }
    await control(['rm', '--force', '--volumes', containerId(id)]);
  } catch (e) {
    if ((requireWitness && !id) || !/No such (?:container|object)/i.test(e.stderr ?? '')) throw e;
  }
}
