import { afterEach, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { SelectionActionBar } from "../../entrypoints/content/selectionActionBar";
import { PopupManager } from "../../entrypoints/content/popupManager";
import { readSelectionSnapshot } from "../../entrypoints/content/selectionSnapshot";
import { DEFAULT_SELECTION_PRESETS, normalizeSelectionPresets } from "../../entrypoints/shared/selectionPresets";
import { SettingsUtils } from "../../entrypoints/shared/settingsUtils";
import { buildBackup, restoreBackup, validateBackup } from "../../entrypoints/shared/dataBackup";
import { createMemoryBrowserStorage, preserveGlobals, setTestGlobal } from "../helpers/testEnvironment.js";

const restoreGlobals = preserveGlobals("window", "document", "navigator", "browser");
const fixtures: Array<{ page: Window; bar: SelectionActionBar; popup: PopupManager }> = [];
const flush = () => new Promise(resolve => setTimeout(resolve, 0));
afterEach(async () => {
  for (const fixture of fixtures.splice(0)) {
    fixture.bar.destroy();
    fixture.popup.destroy();
    await fixture.page.happyDOM.close();
  }
  restoreGlobals();
});

async function setup(settings: Record<string, unknown> = {}) {
  const page = new Window({ url: "https://example.com/comments" });
  setTestGlobal("window", page);
  setTestGlobal("document", page.document);
  setTestGlobal("navigator", page.navigator);
  const memory = createMemoryBrowserStorage({ local: { settings: { contextualSelectionEnabled: true, ...settings } } }) as any;
  const messages: any[] = [];
  const listeners = new Set<Function>();
  let rejected = false;
  const browser = {
    ...memory.browser,
    runtime: { sendMessage: async (message: any) => {
      messages.push(message);
      return rejected && message.action === "translate" ? { success: false, error: "API Key 未配置" } : { success: true };
    } },
    storage: { ...memory.browser.storage, onChanged: {
      addListener: (listener: Function) => listeners.add(listener),
      removeListener: (listener: Function) => listeners.delete(listener),
    } },
  };
  setTestGlobal("browser", browser);
  const popup = new PopupManager();
  const bar = new SelectionActionBar(popup);
  fixtures.push({ page, bar, popup });
  bar.init(page.document as any, page as any);
  await flush();
  return { page, bar, popup, messages, memory, listeners, reject: () => { rejected = true; } };
}

const rect = { top: 100, bottom: 120, left: 100, right: 160, width: 60, height: 20 };
const show = (fixture: Awaited<ReturnType<typeof setup>>, snapshot?: any) => {
  fixture.bar.show("对齐颗粒度", rect, fixture.page as any, fixture.page.document as any, snapshot);
  return fixture.bar.getContainer()!;
};

test("legacy settings gain defaults; explicit deletion stays deleted; backups round-trip order and prompts", async () => {
  const { memory } = await setup();
  expect((await SettingsUtils.getSettings()).selectionPresets).toEqual(DEFAULT_SELECTION_PRESETS);
  const presets = [{ id: "custom", name: "我的例子", prompt: "用买菜举例" }, ...DEFAULT_SELECTION_PRESETS.slice().reverse()];
  await SettingsUtils.setSettings({ selectionPresets: presets });
  const backup = JSON.parse(JSON.stringify(await buildBackup()));
  expect(backup.data.settings.selectionPresets).toEqual(presets);
  expect(validateBackup(backup).valid).toBe(true);
  await SettingsUtils.setSettings({ selectionPresets: [] });
  expect((await SettingsUtils.getSettings()).selectionPresets).toEqual([]);
  expect((await restoreBackup(backup)).failed).toEqual([]);
  expect((await SettingsUtils.getSettings()).selectionPresets).toEqual(presets);
  expect((memory.stores.local.settings as any).selectionPresets).toEqual(presets);
  const defaults = normalizeSelectionPresets(undefined);
  defaults[0].name = "changed";
  expect(DEFAULT_SELECTION_PRESETS[0].name).toBe("举个例子");
  expect(normalizeSelectionPresets([null, { name: 1, prompt: "bad" }])).toEqual([]);
});

test.each(DEFAULT_SELECTION_PRESETS)("$name sends the selected text directly to the popup with its preset", async preset => {
  const fixture = await setup({ prismModeEnabled: true });
  const toolbar = show(fixture);
  expect([...toolbar.querySelectorAll(".translator-preset-actions > .translator-preset-btn")].map(button => button.textContent)).toEqual(["举个例子", "说人话"]);
  const menu = toolbar.querySelector<HTMLElement>(".translator-presets-menu")!;
  expect(menu.style.display).toBe("none");
  if (["compare", "why"].includes(preset.id)) {
    toolbar.querySelector<HTMLButtonElement>(".translator-presets-more")!.click();
    expect(menu.style.display).toBe("flex");
  }
  toolbar.querySelector<HTMLButtonElement>(`[aria-label="${preset.name}"]`)!.click();
  await flush();
  expect(fixture.messages.filter(message => message.action === "translate")).toHaveLength(1);
  expect(fixture.messages.find(message => message.action === "translate")).toMatchObject({
    text: "对齐颗粒度", promptTemplate: preset.prompt, bypassJargonVault: true, prismMode: false,
  });
  expect(fixture.messages.some(message => message.action === "openSidepanel")).toBe(false);
  const popup = fixture.page.document.querySelector(".translator-popup")!;
  expect(popup).toBeTruthy();
  fixture.popup.updateTranslation({ action: "updateContentTranslation", requestId: fixture.messages.find(message => message.action === "translate").requestId, content: "生活中的例子", done: true });
  expect(popup.textContent).toContain("生活中的例子");
  expect(fixture.bar.getIsVisible()).toBe(false);
  expect(menu.style.display).toBe("none");
});

test("nested Shadow DOM keeps the original selection and paragraph through menu focus and retry", async () => {
  const fixture = await setup();
  const doc = fixture.page.document;
  const roots = new Set<ShadowRoot>();
  let parent: any = doc.body;
  for (const tag of ["bili-comments", "bili-comment-thread-renderer", "bili-rich-text"]) {
    const host = doc.createElement(tag);
    parent.appendChild(host);
    parent = host.attachShadow({ mode: "open" });
    roots.add(parent);
  }
  parent.innerHTML = "<p>前文：<span>对齐颗粒度</span>，这是评论上下文。</p>";
  const node = parent.querySelector("span").firstChild;
  Object.defineProperty(fixture.page, "getSelection", { value: () => ({
    isCollapsed: true, rangeCount: 0, toString: () => "对齐颗粒度",
    getComposedRanges: () => [{ startContainer: node, startOffset: 0, endContainer: node, endOffset: 5 }],
  }) });
  const snapshot = readSelectionSnapshot(doc as any, fixture.page as any, roots)!;
  const toolbar = show(fixture, snapshot);
  const more = toolbar.querySelector<HTMLButtonElement>(".translator-presets-more")!;
  more.click();
  doc.dispatchEvent(new fixture.page.Event("selectionchange"));
  expect(fixture.bar.getIsVisible()).toBe(true);
  toolbar.querySelector<HTMLElement>(".translator-presets-menu")!.dispatchEvent(new fixture.page.KeyboardEvent("keydown", { key: "Escape", bubbles: true }) as any);
  expect(more.getAttribute("aria-expanded")).toBe("false");
  more.click();
  fixture.reject();
  toolbar.querySelector<HTMLButtonElement>('[aria-label="为什么"]')!.click();
  await flush();
  const initial = fixture.messages.find(message => message.action === "translate");
  expect(initial.selectionContext).toMatchObject({ selectedText: "对齐颗粒度", paragraph: "前文：对齐颗粒度，这是评论上下文。" });
  expect(fixture.page.document.querySelector(".translator-popup")!.textContent).toContain("API Key 未配置");
  (fixture.page.document.querySelector(".translator-retry-btn") as any).click();
  await flush();
  const retry = fixture.messages.filter(message => message.action === "translate").at(-1);
  expect(retry.requestId).not.toBe(initial.requestId);
  expect(retry.promptTemplate).toBe(DEFAULT_SELECTION_PRESETS[3].prompt);
  expect(retry.selectionContext).toEqual(initial.selectionContext);
  expect(retry.bypassJargonVault).toBe(true);
});

test("custom order updates live, plain translation stays plain, and empty presets remove More", async () => {
  const fixture = await setup();
  await SettingsUtils.setSettings({ selectionPresets: DEFAULT_SELECTION_PRESETS.slice().reverse() });
  for (const listener of fixture.listeners) listener({ settings: { newValue: fixture.memory.stores.local.settings } }, "local");
  await flush();
  const toolbar = show(fixture);
  expect([...toolbar.querySelectorAll(".translator-preset-actions > .translator-preset-btn")].map(button => button.textContent)).toEqual(["为什么", "有啥区别"]);
  toolbar.querySelector<HTMLButtonElement>(".translator-action-btn-popup")!.click();
  await flush();
  const plain = fixture.messages.find(message => message.action === "translate");
  expect(plain.promptTemplate).toBeUndefined();
  expect(plain.bypassJargonVault).toBeUndefined();
  await SettingsUtils.setSettings({ selectionPresets: [] });
  for (const listener of fixture.listeners) listener({ settings: { newValue: fixture.memory.stores.local.settings } }, "local");
  await flush();
  expect(show(fixture).querySelector(".translator-presets-more")).toBeNull();
});
