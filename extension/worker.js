import { activeReview, decideReview } from './scoped.js';
import { Continuity, StartupLosses } from './continuity.js';
import { Lane } from './lane.js';
import { describeFailure } from './errors.js';
import {
  parseStartingPolicy,
  restoreStartingPolicy,
  restoreAccessPolicies,
} from './starting-websites.js';
export const lane = new Lane(chrome);
// A first server response can take seconds. Surface the guarded tab in
// an already-open setup view as soon as Chrome receives the navigation.
lane.onInitialNavigation = notifySetup;
const semanticConsentVersion = 4;
let preparing = false;
const confirmations = new Map();
lane.confirmScope = (owner, { id }) =>
  new Promise((resolve) => {
    const connection = port;
    if (!connection || bridge !== 'connected' || confirmations.has(id)) return resolve(false);
    const done = (approved) => {
      clearTimeout(timer);
      confirmations.delete(id);
      resolve(approved === true && connection === port && bridge === 'connected');
    };
    const timer = setTimeout(() => done(false), 2000);
    confirmations.set(id, done);
    try {
      connection.postMessage({
        event: 'scopeCheck',
        id,
        session: owner.session,
        scopeId: owner.scope.id,
      });
    } catch {
      done(false);
    }
  });
let accessPolicyWrites = Promise.resolve();
let savedPolicies = new Map();
let pendingGrant;
function queuePolicyWrite(task) {
  const write = accessPolicyWrites.then(task);
  accessPolicyWrites = write.catch(() => {});
  return write;
}
async function writePolicies(policies) {
  const snapshot = new Map(policies);
  await chrome.storage.local.set({ accessPolicies: Object.fromEntries(snapshot) });
  savedPolicies = snapshot;
}
// Take the snapshot inside the queue. A grant ahead of this write may
// still fail or be superseded while its restriction remains live.
lane.saveAccessPolicies = () => queuePolicyWrite(() => writePolicies(lane.policies));
async function changeAccess(message) {
  const { session, access } = message;
  const owner = lane.sessions.get(session);
  if (owner.staged) throw Error('Offer this tab before changing interaction access.');
  if (access === 'observe') {
    // Fence input immediately. A stalled local store must not prevent
    // the independent session witness from retaining the restriction.
    lane.setAccess(session, access);
    notifySetup();
    const [local, witness] = await Promise.allSettled([
      lane.saveAccessPolicies(),
      lane.checkpoint(),
    ]);
    if (witness.status === 'rejected') throw witness.reason;
    if (local.status === 'rejected')
      throw Error('Observe only is active. Choose Save restriction before restarting Chrome.');
    return;
  }
  if (access !== 'interact') throw Error('Unknown access policy');
  await queuePolicyWrite(async () => {
    const check = () => {
      requireSetupControl(message);
      if (lane.accessStopped || owner.releaseOnly || lane.sessions.get(session) !== owner)
        throw Error('Control changed. Review the tab before allowing interaction.');
    };
    check();
    if (owner.access !== 'observe' || !savedPolicies.has(session))
      throw Error('Save observe only before allowing interaction.');
    // Keep the local restriction until the session witness is ready.
    // Neither an intervening restart nor a rejected write can widen access.
    pendingGrant = { session, owner, epoch: owner.controlEpoch };
    try {
      await lane.checkpoint();
      check();
      const candidate = new Map(lane.policies);
      candidate.delete(session);
      try {
        await writePolicies(candidate);
      } catch {
        throw Error('Chrome could not save interaction access. Review the tab and try again.');
      }
      check();
      lane.setAccess(session, access);
    } catch (error) {
      // Never put an uncommitted grant in the live map. Reconcile both
      // stores with the latest controls, including any concurrent stop.
      pendingGrant = undefined;
      await Promise.allSettled([writePolicies(lane.policies), lane.checkpoint()]);
      throw error;
    } finally {
      pendingGrant = undefined;
    }
  });
}
let settings = { mode: 'selected', websites: [] };
let accessConsent = false;
let lastBrowserStop;
let stopTask;
let stopSaveFailed = false;
let environmentId;
const settingsReady = lane
  .readMetadata(() =>
    chrome.storage.local.get([
      'startingPolicy',
      'websites',
      'origins',
      'accessConsentVersion',
      'semanticConsentVersion',
      'lastBrowserStop',
      'acceptedBrowserStop',
      'browserEnvironmentId',
      'accessPolicies',
    ]),
  )
  .then(async (saved) => {
    if (!saved) throw Error('Browser settings unavailable');
    settings = restoreStartingPolicy(saved);
    lane.policies = restoreAccessPolicies(saved.accessPolicies);
    savedPolicies = new Map(lane.policies);
    if (!lane.accessStopped) {
      lastBrowserStop = saved.lastBrowserStop;
      const hasStop = lastBrowserStop !== undefined;
      const validId = (value) =>
        typeof value === 'string' &&
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);
      stopSaveFailed =
        (hasStop && !validId(lastBrowserStop)) ||
        (!hasStop && saved.acceptedBrowserStop !== undefined);
      lane.accessStopped =
        stopSaveFailed ||
        (hasStop &&
          (saved.acceptedBrowserStop !== lastBrowserStop || saved.accessConsentVersion !== 4));
    }
    accessConsent = !lane.accessStopped && saved.accessConsentVersion === 4;
    lane.documentConsent = accessConsent;
    lane.semanticConsent = accessConsent && saved.semanticConsentVersion === semanticConsentVersion;
    environmentId = saved.browserEnvironmentId;
    if (typeof environmentId !== 'string' || !/^[0-9a-f-]{36}$/.test(environmentId)) {
      environmentId = crypto.randomUUID();
      await chrome.storage.local.set({ browserEnvironmentId: environmentId });
    }
  })
  .catch(() => {
    throw Error('Chrome could not load the browser settings. Retry setup or stop browser access.');
  });
