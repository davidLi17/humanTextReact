import { test as base, chromium, expect, type BrowserContext, type Page } from "@playwright/test";
import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";

interface Harness {
  context: BrowserContext;
  control: Page;
  url: string;
  extensionUrl: string;
  requests: string[];
}

const test = base.extend<{ onboarding: Harness }>({
  onboarding: async ({}, use) => {
    const requests: string[] = [];
    const server = createServer(async (req, res) => {
      if (req.method === "OPTIONS") {
        res.writeHead(204, { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "Authorization, Content-Type", "Access-Control-Allow-Methods": "POST, OPTIONS" });
        res.end();
      } else if (req.method === "POST") {
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(Buffer.from(chunk));
        requests.push(Buffer.concat(chunks).toString());
        res.writeHead(200, { "Access-Control-Allow-Origin": "*", "Content-Type": "text/event-stream" });
        res.end(`data: ${JSON.stringify({ choices: [{ delta: { content: "先统一做事的细节，再让增长持续起来。" } }] })}\n\ndata: [DONE]\n\n`);
      } else {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end('<!doctype html><meta charset="utf-8"><style>body{margin:100px;font:20px/2 sans-serif}</style><h1>产品周会</h1><p>本周需要<span id="jargon">对齐颗粒度，形成增长飞轮</span>，让协作更顺畅。</p>');
      }
    });
    await new Promise<void>(resolveListen => server.listen(0, "127.0.0.1", resolveListen));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing local fixture port");
    const url = `http://127.0.0.1:${address.port}`;
    const extensionPath = resolve(".output/chrome-mv3");
    const profile = await mkdtemp(join(tmpdir(), "humantext-onboarding-test-"));
    let context: BrowserContext | undefined;
    try {
      context = await chromium.launchPersistentContext(profile, {
        channel: "chromium", headless: true,
        ignoreDefaultArgs: ["--disable-extensions"],
        args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`, "--no-first-run", "--disable-background-networking"],
      });
      await context.route(/^https?:/, route => new URL(route.request().url()).hostname === "127.0.0.1" ? route.continue() : route.abort());
      const worker = context.serviceWorkers()[0] || await context.waitForEvent("serviceworker");
      const extensionUrl = `chrome-extension://${new URL(worker.url()).hostname}`;
      const control = await context.newPage();
      await control.goto(`${extensionUrl}/options.html`);
      await use({ context, control, url, extensionUrl, requests });
    } finally {
      await context?.close();
      await new Promise<void>(resolveClose => server.close(() => resolveClose()));
      // Delete only the disposable profile this fixture created in the OS temp directory.
      if (!resolve(profile).startsWith(`${resolve(tmpdir())}${sep}humantext-onboarding-test-`)) throw new Error("Unexpected test profile path");
      await rm(profile, { recursive: true, force: true });
    }
  },
});

async function popup(harness: Harness) {
  const page = await harness.context.newPage();
  await page.setViewportSize({ width: 600, height: 600 });
  await page.goto(`${harness.extensionUrl}/popup.html`);
  return page;
}

async function dragSelect(page: Page, selector: string) {
  const box = await page.locator(selector).boundingBox();
  if (!box) throw new Error("No selectable text");
  await page.mouse.move(box.x + 1, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width - 1, box.y + box.height / 2, { steps: 12 });
  await page.mouse.up();
}

test("fresh popup supports real drag selection and a local demo, then skips the viewed example", async ({ onboarding: h }, testInfo) => {
  const page = await popup(h);
  await expect(page.getByRole("region", { name: "试试划词翻译" })).toBeVisible();
  await dragSelect(page, ".first-use-example");
  expect(await page.evaluate(() => window.getSelection()?.toString())).toContain("颗粒度");
  await page.getByRole("button", { name: "浮窗翻译", exact: true }).click();
  await expect(page.getByRole("status")).toContainText("先统一做事的细节");
  expect(h.requests).toEqual([]);
  await page.screenshot({ path: testInfo.outputPath("example-result.png"), animations: "disabled" });
  const stored = await h.control.evaluate(() => (globalThis as any).chrome.storage.local.get(["translationHistory", "popupDraft"]));
  expect(stored.translationHistory).toBeUndefined();
  expect(stored.popupDraft?.sourceText || "").toBe("");
  await page.close();
  const second = await popup(h);
  await expect(second.getByRole("button", { name: "历史记录", exact: true })).toBeVisible();
  await expect(second.getByRole("region", { name: "试试划词翻译" })).toHaveCount(0);
  await second.getByRole("button", { name: "历史记录", exact: true }).click();
  await expect(second.getByText("划一段看不懂的话，翻译结果会保存在这里。")).toBeVisible();
});

test("first web selection shows a one-time hint, a real translation appears beside it, and use suppresses every guide", async ({ onboarding: h }, testInfo) => {
  const article = await h.context.newPage();
  await article.goto(h.url);
  await dragSelect(article, "#jargon");
  await expect(article.locator(".translator-onboarding-hint")).toContainText("人话解释就在选区旁");
  await article.mouse.click(30, 30);
  await dragSelect(article, "#jargon");
  await expect(article.locator(".translator-action-bar")).toBeVisible();
  await expect(article.locator(".translator-onboarding-hint")).toHaveCount(0);
  await h.control.evaluate(async baseUrl => {
    await (globalThis as any).chrome.storage.local.set({ settings: { apiKey: "onboarding-fixture-only", baseUrl: `${baseUrl}/v1/chat/completions`, model: "fixture", logLevel: "off" } });
  }, h.url);
  await article.getByRole("button", { name: "浮窗翻译", exact: true }).click();
  await expect(article.locator(".translator-translated-text")).toContainText("先统一做事的细节");
  await article.screenshot({ path: testInfo.outputPath("real-selection-result.png"), animations: "disabled" });
  await expect.poll(() => h.requests.length).toBe(1);
  await expect.poll(async () => h.control.evaluate(async () => (await (globalThis as any).chrome.storage.local.get("onboarding_completed_v1")).onboarding_completed_v1)).toBe(true);
  await h.control.evaluate(async () => {
    await (globalThis as any).chrome.storage.local.remove(["settings", "translationHistory"]);
  });
  await h.control.reload();
  await expect(h.control.getByLabel("API Key *", { exact: true })).toBeVisible();
  await expect(h.control.getByRole("region", { name: "第一次使用" })).toHaveCount(0);
  const next = await popup(h);
  await expect(next.getByRole("button", { name: "历史记录", exact: true })).toBeVisible();
  await expect(next.getByRole("region", { name: "试试划词翻译" })).toHaveCount(0);
});

test("first sidepanel offers the same example and closing it also disables tips on web pages and settings", async ({ onboarding: h }, testInfo) => {
  const panel = await h.context.newPage();
  await panel.setViewportSize({ width: 440, height: 900 });
  await panel.goto(`${h.extensionUrl}/sidepanel.html`);
  await expect(panel.getByRole("region", { name: "试试划词翻译" })).toBeVisible();
  await expect.poll(() => panel.locator(".chat-content").evaluate(element => element.scrollTop)).toBe(0);
  const titleBox = await panel.getByRole("heading", { name: "人话翻译与长文通读" }).boundingBox();
  const contentBox = await panel.locator(".chat-content").boundingBox();
  expect(titleBox!.y).toBeGreaterThanOrEqual(contentBox!.y);
  await panel.screenshot({ path: testInfo.outputPath("first-sidepanel.png"), animations: "disabled" });
  await panel.getByRole("button", { name: "关闭新手引导" }).click();
  await expect(panel.getByRole("region", { name: "试试划词翻译" })).toHaveCount(0);
  const article = await h.context.newPage();
  await article.goto(h.url);
  await dragSelect(article, "#jargon");
  await expect(article.locator(".translator-action-bar")).toBeVisible();
  await expect(article.locator(".translator-onboarding-hint")).toHaveCount(0);
  await h.control.reload();
  await expect(h.control.getByLabel("API Key *", { exact: true })).toBeVisible();
  await expect(h.control.getByRole("region", { name: "第一次使用" })).toHaveCount(0);
});

test("upgrading with existing history never flashes examples or selection hints", async ({ onboarding: h }) => {
  await h.control.evaluate(async () => (globalThis as any).chrome.storage.local.set({ translationHistory: [{ original: "已有黑话", translated: "已有译文", timestamp: 1 }] }));
  const page = await popup(h);
  await expect(page.getByRole("button", { name: "历史记录", exact: true })).toBeVisible();
  await expect(page.getByRole("region", { name: "试试划词翻译" })).toHaveCount(0);
  const article = await h.context.newPage();
  await article.goto(h.url);
  await dragSelect(article, "#jargon");
  await expect(article.locator(".translator-action-bar")).toBeVisible();
  await expect(article.locator(".translator-onboarding-hint")).toHaveCount(0);
});
