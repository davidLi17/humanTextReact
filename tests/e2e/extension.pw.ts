import { expect, test as base, chromium, type BrowserContext } from "@playwright/test";
import { access, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { ChatSession } from "../../entrypoints/shared/chatTypes";

interface RecordedModelRequest {
  authorization?: string;
  body: any;
}

interface LocalFixtureServer {
  baseUrl: string;
  modelRequests: RecordedModelRequest[];
  genUiControl: { delayMs: number; finish: "normal" | "truncated" | "interrupted"; omitLeafChildren?: boolean; toolOnly?: boolean; invalidChart?: boolean };
  createGenUiPreviewGate(): { reached: Promise<void>; release(): void };
  close(): Promise<void>;
}

interface ExtensionHarness {
  context: BrowserContext;
  extensionId: string;
  server: LocalFixtureServer;
  unexpectedExternalRequests: string[];
}

const SELECTED_TEXT = "对齐颗粒度并形成增长飞轮";
const CONTEXTUAL_PARAGRAPH = `项目讨论时，${SELECTED_TEXT}，这样可以避免协作双方对目标理解不一致。`;
const GENUI_INTRO = "我先用目录结构和步骤卡片说明这个关系。";
const GENUI_FALLBACK = "项目由 src 目录组织，按钮组件位于 src/components/Button.tsx。此示例帮助理解目录与文件的父子关系。";
const GENUI_AUTO_QUESTION = "请用交互方式讲解 src/components/Button.tsx 的目录关系。";
const GENUI_FOLLOW_UP_QUESTION = "继续解释为什么 Button.tsx 适合放在 components。";
const GENUI_FIXTURE = {
  version: 1,
  spec: {
    root: "card",
    elements: {
      card: { type: "Card", props: { title: "目录结构讲解" }, children: ["tree", "chart", "steps"] },
      tree: { type: "TreeInspector", props: { nodes: [
        { id: "src", label: "src", parentId: null, description: "项目源代码目录。" },
        { id: "components", label: "src/components", parentId: "src", description: "存放可复用组件。" },
        { id: "button", label: "src/components/Button.tsx", parentId: "components", description: "按钮组件，属于 components 目录。" },
      ] }, children: [] },
      chart: { type: "Chart", props: { type: "bar", title: "目录职责对比", xLabel: "目录", yLabel: "示例数", categories: ["src", "components", "Button.tsx"], series: [{ name: "示例数量", values: [3, 2, 1] }] }, children: [] },
      steps: { type: "StepViewer", props: { steps: [
        { id: "one", title: "先看目录", description: "查看 src 下的组织方式。" },
        { id: "two", title: "再看组件", description: "点击按钮组件查看父子关系。" },
      ] }, children: [] },
    },
  },
  fallbackText: GENUI_FALLBACK,
};
const VERNACULAR_EXPLANATION = "把合作细节统一好，再让增长持续循环起来。";

function longArticleHtml() {
  const paragraphs = Array.from({ length: 560 }, (_, index) =>
    `<p>第 ${index + 1} 段阶段三长文正文：围绕用户价值、交付节奏和反馈闭环展开，保留唯一段落序号以验证真实分段恢复和继续通读流程。${
      index === 559 ? "末段唯一标记：只应在用户选中末段后进入真实模型请求。" : ""
    }</p>`
  ).join("");
  return `<!doctype html>
    <html lang="zh-CN">
      <head><meta charset="utf-8"><title>阶段三长文</title></head>
      <body><article><h1>阶段三长文</h1>${paragraphs}</article></body>
    </html>`;
}

async function startFixtureServer(): Promise<LocalFixtureServer> {
  const modelRequests: RecordedModelRequest[] = [];
  const genUiControl: LocalFixtureServer["genUiControl"] = { delayMs: 0, finish: "normal" };
  let previewGate: { reached(): void; release: Promise<void> } | undefined;
  const server = createServer(async (request, response) => {
    const url = new URL(request.url || "/", "http://127.0.0.1");
    if (request.method === "OPTIONS") {
      response.writeHead(204, {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Headers": "Authorization, Content-Type",
        "Access-Control-Allow-Methods": "POST, OPTIONS",
      });
      response.end();
      return;
    }

    if (url.pathname === "/article") {
      response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      response.end(`<!doctype html>
        <html lang="zh-CN">
          <head>
            <meta charset="utf-8">
            <title>阶段三本地文章</title>
            <style>#selection { font-size: 20px; line-height: 1.8; }</style>
          </head>
          <body>
            <main>
              <h1>阶段三本地文章</h1>
              <p id="selection">项目讨论时，<span id="selection-text">${SELECTED_TEXT}</span>，这样可以避免协作双方对目标理解不一致。</p>
              <p>这是完全由本地测试服务提供的文章，不访问外部内容。</p>
            </main>
          </body>
        </html>`);
      return;
    }

    if (url.pathname === "/long-article") {
      response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      response.end(longArticleHtml());
      return;
    }

    if (url.pathname === "/shadow-comments") {
      response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      response.end(`<!doctype html><html lang="zh-CN"><meta charset="utf-8">
        <title>嵌套 Shadow DOM 评论选区</title>
        <style>body { margin: 48px; font: 20px/1.8 sans-serif; } bili-comments { display:block; margin-top:160px; }</style>
        <h1>评论选区回归夹具</h1><p>外部正文干扰标记不应进入评论段落。</p><bili-comments></bili-comments>
        <script>
          const comments = document.querySelector('bili-comments').attachShadow({mode:'open'});
          comments.innerHTML = '<bili-comment-thread-renderer></bili-comment-thread-renderer>';
          const thread = comments.querySelector('bili-comment-thread-renderer').attachShadow({mode:'open'});
          thread.innerHTML = '<bili-rich-text></bili-rich-text>';
          const rich = thread.querySelector('bili-rich-text').attachShadow({mode:'open'});
          rich.innerHTML = '<style>:host { display:block; padding:32px; border:1px solid #bbb; } p { margin:0 0 24px; } input,textarea { font:inherit; width:700px; display:block; }</style>' +
            '<p id="shadow-paragraph">项目讨论时，<span id="shadow-selection">${SELECTED_TEXT}</span>，这样可以避免协作双方对目标理解不一致。</p>' +
            '<input id="shadow-input" value="输入框内容不应触发操作条">' +
            '<textarea id="shadow-textarea">文本域内容不应触发操作条</textarea>' +
            '<p contenteditable="true" id="shadow-editable"><span id="shadow-editable-selection">可编辑区内容不应触发操作条</span></p>';
        </script></html>`);
      return;
    }

    if (url.pathname === "/v1/chat/completions" && request.method === "POST") {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      modelRequests.push({
        authorization: request.headers.authorization,
        body,
      });
      const shouldRenderGenUi = body.tools?.some(
        (tool: { function?: { name?: string } }) =>
          tool.function?.name === "render_interactive_explanation"
      ) && body.messages?.at(-1)?.content === GENUI_AUTO_QUESTION;
      if (shouldRenderGenUi) {
        const mode = { ...genUiControl };
        const fixture: any = structuredClone(GENUI_FIXTURE);
        if (mode.omitLeafChildren) for (const element of Object.values(fixture.spec.elements) as any[]) {
          if (element.type !== "Card") delete element.children;
        }
        if (mode.toolOnly) delete fixture.fallbackText;
        if (mode.invalidChart) fixture.spec.elements.chart.props.series[0].values.pop();
        const raw = JSON.stringify(fixture);
        const firstStepEnd = raw.indexOf('},{"id":"two"');
        if (firstStepEnd < 0) throw new Error("GenUI fixture 缺少第二个步骤");
        response.writeHead(200, {
          "Access-Control-Allow-Origin": "*",
          "Cache-Control": "no-cache",
          "Content-Type": "text/event-stream; charset=utf-8",
        });
        const contentDelta = (content: string) =>
          `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`;
        const toolDelta = (argumentsText: string, finish_reason: string | null = null) =>
          `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: "call-genui", type: "function", function: { name: "render_interactive_explanation", arguments: argumentsText } }] }, finish_reason }] })}\n\n`;
        if (!mode.toolOnly) response.write(contentDelta(GENUI_INTRO));
        response.write(toolDelta(raw.slice(0, firstStepEnd + 2)));
        const gate = previewGate;
        previewGate = undefined;
        if (gate) {
          gate.reached();
          await gate.release;
        } else if (mode.delayMs) {
          await new Promise(resolveDelay => setTimeout(resolveDelay, mode.delayMs));
        }
        response.write(toolDelta(raw.slice(firstStepEnd + 2), mode.finish === "normal" ? "tool_calls" : mode.finish === "truncated" ? "length" : null));
        response.end(mode.finish === "interrupted" ? "" : "data: [DONE]\n\n");
        return;
      }
      const serialized = JSON.stringify(body);
      const groundedSegmentIndex = Number(
        serialized.match(/【原文第 (\d+) 段｜/)?.[1] || 1
      );
      const content = body.messages?.[0]?.content?.includes("把用户明确提供的项目进度素材")
        ? "周五可演示 A，B 的联调安排待确认。"
        : serialized.includes("【对话主线回顾任务 v1】")
        ? serialized.includes("仅列出我需要跟进的两件事。")
          ? "这是按自定义提示词生成的回顾。"
          : [
            "## 对话主线",
            "让本周交付按时完成。",
            "",
            "## 对我最重要的信息",
            "责任边界需要明确。",
            "",
            "## 踩坑与经验",
            "今天确认验收时间并同步负责人。",
          ].join("\n")
        : serialized.includes("human-text-evidence:v1")
        ? [
            "围绕末段的交付信号优先推进验证。[依据:E1]",
            "",
            "<!-- human-text-evidence:v1",
            JSON.stringify({
              citations: [{
                id: "E1",
                segmentIndex: groundedSegmentIndex,
                quote: "末段唯一标记：只应在用户选中末段后进入真实模型请求。",
              }],
            }),
            "-->",
          ].join("\n")
        : serialized.includes("【续读进度】: 第 2 段")
        ? "本地长文第二段结果"
        : serialized.includes("阶段三长文")
        ? "本地长文首段结果"
        : [
            "### 🍼 直白人话版",
            `本地浮窗翻译结果：${VERNACULAR_EXPLANATION}`,
            "### 👔 向上汇报版",
            "统一协同颗粒度并构建增长闭环。",
            "### 🔪 犀利真相版",
            "先把责任边界说清楚，再谈增长。",
          ].join("\n");

      response.writeHead(200, {
        "Access-Control-Allow-Origin": "*",
        "Cache-Control": "no-cache",
        "Content-Type": "text/event-stream; charset=utf-8",
      });
      response.write(
        `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`
      );
      response.end("data: [DONE]\n\n");
      return;
    }

    response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    response.end("Not Found");
  });

  await new Promise<void>((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(0, "127.0.0.1", () => resolveListen());
  });
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("本地测试服务没有获得 TCP 端口");
  }

  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    modelRequests,
    genUiControl,
    createGenUiPreviewGate() {
      let reached!: () => void;
      let release!: () => void;
      const gate = {
        reached: new Promise<void>((resolveReached) => { reached = resolveReached; }),
        release: () => release(),
      };
      previewGate = {
        reached,
        release: new Promise<void>((resolveRelease) => { release = resolveRelease; }),
      };
      return gate;
    },
    close: () =>
      new Promise<void>((resolveClose, rejectClose) => {
        server.close((error) => (error ? rejectClose(error) : resolveClose()));
      }),
  };
}

async function configureExtension(
  harness: Pick<ExtensionHarness, "context" | "extensionId" | "server">
) {
  const page = await harness.context.newPage();
  await page.goto(`chrome-extension://${harness.extensionId}/options.html`);
  await page.evaluate(async (baseUrl) => {
    const chromeApi = (globalThis as any).chrome;
    await chromeApi.storage.local.clear();
    await chromeApi.storage.sync.clear();
    await chromeApi.storage.sync.set({
      settings: {
        apiKey: "fixture-only-key",
        baseUrl: `${baseUrl}/v1/chat/completions`,
        model: "fixture-model",
        temperature: 0,
        promptTemplate: "只返回本地测试内容",
        thinkingEnabled: false,
        showSelectionToolbar: true,
        logLevel: "off",
        theme: "light",
        fontScalePercent: 100,
      },
    });
    await chromeApi.storage.local.set({ fontScalePercent: 100 });
  }, harness.server.baseUrl);
  await page.close();
}

async function patchExtensionSettings(
  harness: Pick<ExtensionHarness, "context" | "extensionId">,
  patch: Record<string, unknown>
) {
  const page = await harness.context.newPage();
  await page.goto(`chrome-extension://${harness.extensionId}/options.html`);
  await page.evaluate(async (settingsPatch) => {
    const chromeApi = (globalThis as any).chrome;
    const stored = await chromeApi.storage.sync.get("settings");
    await chromeApi.storage.sync.set({
      settings: { ...stored.settings, ...settingsPatch },
    });
  }, patch);
  await page.close();
}

async function getLocalStorageValue<T>(
  harness: Pick<ExtensionHarness, "context" | "extensionId">,
  key: string
): Promise<T | undefined> {
  const page = await harness.context.newPage();
  await page.goto(`chrome-extension://${harness.extensionId}/options.html`);
  const value = await page.evaluate(async (storageKey) => {
    const chromeApi = (globalThis as any).chrome;
    const stored = await chromeApi.storage.local.get(storageKey);
    return stored[storageKey];
  }, key);
  await page.close();
  return value as T | undefined;
}

const test = base.extend<{ harness: ExtensionHarness }>({
  harness: async ({}, use, testInfo) => {
    const extensionPath = resolve(".output/chrome-mv3");
    await access(join(extensionPath, "manifest.json"));
    const userDataDir = await mkdtemp(join(tmpdir(), "humantext-e2e-"));
    const server = await startFixtureServer();
    let context: BrowserContext | undefined;
    let tracingStarted = false;

    try {
      context = await chromium.launchPersistentContext(userDataDir, {
        channel: "chromium",
        ignoreDefaultArgs: ["--disable-extensions"],
        ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH } : {}),
        headless: true,
        args: [
          `--disable-extensions-except=${extensionPath}`,
          `--load-extension=${extensionPath}`,
          // Enables CDP toolbar action automation only in this disposable test profile.
          "--enable-unsafe-extension-debugging",
          "--disable-background-networking",
          "--disable-component-update",
          "--no-first-run",
        ],
      });
      await context.tracing.start({ screenshots: true, snapshots: true, sources: true });
      tracingStarted = true;

      const unexpectedExternalRequests: string[] = [];
      await context.route("**/*", async (route) => {
        const url = new URL(route.request().url());
        if (
          (url.protocol === "http:" || url.protocol === "https:") &&
          url.hostname !== "127.0.0.1" &&
          url.hostname !== "localhost"
        ) {
          unexpectedExternalRequests.push(url.href);
          await route.abort("blockedbyclient");
          return;
        }
        await route.continue();
      });

      let serviceWorker = context.serviceWorkers()[0];
      if (!serviceWorker) serviceWorker = await context.waitForEvent("serviceworker");
      const extensionId = new URL(serviceWorker.url()).hostname;
      const harness = { context, extensionId, server, unexpectedExternalRequests };
      await configureExtension(harness);
      await use(harness);
    } finally {
      try {
        const failed = testInfo.status !== testInfo.expectedStatus;
        if (context && failed) {
          for (const [index, page] of context.pages().entries()) {
            const screenshotPath = testInfo.outputPath(
              `failure-page-${index + 1}.png`
            );
            try {
              await page.screenshot({ path: screenshotPath, fullPage: true });
              await testInfo.attach(`failure-page-${index + 1}`, {
                path: screenshotPath,
                contentType: "image/png",
              });
            } catch {
              // 页面可能已由测试关闭；继续保存其他页面和 Trace。
            }
          }
        }
        if (context && tracingStarted) {
          if (failed) {
            const tracePath = testInfo.outputPath("trace.zip");
            await context.tracing.stop({ path: tracePath });
            await testInfo.attach("trace", {
              path: tracePath,
              contentType: "application/zip",
            });
          } else {
            await context.tracing.stop();
          }
        }
      } finally {
        try {
          await context?.close();
        } finally {
          try {
            await server.close();
          } finally {
            await rm(userDataDir, { recursive: true, force: true });
          }
        }
      }
    }
  },
});

