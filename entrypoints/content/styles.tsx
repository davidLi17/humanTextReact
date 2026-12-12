import { MARKDOWN_STYLES } from "../../shared/styles/markdown";
import {
  applyTheme,
} from "@/entrypoints/shared/theme";
import type { ThemeMode } from "@/entrypoints/shared/constants";

export const LIGHT_PALETTE = `
  --ht-accent: #B45435;
  --ht-accent-hover: #9A4529;
  --ht-surface: #FAFAFA;
  --ht-card: #FFFFFF;
  --ht-overlay: #FFFFFF;
  --ht-line: #E9E9E9;
  --ht-hover-line: #DEDEDE;
  --ht-strong: #CFCFCF;
  --ht-divider: rgba(22,22,22,.05);
  --ht-text: #161616;
  --ht-muted: #70696B;
  --ht-aux: #91888B;
  --ht-placeholder: #B2ACAE;
  --ht-selected: #F6DED7;
  --ht-action: #A35035;
  --ht-link: #184F95;
  --ht-hover: #F4F4F4;
  --ht-focus: rgba(20,20,19,.45);
  --ht-danger: #C0392B;
  --ht-shadow: 0 4px 18px rgba(20,20,19,.10), 0 1px 3px rgba(20,20,19,.05);
  color-scheme: light;
  --ht-font: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", "Noto Sans SC", sans-serif;
`;

export const DARK_PALETTE = `
  --ht-accent-hover: #C46343;
  --ht-surface: #1F1F1F;
  --ht-card: #232323;
  --ht-overlay: #282828;
  --ht-line: rgba(255,255,255,.09);
  --ht-hover-line: rgba(255,255,255,.18);
  --ht-strong: rgba(255,255,255,.30);
  --ht-divider: rgba(255,255,255,.06);
  --ht-text: #FDFDFD;
  --ht-muted: #BEB6B8;
  --ht-aux: #9C9395;
  --ht-placeholder: #776F71;
  --ht-selected: #48261B;
  --ht-action: #EAA088;
  --ht-link: #8AB4F8;
  --ht-hover: #323232;
  --ht-focus: rgba(250,249,245,.60);
  --ht-danger: #FF998E;
  --ht-shadow: 0 4px 16px rgba(0,0,0,.30), 0 1px 3px rgba(0,0,0,.14);
  color-scheme: dark;
`;

