import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test } from "bun:test";
import FirstUseGuide, { ONBOARDING_EXAMPLE, ONBOARDING_EXPLANATION } from "../../entrypoints/shared/FirstUseGuide";
import { dismissOnboarding, ONBOARDING_KEYS } from "../../entrypoints/shared/onboarding";
import { SelectionActionBar } from "../../entrypoints/content/selectionActionBar";
import { createOnboardingStorage } from "../helpers/onboardingStorage";
import { preserveGlobals, setTestGlobal } from "../helpers/testEnvironment.js";

const restore = preserveGlobals("browser", "chrome");
afterEach(() => { cleanup(); document.body.innerHTML = ""; restore(); });

function setup(initial: Record<string, unknown> = {}) {
  const fixture = createOnboardingStorage(initial);
  setTestGlobal("browser", fixture.browser);
  setTestGlobal("chrome", undefined);
  return fixture;
}

test("first visit offers selectable jargon, an offline explanation and an actionable settings button", async () => {
  const { stored } = setup();
  let settingsOpened = 0;
  const first = render(<FirstUseGuide onOpenSettings={() => { settingsOpened++; }} />);
  const example = await screen.findByText(ONBOARDING_EXAMPLE);
  const range = document.createRange();
  range.selectNodeContents(example);
  window.getSelection()?.removeAllRanges();
  window.getSelection()?.addRange(range);
  expect(window.getSelection()?.toString()).toBe(ONBOARDING_EXAMPLE);
  fireEvent.mouseUp(example);
  const translate = screen.getByRole("button", { name: "浮窗翻译" });
  expect(document.activeElement).toBe(translate);
  fireEvent.click(translate);
  expect(screen.getByRole("status").textContent).toContain(ONBOARDING_EXPLANATION);
  fireEvent.click(screen.getByRole("button", { name: /先去设置填写密钥/ }));
  expect(settingsOpened).toBe(1);
  expect(stored.translationHistory).toBeUndefined();
  expect(stored.popupDraft).toBeUndefined();
  expect(stored[ONBOARDING_KEYS.example]).toBe(true);
  first.unmount();
  render(<FirstUseGuide onOpenSettings={() => {}} />);
  await act(async () => {});
  expect(screen.queryByText(ONBOARDING_EXAMPLE)).toBeNull();
});

test("returning users never see a guide, including during initial loading", async () => {
  setup({ translationHistory: [{ original: "旧记录", translated: "译文" }] });
  render(<FirstUseGuide onOpenSettings={() => {}} />);
  expect(screen.queryByText(ONBOARDING_EXAMPLE)).toBeNull();
  await act(async () => {});
  expect(screen.queryByText(ONBOARDING_EXAMPLE)).toBeNull();
});

test("closing a guide persists the choice across other surfaces", async () => {
  const { stored } = setup();
  render(<FirstUseGuide onOpenSettings={() => {}} />);
  fireEvent.click(await screen.findByRole("button", { name: "关闭新手引导" }));
  expect(screen.queryByText(ONBOARDING_EXAMPLE)).toBeNull();
  expect(stored[ONBOARDING_KEYS.completed]).toBe(true);
});

test("real use in another surface dismisses a currently visible example", async () => {
  const { browser, stored } = setup();
  render(<FirstUseGuide onOpenSettings={() => {}} />);
  await screen.findByText(ONBOARDING_EXAMPLE);
  await act(() => browser.storage.local.set({ sidepanel_chat_sessions: [{ messages: [{ role: "user", content: "问题" }] }] }));
  expect(screen.queryByText(ONBOARDING_EXAMPLE)).toBeNull();
  expect(stored[ONBOARDING_KEYS.completed]).toBe(true);
});

const rect = { top: 200, bottom: 220, left: 100, right: 300, width: 200, height: 20 };
test("first real selection explains where to click, can be closed and does not return", async () => {
  const { stored } = setup();
  const bar = new SelectionActionBar();
  try {
    bar.show("对齐颗粒度", rect, window, document);
    await waitFor(() => expect(document.querySelector(".translator-onboarding-hint")?.textContent).toContain("解释就在选区旁"));
    expect(stored[ONBOARDING_KEYS.selection]).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "关闭新手引导" }));
    expect(document.querySelector(".translator-onboarding-hint")).toBeNull();
    expect(stored[ONBOARDING_KEYS.completed]).toBe(true);
    expect(bar.getIsVisible()).toBe(true);
    bar.hide();
    bar.show("形成增长飞轮", rect, window, document);
    await act(async () => {});
    expect(document.querySelector(".translator-onboarding-hint")).toBeNull();
  } finally { bar.destroy(); }
});

test("a viewed selection hint is absent on the next selection without closing onboarding", async () => {
  setup();
  const bar = new SelectionActionBar();
  try {
    bar.show("对齐颗粒度", rect, window, document);
    await waitFor(() => expect(document.querySelector(".translator-onboarding-hint")).toBeTruthy());
    bar.hide();
    bar.show("形成增长飞轮", rect, window, document);
    await act(async () => {});
    expect(document.querySelector(".translator-onboarding-hint")).toBeNull();
    expect(bar.getIsVisible()).toBe(true);
  } finally { bar.destroy(); }
});

test("a selection hidden before eligibility resolves cannot leave a detached hint", async () => {
  setup();
  const bar = new SelectionActionBar();
  bar.show("对齐颗粒度", rect, window, document);
  bar.hide();
  await act(async () => {});
  expect(document.querySelector(".translator-onboarding-hint")).toBeNull();
  bar.destroy();
});

test("closing onboarding elsewhere cancels a pending selection hint", async () => {
  const { browser } = setup();
  const originalGet = browser.storage.local.get;
  let release: () => void = () => {};
  browser.storage.local.get = async keys => Array.isArray(keys) && keys.includes(ONBOARDING_KEYS.completed)
    ? new Promise(resolveRead => { release = () => resolveRead({}); })
    : originalGet(keys);
  const bar = new SelectionActionBar();
  try {
    bar.init(document, window);
    bar.show("对齐颗粒度", rect, window, document);
    await dismissOnboarding();
    release();
    await act(async () => {});
    expect(document.querySelector(".translator-onboarding-hint")).toBeNull();
  } finally { bar.destroy(); }
});
