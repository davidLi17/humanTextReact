/**
 * AXTree-based page understanding engine (inspired by Kimi Browser Extension v2.0.41).
 * Uses CDP Accessibility.getFullAXTree to build a compact ARIA tree with @eN stable refs,
 * plus AXTree search (find_elements) and readable page extraction (read_page).
 */

import { sendCDP } from './debugger';
import { beginSnapshotRefs, getDocumentKey, registerNodeRef } from './refs';

export interface AXValue {
  type?: string;
  value?: unknown;
}

export interface AXProperty {
  name: string;
  value?: AXValue;
}

export interface AXNode {
  nodeId: string;
  ignored?: boolean;
  role?: AXValue;
  name?: AXValue;
  description?: AXValue;
  value?: AXValue;
  properties?: AXProperty[];
  childIds?: string[];
  backendDOMNodeId?: number;
}

const INTERACTIVE_ROLES = new Set([
  'button',
  'link',
  'textbox',
  'searchbox',
  'combobox',
  'checkbox',
  'radio',
  'switch',
  'tab',
  'menuitem',
  'menuitemcheckbox',
  'menuitemradio',
  'option',
  'slider',
  'spinbutton',
  'listbox',
  'treeitem',
  'menubar',
  'summary',
]);

const SKIP_WRAPPER_ROLES = new Set(['none', 'generic', 'GenericContainer', 'LayoutTable', 'LayoutTableRow', 'LayoutTableCell']);
const COLLAPSE_ROLES = new Set(['group', 'section', 'paragraph', 'listitem', 'div', 'region', 'main', 'article', 'form']);
const TEXT_ROLES = new Set(['StaticText', 'LineBreak']);

