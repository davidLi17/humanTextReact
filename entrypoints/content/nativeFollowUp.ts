// Native chat drafts only. Never read conversation history, call a chat API,
// use the system clipboard, or activate a site's Send button.
const chatSites = {
  chatgpt: {
    reply: '[data-message-author-role="assistant"], [data-turn="assistant"], [data-conversation-role="assistant"] + [data-response-body]',
    editor: '#prompt-textarea, [class*="ComposerLayoutInput-"] [contenteditable="true"][role="textbox"]',
  },
  gemini: {
    reply: "model-response",
    editor: 'rich-textarea .ql-editor[contenteditable="true"], .ql-editor.textarea[contenteditable="true"]',
  },
  kimi: {
    reply: ".chat-content-item-assistant",
    editor: '.chat-input-editor[contenteditable="true"]',
  },
} as const;

export type NativeChatSite = keyof typeof chatSites;

function getChatSite(location: Location): NativeChatSite | undefined {
  const { hostname, pathname, protocol } = location;
  if (protocol !== "https:") return;
  if (hostname === "chatgpt.com" || hostname === "chat.openai.com") {
    if (/(?:^|\/)c\/[\w-]+(?:\/|$)/.test(pathname)) return "chatgpt";
  }
  if (hostname === "gemini.google.com") {
    if (/^\/(?:app|gem)\/[^/]+/.test(pathname)) return "gemini";
  }
  if (hostname === "kimi.com" || hostname.endsWith(".kimi.com") || hostname === "kimi.moonshot.cn") {
    if (/^\/chat\/[^/]+/.test(pathname)) return "kimi";
  }
}

export function findNativeComposer(doc: Document, site: NativeChatSite): HTMLElement | undefined {
  return Array.from(doc.querySelectorAll<HTMLElement>(chatSites[site].editor)).find((editor) => {
    if (editor.closest('[hidden], [inert], [aria-hidden="true"]')) return false;
    if (!editor.matches("textarea:not([disabled]):not([readonly])") && !editor.isContentEditable) return false;
    return editor.checkVisibility({ visibilityProperty: true }) && editor.getClientRects().length > 0;
  });
}

export function nativeFollowUpSite(win: Window, doc: Document): NativeChatSite | undefined {
  const site = getChatSite(win.location);
  const selection = win.getSelection();
  if (!site || !selection?.rangeCount || selection.isCollapsed) return;
  const range = selection.getRangeAt(0);
  const replyAt = (node: Node) =>
    (node.nodeType === Node.ELEMENT_NODE ? node as Element : node.parentElement)
      ?.closest(chatSites[site].reply);
  const reply = replyAt(range.startContainer);
  if (reply && reply === replyAt(range.endContainer) && findNativeComposer(doc, site)) return site;
}

export function formatNativeFollowUp(text: string, draft: string): string {
  const quote = text.trim().replace(/\r\n?/g, "\n").split("\n")
    .map((line) => line ? `> ${line}` : ">").join("\n");
  const trailing = draft.match(/\n*$/)?.[0].length ?? 0;
  return `${draft.trim() ? "\n".repeat(Math.max(0, 2 - trailing)) : ""}${quote}\n\n`;
}

export async function appendNativeFollowUp(doc: Document, site: NativeChatSite, text: string): Promise<boolean> {
  const editor = findNativeComposer(doc, site);
  const win = doc.defaultView;
  if (!editor || !win || !text.trim()) return false;
  const textarea = editor instanceof win.HTMLTextAreaElement ? editor : undefined;
  const read = () => textarea?.value ?? editor.innerText;
  const before = read();
  const addition = formatNativeFollowUp(text, before);
  const canonical = (value: string) => value.replace(/[\s\u00a0]+/g, " ").trim();
  const expected = canonical(before + addition);
  editor.focus();
  if (doc.activeElement !== editor) return false;

  try {
    if (textarea) {
      // Native setter lets React-controlled textarea listeners observe the change.
      Object.getOwnPropertyDescriptor(win.HTMLTextAreaElement.prototype, "value")
        ?.set?.call(textarea, before + addition);
      textarea.selectionStart = textarea.selectionEnd = textarea.value.length;
      textarea.dispatchEvent(new win.Event("input", { bubbles: true }));
    } else {
      const selection = doc.getSelection();
      if (!selection) return false;
      const range = doc.createRange();
      range.selectNodeContents(editor);
      range.collapse(false);
      selection.removeAllRanges();
      selection.addRange(range);
      if (editor.hasAttribute("data-slate-editor")) {
        // Slate owns editor state; editing its DOM directly won't update its draft.
        const transfer = new win.DataTransfer();
        transfer.setData("text/plain", addition);
        editor.dispatchEvent(new win.ClipboardEvent("paste", {
          bubbles: true, cancelable: true, clipboardData: transfer,
        }));
      } else {
        // The browser performs a normal editor input, including undo history.
        doc.execCommand("insertText", false, addition);
      }
    }
    // Some controlled editors reflect the paste after the current event.
    const containsAppend = () => editor.isConnected && canonical(read()) === expected;
    if (containsAppend()) return true;
    await new Promise((resolve) => win.setTimeout(resolve, 80));
    return containsAppend();
  } catch {
    return false;
  }
}
