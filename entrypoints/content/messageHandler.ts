import {
  MESSAGE_TYPES,
  TranslationRequest,
} from "@/entrypoints/shared/constants";
import { createLogger } from "@/entrypoints/shared/logger";
import { createRequestId } from "@/entrypoints/shared/requestProtocol";
import { PopupManager } from "./popupManager";
import { extractPageData } from "./pageExtractor";
import { extractSelectionContext } from "./selectionContextExtractor";
import { createSelectionEnvelope } from "@/entrypoints/shared/selectionContext";

const logger = createLogger("content-message", "📨");

export class MessageHandler {
  constructor(private popupManager: PopupManager) {}

  public handleMessage = (
    request: TranslationRequest,
    sender: any,
    sendResponse: (response?: any) => void
  ): boolean => {
    if (request.action === MESSAGE_TYPES.APPEND_DIAGNOSTIC_LOGS) {
      return false;
    }

    try {
      switch (request.action) {
        case MESSAGE_TYPES.SHOW_TRANSLATION_POPUP:
          logger.info("处理显示弹窗消息");
          this.handleShowTranslationPopup(request, sendResponse);
          return true;

        case MESSAGE_TYPES.UPDATE_CONTENT_TRANSLATION:
          return this.handleUpdateTranslation(request, sendResponse);

        case MESSAGE_TYPES.GET_SELECTED_TEXT:
          logger.info("处理获取选中文本");
          return this.handleGetSelectedText(request, sendResponse);

        case MESSAGE_TYPES.EXTRACT_PAGE_CONTENT:
          logger.info("处理提取网页正文请求", { deepScan: !!(request as any).deepScan });
          void this.handleExtractPageContent(request, sendResponse);
          return true;

        default:
          if ((request.action as string)?.startsWith("element")) return false;
          logger.warn("未知操作:", request.action);
          sendResponse({ success: false, error: "未知操作" });
          return true;
      }
    } catch (error: any) {
      logger.error("处理消息错误");
      sendResponse({ success: false, error: error.message });
      return true;
    }
  };

  private async handleExtractPageContent(
    request: TranslationRequest,
    sendResponse: (response?: any) => void
  ): Promise<void> {
    try {
      const pageData = await extractPageData(document, window, {
        deepScan: !!(request as any).deepScan,
      });
      logger.log("📄 [Content MessageHandler] 提取网页正文成功", {
        wordCount: pageData.wordCount,
        contentLength: pageData.content.length,
        isLikelyVirtualList: pageData.isLikelyVirtualList,
      });
      sendResponse({
        success: true,
        data: pageData,
      });
    } catch (err: any) {
      logger.error("❌ [Content MessageHandler] 提取正文失败:", err);
      sendResponse({
        success: false,
        error: err?.message || "提取网页内容失败",
      });
    }
  }

  private handleShowTranslationPopup = (
    request: TranslationRequest,
    sendResponse: (response?: any) => void
  ): boolean => {
    logger.info("开始处理显示弹窗", {
      hasText: !!request.text,
      textLength: request.text?.length || 0,
    });

    if (!request.text) {
      logger.log("❌ [Content MessageHandler] 缺少文本参数");
      sendResponse({ success: false, error: "缺少文本参数" });
      return true;
    }

    logger.log("✅ [Content MessageHandler] 显示弹窗");
    const displayRequestId = request.requestId || createRequestId();
    this.popupManager.showPopup(
      request.text,
      displayRequestId,
      !request.requestId,
      request.selectionContext,
      request.deferTranslation === true
    );

    sendResponse({ success: true, requestId: request.requestId });
    return true;
  }

  private handleUpdateTranslation(
    request: TranslationRequest,
    sendResponse: (response?: any) => void
  ): boolean {
    const success = this.popupManager.updateTranslation(request);
    sendResponse({ success });
    return true;
  }

  private handleGetSelectedText(
    request: TranslationRequest,
    sendResponse: (response?: any) => void
  ): boolean {
    logger.log("📝 [Content MessageHandler] 收到获取选中文本的消息");
    const selectedText = window.getSelection()?.toString().trim();
    const expectedSelectedText = request.expectedSelectedText;
    logger.log("📋 [Content MessageHandler] 选中的文本", {
      hasText: !!selectedText,
      textLength: selectedText?.length || 0,
    });

    // 只返回选中的文本，不直接显示弹窗
    const selectionEnvelope = selectedText
      ? createSelectionEnvelope(
          selectedText,
          request.includeSelectionContext === true &&
            (!expectedSelectedText ||
              selectedText === expectedSelectedText.trim())
            ? extractSelectionContext(document, window, selectedText)
            : undefined
        )
      : undefined;
    sendResponse({
      success: true,
      selectedText: selectionEnvelope?.text || null,
      selectionContext: selectionEnvelope?.selectionContext,
    });
    return true;
  }
}
