import { sidepanelPendingKey } from "../shared/sidepanelUtils";
import {
  DEFAULT_SETTINGS,
  MESSAGE_TYPES,
  THEME_MODES,
  type ThemeMode,
} from "@/entrypoints/shared/constants";
import { createLogger } from "@/entrypoints/shared/logger";
import { createRequestId } from "@/entrypoints/shared/requestProtocol";
import { SettingsUtils } from "@/entrypoints/shared/settingsUtils";
import { normalizeSelectionPresets, type SelectionPreset } from "@/entrypoints/shared/selectionPresets";
import { canShowOnboarding, dismissOnboarding, markOnboardingSeen, watchOnboardingCompletion } from "@/entrypoints/shared/onboarding";
import {
  FontScaleController,
  applyFontScale,
  handleScopedFontScaleShortcut,
} from "@/entrypoints/shared/fontScale";
import {
  normalizeThemeMode,
  watchSystemTheme,
} from "@/entrypoints/shared/theme";
import type { PopupManager } from "./popupManager";
import { applyPopupTheme } from "./styles";
import {
  createSelectionEnvelope,
  type SelectionContext,
} from "@/entrypoints/shared/selectionContext";
import { extractSelectionContext } from "./selectionContextExtractor";
import {
  collectSelectionShadowRoots,
  getComposedParent,
  getSelectionShadowRoots,
  isNodeInShadowTree,
  readSelectionSnapshot,
  type SelectionSnapshot,
} from "./selectionSnapshot";

import { appendNativeFollowUp, nativeFollowUpSite, type NativeChatSite } from "./nativeFollowUp";

const logger = createLogger("selection-action-bar", "✨");

export interface RectLike {
  top: number;
  bottom: number;
  left: number;
  right: number;
  width: number;
  height: number;
}

export interface ViewportLike {
  width: number;
  height: number;
}

export interface BarDimensions {
  width: number;
  height: number;
}

export interface CalculatePositionOptions {
  selectionRect: RectLike;
  barDimensions?: BarDimensions;
  viewport?: ViewportLike;
  offset?: number;
  edgePadding?: number;
  scrollX?: number;
  scrollY?: number;
}

export interface PositionResult {
  left: number;
  top: number;
  placement: "top" | "bottom";
}

export const DEFAULT_BAR_DIMENSIONS: BarDimensions = {
  width: 190,
  height: 34,
};

export const DEFAULT_OFFSET = 8;
export const DEFAULT_EDGE_PADDING = 8;

/**
 * 校验选中文本是否有效
 */
export function isValidSelectionText(text: string | null | undefined): boolean {
  if (typeof text !== "string") return false;
  return text.trim().length > 0;
}

/**
 * 判断目标元素是否属于可编辑区域（input / textarea / contenteditable）
 */
export function isEditableElement(target: any, includeShadowHosts = isNodeInShadowTree(target)): boolean {
  if (!target) return false;

  let current: any =
    target.nodeType === 3 ? target.parentElement || target.parentNode : target;

  while (current) {
    const tagName = (current.tagName || "").toUpperCase();
    if (tagName === "INPUT" || tagName === "TEXTAREA" || tagName === "SELECT") {
      return true;
    }

    if (
      current.isContentEditable ||
      (typeof current.getAttribute === "function" &&
        (current.getAttribute("contenteditable") === "true" ||
          current.getAttribute("contenteditable") === "" ||
          (includeShadowHosts && current.getAttribute("contenteditable") === "plaintext-only")))
    ) {
      return true;
    }

    current = includeShadowHosts ? getComposedParent(current) : current.parentElement || current.parentNode;
  }

  return false;
}

/**
 * 判断目标元素是否位于人话翻译器的浮窗或操作条内部
 */
export function isInsideTranslatorElement(target: any, includeShadowHosts = isNodeInShadowTree(target)): boolean {
  if (!target) return false;

  let current: any =
    target.nodeType === 3 ? target.parentElement || target.parentNode : target;

  while (current) {
    const classList = current.classList;
    const hasClass = (className: string) => {
      if (classList && typeof classList.contains === "function") {
        return classList.contains(className);
      }
      const classNameStr = current.className || "";
      return (
        typeof classNameStr === "string" &&
        classNameStr.split(/\s+/).includes(className)
      );
    };

    if (
      hasClass("translator-popup") ||
      hasClass("translator-action-bar") ||
      (typeof current.hasAttribute === "function" &&
        current.hasAttribute("data-translator-element"))
    ) {
      return true;
    }

    current = includeShadowHosts ? getComposedParent(current) : current.parentElement || current.parentNode;
  }

  return false;
}

/**
 * 判断整个选区是否位于排除区域（输入框、编辑区或翻译器自身 DOM）内
 */
export function isSelectionInsideExcludedElement(selection: any): boolean {
  if (!selection || selection.rangeCount === 0) return true;
  if (selection.isCollapsed) return true;

  const range = selection.getRangeAt(0);
  if (!range) return true;

  return isRangeInsideExcludedElement(range);
}