async function createVisibleRangeSelection(page: import("@playwright/test").Page) {
  await expect(page.locator("#translator-popup-style")).toHaveCount(1);
  await page.locator("#selection").evaluate((element) => {
    const range = document.createRange();
    range.selectNodeContents(document.querySelector("#selection-text") || element);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    window.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
  });
  await expect(page.locator(".translator-action-bar")).toBeVisible();
}

async function dragSelectText(page: import("@playwright/test").Page, selector: string) {
  const target = page.locator(selector);
  await target.scrollIntoViewIfNeeded();
  // Start a fresh selection; dragging inside existing highlighting starts native text drag-and-drop.
  await page.mouse.click(8, 8);
  const box = await target.boundingBox();
  if (!box) throw new Error(`没有可见的拖选目标: ${selector}`);
  const lineOffset = await target.evaluate((element) => {
    if (element.tagName !== "TEXTAREA") return null;
    const style = getComputedStyle(element);
    const lineHeight = parseFloat(style.lineHeight);
    const textHeight = Number.isFinite(lineHeight) ? lineHeight : parseFloat(style.fontSize);
    return parseFloat(style.borderTopWidth) + parseFloat(style.paddingTop) +
      textHeight / 2;
  });
  // A textarea's box center may be on an empty second row; drag through its first text line.
  const dragY = box.y + (lineOffset ?? box.height / 2);
  await page.mouse.move(box.x + 1, dragY);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width - 1, dragY, { steps: 16 });
  await page.mouse.up();
}

async function inspectNativeSelectionPanel(
  browserCdp: import("@playwright/test").CDPSession,
  tabId: number,
  expression: string,
  screenshot = false
): Promise<any> {
  const { targetInfos } = await browserCdp.send("Target.getTargets");
  const target = targetInfos.find((info) => info.url.includes(`/sidepanel.html?tabId=${tabId}`));
  if (!target) return null;
  const { sessionId } = await browserCdp.send("Target.attachToTarget", { targetId: target.targetId, flatten: false });
  let timer: ReturnType<typeof setTimeout>;
  let listener: (event: any) => void;
  const result = new Promise<any>((resolveResult, rejectResult) => {
    timer = setTimeout(() => rejectResult(new Error(`Native selection panel response timed out for ${tabId}`)), 5000);
    listener = (event) => {
      if (event.sessionId !== sessionId) return;
      const message = JSON.parse(event.message);
      if (message.id !== 71) return;
      if (message.error || message.result?.exceptionDetails) rejectResult(new Error(JSON.stringify(message)));
      else resolveResult(screenshot ? message.result?.data : message.result?.result?.value);
    };
    browserCdp.on("Target.receivedMessageFromTarget", listener);
  });
  try {
    await browserCdp.send("Target.sendMessageToTarget", { sessionId, message: JSON.stringify(screenshot
      ? { id: 71, method: "Page.captureScreenshot", params: { format: "png" } }
      : { id: 71, method: "Runtime.evaluate", params: { expression, returnByValue: true, awaitPromise: true, userGesture: true } }) });
    return await result;
  } finally {
    clearTimeout(timer!);
    browserCdp.off("Target.receivedMessageFromTarget", listener!);
    await browserCdp.send("Target.detachFromTarget", { sessionId }).catch(() => {});
  }
}

test("嵌套 open shadow 评论真实拖选定位、三个操作、段落上下文及编辑区排除", async ({ harness }, testInfo) => {
  const article = await harness.context.newPage();
  await article.goto(`${harness.server.baseUrl}/shadow-comments`);
  await expect(article.locator("#translator-popup-style")).toHaveCount(1);
  const toolbar = article.getByRole("toolbar", { name: "人话翻译快捷操作" });
  const selectComment = async () => {
    await article.bringToFront();
    await dragSelectText(article, "#shadow-selection");
    await expect(toolbar).toBeVisible();
    expect(await article.evaluate(() => window.getSelection()?.toString())).toBe(SELECTED_TEXT);
  };
  await selectComment();
  const geometry = await article.locator("#shadow-selection").evaluate((element) => {
    const roots: ShadowRoot[] = [];
    let node: Node = element;
    while (node.getRootNode() instanceof ShadowRoot) {
      const root = node.getRootNode() as ShadowRoot;
      roots.push(root);
      node = root.host;
    }
    const selection = window.getSelection()!;
    const composed = selection.getComposedRanges({ shadowRoots: roots })[0];
    const range = document.createRange();
    range.setStart(composed.startContainer, composed.startOffset);
    range.setEnd(composed.endContainer, composed.endOffset);
    const rect = range.getBoundingClientRect();
    return { rootCount: roots.length, startText: composed.startContainer.textContent, selected: range.toString(), rect: rect.toJSON() };
  });
  expect(geometry.rootCount).toBe(3);
  expect(geometry.startText).toBe(SELECTED_TEXT);
  expect(geometry.selected).toBe(SELECTED_TEXT);
  const bar = await toolbar.boundingBox();
  expect(bar).toBeTruthy();
  const verticalGap = Math.max(geometry.rect.top - (bar!.y + bar!.height), bar!.y - geometry.rect.bottom, 0);
  expect(verticalGap).toBeLessThanOrEqual(20);
  expect(bar!.x + bar!.width).toBeGreaterThan(geometry.rect.left);
  expect(bar!.x).toBeLessThan(geometry.rect.right);
  const geometryPath = testInfo.outputPath("nested-shadow-geometry.json");
  await writeFile(geometryPath, JSON.stringify({ ...geometry, toolbar: bar, verticalGap }, null, 2));
  await testInfo.attach("shadow-selection-geometry", { path: geometryPath, contentType: "application/json" });
  const screenshotPath = testInfo.outputPath("nested-shadow-toolbar.png");
  await article.screenshot({ path: screenshotPath, fullPage: true });
  await testInfo.attach("nested-shadow-toolbar", { path: screenshotPath, contentType: "image/png" });

  await harness.context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: harness.server.baseUrl });
  await toolbar.getByRole("button", { name: "复制", exact: true }).click();
  expect(await article.evaluate(() => navigator.clipboard.readText())).toBe(SELECTED_TEXT);
  await expect(toolbar).toBeHidden();
  await selectComment();
  await toolbar.getByRole("button", { name: "浮窗翻译", exact: true }).click();
  await expect(article.locator(".translator-translated-text")).toContainText("本地浮窗翻译结果");
  await expect.poll(() => harness.server.modelRequests.length).toBe(1);
  const messages = JSON.stringify(harness.server.modelRequests[0].body.messages);
  expect(messages).toContain("<current_paragraph>");
  expect(messages).toContain(CONTEXTUAL_PARAGRAPH);
  expect(messages).not.toContain("外部正文干扰标记");

  await article.reload();
  await expect(article.locator("#translator-popup-style")).toHaveCount(1);
  await selectComment();
  const worker = harness.context.serviceWorkers()[0];
  const ownerTabId = await worker.evaluate(async (url) => {
    const tabs = await (globalThis as any).chrome.tabs.query({});
    return tabs.find((tab: any) => tab.url === url)?.id;
  }, article.url());
  expect(typeof ownerTabId).toBe("number");
  await toolbar.getByRole("button", { name: "侧边栏追问", exact: true }).click();
  const browserCdp = await harness.context.browser()!.newBrowserCDPSession();
  const inspect = (expression: string, screenshot = false) => inspectNativeSelectionPanel(browserCdp, ownerTabId, expression, screenshot);
  try {
    await expect.poll(() => inspect('document.querySelector("textarea.chat-textarea")?.disabled')).toBe(false);
    await expect.poll(() => inspect('document.querySelector("textarea.chat-textarea")?.value')).toBe(SELECTED_TEXT);
    const panelScreenshotPath = testInfo.outputPath("nested-shadow-native-sidepanel.png");
    const panelScreenshot = await inspect("", true);
    expect(panelScreenshot).toBeTruthy();
    await writeFile(panelScreenshotPath, Buffer.from(panelScreenshot, "base64"));
    await testInfo.attach("nested-shadow-native-sidepanel", { path: panelScreenshotPath, contentType: "image/png" });
    expect(await inspect('(() => { const button = [...document.querySelectorAll("button")].find(el => el.textContent.trim() === "发送"); if (!button || button.disabled) return false; button.click(); return true; })()')).toBe(true);
  } finally {
    await browserCdp.detach();
  }
  await expect.poll(() => harness.server.modelRequests.length).toBe(2);
  const sidepanelMessages = JSON.stringify(harness.server.modelRequests[1].body.messages);
  expect(sidepanelMessages).toContain(SELECTED_TEXT);
  expect(sidepanelMessages).toContain(CONTEXTUAL_PARAGRAPH);
  expect(sidepanelMessages).not.toContain("外部正文干扰标记");
  await article.bringToFront();

  for (const selector of ["#shadow-input", "#shadow-textarea"]) {
    await dragSelectText(article, selector);
    expect(await article.locator(selector).evaluate((element) => {
      const field = element as HTMLInputElement;
      return field.value.slice(field.selectionStart!, field.selectionEnd!);
    })).not.toBe("");
    await article.evaluate(() => new Promise((resolve) => setTimeout(resolve, 40)));
    await expect(toolbar).toBeHidden();
  }
  await dragSelectText(article, "#shadow-editable-selection");
  expect(await article.evaluate(() => getSelection()?.toString())).toBe("可编辑区内容不应触发操作条");
  await article.evaluate(() => new Promise((resolve) => setTimeout(resolve, 40)));
  await expect(toolbar).toBeHidden();

  await article.goto(`${harness.server.baseUrl}/article`);
  await expect(article.locator("#translator-popup-style")).toHaveCount(1);
  await dragSelectText(article, "#selection-text");
  await expect(toolbar).toBeVisible();
  await toolbar.getByRole("button", { name: "浮窗翻译", exact: true }).click();
  await expect(article.locator(".translator-translated-text")).toContainText("本地浮窗翻译结果");
  await expect.poll(() => harness.server.modelRequests.length).toBe(3);
  expect(JSON.stringify(harness.server.modelRequests[2].body.messages)).toContain(CONTEXTUAL_PARAGRAPH);
  expect(harness.unexpectedExternalRequests).toEqual([]);
});

test("普通页面保持原生文字、Range定位与编辑区排除且不读取合成选区", async ({ harness }, testInfo) => {
  const article = await harness.context.newPage();
  const cdp = await harness.context.newCDPSession(article);
  const contexts: Array<{ id: number; name: string; origin: string; auxData?: { type?: string } }> = [];
  cdp.on("Runtime.executionContextCreated", ({ context }) => contexts.push(context));
  cdp.on("Runtime.executionContextsCleared", () => { contexts.length = 0; });
  await cdp.send("Runtime.enable");
  await article.goto(`${harness.server.baseUrl}/article`);
  await expect(article.locator("#translator-popup-style")).toHaveCount(1);
  let contentWorldId: number | undefined;
  for (const context of contexts.filter((candidate) => candidate.auxData?.type === "isolated")) {
    const owner = await cdp.send("Runtime.evaluate", {
      contextId: context.id,
      expression: 'typeof chrome === "undefined" ? null : chrome.runtime?.id',
      returnByValue: true,
    });
    if (owner.result.value === harness.extensionId) contentWorldId = context.id;
  }
  expect(contentWorldId, "the extension's own isolated execution context").toBeDefined();
  const evaluateInContentWorld = async (expression: string) => {
    const result = await cdp.send("Runtime.evaluate", { contextId: contentWorldId, expression, returnByValue: true });
    if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
    return result.result.value;
  };
  await evaluateInContentWorld(`(() => {
    const original = Selection.prototype.getComposedRanges;
    if (typeof original !== "function") throw new Error("This browser must expose getComposedRanges");
    globalThis.__humantextSelectionApiProbe = { calls: 0, original };
    Selection.prototype.getComposedRanges = function (...args) {
      globalThis.__humantextSelectionApiProbe.calls++;
      return Reflect.apply(original, this, args);
    };
  })()`);
  try {
    await article.evaluate(() => {
      const unrelated = document.createElement("div");
      unrelated.id = "unrelated-shadow-host";
      unrelated.attachShadow({ mode: "open" }).innerHTML = "<p>无关的网页组件</p>";
      document.body.append(unrelated);
      const form = document.createElement("div");
      form.innerHTML = '<input id="ordinary-input" value="普通输入框内容"><textarea id="ordinary-textarea" style="font:20px/1.8 sans-serif">普通文本域内容</textarea><p contenteditable="true"><span id="ordinary-editable">普通可编辑内容</span></p>';
      document.body.append(form);
    });
    const toolbar = article.getByRole("toolbar", { name: "人话翻译快捷操作" });
    await dragSelectText(article, "#selection-text");
    await expect(toolbar).toBeVisible();
    const native = await article.evaluate(() => {
      const selection = getSelection()!;
      return { text: selection.toString().trim(), rect: selection.getRangeAt(0).getBoundingClientRect().toJSON() };
    });
    expect(native.text).toBe(SELECTED_TEXT);
    const bounds = await toolbar.boundingBox();
    expect(bounds).toBeTruthy();
    expect(Math.max(native.rect.top - (bounds!.y + bounds!.height), bounds!.y - native.rect.bottom, 0)).toBeLessThanOrEqual(20);
    expect(bounds!.x).toBeLessThan(native.rect.right);
    expect(bounds!.x + bounds!.width).toBeGreaterThan(native.rect.left);
    await article.screenshot({ path: testInfo.outputPath("ordinary-native-selection.png"), fullPage: true });
    await harness.context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: harness.server.baseUrl });
    await toolbar.getByRole("button", { name: "复制", exact: true }).click();
    expect(await article.evaluate(() => navigator.clipboard.readText())).toBe(native.text);
    await expect(toolbar).toBeHidden();
    for (const selector of ["#ordinary-input", "#ordinary-textarea", "#ordinary-editable"]) {
      await dragSelectText(article, selector);
      expect(await article.locator(selector).evaluate((element) => {
        if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) {
          return element.value.slice(element.selectionStart!, element.selectionEnd!);
        }
        return getSelection()?.toString();
      })).not.toBe("");
      await article.evaluate(() => new Promise((resolveDelay) => setTimeout(resolveDelay, 40)));
      await expect(toolbar).toBeHidden();
    }
    const calls = await evaluateInContentWorld("globalThis.__humantextSelectionApiProbe.calls");
    expect(calls).toBe(0);
    const proofPath = testInfo.outputPath("ordinary-native-selection.json");
    await writeFile(proofPath, JSON.stringify({ extensionId: harness.extensionId, isolatedContextId: contentWorldId, getComposedRangesCalls: calls, native, toolbar: bounds }, null, 2));
    await testInfo.attach("ordinary-native-selection", { path: proofPath, contentType: "application/json" });
  } finally {
    await evaluateInContentWorld("Selection.prototype.getComposedRanges = globalThis.__humantextSelectionApiProbe.original");
    await cdp.detach();
  }
});

test("普通网页跨行选区复制和浮窗保留渲染换行并排除隐藏文字", async ({ harness }, testInfo) => {
  await patchExtensionSettings(harness, { contextualSelectionEnabled: false });
  const article = await harness.context.newPage();
  await article.goto(`${harness.server.baseUrl}/article`);
  await expect(article.locator("#translator-popup-style")).toHaveCount(1);
  await article.evaluate(() => {
    const fixture = document.createElement("section");
    fixture.style.cssText = "font:20px/1.8 sans-serif;margin:40px";
    fixture.innerHTML = '<p><span id="rendered-start">第一行文字</span><br><span>第二行文字</span><span hidden>隐藏词不应复制</span></p><p><span id="rendered-end">第三段文字</span></p>';
    document.body.prepend(fixture);
  });
  const toolbar = article.getByRole("toolbar", { name: "人话翻译快捷操作" });
  const selectVisibleLines = async () => {
    await article.mouse.click(8, 8);
    const start = await article.locator("#rendered-start").boundingBox();
    const end = await article.locator("#rendered-end").boundingBox();
    expect(start).toBeTruthy();
    expect(end).toBeTruthy();
    await article.mouse.move(start!.x + 1, start!.y + start!.height / 2);
    await article.mouse.down();
    await article.mouse.move(end!.x + end!.width - 1, end!.y + end!.height / 2, { steps: 16 });
    await article.mouse.up();
    await expect(toolbar).toBeVisible();
  };
  await harness.context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: harness.server.baseUrl });
  await selectVisibleLines();
  const selected = await article.evaluate(() => {
    const selection = getSelection()!;
    return { rendered: selection.toString(), raw: selection.getRangeAt(0).toString() };
  });
  expect(selected.rendered).toBe("第一行文字\n第二行文字\n\n第三段文字");
  expect(selected.raw).toContain("隐藏词不应复制");
  expect(selected.raw).not.toBe(selected.rendered);
  const screenshotPath = testInfo.outputPath("rendered-selection-toolbar.png");
  await article.screenshot({ path: screenshotPath, fullPage: true });
  await testInfo.attach("rendered-selection-toolbar", { path: screenshotPath, contentType: "image/png" });
  await toolbar.getByRole("button", { name: "复制", exact: true }).click();
  const copied = await article.evaluate(() => navigator.clipboard.readText());
  // Windows clipboard storage normalizes newline characters to CRLF.
  expect(copied.replace(/\r\n/g, "\n")).toBe(selected.rendered);
  await expect(toolbar).toBeHidden();
  await selectVisibleLines();
  await toolbar.getByRole("button", { name: "浮窗翻译", exact: true }).click();
  await expect(article.locator(".translator-translated-text")).toContainText("本地浮窗翻译结果");
  await expect.poll(() => harness.server.modelRequests.length).toBe(1);
  const messages = harness.server.modelRequests[0].body.messages as { content: string }[];
  expect(messages.some((message) => message.content.includes(selected.rendered))).toBe(true);
  expect(messages.some((message) => message.content.includes("隐藏词不应复制"))).toBe(false);
  expect(harness.unexpectedExternalRequests).toEqual([]);
});

