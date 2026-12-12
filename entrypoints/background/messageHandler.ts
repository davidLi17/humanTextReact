import { handleMemoryCommand } from "./explanationMemoryStore";
import { pilotEnabled, routePilot } from "pilot-bg";
import { listWebWordMarks, lookupWebWordMark, openWebWordMark, removeWebWordMark, saveAnchoredWord } from "./webWordMarks";
import { WEB_WORD_LIST, WEB_WORD_LOOKUP, WEB_WORD_OPEN, WEB_WORD_REMOVE } from "../shared/webWordMarks";
import { normalizeProgressDraftSource, PROGRESS_DRAFT_SYSTEM_PROMPT } from "../shared/progressDraft";
import { resolveSelectedJargonReferences, type JargonReference } from "@/entrypoints/shared/contextualJargon";
import { readJargonRecommendationSource } from "@/entrypoints/shared/jargonStorage";
import { restoreImageRequest } from "../shared/imageMessageTransport";
import { captureElement } from "./elementCapture";
import {
  openSidePanel,
  toggleSidePanel,
} from "@/entrypoints/shared/sidepanelUtils";
import { MESSAGE_TYPES } from "@/entrypoints/shared/constants";
import { TranslationService } from "./translationService";
import { HistoryManager } from "./historyManager";
import { JargonVault } from "@/entrypoints/shared/jargonVault";
import { RequestManager } from "./requestManager";
import { ApiService } from "./apiService";
import { ContextMenuManager } from "./contextMenuManager";
import { SettingsUtils } from "@/entrypoints/shared/settingsUtils";
import {
  appendDiagnosticRecords,
  clearDiagnosticRecords,
  getDiagnosticRecords,
  normalizeDiagnosticRecord,
  summarizeDiagnosticRecords,
} from "@/entrypoints/shared/logger/diagnostics";
import {
  POPUP_TRANSLATION_TARGET,
  SIDEPANEL_TRANSLATION_TARGET,
  createRequestId,
  createSelectionTarget,
  createSidepanelTarget,
  type TranslationTarget,
} from "@/entrypoints/shared/requestProtocol";
import { isVerifiedGenUiSender, validateGenUiRequest } from "./genUiOutput";
import { isNil } from "lodash-es";
import { normalizeSelectionContext } from "@/entrypoints/shared/selectionContext";

function getRequestTarget(
  request: any,
  sender: Browser.runtime.MessageSender
): TranslationTarget {
  if (request.targetKind === "sidepanel" || request.source === "sidepanel") {
    return createSidepanelTarget(request.sessionId);
  }
  const tabId = sender.tab?.id ?? request.tabId;
  return typeof tabId === "number"
    ? createSelectionTarget(tabId)
    : POPUP_TRANSLATION_TARGET;
}

/**
 * 消息处理器类型定义
 */
type MessageHandlerFn = (
  request: any,
  sender: Browser.runtime.MessageSender
) => Promise<any> | any;

/**
 * 消息处理器
 * 负责处理来自各个组件的消息
 */