function isRangeInsideExcludedElement(range: Range, includeShadowHosts = false): boolean {
  const start = range.startContainer;
  const end = range.endContainer;
  const common = range.commonAncestorContainer;

  if (
    isEditableElement(start, includeShadowHosts) ||
    isEditableElement(end, includeShadowHosts) ||
    isEditableElement(common, includeShadowHosts)
  ) {
    return true;
  }

  if (
    isInsideTranslatorElement(start, includeShadowHosts) ||
    isInsideTranslatorElement(end, includeShadowHosts) ||
    isInsideTranslatorElement(common, includeShadowHosts)
  ) {
    return true;
  }

  return false;
}

/**
 * 纯函数计算快捷操作条的视口绝对定位坐标及方向
 */
export function calculateActionBarPosition(
  options: CalculatePositionOptions
): PositionResult {
  const {
    selectionRect,
    barDimensions = DEFAULT_BAR_DIMENSIONS,
    viewport = {
      width: typeof window !== "undefined" ? window.innerWidth : 1024,
      height: typeof window !== "undefined" ? window.innerHeight : 768,
    },
    offset = DEFAULT_OFFSET,
    edgePadding = DEFAULT_EDGE_PADDING,
    scrollX = 0,
    scrollY = 0,
  } = options;

  const barWidth = barDimensions.width;
  const barHeight = barDimensions.height;
  const vw = Math.max(1, viewport.width);
  const vh = Math.max(1, viewport.height);

  // 水平定位：默认居中于选区
  const centerLeft = selectionRect.left + (selectionRect.width - barWidth) / 2;
  const minLeft = edgePadding;
  const maxLeft = Math.max(edgePadding, vw - barWidth - edgePadding);
  const clampedLeft = Math.min(Math.max(centerLeft, minLeft), maxLeft);

  // 垂直定位：优先出现在选区上方，若上方空间不足则翻转到下方
  const topAbove = selectionRect.top - barHeight - offset;
  const topBelow = selectionRect.bottom + offset;

  let chosenTop: number;
  let placement: "top" | "bottom";

  if (topAbove >= edgePadding) {
    chosenTop = topAbove;
    placement = "top";
  } else if (topBelow + barHeight <= vh - edgePadding) {
    chosenTop = topBelow;
    placement = "bottom";
  } else {
    // 上下都无法完全容纳时的安全兜底
    if (topAbove > 0) {
      chosenTop = Math.max(edgePadding, topAbove);
      placement = "top";
    } else {
      chosenTop = Math.max(
        edgePadding,
        Math.min(topBelow, vh - barHeight - edgePadding)
      );
      placement = "bottom";
    }
  }

  return {
    left: Math.round(clampedLeft + scrollX),
    top: Math.round(chosenTop + scrollY),
    placement,
  };
}

export interface SelectionActionBarCallbacks {
  onTranslatePopup?: (
    text: string,
    selectionContext?: SelectionContext,
    promptTemplate?: string
  ) => void | Promise<void>;
  onOpenSidepanel?: (
    text: string,
    selectionContext?: SelectionContext
  ) => void | Promise<void>;
}

/**
 * 选中文本快捷操作条管理类
 */
export class SelectionActionBar {
  private container: HTMLElement | null = null;
  private currentSelectedText = "";
  private selectionPresets = normalizeSelectionPresets(undefined);
  private nativeDraft: { site: NativeChatSite; url: string } | undefined;
  private nativeNotice: HTMLElement | undefined;
  private nativeNoticeTimer: ReturnType<typeof setTimeout> | undefined;
  private currentSelectionContext: SelectionContext | undefined;
  private contextualSelectionEnabled: boolean =
    DEFAULT_SETTINGS.contextualSelectionEnabled;
  private showSelectionToolbar: boolean =
    DEFAULT_SETTINGS.showSelectionToolbar;
  private showNativeFollowUp: boolean = DEFAULT_SETTINGS.showNativeFollowUp;
  private isVisible = false;
  private themeMode: ThemeMode = THEME_MODES.SYSTEM;
  private settingsCleanup: (() => void) | null = null;
  private systemThemeCleanup: (() => void) | null = null;
  private initialized = false;
  private destroyed = false;
  private cleanupFns: Array<() => void> = [];
  private fontScaleNoticeTimer: ReturnType<typeof setTimeout> | null = null;
  private selectionShadowRoots = new Set<ShadowRoot>();
  private onboardingRequest = 0;
  private readonly fontScaleController = new FontScaleController({
    apply: (value) => {
      if (this.container) applyFontScale(this.container, value);
    },
    persist: (value) =>
      SettingsUtils.setFontScalePercent(value),
    onPersistError: (error) => {
      logger.error("保存快捷操作条字体大小失败:", error);
      this.showFontScaleSaveError();
    },
  });