test("首次设置测试成功后可从示例网页完成划词解释", async ({ harness }) => {
  const options = await harness.context.newPage();
  await options.goto(`chrome-extension://${harness.extensionId}/options.html`);
  await options.evaluate(async () => {
    const chromeApi = (globalThis as any).chrome;
    await chromeApi.storage.local.clear();
    await chromeApi.storage.sync.clear();
  });
  await options.reload();

  const quickSetup = options.getByRole("region", { name: "第一次使用" });
  await expect(quickSetup).toBeVisible();
  const connect = options.getByRole("button", { name: "测试连接" });
  await expect(connect).toBeDisabled();
  await quickSetup.getByRole("button", { name: "Kimi" }).click();
  await expect(options.getByLabel("API 地址")).toHaveValue("https://api.moonshot.cn/v1/chat/completions");
  await expect(options.getByLabel("模型 ID")).toHaveValue("kimi-k2.6");

  // Use a real browser and extension, but only a local model fixture.
  await options.getByLabel("API 地址").fill(`${harness.server.baseUrl}/v1/chat/completions`);
  await options.getByLabel("API Key *").fill("fixture-onboarding-key");
  await connect.click();
  const sample = options.getByRole("link", { name: /打开示例网页/ });
  await expect(sample).toBeVisible();
  const sampleUrl = await sample.getAttribute("href");
  expect(sampleUrl?.startsWith("https://github.com/davidLi17/humanTextReact/")).toBe(true);
  await harness.context.route(sampleUrl!, (route) =>
    route.fulfill({ contentType: "text/html; charset=utf-8", body: `
      <p id="selection">人话翻译器是一个基于 WXT、React 和
      <span id="selection-text">Chrome Extension Manifest V3</span> 开发的浏览器扩展。</p>
    ` }),
  );
  const [article] = await Promise.all([harness.context.waitForEvent("page"), sample.click()]);
  await createVisibleRangeSelection(article);
  await article.getByRole("button", { name: "浮窗翻译" }).click();
  await expect(article.locator(".translator-translated-text")).toContainText("本地浮窗翻译结果");
  await expect.poll(() => harness.server.modelRequests.length).toBe(2);
  expect(harness.server.modelRequests.map((request) => request.authorization)).toEqual([
    "Bearer fixture-onboarding-key",
    "Bearer fixture-onboarding-key",
  ]);
  expect(harness.server.modelRequests[0].body.messages.at(-1).content).toBe("test");
  expect(JSON.stringify(harness.server.modelRequests[1].body.messages)).toContain("Chrome Extension Manifest V3");
  expect(harness.unexpectedExternalRequests).toEqual([]);
});

test("设置段落说明可悬停、键盘阅读，窄屏和暗色主题保持可见", async ({ harness }) => {
  const page = await harness.context.newPage();
  await page.goto(`chrome-extension://${harness.extensionId}/options.html`);
  const help = page.getByRole("button", { name: "查看段落解释发送的信息和示例" });
  await help.hover();
  const tooltip = page.getByRole("tooltip");
  await expect(tooltip).toBeVisible();
  await expect(tooltip).toContainText("2. 具体例子");
  await tooltip.hover();
  await expect(tooltip).toBeVisible();
  await page.mouse.move(0, 0);
  await expect(tooltip).toHaveCount(0);
  await help.focus();
  await expect(tooltip).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(tooltip).toHaveCount(0);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => document.documentElement.setAttribute("data-theme", "dark"));
  await help.blur();
  await help.focus();
  await expect(tooltip).toBeVisible();
  const bounds = await tooltip.boundingBox();
  expect(bounds).toBeTruthy();
  expect(bounds!.x).toBeGreaterThanOrEqual(0);
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(390);
});

test("默认开启的段落解释在划词工具条点击后直接发送一次带上下文的请求", async ({ harness }, testInfo) => {
  const article = await harness.context.newPage();
  await article.goto(`${harness.server.baseUrl}/article`);
  await createVisibleRangeSelection(article);

  await article.getByRole("button", { name: "浮窗翻译" }).click();
  await expect(article.locator(".translator-popup")).toBeVisible();
  await expect(article.locator(".translator-translated-text")).toContainText(
    "本地浮窗翻译结果"
  );
  await expect.poll(() => harness.server.modelRequests.length).toBe(1);

  const request = harness.server.modelRequests[0];
  expect(request.authorization).toBe("Bearer fixture-only-key");
  const requestMessages = JSON.stringify(request.body.messages);
  expect(requestMessages).toContain("<selected_text>");
  expect(requestMessages).toContain(SELECTED_TEXT);
  expect(requestMessages).toContain("<current_paragraph>");
  expect(requestMessages).toContain(
    "项目讨论时"
  );
  expect(requestMessages).toContain(
    "这样可以避免协作双方对目标理解不一致。"
  );
  const screenshotPath = testInfo.outputPath("contextual-selection-direct.png");
  await article.screenshot({ path: screenshotPath, fullPage: true });
  await testInfo.attach("contextual-selection-direct", {
    path: screenshotPath,
    contentType: "image/png",
  });
  expect(harness.unexpectedExternalRequests).toEqual([]);
});

test("Alt/Option+D 在开启时携带段落，关闭后只发送选中文字", async ({ harness }) => {
  const contextualArticle = await harness.context.newPage();
  await contextualArticle.goto(`${harness.server.baseUrl}/article`);
  await createVisibleRangeSelection(contextualArticle);

  await contextualArticle.keyboard.press("Alt+d");
  await expect(contextualArticle.locator(".translator-popup")).toBeVisible();
  await expect(contextualArticle.locator(".translator-translated-text")).toContainText(
    "本地浮窗翻译结果"
  );
  await expect.poll(() => harness.server.modelRequests.length).toBe(1);
  const contextualMessages = JSON.stringify(
    harness.server.modelRequests[0].body.messages
  );
  expect(contextualMessages).toContain("<selected_text>");
  expect(contextualMessages).toContain("<current_paragraph>");
  expect(contextualMessages).toContain(SELECTED_TEXT);

  await patchExtensionSettings(harness, {
    contextualSelectionEnabled: false,
  });
  const textOnlyArticle = await harness.context.newPage();
  await textOnlyArticle.goto(`${harness.server.baseUrl}/article`);
  await createVisibleRangeSelection(textOnlyArticle);

  await textOnlyArticle.keyboard.press("Alt+d");
  await expect(textOnlyArticle.locator(".translator-popup")).toBeVisible();
  await expect(textOnlyArticle.locator(".translator-translated-text")).toContainText(
    "本地浮窗翻译结果"
  );
  await expect.poll(() => harness.server.modelRequests.length).toBe(2);
  const textOnlyRequest = harness.server.modelRequests[1];
  expect(textOnlyRequest.body.messages.at(-1)).toMatchObject({
    role: "user",
    content: SELECTED_TEXT,
  });
  expect(JSON.stringify(textOnlyRequest.body.messages)).not.toContain(
    "<current_paragraph>"
  );
  expect(harness.unexpectedExternalRequests).toEqual([]);
});

test("网页正文附加到当前会话，重开侧边栏后追问携带正文", async ({ harness }, testInfo) => {
  const article = await harness.context.newPage();
  await article.goto(`${harness.server.baseUrl}/long-article`);
  const sidepanel = await harness.context.newPage();
  // 在打开侧边栏前准备已有对话，验证附加操作保留用户当前上下文。
  await sidepanel.goto(`chrome-extension://${harness.extensionId}/options.html`);
  const session: ChatSession = {
    id: "ongoing-e2e-session",
    title: "已有对话",
    createdAt: Date.now(),
    updatedAt: Date.now(),
    messages: [
      { id: "u1", role: "user", content: "之前的问题：如何改进交付？", createdAt: Date.now(), status: "completed" },
      { id: "a1", role: "assistant", content: "之前的回答：先收集用户反馈。", createdAt: Date.now(), status: "completed" },
    ],
  };
  await sidepanel.evaluate(async (session) => {
    await (globalThis as any).chrome.storage.local.set({
      sidepanel_chat_sessions: [session],
      sidepanel_active_session_id: session.id,
    });
  }, session);
  await sidepanel.goto(`chrome-extension://${harness.extensionId}/sidepanel.html`);
  await expect(sidepanel.getByText(session.messages[0].content, { exact: true })).toBeVisible();
  const readButton = sidepanel.getByRole("button", { name: /通读当前网页/ }).first();
  await expect(readButton).toBeEnabled();

  const readSessions = (page: import("@playwright/test").Page): Promise<ChatSession[]> =>
    page.evaluate(async () => {
      const stored = await (globalThis as any).chrome.storage.local.get("sidepanel_chat_sessions");
      return stored.sidepanel_chat_sessions || [];
    });
  await article.bringToFront();
  await readButton.evaluate((element) => (element as HTMLButtonElement).click());
  await expect.poll(async () => (await readSessions(sidepanel))[0]?.messages.length).toBe(3);
  const attachedSessions = await readSessions(sidepanel);
  expect(attachedSessions).toHaveLength(1);
  expect(attachedSessions[0].id).toBe(session.id);
  expect(attachedSessions[0].title).toBe(session.title);
  expect(attachedSessions[0].messages.slice(0, 2)).toEqual(session.messages);
  const card = attachedSessions[0].messages[2];
  expect(card.role).toBe("user");
  expect(card.status).toBe("completed");
  expect(card.pageMeta?.contextOnly).toBe(true);
  expect(card.pageMeta?.url).toBe(`${harness.server.baseUrl}/long-article`);
  expect(card.pageMeta?.sourceContent).toContain("第 1 段阶段三长文正文");
  expect(card.pageMeta?.attachedPage).toMatchObject({
    version: 1,
    selectedSegments: [1],
  });
  expect(harness.server.modelRequests).toHaveLength(0);

  // 只选末段后，重开侧边栏和真实请求都必须沿用这一持久化范围。
  const pageContextCard = sidepanel.getByLabel("网页上下文");
  await pageContextCard.getByText("预览已保存原文", { exact: true }).click();
  const segmentCheckboxes = pageContextCard.getByRole("checkbox", {
    name: /第 \d+ 段参与回答/,
  });
  const segmentCount = await segmentCheckboxes.count();
  expect(segmentCount).toBeGreaterThan(1);
  await segmentCheckboxes.nth(0).uncheck();
  await segmentCheckboxes.nth(segmentCount - 1).check();
  await expect.poll(async () => {
    const sessions = await readSessions(sidepanel);
    return sessions[0]?.messages[2]?.pageMeta?.attachedPage?.selectedSegments;
  }).toEqual([segmentCount]);
  const selectedAttachedSessions = await readSessions(sidepanel);
  await sidepanel.setViewportSize({ width: 400, height: 800 });
  await sidepanel.screenshot({
    path: testInfo.outputPath("page-context.png"),
    fullPage: true,
  });

  // 等待明确的去重反馈，避免在异步提取结束前检查消息数量。
  await expect(readButton).toBeEnabled();
  await readButton.evaluate((element) => (element as HTMLButtonElement).click());
  await expect(sidepanel.getByText("该网页正文已在当前对话中，无需重复附加", { exact: true })).toBeVisible();
  expect(await readSessions(sidepanel)).toEqual(selectedAttachedSessions);
  expect(harness.server.modelRequests).toHaveLength(0);

  await sidepanel.close();
  const restoredSidepanel = await harness.context.newPage();
  await restoredSidepanel.goto(`chrome-extension://${harness.extensionId}/sidepanel.html`);
  await expect(restoredSidepanel.getByText(session.messages[0].content, { exact: true })).toBeVisible();
  expect(await readSessions(restoredSidepanel)).toEqual(selectedAttachedSessions);
  expect(harness.server.modelRequests).toHaveLength(0);

  const question = "结合网页正文，给出一个改进交付的建议。";
  await restoredSidepanel.getByPlaceholder("输入追问、黑话术语或指令", { exact: false }).fill(question);
  await restoredSidepanel.getByRole("button", { name: "发送", exact: true }).click();
  await expect(restoredSidepanel.getByText("本地长文首段结果", { exact: true })).toBeVisible();
  expect(harness.server.modelRequests).toHaveLength(1);
  const request = harness.server.modelRequests[0];
  expect(request.authorization).toBe("Bearer fixture-only-key");
  const messages = request.body.messages;
  expect(messages.at(-1)).toMatchObject({ role: "user", content: question });
  const history = JSON.stringify(messages);
  expect(history).toContain(session.messages[0].content);
  expect(history).toContain(session.messages[1].content);
  const pageContext = messages.find((message: { content: string }) =>
    typeof message.content === "string" && message.content.includes("【网页正文内容】")
  );
  expect(pageContext).toBeDefined();
  expect(pageContext.content).toContain("末段唯一标记：只应在用户选中末段后进入真实模型请求。");
  expect(pageContext.content).not.toContain("第 1 段阶段三长文正文");
  expect(pageContext.content).toContain("作为背景资料附加到本次对话");
  expect(pageContext.content).not.toContain("请按照系统提示词的四个板块");
  const finalSessions = await readSessions(restoredSidepanel);
  expect(finalSessions).toHaveLength(1);
  expect(finalSessions[0].id).toBe(session.id);
  expect(harness.unexpectedExternalRequests).toEqual([]);
});

