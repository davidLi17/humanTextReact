import React from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import Options from "../../entrypoints/options/Options";
import {
  preserveGlobals,
  setTestGlobal,
} from "../helpers/testEnvironment.js";

type Listener = (...args: any[]) => unknown;

function selectStoredValues(
  store: Record<string, unknown>,
  keys: string | string[] | null
) {
  if (keys == null) return structuredClone(store);
  const names = Array.isArray(keys) ? keys : [keys];
  return Object.fromEntries(
    names
      .filter((name) => Object.hasOwn(store, name))
      .map((name) => [name, structuredClone(store[name])])
  );
}

function createBrowserMock(connect = async (): Promise<{ success: boolean; error?: string }> => ({ success: true })) {
  const now = Date.now();
  const localStore: Record<string, unknown> = {
    apiKey: "sk-initial-key",
    settings: {
      apiKey: "sk-initial-key",
      baseUrl: "https://api.deepseek.com/v1/chat/completions",
      model: "deepseek-flash",
      updatedAt: now + 100,
    },
  };
  const syncStore: Record<string, unknown> = {
    settings: {
      baseUrl: "https://api.deepseek.com/v1/chat/completions",
      model: "deepseek-flash",
      temperature: 0.7,
      promptTemplate: "测试系统提示词",
      thinkingEnabled: false,
      showSelectionToolbar: true,
      contextualSelectionEnabled: false,
      logLevel: "off",
      theme: "system",
      fontScalePercent: 100,
      updatedAt: now,
    },
  };
  const runtimeListeners = new Set<Listener>();
  const storageListeners = new Set<Listener>();
  const sentMessages: any[] = [];
  const localWrites: Record<string, unknown>[] = [];
  const syncWrites: Record<string, unknown>[] = [];

  const createStorageArea = (
    store: Record<string, unknown>,
    writesList: Record<string, unknown>[]
  ) => ({
    get: async (keys: string | string[] | null) =>
      selectStoredValues(store, keys),
    set: async (items: Record<string, unknown>) => {
      const snapshot = structuredClone(items);
      Object.assign(store, snapshot);
      writesList.push(snapshot);
    },
    remove: async (keys: string | string[]) => {
      for (const key of Array.isArray(keys) ? keys : [keys]) {
        delete store[key];
      }
    },
  });

  const browser = {
    runtime: {
      onMessage: {
        addListener(listener: Listener) {
          runtimeListeners.add(listener);
        },
        removeListener(listener: Listener) {
          runtimeListeners.delete(listener);
        },
      },
      async sendMessage(message: any) {
        sentMessages.push(structuredClone(message));
        if (message.action === "testApiConnection") return connect();
        if (message.action === "getDiagnosticLogs") {
          return { success: true, records: [], summary: { total: 0, errors: 0 } };
        }
        return { success: true };
      },
      getManifest: () => ({ version: "1.6.0", name: "人话翻译器" }),
      getURL: (path: string) => `chrome-extension://human-text/${path}`,
    },
    commands: {
      getAll: async () => [
        { name: "translate-selection", shortcut: "Alt+H" },
      ],
    },
    storage: {
      local: createStorageArea(localStore, localWrites),
      sync: createStorageArea(syncStore, syncWrites),
      onChanged: {
        addListener(listener: Listener) {
          storageListeners.add(listener);
        },
        removeListener(listener: Listener) {
          storageListeners.delete(listener);
        },
      },
    },
    tabs: {
      create: async () => {},
    },
  };

  return {
    browser,
    localStore,
    syncStore,
    localWrites,
    syncWrites,
    sentMessages,
  };
}

const restoreGlobals = preserveGlobals("browser", "chrome");

beforeEach(() => {
  document.body.innerHTML = "";
});

afterEach(() => {
  cleanup();
  restoreGlobals();
});