// Chrome can wake a worker to deliver a removal before either store has
// responded. These short-lived IDs can only veto restoration. They cannot
// authorize a read, establish ownership or select an existing tab.
let startupLosses = new StartupLosses(chrome.storage.session);
lane.checkpoint = async () => {
  if (lane.accessStopped) await startupLosses.stop();
};
function recordLoss(kind, id) {
  startupLosses?.record(kind, id);
}
const runtimeReady = settingsReady
  .then(async () => {
    const continuity = new Continuity(lane, chrome, environmentId, settings);
    const recovery = await continuity.restore(startupLosses);
    startupLosses = null;
    lane.checkpoint = () => {
      // A peer can checkpoint during a grant. Include the same proposed
      // access only while the original control is still current. A close
      // or restriction instead leaves a deny record without needing a tab.
      const { session, owner, epoch } = pendingGrant ?? {};
      const grant =
        owner &&
        !lane.accessStopped &&
        owner.controlEpoch === epoch &&
        lane.sessions.get(session) === owner
          ? owner
          : undefined;
      const unsaved = [...lane.policies].filter(
        ([id]) => !savedPolicies.has(id) || (id === session && !grant),
      );
      return continuity.save(grant, unsaved);
    };
    if (lane.accessStopped) {
      // A surviving release-only witness also fences an interrupted local write.
      if (accessConsent) stopSaveFailed = true;
      accessConsent = lane.documentConsent = lane.semanticConsent = false;
      if ([...lane.sessions.values()].some((s) => !s.releaseOnly)) await lane.stopAccess();
      // Stop may have run before this worker installed its checkpoint hook.
      // Keep a session latch even when the local write failed and no owner
      // remains. A worker restart must not revive the old consent.
      else await lane.checkpoint();
    } else if (recovery.revoked) await lane.checkpoint();
    if (lane.sessions.size) notifySetup();
  })
  .catch(async (error) => {
    if (lane.accessStopped && accessConsent) stopSaveFailed = true;
    accessConsent = lane.documentConsent = lane.semanticConsent = false;
    await startupLosses?.persist();
    if (startupLosses?.writeFailed)
      throw Error(
        'Chrome could not save the recovery record. Stop access and review the tabs before restarting.',
      );
    throw error;
  });

