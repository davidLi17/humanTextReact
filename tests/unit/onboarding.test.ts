import { afterEach, expect, test } from "bun:test";
import { canShowOnboarding, dismissOnboarding, hasOnboardingUsage, markOnboardingSeen, ONBOARDING_KEYS, watchOnboardingCompletion } from "../../entrypoints/shared/onboarding";
import { createOnboardingStorage } from "../helpers/onboardingStorage";
import { preserveGlobals, setTestGlobal } from "../helpers/testEnvironment.js";

const restore = preserveGlobals("browser", "chrome");
afterEach(restore);

function setup(initial: Record<string, unknown> = {}) {
  const fixture = createOnboardingStorage(initial);
  setTestGlobal("browser", fixture.browser);
  setTestGlobal("chrome", undefined);
  return fixture;
}

test("fresh installs and auto-created empty sessions remain eligible", async () => {
  setup({ sidepanel_chat_sessions: [{ id: "empty", messages: [] }] });
  expect(await canShowOnboarding("example")).toBe(true);
  expect(await canShowOnboarding("selection")).toBe(true);
  expect(hasOnboardingUsage({ translationHistory: [], jargon_vault_items: [] })).toBe(false);
});

test.each([
  ["translationHistory", [{ original: "黑话", translated: "人话" }]],
  ["sidepanel_chat_sessions", [{ messages: [{ role: "user", content: "问题" }] }]],
  ["jargon_vault_items", [{ term: "黑话", explanation: "人话" }]],
] as const)("%s suppresses upgrade tips permanently, including after deleting usage", async (key, value) => {
  const { stored } = setup({ [key]: value });
  expect(await canShowOnboarding("example")).toBe(false);
  expect(stored[ONBOARDING_KEYS.completed]).toBe(true);
  delete stored[key];
  expect(await canShowOnboarding("selection")).toBe(false);
  expect(await canShowOnboarding("setup")).toBe(false);
});

test("viewed steps persist independently across concurrent views", async () => {
  setup();
  await Promise.all([markOnboardingSeen("example"), markOnboardingSeen("setup")]);
  expect(await canShowOnboarding("example")).toBe(false);
  expect(await canShowOnboarding("setup")).toBe(false);
  expect(await canShowOnboarding("selection")).toBe(true);
  await dismissOnboarding();
  expect(await canShowOnboarding("selection")).toBe(false);
});

test("background usage watcher completes onboarding without an open guide and releases its listener", async () => {
  const { browser, stored, listeners } = setup();
  let completions = 0;
  const stop = watchOnboardingCompletion(() => { completions++; });
  listeners.forEach(listener => listener({ translationHistory: { newValue: [{}] } }, "sync"));
  expect(completions).toBe(0);
  await browser.storage.local.set({ sidepanel_chat_sessions: [{ messages: [] }] });
  expect(completions).toBe(0);
  await browser.storage.local.set({ translationHistory: [{ translated: "人话" }] });
  expect(stored[ONBOARDING_KEYS.completed]).toBe(true);
  stop();
  expect(listeners.size).toBe(0);
});

test("unreadable storage does not flash new-user tips", async () => {
  const { browser } = setup();
  browser.storage.local.get = async () => { throw new Error("unavailable"); };
  expect(await canShowOnboarding("example")).toBe(false);
});
