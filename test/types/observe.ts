import type { BrowserSession, ObserveOptions } from '../../src/platform/index.js';
declare const browser: BrowserSession;
const options: ObserveOptions = { actionIds: ['show', 'next'] as const };
void browser.observe(undefined, options);
void browser.observe('Show another event', { ...options, retry: false });
// @ts-expect-error Page coordinates and other objects cannot enter an ID list.
void browser.observe(undefined, { actionIds: [{ x: 1 }] });
// @ts-expect-error An observation scope is not an executable plan.
void browser.act('Click Show', { actionIds: ['show'] });
