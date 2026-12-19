// Browser-enforced document restrictions. No page source, credentials or bodies are read.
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
export class BrowserSafety {
  constructor(lane) {
    this.lane = lane;
    this.rulesTail = Promise.resolve();
  }
  rules(execute) {
    const next = this.rulesTail.then(execute);
    this.rulesTail = next.catch(() => {});
    return next;
  }
  installRules(tabId, origin, urls) {
    return this.rules(() => this.install(tabId, origin, urls));
  }
  removeRules(tabId) {
    return this.rules(() => this.remove(tabId));
  }
  async install(tabId, origin, urls) {
    const mode = origin ? 'selected' : this.lane.mode,
      origins = origin ? [origin] : this.lane.origins;
    const api = this.lane.api.declarativeNetRequest;
    if (!api) throw Error('Browser-enforced background policy is unavailable');
    const rules = await api.getSessionRules();
    let id = Math.max(0, ...rules.map((r) => r.id)) + 1;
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
    await api.updateSessionRules({
      addRules: [
        { id: id++, priority: 1, action: { type: 'block' }, condition },
        ...allow.map((filter) => ({
          id: id++,
          priority: 2,
          action: { type: 'allow' },
          condition: { ...condition, ...filter },
        })),
        {
          id: id++,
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
      ],
    });
  }
  async remove(tabId) {
    const api = this.lane.api.declarativeNetRequest;
    const rules = await api.getSessionRules();
    await api.updateSessionRules({
      removeRuleIds: rules.filter((r) => r.condition.tabIds?.includes(tabId)).map((r) => r.id),
    });
  }
  async prepare(s) {
    await this.lane.command(s, 'Network.setBypassServiceWorker', { bypass: true });
    await this.lane.command(s, 'Fetch.enable', {
      handleAuthRequests: true,
      patterns: [
        { urlPattern: '*', requestStage: 'Request' },
        { urlPattern: '*', resourceType: 'Document', requestStage: 'Response' },
      ],
    });
  }
  async event(source, method, p, notifySetup = () => {}) {
    if (
      ![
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
    const mode = s.scope ? 'selected' : lane.mode,
      origins = s.scope ? [s.scope.origin] : lane.origins;
    // Interception responses must still deny unsafe requests when human focus/control
    // fences normal commands. Only the exact current capability may be addressed.
    const send = async (method, params) => {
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
    } catch {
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