test("按目标提取只用冻结选段，依据可核对且刷新后恢复", async ({ harness }, testInfo) => {
  const article = await harness.context.newPage();
  await article.goto(`${harness.server.baseUrl}/long-article`);
  const sidepanel = await harness.context.newPage();
  await sidepanel.goto(`chrome-extension://${harness.extensionId}/sidepanel.html`);
  const readButton = sidepanel.getByRole("button", { name: /通读当前网页/ }).first();
  await expect(readButton).toBeEnabled();

  const readSessions = (page: import("@playwright/test").Page): Promise<ChatSession[]> =>
    page.evaluate(async () => {
      const stored = await (globalThis as any).chrome.storage.local.get("sidepanel_chat_sessions");
      return stored.sidepanel_chat_sessions || [];
    });
  await article.bringToFront();
  await readButton.evaluate((element) => (element as HTMLButtonElement).click());
  await expect.poll(async () => (await readSessions(sidepanel))[0]?.messages.length).toBe(1);

  const pageContextCard = sidepanel.getByLabel("网页上下文");
  await pageContextCard.getByText("预览已保存原文", { exact: true }).click();
  const segmentCheckboxes = pageContextCard.getByRole("checkbox", {
    name: /第 \d+ 段参与回答/,
  });
  const segmentCount = await segmentCheckboxes.count();
  expect(segmentCount).toBeGreaterThan(1);
  await segmentCheckboxes.nth(0).uncheck();
  await segmentCheckboxes.nth(segmentCount - 1).check();
  await expect.poll(async () => {
    const sessions = await readSessions(sidepanel);
    return sessions[0]?.messages[0]?.pageMeta?.attachedPage?.selectedSegments;
  }).toEqual([segmentCount]);

  const goal = "找出本周最该推进的交付动作";
  await pageContextCard.getByLabel("这次想解决什么问题？").fill(goal);
  await pageContextCard.getByRole("button", { name: "提取对我有用的信息" }).click();
  await expect(sidepanel.getByText(/原文依据/)).toBeVisible();
  await expect.poll(() => harness.server.modelRequests.length).toBe(1);
  const request = harness.server.modelRequests[0];
  expect(request.authorization).toBe("Bearer fixture-only-key");
  expect(request.body.messages).toHaveLength(2);
  expect(request.body.messages[0].content).toContain("human-text-evidence:v1");
  expect(request.body.messages[1].content).toContain("【用户目标】");
  expect(request.body.messages[1].content).toContain(goal);
  expect(request.body.messages[1].content).toContain("末段唯一标记");
  expect(request.body.messages[1].content).not.toContain("第 1 段阶段三长文正文");

  // The visible citation can precede the final persisted stream status.
  await expect.poll(async () => {
    const sessions = await readSessions(sidepanel);
    return sessions[0]?.messages.at(-1)?.status;
  }).toBe("completed");
  const stored = await readSessions(sidepanel);
  const groundedUser = stored[0].messages.find((message: any) => message.groundedGoalMeta);
  expect(groundedUser).toMatchObject({
    groundedGoalMeta: expect.objectContaining({
      version: 1,
      goal,
      sourcePageMessageId: stored[0].messages[0].id,
      sourceSnapshotFingerprint: expect.any(String),
    }),
  });
  if (!groundedUser?.groundedGoalMeta) {
    throw new Error("目标提取用户消息没有持久化冻结来源");
  }
  expect(groundedUser.groundedGoalMeta.selectedSegments.map((segment: any) => segment.index)).toEqual([segmentCount]);
  await expect(sidepanel.getByText(/human-text-evidence:v1/)).toHaveCount(0);

  const evidenceButton = sidepanel.getByRole("button", {
    name: `查看第 ${segmentCount} 段原文`,
  });
  await evidenceButton.click();
  await expect(sidepanel.locator("mark")).toContainText("末段唯一标记");
  // 引文可能在很长的保存段落中靠后；仅渲染 mark 还不够，必须滚进 pre 的裁剪可视区域。
  await expect.poll(() => sidepanel.locator(".grounded-evidence-panel pre").evaluate((pre) => {
    const mark = pre.querySelector("mark");
    if (!mark) return false;
    const preRect = pre.getBoundingClientRect();
    const markRect = mark.getBoundingClientRect();
    const visibleHeight = Math.min(markRect.bottom, preRect.bottom) -
      Math.max(markRect.top, preRect.top);
    return (
      markRect.top >= preRect.top - 1 &&
      markRect.bottom <= preRect.bottom + 1 &&
      visibleHeight >= markRect.height - 1
    );
  })).toBe(true);
  // 截图也应直接呈现高亮，而非被侧栏的固定输入区遮住。
  await sidepanel.locator("mark").scrollIntoViewIfNeeded();
  const screenshotPath = testInfo.outputPath("grounded-goal-evidence.png");
  await sidepanel.screenshot({ path: screenshotPath, fullPage: true });
  await testInfo.attach("grounded-goal-evidence", {
    path: screenshotPath,
    contentType: "image/png",
  });

  await sidepanel.close();
  const restoredSidepanel = await harness.context.newPage();
  await restoredSidepanel.goto(`chrome-extension://${harness.extensionId}/sidepanel.html`);
  await expect(restoredSidepanel.getByText(/原文依据/)).toBeVisible();
  await expect(
    restoredSidepanel.getByRole("button", { name: `查看第 ${segmentCount} 段原文` })
  ).toBeVisible();
  expect(await readSessions(restoredSidepanel)).toEqual(stored);

  expect(harness.unexpectedExternalRequests).toEqual([]);
});

