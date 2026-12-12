/**
 * Stable document-bound element ref manager (@e1, @e2, ...).
 * Binds each ref to (tabId, backendDOMNodeId, documentKey, generation)
 * so stale refs after navigation/reload fail loudly with actionable guidance.
 */

import { getTabGeneration, sendCDP } from './debugger';

export interface ElementRefRecord {
  ref: string;
  backendDOMNodeId: number;
  role: string;
  name: string;
  documentKey: string;
  generation: number;
}

interface TabRefStore {
  documentKey: string;
  generation: number;
  nextId: number;
  byRef: Map<string, ElementRefRecord>;
  byBackendId: Map<number, string>;
}

const stores = new Map<number, TabRefStore>();

export function isElementRef(target: string): boolean {
  return /^@?e\d+$/.test(target.trim());
}

export function normalizeRef(target: string): string {
  const t = target.trim();
  return t.startsWith('@') ? t : `@${t}`;
}

export async function getDocumentKey(tabId: number, signal?: AbortSignal): Promise<string> {
  const res = await sendCDP<{
    frameTree?: {
      frame?: {
        id?: string;
        loaderId?: string;
        url?: string;
        urlFragment?: string;
      };
    };
  }>(tabId, 'Page.getFrameTree', undefined, { signal });
  const frame = res.frameTree?.frame;
  if (!frame?.id || !frame.loaderId) {
    throw new Error('无法识别当前页面文档标识，请重新读取页面后再操作。');
  }
  return JSON.stringify([frame.id, frame.loaderId, frame.url ?? '', frame.urlFragment ?? '']);
}

export function beginSnapshotRefs(tabId: number, documentKey: string): TabRefStore {
  const generation = getTabGeneration(tabId);
  const existing = stores.get(tabId);
  // Keep stable ref numbers within the same document + generation
  if (existing && existing.documentKey === documentKey && existing.generation === generation) {
    return existing;
  }
  const fresh: TabRefStore = {
    documentKey,
    generation,
    nextId: 1,
    byRef: new Map(),
    byBackendId: new Map(),
  };
  stores.set(tabId, fresh);
  return fresh;
}

export function registerNodeRef(
  tabId: number,
  backendDOMNodeId: number,
  role: string,
  name: string,
): string {
  const store = stores.get(tabId);
  if (!store) {
    throw new Error('内部错误：未初始化页面引用表');
  }
  const existing = store.byBackendId.get(backendDOMNodeId);
  if (existing) {
    const rec = store.byRef.get(existing);
    if (rec) {
      rec.role = role;
      rec.name = name;
    }
    return existing;
  }
  const ref = `@e${store.nextId++}`;
  store.byBackendId.set(backendDOMNodeId, ref);
  store.byRef.set(ref, {
    ref,
    backendDOMNodeId,
    role,
    name,
    documentKey: store.documentKey,
    generation: store.generation,
  });
  return ref;
}

export function clearTabRefs(tabId: number): void {
  stores.delete(tabId);
}

/**
 * Resolve either an @eN ref or a CSS selector into a CDP Runtime RemoteObjectId.
 */
export async function resolveTargetObjectId(
  tabId: number,
  target: string,
  toolName: string,
  signal?: AbortSignal,
): Promise<{ objectId: string; refRecord?: ElementRefRecord }> {
  const trimmed = target.trim();
  if (!trimmed) {
    throw new Error(`${toolName}: target 不能为空，请提供 @eN 引用或 CSS 选择器`);
  }

  if (isElementRef(trimmed)) {
    const ref = normalizeRef(trimmed);
    const store = stores.get(tabId);
    const record = store?.byRef.get(ref);
    if (!record) {
      throw new Error(`${toolName}: 未知元素引用 "${ref}"，请先调用 snapshot 获取最新元素编号。`);
    }
    const currentDocKey = await getDocumentKey(tabId, signal);
    if (currentDocKey !== record.documentKey || getTabGeneration(tabId) !== record.generation) {
      throw new Error(`${toolName}: 元素引用 "${ref}" 已过期（页面已变化），请重新调用 snapshot。`);
    }
    const resolved = await sendCDP<{ object?: { objectId?: string } }>(
      tabId,
      'DOM.resolveNode',
      { backendNodeId: record.backendDOMNodeId },
      { signal },
    );
    const objectId = resolved.object?.objectId;
    if (!objectId) {
      throw new Error(`${toolName}: 元素 "${ref}" 已不在 DOM 中，请重新调用 snapshot。`);
    }

    const connected = await callFunctionOnElement<boolean>(
      tabId,
      objectId,
      'function() { return Boolean(this.isConnected); }',
      toolName,
      undefined,
      signal,
    );
    if (!connected) {
      await releaseObject(tabId, objectId);
      throw new Error(`${toolName}: 元素 "${ref}" 已从页面移除，请重新调用 snapshot。`);
    }
    return { objectId, refRecord: record };
  }

  // Fallback: CSS selector (also searches open Shadow DOM if direct querySelector fails)
  const evalRes = await sendCDP<{
    result?: { objectId?: string; subtype?: string };
    exceptionDetails?: { text?: string };
  }>(
    tabId,
    'Runtime.evaluate',
    {
      expression: `(() => {
        const sel = ${JSON.stringify(trimmed)};
        let el = document.querySelector(sel);
        if (el) return el;
        const walk = (root) => {
          for (const node of root.querySelectorAll('*')) {
            if (node.shadowRoot) {
              const found = node.shadowRoot.querySelector(sel) || walk(node.shadowRoot);
              if (found) return found;
            }
          }
          return null;
        };
        return walk(document);
      })()`,
      returnByValue: false,
    },
    { signal },
  );

  if (evalRes.exceptionDetails) {
    throw new Error(`${toolName}: CSS 选择器无效 (${evalRes.exceptionDetails.text ?? trimmed})`);
  }
  if (!evalRes.result?.objectId || evalRes.result.subtype === 'null') {
    throw new Error(`${toolName}: 页面上找不到匹配 "${trimmed}" 的元素，请先用 snapshot 或 find_elements 确认。`);
  }
  return { objectId: evalRes.result.objectId };
}

export async function callFunctionOnElement<T>(
  tabId: number,
  objectId: string,
  fnDeclaration: string,
  toolName: string,
  args?: Array<{ value: unknown }>,
  signal?: AbortSignal,
): Promise<T> {
  const res = await sendCDP<{
    result?: { value?: unknown };
    exceptionDetails?: { text?: string; exception?: { description?: string } };
  }>(
    tabId,
    'Runtime.callFunctionOn',
    {
      objectId,
      functionDeclaration: `function(...args) {
        if (!this.isConnected) throw new Error('目标元素已脱离页面，请重新读取页面。');
        return (${fnDeclaration}).apply(this, args);
      }`,
      returnByValue: true,
      awaitPromise: true,
      ...(args ? { arguments: args } : {}),
    },
    { signal },
  );

  if (res.exceptionDetails) {
    const detail = res.exceptionDetails.exception?.description || res.exceptionDetails.text || '执行失败';
    throw new Error(`${toolName}: ${detail}`);
  }
  const value = res.result?.value as Record<string, unknown> | undefined;
  if (value && typeof value === 'object' && typeof value.error === 'string') {
    throw new Error(value.error);
  }
  return res.result?.value as T;
}

export async function releaseObject(tabId: number, objectId: string): Promise<void> {
  try {
    await sendCDP(tabId, 'Runtime.releaseObject', { objectId }, { timeoutMs: 2000 });
  } catch {
    // Ignore cleanup errors
  }
}