export class MessageHandler {
  /**
   * 消息处理器映射表（策略模式）
   */
  private static handlers: Record<string, MessageHandlerFn> = {
    captureElement,
    explanationMemory: handleMemoryCommand,
    [WEB_WORD_LIST]: listWebWordMarks,
    [WEB_WORD_OPEN]: openWebWordMark,
    [WEB_WORD_LOOKUP]: lookupWebWordMark,
    [WEB_WORD_REMOVE]: removeWebWordMark,
    sidepanelTabId: (_request, sender) => ({ tabId: sender.tab?.id }),
    // 快捷键更改
    shortcutChanged: async () => {
      ContextMenuManager.createContextMenu();
      return { success: true };
    },
    // 获取历史记录
    [MESSAGE_TYPES.GET_HISTORY]: async () => {
      const history = await HistoryManager.getTranslationHistory();
      return { success: true, history };
    },
    // 翻译
    [MESSAGE_TYPES.TRANSLATE]: async (request, sender) => {
      if (request.progressDraftPreview === true) {
        const text = normalizeProgressDraftSource(request.text);
        const requestId = request.requestId;
        if (!text || typeof requestId !== "string" ||
            !/^[a-f0-9-]{36}$/i.test(requestId) ||
            request.sessionId !== `progress-preview:${requestId}` ||
            !isVerifiedGenUiSender(request, sender, browser.runtime)) {
          throw new Error("无效的进度同步请求");
        }
        RequestManager.createRequest(requestId, createSidepanelTarget(request.sessionId));
        const context = RequestManager.claimRequest(requestId);
        if (!context) return { success: false, requestId };
        try {
          const result = await TranslationService.translateText({
            text, promptTemplate: PROGRESS_DRAFT_SYSTEM_PROMPT, prismMode: false,
            bypassJargonVault: true, progressDraftPreview: true,
          }, context);
          return { success: Boolean(result), requestId, result };
        } finally {
          RequestManager.completeRequest(requestId);
        }
      }
      if (request.imageTransferCount && !isVerifiedGenUiSender(request, sender, browser.runtime))
        throw new Error("截图传输仅支持侧边栏请求");
      const responseMode: "text" | "genui-v1" = request.responseMode === undefined ? "text" : request.responseMode;
      if (responseMode !== "text" && responseMode !== "genui-v1") {
        throw new Error("不支持的响应模式");
      }
      const webCheck = request.webCheck === true && responseMode === "text";
      const popupUrl = webCheck && request.source === "popup" ? browser.runtime.getURL("/popup.html") : undefined;
      const verifiedPopup = Boolean(popupUrl && browser.runtime.id && sender.id === browser.runtime.id &&
        sender.url === popupUrl && (!sender.tab || sender.tab.url === popupUrl));
      const target = verifiedPopup ? POPUP_TRANSLATION_TARGET : getRequestTarget(request, sender);
      if (webCheck && !verifiedPopup && !isVerifiedGenUiSender(request, sender, browser.runtime)) {
        throw new Error("联网查证只接受扩展弹窗或侧栏发起的请求");
      }
      const autoGenUi = !webCheck && responseMode === "text" && request.autoGenUi === true;
      const genUiRequest = responseMode === "genui-v1" || autoGenUi
        ? validateGenUiRequest(request.genUiRequest) : undefined;
      if ((responseMode === "genui-v1" || autoGenUi) && !isVerifiedGenUiSender(request, sender, browser.runtime)) {
        throw new Error("交互解释仅支持来自侧边栏的请求");
      }
      let requestId =
        typeof request.requestId === "string" && request.requestId
          ? request.requestId
          : undefined;

      // 旧 Content Script 会在展示弹窗后再发一次无 ID 的 translate。
      if (!requestId && target.kind === "tab") {
        requestId = RequestManager.getActiveRequestId(target);
      }

      requestId ||= createRequestId();
      const pendingContext = RequestManager.createRequest(requestId, target);
      const requestContext = RequestManager.claimRequest(requestId);
      if (!requestContext) {
        return {
          success: true,
          requestId: pendingContext.requestId,
          deduplicated: true,
        };
      }

      try {
        await restoreImageRequest(request, requestContext.controller.signal);
        if (requestContext.controller.signal.aborted) throw new DOMException("请求已取消", "AbortError");
        const selectionContext =
          target.kind === "sidepanel"
            ? normalizeSelectionContext(request.selectionContext)
            : normalizeSelectionContext(request.selectionContext, request.text);
        // 如果请求中没有传递 thinkingEnabled，则从设置中获取
        let thinkingEnabled = request.thinkingEnabled;
        if (isNil(thinkingEnabled)) {
          const settings = await SettingsUtils.getSettings();
          thinkingEnabled = settings.thinkingEnabled;
        }

        // Only the extension-owned surface can approve glossary data for this turn.
        let jargonReferences: JargonReference[] | undefined;
        if (responseMode === "text" && request.jargonReferences &&
            isVerifiedGenUiSender(request, sender, browser.runtime)) {
          jargonReferences = resolveSelectedJargonReferences(
            request.jargonReferences, await readJargonRecommendationSource(), request.messages,
          );
          if (!jargonReferences) throw new Error("生词本词条或引用已变化，请重新选择后发送");
          if (requestContext.controller.signal.aborted) throw new DOMException("请求已取消", "AbortError");
        }
        // 构建翻译参数，支持新的多模态格式与多轮消息格式
        const translationParams = {
          text: request.text,
          memoryInput: request.memoryInput,
          messages: request.messages,
          ...(pilotEnabled && request.pilotEnabled === true && responseMode === "text" &&
            typeof request.requestId === "string" && request.requestId.trim() &&
            !selectionContext && !jargonReferences && !request.bypassJargonVault &&
            isVerifiedGenUiSender(request, sender, browser.runtime)
            ? { pilot: { route: routePilot, senderUrl: sender.url! } } : {}),
          webCheck,
          images: request.images || [],
          thinkingEnabled,
          temperature: request.temperature,
          promptTemplate: request.promptTemplate,
          apiKey: request.apiKey,
          selectionContext,
          jargonReferences,
          bypassJargonVault: responseMode === "genui-v1" || request.bypassJargonVault === true,
          prismMode: responseMode === "genui-v1" ? false : request.prismMode,
          responseMode,
          genUiRequest,
          autoGenUi,
        };

        const result = await TranslationService.translateText(
          translationParams,
          requestContext
        );
        return { success: true, requestId, result };
      } finally {
        // TranslationService 会正常完成自身；这里覆盖设置读取等前置失败。
        RequestManager.completeRequest(requestId);
      }
    },
    // 显示翻译弹窗（主要用于右键菜单）
    [MESSAGE_TYPES.SHOW_TRANSLATION_POPUP]: async () => {
      return { success: true };
    },
    // 打开侧边栏
    [MESSAGE_TYPES.OPEN_SIDEPANEL]: async (request, sender) => {
      try {
        const tabId = sender.tab?.id ?? request.tabId;
        const windowId = sender.tab?.windowId ?? request.windowId;
        const opened = await openSidePanel({ windowId, tabId });
        return { success: opened };
      } catch (error: any) {
        return { success: false, error: error.message };
      }
    },
    // 快捷键切换侧边栏；普通按钮和右键菜单继续使用 OPEN_SIDEPANEL
    [MESSAGE_TYPES.TOGGLE_SIDEPANEL]: async (request, sender) => {
      try {
        const tabId = sender.tab?.id ?? request.tabId;
        const windowId = sender.tab?.windowId ?? request.windowId;
        const toggled = await toggleSidePanel({ windowId, tabId });
        return { success: toggled };
      } catch (error: any) {
        return { success: false, error: error.message };
      }
    },
    // 清理请求
    [MESSAGE_TYPES.CLEANUP]: async (request, sender) => {
      if (
        typeof request.requestId === "string" &&
        RequestManager.cleanupRequest(request.requestId)
      ) {
        return { success: true, requestId: request.requestId };
      }

      // 兼容没有 requestId 的旧 Popup 和旧 Content Script。
      if (!request.requestId) {
        RequestManager.cleanupTarget(getRequestTarget(request, sender));
      }
      return { success: true, requestId: request.requestId };
    },
    // 删除历史记录项
    [MESSAGE_TYPES.DELETE_HISTORY_ITEM]: async (request) => {
      const success = await HistoryManager.deleteHistoryItem(request.original);
      return { success };
    },
    // 清空历史记录
    [MESSAGE_TYPES.CLEAR_HISTORY]: async () => {
      const success = await HistoryManager.clearHistory();
      return { success };
    },
    // 导入历史记录
    [MESSAGE_TYPES.IMPORT_HISTORY]: async (request) => {
      const success = await HistoryManager.importHistory(request.history);
      return { success };
    },
    [MESSAGE_TYPES.APPEND_DIAGNOSTIC_LOGS]: async (request) => {
      const records = Array.isArray(request.records)
        ? request.records
            .slice(0, 50)
            .map(normalizeDiagnosticRecord)
            .filter(Boolean)
        : [];
      await appendDiagnosticRecords(records);
      return { success: true, accepted: records.length };
    },
    [MESSAGE_TYPES.GET_DIAGNOSTIC_LOGS]: async () => {
      const records = await getDiagnosticRecords();
      const summary = summarizeDiagnosticRecords(records);
      return { success: true, records, summary };
    },
    [MESSAGE_TYPES.CLEAR_DIAGNOSTIC_LOGS]: async () => {
      await clearDiagnosticRecords();
      return { success: true };
    },
    // 保存/添加黑话生词条目
    [MESSAGE_TYPES.SAVE_JARGON_ITEM]: async (request, sender) => {
      if (request.anchor || request.preserveExisting === true) {
        return { success: true, ...(await saveAnchoredWord(request.item, request.anchor, sender)) };
      }
      const item = await JargonVault.addJargon(request.item);
      return { success: true, item };
    },
    // 获取生词列表
    [MESSAGE_TYPES.GET_JARGON_LIST]: async (request) => {
      const list = await JargonVault.getJargonList(
        request.query,
        request.category,
        request.starredOnly
      );
      return { success: true, list };
    },
    // 更新生词条目
    [MESSAGE_TYPES.UPDATE_JARGON_ITEM]: async (request) => {
      const item = await JargonVault.updateJargon(request.id, request.updates);
      return { success: true, item };
    },
    // 删除生词条目
    [MESSAGE_TYPES.DELETE_JARGON_ITEM]: async (request) => {
      const success = await JargonVault.deleteJargon(request.id);
      return { success };
    },
    // 切换生词星标状态
    [MESSAGE_TYPES.TOGGLE_JARGON_STAR]: async (request) => {
      const item = await JargonVault.toggleStar(request.id);
      return { success: true, item };
    },
    // 导出生词本
    [MESSAGE_TYPES.EXPORT_JARGON]: async (request) => {
      const format = request.format === "json" ? "json" : "markdown";
      const data =
        format === "json"
          ? await JargonVault.exportJargonAsJson()
          : await JargonVault.exportJargonAsMarkdown();
      return { success: true, format, data };
    },
    // 导入生词本
    [MESSAGE_TYPES.IMPORT_JARGON]: async (request) => {
      const result = await JargonVault.importJargonFromJson(
        request.jsonStr || request.data
      );
      return result;
    },
    // 测试 API 连接
    testApiConnection: async (request) => {
      await ApiService.testApiConnection(
        request.apiKey,
        request.baseUrl,
        request.model
      );
      return { success: true };
    },
  };

  /**
   * 处理运行时消息（统一调度器）
   */
  static handleRuntimeMessage(
    request: any,
    sender: Browser.runtime.MessageSender,
    sendResponse: (response?: any) => void
  ): boolean {
    const handler = this.handlers[request.action];
    // 未找到处理器
    if (!handler) {
      return false;
    }
    // 执行处理器（统一 async/await + try/catch）
    (async () => {
      try {
        const result = await handler(request, sender);
        sendResponse(result);
      } catch (error: any) {
        sendResponse({ success: false, error: error.message });
      }
    })();

    return true; // 表示异步响应
  }
}
