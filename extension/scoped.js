import { CoordinationError } from './errors.js';
import { semanticDocument } from './semantic.js';

const fail = (code = 'CAPABILITY_DENIED') => {
  throw new CoordinationError(
    code,
    'The active browser grant or reviewed action no longer matches.',
    {
      recovery: 'Check control, scope and expiry. Observe again before considering a new action.',
    },
  );
};
const methods = new Set([
  'status',
  'close',
  'handoff',
  'open',
  'navigate',
  'screenshot',
  'semantic',
  'semanticReview',
  'semanticAction',
]);

export function checkDocument(scope, url) {
  if (!scope?.urls?.includes(url)) fail();
  const current = new URL(url);
  if (
    current.origin !== scope.origin ||
    !['http:', 'https:'].includes(current.protocol) ||
    current.username ||
    current.password ||
    current.href !== url
  )
    fail();
}

export function checkScope(scope, owner, op, args, consent) {
  if (!scope && !owner?.scope && !op.startsWith('semantic')) return;
  if (op === 'close') return;
  if (
    !scope ||
    !Array.isArray(scope.urls) ||
    !scope.urls.length ||
    scope.urls.length > 32 ||
    !consent ||
    !methods.has(op) ||
    !Number.isSafeInteger(scope.expiresAt) ||
    Date.now() >= scope.expiresAt ||
    !/^[0-9a-f]{64}$/.test(scope.id) ||
    (owner && scope.id !== owner.scope?.id) ||
    (!owner && !['open', 'status'].includes(op))
  )
    fail();
  if (['open', 'navigate'].includes(op)) checkDocument(scope, args.url);
  if (op === 'screenshot' && Object.keys(args).length) fail();
}
export function revision(owner) {
  return [owner.surfaceId, owner.controlEpoch, owner.navigationRevision].join(':');
}
export async function imageDigest(base64) {
  if (typeof base64 !== 'string' || !base64.length || base64.length > 8 * 1024 * 1024)
    fail('OBSERVATION_REQUIRED');
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(base64));
  return btoa(String.fromCharCode(...new Uint8Array(digest)));
}
function exactFrame(owner, args) {
  const shot = owner.scopedShot;
  if (
    !shot ||
    shot.frame !== args.frame ||
    shot.revision !== args.revision ||
    args.revision !== revision(owner) ||
    (args.mode === 'scroll'
      ? owner.scope?.scroll !== true ||
        args.review !== false ||
        !['up', 'down'].includes(args.direction)
      : !args.target?.enabled || !['click', 'fill', 'select'].includes(args.mode)) ||
    typeof args.review !== 'boolean'
  )
    fail('OBSERVATION_REQUIRED');
  return shot;
}
export function activeReview(owner) {
  const pending = owner.review;
  if (!pending) return;
  if (
    owner.frame !== pending.frame ||
    pending.expiresAt <= Date.now() ||
    pending.revision !== revision(owner) ||
    owner.control !== 'AGENT_CONTROL' ||
    owner.access !== 'interact' ||
    owner.suspended ||
    owner.detached ||
    owner.failed
  ) {
    owner.review = undefined;
    return;
  }
  return pending;
}
export function reviewState(owner) {
  const review = activeReview(owner);
  if (review) return { id: review.id, state: review.state, expiresAt: review.expiresAt };
}
export function requestReview(owner, args) {
  const shot = exactFrame(owner, args);
  if (
    !args.review ||
    args.frame !== owner.frame ||
    performance.now() - shot.at > 5000 ||
    owner.review?.frame === owner.frame
  )
    fail();
  const expiresAt = Math.min(Date.now() + 60000, owner.scope.expiresAt);
  owner.review = {
    id: crypto.randomUUID(),
    state: 'waiting',
    expiresAt,
    request: JSON.stringify(args),
    frame: args.frame,
    revision: args.revision,
    mode: args.mode,
    name: args.target.name,
    role: args.target.role,
    destination: args.destination,
    value: args.value,
  };
  return reviewState(owner);
}
export function decideReview(owner, id, decision) {
  const pending = activeReview(owner);
  if (
    !pending ||
    pending.state !== 'waiting' ||
    pending.id !== id ||
    !['approved', 'denied'].includes(decision)
  )
    fail();
  pending.state = decision;
}

