import { CHATGPT_WIDTH_KEY, chatGptWidthCss } from "./shared/chatGptWidth";

export default defineContentScript({
  matches: ["https://chatgpt.com/*", "https://chat.openai.com/*"],
  main(ctx) {
    if (window.top !== window) return;
    const style = document.createElement("style");
    style.id = "humantext-chatgpt-width";
    let disposed = false;
    let revision = 0;
    const apply = (value: unknown) => {
      if (disposed) return;
      style.textContent = chatGptWidthCss(value);
      if (style.textContent) {
        if (!style.isConnected) (document.head || document.documentElement).appendChild(style);
      } else {
        style.remove();
      }
    };
    const changed = (changes: Record<string, { newValue?: unknown }>, area: string) => {
      if (area !== "local" || !(CHATGPT_WIDTH_KEY in changes)) return;
      revision++;
      apply(changes[CHATGPT_WIDTH_KEY].newValue);
    };
    browser.storage.onChanged.addListener(changed);
    void browser.storage.local.get(CHATGPT_WIDTH_KEY).then(values => {
      if (revision === 0) apply(values[CHATGPT_WIDTH_KEY]);
    }).catch(() => {});
    ctx.onInvalidated(() => {
      disposed = true;
      browser.storage.onChanged.removeListener(changed);
      style.remove();
    });
  },
});
