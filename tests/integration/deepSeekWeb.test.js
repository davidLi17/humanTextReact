import { expect, test } from "bun:test";
import { HistoryManager } from "../../entrypoints/background/historyManager.ts";
import { MessageUtils } from "../../entrypoints/background/messageUtils.ts";
import { RequestManager } from "../../entrypoints/background/requestManager.ts";
import { TranslationService } from "../../entrypoints/background/translationService.ts";
import { SettingsUtils } from "../../entrypoints/shared/settingsUtils.ts";
import { canUseDeepSeekWeb, prepareDeepSeekWebText } from "../../entrypoints/shared/deepSeekWeb.ts";
import { createSelectionTarget, createSidepanelTarget, POPUP_TRANSLATION_TARGET } from "../../entrypoints/shared/requestProtocol.ts";

const official = { baseUrl: "https://api.deepseek.com/v1/chat/completions", model: "deepseek-flash", apiKey: "synthetic-test-key", temperature: 0.4 };
const sse = (...frames) => frames.map((frame) => `data: ${JSON.stringify(frame)}\n\n`).join("");
const answer = { choices: [{ delta: { content: "查证示例" } }] };
const stop = { choices: [{ delta: {}, finish_reason: "stop" }] };

test("only configured official HTTPS DeepSeek Flash can use native web tools", () => {
  expect(canUseDeepSeekWeb(official)).toBe(true);
  for (const patch of [
    { baseUrl: "https://api.deepseek.com.evil.org/v1/chat/completions" },
    { baseUrl: "https://username:password@api.deepseek.com/v1/chat/completions" },
    { baseUrl: "https://api.deepseek.com:9443/v1/chat/completions" },
    { baseUrl: "https://api.deepseek.com/v1/chat/completions?other=1" },
    { baseUrl: "http://api.deepseek.com/v1/chat/completions" },
    { apiKey: "your_api_key" }, { apiKey: "" }, { model: "deepseek-v4-pro" },
  ]) expect(canUseDeepSeekWeb({ ...official, ...patch })).toBe(false);
});

test("only explicitly typed public links can opt into reading; URLs in selections never travel", () => {
  const sample = "看 https://example.com/docs 和 https://127.1/secret https://wiki.corp/path https://ok.com/paid?token=SECRET";
  const manual = prepareDeepSeekWebText(sample, true);
  expect(manual).toEqual({ text: "看 https://example.com/docs 和 [链接已省略] [链接已省略] [链接已省略]", readLink: true });
  expect(prepareDeepSeekWebText(sample, false)).toEqual({ text: "看 [链接已省略] 和 [链接已省略] [链接已省略] [链接已省略]", readLink: false });
});

