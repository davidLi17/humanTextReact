import { afterEach, describe, expect, test } from "bun:test";
import { Window as HappyWindow } from "happy-dom";
import {
  isEditableElement,
  isInsideTranslatorElement,
  SelectionActionBar,
} from "../../entrypoints/content/selectionActionBar";
import { extractSelectionContext, isUnsafeOrHidden } from "../../entrypoints/content/selectionContextExtractor";
import { readSelectionSnapshot } from "../../entrypoints/content/selectionSnapshot";
import { preserveGlobals, setTestGlobal } from "../helpers/testEnvironment.js";

const restoreGlobals = preserveGlobals("browser", "setTimeout", "clearTimeout");
const fixtures: Array<{ bar: SelectionActionBar; domWindow: HappyWindow }> = [];
afterEach(async () => {
  fixtures.forEach(({ bar }) => bar.destroy());
  restoreGlobals();
  await Promise.all(fixtures.splice(0).map(({ domWindow }) => domWindow.happyDOM.close()));
});

/** Golden behavior copied from the selection/event contract at 9d986a2. */
async function ordinaryFixture() {
  setTestGlobal("browser", {
    storage: {
      sync: { get: async () => ({ settings: { showSelectionToolbar: true, contextualSelectionEnabled: true } }) },
      local: { get: async () => ({}) },
    },
  });
  const domWindow = new HappyWindow({ url: "https://example.com/legacy" });
  const doc = domWindow.document as unknown as Document;
  const win = domWindow as unknown as Window;
  doc.title = "旧路径基线";
  doc.body.innerHTML = "<p>前文：<span>对齐颗粒度</span>，后文。</p>";
  const span = doc.querySelector("span")!;
  const node = span.firstChild!;
  const nativeRange = doc.createRange();
  nativeRange.selectNodeContents(span);
  let range = nativeRange;
  const counts = { composed: 0, nativeRect: 0 };
  nativeRange.getBoundingClientRect = () => {
    counts.nativeRect += 1;
    return { top: 200, bottom: 220, left: 400, right: 500, width: 100, height: 20 } as DOMRect;
  };
  const unrelatedHost = doc.createElement("unrelated-open-component");
  unrelatedHost.attachShadow({ mode: "open" }).innerHTML = "<p>与当前选区无关的文字</p>";
  doc.body.appendChild(unrelatedHost);
  const selection = {
    isCollapsed: false,
    rangeCount: 1,
    anchorNode: node as Node,
    focusNode: node as Node,
    anchorOffset: 0,
    focusOffset: 0,
    toString: () => "对齐颗粒度",
    getRangeAt: () => range,
    getComposedRanges: (): StaticRange[] => { counts.composed += 1; throw new Error("ordinary selection must never call composed API"); },
  };
  Object.defineProperty(win, "getSelection", { value: () => selection });
  const handlers: Record<string, (event: any) => void> = {};
  const addWindowListener = win.addEventListener.bind(win);
  const addDocumentListener = doc.addEventListener.bind(doc);
  win.addEventListener = ((type: string, listener: any, options: any) => {
    if (type === "mouseup") handlers[type] = listener;
    addWindowListener(type, listener, options);
  }) as typeof win.addEventListener;
  doc.addEventListener = ((type: string, listener: any, options: any) => {
    if (type === "mousedown" || type === "selectionchange") handlers[type] = listener;
    addDocumentListener(type, listener, options);
  }) as typeof doc.addEventListener;
  const popupCalls: any[][] = [];
  const bar = new SelectionActionBar(undefined, { onTranslatePopup: (...args) => { popupCalls.push(args); } });
  fixtures.push({ bar, domWindow });
  const themeReady = new Promise<void>((resolve) => {
    const setTheme = bar.setThemeMode.bind(bar);
    bar.setThemeMode = (...args) => { setTheme(...args); resolve(); };
  });
  bar.init(doc, win);
  await themeReady;
  const timers = new Map<number, () => void>();
  let timerId = 0;
  const nativeSetTimeout = globalThis.setTimeout;
  const nativeClearTimeout = globalThis.clearTimeout;
  setTestGlobal("setTimeout", (callback: () => void, delay: number, ...args: any[]) => {
    if (delay !== 10) return nativeSetTimeout(callback, delay, ...args);
    timers.set(--timerId, callback);
    return timerId;
  });
  setTestGlobal("clearTimeout", (id: any) => {
    if (typeof id === "number" && id < 0) timers.delete(id);
    else nativeClearTimeout(id);
  });
  const flush = () => {
    const pending = [...timers.values()];
    timers.clear();
    pending.forEach((callback) => callback());
  };
  const event = (target: Node = span, extra = {}) => ({
    target, clientX: 450, clientY: 220,
    composedPath: () => [target, doc.body, doc, win], ...extra,
  });
  return {
    doc, win, bar, span, node, nativeRange, unrelatedHost, selection, counts, handlers,
    timers, popupCalls, flush, event,
    setRange: (nextRange: Range) => {
      range = nextRange;
      selection.anchorNode = nextRange.startContainer;
      selection.focusNode = nextRange.endContainer;
    },
  };
}

