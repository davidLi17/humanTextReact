import {
  attachTab, claimTab, detachTab, getOpenDialog, getTabGeneration, isTabAttached, releaseTab, withTabLock,
} from './debugger';
import { clearTabRefs, getDocumentKey, isElementRef } from './refs';
import { captureSnapshot, readReadablePage } from './snapshot';
import { BROWSER_TOOLS, captureViewportScreenshot, executeBrowserTool, waitForTabLoad } from './tools';
import { setActiveTabVisual } from './visuals';
import type { Step, Failure } from '../../shared/protocol';

interface Session {
  controller: AbortController;
  tabId?: number;
  tabs: Set<number>;
  created: Set<number>;
  view?: { id: string; tabId: number; generation: number; document: string };
}

const sessions = new Map<string, Session>();
const actions = new Set(BROWSER_TOOLS.map(tool => tool.function.name));
actions.delete('update_plan');
actions.delete('finish_task');

function bind(state: Session, tabId: number, created = false) {
  state.controller.signal.throwIfAborted();
  claimTab(tabId, state.controller);
  state.tabs.add(tabId);
  if (created) state.created.add(tabId);
  state.tabId = tabId;
  state.view = undefined;
}

async function observe(state: Session, shot?: boolean) {
  const { tabId, controller: { signal } } = state;
  if (tabId === undefined) return;
  signal.throwIfAborted();
  await attachTab(tabId, signal);
  if (isTabAttached(tabId)) await setActiveTabVisual(tabId, false);
  const generation = getTabGeneration(tabId);
  const document = await getDocumentKey(tabId, signal);
  const snapshot = await captureSnapshot(tabId, { signal });
  const page = await readReadablePage(tabId, undefined, signal);
  const screenshot = shot ? await captureViewportScreenshot(tabId, { signal }) : undefined;
  if (generation !== getTabGeneration(tabId)) throw new Error('读取期间页面已变化，请重新读取。');
  const viewId = crypto.randomUUID();
  state.view = { id: viewId, tabId, generation, document };
  return {
    ...snapshot, ...page, viewId, truncated: snapshot.truncated || page.truncated,
    ...(screenshot && { screenshotDataUrl: screenshot.dataUrl }),
  };
}

export async function lookPage({ session, tabId, openUrl, shot }: {
  session: string; tabId?: number; openUrl?: string; shot?: boolean;
}) {
  let state = sessions.get(session);
  if (state?.controller.signal.aborted) {
    await endSession({ session });
    state = undefined;
  }
  tabId ??= state?.tabId;
  if (!openUrl && tabId === undefined) {
    const tabs = (await browser.tabs.query({})).map(({ id, windowId, title, url, active }) =>
      ({ tabId: id, windowId, title, url, active }));
    return { ok: true, session, tabs };
  }
  const current: Session = state ?? { controller: new AbortController(), tabs: new Set(), created: new Set() };
  if (!state) {
    current.controller.signal.addEventListener('abort', () => {
      // Chrome's Cancel button aborts the controller without a CLI end command.
      if (sessions.get(session) === current) void endSession({ session });
    }, { once: true });
  }
  sessions.set(session, current);
  if (openUrl) {
    const tab = await browser.tabs.create({ url: openUrl, active: false });
    tabId = tab.id;
  }
  if (tabId === undefined) throw new Error('创建标签页失败。');
  const target = tabId;
  return withTabLock(target, async () => {
    const previous = current.tabId;
    const alreadyOwned = current.tabs.has(target);
    bind(current, target, Boolean(openUrl));
    try {
      if (openUrl) await waitForTabLoad(target, current.controller.signal);
      return { ok: true, session, page: await observe(current, shot) };
    } catch (error) {
      if (openUrl && isTabAttached(target)) {
        // Keep the new tab recorded for end --close-created.
        await detachTab(target);
      } else if (!alreadyOwned && !openUrl) {
        current.tabs.delete(target);
        current.tabId = previous;
        clearTabRefs(target);
        await releaseTab(target, current.controller);
      }
      throw error;
    }
  });
}

async function validView(state: Session, tabId: number, viewId?: string) {
  const view = state.view;
  if (!view || view.tabId !== tabId || (viewId && view.id !== viewId) ||
      !isTabAttached(tabId) || view.generation !== getTabGeneration(tabId)) return false;
  return !!getOpenDialog(tabId) || view.document === await getDocumentKey(tabId, state.controller.signal);
}

export async function runSteps({ session, tabId, viewId, steps, shot }: {
  session: string; tabId: number; viewId?: string; steps: Step[]; shot?: boolean;
}) {
  const state = sessions.get(session);
  if (!state || state.tabId !== tabId)
    return { ok: false, session, error: { code: 'stale_view', message: '请先用 look 读取目标标签页。' } };
  if (!steps.length || steps.length > 10)
    return { ok: false, session, error: { code: 'invalid_steps', message: '每批需要 1 到 10 个动作。' } };

  return withTabLock(tabId, async () => {
    const results: Record<string, unknown>[] = [];
    let screenshotDataUrl: string | undefined;
    const finish = async (error?: Failure) => {
      let page;
      try {
        page = await observe(state, shot);
      } catch (cause) {
        error ??= { code: 'observation_failed', message: String(cause) };
      }
      return { ok: !error, session, completed: results.length, steps: results, page,
        ...(screenshotDataUrl && { screenshotDataUrl }), ...(error && { error }) };
    };
    const signal = state.controller.signal;
    for (const { action, args = {} } of steps) {
      const failedStep = results.length + 1;
      try {
        signal.throwIfAborted();
        if (!actions.has(action))
          return finish({ code: 'invalid_action', message: '不支持的操作 ' + action, failedStep });
        // A navigation may be followed by a wait, never by reusing an old element number.
        const waiting = results.length > 0 && action === 'wait';
        const usesRef = typeof args.target === 'string' && isElementRef(args.target);
        if (!waiting && ((usesRef && !viewId) || !await validView(state, tabId, viewId)))
          return finish({ code: 'stale_view', message: '页面已变化，请使用最新快照。', failedStep });
        const result = await executeBrowserTool(action, args, {
          tabId: state.tabId ?? null, lockedTabId: tabId, background: true, signal,
          setTabId(id, created) {
            if (id !== null) bind(state, id, created);
            else { state.tabId = undefined; state.view = undefined; }
          },
          onPlanUpdate() {}, onFinish() {},
        });
        if (result.output.ok === false)
          return finish({ code: 'step_failed', message: result.summary, failedStep });
        if (result.screenshotDataUrl) screenshotDataUrl = result.screenshotDataUrl;
        results.push({ ok: true, ...result.output });
      } catch (cause) {
        return finish({ code: signal.aborted ? 'outcome_unknown' : 'step_failed', message: String(cause), failedStep });
      }
    }
    return finish();
  });
}

export async function endSession({ session, closeCreated }: { session: string; closeCreated?: boolean }) {
  const state = sessions.get(session);
  const released: number[] = [], closed: number[] = [], kept: number[] = [];
  if (state) {
    sessions.delete(session);
    state.controller.abort();
    for (const id of state.tabs) {
      await withTabLock(id, async () => {
        if (isTabAttached(id)) await setActiveTabVisual(id, false);
        clearTabRefs(id);
        await releaseTab(id, state.controller);
        released.push(id);
        if (!await browser.tabs.get(id).catch(() => undefined)) return;
        if (closeCreated && state.created.has(id)) {
          await browser.tabs.remove(id);
          closed.push(id);
        } else kept.push(id);
      });
    }
  }
  return { ok: true, session, released, closed, kept };
}
