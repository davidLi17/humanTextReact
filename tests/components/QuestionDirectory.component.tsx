import { afterEach, expect, test } from "bun:test";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { ChatMessage } from "../../entrypoints/shared/chatTypes";
import { QuestionDirectory } from "../../entrypoints/sidepanel/components/QuestionDirectory";

afterEach(cleanup);

const message = (id: string, content: string, extra: Partial<ChatMessage> = {}): ChatMessage => ({
  id, content, role: "user", createdAt: 0, ...extra,
});

test("目录展示原问题的第一行，排除工具卡片，同名按独立消息 ID 定位", () => {
  const jumps: string[] = [];
  render(<QuestionDirectory messages={[
    message("first", "  同一个问题？\r\n这里是补充说明"),
    message("answer", "回答不入目录", { role: "assistant" }),
    message("context", "网页上下文内部提示", { pageMeta: { title: "正文", url: "https://example.com", contextOnly: true } }),
    message("reading", "网页通读内部提示", { pageMeta: { title: "正文", url: "https://example.com", isWebPageReading: true } }),
    message("second", "同一个问题？"),
    message("image", "", { images: [{ mimeType: "image/png", data: "data:image/png;base64,AA==" }] }),
  ]} onJump={(id) => jumps.push(id)} />);
  const toggle = screen.getByRole("button", { name: "目录" });
  fireEvent.click(toggle);
  const panel = within(screen.getByRole("region", { name: "问题目录" }));
  expect(panel.getAllByRole("button").map((button) => button.textContent)).toEqual([
    "1同一个问题？", "2同一个问题？", "3图片提问",
  ]);
  fireEvent.click(panel.getAllByRole("button", { name: "同一个问题？" })[1]);
  expect(jumps).toEqual(["second"]);
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  expect(screen.queryByRole("region", { name: "问题目录" })).toBeNull();
});

test("空会话显示说明，切换会话时关闭当前目录", () => {
  const { rerender } = render(<QuestionDirectory key="empty" messages={[]} onJump={() => {}} />);
  fireEvent.click(screen.getByRole("button", { name: "目录" }));
  expect(screen.getByText("当前对话还没有问题")).toBeDefined();
  rerender(<QuestionDirectory key="other" messages={[message("other", "另一条问题")]} onJump={() => {}} />);
  expect(screen.queryByRole("region", { name: "问题目录" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "目录" }));
  expect(screen.getByRole("button", { name: "另一条问题" })).toBeDefined();
});