  constructor(
    private popupManager?: PopupManager,
    private customCallbacks?: SelectionActionBarCallbacks,
    options?: { showSelectionToolbar?: boolean; showNativeFollowUp?: boolean }
  ) {
    if (options?.showSelectionToolbar !== undefined) {
      this.showSelectionToolbar = options.showSelectionToolbar;
    }
    this.showNativeFollowUp = options?.showNativeFollowUp ?? this.showSelectionToolbar;
  }

  public init(
    targetDocument: Document = document,
    targetWindow: Window = window
  ): void {
    if (this.initialized || this.destroyed) return;
    this.initialized = true;

    this.setupEventListeners(targetDocument, targetWindow);
    this.initTheme();
    this.cleanupFns.push(watchOnboardingCompletion(() => {
      ++this.onboardingRequest;
      this.removeOnboardingHint();
    }));
    logger.log("SelectionActionBar 初始化完成");
  }

  public getIsVisible(): boolean {
    return this.isVisible;
  }

  public getSelectedText(): string {
    return this.currentSelectedText;
  }

  public getContainer(): HTMLElement | null {
    return this.container;
  }

  public getShowSelectionToolbar(): boolean {
    return this.showSelectionToolbar;
  }

  public setShowSelectionToolbar(enabled: boolean): void {
    if (this.showSelectionToolbar === enabled) return;
    this.showSelectionToolbar = enabled;
    if (this.isVisible) this.hide();
  }

  /**
   * 显示操作条
   */
  public show(
    text: string,
    rect: RectLike,
    targetWindow?: Window,
    targetDocument?: Document,
    selectionSnapshot?: SelectionSnapshot
  ): void {
    if (this.destroyed) return;
    if (!isValidSelectionText(text)) {
      this.hide();
      return;
    }

    const doc =
      targetDocument || (typeof document !== "undefined" ? document : undefined);
    if (!doc) return;
    const onboardingRequest = ++this.onboardingRequest;
    this.removeOnboardingHint();

    const win =
      targetWindow || (typeof window !== "undefined" ? window : undefined);
    const site = this.showNativeFollowUp && win?.location
      ? nativeFollowUpSite(win, doc)
      : undefined;
    if (!this.showSelectionToolbar && !site) {
      this.hide();
      return;
    }

    const envelope = createSelectionEnvelope(
      text,
      this.showSelectionToolbar && this.contextualSelectionEnabled && win
        ? selectionSnapshot
          ? extractSelectionContext(doc, win, text, selectionSnapshot)
          : extractSelectionContext(doc, win, text)
        : undefined
    );
    this.currentSelectedText = envelope.text;
    this.currentSelectionContext = envelope.selectionContext;
    const bar = this.ensureContainer(doc);
    this.nativeDraft = site && win ? { site, url: win.location.href } : undefined;
    const followUp = bar.querySelector<HTMLElement>(".translator-native-follow-up");
    if (followUp) followUp.style.display = this.nativeDraft ? "inline-flex" : "none";
    const general = bar.querySelector<HTMLElement>(".translator-general-actions");
    if (general) general.style.display = this.showSelectionToolbar ? "inline-flex" : "none";
    const divider = bar.querySelector<HTMLElement>(".translator-native-divider");
    if (divider) divider.style.display = this.showSelectionToolbar ? "" : "none";
    bar.style.display = "inline-flex";
    const viewport: ViewportLike = {
      width: win?.innerWidth || 1024,
      height: win?.innerHeight || 768,
    };

    // 测量或估算尺寸
    const barWidth = bar.offsetWidth || DEFAULT_BAR_DIMENSIONS.width;
    const barHeight = bar.offsetHeight || DEFAULT_BAR_DIMENSIONS.height;

    const pos = calculateActionBarPosition({
      selectionRect: rect,
      barDimensions: { width: barWidth, height: barHeight },
      viewport,
    });

    bar.style.left = `${pos.left}px`;
    bar.style.top = `${pos.top}px`;
    bar.setAttribute("data-placement", pos.placement);
    applyPopupTheme(bar, this.themeMode);

    this.isVisible = true;
    if (this.showSelectionToolbar) void this.showOnboardingHint(bar, rect, viewport, onboardingRequest);
    logger.log("显示快捷操作条", { textLength: text.length, pos });
  }

  private removeOnboardingHint(): void {
    this.container?.querySelector(".translator-onboarding-hint")?.remove();
    if (this.container) {
      this.container.style.flexDirection = "";
      this.container.style.alignItems = "";
      this.container.style.maxWidth = "";
    }
  }

