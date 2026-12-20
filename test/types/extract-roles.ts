import type { BrowserSession, ExtractOptions } from '../../src/platform/index.js';
declare const session: BrowserSession;
const options: ExtractOptions = { roles: ['text'], retry: false };
const schema = {
  type: 'object',
  properties: { name: { type: 'string' } },
  required: ['name'],
  additionalProperties: false,
} as const;
void session.extract('Read name', schema, options);
// @ts-expect-error Narrowing is available only for extraction, not planning.
void session.observe('Find control', { roles: ['text'] });
// @ts-expect-error Cookie data is not an observation role.
void session.extract('Read name', schema, { roles: ['cookies'] });
