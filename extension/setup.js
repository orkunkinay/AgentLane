import { parseStartingPolicy } from './starting-websites.js';
import { interventionReasons } from './errors.js';

const form = document.querySelector('#setup-form');
const browserSettings = document.querySelector('#browser-settings');
const isPending = (session) =>
  session.control === 'HUMAN_CONTROL' && session.intervention?.state === 'REQUESTED';
let settingsCollapsible;
const input = document.querySelector('#origins');
const button = document.querySelector('#prepare');
const buttonLabel = document.querySelector('#button-label');
const error = document.querySelector('#form-error');
const feedback = document.querySelector('#status');
const semanticConsent = document.querySelector('#semantic-consent');
const consent = document.querySelector('#consent');
const stopAccess = document.querySelector('#stop-access');
const modes = [...document.querySelectorAll('input[name="website-mode"]')];
const share = document.querySelector('#share-tab');
const shareForm = document.querySelector('#share-form');
const shareUrl = document.querySelector('#share-url');
const selectedMode = () => modes.find((radio) => radio.checked).value;
let state;
let settingsConflict = false;
let preparing = false;
const activeActions = new Map();
let actionRevision = 0;
let refreshRequested = false;
let refreshTask;
let newestSetupVersion;
const previousSetupInstances = new Set();

function observeSetupVersion(version) {
  if (!version || previousSetupInstances.has(version.instance)) return false;
  if (newestSetupVersion?.instance === version.instance) {
    if (version.revision < newestSetupVersion.revision) return false;
    if (version.revision === newestSetupVersion.revision) return true;
  } else if (newestSetupVersion) previousSetupInstances.add(newestSetupVersion.instance);
  newestSetupVersion = version;
  return true;
}
function acceptSnapshot(next, startedAt) {
  if (
    newestSetupVersion &&
    next.setupVersion?.instance !== newestSetupVersion.instance &&
    startedAt !== newestSetupVersion
  )
    return false;
  return observeSetupVersion(next.setupVersion);
}

