import { afterEach, beforeEach, test, expect } from "bun:test";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { MemoryArea, MemoryControls } from "../../entrypoints/shared/ExplanationMemoryControls";
import { handleMemoryCommand } from "../../entrypoints/background/explanationMemoryStore";
import { suggestMemory } from "../../entrypoints/shared/explanationMemory";
import { PopupManager } from "../../entrypoints/content/popupManager";
import { MESSAGE_TYPES } from "../../entrypoints/shared/constants";
import { createMemoryBrowserStorage, preserveGlobals, setTestGlobal } from "../helpers/testEnvironment.js";

const restore = preserveGlobals("browser");
const suggestion = suggestMemory({ typed: true }, "以后用前端例子讲网络")!;
let currentId: string;
beforeEach(() => {
  const env = createMemoryBrowserStorage();
  setTestGlobal("browser", {
    storage: { ...(env.browser.storage as object), onChanged: { addListener() {}, removeListener() {} } },
    runtime: { sendMessage: async (request: any) => {
      if (request.action === "explanationMemory") return handleMemoryCommand(request);
      if (request.action === MESSAGE_TYPES.TRANSLATE) currentId = request.requestId;
      return { success: true };
    } },
  });
});
afterEach(() => { cleanup(); restore(); });

for (const theme of ["light", "dark"]) {
  test(theme + " 280px 侧栏显示可编辑预览，说明首次保存，确认及撤销", async () => {
    const view = render(<div data-theme={theme} style={{width: 280}}>
      <MemoryArea><MemoryControls turn={{used: [], suggestion}} retry={() => {}} /></MemoryArea>
    </div>);
    const input = await view.findByLabelText("怎么讲");
    expect(view.getByText(/记忆保存在本机/)).toBeTruthy();
    fireEvent.change(input, { target: { value: "先从浏览器请求说起" } });
    fireEvent.click(view.getByText("记住并启用"));
    const undo = await view.findByText("撤销");
    expect((await handleMemoryCommand({op: "list"})).records?.[0].instruction).toBe("先从浏览器请求说起");
    fireEvent.click(undo);
    await waitFor(() => expect(view.queryByText("撤销")).toBeNull());
    expect((await handleMemoryCommand({op: "list"})).records).toEqual([]);
  });
}

test("重讲失败保留旧答案，切换划词后拒收过期结果和建议", async () => {
  const manager = new PopupManager();
  const action = MESSAGE_TYPES.UPDATE_CONTENT_TRANSLATION;
  const first = manager.showPopup("TCP 重传", "first");
  try {
    await act(async () => {
      manager.updateTranslation({ action, requestId: "first", content: "等待确认", done: true, memoryTurn: { used: [] } });
      await manager["retryTranslation"](true, { mode: "simpler", focus: "确认" });
      manager.updateTranslation({ action, requestId: currentId, error: "断开", done: true });
    });
    expect(first.querySelector(".translator-translated-text")?.textContent).toContain("等待确认");
    expect(first.textContent).toContain("讲解没生成");
    await act(async () => {
      await manager["retryTranslation"](true, { mode: "simpler", focus: "确认" });
      const old = currentId;
      const second = manager.showPopup("React", "second");
      expect(manager.updateTranslation({ action, requestId: old, content: "过期内容", done: true,
        memoryTurn: { used: [], suggestion } })).toBe(false);
      expect(second.textContent).not.toContain("过期内容");
    });
    expect((await handleMemoryCommand({op: "list"})).records).toEqual([]);
  } finally { act(() => manager.destroy()); }
});