describe("9d986a2 ordinary selection golden behavior", () => {
  test("uses native text and first native Range geometry with unrelated open shadow hosts and multiple ranges", async () => {
    const f = await ordinaryFixture();
    expect(readSelectionSnapshot(f.doc, f.win)?.range).toBe(f.nativeRange);
    f.selection.rangeCount = 2;
    f.selection.toString = () => "对齐颗粒度\n第二个选区";
    f.handlers.mousedown(f.event());
    f.handlers.mouseup(f.event());
    f.flush();
    expect(f.bar.getSelectedText()).toBe("对齐颗粒度\n第二个选区");
    expect(f.bar.getContainer()?.style.left).toBe("355px");
    expect(f.bar.getContainer()?.style.top).toBe("158px");
    expect(f.counts.nativeRect).toBe(1);
    expect(f.counts.composed).toBe(0);
  });

  test("ordinary editable mouse targets retain the old Range-based exclusion, including a stale outside Range", async () => {
    const f = await ordinaryFixture();
    for (const tag of ["input", "textarea", "select", "div"]) {
      const control = f.doc.createElement(tag);
      if (tag === "div") control.setAttribute("contenteditable", "true");
      control.textContent = "编辑区文字";
      f.doc.body.appendChild(control);
      f.setRange(f.nativeRange);
      f.handlers.mousedown(f.event(control));
      f.handlers.mouseup(f.event(control));
      f.flush();
      expect(f.bar.getIsVisible()).toBe(true); // 9d986a2 checks Range endpoints, not the event target.
      const editableRange = f.doc.createRange();
      editableRange.selectNodeContents(control);
      f.setRange(editableRange);
      f.handlers.mouseup(f.event(f.span));
      f.flush();
      expect(f.bar.getIsVisible()).toBe(false);
    }
    expect(f.counts.composed).toBe(0);
  });

  test("ordinary selectionchange only hides empty text and keeps non-empty collapsed or editable selections", async () => {
    const f = await ordinaryFixture();
    f.handlers.mouseup(f.event());
    f.flush();
    f.selection.isCollapsed = true;
    f.handlers.selectionchange({});
    expect(f.bar.getIsVisible()).toBe(true);
    const editable = f.doc.createElement("textarea");
    editable.textContent = "仍有选中文字";
    f.doc.body.appendChild(editable);
    const range = f.doc.createRange();
    range.selectNodeContents(editable);
    f.setRange(range);
    f.handlers.selectionchange({});
    expect(f.bar.getIsVisible()).toBe(true);
    f.selection.toString = () => " \n ";
    f.handlers.selectionchange({});
    expect(f.bar.getIsVisible()).toBe(false);
    expect(f.counts.composed).toBe(0);
  });

  test("ordinary mousedown preserves pending mouseup timers and repeated mouseups each keep their callback", async () => {
    const f = await ordinaryFixture();
    let shown = 0;
    const show = f.bar.show.bind(f.bar);
    f.bar.show = (...args) => { shown += 1; show(...args); };
    f.handlers.mouseup(f.event());
    f.handlers.mousedown(f.event(f.doc.body));
    f.handlers.mouseup(f.event());
    expect(f.timers.size).toBe(2);
    f.flush();
    expect(shown).toBe(2);
    expect(f.counts.composed).toBe(0);
  });

  test("ordinary paragraph context and Alt mouseup preserve native guards, metadata and four-argument dispatch", async () => {
    const f = await ordinaryFixture();
    const context = {
      selectedText: "对齐颗粒度", paragraph: "前文：对齐颗粒度，后文。", wordOffset: 3,
      source: { title: "旧路径基线", url: "https://example.com/legacy" },
    };
    expect(extractSelectionContext(f.doc, f.win, "对齐颗粒度")).toEqual(context);
    const dispatchedArguments: any[][] = [];
    const translate = f.bar.triggerInstantAltTranslation.bind(f.bar);
    f.bar.triggerInstantAltTranslation = (...args) => { dispatchedArguments.push(args); return translate(...args); };
    f.handlers.mouseup(f.event(f.span, { altKey: true }));
    f.flush();
    expect(dispatchedArguments[0]).toHaveLength(4);
    expect(dispatchedArguments[0][1]).toEqual({ left: 450, top: 220 });
    expect(f.popupCalls).toEqual([["对齐颗粒度", context]]);
    expect(f.bar.getIsVisible()).toBe(false);
    f.selection.rangeCount = 2;
    expect(extractSelectionContext(f.doc, f.win)).toBeUndefined();
    f.selection.rangeCount = 1;
    f.selection.isCollapsed = true;
    expect(extractSelectionContext(f.doc, f.win)).toBeUndefined();
    expect(f.counts.composed).toBe(0);
  });

  test("ordinary public exclusion and context keep the original parent and semantic-block rules", async () => {
    const f = await ordinaryFixture();
    const plainEditableAttribute = {
      nodeType: 1, tagName: "DIV", isContentEditable: false,
      parentElement: null, parentNode: null,
      getAttribute: (name: string) => name === "contenteditable" ? "plaintext-only" : null,
    };
    expect(isEditableElement(plainEditableAttribute)).toBe(false);
    const div = f.doc.createElement("div");
    div.textContent = "对齐颗粒度";
    f.doc.body.appendChild(div);
    const range = f.doc.createRange();
    range.selectNodeContents(div);
    f.setRange(range);
    expect(extractSelectionContext(f.doc, f.win)).toBeUndefined(); // Ordinary div has no semantic paragraph fallback.
    div.setAttribute("hidden", "");
    expect(isUnsafeOrHidden(div, f.win)).toBe(true);
    div.removeAttribute("hidden");
    div.setAttribute("data-translator-element", "true");
    expect(isInsideTranslatorElement(div)).toBe(true);
    expect(f.counts.composed).toBe(0);
  });

  test("translator-owned shadow paths stay inside the toolbar and never contaminate a following ordinary selection", async () => {
    const f = await ordinaryFixture();
    f.handlers.mouseup(f.event());
    f.flush();
    const bar = f.bar.getContainer()!;
    const ownHost = f.doc.createElement("translator-own-component");
    bar.appendChild(ownHost);
    const ownRoot = ownHost.attachShadow({ mode: "open" });
    const button = f.doc.createElement("button");
    ownRoot.appendChild(button);
    const ownEvent = f.event(f.doc.body, { composedPath: () => [button, ownRoot, ownHost, bar, f.doc.body, f.doc, f.win] });
    f.handlers.mousedown(ownEvent);
    f.handlers.mouseup(ownEvent);
    expect(f.bar.getIsVisible()).toBe(true);
    expect(f.timers.size).toBe(0);
    // No intervening mousedown: an own-toolbar shadow path must not leave roots for this selection.
    f.handlers.mouseup(f.event());
    f.flush();
    expect(f.bar.getSelectedText()).toBe("对齐颗粒度");
    expect(f.counts.composed).toBe(0);
  });

  test("only reuses previous shadow roots for a real host-boundary redirect, then restores ordinary keyboard selectionchange", async () => {
    const f = await ordinaryFixture();
    const root = f.unrelatedHost.shadowRoot!;
    const shadowText = root.querySelector("p")!.firstChild!;
    const shadowRange = f.doc.createRange();
    shadowRange.selectNodeContents(root.querySelector("p")!);
    const createRange = f.doc.createRange.bind(f.doc);
    f.doc.createRange = () => {
      const range = createRange();
      range.getBoundingClientRect = () => ({ top: 200, bottom: 220, left: 400, right: 500, width: 100, height: 20 } as DOMRect);
      return range;
    };
    f.selection.getComposedRanges = () => { f.counts.composed += 1; return [shadowRange]; };
    f.setRange(shadowRange);
    f.selection.toString = () => "与当前选区无关的文字";
    const path = () => [shadowText, root, f.unrelatedHost, f.doc.body, f.doc, f.win];
    f.handlers.mousedown(f.event(shadowText, { composedPath: path }));
    f.handlers.mouseup(f.event(shadowText, { composedPath: path }));
    f.flush();
    expect(f.bar.getIsVisible()).toBe(true);
    expect(f.counts.composed).toBeGreaterThan(0);

    // Chrome can redirect a live shadow selection to the host's boundary in its parent.
    f.selection.isCollapsed = true;
    f.selection.anchorNode = f.doc.body;
    f.selection.focusNode = f.doc.body;
    f.selection.anchorOffset = [...f.doc.body.childNodes].indexOf(f.unrelatedHost);
    f.selection.focusOffset = f.selection.anchorOffset;
    f.counts.composed = 0;
    f.handlers.selectionchange({});
    expect(f.counts.composed).toBe(1);
    expect(f.bar.getIsVisible()).toBe(true);

    // A keyboard/programmatic cursor in a normal paragraph has no shadow signal, even without mousedown.
    f.setRange(f.nativeRange);
    f.selection.toString = () => "";
    f.counts.composed = 0;
    f.handlers.selectionchange({});
    expect(f.bar.getIsVisible()).toBe(false);
    expect(f.counts.composed).toBe(0);
    f.selection.isCollapsed = false;
    f.selection.toString = () => "对齐颗粒度";
    f.handlers.mouseup(f.event());
    f.flush();
    expect(f.bar.getSelectedText()).toBe("对齐颗粒度");
    expect(f.counts.composed).toBe(0);
  });
});