function edited(snapshot = state) {
  try {
    return (
      semanticConsent.checked !== (snapshot?.semanticConsent === true) ||
      JSON.stringify(parseStartingPolicy(selectedMode(), input.value)) !==
        JSON.stringify({ mode: snapshot?.mode, websites: snapshot?.websites })
    );
  } catch {
    return true;
  }
}
function render() {
  const stopping = state?.stopping || activeActions.has('stopAccess');
  stopAccess.disabled = stopping;
  if (!state) {
    if (stopping) {
      button.disabled = true;
      document.querySelector('#connection-label').textContent = 'Stopping…';
    }
    return;
  }
  const connected = state.windowOpen && state.bridge === 'connected' && !state.needsReload;
  const connecting = preparing || state.bridge === 'connecting';
  const paused = connected && (state.focused || state.minimized);
  const held = state.accessStopped && state.activeSessions > 0;
  const unavailable = state.windowLookupUnavailable && !stopping;
  const blocked = stopping || held || state.stopSaveFailed || unavailable;
  document.querySelector('#window-unavailable').hidden = !unavailable;
  const pill = document.querySelector('#connection');
  pill.dataset.tone =
    state.accessStopped || unavailable
      ? 'warning'
      : connected
        ? paused
          ? 'warning'
          : 'ready'
        : 'neutral';
  document.querySelector('#connection-label').textContent = stopping
    ? 'Stopping…'
    : state.accessStopped
      ? 'Stopped'
      : state.needsReload
        ? 'Reset needed'
        : connecting
          ? 'Connecting…'
          : connected
            ? paused
              ? 'Paused'
              : state.activeSessions
                ? 'In use'
                : 'Connected'
            : unavailable
              ? 'Check window'
              : state.windowOpen
                ? 'Not connected'
                : 'Setup needed';
  document.querySelector('#access-controls').hidden =
    state.consentRequired && !state.stopSaveFailed;
  stopAccess.textContent = state.stopSaveFailed ? 'Retry saving stop' : 'Stop browser access';
  document.querySelector('#stop-error').hidden = !state.stopSaveFailed;
  const stopStatus = document.querySelector('#stop-status');
  stopStatus.hidden = !state.accessStopped || state.stopSaveFailed;
  stopStatus.textContent = stopping
    ? 'Stopping browser access. An action already sent to Chrome may still finish.'
    : held
      ? 'Browser access stopped. Review each held tab and release it to keep working. Actions already sent may still finish.'
      : 'Browser access stopped. Reconnecting requires a new consent decision.';
  browserSettings.hidden = Boolean(blocked);
  document.querySelector('.intro').hidden = connected || state.accessStopped;
  document.querySelector('#access-consent').hidden = !state.consentRequired;
  consent.required = state.consentRequired;
  const locked =
    blocked || connecting || state.activeSessions > 0 || state.needsReload || settingsConflict;
  document.querySelector('#settings-conflict').hidden = !settingsConflict;
  const sdkChanged = semanticConsent.checked !== (state.semanticConsent === true);
  document.querySelector('#sdk-state').textContent = settingsConflict
    ? 'Review required'
    : sdkChanged
      ? 'Unsaved'
      : state.semanticConsent
        ? 'On'
        : 'Off';
  for (const radio of modes) radio.disabled = locked;
  consent.disabled = locked;
  semanticConsent.disabled = locked;
  const selected = selectedMode() === 'selected';
  input.disabled = locked || !selected;
  input.required = selected;
  document.querySelector('#selected-websites').hidden = !selected;
  document.querySelector('#any-website-help').hidden = selected;
  document.querySelector('#policy-help').hidden = !selected;
  document.querySelector('#session-note').hidden = !state.activeSessions;
  buttonLabel.textContent = state.needsReload
    ? 'Reset needed'
    : connecting
      ? 'Connecting…'
      : !state.windowOpen
        ? 'Create agent window'
        : !connected
          ? 'Connect browser'
          : sdkChanged
            ? 'Save browser settings'
            : edited()
              ? 'Save starting websites'
              : 'Websites saved';
  button.disabled =
    blocked ||
    connecting ||
    settingsConflict ||
    state.needsReload ||
    (state.activeSessions > 0 && (!state.windowOpen || connected)) ||
    (connected && !edited());
  button.setAttribute('aria-busy', String(connecting));
  if (state.needsReload) {
    error.textContent = state.accessStopped
      ? 'Review your tabs and save any drafts before reloading AgentLane.'
      : 'Chrome could not confirm the saved session. Stop browser access and review your tabs before reloading AgentLane.';
    error.hidden = false;
  }
  if (state.bridgeStartupError && !connecting && error.hidden) {
    error.textContent = state.bridgeStartupError;
    error.hidden = false;
  }
  const pending = (state.sessions || []).some((s) => isPending(s) || s.review);
  const canCollapse = connected && !state.consentRequired;
  if (canCollapse !== settingsCollapsible) {
    browserSettings.open = !canCollapse || settingsCollapsible === false;
    settingsCollapsible = canCollapse;
    browserSettings.querySelector('summary').hidden = !canCollapse;
  }
  document.querySelector('#ready-note').hidden = !connected || pending || stopping;
  share.hidden = blocked || !state.windowOpen || state.consentRequired || state.needsReload;
  renderSessions();
  document.querySelector('#ready-copy').textContent = state.minimized
    ? 'Restore the agent window manually, then switch back to your usual window.'
    : state.focused
      ? 'Switch back to your usual Chrome window so the agent can continue.'
      : 'Use AgentLane in your conversation. Keep this window open and unminimized.';
}
function updateState(next, resetSettings = !state) {
  if (
    next.accessStopped &&
    (!state?.accessStopped || state.settingsVersion !== next.settingsVersion)
  ) {
    consent.checked = false;
    semanticConsent.checked = false;
    error.hidden = true;
    feedback.hidden = true;
  }
  // A status refresh advances the displayed session information. It does
  // not renew a stale draft's authority to overwrite another view's choices.
  if (!resetSettings && state.settingsVersion !== next.settingsVersion) {
    if (!settingsConflict && (!edited() || !edited(next))) resetSettings = true;
    else settingsConflict = true;
  }
  if (state?.needsReload && !next.needsReload) error.hidden = true;
  if (
    state?.bridgeStartupError &&
    state.bridgeStartupError !== next.bridgeStartupError &&
    error.textContent === state.bridgeStartupError
  )
    error.hidden = true;
  state = next;
  if (resetSettings) {
    settingsConflict = false;
    input.value = state.websites.join('\n');
    semanticConsent.checked = state.semanticConsent === true;
    for (const radio of modes) radio.checked = radio.value === state.mode;
  }
}
function showError(message) {
  error.textContent = message;
  error.hidden = false;
  if (!state) {
    document.querySelector('#connection-label').textContent = 'Settings unavailable';
    buttonLabel.textContent = 'Retry loading settings';
    button.setAttribute('aria-busy', 'false');
    button.disabled = false;
  }
}
async function readStatus() {
  const status = chrome.runtime.sendMessage({ op: 'status' });
  if (state) return status;
  let timer;
  try {
    return await Promise.race([
      status,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(Error('Browser settings took too long to load.')), 10000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
async function drainRefreshes() {
  while (refreshRequested && !activeActions.size) {
    refreshRequested = false;
    const revision = actionRevision;
    const startedAt = newestSetupVersion;
    try {
      const next = await readStatus();
      if (revision !== actionRevision) continue;
      if (!next || next.error)
        throw Error(next?.error || 'AgentLane could not check the browser connection.');
      if (!acceptSnapshot(next, startedAt)) {
        if (!state && !refreshRequested) showError('Could not load current browser settings.');
        continue;
      }
      if (!state) error.hidden = true;
      updateState(next);
      render();
    } catch (e) {
      if (revision === actionRevision && startedAt === newestSetupVersion) showError(e.message);
    }
  }
}
function refresh() {
  refreshRequested = true;
  if (activeActions.size || refreshTask) return;
  refreshTask = drainRefreshes().finally(() => {
    refreshTask = undefined;
    if (refreshRequested && !activeActions.size) refresh();
  });
}
async function runAction(message, onSuccess) {
  const key = message.session ?? message.op;
  if ((preparing && message.op !== 'stopAccess') || activeActions.has(key)) return;
  activeActions.set(key, message.op);
  // A status response from before this human action cannot replace its receipt.
  const revision = ++actionRevision;
  const startedAt = newestSetupVersion;
  error.hidden = true;
  const prepare = message.op === 'prepare';
  if (prepare) {
    preparing = true;
    render();
  } else if (message.op === 'stopAccess') render();
  else if (message.op === 'pause') renderSessions();
  try {
    if (message.op === 'openSignIn') message.windowId = (await chrome.windows.getCurrent()).id;
    const result = await chrome.runtime.sendMessage(message);
    if (!result || result.error)
      throw Error(
        result?.error ||
          (prepare
            ? 'AgentLane could not prepare the agent window.'
            : 'AgentLane could not confirm the action.'),
      );
    if (revision === actionRevision && acceptSnapshot(result, startedAt))
      updateState(result, prepare);
    else refreshRequested = true;
    if (revision === actionRevision) onSuccess?.();
  } catch (e) {
    if (revision === actionRevision) showError(e.message);
    refreshRequested = true;
  } finally {
    if (prepare) preparing = false;
    activeActions.delete(key);
    render();
    if (refreshRequested) refresh();
  }
}
function changed() {
  error.hidden = true;
  input.removeAttribute('aria-invalid');
  feedback.hidden = true;
  render();
}
document.querySelector('#load-settings').addEventListener('click', () => {
  if (!settingsConflict || !state) return;
  updateState(state, true);
  changed();
  if (!modes[0].disabled) modes.find((radio) => radio.checked).focus();
});
input.addEventListener('input', changed);
consent.addEventListener('change', changed);
semanticConsent.addEventListener('change', changed);
stopAccess.addEventListener('click', () => runAction({ op: 'stopAccess' }));
// A failed or pending first read cannot prove that access is already off.
// The first confirmed status hides this control on a fresh installation.
document.querySelector('#access-controls').hidden = false;
document.querySelector('#recheck-window').addEventListener('click', refresh);
for (const radio of modes) radio.addEventListener('change', changed);
form.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (preparing || settingsConflict || button.disabled) return;
  error.hidden = true;
  feedback.hidden = true;
  // A retry during startup is a read. The operator has not seen the stored
  // policy or disclosure yet, so it must never save or create a lane.
  if (!state) {
    button.disabled = true;
    button.setAttribute('aria-busy', 'true');
    document.querySelector('#connection-label').textContent = 'Checking…';
    buttonLabel.textContent = 'Loading settings…';
    refresh();
    return;
  }
  let policy;
  try {
    policy = state?.activeSessions
      ? { mode: state.mode, websites: state.websites }
      : parseStartingPolicy(selectedMode(), input.value);
  } catch (e) {
    error.textContent = e.message;
    error.hidden = false;
    input.setAttribute('aria-invalid', 'true');
    input.focus();
    return;
  }
  if (state?.consentRequired && !consent.checked) {
    error.textContent =
      'Review and accept the screenshot and input disclosure to connect AgentLane.';
    error.hidden = false;
    consent.focus();
    return;
  }
  await runAction(
    {
      op: 'prepare',
      mode: policy.mode,
      origins: policy.websites,
      consent: consent.checked,
      semanticConsent: state?.activeSessions ? state.semanticConsent : semanticConsent.checked,
      settingsVersion: state.settingsVersion,
    },
    () => {
      input.removeAttribute('aria-invalid');
      feedback.textContent = 'Connected. Your agent can continue in the same conversation.';
      feedback.hidden = false;
    },
  );
});
shareForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (preparing) return;
  const submit = shareForm.querySelector('button');
  submit.disabled = true;
  try {
    await runAction({ op: 'stageTab', url: shareUrl.value }, () => {
      shareUrl.value = '';
      share.open = false;
    });
  } finally {
    submit.disabled = false;
  }
});
chrome.runtime.onMessage.addListener((message, sender) => {
  if (
    sender.id === chrome.runtime.id &&
    message.op === 'stateChanged' &&
    observeSetupVersion(message.setupVersion)
  )
    refresh();
});
refresh();
function renderSessions() {
  const sessions = [...(state.sessions || [])].sort(
    (a, b) => Number(isPending(b) || !!b.review) - Number(isPending(a) || !!a.review),
  );
  const pending = sessions.filter((s) => isPending(s) || s.review).length;
  document.querySelector('#sessions-heading').textContent = pending
    ? 'Action needed'
    : 'Agent tabs';
  document.querySelector('#session-help').hidden = pending > 0 || state.accessStopped;
  document.querySelector('#sessions').hidden = sessions.length === 0;
  const list = document.querySelector('#session-list');
  const controlLabels = {
    AGENT_CONTROL: 'Agent in control',
    DISCONNECTED: 'Connection paused',
    HANDOFF_PENDING: 'Pausing agent',
    HUMAN_CONTROL: 'Your turn',
  };
  list.replaceChildren();
  for (const session of sessions) {
    const row = document.createElement('div');
    row.className = 'session-row';
    const title = document.createElement('p');
    const takingControl =
      activeActions.get(session.id) === 'pause' &&
      ['AGENT_CONTROL', 'DISCONNECTED'].includes(session.control);
    const controlLabel = takingControl ? 'Requesting control' : controlLabels[session.control];
    title.textContent =
      session.title +
      ' · ' +
      session.surfaceId.slice(0, 8) +
      ' · ' +
      (session.releaseOnly
        ? 'Access stopped'
        : session.staged
          ? session.offered
            ? 'Offered to agent'
            : session.offerReady
              ? 'Ready for you'
              : 'Waiting for website'
          : controlLabel);
    row.append(title);
    if (isPending(session)) {
      const prompt = document.createElement('p');
      prompt.textContent = interventionReasons[session.intervention.reason];
      const instructions = document.createElement('p');
      instructions.textContent = session.automaticReturn
        ? 'After signing in here, switch back to your usual window. AgentLane can then continue.'
        : 'Then return to your usual window and choose Hand back to agent.';
      row.append(prompt, instructions);
    }
    const setupInstance = state.setupVersion.instance;
    const reviewHint = 'review-hint-' + list.childElementCount;
    let returnWarning;
    const returnText =
      'If this tab is selected, handing it back switches the agent window to the AgentLane start page.';
    const add = (label, op, extra = {}) => {
      const button = document.createElement('button');
      const returnToStart =
        op === 'resume' ||
        op === 'offer' ||
        (op === 'showTab' &&
          session.automaticReturn &&
          !session.releaseOnly &&
          !state.accessStopped);
      if (op === 'showTab') {
        const warning = document.createElement('p');
        warning.id = 'window-focus-' + list.childElementCount;
        warning.className = 'focus-warning';
        warning.textContent =
          'Opening this tab brings the shared window forward. Agent input in that window pauses until you switch back.';
        if (returnToStart) {
          warning.textContent += ' ' + returnText;
          returnWarning = warning;
        }
        button.setAttribute('aria-describedby', warning.id);
        row.append(warning);
      } else if (returnToStart) {
        if (!returnWarning) {
          returnWarning = document.createElement('p');
          returnWarning.id = 'return-start-' + list.childElementCount;
          returnWarning.className = 'return-warning';
          returnWarning.textContent = returnText;
          row.append(returnWarning);
        }
        button.setAttribute('aria-describedby', returnWarning.id);
      }
      button.type = 'button';
      button.textContent = label;
      if (op === 'decideReview') {
        button.className = 'decision ' + extra.decision;
        button.setAttribute('aria-describedby', reviewHint);
      }
      button.disabled =
        session.control === 'HANDOFF_PENDING' ||
        session.releasing ||
        activeActions.has(session.id) ||
        (op === 'offer' && !session.offerReady);
      button.addEventListener('click', async () => {
        if (preparing || activeActions.has(session.id)) return;
        button.disabled = true;
        await runAction({
          op,
          session: session.id,
          setupInstance,
          surfaceId: session.surfaceId,
          controlEpoch: session.controlEpoch,
          ...(returnToStart ? { returnToStart: true } : {}),
          ...extra,
        });
      });
      row.append(button);
    };
    if (session.releaseOnly || state.accessStopped) {
      if (!state.accessStopped && !session.releasing && !session.releaseFailed) {
        const note = document.createElement('p');
        note.textContent = 'This tab cannot be handed back. Release it to keep working in it.';
        row.append(note);
      }
      if (session.uncertain || session.navigationPending) {
        const warning = document.createElement('p');
        warning.textContent =
          'An action or input may be incomplete. Check the site before repeating anything.';
        row.append(warning);
      }
      if (session.control === 'HUMAN_CONTROL') {
        add('Open this tab', 'showTab');
        add(session.releaseFailed ? 'Retry releasing tab' : 'Release tab to me', 'release');
      }
      list.append(row);
      continue;
    }
    if (session.review) {
      const r = session.review;
      const box = document.createElement('div');
      box.className = 'review';
      const heading = document.createElement('strong');
      heading.textContent = 'Review one action';
      box.append(heading);
      const show = (label, value, quote = false) => {
        const line = document.createElement('p'),
          data = document.createElement('code');
        line.textContent = label;
        data.textContent = (quote ? JSON.stringify(value) : value).replace(
          /[\p{Cf}]/gu,
          (c) => '\\u{' + c.codePointAt(0).toString(16) + '}',
        );
        line.append(data);
        box.append(line);
      };
      show('Website', r.origin);
      show('App tenant', r.tenant);
      show('App user', r.user);
      show('Agent', r.agent);
      show('Objective', r.objective);
      show('Action', r.mode + ' · ' + r.role);
      show('Page label', r.name, true);
      if (r.destination) show('Destination', r.destination);
      if (r.value !== undefined) show('Exact input', r.value, true);
      const caution = document.createElement('p');
      caution.id = reviewHint;
      caution.textContent =
        'The app supplies these IDs. Other tabs can change the signed-in account. ' +
        'The page label is untrusted. Check the site, account, task and effect. Deny if unsure. Expires at ' +
        new Date(r.expiresAt).toLocaleTimeString() +
        '.';
      caution.className = 'review-hint';
      box.append(caution);
      row.append(box);
      add('Deny', 'decideReview', { reviewId: r.id, decision: 'denied' });
      add('Approve once', 'decideReview', { reviewId: r.id, decision: 'approved' });
    }
    if (session.control === 'HUMAN_CONTROL') {
      if (session.navigationPending) {
        const pendingNavigation = document.createElement('p');
        pendingNavigation.textContent = 'The previous navigation may still finish.';
        row.append(pendingNavigation);
      }
      add(session.automaticReturn ? 'Open for sign-in' : 'Open this tab', 'showTab');
      if (session.staged && !session.offered) add('Offer tab to agent', 'offer');
      if (session.staged) {
        const origin = document.createElement('p');
        origin.textContent = 'Sharing is limited to ' + session.stagedOrigin + ' at handover.';
        row.insertBefore(origin, row.querySelector('button'));
      }
      if (!session.staged && !session.automaticReturn && session.signInOrigin)
        add('Sign in at ' + session.signInOrigin + ' in my window', 'openSignIn', {
          origin: session.signInOrigin,
        });
      if (!session.staged && !session.failed) add('Hand back to agent', 'resume');
      if (!session.staged && session.failed) {
        const recovery = document.createElement('p');
        recovery.textContent = 'Release this tab to keep working in it.';
        row.append(recovery);
      }
      if (session.reofferOrigin)
        add('Offer to another agent at ' + session.reofferOrigin, 'offer', {
          origin: session.reofferOrigin,
        });
      add('Release tab to me', 'release');
    } else add('Take control', 'pause');
    if (!session.staged && session.accessUnsaved) {
      const warning = document.createElement('p');
      warning.textContent =
        'Observe only is active for this browser session. Save it before restarting Chrome.';
      row.append(warning);
      add('Save restriction', 'access', { access: 'observe' });
    } else if (!session.staged)
      add(session.access === 'observe' ? 'Allow interaction' : 'Observe only', 'access', {
        access: session.access === 'observe' ? 'interact' : 'observe',
      });
    list.append(row);
  }
}
