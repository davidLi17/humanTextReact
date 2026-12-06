import { afterEach, describe, expect, test } from "bun:test";
import { Window as HappyWindow } from "happy-dom";
import {
  collectSelectionShadowRoots,
  readSelectionSnapshot,
} from "../../entrypoints/content/selectionSnapshot";
import { extractSelectionContext } from "../../entrypoints/content/selectionContextExtractor";
import { isEditableElement, isInsideTranslatorElement, SelectionActionBar } from "../../entrypoints/content/selectionActionBar";
import { preserveGlobals, setTestGlobal } from "../helpers/testEnvironment.js";

const windows: HappyWindow[] = [];
const restoreGlobals = preserveGlobals("browser", "setTimeout", "clearTimeout");
afterEach(async () => {
  restoreGlobals();
  await Promise.all(windows.splice(0).map((win) => win.happyDOM.close()));
});

function nestedSelection() {
  const win = new HappyWindow({ url: "https://example.com/comments" });
  windows.push(win);
  const doc = win.document;
  const roots = new Set<ShadowRoot>();
  let parent: any = doc.body;
  for (const tag of ["bili-comments", "bili-comment-thread-renderer", "bili-rich-text"]) {
    const host = doc.createElement(tag);
    parent.appendChild(host);
    parent = host.attachShadow({ mode: "open" });
    roots.add(parent);
  }
  parent.innerHTML = "<div>评论前文：<span>对齐颗粒度</span>，这是当前评论。</div>";
  const node = parent.querySelector("span").firstChild;
  const boundary = { startContainer: node, startOffset: 0, endContainer: node, endOffset: 5 };
  const selection = {
    // Document-level Selection can be collapsed and contain no useful Range.
    isCollapsed: true,
    rangeCount: 0,
    anchorNode: null,
    focusNode: null,
    toString: () => "对齐颗粒度",
    getRangeAt: () => { throw new Error("redirected native range must not be used"); },
    getComposedRanges: ({ shadowRoots }: { shadowRoots: ShadowRoot[] }) => {
      expect(shadowRoots.length).toBe(roots.size);
      expect(shadowRoots.every((root) => roots.has(root))).toBe(true);
      return [boundary];
    },
  };
  Object.defineProperty(win, "getSelection", { value: () => selection });
  return { doc: doc as unknown as Document, win: win as unknown as Window, domWindow: win, roots, node, boundary, selection, parent };
}

