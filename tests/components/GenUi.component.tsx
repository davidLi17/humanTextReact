import React from "react";
import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import GenUiMessageCard from "../../entrypoints/sidepanel/genui/GenUiMessageCard";
import type { GenUiAttachment } from "../../entrypoints/shared/genui/types";

function attachment(id = "artifact-a"): GenUiAttachment {
  return { id, protocolVersion: 1, catalogVersion: "explanation-v1", revision: 1, sourceMessageIds: ["source"], contextFingerprint: "ctx-a", spec: {
    root: "card", elements: {
      card: { type: "Card", props: { title: "教学示例" }, children: ["tree", "tabs", "steps", "table", "text"] },
      tree: { type: "TreeInspector", props: { nodes: [{ id: "src", label: "src", parentId: null }, { id: "child", label: "Button.tsx", parentId: "src", description: "一个按钮组件" }] }, children: [] },
      tabs: { type: "ConceptTabs", props: { tabs: [{ id: "a", label: "概念 A", content: "解释 A" }, { id: "b", label: "概念 B", content: "解释 B" }] }, children: [] },
      steps: { type: "StepViewer", props: { steps: [{ id: "one", title: "第一步", description: "先读问题" }, { id: "two", title: "第二步", description: "再看答案" }] }, children: [] },
      table: { type: "CompareTable", props: { columns: [{ id: "name", label: "名称" }], rows: [{ id: "b", cells: { name: "Banana" } }, { id: "a", cells: { name: "Apple" } }] }, children: [] },
      text: { type: "Text", props: { text: '<img src=x onerror="alert(1)">此文字不会被当作 HTML' }, children: [] },
    },
  } };
}
const props = { content: "这是文字回退", sourceLabels: ["原文 · 第 1 段"] };
afterEach(cleanup);
describe("GenUI local registry", () => {
  test("all controls render, work locally, and persist only bounded navigation state", () => {
    const changes: unknown[] = [];
    const { container } = render(<GenUiMessageCard {...props} attachment={attachment()} onStateChange={(state) => changes.push(state)} />);
    fireEvent.click(screen.getAllByRole("button", { name: "Button.tsx" })[0]);
    expect(screen.getByText("一个按钮组件")).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: "概念 B" }));
    expect(screen.getByRole("tabpanel").textContent).toBe("解释 B");
    fireEvent.click(screen.getByRole("button", { name: "下一步" }));
    expect(screen.getByText("第二步")).toBeTruthy();
    expect(changes.at(-1)).toEqual({ tree: { selectedNodeId: "child" }, tabs: { activeTabId: "b" }, steps: { step: 1 } });
    fireEvent.click(screen.getByRole("button", { name: "名称 ↕" }));
    expect(screen.getAllByRole("cell")[0].textContent).toBe("Apple");
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "Ban" } });
    expect(screen.getAllByRole("cell")).toHaveLength(1);
    expect(screen.getByText("显示 1 / 2 行")).toBeTruthy();
    expect(container.querySelector("img")).toBeNull();
    fireEvent.click(screen.getByLabelText("更多图解操作"));
    fireEvent.click(screen.getByRole("button", { name: "文字版本" }));
    expect(screen.getByText("这是文字回退")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "填入追问" })).toBeNull();
  });
  test("same element IDs in two artifacts stay isolated; restored state and keyboard tabs work", () => {
    const one = attachment(); one.viewState = { steps: { step: 1 } };
    render(<><GenUiMessageCard {...props} attachment={one} onStateChange={() => {}} /><GenUiMessageCard {...props} attachment={attachment("artifact-b")} onStateChange={() => {}} /></>);
    const [a, b] = screen.getAllByLabelText("交互讲解卡片");
    expect(within(a).getByText("第二步")).toBeTruthy();
    expect(within(b).getByText("第一步")).toBeTruthy();
    fireEvent.keyDown(within(b).getByRole("tab", { name: "概念 A" }), { key: "ArrowRight" });
    expect(within(b).getByRole("tabpanel").textContent).toBe("解释 B");
    expect(within(a).getByRole("tabpanel").textContent).toBe("解释 A");
  });
  test("invalid imported versions fall back without executing any spec", () => {
    const malicious = { ...attachment(), catalogVersion: "unknown", spec: { root: "x", elements: { x: { type: "iframe", props: { src: "https://evil.test" } } } } } as any;
    const { container } = render(<GenUiMessageCard {...props} attachment={malicious} onStateChange={() => {}} />);
    expect(screen.getByText("这是文字回退")).toBeTruthy();
    expect(container.querySelector("iframe")).toBeNull();
  });
  test("renders validated charts while a legal streaming preview is shown", () => {
    const chart = attachment();
    chart.spec.elements.card.children = ["chart"];
    for (const id of ["tree", "tabs", "steps", "table", "text"]) delete chart.spec.elements[id];
    chart.spec.elements.chart = { type: "Chart", props: { type: "bar", title: "每周访问量", categories: ["周一", "周二"], series: [{ name: "访问量", values: [8, 13] }] }, children: [] };
    render(<GenUiMessageCard {...props} attachment={chart} streaming onStateChange={() => {}} />);
    expect(screen.getByRole("img", { name: "每周访问量，访问量" })).toBeTruthy();
    expect(screen.getByText("生成中")).toBeTruthy();
  });
});

test("同图切换路径、拖动数值，放大与收起保留选择", async () => {
  const diagram = attachment();
  diagram.spec = { root: "root", elements: {
    root: { type: "Card", props: {}, children: ["route", "meter"] },
    route: { type: "FlowDiagram", children: [], props: {
      nodes: [{ id: "a", label: "终端" }, { id: "b", label: "缓存" }, { id: "c", label: "来源" }],
      routes: [
        { label: "命中", links: [{ from: "b", to: "a", label: "读取副本" }] },
        { label: "未命中", links: [{ from: "b", to: "c", label: "请求原文" }, { from: "c", to: "b", label: "回填" }] },
      ],
    } },
    meter: { type: "VariablePlot", children: [], props: {
      label: "速度", unit: "MB/s", min: 1, max: 20, step: 1, initial: 5,
      outputs: [{ operation: "divide", factor: 100, label: "用时", unit: "秒" }],
    } },
  } };
  const changes: unknown[] = [];
  render(<GenUiMessageCard {...props} attachment={diagram} onStateChange={next => changes.push(next)} />);
  expect(screen.getByRole("img", { name: /缓存 → 终端/ })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "未命中" }));
  expect(screen.queryByText("读取副本")).toBeNull();
  expect(screen.getByRole("img", { name: /来源 → 缓存 · 回填/ })).toBeTruthy();
  const meter = screen.getByRole("meter");
  expect(meter.getAttribute("aria-valuenow")).toBe("20");
  expect((meter.firstElementChild as HTMLElement).style.width).toBe("20%");
  const slider = screen.getByRole("slider");
  fireEvent.change(slider, { target: { value: "10" } });
  fireEvent.keyUp(slider, { key: "ArrowRight" });
  expect(meter.getAttribute("aria-valuenow")).toBe("10");
  expect((meter.firstElementChild as HTMLElement).style.width).toBe("10%");
  for (const name of ["放大", "退出放大", "收起", "展开图解"]) {
    fireEvent.click(screen.getByRole("button", { name }));
  }
  expect(screen.getByRole("meter").getAttribute("aria-valuenow")).toBe("10");
  expect(changes.at(-1)).toEqual({ route: { route: 1 }, meter: { value: 10 } });
});