test("shared request path: popup, sidepanel, opt-in selection, evidence and explicit failures", async () => {
  const originalSettings = SettingsUtils.getSettings;
  const originalRuntime = MessageUtils.sendRuntimeMessage;
  const originalTab = MessageUtils.safeSendMessage;
  const originalHistory = HistoryManager.saveTranslationHistory;
  const originalFetch = globalThis.fetch;
  let settings = official;
  let payload = sse(answer, stop);
  const calls = [];
  const delivered = [];
  const history = [];
  const ids = [];
  try {
    SettingsUtils.getSettings = async () => settings;
    MessageUtils.sendRuntimeMessage = async (message) => { delivered.push(message); return true; };
    MessageUtils.safeSendMessage = async (_tabId, message) => { delivered.push(message); return true; };
    HistoryManager.saveTranslationHistory = async (...data) => { history.push(data); };
    globalThis.fetch = async (url, init) => {
      calls.push({ url, init, body: JSON.parse(init.body) });
      return new Response(payload, { status: 200 });
    };
    const run = async (target, params) => {
      const id = `deepseek-web-${ids.length}`;
      ids.push(id);
      RequestManager.createRequest(id, target);
      try { await TranslationService.translateText(params, RequestManager.claimRequest(id)); } catch (error) { if (!delivered.some((message) => message.requestId === id && message.error)) throw error; }
      return delivered.filter((message) => message.requestId === id).at(-1);
    };

    const basic = await run(POPUP_TRANSLATION_TARGET, { text: "给我普通解释" });
    expect(calls.at(-1).body.tools).toBeUndefined();
    expect(basic.content).toBe("查证示例");

    payload = sse({ choices: [{ server_tool_event: {
      type: "call_completed", call: { type: "deepseek_web_search", action: { type: "search" }, status: "completed" },
    } }] }, answer, { choices: [{ finish_reason: "stop", delta: { annotations: [
      { type: "url_citation", url_citation: { url: "https://source.example.com/docs", title: "真正来源" } },
      { type: "url_citation", url_citation: { url: "javascript:alert(1)" } },
    ] } }] });
    const result = await run(createSidepanelTarget("web-session"), {
      text: "帮我查证新消息 https://example.com/docs", webCheck: true, thinkingEnabled: true, autoGenUi: true,
      messages: [{ role: "user", content: "旧对话不能带出" }],
      jargonReferences: [{ term: "生词本不能带出" }], apiKey: "do-not-use",
    });
    const turn = calls.at(-1);
    expect(turn.init.headers.Authorization).toBe("Bearer synthetic-test-key");
    expect(turn.init.redirect).toBe("error");
    expect(turn.body.thinking).toEqual({ type: "disabled" });
    expect(turn.body.tools).toEqual([{ type: "deepseek_web_search" }, { type: "deepseek_read_url" }]);
    expect(turn.body.messages.slice(1)).toEqual([{ role: "user", content: "帮我查证新消息 https://example.com/docs" }]);
    expect(result.content).toContain("已搜索网页");
    expect(result.content).toContain("[source.example.com](https://source.example.com/docs)");
    expect(result.content).not.toContain("javascript:");

    // Exact Chat Completions shape: reading a supplied URL without running a search.
    const read = {
      type: "deepseek_read_url", status: "completed", kind: "read_link",
      action: { type: "read_link", url: "https://example.com/docs" },
      page: { url: "https://example.com/docs", title: "文档" },
    };
    payload = sse(answer, { choices: [{ finish_reason: "stop", delta: {
      server_tool_calls: [{ calls: [read] }],
      annotations: [{ type: "url_citation", url_citation: { url: read.page.url } }],
    } }] });
    const readOnly = await run(POPUP_TRANSLATION_TARGET, { text: "读 https://example.com/docs", webCheck: true });
    expect(readOnly.content).toContain("已读取网页");
    expect(readOnly.content).not.toContain("本次未调用联网工具");
    expect(readOnly.content).toContain("[example.com](https://example.com/docs)");

    payload = sse(answer, stop);
    const tab = createSelectionTarget(28);
    settings = { ...official, prismModeEnabled: true, promptTemplate: "自己的系统提示词" };
    await run(tab, { text: "只选这几个字", prismMode: true });
    expect(calls.at(-1).body.messages[0].content).toContain("自己的系统提示词");
    expect(calls.at(-1).body.messages[0].content).toContain("当前设备时间：");
    expect(calls.at(-1).body.tools).toBeUndefined();
    settings = { ...official, selectionWebCheck: true };
    const selected = await run(tab, {
      text: "只选这几个字",
      selectionContext: { selectedText: "只选这几个字", paragraphText: "用户没有选中的秘密内容", pageUrl: "https://example.com/private" },
    });
    expect(calls.at(-1).body.tools).toEqual([{ type: "deepseek_web_search" }]);
    expect(calls.at(-1).body.messages[0].content).toContain("当前设备时间：");
    expect(calls.at(-1).body.messages.at(-1).content).toBe("只选这几个字");
    expect(selected.content).toContain("本次未调用联网工具");

    await run(tab, { text: "只选这几个字", promptTemplate: "用生活中的例子说明", bypassJargonVault: true });
    expect(calls.at(-1).body.tools).toEqual([{ type: "deepseek_web_search" }]);
    expect(calls.at(-1).body.messages[0].content).toContain("用生活中的例子说明");
    expect(calls.at(-1).body.messages.at(-1).content).toBe("只选这几个字");

    settings = { ...official, model: "kimi" };
    const beforeDenied = calls.length;
    const denied = await run(POPUP_TRANSLATION_TARGET, { text: "只解释", webCheck: true });
    expect(calls.length).toBe(beforeDenied);
    expect(denied.error).toContain("DeepSeek 官方 Flash");

    settings = official;
    payload = sse(answer, { error: { message: "provider internal error" } });
    const historyLength = history.length;
    const failed = await run(POPUP_TRANSLATION_TARGET, { text: "发生中断", webCheck: true });
    expect(failed.error).toContain("中断");
    expect(history.length).toBe(historyLength);
  } finally {
    SettingsUtils.getSettings = originalSettings;
    MessageUtils.sendRuntimeMessage = originalRuntime;
    MessageUtils.safeSendMessage = originalTab;
    HistoryManager.saveTranslationHistory = originalHistory;
    globalThis.fetch = originalFetch;
    ids.forEach((id) => RequestManager.cleanupRequest(id));
  }
});