export async function readSemantic(lane, owner, request, navigationRevision) {
  let roles;
  if (request.mode === 'read') {
    roles = request.roles ?? owner.scope.readRoles;
    if (
      !Array.isArray(roles) ||
      !roles.length ||
      roles.length > 10 ||
      new Set(roles).size !== roles.length ||
      roles.some((role) => !owner.scope.readRoles.includes(role))
    )
      fail();
    const records = owner.scope.records;
    if (
      request.records !== undefined &&
      (request.records !== true ||
        !roles.includes('heading') ||
        roles.length < 2 ||
        roles.some(
          (role) => !['heading', 'text', 'link', 'listitem', 'cell', 'status'].includes(role),
        ) ||
        records?.container !== 'article' ||
        !Number.isInteger(records.limit) ||
        records.limit < 1 ||
        records.limit > 16)
    )
      fail();
    // Only the host's original grant can choose a container or limit.
    request = { mode: 'read', roles, ...(request.records ? { records } : {}) };
  }
  const { frameTree } = await lane.command(owner, 'Page.getFrameTree', {}, navigationRevision);
  const url = frameTree.frame.url + (frameTree.frame.urlFragment || '');
  checkDocument(owner.scope, url);
  const { executionContextId } = await lane.command(
    owner,
    'Page.createIsolatedWorld',
    {
      frameId: frameTree.frame.id,
      worldName: 'agentlane-semantics',
    },
    navigationRevision,
  );
  const response = await lane.command(
    owner,
    'Runtime.callFunctionOn',
    {
      executionContextId,
      returnByValue: true,
      functionDeclaration: semanticDocument.toString(),
      arguments: [{ value: { ...request, origin: owner.scope.origin, url } }],
    },
    navigationRevision,
  );
  if (response.exceptionDetails || !response.result?.value) fail('OBSERVATION_REQUIRED');
  const result = response.result.value;
  if (request.mode === 'read') {
    // Chrome lifecycle events may trail the protocol reply. Check the actual
    // resource again before releasing private semantic labels to the caller.
    await lane.assertLane();
    await lane.owned(owner.session, false, { frameReady: true });
    lane.assertOwner(owner);
    if (result.origin !== owner.scope.origin || owner.navigationRevision !== navigationRevision)
      fail('OBSERVATION_REQUIRED');
    const items = result.items.filter((item) => roles.includes(item.role));
    // Filtering a grouped projection would shift its record boundaries.
    if (
      request.records &&
      (items.length !== result.items.length ||
        !Array.isArray(result.groupSizes) ||
        result.groupSizes.length > request.records.limit)
    )
      fail('OBSERVATION_REQUIRED');
    return {
      origin: result.origin,
      truncated: result.truncated,
      items,
      ...(request.records ? { groupSizes: result.groupSizes } : {}),
      revision: revision(owner),
    };
  }
  if (typeof result.performed !== 'boolean') fail('OPERATION_OUTCOME_UNKNOWN');
  if (request.mode === 'scroll' && result.performed) {
    if (typeof result.moved !== 'boolean') fail('OPERATION_OUTCOME_UNKNOWN');
    return { performed: true, moved: result.moved };
  }
  return { performed: result.performed };
}
export async function performSemantic(lane, owner, args, navigationRevision) {
  const shot = exactFrame(owner, args);
  const pending = owner.review;
  owner.review = undefined;
  owner.scopedShot = undefined;
  if (args.review) {
    if (
      !pending ||
      pending.state !== 'approved' ||
      pending.expiresAt <= Date.now() ||
      pending.request !== JSON.stringify(args)
    )
      fail('APPROVAL_REQUIRED');
  } else if (performance.now() - shot.at > 5000) fail('OBSERVATION_REQUIRED');
  // The broker reserves one capture before the recheck. Keep the same
  // compositor mutex as normal screenshots, without staging or selection.
  const { data } = await lane.stage(() =>
    lane.command(
      owner,
      'Page.captureScreenshot',
      {
        format: 'png',
        fromSurface: true,
        captureBeyondViewport: false,
        ...(!owner.scope.pixels ? { optimizeForSpeed: true } : {}),
      },
      navigationRevision,
    ),
  );
  if (shot.digest !== (await imageDigest(data))) return { performed: false };
  lane.assertOwner(owner);
  if (args.review && pending.expiresAt <= Date.now()) fail('APPROVAL_REQUIRED');
  const remaining = 5000 - (performance.now() - shot.at);
  if (!args.review && remaining <= 0) fail('OBSERVATION_REQUIRED');
  owner.operation.actionDeadline = args.review
    ? pending.expiresAt
    : Math.min(Date.now() + remaining, owner.scope.expiresAt);
  return readSemantic(
    lane,
    owner,
    {
      mode: args.mode,
      direction: args.direction,
      target: args.target,
      value: args.value,
      destination: args.destination,
      when: args.when,
      expect: args.expect,
    },
    navigationRevision,
  );
}
