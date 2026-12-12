/**
 * CDP 1.3 Session Manager (browser.debugger).
 * Architecture inspired by Kimi Browser Extension:
 * - Attach only during an explicit browser task
 * - Per-tab serialized execution queue
 * - JavaScript alert/confirm/prompt dialog guard so CDP commands never hang
 * - Clean abort & timeout handling
 */

export interface OpenDialogInfo {
  type: 'alert' | 'confirm' | 'prompt' | 'beforeunload';
  message: string;
  url?: string;
  defaultPrompt?: string;
}

const CDP_PROTOCOL_VERSION = '1.3';
const DEFAULT_CMD_TIMEOUT_MS = 30_000;
const DIALOG_EXEMPT_METHODS = new Set(['Page.handleJavaScriptDialog', 'Page.enable']);

const attachedTabs = new Set<number>();
const attachingPromises = new Map<number, Promise<void>>();
const tabQueues = new Map<number, Promise<void>>();
const openDialogs = new Map<number, OpenDialogInfo>();
const dialogWaiters = new Map<number, Set<(info: OpenDialogInfo) => void>>();
const tabGenerations = new Map<number, number>();

let listenersRegistered = false;

// Keep command-line sessions and the sidepanel from sharing a debugger or element numbers.
const owners = new Map<number, AbortController>();

export function claimTab(tabId: number, owner: AbortController) {
  const current = owners.get(tabId);
  if (current && current !== owner) throw new Error('该标签页正在由另一个任务操作。');
  owners.set(tabId, owner);
}

export async function releaseTab(tabId: number, owner: AbortController) {
  if (owners.get(tabId) !== owner) return;
  if (isTabAttached(tabId)) await detachTab(tabId);
  owners.delete(tabId);
}

export function getTabGeneration(tabId: number): number {
  return tabGenerations.get(tabId) ?? 0;
}

function bumpTabGeneration(tabId: number): void {
  tabGenerations.set(tabId, (tabGenerations.get(tabId) ?? 0) + 1);
}

export function getOpenDialog(tabId: number): OpenDialogInfo | undefined {
  return openDialogs.get(tabId);
}

export function isTabAttached(tabId: number): boolean {
  return attachedTabs.has(tabId);
}

export function initDebuggerListeners(): void {
  if (listenersRegistered) return;
  listenersRegistered = true;

  browser.debugger.onDetach.addListener((source, reason) => {
    if (typeof source.tabId === 'number') {
      if (reason === 'canceled_by_user') {
        owners.get(source.tabId)?.abort(new DOMException('用户已取消调试', 'AbortError'));
      }
      attachedTabs.delete(source.tabId);
      openDialogs.delete(source.tabId);
      bumpTabGeneration(source.tabId);
    }
  });

  browser.debugger.onEvent.addListener((source, method, params) => {
    const tabId = source.tabId;
    if (typeof tabId !== 'number') return;

    if (method === 'Page.javascriptDialogOpening') {
      const p = (params ?? {}) as Record<string, unknown>;
      const info: OpenDialogInfo = {
        type: (p.type as OpenDialogInfo['type']) || 'alert',
        message: String(p.message ?? ''),
        url: typeof p.url === 'string' ? p.url : undefined,
        defaultPrompt: typeof p.defaultPrompt === 'string' ? p.defaultPrompt : undefined,
      };
      openDialogs.set(tabId, info);
      const waiters = dialogWaiters.get(tabId);
      if (waiters) {
        for (const fn of waiters) fn(info);
        waiters.clear();
      }
    } else if (method === 'Page.javascriptDialogClosed') {
      openDialogs.delete(tabId);
    } else if (method === 'Page.frameNavigated') {
      const p = (params ?? {}) as { frame?: { parentId?: string } };
      if (!p.frame?.parentId) {
        bumpTabGeneration(tabId);
      }
    }
  });

  browser.tabs.onRemoved.addListener((tabId) => {
    attachedTabs.delete(tabId);
    openDialogs.delete(tabId);
    tabGenerations.delete(tabId);
  });
}

function isDetachError(err: unknown): boolean {
  const msg = String(err ?? '').toLowerCase();
  return (
    msg.includes('not attached') ||
    msg.includes('detached') ||
    msg.includes('target closed') ||
    msg.includes('no tab with given id') ||
    msg.includes('cannot access a chrome://')
  );
}

function formatCdpError(err: unknown): Error {
  if (err instanceof Error) return err;
  return new Error(String(err));
}

