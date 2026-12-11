import { readJargonRecommendationSource, saveJargonItem } from "../shared/jargonStorage";
import type { JargonInput } from "../shared/jargonTypes";
import { createRequestId } from "../shared/requestProtocol";
import { openSidePanel } from "../shared/sidepanelUtils";
import {
  readWordMarks, validateWordAnchor, wordPage, wordSitePattern,
  WEB_WORD_MARKS, WEB_WORD_PENDING, type WordMark,
} from "../shared/webWordMarks";

type Sender = Browser.runtime.MessageSender;
let writes: Promise<unknown> = Promise.resolve();
function serial<T>(action: () => Promise<T>): Promise<T> {
  const next = writes.then(action);
  writes = next.catch(() => {});
  return next;
}

function panelUrl(sender: Sender): URL | undefined {
  try {
    const actual = new URL(sender.url || "");
    const expected = new URL(browser.runtime.getURL("/sidepanel.html"));
    if (sender.id === browser.runtime.id && actual.protocol === expected.protocol &&
        actual.host === expected.host && actual.pathname === expected.pathname) return actual;
  } catch { /* invalid sender */ }
}
function contentSenderPage(sender: Sender) {
  const page = wordPage(sender.url);
  return sender.id === browser.runtime.id && sender.frameId === 0 &&
    typeof sender.tab?.id === "number" ? page : undefined;
}
function contentPage(sender: Sender) {
  const page = contentSenderPage(sender);
  return page === wordPage(sender.tab?.url) ? page : undefined;
}

async function marks() {
  return readWordMarks((await browser.storage.local.get(WEB_WORD_MARKS))[WEB_WORD_MARKS]);
}

export async function saveAnchoredWord(input: JargonInput, value: unknown, sender: Sender) {
  const anchor = validateWordAnchor(value);
  const panel = panelUrl(sender);
  const source = contentPage(sender);
  // SPA navigation can leave sender.url and tab.url out of sync. Saving the
  // definition only needs a trusted sender; adding a mark still needs an exact page.
  if (!contentSenderPage(sender) && !panel) throw new Error("无效的网页标注来源");
  let sourceMatches = Boolean(anchor && anchor.page === source);
  if (anchor && panel) {
    const owner = panel.searchParams.get("tabId");
    if (owner && /^\d+$/.test(owner)) {
      sourceMatches = wordPage((await browser.tabs.get(Number(owner)).catch(() => undefined))?.url) === anchor.page;
    }
  }
  return serial(async () => {
    // Do not replace a global definition just because the word was marked again.
    const item = await saveJargonItem({ ...input, id: undefined }, { preserveExisting: true });
    if (!anchor || !sourceMatches) return { item, marked: false };
    const current = await marks();
    const previous = current.find(m => m.page === anchor.page && m.text === anchor.text &&
      m.before === anchor.before && m.after === anchor.after);
    const saved: WordMark = { ...anchor, itemId: item.id, id: previous?.id ?? createRequestId() };
    try {
      await browser.storage.local.set({ [WEB_WORD_MARKS]: [saved, ...current.filter(m => m.id !== saved.id)].slice(0, 1000) });
      return { item, marked: true };
    } catch {
      return { item, marked: false };
    }
  });
}

export async function listWebWordMarks(_request: unknown, sender: Sender) {
  const page = contentPage(sender);
  if (!page) return { marks: [] };
  const current = (await marks()).filter(m => m.page === page && wordSitePattern(new URL(m.page).hostname).test(page));
  if (!current.length) return { marks: [] };
  const itemIds = new Set((await readJargonRecommendationSource()).map(i => i.id));
  return { marks: current.filter(m => itemIds.has(m.itemId)).slice(0, 50) };
}

export async function openWebWordMark(request: { markId?: unknown }, sender: Sender) {
  const page = contentPage(sender);
  const tabId = sender.tab?.id;
  if (!page || typeof tabId !== "number" || typeof request.markId !== "string" || request.markId.length > 80)
    return { success: false };
  // Open from the original trusted click, without awaiting a storage read first.
  const opening = openSidePanel({ tabId, windowId: sender.tab?.windowId });
  const known = (await marks()).find(m => m.id === request.markId &&
    wordSitePattern(new URL(m.page).hostname).test(page) && m.page === page);
  if (!known) return { success: false };
  const key = WEB_WORD_PENDING(tabId);
  await browser.storage.session.set({ [key]: { id: known.id, page, at: Date.now() } });
  return { success: await opening };
}

export async function lookupWebWordMark(request: { markId?: unknown }, sender: Sender) {
  const panel = panelUrl(sender);
  const owner = panel?.searchParams.get("tabId");
  if (!owner || !/^\d+$/.test(owner) || typeof request.markId !== "string")
    return { success: false };
  const tab = await browser.tabs.get(Number(owner));
  const page = wordPage(tab.url);
  const mark = (await marks()).find(m => m.id === request.markId && m.page === page);
  const item = mark && (await readJargonRecommendationSource()).find(i => i.id === mark.itemId);
  if (!mark || !item) return { success: false };
  return { success: true, mark: { id: mark.id, text: mark.text, page: mark.page },
    item: { term: item.term, explanation: item.explanation } };
}

export async function removeWebWordMark(request: { markId?: unknown }, sender: Sender) {
  return serial(async () => {
    const visible = await lookupWebWordMark(request, sender);
    if (!visible.success) return { success: false };
    const current = await marks();
    await browser.storage.local.set({ [WEB_WORD_MARKS]: current.filter(m => m.id !== request.markId) });
    return { success: true };
  });
}