describe("shadow selection snapshot", () => {
  test("recovers real endpoints despite collapsed document selection and preserves paragraph context", () => {
    const fixture = nestedSelection();
    const collected = new Set<ShadowRoot>();
    const path = [fixture.node, ...[...fixture.roots].reverse()];
    collectSelectionShadowRoots(path, collected);
    const snapshot = readSelectionSnapshot(fixture.doc, fixture.win, collected)!;
    expect(snapshot.text).toBe("对齐颗粒度");
    expect(snapshot.range.startContainer).toBe(fixture.node);
    expect(snapshot.range.endOffset).toBe(5);
    expect(extractSelectionContext(fixture.doc, fixture.win, snapshot.text, snapshot)).toMatchObject({
      selectedText: "对齐颗粒度",
      paragraph: "评论前文：对齐颗粒度，这是当前评论。",
      wordOffset: 5,
    });
  });

  test("falls back to the restored shadow range text when Selection.toString is empty", () => {
    const fixture = nestedSelection();
    fixture.selection.toString = () => "";
    const snapshot = readSelectionSnapshot(fixture.doc, fixture.win, fixture.roots)!;
    expect(snapshot.text).toBe("对齐颗粒度");
    expect(snapshot.range.startContainer).toBe(fixture.node);
    expect(snapshot.range.endOffset).toBe(5);
  });

  test("rejects visible whitespace without falling back to different non-empty Range text", () => {
    const fixture = nestedSelection();
    fixture.selection.toString = () => " \n\t ";
    const range = fixture.doc.createRange();
    range.setStart(fixture.node, 0);
    range.setEnd(fixture.node, 5);
    expect(range.toString()).toBe("对齐颗粒度");
    expect(readSelectionSnapshot(fixture.doc, fixture.win, fixture.roots)).toBeUndefined();
  });

  test.each([
    ["line break", "<p>第一行<br>第二行</p>", "第一行\n第二行"],
    ["paragraph boundary", "<p>第一段</p><p>第二段</p>", "第一段\n\n第二段"],
  ])("preserves browser Selection text in the toolbar across a normal-page %s", async (_name, html, selectedText) => {
    setTestGlobal("browser", {
      storage: {
        sync: { get: async () => ({ settings: { showSelectionToolbar: true } }) },
        local: { get: async () => ({}) },
      },
    });
    const domWindow = new HappyWindow({ url: "https://example.com/article" });
    windows.push(domWindow);
    const doc = domWindow.document as unknown as Document;
    const win = domWindow as unknown as Window;
    const article = doc.createElement("article");
    article.innerHTML = html;
    doc.body.appendChild(article);
    const selectedRange = doc.createRange();
    selectedRange.selectNodeContents(article);
    selectedRange.getBoundingClientRect = () => ({ top: 200, bottom: 220, left: 400, right: 500, width: 100, height: 20 } as DOMRect);
    // Browser-visible Selection text preserves rendered line breaks; Range text concatenates nodes.
    expect(selectedRange.toString()).not.toBe(selectedText);
    const selection = {
      isCollapsed: false,
      rangeCount: 1,
      anchorNode: selectedRange.startContainer,
      focusNode: selectedRange.endContainer,
      toString: () => selectedText,
      getRangeAt: () => selectedRange,
      getComposedRanges: () => { composedCalls += 1; return [selectedRange]; },
    };
    let composedCalls = 0;
    const unrelatedHost = doc.createElement("unrelated-component");
    unrelatedHost.attachShadow({ mode: "open" }).innerHTML = "<p>无关的 Shadow 正文</p>";
    doc.body.appendChild(unrelatedHost);
    Object.defineProperty(win, "getSelection", { value: () => selection });
    const createRange = doc.createRange.bind(doc);
    doc.createRange = () => {
      const range = createRange();
      range.getBoundingClientRect = () => ({ top: 200, bottom: 220, left: 400, right: 500, width: 100, height: 20 } as DOMRect);
      return range;
    };
    const bar = new SelectionActionBar();
    bar.init(doc, win);
    try {
      const shown = new Promise<void>((resolve) => {
        const show = bar.show.bind(bar);
        bar.show = (...args) => { show(...args); resolve(); };
      });
      article.dispatchEvent(new domWindow.MouseEvent("mousedown", { bubbles: true, composed: true }) as unknown as MouseEvent);
      article.dispatchEvent(new domWindow.MouseEvent("mouseup", { bubbles: true, composed: true }) as unknown as MouseEvent);
      await shown;
      expect(bar.getIsVisible()).toBe(true);
      expect(bar.getSelectedText()).toBe(selection.toString());
      expect(bar.getSelectedText()).not.toBe(selectedRange.toString());
      expect(bar.getContainer()?.style.left).toBe("355px");
      expect(bar.getContainer()?.style.top).toBe("158px");
      expect(composedCalls).toBe(0);
    } finally {
      bar.destroy();
    }
  });

  test("uses real composed collapse and rejects an empty composed selection", () => {
    const fixture = nestedSelection();
    fixture.boundary.endOffset = 0;
    expect(readSelectionSnapshot(fixture.doc, fixture.win, fixture.roots)).toBeUndefined();
    fixture.selection.getComposedRanges = () => [];
    expect(readSelectionSnapshot(fixture.doc, fixture.win, fixture.roots)).toBeUndefined();
  });

  test("discovers nested roots from native anchor endpoints when available", () => {
    const fixture = nestedSelection();
    fixture.selection.anchorNode = fixture.node;
    fixture.selection.focusNode = fixture.node;
    expect(readSelectionSnapshot(fixture.doc, fixture.win)?.text).toBe("对齐颗粒度");
  });

  test("recovers a collapsed non-empty native selection redirected to the actual shadow host", () => {
    const fixture = nestedSelection();
    fixture.selection.anchorNode = fixture.parent.host;
    fixture.selection.focusNode = fixture.parent.host;
    expect(readSelectionSnapshot(fixture.doc, fixture.win)?.text).toBe("对齐颗粒度");
  });

  test("retains native selection when composed API is unavailable or rejects options", () => {
    const fixture = nestedSelection();
    const range = fixture.doc.createRange();
    range.setStart(fixture.node, 0);
    range.setEnd(fixture.node, 5);
    Object.assign(fixture.selection, {
      isCollapsed: false,
      rangeCount: 1,
      anchorNode: fixture.node,
      focusNode: fixture.node,
      toString: () => "对齐颗粒度",
      getRangeAt: () => range,
      getComposedRanges: undefined,
    });
    expect(readSelectionSnapshot(fixture.doc, fixture.win)).toEqual({ text: "对齐颗粒度", range });
    fixture.selection.getComposedRanges = () => { throw new TypeError("unsupported options"); };
    expect(readSelectionSnapshot(fixture.doc, fixture.win)?.range).toBe(range);
    fixture.selection.isCollapsed = true;
    expect(readSelectionSnapshot(fixture.doc, fixture.win)).toBeUndefined();
  });

  test("excludes editable and translator ancestors across shadow hosts", () => {
    const fixture = nestedSelection();
    const outerHost = [...fixture.roots][0].host;
    outerHost.setAttribute("contenteditable", "plaintext-only");
    expect(isEditableElement(fixture.node)).toBe(true);
    const snapshot = readSelectionSnapshot(fixture.doc, fixture.win, fixture.roots)!;
    expect(extractSelectionContext(fixture.doc, fixture.win, snapshot.text, snapshot)).toBeUndefined();
    outerHost.removeAttribute("contenteditable");
    outerHost.setAttribute("data-translator-element", "true");
    expect(isInsideTranslatorElement(fixture.node)).toBe(true);
    expect(extractSelectionContext(fixture.doc, fixture.win, snapshot.text, snapshot)).toBeUndefined();
    fixture.parent.innerHTML = '<textarea>输入内容</textarea><input value="输入内容">';
    expect(isEditableElement(fixture.parent.querySelector("textarea"))).toBe(true);
    expect(isEditableElement(fixture.parent.querySelector("input"))).toBe(true);
  });

  test("mouseup and selectionchange retain nested roots, toolbar shadow clicks stay inside, and outside clicks hide", async () => {
    setTestGlobal("browser", {
      storage: {
        sync: { get: async () => ({ settings: { showSelectionToolbar: true } }) },
        local: { get: async () => ({}) },
      },
    });
    const fixture = nestedSelection();
    const createRange = fixture.doc.createRange.bind(fixture.doc);
    fixture.doc.createRange = () => {
      const range = createRange();
      range.getBoundingClientRect = () => ({ top: 200, bottom: 220, left: 400, right: 500, width: 100, height: 20 } as DOMRect);
      return range;
    };
    const bar = new SelectionActionBar();
    bar.init(fixture.doc, fixture.win);
    try {
      const shown = new Promise<void>((resolve) => {
        const show = bar.show.bind(bar);
        bar.show = (...args) => { show(...args); resolve(); };
      });
      const dispatch = (target: any, type: string) => target.dispatchEvent(
        new fixture.domWindow.MouseEvent(type, { bubbles: true, composed: true })
      );
      dispatch(fixture.node.parentElement, "mousedown");
      dispatch(fixture.node.parentElement, "mouseup");
      await shown;
      expect(bar.getSelectedText()).toBe("对齐颗粒度");
      expect(bar.getContainer()?.style.top).toBe("158px");
      fixture.doc.dispatchEvent(new fixture.domWindow.Event("selectionchange") as unknown as Event);
      expect(bar.getIsVisible()).toBe(true);

      const toolbarHost = fixture.doc.createElement("span");
      bar.getContainer()!.appendChild(toolbarHost);
      const toolbarRoot = toolbarHost.attachShadow({ mode: "open" });
      const button = fixture.doc.createElement("button");
      toolbarRoot.appendChild(button);
      dispatch(button, "mousedown");
      expect(bar.getIsVisible()).toBe(true);
      dispatch(fixture.doc.body, "mousedown");
      expect(bar.getIsVisible()).toBe(false);
    } finally {
      bar.destroy();
    }
  });

  test("excludes real shadow form event paths even when Selection still exposes the previous non-editable DOM range", () => {
    setTestGlobal("browser", {
      storage: {
        sync: { get: async () => ({ settings: { showSelectionToolbar: true } }) },
        local: { get: async () => ({}) },
      },
    });
    const fixture = nestedSelection();
    const createRange = fixture.doc.createRange.bind(fixture.doc);
    const rect = { top: 200, bottom: 220, left: 400, right: 500, width: 100, height: 20 } as DOMRect;
    fixture.doc.createRange = () => {
      const range = createRange();
      range.getBoundingClientRect = () => rect;
      return range;
    };
    const input = fixture.doc.createElement("input");
    const textarea = fixture.doc.createElement("textarea");
    const editable = fixture.doc.createElement("div");
    editable.setAttribute("contenteditable", "true");
    fixture.parent.append(input, textarea, editable);
    const bar = new SelectionActionBar();
    bar.init(fixture.doc, fixture.win);
    const timers = new Map<number, () => void>();
    let nextTimer = 0;
    const nativeSetTimeout = globalThis.setTimeout;
    const nativeClearTimeout = globalThis.clearTimeout;
    // Control only the toolbar's selection-sync delay; Happy DOM keeps its own lifecycle timers.
    setTestGlobal("setTimeout", (callback: () => void, delay: number, ...args: any[]) => {
      if (delay !== 10) return nativeSetTimeout(callback, delay, ...args);
      timers.set(--nextTimer, callback);
      return nextTimer;
    });
    setTestGlobal("clearTimeout", (id: any) => {
      if (typeof id === "number" && id < 0) timers.delete(id);
      else nativeClearTimeout(id);
    });
    const dispatch = (target: any, type: string) => target.dispatchEvent(
      new fixture.domWindow.MouseEvent(type, { bubbles: true, composed: true })
    );
    const checkExcludedInteraction = (start: any, end: any) => {
      bar.show("对齐颗粒度", rect, fixture.win, fixture.doc);
      expect(bar.getIsVisible()).toBe(true);
      dispatch(start, "mousedown");
      dispatch(end, "mouseup");
      const pending = [...timers.values()];
      timers.clear();
      for (const callback of pending) callback();
      fixture.doc.dispatchEvent(new fixture.domWindow.Event("selectionchange") as unknown as Event);
      expect(bar.getIsVisible()).toBe(false);
    };
    try {
      // Chrome may keep the old comment Range while input/textarea selectionStart changes.
      for (const control of [input, textarea, editable]) {
        for (const [start, end] of [[control, control], [control, fixture.doc.body], [fixture.node.parentElement, control]]) {
          checkExcludedInteraction(start, end);
        }
      }
      // Observed Chromium textarea selection: composed endpoints rescope around the control.
      textarea.textContent = "文本域内容不应触发操作条";
      const textareaOffset = [...fixture.parent.childNodes].indexOf(textarea);
      Object.assign(fixture.boundary, {
        startContainer: fixture.parent, startOffset: textareaOffset,
        endContainer: fixture.parent, endOffset: textareaOffset + 1,
      });
      fixture.selection.toString = () => textarea.textContent!;
      expect(readSelectionSnapshot(fixture.doc, fixture.win, fixture.roots)?.text).toBe(textarea.textContent);
      checkExcludedInteraction(textarea, textarea);
    } finally {
      bar.destroy();
    }
  });
});