let port;
let retirePort;
let bridge = 'disconnected';
let bridgeStartupError;
let connectionAttempt;
let bridgeEpoch = 0;
let lastBadge;
let tracksTabState = false;
let setupVersion = { instance: crypto.randomUUID(), revision: 0 };
const reconnectDelays = [300, 1000, 2500];
const startupMessages = {
  JOURNAL_STARTUP_FAILED:
    'AgentLane could not open its browser journal. Check the state directory permissions and free space. Keep the journal for diagnosis.',
  BROKER_ALREADY_RUNNING:
    'Another AgentLane host is using this state directory. Use the Chrome profile already connected to it.',
};
function checkSignInReturn(session) {
  if (bridge !== 'connected') return;
  lane.maybeReturnAfterSignIn(session).then(
    (returned) => {
      if (returned) notifySetup();
    },
    () => {
      if (!session.authReturn) notifySetup();
    },
  );
}
function onOwnedTabUpdated(tabId, change) {
  if (!('title' in change || 'url' in change || 'status' in change)) return;
  for (const session of lane.sessions.values())
    if (session.tabId === tabId) {
      checkSignInReturn(session);
      notifySetup();
      break;
    }
}
function notifySetup() {
  const shouldTrack = lane.sessions.size > 0;
  if (tracksTabState !== shouldTrack) {
    if (shouldTrack) chrome.tabs.onUpdated.addListener(onOwnedTabUpdated);
    else chrome.tabs.onUpdated.removeListener(onOwnedTabUpdated);
    tracksTabState = shouldTrack;
  }
  setupVersion = { instance: setupVersion.instance, revision: setupVersion.revision + 1 };
  chrome.runtime.sendMessage({ op: 'stateChanged', setupVersion }).catch(() => {});
  const waiting = [...lane.sessions.values()].filter(
    (s) =>
      (s.intervention?.state === 'REQUESTED' && s.control === 'HUMAN_CONTROL') ||
      activeReview(s)?.state === 'waiting',
  ).length;
  const text = waiting ? String(waiting) : '';
  if (lastBadge !== text) {
    lastBadge = text;
    chrome.action.setBadgeText({ text }).catch(() => {
      if (lastBadge === text) lastBadge = undefined;
    });
  }
}
async function reconnect(generation, epoch) {
  for (const delay of reconnectDelays) {
    await new Promise((resolve) => setTimeout(resolve, delay));
    if (
      !accessConsent ||
      lane.windowId === null ||
      lane.generation !== generation ||
      lane.failed ||
      bridgeEpoch !== epoch
    )
      return;
    try {
      await connect();
      return;
    } catch {
      // The previous host may still be releasing its socket and broker lock.
    }
  }
}
function connect() {
  if (lane.accessStopped) return Promise.reject(Error('Browser access was stopped.'));
  if (bridge === 'connected') return Promise.resolve();
  if (connectionAttempt) return connectionAttempt;
  bridge = 'connecting';
  bridgeStartupError = undefined;
  notifySetup();
  const attempt = new Promise((resolve, reject) => {
    const connection = chrome.runtime.connectNative('org.agentlane.browser');
    const opening = new Set();
    let waitingForConfirmation = false;
    port = connection;
    const fail = (message, startupError) => {
      clearTimeout(timer);
      if (port === connection) {
        const wasConnected = bridge === 'connected';
        port = null;
        retirePort = undefined;
        bridge = 'disconnected';
        bridgeStartupError = startupError;
        if (wasConnected && !lane.accessStopped) {
          // Fence old owners, including opens that have not created their tab yet.
          for (const session of new Set([...lane.sessions.keys(), ...opening])) {
            const owner = lane.sessions.get(session);
            if (owner?.persistent || owner?.transient) lane.suspend(session);
            else lane.cancel(session).finally(notifySetup);
          }
          if (accessConsent && lane.windowId !== null) void reconnect(lane.generation, bridgeEpoch);
        }
        notifySetup();
      }
      reject(Error(message));
    };
    const timer = setTimeout(() => {
      const message = waitingForConfirmation
        ? 'The local browser bridge did not confirm setup within five seconds. Check the bridge with “npm run doctor”.'
        : 'The local browser bridge did not respond within five seconds. Check setup with “npm run doctor”, then try Connect browser.';
      fail(message, message);
      connection.disconnect();
    }, 5000);
    retirePort = () => {
      fail('The browser owner stopped access.');
      // Chrome may already have closed it. The port identity was retired
      // above. Saving the stop must not depend on a usable native process.
      try {
        connection.disconnect();
      } catch {}
    };
    const ready = () => {
      if (bridge === 'connected' || port !== connection || lane.accessStopped) return;
      clearTimeout(timer);
      bridge = 'connected';
      bridgeStartupError = undefined;
      bridgeEpoch++;
      notifySetup();
      resolve();
    };
    connection.onMessage.addListener(async (m) => {
      if (port !== connection || lane.accessStopped) return;
      if (m.event === 'scopeDecision') {
        confirmations.get(m.id)?.(m.allowed);
        return;
      }
      if (m.event === 'startupFailed' && bridge === 'connecting') {
        if (Object.hasOwn(startupMessages, m.code)) {
          const message = startupMessages[m.code];
          fail(message, message);
          connection.disconnect();
        }
        return;
      }
      if (m.event === 'ready') {
        try {
          await runtimeReady;
          if (port !== connection || lane.accessStopped) return;
          waitingForConfirmation = m.disclosureProtocol === 2;
          connection.postMessage({
            event: 'disclosure',
            version: 2,
            environmentId,
            collaboration: 1,
            companionOpenFence: 1,
            companionAdoptFence: 1,
            readOnlyObservation: 1,
            captureFence: 1,
            scopedBrowser: 2,
            scopedRecords: 1,
            scopedReceipts: 2,
            receiptConsent: lane.semanticConsent === true,
            settingsVersion: lane.settingsVersion,
          });
        } catch (error) {
          fail(error.message);
          connection.disconnect();
          return;
        }
        if (m.disclosureProtocol !== 2) ready();
        return;
      }
      if (m.event === 'disclosureAccepted') {
        ready();
        return;
      }
      if (bridge !== 'connected') {
        try {
          await connectionAttempt;
        } catch {
          return;
        }
        if (port !== connection || bridge !== 'connected') return;
      }
      if (m.event === 'captureFence') {
        lane.markCapture(m.session, m.captureFence);
        return;
      }
      if (m.op === 'suspend') {
        lane.suspend(m.session);
        notifySetup();
        return;
      }
      if (m.op === 'disconnect') {
        lane.cancel(m.session).finally(() => {
          lane.policies.delete(m.session);
          lane.saveAccessPolicies().catch(() => {});
          notifySetup();
        });
        return;
      }
      if (m.op === 'open' || m.op === 'adopt') opening.add(m.session);
      try {
        const priorReview = lane.sessions.get(m.session)?.review?.id;
        const priorCount = lane.sessions.size;
        const result = await lane.run(m);
        if (port !== connection || lane.accessStopped) return;
        if (m.op === 'semanticReview') {
          const owner = lane.sessions.get(m.session);
          const id = result.id;
          setTimeout(
            () => {
              if (owner && lane.sessions.get(owner.session) === owner && owner.review?.id === id)
                notifySetup();
            },
            Math.max(1, result.expiresAt - Date.now() + 1),
          );
        }
        const recoveryWitnessAbsent = m.op === 'status' && result.recoveryWitnessAbsent === true;
        if (recoveryWitnessAbsent) delete result.recoveryWitnessAbsent;
        connection.postMessage({
          id: m.id,
          result,
          ...(recoveryWitnessAbsent ? { recoveryWitnessAbsent: true } : {}),
        });
        if (
          !['status', 'semantic'].includes(m.op) ||
          priorCount !== lane.sessions.size ||
          (priorReview && lane.sessions.get(m.session)?.review?.id !== priorReview)
        )
          notifySetup();
      } catch (e) {
        if (port !== connection || lane.accessStopped) return;
        try {
          connection.postMessage({ id: m.id, error: e.message, details: describeFailure(e) });
        } catch {}
        notifySetup();
      } finally {
        opening.delete(m.session);
      }
    });
    connection.onDisconnect.addListener(() => {
      // Reading lastError consumes Chrome's diagnostic; do not expose local paths in the UI.
      void chrome.runtime.lastError;
      const message =
        'AgentLane could not connect to Chrome. Finish the one-time setup, then try again.';
      fail(message, bridge === 'connecting' ? message : undefined);
    });
  })
    .catch((error) => {
      if (connectionAttempt === attempt && bridge === 'connecting') {
        bridge = 'disconnected';
        notifySetup();
      }
      throw error;
    })
    .finally(() => {
      if (connectionAttempt === attempt) connectionAttempt = null;
    });
  connectionAttempt = attempt;
  return attempt;
}
function signInOrigin(session, tab) {
  if (
    session.control !== 'HUMAN_CONTROL' ||
    !tab ||
    tab.windowId !== lane.windowId ||
    settings.mode !== 'selected'
  )
    return null;
  try {
    const url = new URL(tab.url);
    if (
      url.username ||
      url.password ||
      !(
        url.protocol === 'https:' ||
        (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
      )
    )
      return null;
    return settings.websites.includes(url.origin) ? url.origin : null;
  } catch {
    return null;
  }
}
// Only the packaged setup UI can invoke this path, after a human takes control.
// The destination is recomputed and matches the origin printed on the clicked button.
async function openSignIn(m) {
  const session = lane.sessions.get(m.session);
  if (!session || session.control !== 'HUMAN_CONTROL')
    throw Error('Take control of this tab first.');
  const epoch = session.controlEpoch;
  const [tab, window] = await Promise.all([
    lane.lookupTab(session),
    chrome.windows.get(m.windowId),
  ]);
  if (
    !window.focused ||
    window.type !== 'normal' ||
    window.incognito ||
    window.id === lane.windowId
  )
    throw Error('Open AgentLane from your usual Chrome window.');
  requireSetupControl(m);
  const origin = signInOrigin(session, tab);
  if (
    !origin ||
    m.origin !== origin ||
    lane.sessions.get(m.session) !== session ||
    session.controlEpoch !== epoch ||
    session.signInEpoch === epoch
  )
    throw Error('This sign-in action is no longer available. Refresh AgentLane.');
  session.signInEpoch = epoch;
  await chrome.tabs.create({ windowId: window.id, active: true, url: origin + '/' });
}
async function showTab(message) {
  const s = await lane.owned(message.session, true);
  requireSetupControl(message);
  if (s.control !== 'HUMAN_CONTROL' || s.locating || s.returning || s.releasing)
    throw Error('Take control before opening this tab.');
  const proof = s.authReturn;
  s.locating = true;
  s.offered = false;
  const windowId = lane.windowId;
  try {
    // This is the human's explicit popup action. MCP never selects or focuses a window.
    await chrome.windows.update(windowId, { focused: true, state: 'normal' });
    await lane.owned(message.session, true);
    requireSetupControl(message);
    await chrome.tabs.update(s.tabId, { active: true });
    requireSetupControl(message);
    if (s.authReturn === proof && proof?.epoch === s.controlEpoch) {
      proof.opened = true;
      proof.returnToStart = message.returnToStart === true;
    }
  } finally {
    s.locating = false;
  }
}
function stopBrowserAccess() {
  if (stopTask) return Promise.resolve();
  // Stop the current connection before awaiting storage, Chrome or a
  // renderer. Ordinary disconnect cleanup can close ephemeral tabs.
  accessConsent = false;
  lastBrowserStop = crypto.randomUUID();
  const held = lane.stopAccess();
  bridgeEpoch++;
  for (const finish of [...confirmations.values()]) finish(false);
  retirePort?.();
  bridgeStartupError = undefined;
  // Every stop writes its own marker. No ordinary settings write can change
  // that key. A delayed earlier acceptance can only acknowledge an older ID.
  const persisted = Promise.resolve()
    .then(() =>
      chrome.storage.local.set({
        lastBrowserStop,
        accessConsentVersion: 0,
        semanticConsentVersion: 0,
      }),
    )
    .then(
      () => {
        stopSaveFailed = false;
      },
      () => {
        // Show a known failure even when a renderer or startup is stalled.
        stopSaveFailed = true;
        notifySetup();
      },
    );
  stopTask = Promise.allSettled([persisted, held, runtimeReady])
    .then(([, hold, ready]) => {
      if (hold.status === 'rejected' || ready.status === 'rejected')
        lane.failed = 'Access stopped. Review tabs manually because the recovery record failed.';
    })
    .finally(() => {
      stopTask = undefined;
      notifySetup();
    });
  notifySetup();
  // An earlier startup read can still be pending. Show the latched stop
  // now. The stop task keeps reconnection blocked until recovery settles.
  return persisted.then(() => (stopSaveFailed || startupLosses ? undefined : stopTask));
}
async function setupState() {
  // A stopped worker may be waiting on a failed or delayed startup read.
  // Its emergency status must remain visible without reading browser targets.
  const stopping = Boolean(stopTask);
  if (!stopping) {
    try {
      await runtimeReady;
    } catch (error) {
      if (!lane.accessStopped) throw error;
      lane.failed = 'Access stopped. Review tabs manually because startup failed.';
    }
  }
  const version = setupVersion;
  const generation = lane.generation;
  const window = stopping ? null : await lane.lookupWindow();
  const state = {
    setupVersion: version,
    settingsVersion: lane.settingsVersion,
    windowOpen: Boolean(window),
    windowLookupUnavailable: !stopping && lane.windowId !== null && !window,
    bridge,
    bridgeStartupError,
    focused: Boolean(window?.focused),
    minimized: window?.state === 'minimized',
    websites: settings.websites,
    mode: settings.mode,
    consentRequired: !accessConsent,
    accessStopped: lane.accessStopped,
    stopping: Boolean(stopTask),
    stopSaveFailed,
    semanticConsent: lane.semanticConsent === true,
    activeSessions: lane.sessions.size,
    needsReload: Boolean(lane.failed),
    sessions: await Promise.all(
      (stopping ? [] : [...lane.sessions]).map(async ([id, s]) => {
        const tab = await lane.lookupTab(s);
        if (lane.sessions.get(id) !== s) return null;
        const reofferOrigin = s.suspended && !s.staged ? lane.surface(s, tab).origin : null;
        const pending = activeReview(s);
        const review =
          pending?.state === 'waiting'
            ? {
                id: pending.id,
                mode: pending.mode,
                name: pending.name,
                role: pending.role,
                value: pending.value,
                destination: pending.destination,
                agent: s.scope.agent,
                objective: s.scope.objective,
                user: s.scope.user,
                tenant: s.scope.tenant,
                origin: s.scope.origin,
                expiresAt: pending.expiresAt,
              }
            : undefined;
        return {
          review,
          id,
          surfaceId: s.surfaceId,
          control: s.control,
          controlEpoch: s.controlEpoch,
          navigationPending: Boolean(s.navigation || (s.reconciled && tab?.pendingUrl)),
          releaseOnly: s.releaseOnly === true,
          releasing: s.releasing === true,
          releaseFailed: s.releaseFailed === true,
          uncertain: Boolean(s.uncertain || s.releasePending),
          staged: s.staged,
          stagedOrigin: s.stagedOrigin,
          reofferOrigin,
          offerReady: lane.readyToOffer(s, tab, s.staged ? s.stagedOrigin : reofferOrigin),
          offered: s.offered,
          intervention: s.intervention,
          automaticReturn: s.authReturn?.epoch === s.controlEpoch,
          access: s.access,
          accessUnsaved: s.access === 'observe' && !savedPolicies.has(id),
          failed: Boolean(s.failed),
          title: tab?.title || 'Agent tab',
          signInOrigin: s.signInEpoch === s.controlEpoch ? null : signInOrigin(s, tab),
        };
      }),
    ),
  };
  if (generation !== lane.generation)
    throw Error('The agent window changed during lookup. Check the current setup again.');
  state.sessions = state.sessions.filter(
    (row) => row && lane.sessions.get(row.id)?.surfaceId === row.surfaceId,
  );
  state.activeSessions = lane.sessions.size;
  return state;
}
function requireSetupControl(message) {
  const owner = lane.sessions.get(message.session);
  // A user can take control or restrict the same tab even after its epoch changes.
  const restrictive =
    message.op === 'pause' || (message.op === 'access' && message.access === 'observe');
  if (
    !owner ||
    message.setupInstance !== setupVersion.instance ||
    message.surfaceId !== owner.surfaceId ||
    (!restrictive && message.controlEpoch !== owner.controlEpoch)
  )
    throw Error(
      'Control changed since this view was refreshed. Review the tab before trying again.',
    );
}
chrome.runtime.onMessage.addListener((m, sender, respond) => {
  if (sender.id !== chrome.runtime.id || sender.url !== chrome.runtime.getURL('setup.html')) return;
  if (m.op === 'stopAccess') {
    stopBrowserAccess()
      .then(setupState)
      .then(respond, (e) => respond({ error: e.message }));
    return true;
  }
  if (
    [
      'pause',
      'resume',
      'access',
      'release',
      'openSignIn',
      'showTab',
      'stageTab',
      'offer',
      'decideReview',
    ].includes(m.op)
  ) {
    (async () => {
      await runtimeReady;
      if (m.op !== 'stageTab') requireSetupControl(m);
      if (
        (lane.accessStopped || lane.sessions.get(m.session)?.releaseOnly) &&
        !['release', 'showTab'].includes(m.op)
      )
        throw Error(
          lane.accessStopped
            ? 'Browser access stopped. Review and release the held tab.'
            : 'This tab cannot be handed back. Review and release it to keep working.',
        );
      if (m.op === 'decideReview') {
        decideReview(lane.sessions.get(m.session), m.reviewId, m.decision);
      } else if (m.op === 'stageTab') {
        if (!accessConsent) throw Error('Accept the current browser access disclosure first.');
        await lane.run({
          op: 'open',
          session: 'share:' + crypto.randomUUID(),
          staged: true,
          args: { url: m.url },
        });
      } else if (m.op === 'resume') {
        await lane.resume(m.session, {
          surfaceId: m.surfaceId,
          controlEpoch: m.controlEpoch,
          returnToStart: m.returnToStart === true,
        });
      } else if (m.op === 'access') {
        try {
          await changeAccess(m);
        } catch (error) {
          notifySetup();
          throw error;
        }
      } else if (m.op === 'openSignIn') await openSignIn(m);
      else if (m.op === 'showTab') await showTab(m);
      else if (m.op === 'offer')
        await lane.offer(m.session, m.origin, {
          returnToStart: m.returnToStart === true,
          surfaceId: m.surfaceId,
          controlEpoch: m.controlEpoch,
        });
      else if (m.op === 'pause') {
        const takeover = lane.pause(m.session);
        if (lane.sessions.get(m.session)?.control === 'HANDOFF_PENDING') notifySetup();
        await takeover;
      } else await lane[m.op](m.session);
      notifySetup();
      return setupState();
    })().then(respond, (e) => respond({ error: e.message }));
    return true;
  }
  if (m.op === 'status') {
    setupState().then(respond, (e) => respond({ error: e.message }));
    return true;
  }
  if (m.op === 'prepare') {
    if (preparing) {
      respond({ error: 'A setup change is already in progress. Reopen setup when it finishes.' });
      return false;
    }
    preparing = true;
    (async () => {
      await runtimeReady;
      if (stopTask || stopSaveFailed) throw Error('Wait for the stop to be saved.');
      const policy = parseStartingPolicy(m.mode ?? 'selected', m.origins);
      const origins = policy.websites;
      if (!accessConsent && m.consent !== true)
        throw Error('Review and accept the screenshot and input disclosure to connect AgentLane.');
      // Serialize the commit with tab creation. Old queued opens must fail
      // their generation check after a change. A rejected storage write must
      // never authorize a new destination or SDK session in memory.
      await lane.stage(async () => {
        const current = await setupState();
        if (current.windowLookupUnavailable)
          throw Error('Chrome could not check the agent window. Check again before saving.');
        if (lane.failed)
          throw Error('Review your tabs and save any drafts before reloading AgentLane.');
        const semanticConsent =
          m.semanticConsent === undefined
            ? lane.semanticConsent === true
            : m.semanticConsent === true;
        const changed =
          semanticConsent !== lane.semanticConsent ||
          policy.mode !== lane.mode ||
          JSON.stringify(origins) !== JSON.stringify(lane.origins);
        if (lane.sessions.size && changed)
          throw Error('Wait for the agent to finish before changing browser settings.');
        if (m.settingsVersion !== lane.settingsVersion)
          throw Error('Settings changed. Review the current settings before saving.');
        if (
          lane.accessStopped &&
          (lane.sessions.size || m.consent !== true || stopTask || stopSaveFailed)
        )
          throw Error('Release held tabs and review the disclosure before reconnecting.');
        if (!current.windowOpen && lane.sessions.size)
          throw Error('The agent window closed. Finish existing sessions, then try again.');
        const windowId = lane.windowId;
        const updated =
          !accessConsent ||
          semanticConsent !== lane.semanticConsent ||
          policy.mode !== settings.mode ||
          JSON.stringify(origins) !== JSON.stringify(settings.websites);
        await chrome.storage.local.set({
          startingPolicy: policy,
          accessConsentVersion: 4,
          semanticConsentVersion: semanticConsent ? semanticConsentVersion : 0,
          ...(lastBrowserStop ? { acceptedBrowserStop: lastBrowserStop } : {}),
        });
        if (m.settingsVersion !== lane.settingsVersion) {
          // A concurrent stop already invalidated this write independently.
          // Also clear legacy consent fields for older, offline readers.
          await chrome.storage.local.set({ accessConsentVersion: 0, semanticConsentVersion: 0 });
          throw Error('Browser access was stopped while saving.');
        }
        lane.accessStopped = false;
        lane.semanticConsent = semanticConsent;
        accessConsent = true;
        lane.documentConsent = true;
        settings = policy;
        if (updated) {
          // Session and title changes must not renew a settings draft or a
          // scoped ticket. A new worker starts with its own fresh revision.
          lane.settingsVersion = crypto.randomUUID();
          notifySetup();
        }
        if (current.windowOpen && (windowId === null || windowId !== lane.windowId))
          throw Error('The agent window closed while saving. Reopen setup to continue.');
        if (!current.windowOpen) {
          const w = await chrome.windows.create({
            url: chrome.runtime.getURL('anchor.html'),
            focused: false,
            type: 'normal',
            state: 'normal',
            left: 0,
            top: 0,
            width: 1100,
            height: 760,
          });
          lane.configure(w.id, origins, policy.mode);
          if (lane.accessStopped)
            throw Error('Browser access was stopped while creating the window.');
        } else if (changed) {
          lane.configure(windowId, origins, policy.mode);
        }
        await lane.checkpoint();
        if (lane.accessStopped) throw Error('Browser access was stopped while saving.');
        // A dropped connection cannot prevent the saved restrictions from
        // taking effect. A new handshake carries the current revision.
        if (updated && port) {
          try {
            port.postMessage({
              event: 'scopeSettings',
              settingsVersion: lane.settingsVersion,
              receiptConsent: lane.semanticConsent === true,
            });
          } catch {
            throw Error('Settings saved. Reconnect the local browser bridge.');
          }
        }
      });
      // A failed bridge can be retried using the same window, without creating duplicates.
      await connect();
      if (lane.accessStopped) throw Error('Browser access was stopped while connecting.');
      notifySetup();
      return { prepared: true, ...(await setupState()) };
    })()
      .finally(() => {
        preparing = false;
      })
      .then(respond, async (e) =>
        respond({ error: e.message, ...(await setupState().catch(() => ({}))) }),
      );
    return true;
  }
});
chrome.debugger.onDetach.addListener(({ tabId }, reason) => {
  for (const s of lane.sessions.values())
    if (s.tabId === tabId) {
      s.detached = true;
      s.detachReason = reason;
      s.frame = null;
    }
  lane.invalidate(tabId, 'Debugger detached');
  lane.checkpoint().catch(() => {});
  notifySetup();
});
chrome.debugger.onEvent.addListener((source, method, params) => {
  if (method === 'Target.attachedToTarget') lane.attachFrame(source, params)?.catch(notifySetup);
  if (method === 'Runtime.bindingCalled' && params.name === '__agentlanePickerBlocked') {
    for (const session of lane.sessions.values())
      if (session.tabId === source.tabId) session.pickerBlocked = true;
    lane.invalidate(source.tabId, 'Native select picker blocked');
  }
  if (
    method === 'Page.frameStartedNavigating' ||
    method === 'Page.frameNavigated' ||
    method === 'Page.navigatedWithinDocument'
  )
    lane.invalidate(source.tabId, method);
  if (method === 'Page.frameNavigated' && !source.sessionId && !params.frame.parentId) {
    const s = [...lane.sessions.values()].find((owner) => owner.tabId === source.tabId);
    const proof = s?.authReturn;
    if (proof) {
      const frame = params.frame;
      if (
        proof.response?.loader === frame.loaderId &&
        proof.response.frame === frame.id &&
        frame.url === proof.url
      ) {
        proof.committed = proof.response;
        proof.revision = s.navigationRevision;
        checkSignInReturn(s);
      } else {
        proof.committed = undefined;
      }
    }
  }
  lane.safety.event(source, method, params, () => {
    const s = [...lane.sessions.values()].find((owner) => owner.tabId === source.tabId);
    if (s) checkSignInReturn(s);
    notifySetup();
  });
});
chrome.windows.onRemoved.addListener((windowId) => {
  recordLoss('windows', windowId);
  const owned = lane.windowId === windowId;
  lane.windowRemoved(windowId);
  if (owned) lane.checkpoint().catch(() => {});
  notifySetup();
});
chrome.windows.onFocusChanged.addListener((windowId) => {
  lane.focusChanged(windowId);
  for (const session of lane.sessions.values()) checkSignInReturn(session);
  notifySetup();
});
chrome.windows.onBoundsChanged.addListener(() => {
  for (const session of lane.sessions.values()) checkSignInReturn(session);
  notifySetup();
});
chrome.tabs.onActivated.addListener(({ tabId, windowId }) => {
  lane.tabActivated(tabId, windowId);
  if (windowId === lane.windowId) notifySetup();
});
function retireTab(tabId) {
  recordLoss('tabs', tabId);
  if (!lane.tabDetached(tabId)) return;
  lane.checkpoint().catch(() => {});
  notifySetup();
}
chrome.tabs.onDetached.addListener(retireTab);
// A Chrome replacement has its own identity. It never inherits the old
// debugger, observation, setup offer or browser-session witness.
chrome.tabs.onReplaced.addListener((_added, removed) => retireTab(removed));
chrome.tabs.onRemoved.addListener((tabId) => {
  recordLoss('tabs', tabId);
  if (!lane.tabDetached(tabId)) lane.safety.retireRules(tabId).catch(() => {});
  lane.checkpoint().catch(() => {});
  notifySetup();
});
// Session-memory witness permits exact-target reconciliation only with human handback.
// Chrome restart clears it; no disk tab-ID adoption or automatic navigation.