describe("Options 设置页面组件级交互与逻辑增强", () => {
  test("划词预设可改名、改提示词、排序、增删、重开和恢复默认", async () => {
    const mock = createBrowserMock();
    setTestGlobal("browser", mock.browser);
    setTestGlobal("chrome", mock.browser);
    const view = render(<Options />);
    await screen.findByDisplayValue("sk-initial-key");
    expect((screen.getByLabelText("按钮名称 1") as HTMLInputElement).value).toBe("举个例子");
    fireEvent.change(screen.getByLabelText("按钮名称 1"), { target: { value: "来个生活例子" } });
    fireEvent.change(screen.getByLabelText("提示词 1"), { target: { value: "用买菜讲清楚" } });
    fireEvent.click(screen.getByRole("button", { name: "下移预设 1" }));
    await waitFor(() => expect((mock.localStore.settings as any).selectionPresets[1]).toMatchObject({ name: "来个生活例子", prompt: "用买菜讲清楚" }));
    expect((mock.localStore.settings as any).selectionPresets[0].name).toBe("说人话");
    fireEvent.click(screen.getByRole("button", { name: "上移预设 2" }));
    fireEvent.click(screen.getByRole("button", { name: "添加预设" }));
    expect((screen.getByLabelText("按钮名称 5") as HTMLInputElement).value).toBe("新预设");
    fireEvent.click(screen.getByRole("button", { name: "删除预设 3" }));
    await waitFor(() => expect((mock.localStore.settings as any).selectionPresets.map((item: any) => item.name)).toEqual(["来个生活例子", "说人话", "为什么", "新预设"]));
    view.unmount();
    render(<Options />);
    await screen.findByDisplayValue("来个生活例子");
    expect((screen.getByLabelText("提示词 1") as HTMLTextAreaElement).value).toBe("用买菜讲清楚");
    fireEvent.click(screen.getByRole("button", { name: "恢复默认预设" }));
    await waitFor(() => expect((mock.localStore.settings as any).selectionPresets.map((item: any) => item.name)).toEqual(["举个例子", "说人话", "有啥区别", "为什么"]));
    for (let i = 0; i < 4; i++) fireEvent.click(screen.getByRole("button", { name: "删除预设 1" }));
    await waitFor(() => expect((mock.localStore.settings as any).selectionPresets).toEqual([]));
    expect(screen.queryByLabelText("按钮名称 1")).toBeNull();
  });

  test("ChatGPT 对话宽度可独立保存、重开恢复和重置", async () => {
    const mock = createBrowserMock();
    setTestGlobal("browser", mock.browser);
    setTestGlobal("chrome", mock.browser);
    const first = render(<Options />);
    const slider = screen.getByRole("slider", { name: "ChatGPT 对话宽度" }) as HTMLInputElement;
    await waitFor(() => expect(slider.disabled).toBe(false));
    fireEvent.change(slider, { target: { value: "135" } });
    await waitFor(() => expect(mock.localStore.chatGptWidthPercent).toBe(135));
    expect(mock.syncStore.chatGptWidthPercent).toBeUndefined();
    first.unmount();
    render(<Options />);
    await waitFor(() => expect((screen.getByRole("slider", { name: "ChatGPT 对话宽度" }) as HTMLInputElement).value).toBe("135"));
    fireEvent.click(screen.getByRole("button", { name: "恢复默认" }));
    await waitFor(() => expect(mock.localStore.chatGptWidthPercent).toBe(100));
  });

  test("回顾提示词默认可见，可自动保存到本机并恢复默认", async () => {
    const mock = createBrowserMock();
    setTestGlobal("browser", mock.browser);
    setTestGlobal("chrome", mock.browser);
    render(<Options />);
    await screen.findByDisplayValue("sk-initial-key");
    const field = screen.getByLabelText("回顾对话主线提示词") as HTMLTextAreaElement;
    const preset = field.value;
    expect(preset).toMatch(/^# ReCap/);
    fireEvent.change(field, { target: { value: "只回顾已经确认的决定。" } });
    await waitFor(() =>
      expect((mock.localStore.settings as any).recapPromptTemplate).toBe("只回顾已经确认的决定。")
    );
    expect((mock.syncStore.settings as any).recapPromptTemplate).toBeUndefined();
    fireEvent.click(screen.getByRole("button", { name: "恢复默认回顾提示词" }));
    await waitFor(() => expect((mock.localStore.settings as any).recapPromptTemplate).toBe(preset));
    expect(field.value).toBe(preset);
  });

  test("划词联网入口已移动到扩展弹窗", async () => {
    const mock = createBrowserMock();
    setTestGlobal("browser", mock.browser);
    setTestGlobal("chrome", mock.browser);
    render(<Options />);
    await screen.findByDisplayValue("sk-initial-key");
    expect(screen.queryByRole("checkbox", { name: "划词时联网查证" })).toBeNull();
  });

  test("段落说明支持悬停、键盘聚焦和 Escape，并展示发送内容与具体示例", async () => {
    const mock = createBrowserMock();
    setTestGlobal("browser", mock.browser);
    setTestGlobal("chrome", mock.browser);
    render(<Options />);
    await screen.findByDisplayValue("sk-initial-key");
    expect(screen.getByText("开启后，将选中文字和所在段落一起发给 AI，帮助它结合原文解释。")).toBeTruthy();
    const help = screen.getByRole("button", { name: "查看段落解释发送的信息和示例" });
    expect(screen.queryByRole("tooltip")).toBeNull();
    fireEvent.mouseEnter(help);
    const tooltip = screen.getByRole("tooltip");
    expect(tooltip.textContent).toContain("1. 会带什么信息");
    expect(tooltip.textContent).toContain("2000 个字符");
    expect(tooltip.textContent).toContain("页面标题和 URL 仅用于本地来源预览");
    expect(tooltip.textContent).toContain("2. 具体例子");
    expect(tooltip.textContent).toContain("这个方案要先跑通最小闭环，验证用户愿不愿意付费。");
    expect(tooltip.textContent).toContain("实际回答由模型生成");
    expect(help.getAttribute("aria-describedby")).toBe(tooltip.id);
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.mouseLeave(help);
    expect(screen.queryByRole("tooltip")).toBeNull();
    fireEvent.focus(help);
    expect(screen.getByRole("tooltip")).toBeTruthy();
    fireEvent.keyDown(help, { key: "Escape" });
    expect(screen.queryByRole("tooltip")).toBeNull();
    fireEvent.blur(help);
    fireEvent.focus(help);
    fireEvent.blur(help);
    expect(screen.queryByRole("tooltip")).toBeNull();
  });

  test("关闭划词操作条立即保存，重开设置保持关闭，密钥不会同步", async () => {
    const mock = createBrowserMock();
    setTestGlobal("browser", mock.browser);
    setTestGlobal("chrome", mock.browser);
    const view = render(<Options />);
    await screen.findByDisplayValue("sk-initial-key");
    const toggle = screen.getByLabelText("划词常用操作") as HTMLInputElement;
    expect(toggle.checked).toBe(true);
    fireEvent.click(toggle);
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("设置已保存"));
    expect((mock.localStore.settings as any).showSelectionToolbar).toBe(false);
    expect((mock.syncStore.settings as any).showSelectionToolbar).toBe(false);
    expect((mock.localStore.settings as any).showNativeFollowUp).toBe(true);
    expect((mock.syncStore.settings as any).showNativeFollowUp).toBe(true);
    expect((mock.syncStore.settings as any).apiKey).toBeUndefined();
    view.unmount();
    render(<Options />);
    await screen.findByDisplayValue("sk-initial-key");
    expect((screen.getByLabelText("划词常用操作") as HTMLInputElement).checked).toBe(false);
    const nativeToggle = screen.getByLabelText("AI 网站追问") as HTMLInputElement;
    expect(nativeToggle.checked).toBe(true);
    fireEvent.click(nativeToggle);
    await waitFor(() => expect((mock.localStore.settings as any).showNativeFollowUp).toBe(false));
    expect((mock.localStore.settings as any).showSelectionToolbar).toBe(false);
  });

  test("自动交互讲解默认开启，关闭后立即保存并在重开时保持关闭", async () => {
    const mock = createBrowserMock();
    setTestGlobal("browser", mock.browser);
    setTestGlobal("chrome", mock.browser);
    const view = render(<Options />);
    await screen.findByDisplayValue("sk-initial-key");

    const toggle = screen.getByLabelText("自动交互讲解") as HTMLInputElement;
    await waitFor(() => expect(toggle.disabled).toBe(false));
    expect(toggle.checked).toBe(true);
    fireEvent.click(toggle);
    await waitFor(() => expect(mock.localStore.sidepanel_genui_enabled).toBe(false));

    view.unmount();
    render(<Options />);
    await screen.findByDisplayValue("sk-initial-key");
    await waitFor(() => expect((screen.getByLabelText("自动交互讲解") as HTMLInputElement).checked).toBe(false));
  });

  test("文本输入自动保存最终值，连续切换不会丢失修改", async () => {
    const mock = createBrowserMock();
    setTestGlobal("browser", mock.browser);
    setTestGlobal("chrome", mock.browser);
    render(<Options />);
    const key = await screen.findByDisplayValue("sk-initial-key");
    fireEvent.change(key, { target: { value: "sk-edited" } });
    fireEvent.change(key, { target: { value: "sk-final" } });
    await waitFor(() => expect((mock.localStore.settings as any).apiKey).toBe("sk-final"));
    fireEvent.click(screen.getByLabelText("划词常用操作"));
    fireEvent.click(screen.getByLabelText("划词常用操作"));
    fireEvent.click(screen.getByLabelText("划词常用操作"));
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("设置已保存"));
    expect((mock.localStore.settings as any).showSelectionToolbar).toBe(false);
    expect((mock.localStore.settings as any).apiKey).toBe("sk-final");
  });

  test("保存失败显示重试提示，恢复存储后可保存", async () => {
    const mock = createBrowserMock();
    setTestGlobal("browser", mock.browser);
    setTestGlobal("chrome", mock.browser);
    render(<Options />);
    await screen.findByDisplayValue("sk-initial-key");
    const localSet = mock.browser.storage.local.set;
    const syncSet = mock.browser.storage.sync.set;
    mock.browser.storage.local.set = async () => { throw new Error("storage unavailable"); };
    mock.browser.storage.sync.set = async () => { throw new Error("storage unavailable"); };
    fireEvent.click(screen.getByLabelText("划词常用操作"));
    await waitFor(() => expect(screen.getByRole("status").textContent).toContain("保存失败"));
    mock.browser.storage.local.set = localSet;
    mock.browser.storage.sync.set = syncSet;
    fireEvent.click(screen.getByRole("button", { name: "重试保存" }));
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("设置已保存"));
    expect((mock.localStore.settings as any).showSelectionToolbar).toBe(false);
  });

  test("正确渲染 Header 品牌信息、Logo、标题与版本号 v1.6.0", async () => {
    const { browser } = createBrowserMock();
    setTestGlobal("browser", browser);
    setTestGlobal("chrome", browser);

    render(<Options />);

    expect(screen.getByText("人话翻译器")).toBeTruthy();
    expect(screen.getByText("v1.6.0")).toBeTruthy();
    const logo = screen.getByAltText("人话翻译器 Logo") as HTMLImageElement;
    expect(logo).toBeTruthy();
    expect(logo.getAttribute("src")).toBe("/icon/48.png");
  });

  test("设置分类仅保存在本机，重开恢复，无效分类显示全部", async () => {
    const mock = createBrowserMock();
    setTestGlobal("browser", mock.browser);
    setTestGlobal("chrome", mock.browser);
    const view = render(<Options />);
    await screen.findByDisplayValue("sk-initial-key");
    fireEvent.click(screen.getByRole("button", { name: "外观显示" }));
    expect(mock.localStore.optionsLastCategory).toBe("appearance");
    expect(mock.syncStore.optionsLastCategory).toBeUndefined();
    view.unmount();
    const restored = render(<Options />);
    await waitFor(() => expect(document.querySelector(".category-title")?.textContent).toBe("外观显示"));
    expect(screen.queryByText("API 设置")).toBeNull();
    restored.unmount();
    mock.localStore.optionsLastCategory = "unknown";
    render(<Options />);
    await screen.findByDisplayValue("sk-initial-key");
    expect(document.querySelector(".nav-tab[aria-current]")?.textContent).toBe("全部展开");
    const trigger = document.querySelector(".category-mobile button")!;
    fireEvent.click(trigger);
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "划词与交互" }));
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
  });

  test("支持 Tab 导航切换与全部展开过滤", async () => {
    const { browser } = createBrowserMock();
    setTestGlobal("browser", browser);
    setTestGlobal("chrome", browser);

    render(<Options />);

    // 初始状态下全部展开，应看到全部几个关键分类标题
    expect(screen.getByRole("heading", { name: "API 设置" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "交互偏好设置" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "外观与显示" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "问题诊断" })).toBeTruthy();

    // 切换到 'API 与模型' tab
    const apiTab = screen.getByRole("button", { name: /API 与模型/ });
    fireEvent.click(apiTab);

    expect(screen.getByRole("heading", { name: "API 设置" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "交互偏好设置" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "外观与显示" })).toBeNull();

    // 切换到 '外观显示' tab
    const appearanceTab = screen.getByRole("button", { name: /外观显示/ });
    fireEvent.click(appearanceTab);

    expect(screen.queryByRole("heading", { name: "API 设置" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "外观与显示" })).toBeNull();
    expect(document.querySelector(".category-title")?.textContent).toBe("外观显示");
    fireEvent.click(screen.getByRole("button", { name: "讲解记忆" }));
    expect(document.querySelector(".section-header h2")).toBeNull();
    expect(screen.getByText(/备份不包含讲解记忆/)).toBeTruthy();

    // 切回 '全部展开' tab
    const allTab = screen.getByRole("button", { name: /全部展开/ });
    fireEvent.click(allTab);

    expect(screen.getByRole("heading", { name: "API 设置" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "交互偏好设置" })).toBeTruthy();
  });

  test("API Key 状态 Badge 与 Base URL Chips 激活态高亮", async () => {
    const mock = createBrowserMock();
    const { browser } = mock;
    setTestGlobal("browser", browser);
    setTestGlobal("chrome", browser);

    render(<Options />);

    // 等待初始加载设置
    await waitFor(() => {
      expect(screen.getByText("已配置")).toBeTruthy();
    });

    // DeepSeek 的 chip 应该带有 active 类
    const deepseekChip = screen.getByRole("button", { name: /DeepSeek/ });
    expect(deepseekChip.className).toContain("active");

    // A legacy provider preset and a manually typed address must not forward
    // the old key. Clearing it enables both routes.
    const volcanoChip = screen.getByRole("button", { name: /火山引擎/ }) as HTMLButtonElement;
    const address = screen.getByLabelText("API 地址") as HTMLInputElement;
    expect(volcanoChip.disabled).toBe(true);
    expect(address.readOnly).toBe(true);
    fireEvent.click(volcanoChip);
    fireEvent.change(address, { target: { value: "https://example.test/chat/completions" } });
    expect(address.value).toBe("https://api.deepseek.com/v1/chat/completions");

    fireEvent.change(screen.getByLabelText("API Key *"), { target: { value: "" } });
    expect(volcanoChip.disabled).toBe(false);
    expect(address.readOnly).toBe(false);
    fireEvent.click(volcanoChip);
    expect(volcanoChip.className).toContain("active");
    expect(deepseekChip.className).not.toContain("active");
    expect(address.value).toContain("volces.com");
    expect((screen.getByRole("button", { name: "测试连接" }) as HTMLButtonElement).disabled).toBe(true);
    await waitFor(() => expect((mock.localStore.settings as any).apiKey).toBe(""));
    expect((mock.localStore.settings as any).baseUrl).toContain("volces.com");
    expect((mock.syncStore.settings as any).apiKey).toBeUndefined();
  });

  test("测试 API 连接成功后自动持久化保存设置", async () => {
    const { browser, sentMessages } = createBrowserMock();
    setTestGlobal("browser", browser);
    setTestGlobal("chrome", browser);

    render(<Options />);

    // 等待初始配置加载完毕
    await waitFor(() => {
      expect(screen.getByDisplayValue("sk-initial-key")).toBeTruthy();
    });

    const testBtn = screen.getByRole("button", { name: /测试连接/ });
    await act(async () => {
      fireEvent.click(testBtn);
    });

    await waitFor(() => {
      expect(screen.getByText(/API连接测试成功，设置已自动保存/)).toBeTruthy();
    });

    const testMsg = sentMessages.find((m) => m.action === "testApiConnection");
    expect(testMsg).toBeTruthy();
    expect(testMsg.apiKey).toBe("sk-initial-key");
  });

  test("首次设置选择服务商、保存测试结果，并进入划词示例", async () => {
    const mock = createBrowserMock();
    delete mock.localStore.apiKey;
    mock.localStore.settings = {};
    mock.syncStore.settings = {};
    setTestGlobal("browser", mock.browser);
    setTestGlobal("chrome", mock.browser);
    render(<Options />);

    await screen.findByRole("region", { name: "第一次使用" });
    const connect = screen.getByRole("button", { name: "测试连接" }) as HTMLButtonElement;
    expect(connect.disabled).toBe(true);
    expect(screen.queryByRole("link", { name: /打开示例网页/ })).toBeNull();

    const provider = screen.getByRole("button", { name: "Kimi" }) as HTMLButtonElement;
    fireEvent.click(provider);
    expect(provider.getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByDisplayValue("https://api.moonshot.cn/v1/chat/completions")).toBeTruthy();
    expect(screen.getByDisplayValue("kimi-k2.6")).toBeTruthy();
    const key = screen.getByLabelText("API Key *") as HTMLInputElement;
    expect(document.activeElement).toBe(key);
    expect(key.type).toBe("password");
    fireEvent.change(key, { target: { value: "test-only-kimi-key" } });
    expect(provider.disabled).toBe(true);
    fireEvent.click(connect);

    const sample = await screen.findByRole("link", { name: /打开示例网页/ });
    expect(sample.getAttribute("href")).toStartWith("https://github.com/davidLi17/humanTextReact/");
    expect(mock.sentMessages.filter((entry) => entry.action === "testApiConnection")).toEqual([{
      action: "testApiConnection",
      apiKey: "test-only-kimi-key",
      baseUrl: "https://api.moonshot.cn/v1/chat/completions",
      model: "kimi-k2.6",
    }]);
    expect((mock.localStore.settings as any).apiKey).toBe("test-only-kimi-key");
    expect(JSON.stringify(mock.syncWrites)).not.toContain("test-only-kimi-key");
    fireEvent.change(screen.getByLabelText("模型 ID"), { target: { value: "custom-model" } });
    expect(screen.queryByRole("link", { name: /打开示例网页/ })).toBeNull();
  });

  test("无本机密钥时仍保留同步来的自定义地址和模型", async () => {
    const mock = createBrowserMock();
    delete mock.localStore.apiKey;
    mock.localStore.settings = {};
    mock.syncStore.settings = { baseUrl: "https://example.test/chat/completions", model: "custom-model" };
    setTestGlobal("browser", mock.browser);
    setTestGlobal("chrome", mock.browser);
    render(<Options />);

    await screen.findByDisplayValue("custom-model");
    expect(screen.queryByRole("region", { name: "第一次使用" })).toBeNull();
    expect(screen.getByDisplayValue("https://example.test/chat/completions")).toBeTruthy();
    expect(mock.sentMessages.some((message) => message.action === "testApiConnection")).toBe(false);
  });

  test("不测试空地址，配置变化后忽略过期的连接结果", async () => {
    let finishTest!: (value: { success: boolean }) => void;
    const mock = createBrowserMock(() => new Promise((resolve) => { finishTest = resolve; }));
    delete mock.localStore.apiKey;
    mock.localStore.settings = {};
    mock.syncStore.settings = {};
    setTestGlobal("browser", mock.browser);
    setTestGlobal("chrome", mock.browser);
    render(<Options />);

    await screen.findByRole("region", { name: "第一次使用" });
    const key = screen.getByLabelText("API Key *");
    const url = screen.getByLabelText("API 地址");
    fireEvent.change(url, { target: { value: "" } });
    fireEvent.change(key, { target: { value: "test-only-key" } });
    const connect = screen.getByRole("button", { name: "测试连接" }) as HTMLButtonElement;
    expect(connect.disabled).toBe(true);
    expect(mock.sentMessages.some((message) => message.action === "testApiConnection")).toBe(false);
    fireEvent.change(key, { target: { value: "" } });
    fireEvent.change(url, { target: { value: "https://api.deepseek.com/v1/chat/completions" } });
    fireEvent.change(key, { target: { value: "test-only-key" } });
    fireEvent.click(connect);
    fireEvent.change(key, { target: { value: "new-only-test-key" } });
    expect((screen.getByRole("button", { name: "测试中..." }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => finishTest({ success: true }));
    expect(screen.queryByRole("link", { name: /打开示例网页/ })).toBeNull();
    expect(screen.queryByText(/API连接测试成功/)).toBeNull();
  });

  test("连接失败只展示固定提示，不展示服务商返回的密钥", async () => {
    const mock = createBrowserMock(async () => ({
      success: false,
      error: "API Key无效或已过期（服务商返回：Invalid token sk-initial-key）",
    }));
    setTestGlobal("browser", mock.browser);
    setTestGlobal("chrome", mock.browser);
    render(<Options />);

    await screen.findByDisplayValue("sk-initial-key");
    fireEvent.click(screen.getByRole("button", { name: "测试连接" }));
    const error = await screen.findByText(/密钥无效或已过期/);
    expect(error.textContent).not.toContain("Invalid token");
    expect(error.textContent).not.toContain("sk-initial-key");
  });

  test("主题三个图标直接切换并保存选中模式", async () => {
    const { browser, localStore } = createBrowserMock();
    setTestGlobal("browser", browser);
    setTestGlobal("chrome", browser);
    render(<Options />);
    await screen.findByDisplayValue("sk-initial-key");
    fireEvent.click(screen.getByRole("button", { name: /外观显示/ }));
    for (const [label, mode] of [["深色", "dark"], ["浅色", "light"], ["跟随系统", "system"]]) {
      const button = screen.getByRole("button", { name: label });
      fireEvent.click(button);
      expect(button.getAttribute("aria-pressed")).toBe("true");
      if (mode !== "system") expect(document.documentElement.getAttribute("data-theme")).toBe(mode);
      await waitFor(() => expect((localStore.settings as any).theme).toBe(mode));
      const others = screen.getAllByRole("button").filter((item) => item.hasAttribute("aria-pressed") && item !== button);
      expect(others.every((item) => item.getAttribute("aria-pressed") === "false")).toBe(true);
    }
  });

  test("外观设置模块包含实时字号效果预览卡片", async () => {
    const { browser } = createBrowserMock();
    setTestGlobal("browser", browser);
    setTestGlobal("chrome", browser);

    render(<Options />);

    // 切换到外观显示 tab
    const appearanceTab = screen.getByRole("button", { name: /外观显示/ });
    fireEvent.click(appearanceTab);

    expect(screen.getByText("实时字号效果预览")).toBeTruthy();
    expect(screen.getByText(/心智对齐/)).toBeTruthy();
    expect(screen.getByText(/人话翻译：/)).toBeTruthy();
  });

  test("顶栏操作区支持快捷保存与重置默认", async () => {
    const { browser } = createBrowserMock();
    setTestGlobal("browser", browser);
    setTestGlobal("chrome", browser);

    render(<Options />);

    const saveBtns = screen.getAllByRole("button", { name: /保存设置/ });
    expect(saveBtns.length).toBeGreaterThanOrEqual(1);

    const topResetBtn = screen.getByRole("button", { name: /重置默认/ });
    expect(topResetBtn).toBeTruthy();
  });
});
