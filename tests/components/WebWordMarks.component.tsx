import { expect, test } from "bun:test";
import { extractSelectionContext } from "../../entrypoints/content/selectionContextExtractor";
import { resolveWordRanges } from "../../entrypoints/content/webWordMarks";
import { wordAnchorFromSelection } from "../../entrypoints/shared/webWordMarks";

test("从真实选区恢复下划线，只命中原来保存的那一个", () => {
  const frame = document.createElement("div");
  frame.innerHTML = '<p>比较 GMV，最终的 <strong>GMV</strong> 不含退款。</p><p>另一段 GMV。</p>';
  document.body.append(frame);
  const selected = frame.querySelector("strong")!.firstChild!;
  const range = document.createRange();
  range.setStart(selected, 0);
  range.setEnd(selected, 3);
  const selection = window.getSelection()!;
  try {
    selection.removeAllRanges();
    selection.addRange(range);
    const context = extractSelectionContext(document, window, "GMV");
    expect(context?.wordOffset).toBe("比较 GMV，最终的 ".length);
    const anchor = wordAnchorFromSelection({ ...context!, source: { url: "https://example.com/story" } })!;
    const mark = { ...anchor, id: "here", itemId: "gmv" };
    const [found] = resolveWordRanges(document, window, [mark]);
    expect(found.range.startContainer).toBe(selected);
    expect(found.range.toString()).toBe("GMV");
    frame.insertAdjacentHTML("beforeend", '<p>比较 GMV，最终的 <em>GMV</em> 不含退款。</p>');
    expect(resolveWordRanges(document, window, [mark])).toEqual([]);
  } finally { selection.removeAllRanges(); frame.remove(); }
});

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { SavedWebWordCard } from "../../entrypoints/sidepanel/components/WebWordCards";
import { WEB_WORD_LOOKUP, WEB_WORD_REMOVE } from "../../entrypoints/shared/webWordMarks";
import { preserveGlobals, setTestGlobal } from "../helpers/testEnvironment";

test("只显示本机释义，移除时不发送聊天且保留旁边草稿", async () => {
  const restore = preserveGlobals("browser");
  const actions: string[] = [];
  const none = { addListener() {}, removeListener() {} };
  setTestGlobal("browser", {
    storage: { session: { get: async (key: string) => ({ [key]: { id: "mark", at: Date.now() } }) }, onChanged: none },
    tabs: { onUpdated: none },
    runtime: { sendMessage: async ({ action }: any) => {
      actions.push(action);
      return { success: true, mark: { id: "mark", text: "GMV" }, item: { term: "GMV", explanation: "商品交易总额" } };
    } },
  });
  try {
    render(<><textarea aria-label="草稿" defaultValue="保留我的草稿" /><SavedWebWordCard tabId={5} /></>);
    expect(await screen.findByText("商品交易总额")).toBeTruthy();
    expect((screen.getByLabelText("草稿") as HTMLTextAreaElement).value).toBe("保留我的草稿");
    fireEvent.click(screen.getByRole("button", { name: "移除这处标注" }));
    expect(actions).toEqual([WEB_WORD_LOOKUP, WEB_WORD_REMOVE]);
  } finally { cleanup(); restore(); }
});