test("回顾一键发送默认或自定义提示词，只请求当前会话", async ({ harness }, testInfo) => {
  const sidepanel = await harness.context.newPage();
  await sidepanel.goto(`chrome-extension://${harness.extensionId}/options.html`);
  const now = Date.now();
  const currentSession: ChatSession = {
    id: "recap-e2e-current",
    title: "当前回顾会话",
    createdAt: now,
    updatedAt: now + 4,
    messages: [
      {
        id: "recap-e2e-user",
        role: "user",
        content: "当前目标是让本周交付按时完成",
        createdAt: now,
        status: "completed",
      },
      {
        id: "recap-e2e-answer-one",
        role: "assistant",
        content: "已经确认需要明确每个人的责任边界。",
        createdAt: now + 1,
        status: "completed",
      },
      {
        id: "recap-e2e-page",
        role: "user",
        content: "通读网页: 《F3 回顾来源》",
        pageMeta: {
          title: "F3 回顾来源网页标题",
          url: `${harness.server.baseUrl}/long-article`,
          isWebPageReading: true,
          contextOnly: true,
          sourceContent: "F3网页正文绝不能重复进入回顾请求",
          attachedPage: {
            version: 1,
            content: "F3网页正文绝不能重复进入回顾请求",
            capturedChars: 20,
            hasMoreContent: false,
            selectedSegments: [1],
          },
        },
        createdAt: now + 2,
        status: "completed",
      },
      {
        id: "recap-e2e-answer-two",
        role: "assistant",
        content: "尚未确认验收时间，需要下一步跟进。",
        createdAt: now + 3,
        status: "completed",
      },
    ],
  };
  const otherSession: ChatSession = {
    id: "recap-e2e-other",
    title: "另一会话",
    createdAt: now,
    updatedAt: now,
    messages: [{
      id: "recap-e2e-other-user",
      role: "user",
      content: "另一会话绝不进入当前回顾请求",
      createdAt: now,
      status: "completed",
    }],
  };
  await sidepanel.evaluate(async ({ currentSession, otherSession }) => {
    await (globalThis as any).chrome.storage.local.set({
      sidepanel_chat_sessions: [currentSession, otherSession],
      sidepanel_active_session_id: currentSession.id,
    });
  }, { currentSession, otherSession });
  await sidepanel.goto(`chrome-extension://${harness.extensionId}/sidepanel.html`);
  await sidepanel.setViewportSize({ width: 380, height: 800 });
  await expect(sidepanel.getByText("当前目标是让本周交付按时完成", { exact: true })).toBeVisible();

  const readSessions = (page: import("@playwright/test").Page): Promise<ChatSession[]> =>
    page.evaluate(async () => {
      const stored = await (globalThis as any).chrome.storage.local.get("sidepanel_chat_sessions");
      return stored.sidepanel_chat_sessions || [];
    });
  const recapButton = sidepanel.getByRole("button", { name: "回顾对话主线" });
  await expect(recapButton).toBeVisible();
  await recapButton.click();
  await expect(sidepanel.getByText("对话主线", { exact: true })).toBeVisible();
  await expect(sidepanel.getByText("对我最重要的信息", { exact: true })).toBeVisible();
  await expect(sidepanel.getByText("踩坑与经验", { exact: true })).toBeVisible();
  await expect(sidepanel.locator(".conversation-recap-scope")).toHaveText(
    /本次覆盖\s*4\/4\s*条消息/
  );
  await expect.poll(() => sidepanel.evaluate(() =>
    document.documentElement.scrollWidth <= window.innerWidth
  )).toBe(true);
  await expect.poll(() => harness.server.modelRequests.length).toBe(1);
  const request = harness.server.modelRequests[0];
  expect(request.authorization).toBe("Bearer fixture-only-key");
  expect(request.body.messages).toHaveLength(2);
  expect(request.body.messages[0].content).toContain("【对话主线回顾任务 v1】");
  expect(request.body.messages[1].content).toContain("【覆盖信息】");
  expect(request.body.messages[1].content).toContain("【本次覆盖的当前会话文字】");
  const requestText = JSON.stringify(request.body.messages);
  expect(requestText).toContain("当前目标是让本周交付按时完成");
  expect(requestText).toContain("F3 回顾来源网页标题");
  expect(requestText).not.toContain("F3网页正文绝不能重复进入回顾请求");
  expect(requestText).not.toContain("另一会话绝不进入当前回顾请求");

  // The DOM can show the final chunk before its storage checkpoint finishes.
  // Snapshot the completed answer so reload compares two persisted final states.
  await expect.poll(async () => {
    const sessions = await readSessions(sidepanel);
    return sessions.find(session => session.id === currentSession.id)?.messages.at(-1);
  }).toMatchObject({
    role: "assistant",
    status: "completed",
    content: expect.stringContaining("今天确认验收时间并同步负责人。"),
  });
  const stored = await readSessions(sidepanel);
  const recapUser = stored[0].messages.find((message: any) => message.conversationRecapMeta);
  expect(recapUser).toMatchObject({
    role: "user",
    content: "回顾对话主线",
    conversationRecapMeta: expect.objectContaining({
      version: 1,
      totalMessageCount: 4,
      coveredMessageCount: 4,
      truncated: false,
      sourceMessageIds: expect.arrayContaining([
        "recap-e2e-user",
        "recap-e2e-answer-one",
        "recap-e2e-page",
        "recap-e2e-answer-two",
      ]),
    }),
  });

  const screenshotPath = testInfo.outputPath("conversation-recap.png");
  await sidepanel.screenshot({ path: screenshotPath, fullPage: true });
  await testInfo.attach("conversation-recap", {
    path: screenshotPath,
    contentType: "image/png",
  });
  await sidepanel.close();
  const restoredSidepanel = await harness.context.newPage();
  await restoredSidepanel.goto(`chrome-extension://${harness.extensionId}/sidepanel.html`);
  await expect(restoredSidepanel.locator("main")).toContainText(
    "今天确认验收时间并同步负责人。"
  );
  await expect(restoredSidepanel.locator(".conversation-recap-scope")).toHaveText(
    /本次覆盖\s*4\/4\s*条消息/
  );
  expect(await readSessions(restoredSidepanel)).toEqual(stored);

  // Leave the sidebar open: saved settings should apply on the next click.
  const settings = await harness.context.newPage();
  await settings.goto(`chrome-extension://${harness.extensionId}/options.html`);
  const field = settings.getByLabel("回顾对话主线提示词");
  await expect(field).toHaveValue(/^# ReCap/);
  const custom = "仅列出我需要跟进的两件事。";
  await field.fill(custom);
  await expect(settings.getByRole("button", { name: "已保存", exact: true })).toBeVisible();
  await settings.reload();
  await expect(field).toHaveValue(custom);
  const restoredRecapButton = restoredSidepanel.getByRole("button", { name: "回顾对话主线" });
  await restoredRecapButton.click();
  await expect(restoredSidepanel.getByText("这是按自定义提示词生成的回顾。")).toBeVisible();
  expect(harness.server.modelRequests[1].body.messages[0].content.endsWith(custom)).toBe(true);
  expect(JSON.stringify(harness.server.modelRequests[1].body.messages)).not.toContain("另一会话绝不进入当前回顾请求");

  await settings.getByRole("button", { name: "恢复默认回顾提示词" }).click();
  await expect(settings.getByRole("button", { name: "已保存", exact: true })).toBeVisible();
  await expect(field).toHaveValue(/^# ReCap/);
  await restoredRecapButton.click();
  await expect.poll(() => harness.server.modelRequests.length).toBe(3);
  expect(harness.server.modelRequests[2].body.messages[0].content).toContain("## 3. 踩坑与经验");
  expect(harness.unexpectedExternalRequests).toEqual([]);
});

test("浮窗收藏可编辑直白释义并保存真实选区来源", async ({ harness }, testInfo) => {
  await patchExtensionSettings(harness, {
    theme: "dark",
  });
  const article = await harness.context.newPage();
  await article.goto(`${harness.server.baseUrl}/article`);
  await createVisibleRangeSelection(article);

  await article.getByRole("button", { name: "浮窗翻译" }).click();
  await expect(article.locator(".translator-popup")).toBeVisible();
  await expect(
    article.getByRole("button", { name: "结合本段解释" })
  ).toBeHidden();
  await expect(
    article.getByRole("button", { name: "仅解释选中文字" })
  ).toBeHidden();
  await expect(article.locator(".translator-translated-text")).toContainText(
    VERNACULAR_EXPLANATION
  );
  await expect.poll(() => harness.server.modelRequests.length).toBe(1);

  await article.getByRole("button", { name: "存入生词本" }).click();
  const editor = article.getByTestId("translator-jargon-editor");
  await expect(editor).toBeVisible();
  await expect(editor.getByLabel("术语")).toHaveValue(SELECTED_TEXT);
  await expect(editor.getByLabel("人话释义")).toHaveValue(
    `本地浮窗翻译结果：${VERNACULAR_EXPLANATION}`
  );
  await expect(editor.getByLabel("原句或提问")).toHaveValue(
    CONTEXTUAL_PARAGRAPH
  );
  await expect(editor.getByLabel("来源链接")).toHaveValue(article.url());

  await editor.getByLabel("术语").fill("增长飞轮协同");
  await editor.getByLabel("人话释义").fill("先统一合作细节，再持续推动增长。");
  const screenshotPath = testInfo.outputPath("jargon-save.png");
  await editor.screenshot({ path: screenshotPath });
  await testInfo.attach("jargon-save", {
    path: screenshotPath,
    contentType: "image/png",
  });
  await editor.getByTitle("保存到生词本").click();
  await expect(article.getByRole("button", { name: "存入生词本" })).toHaveText(
    "已收藏并标注 ✓"
  );

  await expect
    .poll(async () => {
      const items = await getLocalStorageValue<any[]>(harness, "jargon_vault_items");
      return items?.[0];
    })
    .toMatchObject({
      term: "增长飞轮协同",
      explanation: "先统一合作细节，再持续推动增长。",
      sourceContext: CONTEXTUAL_PARAGRAPH,
      sourceUrl: article.url(),
    });
  await expect.poll(async () => (await getLocalStorageValue<any[]>(harness, "local_web_word_marks_v2"))?.length).toBe(1);
  await article.reload();
  await expect.poll(() => article.evaluate(() => CSS.highlights.get("humantext-saved-word")?.size ?? 0)).toBe(1);
  const control = await harness.context.newPage();
  await control.goto(`chrome-extension://${harness.extensionId}/options.html`);
  const tabId = await control.evaluate(async (url) =>
    (await (globalThis as any).chrome.tabs.query({})).find((tab: {url?: string}) => tab.url === url)?.id,
    article.url());
  expect(tabId).toBeDefined();
  await article.bringToFront();
  await article.locator("#selection-text").click();
  await expect.poll(() => control.evaluate(async (id) =>
    (await (globalThis as any).chrome.storage.session.get(`webWordMark:${id}`))[`webWordMark:${id}`]?.id,
    tabId)).toBeTruthy();
  // Load the same tab-owned sidebar document in a test tab so Playwright can inspect it.
  const panel = await harness.context.newPage();
  await panel.goto(`chrome-extension://${harness.extensionId}/sidepanel.html?tabId=${tabId}`);
  await expect(panel.getByRole("region", {name: "已保存的解释"})).toContainText("先统一合作细节，再持续推动增长。");
  expect(harness.server.modelRequests).toHaveLength(1);
  await panel.getByRole("button", {name:"移除这处标注"}).click();
  await expect(panel.getByRole("region", {name: "已保存的解释"})).toHaveCount(0);
  await expect.poll(() => article.evaluate(() => CSS.highlights.get("humantext-saved-word")?.size ?? 0)).toBe(0);
  expect(await getLocalStorageValue<any[]>(harness, "jargon_vault_items")).toHaveLength(1);
  expect(harness.unexpectedExternalRequests).toEqual([]);
});

test("会话搜索定位旧回答并保留原会话草稿，不触发模型请求", async ({ harness }, testInfo) => {
  const now = Date.now();
  const originalSession: ChatSession = {
    id: "session-search-original",
    title: "原会话",
    createdAt: now,
    updatedAt: now + 1,
    messages: [
      {
        id: "original-question",
        role: "user",
        content: "原会话的历史问题",
        createdAt: now,
        status: "completed",
      },
    ],
  };
  const targetIndex = 9;
  const targetMessageId = "session-search-target-answer";
  const targetSession: ChatSession = {
    id: "session-search-target",
    title: "目标会话",
    createdAt: now + 2,
    updatedAt: now + 40,
    messages: Array.from({ length: 24 }, (_, index) => ({
      id: index === targetIndex ? targetMessageId : `target-message-${index}`,
      role: index % 2 === 0 ? ("user" as const) : ("assistant" as const),
      content:
        index === targetIndex
          ? "旧回答中的 session-search-e2e-target 命中词。"
          : `目标会话的历史消息 ${index}，用于验证定位后仍有足够的后续内容。`,
      createdAt: now + 3 + index,
      status: "completed" as const,
    })),
  };

  const setup = await harness.context.newPage();
  await setup.goto(`chrome-extension://${harness.extensionId}/options.html`);
  await setup.evaluate(
    async ({ sessions, activeSessionId }) => {
      await (globalThis as any).chrome.storage.local.set({
        sidepanel_chat_sessions: sessions,
        sidepanel_active_session_id: activeSessionId,
      });
    },
    {
      sessions: [originalSession, targetSession],
      activeSessionId: originalSession.id,
    }
  );
  await setup.close();

  const sidepanel = await harness.context.newPage();
  await sidepanel.setViewportSize({ width: 420, height: 720 });
  await sidepanel.goto(`chrome-extension://${harness.extensionId}/sidepanel.html`);
  const composer = sidepanel.getByPlaceholder("输入追问、黑话术语或指令", {
    exact: false,
  });
  await expect(composer).toBeVisible();
  await composer.fill("原会话暂存草稿");

  await sidepanel.getByTitle("会话与生词本抽屉").click();
  const searchInput = sidepanel.getByTestId("session-search-input");
  await expect(searchInput).toBeVisible();
  await searchInput.fill("session-search-e2e-target");
  const result = sidepanel.getByTestId("session-search-result").first();
  await expect(result).toHaveAttribute("data-session-id", targetSession.id);
  await expect(result).toHaveAttribute("data-message-id", targetMessageId);
  await result.click();

  const chatContent = sidepanel.locator(".chat-content");
  const target = sidepanel.locator(
    `[data-message-id="${targetMessageId}"]`
  );
  await expect(target).toBeVisible();
  await expect(target).toHaveAttribute("data-search-highlighted", "true");
  const readScrollMetrics = () => chatContent.evaluate((element, messageId) => {
    const container = element as HTMLElement;
    const targetElement = container.querySelector<HTMLElement>(
      `[data-message-id="${messageId}"]`
    );
    if (!targetElement) throw new Error("目标消息没有出现在消息流中");
    const targetRect = targetElement.getBoundingClientRect();
    const containerRect = container.getBoundingClientRect();
    return {
      scrollTop: container.scrollTop,
      maxScrollTop: Math.max(0, container.scrollHeight - container.clientHeight),
      targetTop: targetRect.top,
      targetBottom: targetRect.bottom,
      containerTop: containerRect.top,
      containerBottom: containerRect.bottom,
    };
  }, targetMessageId);
  await expect
    .poll(
      async () => {
        const metrics = await readScrollMetrics();
        return (
          metrics.targetTop > metrics.containerTop &&
          metrics.targetBottom < metrics.containerBottom &&
          metrics.maxScrollTop - metrics.scrollTop > 80
        );
      },
      { timeout: 4000, intervals: [100, 250, 500] }
    )
    .toBe(true);
  const centeredMetrics = await readScrollMetrics();
  expect(centeredMetrics.targetTop).toBeGreaterThan(centeredMetrics.containerTop);
  expect(centeredMetrics.targetBottom).toBeLessThan(centeredMetrics.containerBottom);
  expect(centeredMetrics.maxScrollTop - centeredMetrics.scrollTop).toBeGreaterThan(80);

  await sidepanel.screenshot({
    path: testInfo.outputPath("session-search.png"),
    fullPage: true,
  });

  await sidepanel.getByTitle("会话与生词本抽屉").click();
  await sidepanel.locator(".drawer-item").filter({ hasText: "原会话" }).click();
  await expect(composer).toHaveValue("原会话暂存草稿");
  expect(harness.server.modelRequests).toHaveLength(0);
  expect(harness.unexpectedExternalRequests).toEqual([]);
});

test("字体设置通过 Storage 事件同步三个扩展页面和 Content 浮层", async ({ harness }) => {
  const article = await harness.context.newPage();
  await article.goto(`${harness.server.baseUrl}/article`);
  await createVisibleRangeSelection(article);
  await article.getByRole("button", { name: "浮窗翻译" }).click();
  await expect(article.locator(".translator-popup")).toBeVisible();
  await expect(article.locator(".translator-translated-text")).toContainText(
    "本地浮窗翻译结果"
  );
  const options = await harness.context.newPage();
  const sidepanel = await harness.context.newPage();
  const popup = await harness.context.newPage();
  await Promise.all([
    options.goto(`chrome-extension://${harness.extensionId}/options.html`),
    sidepanel.goto(`chrome-extension://${harness.extensionId}/sidepanel.html`),
    popup.goto(`chrome-extension://${harness.extensionId}/popup.html`),
  ]);

  const readScale = (page: import("@playwright/test").Page) =>
    page.evaluate(() =>
      document.documentElement.style.getPropertyValue("--ht-font-scale")
    );
  const hostFontBefore = await article
    .locator("#selection")
    .evaluate((element) => getComputedStyle(element).fontSize);
  const actionFontBefore = await article
    .locator(".translator-action-text")
    .first()
    .evaluate((element) => getComputedStyle(element).fontSize);
  const translationPopupFontBefore = await article
    .locator(".translator-translated-text")
    .evaluate((element) => getComputedStyle(element).fontSize);

  await options.getByRole("button", { name: "增大扩展字体" }).click();
  await expect.poll(() => readScale(options)).toBe("1.1");
  await expect.poll(() => readScale(sidepanel)).toBe("1.1");
  await expect.poll(() => readScale(popup)).toBe("1.1");
  await expect
    .poll(() =>
      article.locator(".translator-action-bar").evaluate((element) =>
        (element as HTMLElement).style.getPropertyValue("--ht-font-scale")
      )
    )
    .toBe("1.1");
  await expect
    .poll(() =>
      article.locator(".translator-popup").evaluate((element) =>
        (element as HTMLElement).style.getPropertyValue("--ht-font-scale")
      )
    )
    .toBe("1.1");

  const actionFontAfter = await article
    .locator(".translator-action-text")
    .first()
    .evaluate((element) => getComputedStyle(element).fontSize);
  expect(Number.parseFloat(actionFontAfter)).toBeGreaterThan(
    Number.parseFloat(actionFontBefore)
  );
  const translationPopupFontAfter = await article
    .locator(".translator-translated-text")
    .evaluate((element) => getComputedStyle(element).fontSize);
  expect(Number.parseFloat(translationPopupFontAfter)).toBeGreaterThan(
    Number.parseFloat(translationPopupFontBefore)
  );
  await expect
    .poll(() =>
      article
        .locator("#selection")
        .evaluate((element) => getComputedStyle(element).fontSize)
    )
    .toBe(hostFontBefore);

  await sidepanel.getByRole("button", { name: "增大扩展字体" }).click();
  await expect.poll(() => readScale(options)).toBe("1.2");
  await expect.poll(() => readScale(popup)).toBe("1.2");

  await popup.keyboard.press("Meta+0");
  await expect.poll(() => readScale(options)).toBe("1");
  await expect.poll(() => readScale(sidepanel)).toBe("1");
  await expect.poll(() => readScale(popup)).toBe("1");
  await expect
    .poll(() =>
      article.locator(".translator-action-bar").evaluate((element) =>
        (element as HTMLElement).style.getPropertyValue("--ht-font-scale")
      )
    )
    .toBe("1");
  await expect
    .poll(() =>
      article.locator(".translator-popup").evaluate((element) =>
        (element as HTMLElement).style.getPropertyValue("--ht-font-scale")
      )
    )
    .toBe("1");
  expect(harness.unexpectedExternalRequests).toEqual([]);
});

async function openGenUiSource(harness: ExtensionHarness) {
  const page = await harness.context.newPage();
  await page.goto(`chrome-extension://${harness.extensionId}/options.html`);
  const now = Date.now();
  const session: ChatSession = {
    id: "genui-browser-session", title: "目录结构解释", createdAt: now, updatedAt: now,
    messages: [
      {id:"genui-source-user",role:"user",content:"解释 src/components/Button.tsx 与目录的关系。",createdAt:now,status:"completed"},
      {id:"genui-source-answer",role:"assistant",content:"src 是源代码目录，components 放可复用组件，Button.tsx 是其中的按钮组件。",createdAt:now+1,status:"completed"},
    ],
  };
  await page.evaluate(async session => {
    await (globalThis as any).chrome.storage.local.set({sidepanel_chat_sessions:[session],sidepanel_active_session_id:session.id});
  }, session);
  await page.goto(`chrome-extension://${harness.extensionId}/sidepanel.html`);
  await page.setViewportSize({width:380,height:800});
  await expect(page.locator('[data-message-id="genui-source-answer"]')).toBeVisible();
  return page;
}

const readGenUiSessions = (page: import("@playwright/test").Page): Promise<ChatSession[]> => page.evaluate(async()=>{
  const stored=await (globalThis as any).chrome.storage.local.get("sidepanel_chat_sessions");
  return stored.sidepanel_chat_sessions || [];
});

test("问题目录只列当前会话的问题，在流式回答中跳回正确的同名问题并保留草稿", async ({ harness }, testInfo) => {
  const page = await harness.context.newPage();
  await page.goto(`chrome-extension://${harness.extensionId}/options.html`);
  const now = Date.now();
  const question = "GMV 和实付金额有什么区别？";
  const answer = "第一轮：成交总额和实际付款不一定一样。";
  const draft = "先写下还没发出去的草稿";
  const sessions: ChatSession[] = [
    {
      id: "directory-current",
      title: "目录测试会话",
      createdAt: now,
      updatedAt: now,
      messages: [
        { id: "directory-first", role: "user", content: `${question}\n题目的补充说明`, createdAt: now },
        { id: "directory-first-answer", role: "assistant", content: answer, createdAt: now },
        { id: "directory-page-card", role: "user", content: "这里是网页卡片的原始指令", createdAt: now,
          pageMeta: { title: "网页通读示例", url: `${harness.server.baseUrl}/article`, isWebPageReading: true } },
        { id: "directory-filler", role: "assistant",
          content: Array.from({ length: 45 }, (_, index) => `第 ${index + 1} 段，填满一张窄侧栏以验证真实滚动。`).join("\n\n"),
          createdAt: now },
        { id: "directory-second", role: "user", content: question, createdAt: now },
        { id: "directory-second-answer", role: "assistant", content: "第二轮：这里不该被第一条目录跳中。", createdAt: now },
      ],
    },
    {
      id: "directory-other",
      title: "另一条对话",
      createdAt: now,
      updatedAt: now,
      messages: [{ id: "directory-other-user", role: "user", content: "退款什么时候到账？", createdAt: now }],
    },
  ];
  await page.evaluate(async (data) => {
    await (globalThis as any).chrome.storage.local.set({
      sidepanel_chat_sessions: data,
      sidepanel_active_session_id: data[0].id,
    });
  }, sessions);
  await page.goto(`chrome-extension://${harness.extensionId}/sidepanel.html`);
  await page.setViewportSize({ width: 350, height: 680 });
  await expect(page.locator('[data-message-id="directory-second"]')).toBeInViewport();
  const directory = page.getByRole("button", { name: "目录", exact: true });
  const list = page.getByRole("region", { name: "问题目录" });
  const input = page.getByPlaceholder("输入追问、黑话术语或指令", { exact: false });
  const gate = harness.server.createGenUiPreviewGate();

  try {
    await input.fill(GENUI_AUTO_QUESTION);
    await page.getByRole("button", { name: "发送", exact: true }).click();
    await expect.poll(() => harness.server.modelRequests.length).toBe(1);
    await expect(page.getByLabel("交互讲解卡片")).toBeVisible();
    await expect(page.getByRole("button", { name: "停止生成" })).toBeVisible();
    await input.fill(draft);

    await directory.click();
    await expect(list.getByRole("button")).toHaveText([
      `1${question}`, `2${question}`, `3${GENUI_AUTO_QUESTION}`,
    ]);
    await page.screenshot({ path: testInfo.outputPath("question-directory-open.png") });
    // Use the keyboard to select the earlier of two identically titled entries.
    await directory.press("ArrowDown");
    await expect(list.getByRole("button", { name: question, exact: true }).first()).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(list).toHaveCount(0);
    await expect(directory).toBeFocused();
    await expect(page.locator('[data-message-id="directory-first"]')).toBeInViewport();
    await expect(page.getByText(answer, { exact: true })).toBeInViewport();
    await expect(page.locator('[data-message-id="directory-second"]')).not.toBeInViewport();
    await expect(input).toHaveValue(draft);
  } finally {
    gate.release();
  }
  await expect(page.getByRole("button", { name: "停止生成" })).toHaveCount(0);
  await expect(page.locator('[data-message-id="directory-first"]')).toBeInViewport();
  await expect(input).toHaveValue(draft);

  await directory.click();
  await page.keyboard.press("Escape");
  await expect(list).toHaveCount(0);
  await directory.click();
  await page.getByTitle("会话与生词本抽屉").click();
  await expect(list).toHaveCount(0);
  await page.getByText("另一条对话", { exact: true }).click();
  await directory.click();
  await expect(list.getByRole("button")).toHaveText("1退款什么时候到账？");
  expect(harness.server.modelRequests).toHaveLength(1);
  expect(harness.unexpectedExternalRequests).toEqual([]);
});

test("GenUI normal request keeps text visible, persists local selection, and regenerates in the same message",async({harness},testInfo)=>{
  const previewGate=harness.server.createGenUiPreviewGate();
  const page=await openGenUiSource(harness);
  const input=page.getByPlaceholder("输入追问、黑话术语或指令",{exact:false});
  await input.fill(GENUI_AUTO_QUESTION);
  await page.getByRole("button",{name:"发送",exact:true}).click();
  await expect.poll(()=>harness.server.modelRequests.length).toBe(1);
  await previewGate.reached;
  await expect(page.locator('main')).toContainText(GENUI_INTRO);
  const card=page.getByLabel('交互讲解卡片');
  await expect(card).toBeVisible();
  await expect(card.getByRole('status')).toHaveText('生成中');
  await expect(card.locator('.genui-chart-canvas svg')).toBeVisible();
  const firstStep=card.getByRole('button',{name:'第 1 步：先看目录',exact:true});
  await firstStep.click();
  await expect(firstStep).toHaveAttribute('aria-current','step');
  await expect(card.getByRole('button',{name:'下一步',exact:true})).toBeDisabled();
  await expect(page.getByRole('button',{name:'停止生成',exact:false})).toBeVisible();
  await expect(card.getByRole('heading',{name:'再看组件'})).toHaveCount(0);
  previewGate.release();
  await expect(card.getByRole('status')).toHaveCount(0);
  await expect(card.getByRole('button',{name:'下一步',exact:true})).toBeEnabled();
  const request=harness.server.modelRequests[0];
  expect(request.authorization).toBe('Bearer fixture-only-key');
  expect(request.body.messages.at(-1)).toMatchObject({role:"user",content:GENUI_AUTO_QUESTION});
  expect(request.body.tools).toEqual(expect.arrayContaining([
    expect.objectContaining({function:expect.objectContaining({name:"render_interactive_explanation"})}),
  ]));
  await card.getByRole('group',{name:'选择节点'}).getByRole('button',{name:'src/components/Button.tsx',exact:true}).click();
  await expect(card.getByText('按钮组件，属于 components 目录。',{exact:true})).toBeVisible();
  await expect(card.getByText('父节点：',{exact:false})).toContainText('src/components');
  await card.getByRole('button',{name:'下一步',exact:true}).click();
  await expect(card.getByRole('heading',{name:'再看组件'})).toBeVisible();
  expect(harness.server.modelRequests).toHaveLength(1);
  await expect.poll(async()=>{
    const sessions=await readGenUiSessions(page);
    return sessions[0]?.messages.find(message=>message.genUi)?.genUi?.viewState;
  }).toMatchObject({tree:{selectedNodeId:'button'},steps:{step:1}});
  const stored=await readGenUiSessions(page);
  const assistant=stored[0].messages.find(message=>message.genUi)!;
  expect(assistant.content).toBe(GENUI_INTRO);
  expect(assistant.genUi).toMatchObject({protocolVersion:1,catalogVersion:'explanation-v1',revision:1,sourceMessageIds:expect.arrayContaining(['genui-source-answer'])});
  expect(JSON.stringify(stored)).not.toContain('GENUI_PRIVATE_REASONING');
  await page.reload();
  const restored=page.getByLabel('交互讲解卡片');
  await expect(restored.getByRole('group',{name:'选择节点'}).getByRole('button',{name:'src/components/Button.tsx',exact:true})).toHaveAttribute('aria-pressed','true');
  await expect(restored.getByRole('heading',{name:'再看组件'})).toBeVisible();
  await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await expect(restored.locator('.genui-chart-canvas svg')).toBeVisible();
  await restored.scrollIntoViewIfNeeded();
  await page.screenshot({path:testInfo.outputPath('genui-tree-restored.png'),fullPage:true});
  await restored.getByRole('region',{name:'目录职责对比',exact:true}).screenshot({path:resolve("..", "..", "outputs", "genui-chart-light.png")});
  await restored.getByRole('button',{name:'文字版本',exact:true}).click();
  await expect(restored).toContainText(GENUI_FALLBACK);
  const assistantId=assistant.id;
  const regenerationGate=harness.server.createGenUiPreviewGate();
  await page.locator(`[data-message-id="${assistantId}"]`).getByTitle(/重新生成/).click();
  await regenerationGate.reached;
  await expect(page.getByLabel('交互讲解卡片').getByRole('status')).toHaveText('生成中');
  await expect(page.getByLabel('交互讲解卡片').getByRole('button',{name:'下一步',exact:true})).toBeDisabled();
  regenerationGate.release();
  await expect(page.getByLabel('交互讲解卡片').getByRole('status')).toHaveCount(0);
  await expect.poll(()=>harness.server.modelRequests.length).toBe(2);
  const regenerated=await readGenUiSessions(page);
  expect(regenerated[0].messages.filter(message=>message.role==="assistant").map(message=>message.id)).toContain(assistantId);

  await input.fill(GENUI_FOLLOW_UP_QUESTION);
  await expect(page.getByRole('button',{name:'停止生成',exact:false})).toHaveCount(0);
  await page.getByRole("button",{name:"发送",exact:true}).click();
  await expect.poll(()=>harness.server.modelRequests.length).toBe(3);
  const followUpRequest=harness.server.modelRequests[2];
  expect(followUpRequest.body.messages.at(-1)).toMatchObject({role:"user",content:GENUI_FOLLOW_UP_QUESTION});
  expect(JSON.stringify(followUpRequest.body.messages)).toContain(GENUI_FALLBACK);

  const options=await harness.context.newPage();
  await options.goto(`chrome-extension://${harness.extensionId}/options.html`);
  await options.locator('label.switch-label[for="genUiEnabled"]').click();
  await expect.poll(()=>options.evaluate(async()=>{
    const chromeApi=(globalThis as any).chrome;
    return (await chromeApi.storage.local.get("sidepanel_genui_enabled")).sidepanel_genui_enabled;
  })).toBe(false);
  await options.close();
  await expect(page.getByLabel('交互讲解卡片')).toBeVisible();
  const finalCard=page.getByLabel('交互讲解卡片');
  await page.setViewportSize({width:340,height:1800});
  await page.evaluate(()=>document.documentElement.setAttribute("data-theme","dark"));
  await expect(finalCard.locator('.genui-chart-canvas svg')).toBeVisible();
  await finalCard.scrollIntoViewIfNeeded();
  await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.waitForTimeout(1200);
  await finalCard.screenshot({path:resolve("..", "..", "outputs", "genui-chart-dark-narrow.png")});
  expect(harness.unexpectedExternalRequests).toEqual([]);
});

test("GenUI finalization survives reload and retains valid pairs from an incomplete chart", async ({harness},testInfo)=>{
  harness.server.genUiControl.omitLeafChildren=true;
  harness.server.genUiControl.toolOnly=true;
  const previewGate=harness.server.createGenUiPreviewGate();
  const page=await openGenUiSource(harness);
  const input=page.getByPlaceholder(/输入追问、黑话术语或指令/);
  await input.fill(GENUI_AUTO_QUESTION);
  await page.getByRole('button',{name:'发送',exact:true}).click();
  const card=page.getByLabel('交互讲解卡片');
  await previewGate.reached;
  await expect(card).toBeVisible();
  await expect(card.getByRole('status')).toHaveText('生成中');
  previewGate.release();
  await expect(card.locator('.genui-chart-canvas svg')).toBeVisible();
  await expect(page.getByRole('button',{name:'停止生成',exact:false})).toHaveCount(0);
  await expect.poll(async()=>(await readGenUiSessions(page))[0]?.messages.find(message=>message.genUi)?.status).toBe('completed');
  const stored=await readGenUiSessions(page);
  const completed=stored[0].messages.find(message=>message.genUi)!;
  expect(completed.status).toBe('completed');
  expect(completed.genUi!.spec.elements.chart.children).toEqual([]);
  expect(completed.content).toContain('Button.tsx');
  await page.screenshot({path:testInfo.outputPath('genui-compatible-final.png'),fullPage:true});
  await page.reload();
  await expect(page.getByLabel('交互讲解卡片').locator('.genui-chart-canvas svg')).toBeVisible();
  await input.fill(GENUI_FOLLOW_UP_QUESTION);
  await page.getByRole('button',{name:'发送',exact:true}).click();
  await expect.poll(()=>harness.server.modelRequests.length).toBe(2);
  expect(harness.server.modelRequests[1].body.messages.some((message:any)=>typeof message.content==='string' && message.content.includes('Button.tsx'))).toBe(true);
  await expect(page.getByRole('button',{name:'停止生成',exact:false})).toHaveCount(0);

  harness.server.genUiControl.invalidChart=true;
  const invalidGate=harness.server.createGenUiPreviewGate();
  await input.fill(GENUI_AUTO_QUESTION);
  await page.getByRole('button',{name:'发送',exact:true}).click();
  await invalidGate.reached;
  await expect(page.getByLabel('交互讲解卡片').last()).toBeVisible();
  invalidGate.release();
  await expect(page.getByText(/图表分类数量与数值数量不一致/)).toHaveCount(0);
  await expect(page.getByRole('button',{name:'停止生成',exact:false})).toHaveCount(0);
  await expect.poll(async()=>(await readGenUiSessions(page))[0]?.messages.at(-1)?.status).toBe('completed');
  const after=await readGenUiSessions(page);
  const last=after[0].messages.at(-1)!;
  expect(last.status).toBe('completed');
  expect(last.genUi).toBeDefined();
  expect(last.genUiWarning).toBeUndefined();
  expect(last.genUi!.spec.elements.chart.props).toMatchObject({
    categories: GENUI_FIXTURE.spec.elements.chart.props.categories.slice(0, -1),
    series: [{ name: GENUI_FIXTURE.spec.elements.chart.props.series[0].name,
      values: GENUI_FIXTURE.spec.elements.chart.props.series[0].values.slice(0, -1) }],
  });
  expect(last.genUiPreview).toBeUndefined();
  expect(last.content).toContain('Button.tsx');
  await expect(page.locator(`[data-message-id="${last.id}"]`).getByLabel('交互讲解卡片')).toBeVisible();
  await expect(page.locator(`[data-message-id="${last.id}"]`).locator('.genui-chart-canvas svg')).toBeVisible();
  await page.screenshot({path:testInfo.outputPath('genui-recovered-chart.png'),fullPage:true});
  await page.reload();
  await expect(page.getByText(/图表分类数量与数值数量不一致/)).toHaveCount(0);
  await expect(page.locator(`[data-message-id="${last.id}"]`).getByLabel('交互讲解卡片')).toBeVisible();
  expect(harness.unexpectedExternalRequests).toEqual([]);
});

test("GenUI cancellation hides its preview while retry and truncation retain usable cards",async({harness})=>{
  const previewGate=harness.server.createGenUiPreviewGate();
  const page=await openGenUiSource(harness);
  const input=page.getByPlaceholder("输入追问、黑话术语或指令",{exact:false});
  await input.fill(GENUI_AUTO_QUESTION);
  await page.getByRole("button",{name:"发送",exact:true}).click();
  await expect.poll(()=>harness.server.modelRequests.length).toBe(1);
  await previewGate.reached;
  await expect(page.locator('main')).toContainText(GENUI_INTRO);
  await expect(page.getByLabel('交互讲解卡片')).toBeVisible();
  await page.getByRole('button',{name:'停止生成',exact:false}).click();
  previewGate.release();
  await expect(page.getByLabel('交互讲解卡片')).toHaveCount(0);
  await expect(page.locator('main')).toContainText(GENUI_INTRO);
  harness.server.genUiControl.delayMs=0;
  harness.server.genUiControl.finish='truncated';
  await page.getByTitle(/重试生成|重新生成/).last().click();
  await expect.poll(()=>harness.server.modelRequests.length).toBe(2);
  await expect(page.getByRole('button',{name:'停止生成',exact:false})).toHaveCount(0);
  await expect(page.getByLabel('交互讲解卡片')).toBeVisible();
  await expect(page.locator('main')).not.toContainText(/模型输出达到长度上限|生成出现错误/);
  await expect(page.locator('main')).toContainText(GENUI_INTRO);
  await expect.poll(async()=>(await readGenUiSessions(page))[0]?.messages.at(-1)?.status).toBe('completed');
  const retained=await readGenUiSessions(page);
  expect(retained[0].messages.at(-1)?.genUi).toBeDefined();
  harness.server.genUiControl.finish='normal';
  await page.getByTitle(/重试生成|重新生成/).last().click();
  await expect(page.getByLabel('交互讲解卡片')).toBeVisible();
  expect(harness.server.modelRequests).toHaveLength(3);
  expect(harness.server.modelRequests.every(request=>request.body.tools?.some((tool: any)=>tool.function?.name === "render_interactive_explanation"))).toBe(true);
  expect(harness.unexpectedExternalRequests).toEqual([]);
});

test('element marks: real cropped screenshot, bidirectional hover, multimodal send and follow-up restore',async({harness},testInfo)=>{
  const article=await harness.context.newPage();
  await article.goto(`${harness.server.baseUrl}/article`);
  await article.evaluate(()=>{
    const card=document.createElement('section');card.id='element-fixture';
    card.style.cssText='margin:20px;padding:20px;width:600px;background:#e6f6ff';
    card.innerHTML='<h2>季度数据</h2><table><tr><th>项目</th><th>金额</th></tr><tr><td>收入</td><td>120</td></tr></table><pre>const a = 1;\nconsole.log(a);</pre><input value="PRIVATE-FORM-VALUE"><button id="page-action">页面按钮</button>';
    // Real high-entropy screenshot exceeds the old 512 KiB cap.
    const canvas = document.createElement('canvas'); canvas.width = 600; canvas.height = 400;
    const ctx = canvas.getContext('2d')!, pixels = ctx.createImageData(600, 400);
    let seed = 123456;
    for (let i = 0; i < pixels.data.length; i += 4) {
      seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5;
      pixels.data[i] = seed & 255; pixels.data[i + 1] = seed >>> 8 & 255;
      pixels.data[i + 2] = seed >>> 16 & 255; pixels.data[i + 3] = 255;
    }
    ctx.putImageData(pixels, 0, 0); card.append(canvas);
    document.body.prepend(card);
    (window as any).pageClicks=0;
    card.querySelector('button')!.addEventListener('click',()=>{(window as any).pageClicks++;});
  });
  const panel=await harness.context.newPage();await panel.goto(`chrome-extension://${harness.extensionId}/sidepanel.html`);
  await article.bringToFront();
  // Invoke the real toolbar action: page key events do not reliably dispatch
  // browser shortcuts in headless Chromium. This exercises activeTab without
  // adding host permissions or mocking captureVisibleTab.
  const browserCdp = await harness.context.browser()!.newBrowserCDPSession();
  const { targetInfos } = await browserCdp.send('Target.getTargets', {
    filter: [{ type: 'tab', exclude: false }, { exclude: true }],
  });
  const tabTarget = targetInfos.find(target => target.url === article.url());
  expect(tabTarget, 'the browser tab target for the fixture').toBeTruthy();
  await browserCdp.send('Extensions.triggerAction', { id: harness.extensionId, targetId: tabTarget!.targetId });
  await browserCdp.detach();
  await article.bringToFront();
  const clickPanel=async(name:string|RegExp)=>panel.getByRole('button',{name}).evaluate(el=>(el as HTMLButtonElement).click());
  await clickPanel('选择网页元素');
  await expect(article.getByText('选择元素 · Esc 取消',{exact:false})).toBeVisible();
  await article.locator('#page-action').click();
  expect(await article.evaluate(()=>(window as any).pageClicks)).toBe(0);
  await article.keyboard.press('Escape');
  await article.locator('#element-fixture h2').click();
  await article.getByRole('button',{name:'扩大父级'}).click();
  await article.getByRole('button',{name:'返回上一层'}).click();
  await article.getByRole('button',{name:'扩大父级'}).click();
  await article.getByPlaceholder('想问 AI 什么？').fill('解释这张表和代码');
  await article.getByRole('button',{name:'保存并继续选择'}).click();
  await expect.poll(async () => {
    const error = await article.locator('#humantext-element-picker [role=alert]').allTextContents();
    if (error.length) throw new Error(error.join("\n"));
    return article.locator('#humantext-element-picker .dot').count();
  }).toBe(1);
  await expect(panel.getByLabel('标记1的问题')).toHaveValue('解释这张表和代码');
  expect(harness.server.modelRequests).toHaveLength(0);
  await panel.locator('.marks-list > summary').evaluate(el=>(el as HTMLElement).click());
  const dot=article.locator('#humantext-element-picker .dot');await expect(dot).toHaveCount(1);
  await dot.hover();await expect(panel.locator('.element-marks article')).toHaveClass('focused');
  await article.mouse.move(700,500);
  await panel.locator('.element-marks article').dispatchEvent('mouseover');
  await expect(article.locator('#humantext-element-picker .box.focus').filter({ has: article.locator('.dot') })).toHaveCount(1);
  await panel.getByText('查看实际发送快照',{exact:false}).click();
  const preview=panel.locator('.element-marks img');await expect(preview).toBeVisible();
  const image=await preview.getAttribute('src');expect(image).toMatch(/^data:image\/png;base64,/);
  const pngBytes = Buffer.from(image!.split(',')[1], 'base64').length;
  expect(pngBytes).toBeGreaterThan(512 * 1024);
  expect(pngBytes).toBeLessThanOrEqual(5 * 1024 * 1024);
  await testInfo.attach('screenshot-byte-size.json', {body:JSON.stringify({pngBytes,base64Characters:image!.length}), contentType:'application/json'});
  await expect(panel.locator('.element-marks pre')).not.toContainText('PRIVATE-FORM-VALUE');
  await expect(panel.locator('.element-marks pre')).toContainText('const a = 1;\nconsole.log(a);');
  await article.bringToFront();
  await article.screenshot({path:testInfo.outputPath('element-mark.png')});
  await panel.screenshot({path:testInfo.outputPath('element-preview.png')});
  await clickPanel(/发送给AI/);
  await expect.poll(()=>harness.server.modelRequests.length).toBe(1);
  const request=harness.server.modelRequests[0].body;
  const user=request.messages.filter((m:any)=>m.role==='user').at(-1);
  expect(user.content).toContainEqual({type:'image_url',image_url:{url:image}});
  expect(JSON.stringify(user.content)).toContain('解释这张表和代码');
  expect(JSON.stringify(user.content)).not.toContain('PRIVATE-FORM-VALUE');
  await expect.poll(() => panel.evaluate(async () => {
    const stored = await (globalThis as any).chrome.storage.local.get('sidepanel_chat_sessions');
    return stored.sidepanel_chat_sessions?.flatMap((s:any) => s.messages).find((m:any) => m.role === 'assistant')?.status;
  })).toBe('completed');
  await panel.reload();
  const stored=await panel.evaluate(async()=>((await (globalThis as any).chrome.storage.local.get('sidepanel_chat_sessions')).sidepanel_chat_sessions));
  expect(stored.flatMap((s:any)=>s.messages).find((m:any)=>m.elementSnapshots)?.images[0].data).toMatch(/^humantext-blob:/);
  const target=panel.getByPlaceholder('输入追问、黑话术语或指令 (Enter 发送/排队，⌘+Enter 打断发送，Shift+Enter 换行)...');
  await target.fill('继续解释');await target.press('Enter');
  await expect.poll(()=>harness.server.modelRequests.length).toBe(2);
  expect(JSON.stringify(harness.server.modelRequests[1].body.messages)).toContain(image!);
  await article.bringToFront();
  await article.locator('#page-action').click();expect(await article.evaluate(()=>(window as any).pageClicks)).toBe(1);
  await article.locator('#element-fixture').evaluate(el=>el.remove());
  await panel.locator('.marks-list > summary').evaluate(el=>(el as HTMLElement).click());
  await expect(panel.getByText('目标已失效，请删除后重新选择。快照仍是原内容。')).toBeVisible();
  await expect(dot).toHaveCount(0);
  await clickPanel('删除标记');await expect(panel.locator('.element-marks article')).toHaveCount(0);
});

test('native tab-specific sidepanel hides, restores and isolates composer state', async ({ harness }, testInfo) => {
  test.setTimeout(120_000);
  const { context } = harness;
  context.on('console', message => { if (message.type() === 'error' || message.text().startsWith('Native close event')) console.log('Native panel browser event:', message.text()); });
  console.log('Native panel Chromium:', context.browser()!.version());
  const control = await context.newPage();
  await control.goto(`chrome-extension://${harness.extensionId}/options.html`);
  await control.evaluate(() => (globalThis as any).chrome.sidePanel.onClosed.addListener((info:any) => console.log('Native close event', JSON.stringify(info))));
  const a = await context.newPage(); await a.goto(`${harness.server.baseUrl}/article?tab=A`);
  const b = await context.newPage(); await b.goto(`${harness.server.baseUrl}/article?tab=B`);
  const c = await context.newPage(); await c.goto(`${harness.server.baseUrl}/article?tab=C`);
  const tabs = await control.evaluate(async () => (globalThis as any).chrome.tabs.query({}));
  const aid = tabs.find((tab:any) => tab.url === a.url()).id;
  const bid = tabs.find((tab:any) => tab.url === b.url()).id;
  const lastToggle = new Map<number, number>();
  const open = async (id: number) => {
    await expect.poll(() => Date.now() - (lastToggle.get(id) || 0)).toBeGreaterThan(500);
    const page = id === aid ? a : b;
    await page.bringToFront();
    await page.keyboard.press('Alt+s');
    lastToggle.set(id, Date.now());
  };
  const browserCdp = await context.browser()!.newBrowserCDPSession();
  const inspect = async (id: number, expression = '({visibility: document.body ? document.visibilityState : "loading", text: document.body?.innerText})', screenshot = false) => {
    const { targetInfos } = await browserCdp.send('Target.getTargets');
    const target = targetInfos.find(t => t.url.includes(`/sidepanel.html?tabId=${id}`));
    if (!target) return null;
    const { sessionId } = await browserCdp.send('Target.attachToTarget', { targetId: target.targetId, flatten: false });
    const result = new Promise<any>((resolve, reject) => {
      const timer = setTimeout(() => { browserCdp.off('Target.receivedMessageFromTarget', listener); reject(new Error(`Sidepanel CDP response timeout for ${id}`)); }, 5000);
      const listener = (event: any) => {
        if (event.sessionId !== sessionId) return;
        const message = JSON.parse(event.message);
        if (message.id !== 71) return;
        clearTimeout(timer);
        browserCdp.off('Target.receivedMessageFromTarget', listener);
        if (message.error || message.result?.exceptionDetails) reject(new Error(JSON.stringify(message)));
        else resolve(screenshot ? message.result?.data : message.result?.result?.value);
      };
      browserCdp.on('Target.receivedMessageFromTarget', listener);
    });
    await browserCdp.send('Target.sendMessageToTarget', { sessionId, message: JSON.stringify(screenshot ? {id:71,method:'Page.captureScreenshot',params:{format:'png'}} : { id:71, method:'Runtime.evaluate', params:{expression, returnByValue:true, awaitPromise:true, userGesture:true} }) });
    try { return await result; } catch (error) {
      const remaining = await browserCdp.send('Target.getTargets');
      if (!remaining.targetInfos.some(info => info.targetId === target.targetId)) return null;
      throw error;
    } finally { await browserCdp.send('Target.detachFromTarget', {sessionId}).catch(() => {}); }
  };
  const visible = async (id:number) => (await inspect(id))?.visibility === 'visible';
  await a.bringToFront(); await open(aid);
  await expect.poll(() => visible(aid)).toBe(true);
  await expect.poll(async () => (await inspect(aid))?.text).toContain('已选0处');
  const setDraft = (text:string) => `(() => { const e=document.querySelector('.chat-input textarea,textarea[placeholder^="输入追问"]'); if(!e) throw Error('composer absent'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(e,${JSON.stringify(text)}); e.dispatchEvent(new Event('input',{bubbles:true})); return e.value; })()`;
  const draft = `document.querySelector('textarea[placeholder^="输入追问"]')?.value`;
  const composerReady = (id:number) => inspect(id, `document.querySelector('textarea.chat-textarea')?.disabled === false`);
  const expectDraft = async (id:number, text:string) => {
    await expect.poll(() => composerReady(id)).toBe(true);
    await expect.poll(() => inspect(id,draft)).toBe(text);
  };
  const enterDraft = async (id:number, text:string) => {
    await expect.poll(() => composerReady(id)).toBe(true);
    await inspect(id,setDraft(text));
    await expectDraft(id,text);
    // Prove durability before switching, rather than only checking the DOM setter.
    await expect.poll(() => control.evaluate(async ({id,text}) => {
      const activeKey = `sidepanel_tab_${id}_active`;
      const draftKey = `sidepanel_tab_${id}_drafts`;
      const values = await (globalThis as any).chrome.storage.session.get([activeKey,draftKey]);
      return values[draftKey]?.find(([sessionId]:any[]) => sessionId === values[activeKey])?.[1]?.inputText === text;
    }, {id,text})).toBe(true);
  };

  await enterDraft(aid,'A 的未发送草稿');
  await expect.poll(() => inspect(aid,draft)).toBe('A 的未发送草稿');
  await b.bringToFront(); await expect.poll(() => visible(aid)).toBe(false);
  await c.bringToFront(); await expect.poll(() => visible(aid)).toBe(false);
  await a.bringToFront(); await expect.poll(() => visible(aid)).toBe(true);
  await expectDraft(aid,'A 的未发送草稿');
  await b.bringToFront(); await open(bid);
  await expect.poll(() => visible(bid)).toBe(true);
  await enterDraft(bid,'B 的独立草稿');
  await a.bringToFront(); await expect.poll(() => visible(aid)).toBe(true);
  await expectDraft(aid,'A 的未发送草稿');
  await a.reload(); await expect.poll(() => visible(aid)).toBe(true);
  await expectDraft(aid,'A 的未发送草稿');
  await a.goto(`${harness.server.baseUrl}/long-article`); await expect.poll(() => visible(aid)).toBe(true);
  // Real user shortcut closes the native panel and persists disabled state.
  await open(aid);
  await expect.poll(() => visible(aid)).toBe(false);
  await b.bringToFront(); await expect.poll(() => visible(bid)).toBe(true);
  await expectDraft(bid,'B 的独立草稿');
  for (let cycle = 0; cycle < 3; cycle++) {
    await c.bringToFront(); await expect.poll(() => visible(bid)).toBe(false);
    await b.bringToFront(); await expectDraft(bid,'B 的独立草稿');
  }
  await open(bid); await expect.poll(() => visible(bid)).toBe(false);
  await open(bid); await expectDraft(bid,'B 的独立草稿');
  await a.bringToFront(); await expect.poll(() => visible(aid)).toBe(false);
  await open(aid); await expect.poll(() => visible(aid)).toBe(true);
  await expect.poll(() => inspect(aid,draft)).toBe('A 的未发送草稿');
  const workerCdp = await context.newCDPSession(control);
  let versions: any[] = [];
  workerCdp.on('ServiceWorker.workerVersionUpdated', event => { versions = event.versions; });
  await workerCdp.send('ServiceWorker.enable');
  await expect.poll(() => versions.find(v => v.scriptURL.startsWith(`chrome-extension://${harness.extensionId}/`) && v.runningStatus === 'running')?.versionId).toBeTruthy();
  const versionId = versions.find(v => v.scriptURL.startsWith(`chrome-extension://${harness.extensionId}/`) && v.runningStatus === 'running').versionId;
  await workerCdp.send('ServiceWorker.stopWorker', {versionId});
  await control.evaluate(() => (globalThis as any).chrome.runtime.sendMessage({action:'sidepanelTabId'}));
  await expect.poll(() => visible(aid)).toBe(true);
  await expectDraft(aid,'A 的未发送草稿');
  await workerCdp.detach();

  const otherWindow = await control.evaluate(async url => (globalThis as any).chrome.windows.create({url,focused:true}), `${harness.server.baseUrl}/article?tab=D`);
  await expect.poll(() => context.pages().some(page => page.url().endsWith('/article?tab=D'))).toBe(true);
  const d = context.pages().find(page => page.url().endsWith('/article?tab=D'))!;
  await d.waitForLoadState(); await d.bringToFront(); await d.keyboard.press('Alt+s');
  const did = otherWindow.tabs[0].id;
  await expect.poll(() => visible(did)).toBe(true);
  await enterDraft(did,'另一窗口的独立草稿');
  const aWindowId = tabs.find((tab:any) => tab.id === aid).windowId;
  await control.evaluate(async windowId => (globalThis as any).chrome.windows.update(windowId,{focused:true}), aWindowId);
  await a.bringToFront(); await expect.poll(() => visible(aid)).toBe(true);
  await expectDraft(aid,'A 的未发送草稿');
  await expectDraft(did,'另一窗口的独立草稿');
  await d.close();
  // Closing a background configured tab must not discard the foreground panel.
  await b.close(); await expect.poll(() => visible(aid)).toBe(true);
  // Exercise the page editor with the native panel initially CLOSED, then OPEN.
  // Debouncing must not defer sidePanel.open beyond the click's user gesture.
  const allTargets = await browserCdp.send('Target.getTargets', {filter:[{type:'tab',exclude:false},{exclude:true}]});
  const aTarget = allTargets.targetInfos.find(target => target.url === a.url())!;
  await browserCdp.send('Extensions.triggerAction', {id:harness.extensionId,targetId:aTarget.targetId});
  await a.bringToFront();
  if (await visible(aid)) await open(aid);
  await expect.poll(() => visible(aid)).toBe(false);
  await control.evaluate(async tabId => (globalThis as any).chrome.tabs.sendMessage(tabId,{action:'elementStart'}), aid);
  await a.locator('p').first().click();
  await a.getByPlaceholder('想问 AI 什么？').fill('网页 Enter 发送截图问题');
  await a.getByPlaceholder('想问 AI 什么？').press('Enter');
  await a.getByRole('button',{name:'提问',exact:true}).click();
  await a.getByPlaceholder('想问 AI 什么？').press('Enter');
  await expect.poll(() => visible(aid)).toBe(true);
  await expect.poll(() => harness.server.modelRequests.length).toBe(1);
  expect(JSON.stringify(harness.server.modelRequests[0].body)).toContain('网页 Enter 发送截图问题');
  expect(JSON.stringify(harness.server.modelRequests[0].body)).toContain('image_url');
  await expect(a.locator('.menu')).toHaveCount(0);
  await expect.poll(() => inspect(aid, 'document.querySelector(".marks-list")?.open')).toBe(false);
  await a.locator('.dot').click();
  await a.getByPlaceholder('想问 AI 什么？').fill('网页按钮再次提问');
  await a.getByRole('button',{name:'提问',exact:true}).click();
  await a.getByPlaceholder('想问 AI 什么？').press('Enter');
  await a.getByRole('button',{name:'提问',exact:true}).click();
  await expect.poll(() => harness.server.modelRequests.length).toBe(2);
  await a.waitForTimeout(800);
  expect(harness.server.modelRequests).toHaveLength(2);
  expect(JSON.stringify(harness.server.modelRequests[1].body)).toContain('网页按钮再次提问');
  const nativeImage = await inspect(aid, '', true);
  await testInfo.attach('native-tab-A.png', {body:Buffer.from(nativeImage,'base64'),contentType:'image/png'});
  console.log('NATIVE_PANEL_SCREENSHOT_BASE64=' + nativeImage);
  console.log('Native sidepanel verified:', JSON.stringify({aid,bid,a:await inspect(aid),b:await inspect(bid)}));
  await testInfo.attach('native-tab-state.json', {body: JSON.stringify({aid,bid,a:await inspect(aid),b:await inspect(bid)},null,2),contentType:'application/json'});
  await browserCdp.detach();
});

test('large screenshot history persists and sends original images beyond Chrome runtime message size', async ({harness}, testInfo) => {
  test.setTimeout(180_000);
  const setup = await harness.context.newPage();
  await setup.goto(`chrome-extension://${harness.extensionId}/options.html`);
  // Two saved batches of six 5-MiB images. The live model endpoint is always mocked.
  // Valid one-pixel PNGs with a large tEXt ancillary chunk exercise the actual byte budget.
  const capacity = await setup.evaluate(async () => {
    const chrome = (globalThis as any).chrome;
    const base = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='), c => c.charCodeAt(0));
    const crc32 = (bytes: Uint8Array) => {
      let crc = 0xffffffff;
      for (const byte of bytes) { crc ^= byte; for (let bit=0;bit<8;bit++) crc = (crc>>>1) ^ (crc&1 ? 0xedb88320 : 0); }
      return (crc ^ 0xffffffff) >>> 0;
    };
    const database = await new Promise<IDBDatabase>((resolve,reject) => {
      const request = indexedDB.open('humantext-images',1);
      request.onupgradeneeded=()=>{request.result.createObjectStore('images');request.result.createObjectStore('transfers');};
      request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);
    });
    const size = 5 * 1024 * 1024;
    const makeImage = async (number: number) => {
      const bytes = new Uint8Array(size), start = base.length - 12;
      bytes.set(base.subarray(0,start));
      const length = size - base.length - 12, view = new DataView(bytes.buffer);
      view.setUint32(start,length); bytes.set([116,69,88,116],start+4);
      bytes[start+8] = 65 + number; bytes[start+9] = 0; // keyword, then null-separated text
      view.setUint32(start+8+length,crc32(bytes.subarray(start+4,start+8+length)));
      bytes.set(base.subarray(start),size-12);
      const id=`capacity-${number}`;
      await new Promise<void>((resolve,reject)=>{
        const tx=database.transaction('images','readwrite');tx.objectStore('images').put(new Blob([bytes],{type:'image/png'}),id);
        tx.oncomplete=()=>resolve();tx.onabort=()=>reject(tx.error);
      });
      return {data:`humantext-blob:${id}`,mimeType:'image/png'};
    };
    const now = Date.now();
    const messages = (await Promise.all([0,1].map(async batch => [
      {id:`u${batch}`,role:'user',content:`第${batch+1}批截图`,images:await Promise.all(Array.from({length:6},(_,i)=>makeImage(batch*6+i))),createdAt:now+batch*2,status:'completed'},
      {id:`a${batch}`,role:'assistant',content:'截图已解释',createdAt:now+batch*2+1,status:'completed'},
    ]))).flat();
    database.close();
    await chrome.storage.local.set({sidepanel_chat_sessions:[{id:'large-images',title:'截图容量验证',createdAt:now,updatedAt:now,messages}],sidepanel_active_session_id:'large-images'});
    return {storedBytes:await chrome.storage.local.getBytesInUse('sidepanel_chat_sessions'), imageBytes:size, batchBytes:size*6, blobBytes:size*12};
  });
  expect(capacity.batchBytes).toBe(30 * 1024 * 1024);
  expect(capacity.storedBytes).toBeLessThan(10 * 1024);
  expect(capacity.blobBytes).toBe(60 * 1024 * 1024);
  await setup.close();
  const panel = await harness.context.newPage();
  await panel.goto(`chrome-extension://${harness.extensionId}/sidepanel.html`);
  const composer = panel.getByPlaceholder(/输入追问、黑话术语或指令/);
  await composer.fill('继续解释两批截图'); await composer.press('Enter');
  await expect.poll(()=>harness.server.modelRequests.length,{timeout:60_000}).toBe(1);
  const sent = harness.server.modelRequests[0].body.messages.flatMap((message:any)=>Array.isArray(message.content)?message.content:[]).filter((item:any)=>item.type==='image_url');
  expect(sent).toHaveLength(12);
  expect(sent.map((item:any)=>Buffer.from(item.image_url.url.split(',')[1],'base64').length)).toEqual(Array(12).fill(5*1024*1024));
  await expect.poll(()=>panel.evaluate(async()=>Object.keys(await (globalThis as any).chrome.storage.local.get(null)).filter(key=>key.startsWith('image_request:')).length),{timeout:30_000}).toBe(0);
  await panel.reload();
  await composer.fill('恢复后继续提问'); await composer.press('Enter');
  await expect.poll(()=>harness.server.modelRequests.length,{timeout:60_000}).toBe(2);
  expect(harness.server.modelRequests[1].body.messages.flatMap((m:any)=>Array.isArray(m.content)?m.content:[]).filter((i:any)=>i.type==='image_url')).toHaveLength(12);
  await testInfo.attach('real-capacity.json',{body:JSON.stringify({...capacity,apiImageCount:sent.length,decodedBytesEach:5*1024*1024}),contentType:'application/json'});
  await panel.screenshot({path:testInfo.outputPath('large-history-restored.png')});
});

test("进度同步只发送显式素材，生成预览后不改变原侧栏草稿", async ({ harness }) => {
  const sidepanel = await harness.context.newPage();
  await sidepanel.goto(`chrome-extension://${harness.extensionId}/sidepanel.html`);
  const composer = sidepanel.locator(".chat-textarea");
  const source = "周五可演示 A，B 的联调还没有确认";
  const remainder = "原草稿的其他信息不发送";
  await expect(composer).toBeEnabled();
  await composer.fill(`${source}\n${remainder}`);
  await composer.evaluate((node, end) => (node as HTMLTextAreaElement).setSelectionRange(0, end), source.length);
  await sidepanel.getByRole("button", { name: "进度同步", exact: true }).click();
  await expect(sidepanel.getByLabel("进度素材")).toHaveValue(source);
  expect(harness.server.modelRequests).toHaveLength(0);
  await sidepanel.getByRole("button", { name: "生成可发版", exact: true }).click();
  await expect(sidepanel.getByLabel("进度消息预览")).toHaveValue("周五可演示 A，B 的联调安排待确认。");
  await expect(sidepanel.getByRole("button", { name: "复制进度消息" })).toBeEnabled();
  expect(harness.server.modelRequests).toHaveLength(1);
  const { body } = harness.server.modelRequests[0];
  expect(body.messages.map((message: {role: string}) => message.role)).toEqual(["system", "user"]);
  expect(body.messages[1].content).toBe(source);
  expect(body.tools).toBeUndefined();
  await expect(composer).toHaveValue(`${source}\n${remainder}`);
  await sidepanel.getByRole("button", { name: "关闭进度同步" }).click();
  await expect(sidepanel.getByLabel("进度消息预览")).toHaveCount(0);
});

test("生词本：侧栏只发送本轮主动勾选的词条", async ({ harness }) => {
  const sidepanel = await harness.context.newPage();
  await sidepanel.goto(`chrome-extension://${harness.extensionId}/sidepanel.html`);
  await sidepanel.evaluate(async () => {
    await (globalThis as any).chrome.storage.local.set({
      jargon_vault_items: [
        { id: "gmv", term: "GMV", explanation: "选择后模型可见的释义", aliases: ["成交额"] },
        { id: "roi", term: "ROI", explanation: "不要发送的释义" },
      ],
    });
  });
  const input = sidepanel.locator(".chat-textarea");
  await expect(input).toBeEnabled();
  await input.fill("解释这个报告中的 gmv 和 ROI");
  const picker = sidepanel.locator(".contextual-jargon-picker");
  await picker.getByText("找到 2 条生词本释义").click();
  await expect(picker.getByRole("button", { name: "带入选中释义并发送" })).toBeDisabled();
  await input.press("Enter");
  await expect.poll(() => harness.server.modelRequests.length).toBe(1);
  const first = JSON.stringify(harness.server.modelRequests[0].body);
  expect(first).not.toContain("选择后模型可见的释义");
  expect(first).not.toContain("不要发送的释义");
  await expect(sidepanel.getByText(VERNACULAR_EXPLANATION, { exact: false }).first()).toBeVisible();

  await input.fill("再结合成交额和 ROI 讲一个例子");
  await picker.getByText("找到 2 条生词本释义").click();
  await picker.getByRole("checkbox", { name: /GMV/ }).check();
  await picker.getByRole("button", { name: "带入选中释义并发送" }).click();
  await expect.poll(() => harness.server.modelRequests.length).toBe(2);
  const second = JSON.stringify(harness.server.modelRequests[1].body);
  expect(second).toContain("选择后模型可见的释义");
  expect(second).not.toContain("不要发送的释义");
  const sessions = await getLocalStorageValue(harness, "sidepanel_chat_sessions");
  expect(JSON.stringify(sessions)).toContain("再结合成交额和 ROI");
  expect(JSON.stringify(sessions)).not.toContain("选择后模型可见的释义");
  expect(harness.unexpectedExternalRequests).toEqual([]);
});

test("生词本：网页浮窗不暴露本地释义，脚本模拟点击不会转接", async ({ harness }) => {
  const settings = await harness.context.newPage();
  await settings.goto(`chrome-extension://${harness.extensionId}/options.html`);
  await settings.evaluate(async (term) => {
    await (globalThis as any).chrome.storage.local.set({
      jargon_vault_items: [{ id: "private-entry", term, explanation: "仅扩展侧栏可见的本地释义" }],
    });
  }, SELECTED_TEXT);
  await settings.close();

  const article = await harness.context.newPage();
  await article.goto(`${harness.server.baseUrl}/article`);
  await createVisibleRangeSelection(article);
  await article.getByRole("button", { name: "浮窗翻译" }).click();
  const button = article.getByRole("button", { name: "在侧栏查生词本" });
  await expect(button).toBeVisible();
  expect(await article.locator("body").textContent()).not.toContain("仅扩展侧栏可见的本地释义");
  expect(await article.locator("body").innerHTML()).not.toContain("private-entry");
  await expect.poll(() => harness.server.modelRequests.length).toBe(1);
  expect(JSON.stringify(harness.server.modelRequests[0].body)).not.toContain("仅扩展侧栏可见的本地释义");

  await button.evaluate((node: HTMLButtonElement) => node.click());
  await expect(button).toBeVisible();
  const extensionPage = await harness.context.newPage();
  await extensionPage.goto(`chrome-extension://${harness.extensionId}/options.html`);
  const pendingKeys = await extensionPage.evaluate(async () => Object.keys(
    await (globalThis as any).chrome.storage.local.get(null)
  ).filter((key) => key.startsWith("pendingSidepanel")));
  expect(pendingKeys).toEqual([]);
  expect(harness.server.modelRequests).toHaveLength(1);
  expect(harness.unexpectedExternalRequests).toEqual([]);
});

test("DeepSeek 联网查证可从两个扩展输入框和全局划词设置触发", async ({ harness }) => {
  const origin = `chrome-extension://${harness.extensionId}`;
  const worker = harness.context.serviceWorkers()[0];
  // Exercise the true extension message/background paths with synthetic provider frames.
  // No live provider call and no real credentials.
  await worker.evaluate(async () => {
    const runtime = globalThis as any;
    runtime.webCheckRequests = [];
    await runtime.chrome.storage.local.set({ settings: {
      baseUrl: "https://api.deepseek.com/v1/chat/completions",
      model: "deepseek-flash", apiKey: "fixture-deepseek", updatedAt: Date.now(),
    } });
    const nativeFetch = globalThis.fetch;
    runtime.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) !== "https://api.deepseek.com/v1/chat/completions") return nativeFetch(input, init);
      const body = JSON.parse(String(init?.body));
      runtime.webCheckRequests.push(body);
      const readOnly = body.tools?.some((tool: { type: string }) => tool.type === "deepseek_read_url");
      const nativeCall = readOnly
        ? { type: "deepseek_read_url", status: "completed", kind: "read_link", action: { type: "read_link", url: "https://example.com/docs" } }
        : { type: "deepseek_web_search", status: "completed", action: { type: "search" } };
      const frames = [
        { choices: [{ delta: { content: "测试解释" } }] },
        { choices: [{ finish_reason: "stop", delta: body.tools?.[0]?.type === "deepseek_web_search" ? {
          server_tool_calls: [{ calls: [nativeCall] }],
          annotations: [{ type: "url_citation", url_citation: { url: "https://source.example.com/doc" } }],
        } : {} }] },
      ];
      return new Response(frames.map((frame) => `data: ${JSON.stringify(frame)}\n\n`).join("") + "data: [DONE]\n\n");
    };
  });
  const popup = await harness.context.newPage();
  await popup.goto(`${origin}/popup.html`);
  const popupWeb = popup.getByRole("checkbox", { name: "联网查证", exact: true });
  await expect(popupWeb).not.toBeChecked();
  await popup.locator("textarea").fill("查一下公开资料 https://example.com/docs");
  await popupWeb.check();
  await popup.getByRole("button", { name: "翻译", exact: true }).click();
  await expect(popup.getByRole("link", { name: "source.example.com" })).toHaveAttribute("href", "https://source.example.com/doc");
  await expect(popup.getByText(/联网查证：已读取网页/)).toBeVisible();
  await expect(popupWeb).toBeChecked();
  await popup.close();
  const reopenedPopup = await harness.context.newPage();
  await reopenedPopup.goto(`${origin}/popup.html`);
  const reopenedToggle = reopenedPopup.getByRole("checkbox", { name: "联网查证", exact: true });
  await expect(reopenedToggle).toBeChecked();
  await reopenedPopup.locator("textarea").fill("重开弹窗也联网");
  await reopenedPopup.getByRole("button", { name: "翻译", exact: true }).click();
  await expect(reopenedPopup.getByRole("link", { name: "source.example.com" })).toBeVisible();
  await expect(reopenedToggle).toBeChecked();
  await reopenedToggle.uncheck();
  await expect(reopenedToggle).toBeEnabled(); // Wait for persistence, not only the optimistic UI.
  await reopenedPopup.reload();
  await expect(reopenedToggle).toBeEnabled();
  await expect(reopenedToggle).not.toBeChecked();
  const sidepanel = await harness.context.newPage();
  await sidepanel.goto(`${origin}/sidepanel.html`);
  const sidepanelWeb = sidepanel.getByRole("button", { name: "联网查证", exact: true });
  const composer = sidepanel.getByPlaceholder(/输入追问、黑话术语或指令/);
  const theme = async (name: "浅色" | "深色", value: "light" | "dark") => {
    await sidepanel.getByRole("button", { name: /切换外观/ }).click();
    await sidepanel.getByRole("menuitemradio", { name }).click();
    await expect(sidepanel.locator("html")).toHaveAttribute("data-theme", value);
  };
  await expect(sidepanelWeb).toHaveAttribute("aria-pressed", "false");
  await theme("浅色", "light");
  await sidepanelWeb.click();
  await expect(sidepanelWeb).toHaveAttribute("aria-pressed", "true");
  await expect(sidepanelWeb).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  for (const text of ["查一下另一个词", "继续查最新资料"]) {
    await composer.fill(text);
    await sidepanel.getByRole("button", { name: "发送", exact: true }).click();
    await expect(sidepanel.getByRole("link", { name: "source.example.com" }).last()).toBeVisible();
    await expect(sidepanel.getByRole("button", { name: "停止生成" })).toHaveCount(0);
    await expect(sidepanelWeb).toHaveAttribute("aria-pressed", "true");
  }
  await sidepanel.getByTitle("新建对话").click();
  await expect(sidepanel.getByRole("link", { name: "source.example.com" })).toHaveCount(0);
  await sidepanel.reload();
  await expect(sidepanelWeb).toHaveAttribute("aria-pressed", "true");
  await theme("深色", "dark");
  await expect(sidepanelWeb).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await sidepanelWeb.click();
  await expect(sidepanelWeb).toHaveAttribute("aria-pressed", "false");
  await sidepanel.mouse.move(1, 1);
  await expect(sidepanelWeb).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await composer.fill("不联网的普通提问");
  await sidepanel.getByRole("button", { name: "发送", exact: true }).click();
  await expect(sidepanel.getByText("测试解释", { exact: true })).toBeVisible();
  await expect(sidepanel.getByRole("link", { name: "source.example.com" })).toHaveCount(0);
  const options = await harness.context.newPage();
  await options.goto(`${origin}/options.html`);
  const globalToggle = options.getByRole("checkbox", { name: "划词时联网查证" });
  await expect(globalToggle).not.toBeChecked();
  await expect(options.getByText("多维视角三棱镜模式")).toHaveCount(0);
  const slider = options.locator('label.switch-label[for="selectionWebCheck"]');
  const offColor = await slider.evaluate((node) => getComputedStyle(node).backgroundColor);
  await slider.click();
  await expect(globalToggle).toBeChecked();
  await expect(slider).not.toHaveCSS("background-color", offColor);
  await expect.poll(() => options.evaluate(async () => (await (globalThis as any).chrome.storage.local.get("settings")).settings.selectionWebCheck)).toBe(true);
  await options.reload();
  await expect(globalToggle).toBeChecked();
  const article = await harness.context.newPage();
  await article.goto(`${harness.server.baseUrl}/article`);
  await createVisibleRangeSelection(article);
  await article.getByRole("button", { name: "浮窗翻译" }).click();
  await expect(article.getByRole("link", { name: "source.example.com" })).toBeVisible();
  await article.reload();
  await createVisibleRangeSelection(article);
  await article.getByRole("button", { name: "浮窗翻译" }).click();
  await expect(article.getByRole("link", { name: "source.example.com" })).toBeVisible();
  const requests = await worker.evaluate(() => (globalThis as any).webCheckRequests);
  expect(requests).toHaveLength(7);
  expect(requests[1].messages.at(-1).content).toBe("重开弹窗也联网");
  expect(requests[1].tools).toEqual([{ type: "deepseek_web_search" }]);
  expect(requests[0].tools).toEqual([{ type: "deepseek_web_search" }, { type: "deepseek_read_url" }]);
  for (const [index, text] of ["查一下另一个词", "继续查最新资料"].entries()) {
    expect(requests[index + 2].messages.filter((message: any) => message.role === "user")).toEqual([{ role: "user", content: text }]);
    expect(requests[index + 2].tools).toEqual([{ type: "deepseek_web_search" }]);
  }
  expect(requests[4].messages.at(-1).content).toBe("不联网的普通提问");
  expect(requests[4].tools?.some((tool: any) => tool.type === "deepseek_web_search") ?? false).toBe(false);
  for (const request of requests.slice(5)) {
    expect(request.messages.at(-1).content).toBe(SELECTED_TEXT);
    expect(request.tools).toEqual([{ type: "deepseek_web_search" }]);
  }
  expect(harness.unexpectedExternalRequests).toEqual([]);
});

