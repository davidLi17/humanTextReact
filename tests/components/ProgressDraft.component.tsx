import { afterEach, expect, test } from "bun:test";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ProgressDraft } from "../../entrypoints/sidepanel/components/ProgressDraft";
import { MESSAGE_TYPES } from "../../entrypoints/shared/constants";
import { preserveGlobals, setTestGlobal } from "../helpers/testEnvironment";

afterEach(cleanup);

test("进度文案只有在用户显式生成和复制时才发送素材和写入剪贴板", async () => {
  const restore = preserveGlobals("browser");
  const sent: any[] = [];
  const copied: string[] = [];
  const descriptor = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  try {
    setTestGlobal("browser", {
      runtime: { sendMessage: async (message: any) => {
        sent.push(message);
        return { success: true, requestId: message.requestId, result: "周五交付范围待确认。" };
      } },
    });
    Object.defineProperty(navigator, "clipboard", {
      configurable: true, value: { writeText: async (text: string) => { copied.push(text); } },
    });
    render(<ProgressDraft getSource={() => "周五能否交付还没确认"} />);
    fireEvent.click(screen.getByRole("button", { name: "进度同步" }));
    expect((screen.getByLabelText("进度素材") as HTMLTextAreaElement).value).toBe("周五能否交付还没确认");
    expect(sent).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "生成可发版" }));
    const preview = await screen.findByLabelText("进度消息预览") as HTMLTextAreaElement;
    expect(preview.readOnly).toBe(true);
    expect(preview.value).toBe("周五交付范围待确认。");
    expect(sent).toHaveLength(1);
    expect(sent[0].text).toBe("周五能否交付还没确认");
    expect(copied).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "复制进度消息" }));
    await waitFor(() => expect(copied).toEqual(["周五交付范围待确认。"]));
  } finally {
    if (descriptor) Object.defineProperty(navigator, "clipboard", descriptor);
    else Reflect.deleteProperty(navigator, "clipboard");
    restore();
  }
});

test("关闭进度预览停止请求，不显示迟到的结果", async () => {
  const restore = preserveGlobals("browser");
  const sent: any[] = [];
  let finish: ((value: unknown) => void) | undefined;
  try {
    setTestGlobal("browser", {
      runtime: { sendMessage: (message: any) => {
        sent.push(message);
        return message.action === MESSAGE_TYPES.TRANSLATE
          ? new Promise((resolve) => { finish = resolve; }) : Promise.resolve({ success: true });
      } },
    });
    render(<ProgressDraft getSource={() => "联调没有确认"} />);
    fireEvent.click(screen.getByRole("button", { name: "进度同步" }));
    fireEvent.click(screen.getByRole("button", { name: "生成可发版" }));
    fireEvent.click(screen.getByRole("button", { name: "关闭进度同步" }));
    expect(sent.map((message) => message.action)).toEqual([MESSAGE_TYPES.TRANSLATE, MESSAGE_TYPES.CLEANUP]);
    expect(sent[1].requestId).toBe(sent[0].requestId);
    fireEvent.click(screen.getByRole("button", { name: "进度同步" }));
    finish?.({ success: true, requestId: sent[0].requestId, result: "迟到回复不应出现" });
    await Promise.resolve();
    expect(screen.queryByLabelText("进度消息预览")).toBeNull();
  } finally {
    restore();
  }
});
