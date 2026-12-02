// Alternatives here observe the same granted target. Only the caller can allow pixel fallback.
export function observationRoutes(adapter, need, name, allowPixels = false) {
  if (adapter === 'workspace' && !name) throw Error('Select a staged document name.');
  const route = (intent, args = {}, kind = 'structured') => ({ intent, args, kind });
  const pixels = {
    browser: route('observe', { format: 'pixels' }, 'pixels'),
    workspace: route('editorView', { name }, 'pixels'),
    native: route('preview', {}, 'pixels'),
    display: route('observe', {}, 'pixels'),
  }[adapter];
  if (need === 'appearance') return pixels ? [pixels] : [];
  if (need === 'interaction') {
    if (adapter === 'terminal') return [route('observe')];
    return pixels && adapter !== 'native' ? [pixels] : [];
  }
  const structured = {
    workspace: route('observe', { name }),
    browser: route('observe', { format: 'structure' }),
    native: route(need === 'layout' ? 'roles' : 'observe'),
    terminal: need === 'state' ? route('observe') : null,
  }[adapter];
  return [
    ...(structured ? [structured] : []),
    ...(allowPixels && pixels && adapter !== 'native' ? [pixels] : []),
  ];
}
export function unavailableObservation(result) {
  if (!result.isError) return false;
  // Only the adapter's fixed pre-dispatch mismatch permits a second observation.
  return (
    result.content?.some((c) => c.type === 'text' && c.text === 'Unsupported operation') &&
    result.structuredContent?.mayHaveExecuted === false
  );
}
