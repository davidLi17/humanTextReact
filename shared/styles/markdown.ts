/**
 * 共享 Markdown 样式
 * 可用于 popup 和 content 等多个模块
 */

export const MARKDOWN_STYLES = /*css*/ `
  /* Markdown 基础样式 */
  .markdown-content {
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC",
      "Microsoft YaHei", "Noto Sans SC", sans-serif;
    line-height: 1.6;
    color: #161616;
  }

  .markdown-paragraph {
    margin: 0.8em 0;
    color: #161616;
  }

  .markdown-paragraph:first-child {
    margin-top: 0;
  }

  .markdown-paragraph:last-child {
    margin-bottom: 0;
  }

  /* 标题样式 */
  .markdown-content h1,
  .markdown-content h2,
  .markdown-content h3,
  .markdown-content h4,
  .markdown-content h5,
  .markdown-content h6 {
    margin: 1.2em 0 0.6em 0;
    font-weight: 600;
    line-height: 1.3;
    color: #161616;
  }

  .markdown-content h1 {
    font-size: 1.5em;
  }
  .markdown-content h2 {
    font-size: 1.3em;
  }
  .markdown-content h3 {
    font-size: 1.2em;
  }
  .markdown-content h4 {
    font-size: 1.1em;
  }
  .markdown-content h5 {
    font-size: 1em;
  }
  .markdown-content h6 {
    font-size: 0.95em;
  }

  /* 代码块样式 */
  .code-block-container {
    position: relative;
    margin: 1em 0;
    border: 1px solid #E9E9E9;
    border-radius: 8px;
    background: #FAFAFA;
    overflow: hidden;
  }

  .code-block-header {
    display: flex;
    justify-content: space-between;
    align-items: center;
    padding: 0.5em 1em;
    background: #FAFAFA;
    border-bottom: 1px solid #E9E9E9;
  }

  .code-language {
    font-size: 0.85em;
    color: #70696B;
    text-transform: uppercase;
    font-weight: 500;
  }

  .copy-button {
    background: #FFFFFF;
    border: 1px solid #E9E9E9;
    padding: 0.25em;
    cursor: pointer;
    border-radius: 8px;
    display: flex;
    align-items: center;
    justify-content: center;
    color: #70696B;
    transition: all 120ms ease;
  }

  .copy-button:hover {
    background: #F4F4F4;
    border-color: #DEDEDE;
    color: #161616;
  }

  .copy-button:active {
    border-color: #CFCFCF;
  }

  .copy-icon, .check-icon {
    stroke-width: 2;
  }

  .check-icon {
    color: #3F7D58;
  }

  .code-block {
    margin: 0;
    padding: 0;
    background: transparent;
    overflow-x: auto;
  }

  .code-block code {
    display: block;
    padding: 16px;
    overflow-x: auto;
    font-family: "JetBrains Mono", "SF Mono", Consolas, monospace;
    font-size: calc(13px * var(--ht-font-scale, 1));
    line-height: 1.5;
    color: #161616;
    background: transparent;
  }

  .inline-code {
    background: rgba(6, 6, 6, .05);
    color: #161616;
    padding: 2px 6px;
    border-radius: 4px;
    font-size: 0.9em;
    font-family: "JetBrains Mono", "SF Mono", Consolas, monospace;
    font-weight: 500;
  }

  /* 列表样式 */
  .markdown-list {
    margin: 1em 0;
    padding-left: 0;
  }

  .list-item {
    margin: 0.4em 0;
    padding-left: 1.5em;
    position: relative;
  }

  ul.markdown-list .list-item::before {
    content: "•";
    position: absolute;
    left: 0.5em;
    color: inherit;
    font-weight: bold;
  }

  ol.markdown-list {
    counter-reset: list-counter;
  }

  ol.markdown-list .list-item {
    counter-increment: list-counter;
  }

  ol.markdown-list .list-item::before {
    content: counter(list-counter) ".";
    position: absolute;
    left: 0;
    color: inherit;
    font-weight: 600;
    min-width: 1.2em;
  }

  .list-item.level-1 {
    padding-left: 2.5em;
  }
  .list-item.level-2 {
    padding-left: 3.5em;
  }
  .list-item.level-3 {
    padding-left: 4.5em;
  }

  /* 引用样式 */
  .markdown-quote {
    margin: 1em 0;
    padding: 12px 16px;
    background: #F6DED7;
    border-left: 4px solid #B45435;
    border-radius: 0 8px 8px 0;
    font-style: italic;
    color: #161616;
  }

  /* 表格样式 */
  .markdown-table {
    width: 100%;
    border-collapse: collapse;
    margin: 1em 0;
    border-radius: 8px;
    overflow: hidden;
    border: 1px solid #E9E9E9;
  }

  .markdown-table th {
    background: #FAFAFA;
    padding: 12px;
    text-align: left;
    font-weight: 600;
    color: #161616;
    border-bottom: 1px solid #E9E9E9;
  }

  .markdown-table td {
    padding: 10px 12px;
    border-bottom: 1px solid rgba(22, 22, 22, .05);
  }

  .markdown-table tr:last-child td {
    border-bottom: none;
  }

  .markdown-table tr:nth-child(even) {
    background: #FAFAFA;
  }

  /* 链接样式 */
  .markdown-link {
    color: #184F95;
    text-decoration: none;
    border-bottom: 1px solid transparent;
    transition: all 120ms ease;
  }

  .markdown-link:hover {
    color: #184F95;
    border-bottom-color: currentColor;
  }

  /* 图片样式 */
  .markdown-image {
    max-width: 100%;
    height: auto;
    border-radius: 8px;
    margin: 1em 0;
  }

  /* 文本样式 */
  .bold {
    font-weight: 600;
    color: inherit;
  }

  .italic {
    font-style: italic;
  }

  .strikethrough {
    text-decoration: line-through;
    color: #70696B;
  }

  .highlight {
    background: #F6DED7;
    padding: 2px 4px;
    border-radius: 4px;
    color: #161616;
  }

  /* 分割线样式 */
  .markdown-divider {
    border: none;
    margin: 2em 0;
    background: rgba(22, 22, 22, .05);
    height: 1px;
  }

  /* applyTheme 已将系统/手动主题解析为 data-theme；无需再次依赖系统媒体查询。 */
  [data-theme="dark"] .markdown-content { color: #FDFDFD; }
  [data-theme="dark"] .markdown-paragraph,
  [data-theme="dark"] .markdown-content h1,
  [data-theme="dark"] .markdown-content h2,
  [data-theme="dark"] .markdown-content h3,
  [data-theme="dark"] .markdown-content h4,
  [data-theme="dark"] .markdown-content h5,
  [data-theme="dark"] .markdown-content h6 { color: inherit; }
  [data-theme="dark"] .code-block-container { border-color: rgba(255,255,255,.09); background: #212121; }
  [data-theme="dark"] .code-block-header { background: #1F1F1F; border-bottom-color: rgba(255,255,255,.09); }
  [data-theme="dark"] .code-language,
  [data-theme="dark"] .strikethrough { color: #BEB6B8; }
  [data-theme="dark"] .copy-button { color: #BEB6B8; background: #232323; border-color: rgba(255,255,255,.09); }
  [data-theme="dark"] .copy-button:hover { background: #323232; color: #FDFDFD; border-color: rgba(255,255,255,.18); }
  [data-theme="dark"] .copy-button:active { border-color: rgba(255,255,255,.30); }
  [data-theme="dark"] .check-icon { color: #7CC79A; }
  [data-theme="dark"] .code-block code { color: #FDFDFD; }
  [data-theme="dark"] .inline-code { background: rgba(255,255,255,.05); color: #FDFDFD; }
  [data-theme="dark"] .markdown-quote,
  [data-theme="dark"] .highlight { background: #48261B; color: #FDFDFD; }
  [data-theme="dark"] .markdown-table { border-color: rgba(255,255,255,.09); }
  [data-theme="dark"] .markdown-table th { background: #1F1F1F; color: #FDFDFD; border-bottom-color: rgba(255,255,255,.09); }
  [data-theme="dark"] .markdown-table td { border-bottom-color: rgba(255,255,255,.06); }
  [data-theme="dark"] .markdown-table tr:nth-child(even) { background: #1F1F1F; }
  [data-theme="dark"] .markdown-divider { background: rgba(255,255,255,.06); }
  [data-theme="dark"] .markdown-link,
  [data-theme="dark"] .markdown-link:hover { color: #8AB4F8; }

  /* 同时显式指定选区前景与背景，避免非活动选区出现黑底黑字。 */
  .markdown-content::selection,
  .markdown-content ::selection { background: #F6DED7; color: #161616; }
  [data-theme="dark"] .markdown-content::selection,
  [data-theme="dark"] .markdown-content ::selection { background: #48261B; color: #FDFDFD; }

`;

/**
 * 注入 Markdown 样式到文档
 */
export function injectMarkdownStyles(containerId: string = "markdown-styles") {
  if (!document.querySelector(`#${containerId}`)) {
    const style = document.createElement("style");
    style.id = containerId;
    style.textContent = MARKDOWN_STYLES;
    document.head.appendChild(style);
  }
}
