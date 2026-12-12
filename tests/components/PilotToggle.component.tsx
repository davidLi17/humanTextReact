import React from "react";
import { afterEach, expect, test } from "bun:test";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import SidePanelApp from "../../entrypoints/sidepanel/App";
import { MESSAGE_TYPES } from "../../entrypoints/shared/constants";
import { createMemoryStorageArea, preserveGlobals, setTestGlobal } from "../helpers/testEnvironment.js";

const restoreGlobals = preserveGlobals("browser");
afterEach(() => {
  cleanup();
  restoreGlobals();
});

async function openPanel() {
  const local: Record<string, unknown> = {};
  const requests: any[] = [];
  const listeners = new Set<(message: unknown) => void>();
  const event = { addListener() {}, removeListener() {} };
  setTestGlobal("browser", {
    storage: {
      local: createMemoryStorageArea(local),
      sync: createMemoryStorageArea({ settings: { apiKey: "test-key", logLevel: "off" } }),
      onChanged: event,
    },
    runtime: {
      getManifest: () => ({ version: "1.0" }),
      onMessage: {
        addListener: listeners.add.bind(listeners),
        removeListener: listeners.delete.bind(listeners),
      },
      connect: () => ({ onMessage: event, onDisconnect: event, postMessage() {}, disconnect() {} }),
      async sendMessage(message: any) {
        if (message.action === MESSAGE_TYPES.TRANSLATE) requests.push(structuredClone(message));
        return { success: true };
      },
    },
    tabs: { query: async () => [] },
  });
  render(<SidePanelApp />);
  const toggle = await screen.findByRole("button", { name: "操作浏览器" }) as HTMLButtonElement;
  const input = screen.getByPlaceholderText(/输入追问、黑话术语或指令/) as HTMLTextAreaElement;
  await waitFor(() => expect(toggle.disabled || input.disabled).toBe(false));

  async function switchTo(enabled: boolean) {
    fireEvent.click(toggle);
    await waitFor(() => expect(toggle.getAttribute("aria-pressed")).toBe(String(enabled)));
    expect(local.sidepanel_pilot_enabled).toBe(enabled);
  }
  function send(text: string, button?: string) {
    fireEvent.change(input, { target: { value: text } });
    if (button) fireEvent.click(screen.getByRole("button", { name: button }));
    else fireEvent.keyDown(input, { key: "Enter" });
  }
  async function requestAt(index: number, text: string) {
    await waitFor(() => expect(requests).toHaveLength(index + 1));
    expect(requests[index].messages.at(-1).content).toBe(text);
    return requests[index];
  }
  function complete({ requestId, sessionId }: { requestId: string; sessionId: string }) {
    act(() => {
      for (const listener of listeners) listener({
        action: MESSAGE_TYPES.UPDATE_SIDEPANEL_TRANSLATION,
        requestId, sessionId, content: "回答完成", done: true,
      });
    });
  }
  return { toggle, switchTo, send, requestAt, complete, requests };
}

test("开启一次，回车和发送按钮连续发出的两句话都带 pilotEnabled:true", async () => {
  const panel = await openPanel();
  await panel.switchTo(true);
  panel.send("年化收益率是什么意思？");
  const first = await panel.requestAt(0, "年化收益率是什么意思？");
  expect(first.pilotEnabled).toBe(true);
  panel.complete(first);
  panel.send("把期限选成一年", "发送");
  expect((await panel.requestAt(1, "把期限选成一年")).pilotEnabled).toBe(true);
});

test("开关默认关闭，发送的请求省略 pilotEnabled", async () => {
  const panel = await openPanel();
  expect(panel.toggle.getAttribute("aria-pressed")).toBe("false");
  panel.send("解释年化收益率", "发送");
  expect(await panel.requestAt(0, "解释年化收益率")).not.toHaveProperty("pilotEnabled");
});

test("开启时排队，关闭后自动出队的请求省略 pilotEnabled", async () => {
  const panel = await openPanel();
  await panel.switchTo(true);
  panel.send("解释这个表单");
  const first = await panel.requestAt(0, "解释这个表单");
  expect(first.pilotEnabled).toBe(true);
  panel.send("选择一年", "排队发送");
  expect(screen.getByRole("region", { name: "排队中的提示词队列" })).toBeTruthy();
  expect(panel.requests).toHaveLength(1);
  await panel.switchTo(false);
  panel.complete(first);
  expect(await panel.requestAt(1, "选择一年")).not.toHaveProperty("pilotEnabled");
});
