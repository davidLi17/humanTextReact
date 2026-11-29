import { useEffect, useState } from "react";
import { MESSAGE_TYPES } from "../../shared/constants";
import { readJargonRecommendationSource } from "../../shared/jargonStorage";
import { JARGON_STORAGE_KEY, type JargonItem } from "../../shared/jargonTypes";
import type { SelectionContext } from "../../shared/selectionContext";
import {
  WEB_WORD_LOOKUP, WEB_WORD_MARKS, WEB_WORD_PENDING, WEB_WORD_REMOVE,
  wordAnchorFromSelection,
} from "../../shared/webWordMarks";
import "./ProgressDraft.less";

type WordResult = { mark: { id: string; text: string }; item: Pick<JargonItem, "term" | "explanation"> };

export function SavedWebWordCard({ tabId }: { tabId?: number }) {
  const [id, setId] = useState<string>();
  const [result, setResult] = useState<WordResult>();
  const [error, setError] = useState("");

  useEffect(() => {
    if (tabId === undefined || !browser.storage.session) return;
    let active = true;
    let changed = false;
    const key = WEB_WORD_PENDING(tabId);
    const accept = (v: any) => {
      if (!active) return;
      setId(typeof v?.id === "string" && typeof v.at === "number" && Date.now() - v.at < 15_000 ? v.id : undefined);
    };
    const listener = (changes: Record<string, Browser.storage.StorageChange>, area: string) => {
      if (area !== "session" || !(key in changes)) return;
      changed = true;
      accept(changes[key].newValue);
    };
    browser.storage.onChanged?.addListener(listener);
    void browser.storage.session.get(key).then(data => { if (!changed) accept(data[key]); }).catch(() => {});
    return () => { active = false; browser.storage.onChanged?.removeListener(listener); };
  }, [tabId]);

  useEffect(() => {
    setResult(undefined);
    setError("");
    if (!id || tabId === undefined) return;
    let active = true;
    let seq = 0;
    const refresh = async () => {
      const token = ++seq;
      try {
        const response = await browser.runtime.sendMessage({ action: WEB_WORD_LOOKUP, markId: id });
        if (active && seq === token) setResult(response?.success ? response : undefined);
      } catch { if (active && seq === token) setResult(undefined); }
    };
    const change = (changes: Record<string, unknown>, area: string) => {
      if (area === "local" && (WEB_WORD_MARKS in changes || JARGON_STORAGE_KEY in changes)) void refresh();
    };
    const navigate = (changed: number, info: { url?: string; status?: string }) => {
      if (changed === tabId && (info.url !== undefined || info.status === "loading")) setId(undefined);
    };
    browser.storage.onChanged?.addListener(change);
    browser.tabs.onUpdated?.addListener(navigate);
    void refresh();
    return () => {
      active = false;
      browser.storage.onChanged?.removeListener(change);
      browser.tabs.onUpdated?.removeListener(navigate);
    };
  }, [id, tabId]);

  if (!result || !id) return null;
  return <section className="progress-draft" aria-label="已保存的解释">
    <div className="progress-draft-heading">
      <strong>已保存的解释 · {result.item.term}</strong>
      <button type="button" onClick={() => setId(undefined)}>关闭解释</button>
    </div>
    <p style={{ whiteSpace: "pre-wrap" }}>{result.item.explanation}</p>
    <button type="button" onClick={async () => {
      try {
        const reply = await browser.runtime.sendMessage({ action: WEB_WORD_REMOVE, markId: id });
        if (!reply?.success) throw new Error("remove");
        setId(value => value === id ? undefined : value);
      } catch { setError("未能移除标注，请重试。"); }
    }}>移除这处标注</button>
    {error && <p role="alert">{error}</p>}
  </section>;
}

export function ReuseWebWord({ context }: { context: SelectionContext }) {
  const anchor = wordAnchorFromSelection(context);
  const term = anchor?.text;
  const [item, setItem] = useState<JargonItem>();
  const [state, setState] = useState<"idle" | "busy" | "saved" | "error">("idle");

  useEffect(() => {
    let active = true;
    if (term) void readJargonRecommendationSource().then(items => {
      if (active) setItem(items.find(i => !i.domainScope?.length && i.term.toLowerCase() === term.toLowerCase()));
    }).catch(() => {});
    return () => { active = false; };
  }, [term]);

  if (!anchor || !item) return null;
  return <section className="progress-draft" aria-label="生词本已有此词">
    <strong>生词本已有「{item.term}」</strong>
    <p style={{ whiteSpace: "pre-wrap" }}>{item.explanation}</p>
    <button type="button" disabled={state === "busy" || state === "saved"} onClick={async () => {
      setState("busy");
      try {
        const reply = await browser.runtime.sendMessage({ action: MESSAGE_TYPES.SAVE_JARGON_ITEM, item, anchor });
        setState(reply?.marked ? "saved" : "error");
      } catch { setState("error"); }
    }}>{state === "saved" ? "已标注原文" : "标注这处原文"}</button>
    {state === "error" && <p role="alert">未能标注，请返回当前原文重试。</p>}
  </section>;
}
