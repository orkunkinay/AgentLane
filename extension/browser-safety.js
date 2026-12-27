// Browser-enforced document restrictions. No page source, credentials or bodies are read.
import { CoordinationError } from './errors.js';

export function documentHeaders(headers, mode, origins) {
  const frames = mode === 'any' ? 'http: https:' : origins.join(' ') || "'none'";
  return [
    ...headers,
    {
      name: 'Content-Security-Policy',
      value: `object-src 'none'; frame-src ${frames}`,
    },
    {
      name: 'Permissions-Policy',
      value:
        'camera=(), microphone=(), geolocation=(), display-capture=(), fullscreen=(), payment=(), usb=(), serial=(), hid=(), bluetooth=(), publickey-credentials-get=(), publickey-credentials-create=(), screen-wake-lock=(), window-management=(), clipboard-read=(), clipboard-write=()',
    },
  ];
}
export function approvedDocument(url, mode, origins) {
  try {
    const u = new URL(url);
    return (
      ['http:', 'https:'].includes(u.protocol) &&
      !u.username &&
      !u.password &&
      (mode === 'any' || origins.includes(u.origin))
    );
  } catch {
    return false;
  }
}
// Fragments never travel in the HTTP request. The final document check in
// the isolated world also binds the fragment before a read or action.
const networkUrl = (url) => url.split('#', 1)[0];
// IDs are allocated from the current session. Key ordering is not part of
// the browser policy. Every condition, priority and header still matters.
function policyKey({ id, ...rule }) {
  return JSON.stringify(rule, (key, value) => {
    if (key === 'resourceTypes' && Array.isArray(value)) return [...value].sort();
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, value[key]]),
    );
  });
}
// A missing callback does not say whether Chrome committed an atomic
// change. Compare the actual record, including its assigned ID.
function applied(tabId, changes, rules) {
  if (changes.removeRuleIds)
    return !rules.some(
      (rule) => changes.removeRuleIds.includes(rule.id) || rule.condition.tabIds?.includes(tabId),
    );
  const actual = rules.filter(
    (rule) => !rule.condition.tabIds || rule.condition.tabIds.includes(tabId),
  );
  return (
    actual.length === changes.addRules.length &&
    changes.addRules.every((expected) =>
      actual.some((rule) => rule.id === expected.id && policyKey(rule) === policyKey(expected)),
    )
  );
}
function unconfirmed() {
  return new CoordinationError(
    'BROWSER_RULE_UPDATE_TIMEOUT',
    'Chrome did not confirm the change to this tab’s browser rules.',
  );
}
// Chrome represents rule IDs as positive signed integers.
const maxRuleId = 0x7fffffff;
export class BrowserSafety {
  constructor(lane) {
    this.lane = lane;
    this.rulesTail = Promise.resolve();
    this.pendingWrites = new Map();
    this.reservedThrough = 0;
    // Browser events only. Never persist child identities across ownership changes.
    this.children = new WeakMap();
  }
  rules(execute) {
    const next = this.rulesTail.then(execute);
    this.rulesTail = next.catch(() => {});
    return next;
  }
  reserveThrough(id) {
    // A damaged counter may prevent new allocations. It cannot select
    // an existing rule for removal or make an old ID safe to recycle.
    if (!Number.isSafeInteger(id) || id < 0 || id > maxRuleId) id = maxRuleId;
    this.reservedThrough = Math.max(this.reservedThrough, id);
  }
  observeRules(rules) {
    for (const rule of rules) this.reserveThrough(rule.id);
  }
  async listRules() {
    const rules = await this.lane.readMetadata(() =>
      this.lane.api.declarativeNetRequest.getSessionRules(),
    );
    if (!Array.isArray(rules))
      throw new CoordinationError(
        'BROWSER_RULES_UNAVAILABLE',
        'Chrome could not verify the browser rules. Check the tab in AgentLane setup.',
      );
    this.observeRules(rules);
    return rules;
  }
  async inventory(tabId) {
    const pending = this.pendingWrites.get(tabId);
    const rules = await this.listRules();
    if (pending) {
      // If Chrome replied during the read, the snapshot may predate it.
      if (this.pendingWrites.get(tabId) !== pending) return this.listRules();
      if (!applied(tabId, pending, rules)) throw unconfirmed();
      this.pendingWrites.delete(tabId);
    }
    return rules;
  }
  async changeRules(tabId, changes, finalCleanup = false) {
    const request = this.lane.api.declarativeNetRequest.updateSessionRules(changes);
    const timeout = unconfirmed();
    try {
      await this.lane.browserChangeReply(request, () => timeout);
      return;
    } catch (error) {
      if (error !== timeout) throw error;
    }
    // The change could still land. Do not repeat it. Independent tabs
    // can continue with other IDs.
    this.pendingWrites.set(tabId, changes);
    let waiting = false;
    const settle = (committed) => {
      if (this.pendingWrites.get(tabId) !== changes) return;
      this.pendingWrites.delete(tabId);
      if (!waiting || this.lane.ownsTab(tabId)) return;
      if (committed && changes.addRules) this.retireRules(tabId).catch(() => {});
      // The first cleanup may have failed after its owner moved away.
      // Spend the one remaining attempt only after an explicit refusal.
      if (!committed && changes.removeRuleIds && !finalCleanup)
        this.rules(() => this.remove(tabId, { retired: true, finalCleanup: true })).catch(() => {});
    };
    request.then(
      () => settle(true),
      () => settle(false),
    );
    const rules = await this.listRules().catch(() => null);
    if (!rules || !applied(tabId, changes, rules)) {
      waiting = true;
      throw timeout;
    }
    this.pendingWrites.delete(tabId);
  }
  installRules(tabId, origin, urls, owner) {
    return this.rules(() => this.install(tabId, origin, urls, owner));
  }
  removeRules(tabId) {
    return this.rules(() => this.remove(tabId));
  }
  retireRules(tabId) {
    // The owner is gone, so there is no release handle for a human retry.
    // Acknowledge a lost reply by listing again. Never replay a saved set of
    // rule IDs. Only a fresh listing can justify a cleanup.
    return this.rules(async () => {
      try {
        await this.remove(tabId, { retired: true });
      } catch (error) {
        if (this.pendingWrites.has(tabId)) throw error;
        await this.remove(tabId, { retired: true, finalCleanup: true });
      }
    });
  }
  async install(tabId, origin, urls, owner) {
    const api = this.lane.api.declarativeNetRequest;
    if (!api) throw Error('Browser-enforced background policy is unavailable');
    const addRules = this.documentRules(tabId, origin, urls);
    await this.inventory(tabId);
    // Listing and queuing can both outlive the claim. A later retirement
    // cannot undo restrictions that reached a moved tab even briefly.
    if (owner) {
      const tab = await this.lane.lookupTab(owner, { required: true });
      this.lane.assertOwner(owner);
      if (tab.id !== tabId || owner.tabId !== tabId)
        throw new CoordinationError(
          'TARGET_OWNERSHIP_CONFLICT',
          'Chrome could not confirm the tab before installing browser rules.',
        );
    }
    // Leave room to release already-held tabs even when retired tabs
    // have stopped receiving replies. No change has been sent here.
    if (this.pendingWrites.size >= 64)
      throw new CoordinationError(
        'QUEUE_FULL',
        'Too many browser rule changes are awaiting confirmation.',
        { recovery: 'Wait for Chrome and check held tabs in setup before opening another tab.' },
      );
    if (this.reservedThrough + addRules.length > maxRuleId)
      throw new CoordinationError(
        'BROWSER_RULE_CAPACITY',
        'Chrome browser rule IDs are exhausted. Preserve work before starting a new browser session.',
        {
          humanActionRequired: true,
          recovery: 'Release tabs and save drafts before restarting Chrome.',
        },
      );
    for (const rule of addRules) rule.id = ++this.reservedThrough;
    await this.changeRules(tabId, { addRules });
  }
  hasDocumentPolicy(tabId, rules) {
    // Only ordinary and staged targets are resumable. A scoped grant
    // cannot be rebuilt after a restart, even if its rules survived.
    const current = rules
      .filter((rule) => !rule.condition.tabIds || rule.condition.tabIds.includes(tabId))
      .map(policyKey);
    const expected = this.documentRules(tabId).map(policyKey);
    return current.length === expected.length && expected.every((key) => current.includes(key));
  }
  documentRules(tabId, origin, urls) {
    const mode = origin ? 'selected' : this.lane.mode,
      origins = origin ? [origin] : this.lane.origins;
    const escape = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const allowed = mode === 'any' ? '^https?://' : '^(' + origins.map(escape).join('|') + ')(/|$)';
    if (allowed.length > 1500)
      throw Error('Starting website policy is too large for browser enforcement');
    const condition = { tabIds: [tabId], resourceTypes: ['main_frame', 'sub_frame'] };
    // Never fall back to an origin rule if the browser refuses an exact
    // expression. The installation failure retires the still-empty tab.
    const allow = urls
      ? [...new Set(urls.map(networkUrl))].map((url) => ({
          regexFilter: '^' + escape(url) + '$',
          isUrlFilterCaseSensitive: true,
        }))
      : [{ regexFilter: allowed }];
    return [
      { priority: 1, action: { type: 'block' }, condition },
      ...allow.map((filter) => ({
        priority: 2,
        action: { type: 'allow' },
        condition: { ...condition, ...filter },
      })),
      {
        priority: 3,
        action: {
          type: 'modifyHeaders',
          responseHeaders: [
            {
              header: 'content-security-policy',
              operation: 'append',
              value: `sandbox allow-scripts allow-same-origin allow-forms; object-src 'none'; frame-src ${mode === 'any' ? 'http: https:' : origins.join(' ') || "'none'"}`,
            },
            {
              header: 'permissions-policy',
              operation: 'append',
              value: documentHeaders([], mode, origins)[1].value,
            },
          ],
        },
        condition,
      },
    ];
  }
  async remove(tabId, { retired = false, finalCleanup = false } = {}) {
    const rules = await this.inventory(tabId);
    if (retired && this.lane.ownsTab(tabId)) return;
    const owned = rules.filter((r) => r.condition.tabIds?.includes(tabId));
    // AgentLane installs single-tab rules only. A malformed shared entry
    // cannot safely be removed on behalf of one of its targets.
    if (owned.some((r) => r.condition.tabIds.length !== 1))
      throw Error('Cannot remove a browser rule shared by multiple tabs.');
    const removeRuleIds = owned.map((r) => r.id);
    if (removeRuleIds.length) await this.changeRules(tabId, { removeRuleIds }, finalCleanup);
  }
  async prepare(s) {
    if (!s.childSessionId) this.children.delete(s);
    await this.lane.command(s, 'Network.setBypassServiceWorker', { bypass: true });
    await this.lane.command(s, 'Fetch.enable', {
      handleAuthRequests: true,
      patterns: [
        { urlPattern: '*', requestStage: 'Request' },
        { urlPattern: '*', resourceType: 'Document', requestStage: 'Response' },
      ],
    });
  }
  // A detached debugger session by itself may just be a renderer swap.
  // Remember only children reported by the tab's own Page domain. Missing,
  // out-of-order or evicted evidence preserves the normal fail-closed path.
  trackChild(s, method, p) {
    let children = this.children.get(s);
    if (
      method === 'Page.frameAttached' &&
      p.frameId &&
      p.parentFrameId &&
      p.frameId !== p.parentFrameId
    ) {
      if (!children) this.children.set(s, (children = new Map()));
      children.delete(p.frameId);
      if (children.size >= 128) children.delete(children.keys().next().value);
      children.set(p.frameId, { epoch: s.controlEpoch });
    } else if (method === 'Page.frameDetached') {
      const child = children?.get(p.frameId);
      if (child && p.reason === 'remove') {
        child.removed = true;
        if (child.detached) child.finish?.();
      } else if (child?.removed || p.reason !== 'swap') children?.delete(p.frameId);
    } else if (method === 'Target.detachedFromTarget') {
      const child = children?.get(p.targetId);
      if (child && p.sessionId && p.sessionId === child.session) {
        child.detached = true;
        if (child.removed) child.finish?.();
      }
    }
  }
  child(s, id) {
    const child = this.children.get(s)?.get(id);
    if (child && child.epoch === s.controlEpoch) return child;
  }
  confirmRemoval(s, id, witness) {
    if (
      !witness?.removed ||
      this.child(s, id) !== witness ||
      s.failed ||
      s.detached ||
      s.suspended ||
      s.releaseOnly ||
      s.authReturn ||
      this.lane.cancelled?.has(s.session) ||
      s.control !== 'AGENT_CONTROL' ||
      this.lane.accessStopped ||
      this.lane.sessions.get(s.session) !== s ||
      this.lane.generation !== s.generation
    )
      return false;
    this.lane.invalidate(s.tabId, 'Chrome removed a child frame');
    return true;
  }
  async event(source, method, p, notifySetup = () => {}) {
    if (
      ![
        'Page.frameAttached',
        'Page.frameDetached',
        'Target.detachedFromTarget',
        'Fetch.requestPaused',
        'Fetch.authRequired',
        'Page.fileChooserOpened',
        'Page.javascriptDialogOpening',
      ].includes(method)
    )
      return;
    const lane = this.lane;
    const s = [...lane.sessions.values()].find((s) => s.tabId === source.tabId);
    if (!s) return;
    if (
      ['Page.frameAttached', 'Page.frameDetached', 'Target.detachedFromTarget'].includes(method)
    ) {
      if (!source.sessionId) this.trackChild(s, method, p);
      return;
    }
    const child =
      !source.sessionId &&
      method === 'Fetch.requestPaused' &&
      p.resourceType === 'Document' &&
      p.requestId
        ? this.child(s, p.frameId)
        : undefined;
    const mode = s.scope ? 'selected' : lane.mode,
      origins = s.scope ? [s.scope.origin] : lane.origins;
    // Interception responses must still deny unsafe requests when human focus/control
    // fences normal commands. Only the exact current capability may be addressed.
    let attempted;
    const send = async (method, params) => {
      attempted = method;
      if (lane.sessions.get(s.session) !== s || s.generation !== lane.generation) return;
      let timer;
      try {
        return await Promise.race([
          lane.api.debugger.sendCommand(source, method, params),
          new Promise((_, reject) => {
            timer = setTimeout(() => reject(Error('Safety interception timed out')), 10000);
          }),
        ]);
      } finally {
        clearTimeout(timer);
      }
    };
    let changed = false;
    const block = (reason) => {
      changed = true;
      s.safetyBlock = reason;
      lane.invalidate(s.tabId, reason);
    };
    const handoff = () => {
      if (['AGENT_CONTROL', 'DISCONNECTED'].includes(s.control))
        lane.pause(s.session, 'native_dialog').then(notifySetup, () => {});
    };
    try {
      if (method === 'Fetch.authRequired') {
        block('MODAL_REQUIRES_HUMAN');
        await send('Fetch.continueWithAuth', {
          requestId: p.requestId,
          authChallengeResponse: { response: 'CancelAuth' },
        });
        handoff();
      } else if (method === 'Page.fileChooserOpened') {
        block('MODAL_BLOCKED_BY_POLICY');
        handoff();
      } else if (method === 'Page.javascriptDialogOpening') {
        // Unexpected fallback: cancellation is not proof the modal never appeared.
        block('MODAL_OUTCOME_UNKNOWN');
        if (s.control !== 'HUMAN_CONTROL') {
          await send('Page.handleJavaScriptDialog', { accept: false });
          handoff();
        }
      } else {
        const fail = async (reason) => {
          block(reason);
          await send('Fetch.failRequest', {
            requestId: p.requestId,
            errorReason: 'BlockedByClient',
          });
        };
        if (p.resourceType && p.resourceType !== 'Document') {
          await send('Fetch.continueRequest', { requestId: p.requestId });
        } else if (
          !approvedDocument(p.request.url, mode, origins) ||
          (s.scope && !s.scope.urls?.some((href) => networkUrl(href) === networkUrl(p.request.url)))
        ) {
          await fail('NAVIGATION_BLOCKED_BY_POLICY');
        } else if (p.responseStatusCode !== undefined) {
          const headers = p.responseHeaders || [];
          const get = (name) => headers.find((h) => h.name.toLowerCase() === name)?.value || '';
          if (/attachment/i.test(get('content-disposition')))
            await fail('DOWNLOAD_BLOCKED_BY_POLICY');
          else if (p.responseStatusCode >= 300 && p.responseStatusCode < 400) {
            await send('Fetch.continueResponse', { requestId: p.requestId });
          } else if (
            !/^text\/(html|plain)\b|^application\/xhtml\+xml\b/i.test(get('content-type'))
          ) {
            await fail('DOCUMENT_TYPE_UNSUPPORTED');
          } else {
            const proof = s.authReturn;
            const request = proof?.request;
            const response =
              request &&
              request.loader === p.networkId &&
              request.frame === p.frameId &&
              p.request.url === proof.url &&
              p.responseStatusCode === 200 &&
              get('agentlane-authentication') === 'complete' &&
              /(?:^|,)\s*no-store\s*(?:,|$)/i.test(get('cache-control'))
                ? request
                : undefined;
            if (response) proof.response = response;
            await send('Fetch.fulfillRequest', {
              requestId: p.requestId,
              responseCode: p.responseStatusCode,
              responseHeaders: documentHeaders(headers, mode, origins),
            });
            if (response && proof.response === response) {
              proof.accepted = true;
              changed = true;
            }
          }
        } else {
          const proof = s.authReturn;
          if (
            proof?.opened &&
            proof.epoch === s.controlEpoch &&
            !source.sessionId &&
            p.resourceType === 'Document' &&
            p.networkId &&
            p.frameId &&
            p.request.method === 'GET' &&
            p.request.url === proof.url
          ) {
            proof.request = { loader: p.networkId, frame: p.frameId };
            proof.response = undefined;
            proof.accepted = false;
          }
          await send('Fetch.continueRequest', { requestId: p.requestId });
        }
      }
    } catch (error) {
      // An approved child request may already have been cancelled by Chrome.
      // Never ignore a failed denial, a live frame, a modal, or a timeout.
      if (
        ['Fetch.continueRequest', 'Fetch.continueResponse', 'Fetch.fulfillRequest'].includes(
          attempted,
        ) &&
        error?.message === '{"code":-32602,"message":"Invalid InterceptionId."}' &&
        this.confirmRemoval(s, p.frameId, child)
      )
        return;
      changed = true;
      s.failed =
        'Browser safety interception failed; release this tab for human review. No operation will be replayed.';
      lane.checkpoint?.().catch(() => {});
      if (method === 'Fetch.requestPaused')
        await send('Fetch.failRequest', {
          requestId: p.requestId,
          errorReason: 'BlockedByClient',
        }).catch(() => {});
    } finally {
      if (changed) notifySetup();
    }
  }
}