export async function attachTab(tabId: number, signal?: AbortSignal): Promise<void> {
  initDebuggerListeners();
  signal?.throwIfAborted();

  if (attachedTabs.has(tabId)) return;

  const existing = attachingPromises.get(tabId);
  if (existing) {
    await existing;
    return;
  }

  const task = (async () => {
    const tab = await browser.tabs.get(tabId);
    if (!tab?.id) throw new Error(`标签页 ${tabId} 不存在`);
    if (
      tab.url?.startsWith('chrome://') ||
      tab.url?.startsWith('chrome-extension://') ||
      tab.url?.startsWith('edge://') ||
      tab.url?.startsWith('about:')
    ) {
      throw new Error(
        `当前页面 (${tab.url}) 是浏览器内置页面，无法附加调试器。请先使用 navigate 打开一个普通 http/https 网页。`,
      );
    }

    signal?.throwIfAborted();
    await browser.debugger.attach({ tabId }, CDP_PROTOCOL_VERSION);
    attachedTabs.add(tabId);
    bumpTabGeneration(tabId);

    try {
      await browser.debugger.sendCommand({ tabId }, 'Page.enable');
    } catch (err) {
      if (isDetachError(err)) {
        attachedTabs.delete(tabId);
        throw formatCdpError(err);
      }
    }
  })().finally(() => {
    attachingPromises.delete(tabId);
  });

  attachingPromises.set(tabId, task);
  await task;
}

export async function detachTab(tabId: number): Promise<void> {
  attachedTabs.delete(tabId);
  openDialogs.delete(tabId);
  bumpTabGeneration(tabId);
  try {
    await browser.debugger.detach({ tabId });
  } catch {
    // Ignore already detached
  }
}

export async function withTabLock<T>(tabId: number, fn: () => Promise<T>): Promise<T> {
  const prev = tabQueues.get(tabId) ?? Promise.resolve();
  let release!: () => void;
  const next = new Promise<void>((resolve) => {
    release = resolve;
  });
  tabQueues.set(tabId, next);
  await prev;
  try {
    return await fn();
  } finally {
    if (tabQueues.get(tabId) === next) {
      tabQueues.delete(tabId);
    }
    release();
  }
}

export async function sendCDP<T = Record<string, unknown>>(
  tabId: number,
  method: string,
  params?: Record<string, unknown>,
  options?: { signal?: AbortSignal; timeoutMs?: number },
): Promise<T> {
  const signal = options?.signal;
  const timeoutMs = options?.timeoutMs ?? DEFAULT_CMD_TIMEOUT_MS;
  signal?.throwIfAborted();

  if (!isTabAttached(tabId)) throw new Error('调试已断开，请重新发起任务。');

  const activeDialog = openDialogs.get(tabId);
  if (activeDialog && !DIALOG_EXEMPT_METHODS.has(method)) {
    throw new Error(
      `页面正阻塞于一个 JavaScript ${activeDialog.type} 弹窗（"${activeDialog.message.slice(0, 160)}"）。请先调用 handle_dialog 工具（accept 或 dismiss）关闭弹窗再继续操作。`,
    );
  }

  let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
  let dialogCleanup: (() => void) | undefined;
  let abortCleanup: (() => void) | undefined;

  const racers: Promise<unknown>[] = [
    browser.debugger.sendCommand({ tabId }, method, params),
    new Promise<never>((_, reject) => {
      timeoutHandle = setTimeout(() => {
        reject(new Error(`CDP 指令 ${method} 超时（${Math.round(timeoutMs / 1000)}s），页面可能已关闭或无响应。`));
      }, timeoutMs);
    }),
  ];

  if (!DIALOG_EXEMPT_METHODS.has(method)) {
    racers.push(
      new Promise<never>((_, reject) => {
        const set = dialogWaiters.get(tabId) ?? new Set();
        dialogWaiters.set(tabId, set);
        const onDialog = (info: OpenDialogInfo) => {
          reject(
            new Error(
              `指令 ${method} 被页面弹出的 ${info.type} 弹窗打断（"${info.message.slice(0, 160)}"）。触发操作已执行，请调用 handle_dialog 处理该弹窗。`,
            ),
          );
        };
        set.add(onDialog);
        dialogCleanup = () => set.delete(onDialog);
      }),
    );
  }

  if (signal) {
    racers.push(
      new Promise<never>((_, reject) => {
        const onAbort = () => reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
        if (signal.aborted) {
          onAbort();
          return;
        }
        signal.addEventListener('abort', onAbort, { once: true });
        abortCleanup = () => signal.removeEventListener('abort', onAbort);
      }),
    );
  }

  try {
    return (await Promise.race(racers)) as T;
  } catch (err) {
    if (isDetachError(err)) {
      attachedTabs.delete(tabId);
      bumpTabGeneration(tabId);
    }
    throw formatCdpError(err);
  } finally {
    if (timeoutHandle) clearTimeout(timeoutHandle);
    dialogCleanup?.();
    abortCleanup?.();
  }
}

export async function handleJavaScriptDialog(
  tabId: number,
  accept: boolean,
  promptText?: string,
  signal?: AbortSignal,
): Promise<void> {
  await sendCDP(
    tabId,
    'Page.handleJavaScriptDialog',
    {
      accept,
      ...(promptText !== undefined ? { promptText } : {}),
    },
    { signal },
  );
  openDialogs.delete(tabId);
}