  private async showOnboardingHint(bar: HTMLElement, rect: RectLike, viewport: ViewportLike, request: number): Promise<void> {
    if (!(await canShowOnboarding("selection")) || this.destroyed || !this.isVisible || request !== this.onboardingRequest) return;
    const hint = bar.ownerDocument.createElement("div");
    hint.className = "translator-onboarding-hint";
    hint.setAttribute("role", "status");
    const text = bar.ownerDocument.createElement("span");
    text.textContent = "点「浮窗翻译」，人话解释就在选区旁。";
    const close = bar.ownerDocument.createElement("button");
    close.type = "button";
    close.className = "translator-action-btn";
    close.setAttribute("aria-label", "关闭新手引导");
    close.textContent = "×";
    close.addEventListener("click", event => {
      event.stopPropagation();
      this.removeOnboardingHint();
      void dismissOnboarding().catch(() => {});
    });
    hint.append(text, close);
    bar.appendChild(hint);
    bar.style.flexDirection = "column";
    bar.style.alignItems = "stretch";
    bar.style.maxWidth = `${Math.max(1, viewport.width - 16)}px`;
    const pos = calculateActionBarPosition({
      selectionRect: rect,
      barDimensions: { width: bar.offsetWidth || DEFAULT_BAR_DIMENSIONS.width, height: bar.offsetHeight || DEFAULT_BAR_DIMENSIONS.height },
      viewport,
    });
    bar.style.left = `${pos.left}px`;
    bar.style.top = `${pos.top}px`;
    bar.setAttribute("data-placement", pos.placement);
    void markOnboardingSeen("selection").catch(() => {});
  }

  /**
   * 隐藏操作条
   */
  public hide(): void {
    ++this.onboardingRequest;
    this.removeOnboardingHint();
    this.closePresetsMenu();
    if (!this.isVisible && (!this.container || this.container.style.display === "none")) {
      return;
    }

    if (this.container) {
      this.container.style.display = "none";
    }
    this.isVisible = false;
    this.currentSelectedText = "";
    this.nativeDraft = undefined;
    this.currentSelectionContext = undefined;
    logger.log("隐藏快捷操作条");
  }

  /**
   * 销毁并清理事件
   */
  public destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.hide();
    this.cleanupFns.forEach((fn) => fn());
    this.cleanupFns = [];
    this.selectionShadowRoots.clear();
    this.settingsCleanup?.();
    this.settingsCleanup = null;
    this.systemThemeCleanup?.();
    this.systemThemeCleanup = null;
    if (this.fontScaleNoticeTimer) {
      clearTimeout(this.fontScaleNoticeTimer);
      this.fontScaleNoticeTimer = null;
    }