test("划词开关独立：只显示网站追问、只显示常用操作，或都隐藏", async ({ harness }) => {
  const url = "https://chatgpt.com/c/selection-switch-fixture";
  await harness.context.route(url, (route) => route.fulfill({
    contentType: "text/html; charset=utf-8",
    body: '<!doctype html><meta charset="utf-8"><article data-message-author-role="assistant"><span id="excerpt">这段值得追问</span></article><p id="outside">普通正文</p><textarea id="prompt-textarea"></textarea>',
  }));
  const page = await harness.context.newPage();
  const toolbar = page.getByRole("toolbar", { name: "人话翻译快捷操作" });
  const quote = toolbar.getByRole("button", { name: "追问", exact: true });
  const popup = toolbar.getByRole("button", { name: "浮窗翻译", exact: true });
  const sidepanel = toolbar.getByRole("button", { name: "侧边栏追问", exact: true });
  const copy = toolbar.getByRole("button", { name: "复制", exact: true });
  async function select(selector: string) {
    await page.locator(selector).evaluate((element) => {
      const selection = window.getSelection()!;
      const range = document.createRange();
      range.selectNodeContents(element);
      selection.removeAllRanges();
      selection.addRange(range);
      element.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    });
  }
  await patchExtensionSettings(harness, { showSelectionToolbar: false, showNativeFollowUp: true });
  await page.goto(url);
  await select("#excerpt");
  await expect(quote).toBeVisible();
  await expect(popup).toBeHidden();
  await expect(sidepanel).toBeHidden();
  await expect(copy).toBeHidden();
  await quote.click();
  await expect(page.locator("textarea")).toHaveValue("> 这段值得追问\n\n");
  await select("#outside");
  await expect(toolbar).toBeHidden();

  await patchExtensionSettings(harness, { showSelectionToolbar: true, showNativeFollowUp: false });
  await select("#excerpt");
  await expect(popup).toBeVisible();
  await expect(popup).toHaveText("浮窗翻译");
  await expect(sidepanel).toHaveText("侧边栏追问");
  await expect(copy).toHaveText("复制");
  await expect(quote).toBeHidden();

  await patchExtensionSettings(harness, { showSelectionToolbar: false, showNativeFollowUp: false });
  await expect(toolbar).toBeHidden();
});
