import { CoordinationError, describeFailure, interventionReasons } from './errors.js';
import {
  checkScope,
  checkDocument,
  revision as scopedRevision,
  imageDigest,
  readSemantic,
  requestReview,
  reviewState,
  performSemantic,
} from './scoped.js';
import { WorkspaceSelection, backgroundRequired } from './selection.js';
import { BrowserSafety } from './browser-safety.js';
import { frameWitness } from './frame-witness.js';
import {
  attachText,
  dragWithinDocument,
  downloadText,
  linkedPage,
  workflowControl,
} from './document-actions.js';
import { installSelectPicker } from './select-picker.js';
import { parseStartingPolicy } from './starting-websites.js';

// Retire observation capabilities and private review values as soon as control
// changes. Existing JavaScript references are not a secure memory-erasure API.
function clearObservation(owner) {
  owner.frame = null;
  owner.frameWitness = null;
  owner.scopedShot = undefined;
  owner.review = undefined;
  owner.framePauseGeneration = undefined;
}

const chromeHandbackRecovery = 'Wait for the operator to hand this tab back in Chrome setup.';
const releaseRecovery =
  'Check the site for incomplete actions. Choose Release tab to me in AgentLane setup. Do not replay interrupted actions.';
function requireRelease(error, { closing = false, documentChanged = false } = {}) {
  const details = describeFailure(error);
  // Some MCP clients present only the plain text error. Never direct
  // the operator to hand back a tab that can only be released.
  if (closing)
    error.message =
      'The tab may still close. Do not retry. Preserve unsaved work. If the tab remains, choose Release tab to me in AgentLane setup.';
  else if (documentChanged)
    error.message =
      'The page changed before AgentLane could navigate. Preserve any work and choose Release tab to me in AgentLane setup.';
  else if (
    ['HUMAN_CONTROL', 'BACKGROUND_TAB_REQUIRED', 'FOCUS_ISOLATION_UNSUPPORTED'].includes(
      details.code,
    )
  )
    error.message = 'Tab setup was interrupted. ' + releaseRecovery;
  else if (
    ['DEBUGGER_ATTACH_TIMEOUT', 'TAB_UPDATE_TIMEOUT', 'BROWSER_RULE_UPDATE_TIMEOUT'].includes(
      details.code,
    )
  )
    error.message += ' Choose Release tab to me in AgentLane setup.';
  error.details = {
    ...details,
    message: error.message,
    humanActionRequired: true,
    retrySafe: false,
    recovery: releaseRecovery,
  };
}
function hasOtherDocument(tab) {
  return Boolean(
    (tab.url && tab.url !== 'about:blank') || (tab.pendingUrl && tab.pendingUrl !== 'about:blank'),
  );
}
function tabEditRefused(error) {
  return /Tabs cannot be edited right now/.test(error.message);
}
function stopped(lane) {
  if (!lane.accessStopped)
    return new CoordinationError('GRANT_REVOKED', 'This tab is held for human release.', {
      humanActionRequired: true,
      recovery: releaseRecovery,
    });
  return new CoordinationError('GRANT_REVOKED', 'The browser owner stopped access.', {
    humanActionRequired: true,
    recovery: 'Ask the owner to review held tabs and decide whether to reconnect.',
  });
}

class PendingDocument extends CoordinationError {}
class ChildSessionGone extends Error {
  constructor() {
    super('The browser no longer has the child debugger session.');
  }
}

