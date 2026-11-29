import type { SelectionContext } from "./selectionContext";

export const WEB_WORD_MARKS = "local_web_word_marks_v2";
export const WEB_WORD_LIST = "listWebWordMarks";
export const WEB_WORD_OPEN = "openWebWordMark";
export const WEB_WORD_REMOVE = "removeWebWordMark";
export const WEB_WORD_LOOKUP = "lookupWebWordMark";
export const WEB_WORD_PENDING = (tabId: number) => `webWordMark:${tabId}`;
export const WEB_WORD_CONTEXT = 36;

export type WordAnchor = { page: string; text: string; before: string; after: string };
export type WordMark = WordAnchor & { id: string; itemId: string };
export const normalizeWordText = (s: string) => s.replace(/\s+/gu, " ").trim();

export function wordPage(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > 4096) return;
  try {
    const url = new URL(value);
    if (!/^https?:$/.test(url.protocol) || url.username || url.password) return;
    return url.href;
  } catch { return; }
}

/** A single regex for the site family; exact page identity still owns each mark. */
export function wordSitePattern(hostname: string): RegExp {
  const labels = hostname.split(".");
  // Common multi-part suffixes keep the registrant label. This regex is only a scope check;
  // exact page identity, not the hostname heuristic, controls which mark is returned.
  const suffixOnly = labels.at(-1)?.length === 2 && /^(co|com|net|org|gov|ac|edu)$/.test(labels.at(-2) ?? "");
  const base = hostname.includes(":") || /^[\d.]+$/.test(hostname) ? hostname : labels.slice(suffixOnly ? -3 : -2).join(".");
  const escaped = base.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`^https?://(?:[a-z\\d-]+\\.)*${escaped}(?::\\d+)?(?:[/?#]|$)`, "i");
}

export function wordAnchorFromSelection(context?: SelectionContext): WordAnchor | undefined {
  const page = wordPage(context?.source?.url);
  const text = normalizeWordText(context?.selectedText ?? "");
  const paragraph = normalizeWordText(context?.paragraph ?? "");
  if (!page || !text || text.length > 160) return;
  const hinted = context?.wordOffset;
  const validHint = typeof hinted === "number" && Number.isSafeInteger(hinted) && hinted >= 0 &&
    paragraph.slice(hinted, hinted + text.length) === text;
  const offset = validHint ? hinted : paragraph.indexOf(text);
  if (offset < 0 || (!validHint && paragraph.indexOf(text, offset + 1) >= 0)) return;
  return {
    page, text,
    before: paragraph.slice(Math.max(0, offset - WEB_WORD_CONTEXT), offset),
    after: paragraph.slice(offset + text.length, offset + text.length + WEB_WORD_CONTEXT),
  };
}

export function validateWordAnchor(value: unknown): WordAnchor | undefined {
  const v = value as Partial<WordAnchor> | null;
  const page = wordPage(v?.page);
  if (!page || !v || typeof v.text !== "string" || !v.text || v.text.length > 160 ||
      v.text !== normalizeWordText(v.text) || typeof v.before !== "string" ||
      typeof v.after !== "string" || v.before.length > WEB_WORD_CONTEXT || v.after.length > WEB_WORD_CONTEXT)
    return;
  return { page, text: v.text, before: v.before, after: v.after };
}

export function readWordMarks(value: unknown): WordMark[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((raw) => {
    const anchor = validateWordAnchor(raw);
    if (!anchor || typeof raw.id !== "string" || typeof raw.itemId !== "string") return [];
    return [{ ...anchor, id: raw.id, itemId: raw.itemId }];
  }).slice(0, 1000);
}

export function findWordOffsets(block: string, anchor: WordAnchor): number[] {
  const result: number[] = [];
  for (let at = block.indexOf(anchor.text); at !== -1; at = block.indexOf(anchor.text, at + 1)) {
    if (block.slice(0, at).endsWith(anchor.before) &&
      block.slice(at + anchor.text.length).startsWith(anchor.after)) result.push(at);
  }
  return result;
}