    clearTimeout(this.nativeNoticeTimer);
    this.nativeNotice?.remove();
    if (this.container) {
      this.container.remove();
      this.container = null;
    }
    this.initialized = false;
  }

  private showFontScaleSaveError(): void {
    const container = this.container;
    if (!container) return;
    let notice = container.querySelector(
      ".translator-font-scale-toast"
    ) as HTMLElement | null;
    if (!notice) {
      notice = document.createElement("div");
      notice.className = "translator-font-scale-toast";
      notice.setAttribute("role", "status");
      notice.setAttribute("aria-live", "polite");
      container.appendChild(notice);
    }
    notice.textContent = "字体大小保存失败";
    if (this.fontScaleNoticeTimer) clearTimeout(this.fontScaleNoticeTimer);
    this.fontScaleNoticeTimer = setTimeout(() => notice?.remove(), 3000);
  }

  private ensureContainer(targetDocument: Document = document): HTMLElement {
    if (this.container && targetDocument.body.contains(this.container)) {
      return this.container;
    }

    if (this.container) {
      this.container.remove();
    }

    const bar = targetDocument.createElement("div");
    bar.className = "translator-action-bar";
    bar.setAttribute("data-translator-element", "true");
    bar.setAttribute("role", "toolbar");
    bar.setAttribute("aria-label", "人话翻译快捷操作");
    bar.tabIndex = -1;
    bar.style.display = "none";

    bar.innerHTML = `
      <span class="translator-general-actions" style="display:inline-flex;align-items:center;gap:3px">
      <button
        type="button"
        class="translator-action-btn translator-action-btn-popup"
        title="在悬浮窗中人话翻译"
        aria-label="浮窗翻译"
      >
        <span class="translator-action-text">浮窗翻译</span>
      </button>
      <span class="translator-preset-actions" style="display:inline-flex;align-items:center;gap:3px"></span>
      <span class="translator-action-divider" aria-hidden="true"></span>
      <button
        type="button"
        class="translator-action-btn translator-action-btn-sidepanel"
        title="在侧边栏中继续人话追问"
        aria-label="侧边栏追问"
      >
        <span class="translator-action-text">侧边栏追问</span>
      </button>
      <span class="translator-action-divider" aria-hidden="true"></span>
      <button
        type="button"
        class="translator-action-btn translator-action-btn-copy"
        title="复制选中文本"
        aria-label="复制"
      >
        <span class="translator-action-text">复制</span>
      </button>
      </span>
      <span class="translator-native-follow-up" style="display:none;align-items:center;gap:3px">
        <span class="translator-action-divider translator-native-divider" aria-hidden="true"></span>
        <button type="button" class="translator-action-btn translator-action-btn-native"
          title="把选中文字加入当前对话的输入框，不自动发送">追问</button>
      </span>
    `;

    // 防止在操作条上点击时导致选区被浏览器清空
    bar.addEventListener("mousedown", (e) => {
      bar.focus({ preventScroll: true });
      e.preventDefault();
      e.stopPropagation();
    });

    bar.addEventListener("mouseup", (e) => {
      e.stopPropagation();
    });

    // 绑定按钮点击逻辑
    const popupBtn = bar.querySelector(".translator-action-btn-popup");
    popupBtn?.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      void this.handleTranslatePopupClick();
    });

    const sidepanelBtn = bar.querySelector(".translator-action-btn-sidepanel");
    sidepanelBtn?.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      void this.handleOpenSidepanelClick();
    });

    const copyBtn = bar.querySelector(".translator-action-btn-copy");
    copyBtn?.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      void this.handleCopyClick(copyBtn as HTMLButtonElement);
    });

    const nativeBtn = bar.querySelector<HTMLButtonElement>(".translator-action-btn-native");
    nativeBtn?.addEventListener("click", async (e) => {
      e.preventDefault();
      e.stopPropagation();
      const draft = this.nativeDraft;
      const text = this.currentSelectedText;
      if (!draft || targetDocument.location?.href !== draft.url || !text.trim()) {
        this.hide();
        return;
      }
      this.hide();
      if (!(await appendNativeFollowUp(targetDocument, draft.site, text)) && !this.destroyed) {
        this.showNativeDraftError(targetDocument);
      }
    });

    targetDocument.body.appendChild(bar);
    applyFontScale(bar, this.fontScaleController.getValue());
    this.container = bar;
    this.renderPresets();
    return bar;
  }

  private closePresetsMenu(): void {
    const menu = this.container?.querySelector<HTMLElement>(".translator-presets-menu");
    if (menu) menu.style.display = "none";
    this.container?.querySelector(".translator-presets-more")?.setAttribute("aria-expanded", "false");
  }

  private renderPresets(): void {
    const host = this.container?.querySelector<HTMLElement>(".translator-preset-actions");
    if (!host) return;
    host.replaceChildren();
    const presets = this.selectionPresets.filter(item => item.name.trim() && item.prompt.trim());
    const doc = host.ownerDocument;
    const makeButton = (preset: SelectionPreset, inMenu = false) => {
      const button = doc.createElement("button");
      button.type = "button";
      button.className = "translator-action-btn translator-preset-btn";
      button.textContent = preset.name.trim();
      button.title = preset.name.trim();
      button.setAttribute("aria-label", preset.name.trim());
      if (inMenu) button.setAttribute("role", "menuitem");
      button.addEventListener("click", event => {
        event.preventDefault();
        event.stopPropagation();
        void this.handleTranslatePopupClick(preset.prompt);
      });
      return button;
    };
    presets.slice(0, 2).forEach(preset => host.appendChild(makeButton(preset)));
    if (presets.length <= 2) return;
    const more = doc.createElement("button");
    more.type = "button";
    more.className = "translator-action-btn translator-presets-more";
    more.textContent = "更多";
    more.setAttribute("aria-haspopup", "menu");
    more.setAttribute("aria-expanded", "false");
    const menu = doc.createElement("div");
    menu.className = "translator-presets-menu";
    menu.setAttribute("role", "menu");
    menu.setAttribute("aria-label", "更多预设提示词");
    menu.style.display = "none";
    presets.slice(2).forEach(preset => menu.appendChild(makeButton(preset, true)));
    more.addEventListener("click", event => {
      event.preventDefault();
      event.stopPropagation();
      const open = more.getAttribute("aria-expanded") !== "true";
      more.setAttribute("aria-expanded", String(open));
      menu.style.display = open ? "flex" : "none";
      if (open) menu.querySelector<HTMLButtonElement>("button")?.focus({ preventScroll: true });
    });
    menu.addEventListener("keydown", event => {
      if (event.key === "Escape") {
        event.stopPropagation();
        this.closePresetsMenu();
        more.focus({ preventScroll: true });
      }
    });
    host.append(more, menu);
  }

  private showNativeDraftError(doc: Document): void {
    const notice = doc.createElement("div");
    notice.className = "translator-font-scale-toast";
    applyPopupTheme(notice, this.themeMode);
    notice.style.position = "fixed";
    notice.style.zIndex = "2147483647";
    notice.setAttribute("data-translator-element", "true");
    notice.setAttribute("role", "status");
    notice.textContent = "没能加入输入框，可以重新选中文字后复制。";
    doc.body.appendChild(notice);
    this.nativeNotice?.remove();
    this.nativeNotice = notice;
    clearTimeout(this.nativeNoticeTimer);
    this.nativeNoticeTimer = setTimeout(() => notice.remove(), 3000);
  }

  private async handleTranslatePopupClick(promptTemplate?: string): Promise<void> {
    const text = this.currentSelectedText;
    const selectionContext = this.currentSelectionContext;
    this.hide();

    if (!isValidSelectionText(text)) return;

    logger.log("触发浮窗翻译", { textLength: text.length });

    if (this.customCallbacks?.onTranslatePopup) {
      await this.customCallbacks.onTranslatePopup(text, selectionContext, promptTemplate);
      return;
    }

    if (this.popupManager) {
      const requestId = createRequestId();

      try {
        const settings = await SettingsUtils.getSettings();
        const useContext = Boolean(
          settings.contextualSelectionEnabled && selectionContext
        );
        this.popupManager.showPopup(
          text,
          requestId,
          false,
          useContext ? selectionContext : undefined,
          false,
          undefined,
          promptTemplate
        );
        const response = await browser.runtime.sendMessage({
          action: MESSAGE_TYPES.TRANSLATE,
          requestId,
          text,
          selectionContext: useContext ? selectionContext : undefined,
          thinkingEnabled: settings.thinkingEnabled ?? false,
          prismMode: promptTemplate ? false : settings.prismModeEnabled ?? false,
          ...(promptTemplate ? { promptTemplate, bypassJargonVault: true } : {}),
        });
        if (response?.success === false) {
          this.popupManager.updateTranslation({ action: MESSAGE_TYPES.UPDATE_CONTENT_TRANSLATION, requestId, error: response.error || "翻译失败，请重试", done: true });
        }
      } catch (error) {
        logger.error("触发浮窗翻译失败:", error);
        this.popupManager.updateTranslation({ action: MESSAGE_TYPES.UPDATE_CONTENT_TRANSLATION, requestId, error: "翻译失败，请重试", done: true });
      }
    }
  }

  /**
   * 按住 Alt/Option 划词后直接在鼠标落点原位唤起翻译浮窗
   */
  public async triggerInstantAltTranslation(
    text: string,
    mousePosition: { left: number; top: number },
    win?: Window,
    doc?: Document,
    selectionSnapshot?: SelectionSnapshot
  ): Promise<void> {
    if (!isValidSelectionText(text)) return;
    logger.log("按住 Alt/Option 划选即译触发", {
      textLength: text.length,
      mousePosition,
    });

    const targetDoc =
      doc || (typeof document !== "undefined" ? document : undefined);
    const targetWin =
      win || (typeof window !== "undefined" ? window : undefined);

    const envelope = createSelectionEnvelope(
      text,
      this.contextualSelectionEnabled && targetDoc && targetWin
        ? selectionSnapshot
          ? extractSelectionContext(targetDoc, targetWin, text, selectionSnapshot)
          : extractSelectionContext(targetDoc, targetWin, text)
        : undefined
    );
    const selectionContext = envelope.selectionContext;

    if (this.customCallbacks?.onTranslatePopup) {
      await this.customCallbacks.onTranslatePopup(text, selectionContext);
      return;
    }

    if (this.popupManager) {
      const requestId = createRequestId();
      try {
        const settings = await SettingsUtils.getSettings();
        const useContext = Boolean(
          settings.contextualSelectionEnabled && selectionContext
        );

        this.popupManager.showPopup(
          text,
          requestId,
          false,
          useContext ? selectionContext : undefined,
          false,
          mousePosition
        );

        await browser.runtime.sendMessage({
          action: MESSAGE_TYPES.TRANSLATE,
          requestId,
          text,
          selectionContext: useContext ? selectionContext : undefined,
          thinkingEnabled: settings.thinkingEnabled ?? false,
          prismMode: settings.prismModeEnabled ?? false,
        });
      } catch (error) {
        logger.error("Alt 即选即译发送请求失败:", error);
      }
    }
  }

  private async handleOpenSidepanelClick(): Promise<void> {
    const text = this.currentSelectedText;
    const selectionContext = this.currentSelectionContext;
    this.hide();

    if (!isValidSelectionText(text)) return;

    logger.log("触发侧边栏追问", { textLength: text.length });

    if (this.customCallbacks?.onOpenSidepanel) {
      await this.customCallbacks.onOpenSidepanel(text, selectionContext);
      return;
    }

    try {
      const settings = await SettingsUtils.getSettings();
      const contextToSend = settings.contextualSelectionEnabled
        ? selectionContext
        : undefined;
      const envelopeId = createRequestId();
      const ownerTabId = (await browser.runtime.sendMessage({ action: "sidepanelTabId" }))?.tabId;
      if (typeof browser !== "undefined" && browser?.storage?.local) {
        await browser.storage.local.set({
          [sidepanelPendingKey("pendingSidepanelText", ownerTabId)]: {
            tabId: ownerTabId,
            text,
            selectionContext: contextToSend,
            envelopeId,
            timestamp: Date.now(),
          },
        });
      }

      if (typeof browser !== "undefined" && browser?.runtime?.sendMessage) {
        await browser.runtime.sendMessage({
          action: MESSAGE_TYPES.OPEN_SIDEPANEL,
        });
        void browser.runtime
          .sendMessage({
            action: "sendToSidepanel",
            text,
            selectionContext: contextToSend,
            envelopeId,
          })
          .catch(() => {});
      }
    } catch (error) {
      logger.error("触发侧边栏追问失败:", error);
    }
  }

  private async handleCopyClick(button?: HTMLButtonElement): Promise<void> {
    const text = this.currentSelectedText;
    if (!isValidSelectionText(text)) return;

    const copied = await this.copyTextToClipboard(text);
    if (!copied) {
      logger.error("复制选中文本失败", { textLength: text.length });
      this.hide();
      return;
    }

    logger.log("复制选中文本成功", { textLength: text.length });

    // 按钮反馈「已复制」，短暂停留后收起操作条并还原文案
    const textEl = button?.querySelector<HTMLSpanElement>(
      ".translator-action-text"
    );
    if (textEl) textEl.textContent = "已复制 ✓";
    window.setTimeout(() => {
      if (textEl) textEl.textContent = "复制";
      this.hide();
    }, 500);
  }

  private async copyTextToClipboard(text: string): Promise<boolean> {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch (error) {
      logger.warn("navigator.clipboard 写入失败，尝试 execCommand 兜底:", error);
    }

    try {
      const textarea = document.createElement("textarea");
      textarea.value = text;
      textarea.setAttribute("readonly", "");
      textarea.style.position = "fixed";
      textarea.style.opacity = "0";
      document.body.appendChild(textarea);
      textarea.select();
      const ok = document.execCommand("copy");
      textarea.remove();
      return ok;
    } catch (error) {
      logger.error("execCommand 复制失败:", error);
      return false;
    }
  }

  private setupEventListeners(
    doc: Document,
    win: Window
  ): void {
    const eventPath = (event: MouseEvent): EventTarget[] =>
      typeof event.composedPath === "function" ? event.composedPath() : [event.target!];
    const isToolbarEvent = (path: EventTarget[]): boolean =>
      Boolean(this.container && path.some((target) =>
        target === this.container ||
        ((target as Node)?.nodeType && this.container!.contains(target as Node))
      ));
    const isExcludedEvent = (path: EventTarget[]): boolean =>
      path.some((target) => isEditableElement(target, true) || isInsideTranslatorElement(target, true));
    let selectionStartedInExcludedElement = false;
    let pointerStartedInShadow = false;
    let shadowMouseUpTimer: ReturnType<typeof setTimeout> | undefined;
    const handleMouseUp = (e: MouseEvent) => {
      const path = eventPath(e);
      // 若在操作条自身内部松开，不做响应
      if (isToolbarEvent(path)) {
        return;
      }
      const pointerRoots = new Set<ShadowRoot>(pointerStartedInShadow ? this.selectionShadowRoots : []);
      collectSelectionShadowRoots(path, pointerRoots);
      pointerStartedInShadow = false;
      // Form-control selections inside shadow roots can retain a stale native DOM Range.
      if (pointerRoots.size && (selectionStartedInExcludedElement || isExcludedEvent(path))) {
        clearTimeout(shadowMouseUpTimer);
        this.hide();
        return;
      }

      const isAltKey = Boolean(e.altKey);
      const mousePosition = {
        left: e.clientX,
        top: e.clientY,
      };

      // 等待浏览器的 selection 变更同步
      const handleSelection = () => {
        const selection = win.getSelection();
        const roots = getSelectionShadowRoots(selection, pointerRoots);
        let snapshot: SelectionSnapshot | undefined;
        let text: string;
        if (roots.size) {
          this.selectionShadowRoots = roots;
          snapshot = readSelectionSnapshot(doc, win, roots);
          if (!snapshot || isRangeInsideExcludedElement(snapshot.range, true)) {
            if (this.isVisible) this.hide();
            return;
          }
          text = snapshot.text;
        } else {
          // Preserve the pre-shadow selection path, including its first-range/multi-range behavior.
          if (!selection || isSelectionInsideExcludedElement(selection)) {
            if (this.isVisible) this.hide();
            return;
          }
          text = selection.toString().trim();
        }
        if (!isValidSelectionText(text)) {
          if (this.isVisible) {
            this.hide();
          }
          return;
        }

        const range = snapshot ? snapshot.range : selection!.getRangeAt(0);
        const rect = range.getBoundingClientRect();
        if (rect.width === 0 && rect.height === 0) {
          if (this.isVisible) {
            this.hide();
          }
          return;
        }

        // 如果用户按住了 Alt/Option 键，跳过操作条直接在鼠标落点原位唤起翻译浮窗
        if (isAltKey) {
          if (this.isVisible) {
            this.hide();
          }
          if (snapshot) void this.triggerInstantAltTranslation(text, mousePosition, win, doc, snapshot);
          else void this.triggerInstantAltTranslation(text, mousePosition, win, doc);
          return;
        }

        if (snapshot) this.show(text, rect, win, doc, snapshot);
        else this.show(text, rect, win, doc);
      };
      if (pointerRoots.size) {
        clearTimeout(shadowMouseUpTimer);
        shadowMouseUpTimer = setTimeout(() => {
          shadowMouseUpTimer = undefined;
          handleSelection();
        }, 10);
      } else {
        setTimeout(handleSelection, 10);
      }
    };

    const handleMouseDown = (e: MouseEvent) => {
      const path = eventPath(e);
      if (isToolbarEvent(path)) return;
      this.selectionShadowRoots.clear();
      collectSelectionShadowRoots(path, this.selectionShadowRoots);
      pointerStartedInShadow = this.selectionShadowRoots.size > 0;
      selectionStartedInExcludedElement = pointerStartedInShadow && isExcludedEvent(path);
      if (shadowMouseUpTimer !== undefined) {
        clearTimeout(shadowMouseUpTimer);
        shadowMouseUpTimer = undefined;
      }
      // 点击外部空白区域隐藏
      if (this.container && !this.container.contains(e.target as Node)) {
        this.hide();
      }
    };

    const handleScroll = () => {
      if (this.isVisible) {
        this.hide();
      }
    };

    const handleResize = () => {
      if (this.isVisible) {
        this.hide();
      }
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (
        handleScopedFontScaleShortcut(e, this.container, (action) =>
          this.fontScaleController.perform(action)
        )
      ) {
        return;
      }
      if (e.key === "Escape" && this.isVisible) {
        this.hide();
      }
    };

    const handleSelectionChange = () => {
      if (this.isVisible && doc.activeElement && this.container?.contains(doc.activeElement)) return;
      const selection = win.getSelection();
      const roots = getSelectionShadowRoots(selection);
      const anchor = selection?.anchorNode;
      const pointsToKnownHost = Boolean(selection && anchor && [...this.selectionShadowRoots].some(({ host }) =>
        anchor === host || anchor.childNodes?.[selection.anchorOffset] === host ||
        anchor.childNodes?.[selection.anchorOffset - 1] === host
      ));
      if (!roots.size && selection?.isCollapsed && selection.toString().trim() && pointsToKnownHost) {
        this.selectionShadowRoots.forEach((root) => roots.add(root));
      }
      const snapshot = roots.size ? readSelectionSnapshot(doc, win, roots) : undefined;
      const shouldHide = roots.size
        ? !snapshot || isRangeInsideExcludedElement(snapshot.range, true)
        : !selection || !selection.toString().trim();
      if (shouldHide) {
        if (this.isVisible) {
          this.hide();
        }
      }
    };

    win.addEventListener("mouseup", handleMouseUp);
    doc.addEventListener("mousedown", handleMouseDown);
    win.addEventListener("scroll", handleScroll, { capture: true, passive: true });
    win.addEventListener("resize", handleResize, { passive: true });
    doc.addEventListener("keydown", handleKeyDown);
    doc.addEventListener("selectionchange", handleSelectionChange);

    this.cleanupFns.push(() => {
      if (shadowMouseUpTimer !== undefined) clearTimeout(shadowMouseUpTimer);
      win.removeEventListener("mouseup", handleMouseUp);
      doc.removeEventListener("mousedown", handleMouseDown);
      win.removeEventListener("scroll", handleScroll, { capture: true });
      win.removeEventListener("resize", handleResize);
      doc.removeEventListener("keydown", handleKeyDown);
      doc.removeEventListener("selectionchange", handleSelectionChange);
    });
  }

  private initTheme(): void {
    void SettingsUtils.getSettings().then((settings) => {
      if (this.destroyed) return;
      this.setThemeMode(normalizeThemeMode(settings.theme));
      this.fontScaleController.hydrate(settings.fontScalePercent);
      this.contextualSelectionEnabled =
        settings.contextualSelectionEnabled === true;
      this.selectionPresets = normalizeSelectionPresets(settings.selectionPresets);
      this.renderPresets();
      const nativeChanged = this.showNativeFollowUp !== settings.showNativeFollowUp;
      this.showNativeFollowUp = settings.showNativeFollowUp;
      this.setShowSelectionToolbar(settings.showSelectionToolbar);
      if (nativeChanged && this.isVisible) this.hide();
    });

    this.settingsCleanup = SettingsUtils.onSettingsChanged((settings) => {
      if (this.destroyed) return;
      this.setThemeMode(normalizeThemeMode(settings.theme));
      this.fontScaleController.syncExternal(settings.fontScalePercent);
      this.contextualSelectionEnabled =
        settings.contextualSelectionEnabled === true;
      this.selectionPresets = normalizeSelectionPresets(settings.selectionPresets);
      this.renderPresets();
      const nativeChanged = this.showNativeFollowUp !== settings.showNativeFollowUp;
      this.showNativeFollowUp = settings.showNativeFollowUp;
      this.setShowSelectionToolbar(settings.showSelectionToolbar);
      if (nativeChanged && this.isVisible) this.hide();
    });
  }

  public setThemeMode(mode: ThemeMode): void {
    if (this.destroyed) return;
    this.themeMode = normalizeThemeMode(mode);
    this.systemThemeCleanup?.();
    this.systemThemeCleanup = null;

    if (this.container) {
      applyPopupTheme(this.container, this.themeMode);
    }

    this.systemThemeCleanup = watchSystemTheme(
      this.themeMode,
      (resolvedTheme) => {
        if (!this.container) return;
        applyPopupTheme(
          this.container,
          this.themeMode,
          resolvedTheme === THEME_MODES.DARK
        );
      }
    );
  }
}