// Only this module holds real Chrome tab IDs. Never accept one from an agent.
export class Lane {
  constructor(api, commandTimeoutMs = 10000) {
    this.api = api;
    this.checkpoint = async () => {};
    this.saveAccessPolicies = async () => {};
    this.safety = new BrowserSafety(this);
    this.commandTimeoutMs = commandTimeoutMs;
    this.failed = null;
    this.captureSettleMs = 150;
    this.windowId = null;
    this.workspaceId = null;
    this.settingsVersion = crypto.randomUUID();
    this.accessStopped = false;
    this.generation = 0;
    this.focusEpoch = 0;
    this.selectionEpoch = 0;
    this.origins = [];
    this.mode = 'selected';
    this.sessions = new Map();
    this.pendingCreations = new Set();
    this.policies = new Map();
    this.framePreparations = new Set();
    this.cancelled = new Set();
    this.tail = Promise.resolve();
    this.sessionTails = new Map();
    this.stagingTail = Promise.resolve();
    this.captureQueue = [];
    this.capturesActive = 0;
    this.queued = 0;
    this.maxQueued = 128;
  }
  configure(windowId, origins, mode = 'selected') {
    if (this.sessions.size) throw Error('Close all sessions before reconfiguring');
    const policy = parseStartingPolicy(mode, origins);
    this.generation++;
    this.framePreparations.clear();
    this.windowId = windowId;
    this.workspaceId = crypto.randomUUID();
    this.mode = policy.mode;
    this.origins = policy.websites;
  }
  windowRemoved(windowId) {
    if (windowId !== this.windowId) return;
    this.generation++;
    this.windowId = null;
    this.workspaceId = null;
    for (const owner of this.sessions.values()) clearObservation(owner);
    this.sessions.clear();
    this.pendingCreations.clear();
    this.framePreparations.clear();
    this.failed = null;
  }
  url(value) {
    const u = new URL(value);
    if (
      !['http:', 'https:'].includes(u.protocol) ||
      u.username ||
      u.password ||
      (this.mode !== 'any' && !this.origins.includes(u.origin))
    )
      throw Error('Direct navigation URL is not approved in extension setup');
    return u.href;
  }
  // One marker per live owner, including when a broker waiter disconnects.
  captureFences = new WeakMap();
  // Ephemeral, per-owner grace after an acknowledged direct navigation.
  // No URL, image, or authority survives in this map.
  initialCaptures = new WeakMap();
  markCapture(session, id) {
    const owner = this.sessions.get(session);
    if (owner)
      this.captureFences.set(owner, { id, epoch: owner.controlEpoch, generation: this.generation });
  }
  run(message) {
    if (this.accessStopped) return Promise.reject(stopped(this));
    if (this.queued >= this.maxQueued)
      return Promise.reject(
        new CoordinationError(
          'QUEUE_FULL',
          'Lane queue capacity exceeded; operation was not queued.',
        ),
      );
    const generation = this.generation;
    const owner = this.sessions.get(message.session);
    if (message.expectedSurface && owner && message.expectedSurface !== owner.surfaceId)
      return Promise.reject(
        new CoordinationError('TARGET_OWNERSHIP_CONFLICT', 'The confirmed browser tab changed.'),
      );
    const epoch = owner?.controlEpoch;
    if (message.captureFence && owner) {
      const marker = this.captureFences.get(owner);
      if (
        marker?.id !== message.captureFence ||
        marker.epoch !== epoch ||
        marker.generation !== generation
      )
        return Promise.reject(
          new CoordinationError(
            'OPERATION_CANCELLED',
            'Ownership changed during browser memory admission. Nothing was dispatched.',
          ),
        );
      this.captureFences.delete(owner);
    }
    const context = {
      id: message.id || crypto.randomUUID(),
      op: message.op,
      dispatched: false,
      active: true,
      focusEpoch: this.focusEpoch,
      expectedOwner: owner,
      expectedEpoch: epoch,
    };
    const suspendedStatus = message.op === 'status' && owner?.suspended;
    this.queued++;
    // Read the suspended capability even if Chrome has not acknowledged its previous action.
    const next = Promise.all([
      this.tail,
      suspendedStatus ? undefined : this.sessionTails.get(message.session),
    ])
      .then(() => {
        const execute = () => {
          if (generation !== this.generation)
            throw Error(
              'Lane was recreated while the action was queued; it was not dispatched. Call lane_open in the prepared window.',
            );
          if (this.cancelled.has(message.session) && message.op !== 'close')
            throw Error('Session disconnected');
          if (
            owner &&
            (this.sessions.get(message.session) !== owner || owner.controlEpoch !== epoch)
          )
            throw new CoordinationError(
              'OPERATION_CANCELLED',
              'Ownership changed while queued; action was not dispatched.',
            );
          return this.execute({ ...message, context }, generation);
        };
        // The shared window has one selected-tab slot. Only staging/management
        // holds this mutex; renderer-targeted input on independent tabs may overlap.
        const initial = this.initialCaptures.get(owner);
        if (message.op !== 'status') this.initialCaptures.delete(owner);
        if (message.op === 'screenshot' && message.args?.allowLaneSelection !== true) {
          if (initial && !message.args?.guardPoint && !message.inspectionOnly)
            return this.captureAfterNavigation(execute, context, initial);
          // Allow two acquired images to settle concurrently. Actual readback remains exclusive.
          return this.scheduleCapture(execute);
        }
        if (message.op === 'open') return this.stage(execute, owner ? undefined : context);
        return ['adopt', 'close', 'screenshot'].includes(message.op)
          ? this.stage(execute)
          : execute();
      })
      .catch((error) => {
        error.details = {
          ...describeFailure(error, { mayHaveExecuted: context.dispatched }),
          operationId: context.id,
        };
        if (context.dispatched) {
          error.details.mayHaveExecuted = true;
          error.details.retrySafe = false;
          error.details.reasonCode = error.details.code;
          error.details.code = 'OPERATION_OUTCOME_UNKNOWN';
        }
        throw error;
      })
      .finally(() => {
        context.active = false;
        this.queued--;
      });
    if (suspendedStatus) return next;
    // Ordering promises must not retain the image returned to the caller.
    const tail = next.then(
      () => {},
      () => {},
    );
    context.settled = tail;
    this.sessionTails.set(message.session, tail);
    tail.finally(() => {
      if (this.sessionTails.get(message.session) === tail)
        this.sessionTails.delete(message.session);
    });
    return next;
  }
  stage(execute, opening) {
    const next = this.stagingTail.then(execute);
    this.stagingTail = next.then(
      () => {},
      () => {},
    );
    if (opening) {
      // Keep creation, guard installation and the initial dispatch exclusive.
      // Waiting on the site's reply needs only the owner's FIFO.
      const started = Promise.withResolvers();
      opening.releaseCreation = () => {
        opening.releaseCreation = undefined;
        opening.navigationSent = true;
        started.resolve();
      };
      this.stagingTail = Promise.race([this.stagingTail, started.promise]);
    }
    return next;
  }
  scheduleCapture(execute) {
    return new Promise((resolve, reject) => {
      const start = async () => {
        this.capturesActive++;
        try {
          resolve(await execute());
        } catch (error) {
          reject(error);
        } finally {
          this.capturesActive--;
          this.captureQueue.shift()?.();
        }
      };
      if (this.capturesActive < 2) void start();
      else this.captureQueue.push(start);
    });
  }
  async captureAfterNavigation(execute, context, initial) {
    // Chrome may acknowledge Page.navigate before tabs.get drops pendingUrl.
    // Yield the compositor slot while waiting. Re-enter the complete preflight
    // on the same queued operation. Once ownership was acquired or a protocol
    // read began, this wait is no longer available.
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.scheduleCapture(execute);
      } catch (error) {
        const delay = 30 * 2 ** attempt;
        if (
          !(error instanceof PendingDocument) ||
          context.epoch !== undefined ||
          context.dispatched ||
          attempt >= 3 ||
          performance.now() + delay > initial.until ||
          context.expectedEpoch !== initial.epoch ||
          context.focusEpoch !== initial.focusEpoch
        )
          throw error;
        await new Promise((resolve) => setTimeout(resolve, delay));
        if (this.accessStopped || context.expectedOwner.releaseOnly) throw stopped(this);
        if (this.focusEpoch !== context.focusEpoch)
          throw new CoordinationError(
            'FOCUS_ISOLATION_UNSUPPORTED',
            'Human focus changed while waiting for the first observation.',
            { humanActionRequired: true },
          );
        if (performance.now() > initial.until) throw error;
      }
    }
  }
  assertOwner(s) {
    const owner = s.owner || s;
    if (this.accessStopped || owner.releaseOnly) throw stopped(this);
    if (owner.generation !== this.generation || this.sessions.get(owner.session) !== owner)
      throw Error(
        'Lane was recreated; the previous action was not continued. Call lane_open for a fresh owned tab.',
      );
    if (this.cancelled.has(owner.session)) throw Error('Session disconnected');
    if (owner.failed) throw Error(owner.failed);
    if (
      owner.scope &&
      owner.operation?.op !== 'close' &&
      (Date.now() >= owner.scope.expiresAt ||
        owner.scope.settingsVersion !== this.settingsVersion ||
        !this.semanticConsent)
    )
      throw new CoordinationError('GRANT_REVOKED', 'Browser grant expired or revoked.');
    if (owner.operation?.active && owner.operation.focusEpoch !== this.focusEpoch)
      throw new CoordinationError(
        'FOCUS_ISOLATION_UNSUPPORTED',
        'Human focus changed during the operation; remaining input was fenced. Take a fresh screenshot after returning to your usual window.',
        { humanActionRequired: true },
      );
    if (
      owner.control !== 'AGENT_CONTROL' ||
      (owner.operation?.active && owner.operation.epoch !== owner.controlEpoch)
    )
      throw new CoordinationError(
        'HUMAN_CONTROL',
        'Session is paused for human control; explicit handback is required.',
        {
          humanActionRequired: true,
          recovery: ['HANDOFF_PENDING', 'HUMAN_CONTROL'].includes(owner.control)
            ? chromeHandbackRecovery
            : undefined,
        },
      );
    return owner;
  }
  assertCompanionParent(expected) {
    const parent = [...this.sessions.values()].find((owner) => owner.surfaceId === expected.id);
    if (!parent)
      throw new CoordinationError(
        'TARGET_OWNERSHIP_CONFLICT',
        'The parent tab changed during companion startup.',
      );
    if (parent.suspended || parent.failed)
      throw new CoordinationError(
        'SESSION_RECOVERY_REQUIRED',
        'Resolve the parent tab recovery before opening a companion.',
      );
    if (parent.control !== 'AGENT_CONTROL' || parent.access !== 'interact')
      throw new CoordinationError(
        'CAPABILITY_DENIED',
        'Opening a companion requires interaction access on the primary tab.',
      );
    if (parent.controlEpoch !== expected.controlEpoch)
      throw new CoordinationError(
        'OBSERVATION_REQUIRED',
        'The parent tab changed before the companion opened. Check the current tab before trying again.',
      );
  }
  // Read-only Chrome calls can hold the staging slot or a human control
  // transition. Missing evidence is never permission to proceed. Keep the
  // state checks outside this race so a late reply cannot change any owner.
  async readMetadata(read) {
    let timer;
    try {
      return await Promise.race([
        read(),
        new Promise((resolve) => {
          timer = setTimeout(() => resolve(null), this.commandTimeoutMs);
        }),
      ]);
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }
  async lookupWindow() {
    const windowId = this.windowId;
    const generation = this.generation;
    if (windowId === null) return null;
    // A failed query does not establish removal. Only the actual removal
    // event can invalidate every owner in a live window.
    const window = await this.readMetadata(() => this.api.windows.get(windowId));
    if (generation !== this.generation || windowId !== this.windowId)
      throw new CoordinationError(
        'SESSION_RECOVERY_REQUIRED',
        'The agent window changed during lookup. The next action was not dispatched. Check current status.',
      );
    return window?.id === windowId ? window : null;
  }
  async assertLane(owner) {
    if (this.windowId === null) throw Error('Prepare a lane in the extension first');
    const w = await this.lookupWindow();
    if (!w) {
      if (owner && this.sessions.get(owner.session) === owner) clearObservation(owner);
      throw new CoordinationError(
        'SESSION_RECOVERY_REQUIRED',
        'Chrome could not check the agent window. The operation was stopped.',
        { recovery: 'Check lane_open status, then take a fresh screenshot before input.' },
      );
    }
    if (w.id !== this.windowId || w.focused !== false)
      throw Error('Lane is focused by a human; input is paused. Switch to your own window.');
    if (w.state === 'minimized')
      throw Error('Lane is minimized; restore it manually. No focus fallback.');
  }
  async lookupTab(owner, { required = false } = {}) {
    const { session, generation, tabId } = owner;
    const current = () =>
      this.sessions.get(session) === owner &&
      generation === this.generation &&
      owner.session === session &&
      owner.tabId === tabId;
    // A queued check can outlive the owner before it even starts reading.
    const tab = current() ? await this.readMetadata(() => this.api.tabs.get(tabId)) : null;
    if (!current()) {
      if (!required) return null;
      if (this.accessStopped || owner.releaseOnly) throw stopped(this);
      throw new CoordinationError(
        'SESSION_RECOVERY_REQUIRED',
        'Lane was recreated; call lane_open for a fresh owned tab.',
      );
    }
    if (!tab || tab.id !== tabId || !Number.isSafeInteger(tab.windowId) || tab.windowId < 0) {
      if (!required) return null;
      clearObservation(owner);
      throw new CoordinationError(
        'SESSION_RECOVERY_REQUIRED',
        'Chrome could not check the owned tab. The operation was stopped.',
        { recovery: 'Check lane_open status, then take a fresh screenshot before input.' },
      );
    }
    if (tab.windowId === this.windowId) {
      // Once claimed, this tab is eligible for failed-open cleanup.
      // A new page before our own navigation must survive both the
      // remaining setup commands and any subsequent cleanup attempt.
      const opening = owner.operation;
      if (opening?.active && opening.op === 'open' && !opening.dispatched) {
        if (hasOtherDocument(tab)) opening.documentChanged = true;
        // A selection seen during setup counts even if its event was
        // missed and the tab returns to the background before cleanup.
        if (tab.active === true) opening.selectionChanged = true;
        if (required && opening.documentChanged)
          throw new CoordinationError(
            'TARGET_OWNERSHIP_CONFLICT',
            'The page changed before AgentLane could navigate.',
          );
        if (required) this.requireBackground(owner, tab);
      }
      return tab;
    }
    // A lookup can beat onDetached. Retire the exact owner, rules and
    // continuity witness now. The later event must be harmless.
    this.tabDetached(tabId);
    await this.checkpoint().catch(() => {});
    if (!required) return null;
    throw Error('Tab moved outside its lane; ownership revoked');
  }
  async owned(
    session,
    allowDetached = false,
    { settled = !allowDetached, frameReady = false, background = false } = {},
  ) {
    const s = this.sessions.get(session);
    if (!s)
      throw Error(
        'No owned tab. If the lane was reopened or the bridge reconnected, call lane_open to create a fresh owned tab.',
      );
    const tab = await this.lookupTab(s, { required: true });
    if (this.sessions.get(session) !== s || s.generation !== this.generation)
      throw Error('Lane was recreated; call lane_open for a fresh owned tab.');
    if ((frameReady || (s.reconciled && settled)) && s.control !== 'HUMAN_CONTROL')
      this.assertDocumentSettled(tab);
    if (frameReady && s.scope) checkDocument(s.scope, tab.url);
    if (background) this.requireBackground(s, tab);
    if (s.detached && !allowDetached) {
      this.assertOwner(s);
      if (s.detachReason !== 'target_closed')
        throw Error(
          'Debugger detached (' +
            (s.detachReason || 'unknown') +
            '); close session and create again',
        );
      // Chrome can destroy the debugging target while retaining the same tab.
      // No cancellation override: only a still-owned tab after target_closed may recover.
      if (s.reconciled) {
        try {
          await this.command(s, 'Page.enable');
        } catch (error) {
          if (!/not attached/i.test(error.message)) throw error;
          await this.attachDebugger(s);
        }
      } else await this.attachDebugger(s);
      s.detached = false;
      s.reconciled = false;
      this.invalidate(s.tabId, 'Debugger target reattached');
      await this.prepareTarget(s);
    }
    return s;
  }
  async tabEdit(operation, session, closing = false, expectedOwner) {
    const generation = expectedOwner?.generation ?? this.generation;
    for (let attempt = 0; attempt < 20; attempt++) {
      if (
        generation !== this.generation ||
        (expectedOwner && this.sessions.get(session) !== expectedOwner)
      )
        throw Error('Lane was recreated; tab management was not dispatched.');
      if (!closing && this.cancelled.has(session)) throw Error('Session disconnected');
      await this.assertLane();
      if (this.sessions.has(session)) {
        // A person can select a tab and then leave the window unfocused.
        // Losing a connection is not an explicit request to close that tab.
        const owner = await this.owned(session, true, {
          background: closing && this.cancelled.has(session),
        });
        if (owner.operation?.active && owner.operation.focusEpoch !== this.focusEpoch)
          throw new CoordinationError(
            'FOCUS_ISOLATION_UNSUPPORTED',
            'Human focus changed before tab management; operation was not dispatched.',
          );
      }
      if (generation !== this.generation)
        throw Error('Lane was recreated; the tab edit was not dispatched. Call lane_open.');
      if (!closing && this.cancelled.has(session)) throw Error('Session disconnected');
      try {
        return await operation();
      } catch (e) {
        // Chrome explicitly refuses edits before execution while a human drags tabs.
        // Retry only that documented refusal, never uncertain page input.
        if (attempt === 19 || !tabEditRefused(e)) throw e;
        await new Promise((resolve) => setTimeout(resolve, 150));
      }
    }
  }
  async attachDebugger(s) {
    this.assertOwner(s);
    await this.lookupTab(s, { required: true });
    this.assertOwner(s);
    const target = { tabId: s.tabId };
    const recovering = s.detached;
    const attachment = { pending: true, released: false };
    s.attachment = attachment;
    s.debuggerReleased = false;
    const attach = async () => {
      try {
        await this.api.debugger.attach(target, '1.3');
      } finally {
        attachment.pending = false;
      }
      // A move can retire the owner before Chrome attaches. Keep this
      // cleanup alive after timeout, but never prepare a late attachment.
      if (!attachment.released && this.sessions.get(s.session) !== s)
        await this.retireDebugger(target.tabId);
    };
    try {
      await this.browserChangeReply(
        attach(),
        () =>
          new CoordinationError(
            'DEBUGGER_ATTACH_TIMEOUT',
            'Chrome did not confirm debugger attachment.',
          ),
      );
    } catch (error) {
      // An initial open has its own cleanup. A previously live tab must
      // survive, with no second attach or input on an uncertain target.
      if (
        recovering &&
        error.details?.code === 'DEBUGGER_ATTACH_TIMEOUT' &&
        this.sessions.get(s.session) === s &&
        !s.releaseOnly
      ) {
        s.controlEpoch++;
        this.retainForRelease(s);
        if (s.control !== 'HANDOFF_PENDING') s.control = 'HUMAN_CONTROL';
        requireRelease(error);
        await this.checkpoint();
      }
      throw error;
    }
    this.assertOwner(s);
  }
  ownsTab(tabId) {
    return [...this.sessions.values()].some((owner) => owner.tabId === tabId);
  }
  recordCreationChange(tabId) {
    // Chrome events can precede the tabs.create reply that identifies
    // our tab. Remember IDs only to veto this one creation. At capacity
    // reject the claim even if the affected ID could not be recorded.
    if (this.creationChanges?.size < 256) this.creationChanges.add(tabId);
  }
  checkNewTab(tab, tabId, generation) {
    if (generation !== this.generation)
      throw Error(
        'Lane changed while opening the tab; call lane_open again in the prepared window.',
      );
    if (
      !Number.isSafeInteger(tabId) ||
      tabId < 0 ||
      tab?.id !== tabId ||
      tab.windowId !== this.windowId ||
      tab.active !== false ||
      hasOtherDocument(tab) ||
      this.creationChanges.size >= 256 ||
      this.creationChanges.has(tabId) ||
      this.ownsTab(tabId)
    )
      throw new CoordinationError(
        'TARGET_OWNERSHIP_CONFLICT',
        'Chrome could not confirm the new background tab. AgentLane did not navigate or close it.',
        {
          humanActionRequired: true,
          recovery: 'Review the workspace for an unclaimed tab before opening a fresh one.',
        },
      );
  }
  detachDebugger(tabId) {
    return this.browserChangeReply(
      this.api.debugger.detach({ tabId }),
      () =>
        new CoordinationError(
          'DEBUGGER_DETACH_TIMEOUT',
          'Chrome did not confirm debugger detachment.',
        ),
    );
  }
  async confirmDetachment({ tabId, attachment }) {
    try {
      await this.detachDebugger(tabId);
      if (attachment) attachment.released = true;
      return true;
    } catch {
      // An unattached snapshot cannot rule out a pending attach taking
      // effect later. Keep the release handle until Chrome confirms it.
      if (attachment?.pending) return false;
      // Chrome may already have detached before a worker restart. An
      // error or timeout alone cannot establish the end of interception.
      const targets = await this.readMetadata(() => this.api.debugger.getTargets());
      if (!Array.isArray(targets)) return false;
      const pages = targets.filter((t) => t.type === 'page' && t.tabId === tabId);
      return pages.length === 1 && pages[0].attached === false;
    }
  }
  async retireDebugger(tabId) {
    // Fetch interception can stall a moved page if Chrome rejects detach.
    // Retry only this cleanup, once, while the tab has no owner.
    for (let attempt = 0; attempt < 2; attempt++) {
      if (this.ownsTab(tabId)) return;
      try {
        await this.detachDebugger(tabId);
        return;
      } catch (error) {
        if (error.details?.code === 'DEBUGGER_DETACH_TIMEOUT') return;
        // The target can also have already closed or detached.
      }
    }
  }
  async prepareTarget(s) {
    await this.command(s, 'Page.enable');
    await this.safety.prepare(s);
    const support = await this.command(s, 'Runtime.evaluate', {
      expression: "CSS.supports('appearance', 'base-select')",
      returnByValue: true,
    });
    if (support.result?.value !== true)
      throw Error(
        'This Chrome version cannot keep select dropdowns inside the page. Update Chrome before using the lane.',
      );
    await this.preparePicker(s);
    await this.command(s, 'Page.setInterceptFileChooserDialog', { enabled: true });
    await this.command(s, 'Emulation.setDeviceMetricsOverride', {
      width: 1100,
      height: 760,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await this.command(s, 'Emulation.setFocusEmulationEnabled', { enabled: true });
  }
  async preparePicker(s) {
    await this.command(s, 'Page.enable');
    await this.command(s, 'Runtime.enable');
    await this.command(s, 'Runtime.addBinding', {
      name: '__agentlanePickerBlocked',
      executionContextName: 'agentlane-select-picker',
    });
    await this.command(s, 'Page.addScriptToEvaluateOnNewDocument', {
      source: `(${installSelectPicker.toString()})();`,
      worldName: 'agentlane-select-picker',
      runImmediately: true,
    });
    await this.command(s, 'Target.setAutoAttach', {
      autoAttach: true,
      waitForDebuggerOnStart: true,
      flatten: true,
      filter: [{ type: 'iframe', exclude: false }],
    });
  }
  attachFrame(source, params) {
    if (params.targetInfo.type !== 'iframe') return;
    const entry = [...this.sessions].find(([, session]) => session.tabId === source.tabId);
    if (!entry) return;
    const [id, owner] = entry;
    if (this.accessStopped || owner.releaseOnly) return;
    const generation = owner.generation;
    const target = params.targetInfo.targetId;
    const child = source.sessionId ? undefined : this.safety.child(owner, target);
    // A debugger command can lose its callback when Chrome destroys a child.
    // Only its specific pending preparation can race confirmed removal.
    let retirement, drain;
    if (child && params.sessionId && !child.session) {
      child.session = params.sessionId;
      retirement = new Promise((resolve) => {
        // Give a queued callback (including a real preparation error) priority
        // over our missing-callback path. A retired frame is never resumed.
        child.finish = () => {
          drain ??= setTimeout(() => resolve(child), 0);
        };
      });
    }
    const preparation = (async () => {
      await this.owned(id);
      const frame = {
        tabId: source.tabId,
        childSessionId: params.sessionId,
        generation,
        owner,
        retirement,
        child,
      };
      await this.safety.prepare(frame);
      await this.preparePicker(frame);
      await this.owned(id);
      // Only child frames of an owned tab are resumed; never attach to another tab.
      await this.command(frame, 'Runtime.runIfWaitingForDebugger');
    })().catch(async (error) => {
      // Chrome may reject the pending debugger command just before sending
      // the removal events. Continue fencing the tab while waiting for proof.
      if (!retirement || !(error instanceof ChildSessionGone)) throw error;
      if (!(child.detached && child.removed)) {
        let timer;
        try {
          await Promise.race([
            retirement,
            new Promise((r) => {
              timer = setTimeout(r, 60);
            }),
          ]);
        } finally {
          clearTimeout(timer);
        }
      }
      // A removed, detached iframe has no renderer to prepare or resume.
      if (
        child.detached &&
        child.session === params.sessionId &&
        this.safety.confirmRemoval(owner, target, child)
      )
        return;
      throw error;
    });
    owner.preparations ??= new Set();
    owner.preparations.add(preparation);
    this.framePreparations.add(preparation);
    preparation
      .catch(() => {
        if (generation !== this.generation) return;
        // A preceding interception failure can reject child preparation too.
        // Preserve that diagnosis instead of replacing it with a picker error.
        owner.failed ??=
          'Could not protect an embedded select picker; close the session and reload the extension.';
      })
      .finally(() => {
        if (retirement) {
          clearTimeout(drain);
          delete child.finish;
        }
        owner.preparations.delete(preparation);
        this.framePreparations.delete(preparation);
      });
    return preparation;
  }
  assertDocumentSettled(tab) {
    if (!tab.pendingUrl) return;
    this.invalidate(tab.id, 'Chrome reported a pending document');
    throw new PendingDocument(
      'OBSERVATION_REQUIRED',
      'Chrome is still navigating. Observe again after the pending document settles.',
    );
  }
  async pairedInput(s, method, down, up, revision, witness) {
    if (witness) {
      const operation = s.operation;
      operation.readingClickWitness = true;
      try {
        const image = await this.stage(() =>
          this.command(s, 'Page.captureScreenshot', {
            format: 'png',
            fromSurface: true,
            captureBeyondViewport: false,
          }),
        );
        if ((await frameWitness(image.data, witness.point)) !== witness.digest)
          throw new CoordinationError(
            'OBSERVATION_REQUIRED',
            'Pixels around the click point changed. Take a fresh guarded screenshot.',
          );
      } finally {
        operation.readingClickWitness = false;
      }
      this.assertOwner(s);
    }
    // A crash between down and up can leave renderer state ambiguous. Never inject a
    // compensating release after takeover, movement, or reconnection.
    s.releasePending = true;
    if (s.persistent) await this.checkpoint();
    try {
      await this.command(s, method, down, revision);
    } catch (error) {
      if (!s.operation?.dispatched) {
        s.releasePending = false;
        if (s.persistent) await this.checkpoint();
      }
      throw error;
    }
    await this.command(s, method, up);
    s.releasePending = false;
    if (s.persistent) await this.checkpoint();
  }
  async command(s, method, params = {}, expectedRevision) {
    const generation = s.generation;
    const owner = this.assertOwner(s);
    const operation = owner.operation;
    if (
      owner.scope &&
      ((method === 'Runtime.callFunctionOn' && operation?.op === 'semanticAction') ||
        method === 'Page.navigate')
    ) {
      if (method === 'Page.navigate') checkDocument(owner.scope, params.url);
      if (!operation.active || !(await this.confirmScope?.(owner, operation)))
        throw new CoordinationError(
          'GRANT_REVOKED',
          'The broker did not confirm the action grant.',
        );
      this.assertOwner(owner);
      if (
        !operation.active ||
        operation !== owner.operation ||
        (expectedRevision !== undefined && owner.navigationRevision !== expectedRevision)
      )
        throw new CoordinationError(
          'OBSERVATION_REQUIRED',
          'Control or navigation changed before dispatch.',
        );
    }
    await this.assertLane(owner);
    const tab = await this.lookupTab(owner, { required: true });
    this.assertOwner(s);
    if (generation !== this.generation)
      throw Error(
        'Lane was recreated; the previous action was not continued. Call lane_open for a fresh owned tab.',
      );
    if (expectedRevision !== undefined) {
      this.assertDocumentSettled(tab);
      if (owner.navigationRevision !== expectedRevision)
        throw new CoordinationError(
          'OBSERVATION_REQUIRED',
          'The tab navigated before the observed action. Take a fresh screenshot.',
        );
    }
    if (owner.scope && ['Page.captureScreenshot', 'Runtime.callFunctionOn'].includes(method)) {
      checkDocument(owner.scope, tab.url);
      if (operation?.active && operation.actionDeadline && Date.now() >= operation.actionDeadline)
        throw new CoordinationError('APPROVAL_REQUIRED', 'Action review expired before dispatch.');
    }
    if (method === 'Page.navigate' && operation?.companionParent)
      this.assertCompanionParent(operation.companionParent);
    const trackedNavigation =
      method === 'Page.navigate' && ['open', 'navigate', 'followHere'].includes(operation?.op);
    // A selected tab can raise its unfocused window on the very first
    // press. Check both Chrome's last answer and events during that read.
    const effect =
      /^(Input\.|Page\.navigate$)/.test(method) ||
      (method === 'Runtime.callFunctionOn' && !['followHere', 'semantic'].includes(operation?.op));
    if (effect || (method === 'Page.captureScreenshot' && operation?.inputFrame))
      this.requireBackground(owner, tab);
    if (s.retirement && s.child.detached && s.child.removed) throw new ChildSessionGone();
    let timer;
    try {
      if (operation && effect) operation.dispatched = true;
      const dispatch = this.api.debugger.sendCommand(
        { tabId: s.tabId, ...(s.childSessionId ? { sessionId: s.childSessionId } : {}) },
        method,
        params,
      );
      if (trackedNavigation) {
        owner.navigation = operation;
        const settled = () => {
          if (owner.navigation === operation) owner.navigation = null;
        };
        // The command deadline cannot cancel Chrome's pending navigation.
        dispatch.then(settled, settled);
        if (operation.op === 'open') {
          operation.releaseCreation?.();
          this.onInitialNavigation?.();
        }
      }
      const result = await Promise.race([
        dispatch,
        ...(s.retirement ? [s.retirement] : []),
        new Promise((_, reject) => {
          timer = setTimeout(() => {
            const failure =
              'Renderer command timed out; the cause is unknown. Observe current site state before deciding whether to close this owned session and open a fresh tab; ask the human to release/reset it if cleanup fails. Interrupted input was not replayed';
            const navigationStillOwned =
              !trackedNavigation ||
              (operation.epoch === owner.controlEpoch &&
                owner.control === 'AGENT_CONTROL' &&
                operation.focusEpoch === this.focusEpoch);
            if (!navigationStillOwned) {
              reject(
                new CoordinationError(
                  'HUMAN_CONTROL',
                  'Chrome has yet to acknowledge navigation after control changed.',
                ),
              );
              return;
            }
            if (generation === this.generation && this.sessions.get(owner.session) === owner) {
              owner.failed = failure;
              this.checkpoint().catch(() => {});
              this.api.debugger.detach({ tabId: s.tabId }).catch(() => {});
            }
            reject(new CoordinationError('RENDERER_TIMEOUT', failure));
          }, this.commandTimeoutMs);
        }),
      ]);
      if (generation !== this.generation)
        throw Error(
          'Lane was recreated; the previous action was not continued. Call lane_open for a fresh owned tab.',
        );
      this.assertOwner(s);
      if (s.retirement && result === s.child) throw new ChildSessionGone();
      return result;
    } catch (e) {
      if (e instanceof ChildSessionGone) throw e;
      if (
        s.retirement &&
        e?.message === '{"code":-32001,"message":"Session with given id not found."}'
      )
        throw new ChildSessionGone();
      const error = Error(method + ': ' + e.message);
      error.details = e.details;
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }
  async browserChangeReply(request, timeout) {
    // A missing reply must not strand staging or human release. Timeout
    // cannot cancel Chrome's request. Ignore a late reply and keep
    // normal tab and debugger events active.
    let timer;
    try {
      return await Promise.race([
        request,
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(timeout()), this.commandTimeoutMs);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }
  removeTab(tabId) {
    return this.browserChangeReply(
      this.api.tabs.remove(tabId),
      () =>
        new CoordinationError(
          'TAB_CLOSE_TIMEOUT',
          'Chrome has not confirmed the close. The tab may still close. Do not retry.',
          { mayHaveExecuted: true },
        ),
    );
  }
  createBlank(context) {
    const request = this.api.tabs.create({
      windowId: this.windowId,
      url: 'about:blank',
      active: false,
    });
    // Until Chrome replies it could still create a tab. Reserve its
    // capacity, but never claim or remove it on a late acknowledgement.
    this.pendingCreations.add(request);
    return this.browserChangeReply(
      request.finally(() => this.pendingCreations.delete(request)),
      () => {
        context.dispatched = true;
        return new CoordinationError(
          'TAB_CREATE_TIMEOUT',
          'Chrome did not confirm creation. A blank tab may appear. AgentLane did not navigate it. Do not retry automatically.',
          {
            humanActionRequired: true,
            recovery: 'Check the workspace for an unclaimed blank tab before opening a fresh one.',
          },
        );
      },
    );
  }
  async cleanupOpen(s, session, generation, tabId) {
    // A tab can leave the lane and even return during a failed open.
    // Window membership alone cannot restore the retired owner.
    const stillOwned = () =>
      generation === this.generation &&
      this.sessions.get(session) === s &&
      s.session === session &&
      s.generation === generation &&
      s.tabId === tabId;
    const unattended = () =>
      stillOwned() &&
      !this.safety.pendingWrites.has(tabId) &&
      !s.releaseOnly &&
      s.control === 'AGENT_CONTROL' &&
      s.operation?.focusEpoch === this.focusEpoch &&
      !s.operation.documentChanged &&
      !s.operation.selectionChanged;
    // An open can fail long after the person has selected the new tab.
    // Recheck before each edit, including after debugger detachment.
    for (const step of ['detach', 'remove']) {
      if (!unattended()) break;
      try {
        await this.assertLane(s);
      } catch {
        break;
      }
      if (!unattended()) break;
      const tab = await this.lookupTab(s);
      if (!unattended() || tab?.active !== false) break;
      if (step === 'detach') {
        if (!s.debuggerReleased && !(await this.confirmDetachment(s))) break;
        s.debuggerReleased = true;
        continue;
      }
      try {
        await this.removeTab(tabId);
      } catch (error) {
        // A lost acknowledgement is not permission to retry removal.
        if (stillOwned() && !tabEditRefused(error)) s.uncertain = true;
        break;
      }
      if (!stillOwned()) return;
      this.sessions.delete(session);
      await this.safety.retireRules(tabId).catch(() => {});
      return this.checkpoint();
    }
    if (!stillOwned() || s.releaseOnly) return;
    if (s.control === 'HUMAN_CONTROL' || s.control === 'HANDOFF_PENDING') {
      s.failed = 'This tab was interrupted during setup. Release it from the AgentLane popup.';
      // Keep the failed surface visible to the connected client until
      // release. A replacement worker may only offer it to the person.
      s.releaseOnRestart = true;
      s.uncertain = Boolean(s.uncertain || s.operation?.dispatched);
    } else {
      s.controlEpoch++;
      this.retainForRelease(s);
      s.control = 'HUMAN_CONTROL';
    }
    await this.checkpoint();
  }
  async navigateDocument(s, url, revision) {
    s.safetyBlock = null;
    const result = await this.command(s, 'Page.navigate', { url }, revision);
    if (!s.safetyBlock && result.errorText === 'net::ERR_BLOCKED_BY_CLIENT')
      s.safetyBlock = 'DOCUMENT_BLOCKED_BY_BROWSER';
    if (!result.errorText && ['open', 'navigate'].includes(s.operation?.op))
      this.initialCaptures.set(s, {
        until: performance.now() + 2000,
        epoch: s.operation.epoch,
        focusEpoch: s.operation.focusEpoch,
      });
    return result;
  }
  assertNavigationResult(s, result) {
    if (!result.errorText) return;
    throw new CoordinationError(
      s.safetyBlock || 'NAVIGATION_FAILED',
      s.safetyBlock
        ? 'The browser blocked this document navigation.'
        : 'Chrome reported a navigation failure.',
    );
  }
  requireBackground(s, tab) {
    if (tab.active === false && !(s.operation?.active && s.operation.selectionChanged)) return;
    clearObservation(s);
    throw backgroundRequired();
  }
  tabActivated(tabId, windowId) {
    if (windowId !== this.windowId) return;
    this.recordCreationChange(tabId);
    this.selectionEpoch++;
    this.selectedTab = tabId;
    for (const s of this.sessions.values()) {
      if (s.tabId !== tabId) continue;
      s.activationEpoch = (s.activationEpoch || 0) + 1;
      s.offered = false;
      clearObservation(s);
      s.frameInvalidation = 'Tab selected in the lane';
      if (s.operation?.active) s.operation.selectionChanged = true;
    }
  }
  focusChanged(windowId) {
    if (windowId !== this.windowId) return;
    this.focusEpoch++;
    for (const s of this.sessions.values()) {
      clearObservation(s);
      s.frameInvalidation = 'Human focused the lane';
    }
  }
  cancelPending(session) {
    // Nothing is owned yet. Keep the fence on the existing FIFO until
    // creation or adoption settles. Enqueuing close would consume a slot
    // and a full queue could reject it before Chrome returns the new tab.
    const pending = this.sessionTails.get(session);
    if (!pending) return Promise.resolve();
    if (this.cancelled.has(session)) return pending;
    this.cancelled.add(session);
    return pending.finally(() => this.cancelled.delete(session));
  }
  suspend(session) {
    const s = this.sessions.get(session);
    if (!s) {
      void this.cancelPending(session);
      return;
    }
    s.controlEpoch++;
    s.suspended = true;
    s.authReturn = undefined;
    clearObservation(s);
    if (s.control === 'AGENT_CONTROL') s.control = 'DISCONNECTED';
    this.checkpoint().catch(() => {});
  }
  retainForRelease(s) {
    s.releaseOnly = true;
    if (s.scope) s.scope = { origin: s.scope.origin, urls: s.scope.urls };
    s.offered = false;
    s.offerId = undefined;
    s.staged = false;
    s.stagedOrigin = undefined;
    s.authReturn = undefined;
    s.intervention = undefined;
    s.suspended = true;
    clearObservation(s);
    this.captureFences.delete(s);
    const active = s.operation?.active ? s.operation : undefined;
    s.uncertain = Boolean(s.uncertain || s.releasePending || s.navigation || active?.dispatched);
    return active;
  }
  // An emergency stop is not a handoff. Keep the exact targets and the
  // browser's safety rules for human release, never for renewed dispatch.
  // Latch every owner synchronously before waiting for any one renderer.
  async stopAccess() {
    this.accessStopped = true;
    this.documentConsent = false;
    this.semanticConsent = false;
    this.settingsVersion = crypto.randomUUID();
    this.generation++;
    this.framePreparations.clear();
    const settling = [];
    for (const s of this.sessions.values()) {
      s.generation = this.generation;
      s.controlEpoch++;
      const active = this.retainForRelease(s);
      // A navigation can continue in Chrome. No more input will be sent.
      if (active?.dispatched && active !== s.navigation && active.settled) {
        s.control = 'HANDOFF_PENDING';
        settling.push([s, active.settled]);
      } else s.control = 'HUMAN_CONTROL';
    }
    if (settling.length) {
      let timer;
      try {
        await Promise.race([
          Promise.allSettled(settling.map(([, done]) => done)),
          new Promise((resolve) => {
            timer = setTimeout(resolve, 2000);
          }),
        ]);
      } finally {
        clearTimeout(timer);
        for (const [s] of settling) {
          if (this.sessions.get(s.session) === s) s.control = 'HUMAN_CONTROL';
        }
      }
    }
    await this.checkpoint();
  }
  async pause(session, reason) {
    const s = this.sessions.get(session);
    if (!s) throw Error('No owned tab');
    if (!['AGENT_CONTROL', 'DISCONNECTED'].includes(s.control))
      throw Error('Session is already paused');
    s.controlEpoch++;
    s.control = 'HANDOFF_PENDING';
    if (reason) s.intervention = { id: crypto.randomUUID(), reason, state: 'REQUESTED' };
    clearObservation(s);
    const active = s.operation?.active ? s.operation : undefined;
    const mayHaveExecuted = Boolean(active?.dispatched);
    // The first open has no confirmed surface to hand back. Preserve a
    // release handle across worker restarts, even for an ephemeral owner.
    if (active?.op === 'open' && active === s.navigation) this.retainForRelease(s);
    // A guarded readback has yet to dispatch input. The control epoch fences
    // its continuation even if the operator hands back before it settles.
    const readingClickWitness = active?.readingClickWitness;
    // The dispatched browser navigation has no remaining input phases.
    if (active && !readingClickWitness && active !== s.navigation) await active.settled;
    if (this.sessions.get(session) !== s) throw Error('Ownership changed during handoff');
    s.control = 'HUMAN_CONTROL';
    await this.checkpoint();
    return { control: s.control, mayHaveExecuted };
  }
  assertExpectedControl(s, expected) {
    if (
      expected &&
      (s?.surfaceId !== expected.surfaceId || s?.controlEpoch !== expected.controlEpoch)
    )
      throw Error(
        'Control changed since this view was refreshed. Review the tab before trying again.',
      );
  }
  // Only the packaged popup (or the same sign-in proof it opened)
  // permits leaving a selected, held surface for our own start document.
  async prepareReturn(s, expected, { proof, origin, inStage = false } = {}) {
    const validateTarget = (tab) => {
      if (proof && (tab.pendingUrl || tab.status !== 'complete' || tab.url !== proof.url))
        throw backgroundRequired();
      if (origin && this.surface(s, tab).origin !== origin) throw backgroundRequired();
    };
    const selection = new WorkspaceSelection(this, s, () => {
      if (s.control !== 'HUMAN_CONTROL' || (s.detached && !s.reconciled))
        throw backgroundRequired();
      if (
        proof &&
        (s.authReturn !== proof ||
          !proof.opened ||
          proof.epoch !== s.controlEpoch ||
          s.suspended ||
          s.detached ||
          s.safetyBlock ||
          proof.revision !== s.navigationRevision ||
          !proof.accepted ||
          !proof.committed ||
          proof.committed !== proof.response)
      )
        throw backgroundRequired();
    });
    const tab = await selection.target();
    selection.check();
    validateTarget(tab);
    if (tab.active) {
      if (expected?.returnToStart !== true || proof?.attempted) throw backgroundRequired();
      const select = () =>
        selection.select(false, validateTarget, () => {
          if (proof) proof.attempted = true;
        });
      if (inStage) await select();
      else await this.stage(select);
      selection.check();
    }
    return selection;
  }
  async resume(session, expected, proof) {
    const s = await this.owned(session, true);
    if (this.accessStopped || s.releaseOnly) throw stopped(this);
    this.assertExpectedControl(s, expected);
    if (s.control !== 'HUMAN_CONTROL') throw Error('Session is not under human control');
    if (s.staged || s.locating || s.returning)
      throw Error('This tab cannot be handed back right now.');
    if (s.failed) throw Error(s.failed);
    s.returning = true;
    try {
      const selection = await this.prepareReturn(s, expected, { proof });
      selection.check();
    } finally {
      s.returning = false;
    }
    s.controlEpoch++;
    s.control = s.suspended ? 'DISCONNECTED' : 'AGENT_CONTROL';
    clearObservation(s);
    s.virtualPointer = null;
    s.authReturn = undefined;
    s.frameInvalidation = 'Browser control returned; fresh observation required';
    if (s.intervention) s.intervention = { ...s.intervention, state: 'RETURNED' };
    await this.checkpoint();
    return { control: s.control, observationRequired: true };
  }
  async maybeReturnAfterSignIn(s) {
    const proof = s.authReturn;
    if (
      !proof?.opened ||
      !proof.accepted ||
      !proof.committed ||
      proof.committed !== proof.response ||
      proof.epoch !== s.controlEpoch ||
      proof.revision !== s.navigationRevision ||
      proof.attempted ||
      proof.checking ||
      s.locating ||
      s.suspended ||
      s.detached ||
      s.safetyBlock ||
      s.control !== 'HUMAN_CONTROL'
    )
      return false;
    proof.checking = true;
    try {
      return Boolean(
        await this.resume(
          s.session,
          {
            surfaceId: s.surfaceId,
            controlEpoch: proof.epoch,
            returnToStart: proof.returnToStart,
          },
          proof,
        ),
      );
    } finally {
      if (proof.attempted && s.authReturn === proof) s.authReturn = undefined;
      proof.checking = false;
    }
  }
  setAccess(session, access) {
    if (!['observe', 'interact'].includes(access)) throw Error('Unknown access policy');
    const s = this.sessions.get(session);
    if (!s) throw Error('No owned tab');
    if (this.accessStopped || s.releaseOnly) throw stopped(this);
    this.recordAccessPolicy(session, access);
    s.authReturn = undefined;
    s.controlEpoch++;
    clearObservation(s);
    s.access = access;
  }
  recordAccessPolicy(session, access) {
    if (access === 'observe') {
      if (!this.policies.has(session) && this.policies.size >= 256)
        throw Error('Access policy capacity exceeded');
      this.policies.set(session, 'observe');
    } else this.policies.delete(session);
  }
  async release(session) {
    const s = this.sessions.get(session);
    if (!s || s.control !== 'HUMAN_CONTROL') throw Error('Take human control before releasing');
    if (s.locating) throw Error('Wait for Chrome to show the tab before releasing it.');
    if (s.releasing) throw Error('Wait for the current release to finish.');
    s.controlEpoch++;
    clearObservation(s);
    this.captureFences.delete(s);
    // Retire the old identity before any await. Keep a human-only cleanup
    // handle until both Chrome and session storage acknowledge the release.
    // A failure cannot publish an offer, renew a grant or lose the retry.
    const held = {
      session,
      tabId: s.tabId,
      generation: this.generation,
      surfaceId: s.surfaceId,
      controlEpoch: s.controlEpoch,
      control: 'HUMAN_CONTROL',
      access: s.access,
      scope: s.scope && { origin: s.scope.origin, urls: s.scope.urls },
      navigationRevision: s.navigationRevision,
      suspended: true,
      releaseOnly: true,
      releasing: true,
      releasePending: s.releasePending,
      uncertain: Boolean(s.uncertain || s.releasePending || s.navigation),
      debuggerReleased: s.debuggerReleased,
      attachment: s.attachment,
      releaseComplete: s.releaseComplete,
    };
    this.sessions.set(session, held);
    try {
      if (!held.releaseComplete) {
        await this.checkpoint();
        if (this.sessions.get(session) !== held) return { released: true };
        if (!held.debuggerReleased) {
          if (!(await this.confirmDetachment(held)) && this.sessions.get(session) === held)
            throw Error('Chrome could not confirm debugger detachment.');
          held.debuggerReleased = true;
        }
        if (this.sessions.get(session) !== held) return { released: true };
        await this.safety.removeRules(held.tabId);
        held.releaseComplete = true;
      }
      await this.checkpoint();
      if (this.sessions.get(session) === held) this.sessions.delete(session);
      return { released: true };
    } catch {
      held.releaseFailed = true;
      throw Error('Chrome could not confirm release. Retry releasing the tab from setup.');
    } finally {
      held.releasing = false;
    }
  }
  retireTabGuards(tabId) {
    void this.retireDebugger(tabId);
    this.safety.retireRules(tabId).catch(() => {});
  }
  tabDetached(tabId) {
    this.recordCreationChange(tabId);
    for (const [session, s] of this.sessions) {
      if (s.tabId !== tabId) continue;
      s.controlEpoch++;
      clearObservation(s);
      this.sessions.delete(session);
      this.retireTabGuards(tabId);
      return true;
    }
    return false;
  }
  holdDisconnectedTab(session, owner, uncertain) {
    if (
      !owner ||
      this.sessions.get(session) !== owner ||
      this.accessStopped ||
      owner.releaseOnly ||
      owner.staged ||
      owner.persistent ||
      owner.transient
    )
      return Promise.resolve();
    if (uncertain) owner.uncertain = true;
    this.retainForRelease(owner);
    // A saturated queue can refuse the close while input is still running.
    // Use the normal takeover barrier before enabling human release.
    const held = owner.control === 'AGENT_CONTROL' ? this.pause(session) : this.checkpoint();
    return held.catch(() => {});
  }
  cancel(session) {
    const owner = this.sessions.get(session);
    if (this.accessStopped || owner?.releaseOnly) return Promise.resolve();
    if (!owner) return this.cancelPending(session);
    this.cancelled.add(session);
    owner.controlEpoch++;
    clearObservation(owner);
    if (owner.control !== 'AGENT_CONTROL') {
      this.cancelled.delete(session);
      // A pending takeover still has to settle any input already sent. A
      // one-use connection that goes away has nobody to receive a handback.
      if (owner.control !== 'HANDOFF_PENDING') owner.control = 'HUMAN_CONTROL';
      return this.holdDisconnectedTab(session, owner);
    }
    const inFlight = owner.operation?.active && owner.operation.dispatched;
    return this.run({ session, op: 'close' })
      .catch((error) =>
        this.holdDisconnectedTab(session, owner, inFlight || error.details?.mayHaveExecuted),
      )
      .finally(() => this.cancelled.delete(session));
  }
  invalidate(tabId, reason = 'page navigation') {
    for (const s of this.sessions.values()) {
      if (s.tabId !== tabId) continue;
      s.navigationRevision = (s.navigationRevision || 0) + 1;
      clearObservation(s);
      s.frameInvalidation = reason;
    }
  }
  surface(s, tab) {
    let origin = null;
    try {
      origin = new URL(this.url(tab?.url)).origin;
    } catch {}
    return {
      id: s.surfaceId,
      control: s.control,
      connected: !s.suspended,
      access: s.access,
      origin,
      navigationRevision: s.navigationRevision,
      browserBlock: s.safetyBlock ?? null,
      failed: Boolean(s.failed),
      intervention: s.intervention ?? null,
      ...(s.scope ? { review: reviewState(s) } : {}),
      ...(s.authReturn?.epoch === s.controlEpoch ? { automaticReturn: true } : {}),
      observationRequired: true,
    };
  }
  // The popup can offer a selected tab only through the disclosed return
  // path. Discovery and adoption always require an inactive target.
  readyToOffer(s, tab, origin = s.stagedOrigin) {
    return Boolean(
      typeof origin === 'string' &&
      !this.accessStopped &&
      !s.releaseOnly &&
      s.control === 'HUMAN_CONTROL' &&
      this.sessions.get(s.session) === s &&
      s.generation === this.generation &&
      tab?.id === s.tabId &&
      tab.windowId === this.windowId &&
      typeof tab.active === 'boolean' &&
      !tab.pendingUrl &&
      tab.status === 'complete' &&
      !s.failed &&
      (!s.detached || s.reconciled) &&
      !s.releasePending &&
      !s.navigation &&
      this.surface(s, tab).origin === origin,
    );
  }
  async shareable(s, origin = s.stagedOrigin) {
    const tab = await this.lookupTab(s);
    return tab?.active === false && this.readyToOffer(s, tab, origin);
  }
  offer(session, expectedOrigin, expectedControl) {
    return this.stage(async () => {
      const s = this.sessions.get(session);
      if (this.accessStopped || s?.releaseOnly) throw stopped(this);
      this.assertExpectedControl(s, expectedControl);
      if (
        !s ||
        s.control !== 'HUMAN_CONTROL' ||
        s.locating ||
        s.returning ||
        !(s.staged || s.suspended)
      )
        throw Error('Take control of a prepared or disconnected tab before offering it.');
      const origin = s.staged ? s.stagedOrigin : new URL(this.url(expectedOrigin)).origin;
      s.returning = true;
      try {
        const selection = await this.prepareReturn(s, expectedControl, { origin, inStage: true });
        if (!(await this.shareable(s, origin)))
          throw Error('Wait for the shared tab to load at the displayed website.');
        selection.check();
      } finally {
        s.returning = false;
      }
      if (!s.staged) {
        if ([...this.sessions.values()].filter((s) => s.staged).length >= 8)
          throw Error('Finish or release an existing shared tab first.');
        // Explicit reassignment retires the old adapter's authority without touching Chrome.
        this.sessions.delete(session);
        s.session = 'share:' + crypto.randomUUID();
        s.staged = true;
        s.stagedOrigin = origin;
        s.suspended = false;
        s.persistent = false;
        s.transient = false;
        s.intervention = undefined;
        s.controlEpoch++;
        this.sessions.set(s.session, s);
        const stagedEpoch = s.controlEpoch;
        const activation = s.activationEpoch;
        await this.checkpoint();
        if (
          this.sessions.get(s.session) !== s ||
          s.controlEpoch !== stagedEpoch ||
          s.locating ||
          activation !== s.activationEpoch ||
          !(await this.shareable(s, origin)) ||
          s.controlEpoch !== stagedEpoch ||
          s.locating ||
          activation !== s.activationEpoch
        )
          throw Error('Control changed before the tab offer could be published.');
      }
      if (!s.offered) s.offerId = crypto.randomUUID();
      s.offered = true;
    });
  }
  async status(session, recover) {
    const generation = this.generation;
    const owner = this.sessions.get(session);
    const window = await this.lookupWindow();
    const tab = owner && (await this.lookupTab(owner));
    const candidates = [...this.sessions.values()].filter((s) => s.staged && s.offered);
    const offers = await Promise.all(
      candidates.map(async (s) =>
        (await this.shareable(s)) && s.offered
          ? { id: s.offerId, surfaceId: s.surfaceId, origin: s.stagedOrigin }
          : null,
      ),
    );
    if (generation !== this.generation)
      throw new CoordinationError(
        'SESSION_RECOVERY_REQUIRED',
        'The browser workspace changed during status. Request current status.',
      );
    const surface =
      window && tab?.windowId === window.id && this.sessions.get(session) === owner
        ? { ...this.surface(owner, tab), controlEpoch: owner.controlEpoch }
        : null;
    return {
      workspaceId: window ? this.workspaceId : null,
      companionOpenFence: true,
      companionAdoptFence: true,
      workspaceState: !window
        ? 'UNAVAILABLE'
        : window.focused
          ? 'FOCUSED'
          : window.state === 'minimized'
            ? 'MINIMIZED'
            : 'READY',
      recoveryRequired: recover || Boolean(owner?.suspended),
      surface,
      // A failed Chrome lookup cannot certify the end of an existing hold.
      ...(owner && this.sessions.get(session) === owner && (!window || !tab)
        ? { surfaceLookupUnavailable: true }
        : {}),
      offers: offers.filter(Boolean),
      ...(recover && window && !owner && !this.sessions.has(session)
        ? { recoveryWitnessAbsent: true }
        : {}),
    };
  }
  async execute(
    {
      session,
      op,
      args = {},
      persistent = false,
      transient = false,
      recover = false,
      staged = false,
      inspectionOnly = false,
      scope,
      pauseGeneration,
      context = { id: crypto.randomUUID(), dispatched: false },
    },
    generation = this.generation,
  ) {
    if (this.accessStopped || this.sessions.get(session)?.releaseOnly) throw stopped(this);
    if (generation !== this.generation)
      throw Error('Lane was recreated; action was not dispatched.');
    if (this.cancelled.has(session) && op !== 'close') throw Error('Session disconnected');
    if (typeof session !== 'string' || !session) throw Error('Missing session');
    if (
      ![
        'open',
        'status',
        'adopt',
        'handoff',
        'close',
        'screenshot',
        'structure',
        'semantic',
        'semanticReview',
        'semanticAction',
        'click',
        'hover',
        'type',
        'attachText',
        'attachBytes',
        'workflowClick',
        'workflowFill',
        'drag',
        'downloadText',
        'downloadBytes',
        'followHere',
        'key',
        'scroll',
        'navigate',
      ].includes(op)
    )
      throw Error('Unsupported operation');
    checkScope(
      scope,
      this.sessions.get(session),
      op,
      args,
      this.semanticConsent &&
        this.documentConsent &&
        scope?.settingsVersion === this.settingsVersion,
    );
    if (scope && (staged || persistent || transient || recover))
      throw new CoordinationError('CAPABILITY_DENIED', 'Scoped ownership must be ephemeral.');
    if (op === 'status') return this.status(session, recover);
    if (recover && !this.sessions.has(session)) {
      if (op === 'close') return { closed: false, sessionReset: true };
      throw new CoordinationError(
        'SESSION_RECOVERY_FAILED',
        'The previous browser capability no longer exists. No tab was adopted or recreated. Call lane_close to acknowledge the loss before opening a fresh tab.',
        {
          recovery:
            'Acknowledge the lost tab with lane_close, then use lane_open status to find a shared tab.',
        },
      );
    }
    if (op === 'handoff') {
      if (!Object.hasOwn(interventionReasons, args.reason))
        throw Error('Unsupported human intervention reason');
      const s = await this.owned(session, true);
      if (s.intervention?.state === 'REQUESTED' && s.control === 'HUMAN_CONTROL')
        return { ...this.surface(s), handoffRequested: true };
      if (
        !['AGENT_CONTROL', 'HUMAN_CONTROL'].includes(s.control) ||
        s.controlEpoch !== context.expectedEpoch
      )
        throw new CoordinationError('HUMAN_CONTROL', 'The tab is already paused or disconnected.');
      if (args.returnOnSignIn !== undefined) {
        const target = new URL(this.url(args.returnOnSignIn));
        const secure =
          target.protocol === 'https:' ||
          ['localhost', '127.0.0.1', '[::1]'].includes(target.hostname);
        if (
          !['authentication', 'security_challenge', 'sso'].includes(args.reason) ||
          !secure ||
          target.search ||
          target.hash ||
          this.mode !== 'selected' ||
          s.control !== 'AGENT_CONTROL'
        )
          throw Error(
            'Automatic return requires a selected sign-in completion page and agent control.',
          );
        s.authReturn = { url: target.href, epoch: s.controlEpoch + 1 };
      }
      // This command runs on the owner queue after all preceding input has settled.
      s.controlEpoch++;
      s.control = 'HUMAN_CONTROL';
      clearObservation(s);
      s.intervention = { id: context.id, reason: args.reason, state: 'REQUESTED' };
      context.dispatched = true;
      await this.checkpoint();
      return { ...this.surface(s), handoffRequested: true };
    }
    if (op === 'close') {
      await this.assertLane(context.expectedOwner);
      if (generation !== this.generation)
        throw Error('Lane was recreated; close was not dispatched.');
      const s = await this.owned(session, true);
      if (
        context.expectedOwner &&
        (s !== context.expectedOwner || s.controlEpoch !== context.expectedEpoch)
      )
        throw Error('Ownership changed; close was not dispatched.');
      if (s.control !== 'AGENT_CONTROL' && !this.cancelled.has(session))
        throw new CoordinationError(
          'HUMAN_CONTROL',
          'Human-controlled tab cannot be closed by the agent.',
        );
      context.epoch = s.controlEpoch;
      s.operation = context;
      await this.tabEdit(
        async () => {
          if (s.control !== 'AGENT_CONTROL')
            throw new CoordinationError(
              'HUMAN_CONTROL',
              'Control changed before the tab could be closed.',
            );
          if (this.sessions.get(session) !== s || s.controlEpoch !== context.epoch)
            throw new CoordinationError(
              'TARGET_OWNERSHIP_CONFLICT',
              'Ownership changed before the tab could be closed.',
            );
          if (this.cancelled.has(session) && context.selectionChanged) throw backgroundRequired();
          context.dispatched = true;
          try {
            await this.removeTab(s.tabId);
          } catch (error) {
            if (tabEditRefused(error)) context.dispatched = false;
            else if (this.sessions.get(session) === s && !s.releaseOnly) {
              // The request may still take effect. Fence any queued close,
              // including disconnect cleanup, before awaiting the checkpoint.
              s.controlEpoch++;
              this.retainForRelease(s);
              if (s.control !== 'HANDOFF_PENDING') s.control = 'HUMAN_CONTROL';
              requireRelease(error, { closing: true });
              await this.checkpoint();
            }
            throw error;
          }
        },
        session,
        true,
        s,
      );
      clearObservation(s);
      if (this.sessions.get(session) === s) this.sessions.delete(session);
      await this.safety.retireRules(s.tabId);
      await this.checkpoint();
      return { closed: true };
    }
    if (this.failed) throw Error(this.failed);
    await this.assertLane(context.expectedOwner);
    if (generation !== this.generation)
      throw Error('Lane was recreated; the action was not dispatched. Call lane_open.');
    if (op === 'open') {
      const surviving = this.sessions.get(session);
      if (surviving && (surviving.suspended || args.resumeOnly)) {
        const epoch = surviving.controlEpoch;
        await this.owned(session, true, { settled: true });
        if (this.sessions.get(session) !== surviving || surviving.controlEpoch !== epoch)
          throw Error('Ownership changed; session was not resumed.');
        if (!['DISCONNECTED', 'AGENT_CONTROL'].includes(surviving.control))
          throw new CoordinationError(
            'HUMAN_CONTROL',
            'Explicit human handback is required before resuming this session.',
            { humanActionRequired: true, recovery: chromeHandbackRecovery },
          );
        if (surviving.failed) throw Error(surviving.failed);
        const resumedEpoch = ++surviving.controlEpoch;
        surviving.control = 'AGENT_CONTROL';
        surviving.suspended = false;
        clearObservation(surviving);
        context.dispatched = true;
        await this.checkpoint();
        const current = await this.lookupTab(surviving, { required: true });
        if (
          this.sessions.get(session) !== surviving ||
          surviving.controlEpoch !== resumedEpoch ||
          surviving.control !== 'AGENT_CONTROL' ||
          surviving.suspended
        )
          throw new CoordinationError(
            'SESSION_RECOVERY_REQUIRED',
            'Control changed while resuming the tab. Check current status.',
          );
        return {
          opened: false,
          recovered: true,
          ...this.surface(surviving, current),
          width: 1100,
          height: 760,
        };
      }
      if (this.sessions.has(session)) throw Error('Session already owns a tab');
      if (args.resumeOnly)
        throw new CoordinationError(
          'SESSION_RECOVERY_FAILED',
          'No surviving tab for this connection. Use status to find an explicitly shared tab.',
        );
      if (this.policies.get(session) === 'observe')
        throw new CoordinationError(
          'CAPABILITY_DENIED',
          'This session permits observation only and cannot open a new website.',
          {
            recovery:
              'Ask the operator to prepare and offer a tab in AgentLane setup, then use lane_open status and adopt.',
          },
        );
      if (
        this.sessions.size + this.pendingCreations.size >= 64 ||
        (staged && [...this.sessions.values()].filter((s) => s.staged).length >= 8)
      )
        throw new CoordinationError(
          'QUEUE_FULL',
          this.pendingCreations.size
            ? 'AgentLane tab capacity includes unconfirmed creations. Wait for Chrome or release a tab first.'
            : 'AgentLane tab capacity reached. Finish or release a tab first.',
        );
      const url = this.url(args.url);
      context.companionParent = args.companionParent;
      // Creation holds the staging slot. Check both Chrome's original
      // reply and the live tab before installing guards or assigning an
      // owner whose failure cleanup would be allowed to close the tab.
      this.creationChanges = new Set();
      let tab;
      try {
        tab = await this.tabEdit(() => {
          if (context.companionParent) this.assertCompanionParent(context.companionParent);
          return this.createBlank(context);
        }, session);
        this.checkNewTab(tab, tab?.id, generation);
        const current = await this.readMetadata(() => this.api.tabs.get(tab.id));
        this.checkNewTab(current, tab.id, generation);
      } finally {
        this.creationChanges = undefined;
      }
      const s = {
        tabId: tab.id,
        scope,
        surfaceId: crypto.randomUUID(),
        session,
        staged,
        stagedOrigin: staged ? new URL(url).origin : undefined,
        control: 'AGENT_CONTROL',
        access: this.policies.get(session) || 'interact',
        persistent,
        transient,
        controlEpoch: 0,
        frame: null,
        detached: false,
        // Only a submitted attach can require debugger cleanup.
        debuggerReleased: true,
        navigationRevision: 0,
        generation,
      };
      context.epoch = 0;
      s.operation = context;
      this.sessions.set(session, s);
      try {
        this.assertOwner(s);
        await this.safety.installRules(tab.id, scope?.origin, scope?.urls, s);
        await this.attachDebugger(s);
        await this.prepareTarget(s);
        await this.tabEdit(
          () =>
            this.browserChangeReply(
              this.api.tabs.update(tab.id, { autoDiscardable: false }),
              () =>
                new CoordinationError(
                  'TAB_UPDATE_TIMEOUT',
                  'Chrome did not confirm tab setup. The requested site was not opened.',
                ),
            ),
          session,
          false,
          s,
        );
        await this.checkpoint();
        const result = await this.navigateDocument(s, url);
        if (scope) this.assertNavigationResult(s, result);
        if (staged) {
          s.controlEpoch++;
          s.control = 'HUMAN_CONTROL';
          await this.checkpoint();
        }
        return { opened: true, ...this.surface(s), width: 1100, height: 760 };
      } catch (e) {
        // A navigation failure can arrive while another tab edit is running.
        // Rejoin staging before cleanup only if we released it on dispatch.
        const cleanup = () => this.cleanupOpen(s, session, generation, tab.id);
        if (context.navigationSent) await this.stage(cleanup);
        else await cleanup();
        if (
          this.sessions.get(session) === s &&
          (s.releaseOnly || s.releaseOnRestart) &&
          !this.accessStopped
        )
          requireRelease(e, { documentChanged: context.documentChanged });
        throw e;
      }
    }
    if (op === 'adopt') {
      if (this.sessions.has(session)) throw Error('Session already owns a tab');
      if (args.companionParent) this.assertCompanionParent(args.companionParent);
      const origin = new URL(this.url(args.url)).origin;
      const s = [...this.sessions.values()].find(
        (candidate) => candidate.staged && candidate.offered && candidate.offerId === args.offerId,
      );
      if (!s || s.locating || s.stagedOrigin !== origin)
        throw new CoordinationError(
          'TAB_OFFER_UNAVAILABLE',
          'The tab offer is no longer available for the requested origin. Check lane_open status.',
        );
      const offerEpoch = s.controlEpoch;
      const confirmOffer = (shareable) => {
        if (args.companionParent) this.assertCompanionParent(args.companionParent);
        if (
          !shareable ||
          this.sessions.get(s.session) !== s ||
          s.generation !== this.generation ||
          !s.offered ||
          s.offerId !== args.offerId ||
          s.controlEpoch !== offerEpoch ||
          s.locating ||
          this.cancelled.has(session) ||
          context.focusEpoch !== this.focusEpoch
        )
          throw new CoordinationError(
            'TAB_OFFER_UNAVAILABLE',
            'The tab or workspace changed before adoption. Check lane_open status.',
          );
      };
      confirmOffer(await this.shareable(s));
      if (s.access === 'observe' && !this.policies.has(session)) {
        this.recordAccessPolicy(session, 'observe');
        try {
          // Keep the tab staged until the receiver's restriction is durable.
          await this.saveAccessPolicies();
          confirmOffer(await this.shareable(s));
        } catch (error) {
          this.recordAccessPolicy(session, 'interact');
          await this.saveAccessPolicies().catch(() => {});
          throw error;
        }
      }
      this.sessions.delete(s.session);
      s.session = session;
      s.staged = false;
      s.offered = false;
      s.offerId = undefined;
      s.persistent = persistent;
      s.transient = transient;
      s.access = this.policies.get(session) || 'interact';
      s.controlEpoch++;
      s.control = 'AGENT_CONTROL';
      clearObservation(s);
      s.virtualPointer = null;
      this.sessions.set(session, s);
      context.dispatched = true;
      await this.checkpoint();
      return { adopted: true, ...this.surface(s, { url: origin }), width: 1100, height: 760 };
    }
    const s = await this.owned(session, false, {
      frameReady: !['navigate', 'structure'].includes(op),
      background: op === 'semanticReview',
    });
    if (
      context.expectedOwner &&
      (s !== context.expectedOwner || s.controlEpoch !== context.expectedEpoch)
    )
      throw Error('Ownership changed; action was not dispatched.');
    context.epoch = s.controlEpoch;
    if (s.access === 'observe' && !['screenshot', 'structure', 'semantic'].includes(op))
      throw new CoordinationError(
        'CAPABILITY_DENIED',
        'This session permits observation only; browser input and navigation are denied.',
      );
    if (s.navigation)
      throw new CoordinationError(
        'OBSERVATION_REQUIRED',
        'Chrome is still resolving a previous navigation. Observe again after it settles.',
      );
    s.operation = context;
    this.assertOwner(s);
    await Promise.all([...(s.preparations || [])]);
    if (this.failed) throw Error(this.failed);
    if (op === 'semantic') {
      clearObservation(s);
      return readSemantic(
        this,
        s,
        {
          mode: 'read',
          ...(args.roles === undefined ? {} : { roles: args.roles }),
          ...(args.records === undefined ? {} : { records: args.records }),
        },
        s.navigationRevision,
      );
    }
    if (op === 'structure') {
      if (!this.documentConsent)
        throw Error('Accept the current page structure disclosure in AgentLane setup.');
      clearObservation(s);
      const revision = s.navigationRevision;
      const roles = [];
      let truncated = false;
      await this.command(s, 'Accessibility.enable');
      try {
        const { node } = await this.command(s, 'Accessibility.getRootAXNode');
        const pending = [{ node, depth: 0, parent: null }];
        let reads = 0;
        for (let cursor = 0; cursor < pending.length; cursor++) {
          const { node, depth, parent } = pending[cursor];
          // Expose standardized roles and hierarchy only. Never return names, values or CDP IDs.
          roles.push({ role: String(node.role?.value || 'unknown').slice(0, 64), depth, parent });
          const children = node.childIds?.length || 0;
          if (!children) continue;
          if (depth >= 5 || reads >= 16 || children > 64 || pending.length + children > 128) {
            truncated = true;
            continue;
          }
          reads++;
          const { nodes } = await this.command(s, 'Accessibility.getChildAXNodes', {
            id: node.nodeId,
          });
          for (const child of nodes.slice(0, Math.min(64, 128 - pending.length)))
            pending.push({ node: child, depth: depth + 1, parent: cursor });
          if (nodes.length > children) truncated = true;
        }
      } finally {
        await this.command(s, 'Accessibility.disable');
      }
      // A move or human focus can precede its event while the final AX reply
      // is pending. Do not release even bounded structure from a revoked tab.
      await this.assertLane();
      await this.owned(session, false, { settled: false });
      this.assertOwner(s);
      if (revision !== s.navigationRevision)
        throw Error('Page navigated during structure observation.');
      return {
        roles,
        truncated,
        navigationRevision: revision,
        ...(inspectionOnly ? { observationOnly: true } : {}),
      };
    }
    if (op === 'screenshot') {
      if (inspectionOnly && (args.allowLaneSelection === true || args.guardPoint))
        throw new CoordinationError(
          'BROWSER_JOURNAL_UNAVAILABLE',
          'The browser journal is unavailable. Request a screenshot without a guarded point or tab selection.',
        );
      // Current Chrome can capture the owned surface without changing tab selection.
      // Keep capture serialization for bounded compositor pressure.
      context.inputFrame = !inspectionOnly && s.access !== 'observe';
      let selectedForCapture = false;
      clearObservation(s);
      for (let attempt = 0; attempt < 8; attempt++) {
        const revision = s.navigationRevision;
        let result;
        try {
          const capture = () =>
            this.command(s, 'Page.captureScreenshot', {
              format: 'png',
              fromSurface: true,
              ...(scope && !scope.pixels ? { optimizeForSpeed: true } : {}),
              captureBeyondViewport: false,
            });
          result = args.allowLaneSelection === true ? await capture() : await this.stage(capture);
        } catch (e) {
          if (
            attempt === 7 ||
            !/Not attached to an active page|Unable to capture screenshot/.test(e.message)
          )
            throw e;
          if (attempt === 1 && args.allowLaneSelection === true) {
            if (!context.inputFrame || scope || context.selectionChanged)
              throw backgroundRequired();
            const selection = new WorkspaceSelection(this, s, () => this.assertOwner(s));
            // Give the surface a chance to render. No image taken during
            // selection can authorize input on the background document.
            await selection.select(true);
            await new Promise((resolve) => setTimeout(resolve, 150));
            await selection.select(false);
            selection.check();
            context.selectionChanged = false;
            selectedForCapture = true;
          } else {
            // A provisional navigation target can temporarily lack a surface.
            await new Promise((resolve) => setTimeout(resolve, 150));
          }
          await this.assertLane();
          await this.owned(session);
          continue;
        }
        const witness = args.guardPoint
          ? {
              point: args.guardPoint,
              digest: await frameWitness(result.data, args.guardPoint),
            }
          : null;
        // Never grant an input token to an image spanning an observed navigation.
        // A brief settling interval also catches late page/iframe/history events.
        const digest = scope ? await imageDigest(result.data) : undefined;
        if (this.captureSettleMs > 0)
          await new Promise((resolve) => setTimeout(resolve, this.captureSettleMs));
        if (this.cancelled.has(session)) throw Error('Session disconnected');
        await this.assertLane();
        await this.owned(session, false, { frameReady: true, background: context.inputFrame });
        this.assertOwner(s);
        if (context.inputFrame && context.selectionChanged) throw backgroundRequired();
        if (revision !== s.navigationRevision) continue;
        s.frame = inspectionOnly ? null : crypto.randomUUID();
        if (scope)
          s.scopedShot = {
            digest,
            frame: s.frame,
            at: performance.now(),
            revision: scopedRevision(s),
          };
        s.frameWitness = witness;
        s.framePauseGeneration = inspectionOnly ? undefined : pauseGeneration;
        s.frameInvalidation = inspectionOnly
          ? 'Screenshot was taken without a journal receipt'
          : null;
        return {
          ...(!scope || scope.pixels ? { data: result.data } : {}),
          ...(scope ? { revision: scopedRevision(s) } : {}),
          mimeType: 'image/png',
          ...(inspectionOnly ? { observationOnly: true } : { frame: s.frame }),
          ...(witness ? { guardedPoint: witness.point } : {}),
          width: 1100,
          height: 760,
          navigationRevision: revision,
          captureAttempts: attempt + 1,
          virtualPointer: s.virtualPointer ?? null,
          inputState: s.releasePending ? 'release-unconfirmed' : 'idle',
          captureRoute: selectedForCapture ? 'selected-in-lane' : 'target-surface',
        };
      }
      throw Error(
        'Page kept navigating during screenshot capture; retry observation after it settles. Input was not dispatched.',
      );
    }
    if (s.releasePending && (op === 'navigate' || (s.frame && args.frame === s.frame)))
      throw new CoordinationError(
        'INPUT_RELEASE_UNCONFIRMED',
        'Interrupted button or key release. Inspect the result, then close the owned tab and open a fresh target before sending input.',
        { mayHaveExecuted: false },
      );
    if (op === 'navigate') {
      clearObservation(s);
      this.assertNavigationResult(s, await this.navigateDocument(s, this.url(args.url)));
      return { navigated: true };
    }
    if (!s.frame || args.frame !== s.frame) {
      const detail = s.frameInvalidation ? ' (' + s.frameInvalidation + ')' : '';
      throw Error(
        'Stale or missing frame' +
          detail +
          '; take a screenshot before each action. Input was not dispatched.',
      );
    }
    if (op === 'semanticReview') {
      if (s.framePauseGeneration !== pauseGeneration)
        throw new CoordinationError('OBSERVATION_REQUIRED', 'A pause invalidated this frame.');
      return requestReview(s, args);
    }
    const witness = s.frameWitness;
    const revision = s.navigationRevision;
    s.frame = null;
    s.frameWitness = null;
    if (witness && (op !== 'click' || args.x !== witness.point.x || args.y !== witness.point.y))
      throw new CoordinationError(
        'OBSERVATION_REQUIRED',
        'This frame is guarded for a plain click at its specified point. Take a fresh screenshot.',
      );
    if (s.framePauseGeneration !== pauseGeneration) {
      s.frameInvalidation = 'Emergency pause; fresh observation required';
      throw new CoordinationError(
        'OBSERVATION_REQUIRED',
        'Emergency pause invalidated this frame. Take a fresh screenshot before sending input.',
        { recovery: 'Call lane_screenshot and decide the next action from the new image.' },
      );
    }
    s.safetyBlock = null;
    s.pickerBlocked = false;
    const point = () => {
      if (
        ![args.x, args.y].every(Number.isFinite) ||
        args.x < 0 ||
        args.x >= 1100 ||
        args.y < 0 ||
        args.y >= 760
      )
        throw Error('Coordinates outside viewport');
      return { x: args.x, y: args.y };
    };
    let downloaded;
    if (op === 'semanticAction') return performSemantic(this, s, args, revision);
    if (op === 'hover') {
      await this.command(
        s,
        'Input.dispatchMouseEvent',
        {
          type: 'mouseMoved',
          ...point(),
          buttons: 0,
        },
        revision,
      );
      s.virtualPointer = point();
    } else if (op === 'click') {
      const p = point();
      if (!witness) {
        await this.command(s, 'Input.dispatchMouseEvent', { type: 'mouseMoved', ...p }, revision);
        s.virtualPointer = p;
      }
      await this.pairedInput(
        s,
        'Input.dispatchMouseEvent',
        {
          type: 'mousePressed',
          ...p,
          button: 'left',
          clickCount: 1,
        },
        {
          type: 'mouseReleased',
          ...p,
          button: 'left',
          clickCount: 1,
        },
        revision,
        witness,
      );
      if (witness) s.virtualPointer = p;
    } else if (
      [
        'attachText',
        'attachBytes',
        'workflowClick',
        'workflowFill',
        'drag',
        'downloadText',
        'downloadBytes',
        'followHere',
      ].includes(op)
    ) {
      if (!this.documentConsent) throw Error('Accept the current disclosure in AgentLane setup.');
      const source = op.startsWith('attach') ? args.file : args;
      const origin = source?.origin;
      if (typeof origin !== 'string' || new URL(this.url(origin)).origin !== origin)
        throw Error('Specify the exact website origin.');
      const coordinate = (x, y) =>
        Number.isFinite(x) && x >= 0 && x < 1100 && Number.isFinite(y) && y >= 0 && y < 760;
      if (!coordinate(source.x, source.y)) throw Error('Coordinates outside viewport.');
      const values = [source.x, source.y, origin];
      let action;
      if (op === 'workflowClick' || op === 'workflowFill') {
        if (op === 'workflowFill' && (typeof args.text !== 'string' || args.text.length > 2048))
          throw Error('Invalid workflow text.');
        action = workflowControl;
        values.push(op, args.text ?? '');
      } else if (op.startsWith('attach')) {
        if (
          typeof args.text !== 'string' ||
          args.text.length > 10000 ||
          typeof source.name !== 'string' ||
          !/^[a-zA-Z0-9][a-zA-Z0-9._ -]{0,99}$/.test(source.name)
        )
          throw Error('Invalid text attachment.');
        action = attachText;
        const binary = op === 'attachBytes';
        if (
          binary &&
          (args.text !== '' || typeof source.base64 !== 'string' || source.base64.length > 87384)
        )
          throw Error('Invalid binary attachment.');
        values.push(source.name, binary ? source.base64 : args.text, binary);
      } else if (op === 'drag') {
        if (!coordinate(args.endX, args.endY)) throw Error('Drag destination outside viewport.');
        action = dragWithinDocument;
        values.push(args.endX, args.endY);
      } else {
        action = op === 'followHere' ? linkedPage : downloadText;
        if (op === 'downloadBytes') values.push(true);
      }
      const { frameTree } = await this.command(s, 'Page.getFrameTree');
      const { executionContextId } = await this.command(s, 'Page.createIsolatedWorld', {
        frameId: frameTree.frame.id,
        worldName: 'agentlane-document-actions',
      });
      const response = await this.command(
        s,
        'Runtime.callFunctionOn',
        {
          executionContextId,
          returnByValue: true,
          awaitPromise: true,
          functionDeclaration: action.toString(),
          arguments: values.map((value) => ({ value })),
        },
        revision,
      );
      if (response.exceptionDetails || !response.result?.value)
        throw Error('Document action did not complete. Inspect the page before continuing.');
      if (op === 'followHere') {
        this.assertNavigationResult(
          s,
          await this.navigateDocument(s, this.url(response.result.value), revision),
        );
      }
      if (op.startsWith('download')) downloaded = response.result.value;
    } else if (op === 'type') {
      if (typeof args.text !== 'string' || args.text.length > 10000) throw Error('Invalid text');
      await this.command(s, 'Input.insertText', { text: args.text }, revision);
    } else if (op === 'key') {
      const keys = {
        Enter: 13,
        Escape: 27,
        Backspace: 8,
        ArrowUp: 38,
        ArrowDown: 40,
        ArrowLeft: 37,
        ArrowRight: 39,
      };
      if (!Object.hasOwn(keys, args.key))
        throw Error('Key is not allowed; browser shortcuts are unavailable');
      const p = { key: args.key, windowsVirtualKeyCode: keys[args.key] };
      await this.pairedInput(
        s,
        'Input.dispatchKeyEvent',
        { type: 'rawKeyDown', ...p },
        { type: 'keyUp', ...p },
        revision,
      );
    } else if (op === 'scroll') {
      const p = point();
      if (![args.deltaX, args.deltaY].every((n) => Number.isFinite(n) && Math.abs(n) <= 3000))
        throw Error('Invalid scroll delta');
      await this.command(
        s,
        'Input.dispatchMouseEvent',
        {
          type: 'mouseWheel',
          ...p,
          deltaX: args.deltaX,
          deltaY: args.deltaY,
        },
        revision,
      );
    }
    if (s.safetyBlock)
      throw new CoordinationError(
        s.safetyBlock,
        'Browser safety policy blocked a document or modal capability. Inspect current state; use explicit human takeover/release for unsupported work.',
        { mayHaveExecuted: true, humanActionRequired: true },
      );
    if (s.pickerBlocked)
      throw Error(
        'Native select picker was blocked to prevent a window switch. This dropdown cannot be used safely in the lane.',
      );
    return downloaded ? { performed: op, document: downloaded } : { performed: op };
  }
}
