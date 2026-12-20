// One in-process broker and one settings revision for policy-only tests.
// Transport and rotation fixtures exercise the real, changing authority.
import { randomUUID } from 'node:crypto';
import * as grants from '../src/platform/grants.js';

const binding = Object.freeze({ connection: randomUUID(), settings: randomUUID() });
export const issueGrant = (root, env, policy) => grants.issueGrant(root, env, policy, binding);
export const claimGrant = (root, env, ticket) =>
  grants.claimGrant(root, env, ticket, () => binding);