export const POPUP_STYLES = /*css*/ `
  .translator-popup,
  .translator-action-bar,
  .translator-font-scale-toast[data-theme] {
    ${LIGHT_PALETTE}
    color: var(--ht-text);
    font-family: var(--ht-font);
  }

  .translator-popup[data-theme="dark"],
  .translator-action-bar[data-theme="dark"],
  .translator-font-scale-toast[data-theme="dark"] {
    ${DARK_PALETTE}
  }

  @keyframes translatorFadeIn {
    from { opacity: 0; }
    to { opacity: 1; }
  }

  .translator-popup button,
  .translator-action-bar button {
    font-family: var(--ht-font);
    transition: all 120ms ease;
  }

  .translator-popup button:focus-visible,
  .translator-action-bar button:focus-visible {
    outline: 2px solid var(--ht-focus);
    outline-offset: 2px;
  }

  .translator-popup :is(
    .translator-sidepanel-btn, .translator-vault-btn, .translator-theme-trigger,
    .translator-close-btn, .translator-copy-original-btn, .translator-copy-corporate-btn,
    .translator-regenerate-btn, .translator-stop-btn, .translator-retry-btn,
    .translator-jargon-cancel-btn, .translator-text-only-btn, .translator-sidepanel-jargon-btn
  ) {
    background: var(--ht-card);
    border: 1px solid var(--ht-line);
    border-radius: 8px;
    color: var(--ht-text);
    cursor: pointer;
  }

  .translator-popup :is(
    .translator-sidepanel-btn, .translator-vault-btn, .translator-theme-trigger,
    .translator-close-btn, .translator-copy-original-btn, .translator-copy-corporate-btn,
    .translator-regenerate-btn, .translator-stop-btn, .translator-retry-btn,
    .translator-jargon-cancel-btn, .translator-text-only-btn, .translator-sidepanel-jargon-btn
  ):hover:not(:disabled) {
    background: var(--ht-hover);
    border-color: var(--ht-hover-line);
  }

  .translator-popup :is(.translator-copy-btn, .translator-jargon-save-btn, .translator-context-btn) {
    background: var(--ht-accent);
    color: #FFFFFF;
    border: none;
    border-radius: 9999px;
    font-weight: 500;
    cursor: pointer;
  }

  .translator-popup :is(.translator-copy-btn, .translator-jargon-save-btn, .translator-context-btn):hover:not(:disabled) {
    background: var(--ht-accent-hover);
  }

  .translator-popup :is(input, textarea)::placeholder {
    color: var(--ht-placeholder);
  }

  .translator-popup {
    --ht-font-scale: 1;
    position: fixed;
    z-index: 10000;
    background: var(--ht-overlay);
    animation: translatorFadeIn 150ms ease;
    border-radius: 12px;
    box-shadow: var(--ht-shadow);
    display: flex;
    flex-direction: column;
    max-width: none;
    min-width: 320px;
    max-height: 85vh;
    cursor: default;
    width: 420px;
    overflow: hidden;
    border: 1px solid var(--ht-line);
    font-size: calc(16px * var(--ht-font-scale, 1));
    outline: none;
  }

  .translator-popup::after {
    content: "";
    position: absolute;
    top: 0;
    right: 0;
    width: 15px;
    height: 100%;
    cursor: e-resize;
    z-index: 2;
  }

  .translator-popup::before {
    content: "";
    position: absolute;
    top: 0;
    left: 0;
    width: 15px;
    height: 100%;
    cursor: w-resize;
    z-index: 2;
  }

  .translator-popup .translator-header {
    position: sticky;
    top: 0;
    z-index: 3;
    display: flex;
    justify-content: space-between;
    align-items: center;
    padding: 16px 20px;
    background: var(--ht-overlay);
    border-bottom: 1px solid var(--ht-divider);
    border-radius: 12px 12px 0 0;
    cursor: grab;
    user-select: none;
  }

  .translator-popup .translator-header:active {
    cursor: grabbing;
  }

  .translator-popup .translator-title {
    font-weight: 600;
    color: var(--ht-text);
    font-size: calc(15px * var(--ht-font-scale, 1));
  }

  .translator-popup .translator-header-actions {
    display: flex;
    align-items: center;
    gap: 6px;
    cursor: default;
  }

  .translator-popup .translator-sidepanel-btn,
  .translator-popup .translator-vault-btn {
    padding: 3px 8px;
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: calc(12px * var(--ht-font-scale, 1));
    font-weight: 500;
  }

  .translator-popup .translator-vault-btn:disabled {
    opacity: 0.55;
    cursor: not-allowed;
    transform: none;
  }

  .translator-jargon-editor {
    flex: 1;
    overflow-y: auto;
    padding: 18px 20px 20px;
    display: flex;
    flex-direction: column;
    gap: 12px;
    color: var(--ht-text);
    font-size: calc(13px * var(--ht-font-scale, 1));
  }

  .translator-jargon-editor-title {
    font-size: calc(15px * var(--ht-font-scale, 1));
    font-weight: 650;
    margin-bottom: 2px;
  }

  .translator-jargon-field {
    display: flex;
    flex-direction: column;
    gap: 5px;
  }

  .translator-jargon-field > span {
    color: var(--ht-muted);
    font-size: calc(12px * var(--ht-font-scale, 1));
    font-weight: 600;
  }

  .translator-jargon-field input,
  .translator-jargon-field textarea {
    width: 100%;
    box-sizing: border-box;
    border: 1px solid var(--ht-line);
    border-radius: 8px;
    background: var(--ht-card);
    color: var(--ht-text);
    padding: 8px 9px;
    font: inherit;
    line-height: 1.5;
    resize: vertical;
    transition: border-color 120ms ease;
  }

  .translator-jargon-field input:focus,
  .translator-jargon-field textarea:focus {
    outline: none;
    border-color: var(--ht-strong);
  }

  .translator-jargon-editor-error {
    min-height: 1.4em;
    color: var(--ht-danger);
    line-height: 1.4;
  }

  .translator-jargon-editor-actions {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
    margin-top: 2px;
  }

  .translator-jargon-editor-actions button {
    padding: 7px 12px;
    font: inherit;
    cursor: pointer;
  }

  .translator-jargon-editor-actions button:disabled {
    opacity: 0.55;
    cursor: not-allowed;
  }

  .translator-popup .translator-close-btn {
    cursor: pointer;
    padding: 6px;
    color: var(--ht-muted);
    border-radius: 8px;
    transition: all 120ms ease;
    display: flex;
    align-items: center;
    justify-content: center;
    width: 30px;
    height: 30px;
    font-size: calc(14px * var(--ht-font-scale, 1));
  }

  .translator-popup .translator-close-btn:hover {
    background: var(--ht-hover);
    color: var(--ht-text);
  }

  .translator-popup .translator-theme-selector {
    position: relative;
  }

  .translator-popup .translator-theme-trigger {
    width: 30px;
    height: 30px;
    padding: 0;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    font-size: 17px;
  }

  .translator-popup .translator-theme-menu {
    position: absolute;
    top: calc(100% + 8px);
    right: 0;
    animation: translatorFadeIn 150ms ease;
    width: 142px;
    padding: 6px;
    border-radius: 8px;
    border: 1px solid var(--ht-line);
    background: var(--ht-overlay);
    box-shadow: var(--ht-shadow);
  }

  .translator-popup .translator-theme-menu[hidden] {
    display: none;
  }

  .translator-popup .translator-theme-menu button {
    width: 100%;
    min-height: 34px;
    padding: 7px 8px;
    display: grid;
    grid-template-columns: 20px 1fr 16px;
    align-items: center;
    gap: 6px;
    border: 0;
    border-radius: 8px;
    background: transparent;
    color: var(--ht-text);
    cursor: pointer;
    font: inherit;
    font-size: calc(12px * var(--ht-font-scale, 1));
    text-align: left;
  }

  .translator-popup .translator-theme-menu button:hover {
    background: var(--ht-hover);
  }

  .translator-popup .translator-theme-menu button.active {
    color: var(--ht-action);
    background: var(--ht-selected);
    font-weight: 600;
  }

  .translator-popup .translator-theme-check {
    text-align: center;
  }

  .translator-popup .translator-content {
    flex: 1;
    overflow-y: auto;
    padding: 20px;
    scroll-behavior: smooth;
    max-height: calc(85vh - 120px);
    cursor: auto;
    line-height: 1.6;
  }

  .translator-popup .translator-section {
    margin-bottom: 16px;
    padding: 16px;
    border-radius: 12px;
    background: var(--ht-card);
    position: relative;
    border: 1px solid var(--ht-line);
  }

  .translator-popup .translator-section:last-child {
    margin-bottom: 0;
    padding-bottom: 40px;
  }

  .translator-popup .translator-copy-original-btn {
    position: absolute;
    top: 12px;
    right: 12px;
    padding: 6px 10px;
    font-size: calc(12px * var(--ht-font-scale, 1));
    font-weight: 500;
  }

  .translator-popup .translator-label {
    font-size: calc(13px * var(--ht-font-scale, 1));
    color: var(--ht-muted);
    margin-bottom: 10px;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.5px;
  }

  .translator-popup .translator-text {
    color: var(--ht-text);
    line-height: 1.6;
    overflow-wrap: break-word;
    font-size: calc(14px * var(--ht-font-scale, 1));
  }

  .translator-popup .translator-reasoning-text {
    color: var(--ht-muted);
    line-height: 1.6;
    overflow-wrap: break-word;
    font-size: calc(13px * var(--ht-font-scale, 1));
    background: var(--ht-surface);
    padding: 16px;
    border-radius: 8px;
    border-left: 4px solid var(--ht-strong);
    margin: 12px 0;
  }

  .translator-popup .translator-feedback { color: var(--ht-text); }

  .translator-popup .translator-translated-text {
    color: var(--ht-text);
    line-height: 1.6;
    overflow-wrap: break-word;
    font-weight: 500;
    font-size: calc(14px * var(--ht-font-scale, 1));
  }

  .translator-popup .translator-loading {
    display: inline-block;
    margin-left: 8px;
    color: var(--ht-muted);
    font-size: calc(13px * var(--ht-font-scale, 1));
  }

  .translator-popup .translator-footer-actions {
    position: sticky;
    bottom: 0;
    left: 0;
    right: 0;
    display: flex;
    gap: 8px;
    padding: 10px 14px;
    background: var(--ht-surface);
    border-top: 1px solid var(--ht-divider);
    border-radius: 0 0 12px 12px;
    margin-top: auto;
    z-index: 10;
  }

  .translator-popup .translator-copy-btn,
  .translator-popup .translator-copy-corporate-btn {
    flex: 1;
    padding: 10px 14px;
    font-weight: 500;
    font-size: calc(13px * var(--ht-font-scale, 1));
    display: inline-flex;
    align-items: center;
    justify-content: center;
    white-space: nowrap;
  }

  .translator-popup .translator-copy-corporate-btn {
    display: none;
    gap: 4px;
  }

  .translator-popup .translator-prism-tabs {
    display: flex;
    gap: 6px;
    margin-bottom: 12px;
    padding: 3px;
    background: var(--ht-surface);
    border-radius: 8px;
  }

  .translator-popup .translator-prism-tab {
    flex: 1;
    border: none;
    background: transparent;
    padding: 5px 4px;
    font-size: calc(12px * var(--ht-font-scale, 1));
    font-weight: 500;
    color: var(--ht-muted);
    border-radius: 8px;
    cursor: pointer;
    transition: all 120ms ease;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 3px;
    white-space: nowrap;
  }

  .translator-popup .translator-prism-tab:hover {
    color: var(--ht-text);
    background: var(--ht-hover);
  }

  .translator-popup .translator-prism-tab.active {
    background: var(--ht-selected);
    color: var(--ht-action);
    font-weight: 600;
  }

  .translator-popup .translator-context-preview {
    margin: 0 16px 12px;
    padding: 12px;
    border: 1px solid var(--ht-line);
    border-radius: 12px;
    background: var(--ht-surface);
  }

  .translator-popup .translator-context-preview-title {
    font-size: calc(13px * var(--ht-font-scale, 1));
    font-weight: 600;
    color: var(--ht-text);
  }

  .translator-popup .translator-context-source {
    display: flex;
    gap: 8px;
    margin-top: 4px;
    color: var(--ht-muted);
    font-size: calc(11px * var(--ht-font-scale, 1));
  }

  .translator-popup .translator-context-source span {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .translator-popup .translator-context-source a {
    color: var(--ht-link);
    text-decoration: underline;
    white-space: nowrap;
  }

  .translator-popup .translator-context-paragraph {
    max-height: 84px;
    margin-top: 8px;
    overflow: auto;
    color: var(--ht-text);
    font-size: calc(12px * var(--ht-font-scale, 1));
    line-height: 1.55;
  }

  .translator-popup .translator-context-actions {
    display: flex;
    gap: 8px;
    margin-top: 10px;
  }

  .translator-popup .translator-context-actions button {
    padding: 6px 10px;
    font-size: calc(12px * var(--ht-font-scale, 1));
  }

  .translator-popup.resizing-left {
    cursor: w-resize;
    user-select: none;
  }

  .translator-popup.resizing-right {
    cursor: e-resize;
    user-select: none;
  }

  .translator-popup .translator-content::-webkit-scrollbar {
    width: 6px;
  }

  .translator-popup .translator-content::-webkit-scrollbar-track {
    background: var(--ht-surface);
    border-radius: 3px;
  }

  .translator-popup .translator-content::-webkit-scrollbar-thumb {
    background: var(--ht-strong);
    border-radius: 3px;
    transition: background 120ms ease;
  }

  .translator-popup .translator-content::-webkit-scrollbar-thumb:hover {
    background: var(--ht-aux);
  }

  /* 集成共享 Markdown 样式，添加 .translator-popup 前缀 */
  ${MARKDOWN_STYLES.replace(/(\.[a-zA-Z])/g, ".translator-popup $1").replace(
    /\[data-theme="dark"\] \.translator-popup /g,
    '.translator-popup[data-theme="dark"] '
  )}

  .translator-popup::selection,
  .translator-popup *::selection,
  .translator-popup .markdown-content::selection,
  .translator-popup .markdown-content ::selection,
  .translator-action-bar *::selection {
    background: var(--ht-selected);
    color: var(--ht-text);
  }

  /* 划选快捷操作条 (Selection Action Bar) 样式 */
  .translator-action-bar {
    --ht-font-scale: 1;
    position: fixed;
    z-index: 2147483647;
    display: inline-flex;
    align-items: center;
    background: var(--ht-overlay);
    border-radius: 8px;
    box-shadow: var(--ht-shadow);
    border: 1px solid var(--ht-line);
    padding: 3px 4px;
    gap: 3px;
    font-size: calc(12px * var(--ht-font-scale, 1));
    line-height: 1;
    cursor: default;
    user-select: none;
    animation: translatorActionBarFadeIn 150ms ease;
    box-sizing: border-box;
    outline: none;
  }

  .translator-font-scale-toast,
  .translator-font-scale-toast[data-theme] {
    position: absolute;
    right: 8px;
    bottom: 8px;
    z-index: 20;
    max-width: calc(100% - 16px);
    padding: 5px 8px;
    border: 1px solid var(--ht-line);
    border-radius: 8px;
    background: var(--ht-overlay);
    box-shadow: var(--ht-shadow);
    color: var(--ht-danger);
    animation: translatorFadeIn 150ms ease;
    font-size: calc(11px * var(--ht-font-scale, 1));
    line-height: 1.4;
    white-space: normal;
  }

  .translator-action-bar * {
    box-sizing: border-box;
  }

  .translator-action-bar { max-width: calc(100vw - 16px); }
  .translator-general-actions { flex-wrap: wrap; }
  .translator-preset-btn { max-width: 8em; overflow: hidden; text-overflow: ellipsis; }
  .translator-presets-menu {
    position: absolute;
    right: 0;
    top: calc(100% + 4px);
    flex-direction: column;
    gap: 3px;
    padding: 4px;
    min-width: 110px;
    max-width: calc(100vw - 16px);
    max-height: min(40vh, 320px);
    overflow-y: auto;
    border-radius: 8px;
    background: var(--ht-overlay);
    box-shadow: var(--ht-shadow);
    border: 1px solid var(--ht-line);
  }
  .translator-action-bar[data-placement="top"] .translator-presets-menu {
    top: auto;
    bottom: calc(100% + 4px);
  }
  .translator-presets-menu .translator-preset-btn { max-width: 20em; text-align: left; }

  .translator-onboarding-hint {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 4px;
    padding: 4px 6px;
    font-size: calc(12px * var(--ht-font-scale, 1));
    line-height: 1.5;
    color: inherit;
    white-space: normal;
  }

  @keyframes translatorActionBarFadeIn {
    from {
      opacity: 0;
      transform: scale(0.92);
    }
    to {
      opacity: 1;
      transform: scale(1);
    }
  }

  .translator-action-btn {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 5px 8px;
    border-radius: 8px;
    border: none;
    background: transparent;
    color: var(--ht-text);
    font-family: inherit;
    font-size: calc(12px * var(--ht-font-scale, 1));
    font-weight: 500;
    line-height: 1;
    cursor: pointer;
    transition: all 120ms ease;
    white-space: nowrap;
    outline: none;
  }

  .translator-action-btn:hover {
    background: var(--ht-hover);
    color: var(--ht-text);
    transform: translateY(-0.5px);
  }

  .translator-action-btn:active {
    transform: translateY(0.5px);
  }

  .translator-action-divider {
    width: 1px;
    height: 14px;
    background: var(--ht-divider);
    margin: 0 1px;
  }

  /* 响应式设计 */
  @media (max-width: 480px) {
    .translator-popup {
      width: calc(100vw - 40px);
      max-width: none;
      left: 20px !important;
      right: 20px !important;
    }
  }
`;

export function injectStyles() {
  if (!document.querySelector("#translator-popup-style")) {
    const style = document.createElement("style");
    style.id = "translator-popup-style";
    style.textContent = POPUP_STYLES;
    document.head.appendChild(style);
  }
}

/**
 * 根据主题在弹窗根元素上设置 data-theme，实现暗色/浅色切换。
 * mode: 'light' | 'dark' | 'system'
 */
export function applyPopupTheme(
  rootEl: HTMLElement,
  mode: ThemeMode,
  systemPrefersDark?: boolean
) {
  return applyTheme(rootEl, mode, systemPrefersDark);
}
