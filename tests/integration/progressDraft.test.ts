import { expect, test } from "bun:test";
import { MessageHandler } from "../../entrypoints/background/messageHandler";
import { HistoryManager } from "../../entrypoints/background/historyManager";
import { MessageUtils } from "../../entrypoints/background/messageUtils";
import { RequestManager } from "../../entrypoints/background/requestManager";
import { DEFAULT_SETTINGS, MESSAGE_TYPES } from "../../entrypoints/shared/constants";
import { PROGRESS_DRAFT_SYSTEM_PROMPT } from "../../entrypoints/shared/progressDraft";
import { SettingsUtils } from "../../entrypoints/shared/settingsUtils";
import { preserveGlobals, setTestGlobal } from "../helpers/testEnvironment";

test("进度预览只处理来自侧栏的显式素材，不携带历史也不落盘", async () => {
  const restore = preserveGlobals("fetch", "browser");
  const getSettings = SettingsUtils.getSettings;
  const broadcast = MessageUtils.sendRuntimeMessage;
  const saveHistory = HistoryManager.saveTranslationHistory;
  const id = "01234567-89ab-4cde-8123-456789abcdef";
  const sender = { id: "test-id", url: "chrome-extension://test-id/sidepanel.html" };
  const source = "周五可以演示 A，B 还未确认";
  const request = {
    action: MESSAGE_TYPES.TRANSLATE, source: "sidepanel", targetKind: "sidepanel",
    requestId: id, sessionId: `progress-preview:${id}`, progressDraftPreview: true,
    text: source, messages: [{ role: "user", content: "wrong history" }],
    selectionContext: { selectedText: source, contextText: "wrong paragraph" },
    images: [{ data: "wrong image", mimeType: "image/png" }],
    prismMode: true, autoGenUi: true, promptTemplate: "wrong prompt", apiKey: "wrong key",
    jargonReferences: [{ term: "wrong glossary" }],
  };
  const send = (overrides = {}, origin = sender): Promise<unknown> => new Promise((resolve) =>
    MessageHandler.handleRuntimeMessage({ ...request, ...overrides }, origin, resolve));
  const requests: any[] = [];
  let sideEffects = 0;
  let malformed = false;
  try {
    setTestGlobal("browser", { runtime: { id: sender.id, getURL: (path: string) => `chrome-extension://test-id/${path}` } });
    SettingsUtils.getSettings = async () => ({
      ...DEFAULT_SETTINGS, baseUrl: "http://127.0.0.1:12345/chat",
      apiKey: "test-only-key", model: "test-only-model", prismModeEnabled: true,
    });
    MessageUtils.sendRuntimeMessage = async () => { sideEffects++; return true; };
    HistoryManager.saveTranslationHistory = async () => { sideEffects++; };
    setTestGlobal("fetch", async (_url: string, init: RequestInit) => {
      requests.push(JSON.parse(String(init.body)));
      if (malformed) return new Response('data: malformed private draft excerpt\n\ndata: [DONE]\n\n');
      return new Response('data: {"choices":[{"delta":{"content":"周五可演示 A；B 待确认。"}}]}\n\ndata: [DONE]\n\n');
    });
    expect(await send({}, { ...sender, url: "https://example.net" })).toMatchObject({ success: false });
    expect(await send({ text: "a".repeat(4001) })).toMatchObject({ success: false });
    expect(requests).toHaveLength(0);
    expect(await send()).toEqual({ success: true, requestId: id, result: "周五可演示 A；B 待确认。" });
    expect(requests).toHaveLength(1);
    expect(requests[0].messages).toEqual([
      { role: "system", content: PROGRESS_DRAFT_SYSTEM_PROMPT }, { role: "user", content: source },
    ]);
    expect(requests[0].tools).toBeUndefined();
    expect(PROGRESS_DRAFT_SYSTEM_PROMPT).toContain("不能把预计、目标或风险改写成确定承诺");
    expect(PROGRESS_DRAFT_SYSTEM_PROMPT).toContain("待确认");
    malformed = true;
    expect(await send()).toEqual({ success: false, error: "未能生成进度消息，请检查模型配置或重试。" });
    expect(sideEffects).toBe(0);
    expect(RequestManager.isActiveRequest(id)).toBe(false);
  } finally {
    RequestManager.cleanupRequest(id);
    restore();
    SettingsUtils.getSettings = getSettings;
    MessageUtils.sendRuntimeMessage = broadcast;
    HistoryManager.saveTranslationHistory = saveHistory;
  }
});
