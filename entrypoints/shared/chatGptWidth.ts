export const CHATGPT_WIDTH_KEY = "chatGptWidthPercent";

export function normalizeChatGptWidth(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return 100;
  return Math.min(150, Math.max(100, Math.round(value / 5) * 5));
}

// ChatGPT's responsive thread width is a CSS variable. Scale the existing
// desktop limit, not the viewport, sidebar or the site's root layout.
export function chatGptWidthCss(value: unknown): string {
  const scale = normalizeChatGptWidth(value);
  if (scale === 100) return "";
  return `@media (min-width: 768px) {
    .thread-scroll-container [class~="max-w-(--thread-body-max-width)"] {
      max-width: min(100%, calc(var(--thread-body-max-width) * ${scale / 100})) !important;
    }
  }`;
}