function cleanText(raw: unknown, maxLen = 160): string {
  const s = String(raw ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  return s.length > maxLen ? `${s.slice(0, maxLen)}…` : s;
}

function getAXProps(node: AXNode): string[] {
  const tags: string[] = [];
  for (const prop of node.properties ?? []) {
    const val = prop.value?.value;
    if (prop.name === 'focused' && val === true) tags.push('focused');
    else if (prop.name === 'disabled' && val === true) tags.push('disabled');
    else if (prop.name === 'checked' && val && val !== 'false') tags.push(`checked=${String(val)}`);
    else if (prop.name === 'selected' && val === true) tags.push('selected');
    else if (prop.name === 'expanded' && typeof val === 'boolean') tags.push(`expanded=${val}`);
    else if (prop.name === 'required' && val === true) tags.push('required');
    else if (prop.name === 'level' && typeof val === 'number') tags.push(`level=${val}`);
    else if (prop.name === 'placeholder' && typeof val === 'string' && val.trim()) {
      tags.push(`placeholder=${JSON.stringify(cleanText(val, 60))}`);
    }
  }
  return tags;
}

async function getViewportMeta(tabId: number, signal?: AbortSignal): Promise<{
  scrollY: number;
  scrollHeight: number;
  viewportWidth: number;
  viewportHeight: number;
  scrollPercent: number;
}> {
  try {
    const res = await sendCDP<{ result?: { value?: Record<string, number> } }>(
      tabId,
      'Runtime.evaluate',
      {
        expression: `(() => {
          const doc = document.documentElement;
          const scrollY = Math.round(window.scrollY || doc.scrollTop || 0);
          const scrollHeight = Math.round(Math.max(doc.scrollHeight, document.body?.scrollHeight || 0));
          const viewportHeight = Math.round(window.innerHeight || 0);
          const viewportWidth = Math.round(window.innerWidth || 0);
          const maxScroll = Math.max(1, scrollHeight - viewportHeight);
          const scrollPercent = scrollHeight <= viewportHeight ? 100 : Math.min(100, Math.round((scrollY / maxScroll) * 100));
          return { scrollY, scrollHeight, viewportWidth, viewportHeight, scrollPercent };
        })()`,
        returnByValue: true,
      },
      { signal, timeoutMs: 5000 },
    );
    const v = res.result?.value;
    if (v) {
      return {
        scrollY: v.scrollY ?? 0,
        scrollHeight: v.scrollHeight ?? 0,
        viewportWidth: v.viewportWidth ?? 0,
        viewportHeight: v.viewportHeight ?? 0,
        scrollPercent: v.scrollPercent ?? 0,
      };
    }
  } catch {
    // Fallback zeros
  }
  return { scrollY: 0, scrollHeight: 0, viewportWidth: 0, viewportHeight: 0, scrollPercent: 0 };
}

export interface SnapshotResult {
  url: string;
  title: string;
  tabId: number;
  viewport: {
    scrollY: number;
    scrollHeight: number;
    viewportWidth: number;
    viewportHeight: number;
    scrollPercent: number;
  };
  interactiveCount: number;
  truncated: boolean;
  tree: string;
}

export async function captureSnapshot(
  tabId: number,
  options?: { filter?: 'all' | 'interactive'; maxChars?: number; signal?: AbortSignal },
): Promise<SnapshotResult> {
  const filter = options?.filter ?? 'all';
  const maxChars = Math.min(Math.max(options?.maxChars ?? 16_000, 2000), 40_000);
  const signal = options?.signal;

  const tab = await browser.tabs.get(tabId);
  const docKey = await getDocumentKey(tabId, signal);
  beginSnapshotRefs(tabId, docKey);

  const [{ nodes }, viewport] = await Promise.all([
    sendCDP<{ nodes: AXNode[] }>(tabId, 'Accessibility.getFullAXTree', undefined, { signal }),
    getViewportMeta(tabId, signal),
  ]);

  const byId = new Map<string, AXNode>();
  const parentOf = new Map<string, string>();
  for (const node of nodes) {
    byId.set(node.nodeId, node);
    for (const cid of node.childIds ?? []) {
      parentOf.set(cid, node.nodeId);
    }
  }

  let allowedSet: Set<string> | null = null;
  if (filter === 'interactive') {
    allowedSet = new Set<string>();
    for (const node of nodes) {
      const role = String(node.role?.value ?? '');
      if (!node.ignored && INTERACTIVE_ROLES.has(role) && node.backendDOMNodeId != null) {
        let cur: string | undefined = node.nodeId;
        while (cur && !allowedSet.has(cur)) {
          allowedSet.add(cur);
          cur = parentOf.get(cur);
        }
      }
    }
  }

  const lines: string[] = [];
  let charCount = 0;
  let truncated = false;
  let interactiveCount = 0;

  const collectEffectiveChildren = (node: AXNode): AXNode[] => {
    const out: AXNode[] = [];
    for (const cid of node.childIds ?? []) {
      const child = byId.get(cid);
      if (!child) continue;
      if (allowedSet && !allowedSet.has(cid)) continue;
      const role = String(child.role?.value ?? '');
      if (role === 'InlineTextBox') continue;
      if (child.ignored || !role || SKIP_WRAPPER_ROLES.has(role)) {
        out.push(...collectEffectiveChildren(child));
      } else {
        out.push(child);
      }
    }
    return out;
  };

  const collapseSingleWrapper = (node: AXNode): AXNode => {
    let cur = node;
    for (let depth = 0; depth < 8; depth++) {
      const role = String(cur.role?.value ?? '');
      const name = cleanText(cur.name?.value);
      if (name !== '' || !COLLAPSE_ROLES.has(role)) return cur;
      const kids = collectEffectiveChildren(cur);
      if (kids.length !== 1) return cur;
      cur = kids[0];
    }
    return cur;
  };

  const formatNode = (node: AXNode, role: string, name: string): string => {
    if (TEXT_ROLES.has(role)) {
      return `- text: ${name}`;
    }
    let line = `- ${role}`;
    if (name) line += ` ${JSON.stringify(name)}`;

    const tags = getAXProps(node);
    const isInteractive = INTERACTIVE_ROLES.has(role) && node.backendDOMNodeId != null;
    if (isInteractive) {
      interactiveCount++;
      const ref = registerNodeRef(tabId, node.backendDOMNodeId!, role, name);
      tags.unshift(`ref=${ref}`);
    }
    if (tags.length > 0) {
      line += ` [${tags.join(', ')}]`;
    }
    const val = node.value?.value;
    if (val !== undefined && val !== null && String(val) !== '') {
      line += `: ${JSON.stringify(cleanText(val, 120))}`;
    }
    return line;
  };

  const walk = (node: AXNode, depth: number) => {
    if (truncated) return;
    if (allowedSet && !allowedSet.has(node.nodeId)) return;

    const role = String(node.role?.value ?? '');
    const name = cleanText(node.name?.value);
    const rawKids = collectEffectiveChildren(node).map(collapseSingleWrapper);

    // Deduplicate StaticText nodes whose text is already equal to parent's or sibling's accessible name
    const seenNames = new Set<string>();
    if (name) seenNames.add(name);
    for (const k of rawKids) {
      const kr = String(k.role?.value ?? '');
      if (!TEXT_ROLES.has(kr)) {
        const kn = cleanText(k.name?.value);
        if (kn) seenNames.add(kn);
      }
    }
    const kids = rawKids.filter((k) => {
      const kr = String(k.role?.value ?? '');
      if (!TEXT_ROLES.has(kr)) return true;
      const kn = cleanText(k.name?.value);
      return kn !== '' && !seenNames.has(kn);
    });

    if (!name && COLLAPSE_ROLES.has(role) && kids.length === 1) {
      walk(kids[0], depth);
      return;
    }

    const indent = '  '.repeat(Math.min(depth, 10));
    const line = indent + formatNode(node, role, name);
    if (charCount + line.length + 1 > maxChars) {
      truncated = true;
      return;
    }
    charCount += line.length + 1;
    lines.push(line);

    for (const child of kids) {
      walk(child, depth + 1);
      if (truncated) return;
    }
  };

  const root = nodes[0];
  if (root) {
    const topKids = collectEffectiveChildren(root).map(collapseSingleWrapper);
    for (const child of topKids) {
      walk(child, 0);
      if (truncated) break;
    }
  }

  return {
    url: tab.url ?? '',
    title: tab.title ?? '',
    tabId,
    viewport,
    interactiveCount,
    truncated,
    tree: lines.join('\n'),
  };
}

export interface FindMatch {
  role: string;
  name?: string;
  value?: string;
  ref?: string;
  interactiveAncestorRef?: string;
  path: string;
}

export async function findElementsInAXTree(
  tabId: number,
  query: string,
  limit = 20,
  signal?: AbortSignal,
): Promise<{ url: string; title: string; query: string; totalMatches: number; matches: FindMatch[] }> {
  const q = query.trim().toLowerCase();
  if (!q) throw new Error('find_elements: query 不能为空');

  const tab = await browser.tabs.get(tabId);
  const docKey = await getDocumentKey(tabId, signal);
  beginSnapshotRefs(tabId, docKey);

  const { nodes } = await sendCDP<{ nodes: AXNode[] }>(tabId, 'Accessibility.getFullAXTree', undefined, { signal });
  const byId = new Map<string, AXNode>();
  const parentOf = new Map<string, string>();
  for (const n of nodes) {
    byId.set(n.nodeId, n);
    for (const cid of n.childIds ?? []) parentOf.set(cid, n.nodeId);
  }

  const ignoreRoles = new Set(['none', 'generic', 'RootWebArea', 'WebArea', 'InlineTextBox']);
  const buildPath = (node: AXNode): string => {
    const parts: string[] = [];
    let cur = parentOf.get(node.nodeId);
    for (let i = 0; cur && parts.length < 5 && i < 64; i++) {
      const p = byId.get(cur);
      if (!p) break;
      const role = String(p.role?.value ?? '');
      if (!ignoreRoles.has(role)) {
        const nm = cleanText(p.name?.value, 36);
        parts.push(nm ? `${role} "${nm}"` : role);
      }
      cur = parentOf.get(cur);
    }
    return parts.reverse().join(' > ');
  };

  const findInteractiveAncestor = (node: AXNode): string | undefined => {
    let cur = parentOf.get(node.nodeId);
    for (let i = 0; cur && i < 64; i++) {
      const p = byId.get(cur);
      if (!p) return undefined;
      const role = String(p.role?.value ?? '');
      if (INTERACTIVE_ROLES.has(role) && p.backendDOMNodeId != null) {
        return registerNodeRef(tabId, p.backendDOMNodeId, role, cleanText(p.name?.value, 80));
      }
      cur = parentOf.get(cur);
    }
    return undefined;
  };

  let totalMatches = 0;
  const matches: FindMatch[] = [];

  for (const node of nodes) {
    if (node.ignored) continue;
    const role = String(node.role?.value ?? '');
    if (ignoreRoles.has(role)) continue;

    const name = cleanText(node.name?.value, 140);
    const val = cleanText(node.value?.value, 140);
    const desc = cleanText(node.description?.value, 140);

    if (!name.toLowerCase().includes(q) && !val.toLowerCase().includes(q) && !desc.toLowerCase().includes(q)) {
      continue;
    }

    totalMatches++;
    if (matches.length >= limit) continue;

    const item: FindMatch = {
      role,
      path: buildPath(node),
    };
    if (name) item.name = name;
    if (val) item.value = val;
    if (node.backendDOMNodeId != null) {
      item.ref = registerNodeRef(tabId, node.backendDOMNodeId, role, name);
    }
    if (!INTERACTIVE_ROLES.has(role)) {
      const anc = findInteractiveAncestor(node);
      if (anc) item.interactiveAncestorRef = anc;
    }
    matches.push(item);
  }

  return {
    url: tab.url ?? '',
    title: tab.title ?? '',
    query,
    totalMatches,
    matches,
  };
}

export async function readReadablePage(
  tabId: number,
  maxChars = 14_000,
  signal?: AbortSignal,
): Promise<{
  url: string;
  title: string;
  headings: string[];
  text: string;
  truncated: boolean;
  totalChars: number;
}> {
  const limit = Math.min(Math.max(maxChars, 1500), 30_000);
  const res = await sendCDP<{
    result?: {
      value?: {
        url: string;
        title: string;
        headings: string[];
        text: string;
        totalChars: number;
      };
    };
    exceptionDetails?: { text?: string };
  }>(
    tabId,
    'Runtime.evaluate',
    {
      expression: `(() => {
        const headings = Array.from(document.querySelectorAll('h1,h2,h3'))
          .map((el) => (el.innerText || '').replace(/\\s+/g, ' ').trim())
          .filter(Boolean)
          .slice(0, 30);
        const root = document.querySelector('main, article, [role="main"]') || document.body;
        const raw = (root ? root.innerText : '') || '';
        const cleaned = raw
          .split('\\n')
          .map((l) => l.replace(/\\s+/g, ' ').trim())
          .filter((l) => l.length > 0)
          .join('\\n');
        return {
          url: location.href,
          title: document.title,
          headings,
          text: cleaned.slice(0, ${limit}),
          totalChars: cleaned.length,
        };
      })()`,
      returnByValue: true,
    },
    { signal },
  );

  if (res.exceptionDetails || !res.result?.value) {
    throw new Error(`read_page 失败: ${res.exceptionDetails?.text ?? '无法提取页面正文'}`);
  }
  const v = res.result.value;
  return {
    ...v,
    truncated: v.totalChars > v.text.length,
  };
}
