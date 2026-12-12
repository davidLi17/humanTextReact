import { afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import * as pilot from "../../../features/pilot/background/entry";
import { HistoryManager } from "../../../entrypoints/background/historyManager";
import { MessageUtils } from "../../../entrypoints/background/messageUtils";
import { RequestManager } from "../../../entrypoints/background/requestManager";
import { SettingsUtils } from "../../../entrypoints/shared/settingsUtils";
import { MESSAGE_TYPES } from "../../../entrypoints/shared/constants";
import { JARGON_STORAGE_KEY } from "../../../entrypoints/shared/jargonTypes";
import { createMemoryBrowserStorage, preserveGlobals, setTestGlobal } from "../../helpers/testEnvironment.js";

mock.module("pilot-bg", () => pilot);
const { MessageHandler } = await import("../../../entrypoints/background/messageHandler");
const restore = preserveGlobals("browser", "chrome", "fetch");
const endpoint = "https://api.deepseek.com/v1/chat/completions";
const tab = { id: 17, title: "表单", url: "https://example.com", windowId: 1, active: true };
let calls, updates, events, responses, stores;

beforeEach(() => {
  calls = [];
  updates = [];
  events = [];
  responses = [];
  const memory = createMemoryBrowserStorage();
  stores = memory.stores;
  const event = { addListener() {} };
  const browser = {
    ...memory.browser,
    runtime: { id: "translator", getURL: path => new URL(path, "chrome-extension://translator/").href, onConnect: event },
    tabs: {
      get: async id => { events.push("get:" + id); return tab; },
      query: async () => { events.push("query"); return [tab]; },
      onRemoved: event,
    },
    debugger: {
      onDetach: event, onEvent: event,
      attach: async ({ tabId }) => { events.push("attach:" + tabId); },
      detach: async ({ tabId }) => { events.push("detach:" + tabId); },
      sendCommand: async (_, method) => {
        events.push(method);
        return method === "Page.captureScreenshot" ? { data: "YQ==" } : {};
      },
    },
  };
  setTestGlobal("browser", browser);
  setTestGlobal("chrome", browser);
  pilot.registerPilot();
  spyOn(SettingsUtils, "getSettings").mockResolvedValue({
    model: "deepseek-flash", apiKey: "saved-key", baseUrl: endpoint, thinkingEnabled: true,
    promptTemplate: "用简单中文解释",
  });
  spyOn(MessageUtils, "sendRuntimeMessage").mockImplementation(async message => {
    updates.push(message);
    if (message.done) events.push("done");
    return true;
  });
  spyOn(HistoryManager, "saveTranslationHistory").mockResolvedValue();
  setTestGlobal("fetch", async (url, options) => {
    const body = JSON.parse(options.body);
    calls.push({ url, auth: options.headers.Authorization, ...body });
    events.push("model:" + (body.tools?.length ?? 0));
    if (!responses.length) throw new Error("多余的模型请求");
    const response = responses.shift();
    return typeof response === 'function' ? response() : response;
  });
});

afterEach(() => {
  mock.restore();
  restore();
});

function stream(...deltas) {
  const finish = deltas.some(d => d.tool_calls) ? "tool_calls" : "stop";
  const data = [...deltas.map(delta => ({ delta })), { delta: {}, finish_reason: finish }]
    .map(choice => "data: " + JSON.stringify({ choices: [choice] }) + "\n\n").join("");
  return new Response(data + "data: [DONE]\n\n", { headers: { "Content-Type": "text/event-stream" } });
}

function tool(name, args = {}) {
  const json = JSON.stringify(args);
  return stream(
    { tool_calls: [{ index: 0, id: "id-" + name, function: { name, arguments: json.slice(0, 1) } }] },
    { tool_calls: [{ index: 0, function: { arguments: json.slice(1) } }] },
  );
}

function send(requestId, content, webCheck = false) {
  return new Promise(resolve => MessageHandler.handleRuntimeMessage({
    action: MESSAGE_TYPES.TRANSLATE, requestId, sessionId: "chat",
    source: "sidepanel", targetKind: "sidepanel", pilotEnabled: true,
    ...(webCheck ? { text: content, webCheck } : { messages: [{ role: "user", content }] }),
  }, { id: "translator", url: "chrome-extension://translator/sidepanel.html?tabId=17" }, resolve));
}

test("本地词条命中，直接交付，不请求模型、不读页面、不连接调试", async () => {
  stores.local[JARGON_STORAGE_KEY] = [{ term: "复利", explanation: "利息也能赚利息" }];
  expect(await send("local", "复利")).toMatchObject({ success: true, result: "利息也能赚利息" });
  expect(events).toEqual(["done"]);
  expect(updates[0].resultSource).toBe("jargon-vault");
});

test("模型选择解释，丢弃内部判断，原翻译请求不带浏览器工具、不连接调试", async () => {
  responses.push(stream({ content: "解释" }), stream({ content: "按一年折算的收益率" }));
  expect(await send("explain", "年化是什么意思")).toMatchObject({ success: true, result: "按一年折算的收益率" });
  expect(events).toEqual(["model:1", "model:0", "done"]);
  expect(calls[0].tools[0].function.name).toBe("start_browser_task");
  expect(JSON.stringify(calls[1].messages)).not.toContain("start_browser_task");
  expect(updates.filter(item => item.done)).toHaveLength(1);
});

test("模型选择操作，按需截图，执行和调试释放完成后只交付一次结果", async () => {
  const pending = Promise.withResolvers();
  const finishing = Promise.withResolvers();
  responses.push(tool("start_browser_task"), tool("screenshot"), () => {
    finishing.resolve();
    return pending.promise;
  });
  const result = send("act", "截取当前页面", true);
  await finishing.promise;
  expect(events[0]).toBe("model:1");
  expect(events).toContain("attach:17");
  expect(events.filter(e => e === "Page.captureScreenshot")).toHaveLength(1);
  expect(calls.map(c => c.tools.length)).toEqual([1, 18, 18]);
  for (const call of calls) expect(call).toMatchObject({
    url: endpoint, auth: "Bearer saved-key", model: "deepseek-flash", thinking: { type: "enabled" },
  });
  expect(calls[2].messages.at(-1).content[1].image_url.url).toBe("data:image/jpeg;base64,YQ==");
  expect(RequestManager.isActiveRequest("act")).toBe(true);
  expect(updates).toHaveLength(0);
  pending.resolve(tool("finish_task", { status: "success", summary: "截图完成" }));
  expect(await result).toEqual({ success: true, requestId: "act", result: "截图完成" });
  expect(events.slice(-2)).toEqual(["detach:17", "done"]);
  expect(RequestManager.isActiveRequest("act")).toBe(false);
  expect(updates).toHaveLength(1);
  expect(updates[0]).toMatchObject({ requestId: "act", sessionId: "chat", content: "截图完成", done: true });
  expect(JSON.stringify(stores.local)).not.toContain("data:image");
});
