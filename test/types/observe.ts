import type { BrowserSession, ObserveOptions } from '../../src/platform/index.js';
declare const browser: BrowserSession;
const options: ObserveOptions = { limit: 3, retry: false };
void browser.observe('Find event controls', options);
// @ts-expect-error A ranked limit must be numeric.
void browser.observe('Find event controls', { limit: 'all' });
// @ts-expect-error Ranking never enables a batch of actions.
void browser.act('Open an event', { limit: 3 });
