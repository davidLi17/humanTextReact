import { JARGON_STORAGE_KEY } from "../shared/jargonTypes";
import { collectVisibleContextText, CONTEXT_BLOCK_SELECTOR, isUnsafeOrHidden } from "./selectionContextExtractor";
import {
  findWordOffsets, normalizeWordText, readWordMarks, wordPage,
  WEB_WORD_LIST, WEB_WORD_MARKS, WEB_WORD_OPEN, type WordMark,
} from "../shared/webWordMarks";

const HIGHLIGHT = "humantext-saved-word";
const MAX_BLOCKS = 2500;

function blockTextNodes(block: Element, doc: Document, win: Window): Text[] {
  const walker = doc.createTreeWalker(block, 4);
  const nodes: Text[] = [];
  let count = 0;
  while (walker.nextNode() && count++ < 1000) {
    const node = walker.currentNode as Text;
    const parent = node.parentElement;
    if (parent?.closest(CONTEXT_BLOCK_SELECTOR) === block && !isUnsafeOrHidden(parent, win)) nodes.push(node);
  }
  return nodes;
}

/** Map the whitespace-normalized paragraph back to real text ranges, without wrapping DOM. */
export function rangeForWord(block: Element, win: Window, at: number, text: string) {
  const doc = block.ownerDocument;
  const offsets: { node: Text; offset: number }[] = [];
  let normalized = "";
  let whitespace: { node: Text; offset: number } | undefined;
  for (const node of blockTextNodes(block, doc, win)) {
    for (let i = 0; i < node.data.length; i++) {
      const char = node.data[i];
      if (/\s/u.test(char)) {
        if (normalized) whitespace ??= { node, offset: i };
        continue;
      }
      if (whitespace) {
        normalized += " ";
        offsets.push(whitespace);
        whitespace = undefined;
      }
      normalized += char;
      offsets.push({ node, offset: i });
    }
  }
  const start = offsets[at], end = offsets[at + text.length - 1];
  if (!start || !end || normalized.slice(at, at + text.length) !== text) return;
  const range = doc.createRange();
  range.setStart(start.node, start.offset);
  range.setEnd(end.node, end.offset + 1);
  if (normalizeWordText(range.toString()) === text) return range;
}

export function resolveWordRanges(doc: Document, win: Window, marks: WordMark[]) {
  const matches: Map<string, { block: Element; offset: number }[]> = new Map();
  const blocks = doc.querySelectorAll(CONTEXT_BLOCK_SELECTOR);
  if (blocks.length > MAX_BLOCKS) return [];
  for (const block of blocks) {
    if (block.closest(".translator-popup,.translator-action-bar,[contenteditable],a,button")) continue;
    const plain = block.textContent ?? "";
    if (plain.length > 6000) continue;
    const candidateText = normalizeWordText(plain);
    const possible = marks.filter(m => candidateText.includes(m.text) && (matches.get(m.id)?.length ?? 0) < 2);
    if (!possible.length) continue;
    const text = collectVisibleContextText(block, win);
    if (!text) continue;
    for (const mark of possible) {
      const seen = matches.get(mark.id) ?? [];
      for (const offset of findWordOffsets(text, mark).slice(0, 2)) seen.push({ block, offset });
      matches.set(mark.id, seen);
    }
  }
  return marks.flatMap(mark => {
    const candidates = matches.get(mark.id);
    if (candidates?.length !== 1) return [];
    const { block, offset } = candidates[0];
    const range = rangeForWord(block, win, offset, mark.text);
    return range ? [{ mark, range }] : [];
  });
}

export function installWebWordMarks(onLocationChange: (refresh: () => void) => void) {
  if (window.top !== window || !globalThis.CSS?.highlights || !globalThis.Highlight) return () => {};
  let current: ReturnType<typeof resolveWordRanges> = [];
  let revision = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;

  const paint = async () => {
    const token = ++revision;
    const page = wordPage(location.href);
    if (!page) return;
    const response = await browser.runtime.sendMessage({ action: WEB_WORD_LIST });
    if (disposed || token !== revision || page !== wordPage(location.href)) return;
    const found = readWordMarks(response?.marks).filter(m => m.page === page).slice(0, 50);
    current = found.length ? resolveWordRanges(document, window, found) : [];
    CSS.highlights.set(HIGHLIGHT, new Highlight(...current.map(item => item.range)));
  };
  const schedule = () => {
    clearTimeout(timer);
    timer = setTimeout(() => void paint().catch(() => {}), 100);
  };
  const changed = (changes: Record<string, unknown>, area: string) => {
    if (area === "local" && (WEB_WORD_MARKS in changes || JARGON_STORAGE_KEY in changes)) schedule();
  };
  const click = (event: MouseEvent) => {
    if (!event.isTrusted || event.defaultPrevented || event.button !== 0 || event.ctrlKey ||
        event.metaKey || event.shiftKey || event.altKey || !window.getSelection()?.isCollapsed ||
        (event.target instanceof Element && event.target.closest("a,button,input,[contenteditable]"))) return;
    const hits = current.filter(({ range, mark }) => mark.page === wordPage(location.href) &&
      Array.from(range.getClientRects()).some(r => event.clientX >= r.left && event.clientX <= r.right &&
        event.clientY >= r.top && event.clientY <= r.bottom));
    if (hits.length !== 1) return;
    void browser.runtime.sendMessage({ action: WEB_WORD_OPEN, markId: hits[0].mark.id }).catch(() => {});
  };
  const style = document.createElement("style");
  style.textContent = `::highlight(${HIGHLIGHT}) { text-decoration: underline 2px #B45435; text-underline-offset: 0.16em; }`;
  (document.head || document.documentElement).appendChild(style);
  browser.storage.onChanged.addListener(changed);
  document.addEventListener("click", click);
  onLocationChange(() => {
    revision++;
    current = [];
    CSS.highlights.delete(HIGHLIGHT);
    schedule();
  });
  schedule();
  // A bounded startup retry covers articles that load their body after the extension starts.
  const ready = setTimeout(schedule, 900);
  return () => {
    disposed = true;
    clearTimeout(timer);
    clearTimeout(ready);
    style.remove();
    CSS.highlights.delete(HIGHLIGHT);
    browser.storage.onChanged.removeListener(changed);
    document.removeEventListener("click", click);
  };
}
