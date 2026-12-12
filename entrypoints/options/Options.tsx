import {
  DEFAULT_SETTINGS,
  LOG_LEVELS,
  MESSAGE_TYPES,
  LogLevel,
  THEME_MODES,
  ThemeMode,
} from "@/entrypoints/shared/constants";
import { initializeLogger, optionsLogger } from "@/entrypoints/shared/logger";
import { PilotSettings } from "./PilotSettings";
import {
  DIAGNOSTIC_STATE_KEY,
  isDiagnosticSessionActive,
  startDiagnosticSession,
  stopDiagnosticSession,
} from "@/entrypoints/shared/logger/diagnostics";
import type {
  DiagnosticLogRecord,
  DiagnosticLogSummary,
  DiagnosticSessionState,
} from "@/entrypoints/shared/logger/types";
import { getApiOrigin, SettingsUtils } from "@/entrypoints/shared/settingsUtils";
import { useFirstUseHint } from "@/entrypoints/shared/FirstUseGuide";
import { DEFAULT_RECAP_PROMPT, MAX_RECAP_PROMPT_CHARS } from "@/entrypoints/shared/recapPrompt";
import { FontScaleControl } from "@/entrypoints/shared/FontScaleControl";
import { useFontScale } from "@/entrypoints/shared/useFontScale";
import { useGenUiFeature } from "@/entrypoints/sidepanel/genui/useGenUiRequest";
import {
  buildBackup,
  createBackupFileName,
  formatSectionNames,
  restoreBackup,
  validateBackup,
} from "@/entrypoints/shared/dataBackup";
import {
  AllApplication,
  Api,
  Bug,
  Caution,
  Check,
  CheckCorrect,
  Computer,
  Clear,
  Copy,
  Download,
  Down,
  BookOpen,
  OpenOne,
  Moon,
  PauseOne,
  Platte,
  PreviewClose,
  PreviewCloseOne,
  Protect,
  Refresh,
  SaveOne,
  SettingTwo,
  Sun,
  Upload,
} from "@icon-park/react";
import { useEffect, useRef, useState } from "react";
import { API_HINTS, API_PLATFORM_HINTS, MODEL_HINTS, QUICK_SETUP_APIS, QUICK_SETUP_SAMPLE } from "./config";
import "./Options.less";
import SelectionContextHelp from "./SelectionContextHelp";
import ChatGptWidthControl from "./ChatGptWidthControl";
import SelectionPresetsControl from "./SelectionPresetsControl";
import type { SelectionPreset } from "../shared/selectionPresets";

interface Settings {
  selectionPresets: SelectionPreset[];
  apiKey: string;
  baseUrl: string;
  model: string;
  temperature: number;
  promptTemplate: string;
  recapPromptTemplate?: string;
  thinkingEnabled: boolean;
  showSelectionToolbar: boolean;
  showNativeFollowUp: boolean;
  contextualSelectionEnabled: boolean;
  selectionWebCheck?: boolean;
  logLevel: LogLevel;
  theme: ThemeMode;
  fontScalePercent: number;
}

import { MemorySettings } from "../shared/ExplanationMemoryControls";

export type TabCategory =
  | "all"
  | "api"
  | "interaction"
  | "memory"
  | "appearance"
  | "diagnostics";

interface TabItem {
  id: TabCategory;
  label: string;
  icon: typeof Api;
}

function canApplyQuickPreset({ baseUrl, model }: Pick<Settings, "baseUrl" | "model">) {
  const endpoint = baseUrl.trim();
  const modelId = model.trim();
  return QUICK_SETUP_APIS.some((api) =>
    (!endpoint || endpoint === api.url) && (!modelId || modelId === api.defaultModel)
  );
}

function connectionErrorHint(error: unknown) {
  const message = typeof error === "string" ? error : "";
  // Never render the provider's error body: it can echo credentials.
  if (message.startsWith("API Key无效")) return "密钥无效或已过期，请检查是否选对了服务商。";
  if (message.startsWith("API 账户余额不足")) return "账户余额不足或套餐已过期。";
  if (message.startsWith("无权访问")) return "当前账户无法使用该模型，请检查权限。";
  if (message.startsWith("API地址或模型不存在")) return "接口地址或模型不存在，请核对设置。";
  if (message.startsWith("请求频率过高")) return "请求频率过高，请稍后重试。";
  if (message.startsWith("网络连接失败") || message.startsWith("请求超时")) return "请检查接口地址和网络。";
  return "请检查服务商、密钥、模型和网络后重试。";
}

const TABS: TabItem[] = [
  { id: "all", label: "全部展开", icon: AllApplication },
  { id: "api", label: "API 与模型", icon: Api },
  { id: "interaction", label: "划词与交互", icon: SettingTwo },
  { id: "memory", label: "讲解记忆", icon: BookOpen },
  { id: "appearance", label: "外观显示", icon: Platte },
  { id: "diagnostics", label: "备份与诊断", icon: Protect },
];

const CATEGORY_KEY = "optionsLastCategory";

function Options() {
  const {
    fontScalePercent,
    performFontScaleAction,
    fontScaleSaveStatus,
  } = useFontScale();
  const [settings, setSettings] = useState<Settings>({ ...DEFAULT_SETTINGS, apiKey: "" });
  const [activeTab, setActiveTab] = useState<TabCategory>("all");
  const [menuOpen, setMenuOpen] = useState(false);
  const categoryButton = useRef<HTMLButtonElement>(null);
  const navigation = useRef<HTMLElement>(null);
  const selectedByUser = useRef(false);
  const title = TABS.find(tab => tab.id === activeTab)!.label;

  useEffect(() => {
    let cancelled = false;
    void browser.storage.local.get(CATEGORY_KEY).then(stored => {
      const tab = TABS.find(item => item.id === stored[CATEGORY_KEY]);
      if (tab && !cancelled && !selectedByUser.current) setActiveTab(tab.id);
    }).catch(() => optionsLogger.warn("无法恢复设置分类"));
    return () => { cancelled = true; };
  }, []);

  function selectCategory(id: TabCategory) {
    selectedByUser.current = true;
    setActiveTab(id);
    setMenuOpen(false);
    if (menuOpen) categoryButton.current?.focus({ preventScroll: true });
    if (navigation.current && navigation.current.parentElement!.getBoundingClientRect().top < 0) {
      navigation.current.parentElement!.scrollIntoView({ block: "start" });
    }
    void browser.storage.local.set({ [CATEGORY_KEY]: id })
      .catch(() => optionsLogger.warn("无法保存设置分类"));
  }

  const genUiFeature = useGenUiFeature((message) =>
    optionsLogger.error(message)
  );

  const [showApiKey, setShowApiKey] = useState(false);
  const [showQuickSetup, setShowQuickSetup] = useState(false);
  const setupHint = useFirstUseHint("setup", showQuickSetup);
  const apiRevision = useRef(0);

  const [saveStatus, setSaveStatus] = useState<
    "idle" | "saving" | "saved" | "error"
  >("idle");
  const [shortcut, setShortcut] = useState("");
  const [testStatus, setTestStatus] = useState<
    "idle" | "testing" | "success" | "error"
  >("idle");
  const [testMessage, setTestMessage] = useState("");
  const [diagnosticState, setDiagnosticState] =
    useState<DiagnosticSessionState | null>(null);
  const [diagnosticSummary, setDiagnosticSummary] =
    useState<DiagnosticLogSummary>({
      total: 0,
      errors: 0,
    });
  const [diagnosticMessage, setDiagnosticMessage] = useState("");
  const [diagnosticBusy, setDiagnosticBusy] = useState(false);
  const [diagnosticNow, setDiagnosticNow] = useState(Date.now());
  const [backupBusy, setBackupBusy] = useState(false);
  const [backupFeedback, setBackupFeedback] = useState<{
    type: "success" | "error";
    text: string;
  } | null>(null);
  const backupFileInputRef = useRef<HTMLInputElement>(null);
  const saveQueueRef = useRef<Promise<unknown>>(Promise.resolve());
  const pendingSettingsRef = useRef<Partial<Settings>>({});
  const failedSettingsRef = useRef<Partial<Settings>>({});
  const autoSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const saveRevisionRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (autoSaveTimerRef.current) clearTimeout(autoSaveTimerRef.current);
      // Flush the last text edit when leaving the settings page.
      if (Object.keys(pendingSettingsRef.current).length) void flushAutoSave();
    };
  }, []);

  const manifestVersion =
    browser?.runtime?.getManifest?.()?.version || "1.6.0";

  const [isStandalone, setIsStandalone] = useState(false);

  // 检测是否已经在独立全屏标签页中打开
  useEffect(() => {
    const checkStandalone = () => {
      try {
        const inIframe = window.self !== window.top;
        if (window.innerWidth > 768) setMenuOpen(false);
        const isWide = window.innerWidth >= 800;
        setIsStandalone(!inIframe && isWide);
      } catch {
        setIsStandalone(false);
      }
    };
    checkStandalone();
    window.addEventListener("resize", checkStandalone);
    return () => window.removeEventListener("resize", checkStandalone);
  }, []);

  // 加载设置
  useEffect(() => {
    void initializeLogger("options").then(() =>
      optionsLogger.info("设置页面加载")
    );

    loadSettings();
    loadShortcut();
    void loadDiagnosticState();
    void refreshDiagnosticSummary();
  }, []);

  useEffect(() => {
    const intervalId = window.setInterval(() => {
      setDiagnosticNow(Date.now());
      if (
        diagnosticState &&
        !isDiagnosticSessionActive(diagnosticState, Date.now())
      ) {
        setDiagnosticState(null);
      }
    }, 1000);

    const storageListener = (changes: any, areaName: string) => {
      if (areaName !== "local" || !changes[DIAGNOSTIC_STATE_KEY]) return;
      const nextState = changes[DIAGNOSTIC_STATE_KEY]
        .newValue as DiagnosticSessionState | undefined;
      setDiagnosticState(
        isDiagnosticSessionActive(nextState) ? nextState : null
      );
    };
    browser.storage.onChanged.addListener(storageListener);

    return () => {
      window.clearInterval(intervalId);
      browser.storage.onChanged.removeListener(storageListener);
    };
  }, [diagnosticState]);

  useEffect(() => {
    if (!isDiagnosticSessionActive(diagnosticState)) return;

    const intervalId = window.setInterval(
      () => void refreshDiagnosticSummary(),
      3000
    );
    return () => window.clearInterval(intervalId);
  }, [diagnosticState?.expiresAt]);

  // 根据设置应用主题（支持系统跟随）
  useEffect(() => {
    const cleanup = applyTheme(settings.theme);
    return cleanup;
  }, [settings.theme]);

  useEffect(() => {
    setSettings((previous) =>
      previous.fontScalePercent === fontScalePercent
        ? previous
        : { ...previous, fontScalePercent }
    );
  }, [fontScalePercent]);

  const applyTheme = (mode: ThemeMode) => {
    const root = document.documentElement;
    const media =
      window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)");

    const setDataTheme = (val: "light" | "dark" | "system") => {
      if (val === "system") {
        root.removeAttribute("data-theme");
        // 同步一次系统当前主题
        root.setAttribute("data-theme", media?.matches ? "dark" : "light");
      } else {
        root.setAttribute("data-theme", val);
      }
    };

    setDataTheme(mode as any);

    // 当选择系统时，监听系统主题变化
    const listener = () => {
      if (mode === THEME_MODES.SYSTEM) {
        root.setAttribute("data-theme", media?.matches ? "dark" : "light");
      }
    };
    media?.addEventListener?.("change", listener);
    return () => media?.removeEventListener?.("change", listener);
  };

  const loadSettings = async () => {
    try {
      const s = await SettingsUtils.getSettings();
      const configured = SettingsUtils.isApiKeyConfigured(s.apiKey);
      setSettings((prev) => ({ ...prev, ...s, apiKey: configured ? s.apiKey : "" }));
      setShowQuickSetup(!configured && canApplyQuickPreset(s));
    } catch (error) {
      optionsLogger.error("加载设置失败:", error);
    }
  };

  const loadShortcut = async () => {
    try {
      const commands = await browser.commands.getAll();
      const translateCommand = commands.find(
        (cmd: any) => cmd.name === "translate-selection"
      );
      if (translateCommand && translateCommand.shortcut) {
        setShortcut(translateCommand.shortcut);
      }
    } catch (error) {
      optionsLogger.error("加载快捷键失败:", error);
    }
  };

  const handleOpenInTab = () => {
    try {
      const url =
        typeof browser?.runtime?.getURL === "function"
          ? browser.runtime.getURL("/options.html")
          : window.location.href;
      window.open(url, "_blank");
    } catch {
      window.open(window.location.href, "_blank");
    }
  };

  const persistSettings = (patch: Partial<Settings>): Promise<boolean> => {
    const revision = ++saveRevisionRef.current;
    const settingsWithoutFontScale = { ...patch };
    delete settingsWithoutFontScale.fontScalePercent;
    if (mountedRef.current) setSaveStatus("saving");
    const operation = saveQueueRef.current.then(async () => {
      const nextSettings = { ...failedSettingsRef.current, ...settingsWithoutFontScale };
      try {
        await SettingsUtils.setSettings(nextSettings);
        failedSettingsRef.current = {};
        await initializeLogger("options");
        if (mountedRef.current && revision === saveRevisionRef.current) {
          setSaveStatus("saved");
        }
        return true;
      } catch (error) {
        failedSettingsRef.current = nextSettings;
        optionsLogger.error("保存设置失败:", error);
        if (mountedRef.current && revision === saveRevisionRef.current) {
          setSaveStatus("error");
        }
        return false;
      }
    });
    saveQueueRef.current = operation;
    return operation;
  };

  const flushAutoSave = (): Promise<boolean> => {
    if (autoSaveTimerRef.current) clearTimeout(autoSaveTimerRef.current);
    autoSaveTimerRef.current = null;
    const patch = pendingSettingsRef.current;
    pendingSettingsRef.current = {};
    return persistSettings(patch);
  };

  const handleSave = (_showStatus = true): Promise<boolean> => {
    pendingSettingsRef.current = { ...settings, ...pendingSettingsRef.current };
    return flushAutoSave();
  };

  const loadDiagnosticState = async () => {
    try {
      const stored = await browser.storage.local.get(DIAGNOSTIC_STATE_KEY);
      const nextState = stored?.[
        DIAGNOSTIC_STATE_KEY
      ] as DiagnosticSessionState | undefined;
      setDiagnosticState(
        isDiagnosticSessionActive(nextState) ? nextState : null
      );
    } catch (error) {
      optionsLogger.error("读取诊断状态失败:", error);
    }
  };

  const getDiagnosticLogs = async (): Promise<DiagnosticLogRecord[]> => {
    const response = await browser.runtime.sendMessage({
      action: MESSAGE_TYPES.GET_DIAGNOSTIC_LOGS,
    });
    if (!response?.success) {
      throw new Error(response?.error || "读取诊断日志失败");
    }
    if (response.summary) {
      setDiagnosticSummary(response.summary);
    }
    return response.records || [];
  };

  const refreshDiagnosticSummary = async () => {
    try {
      await getDiagnosticLogs();
    } catch (error) {
      optionsLogger.error("刷新诊断日志摘要失败:", error);
    }
  };

  const beginDiagnostics = async () => {
    if (diagnosticBusy) return;
    setDiagnosticBusy(true);
    setDiagnosticMessage("");
    try {
      const state = await startDiagnosticSession();
      setDiagnosticState(state);
      setDiagnosticNow(Date.now());
      setDiagnosticSummary({ total: 0, errors: 0 });
      setDiagnosticMessage("诊断已开启");
      await initializeLogger("options");
      optionsLogger.info("诊断模式已开启", { expiresAt: state.expiresAt });
    } catch (error) {
      setDiagnosticMessage("开启诊断失败");
      optionsLogger.error("开启诊断模式失败:", error);
    } finally {
      setDiagnosticBusy(false);
    }
  };

  const endDiagnostics = async () => {
    if (diagnosticBusy) return;
    setDiagnosticBusy(true);
    try {
      await stopDiagnosticSession();
      setDiagnosticState(null);
      setDiagnosticMessage("诊断已停止，已有日志仍可导出");
    } catch (error) {
      setDiagnosticMessage("停止诊断失败");
      optionsLogger.error("停止诊断模式失败:", error);
    } finally {
      setDiagnosticBusy(false);
    }
  };

  const clearDiagnostics = async () => {
    if (diagnosticBusy) return;
    setDiagnosticBusy(true);
    try {
      const response = await browser.runtime.sendMessage({
        action: MESSAGE_TYPES.CLEAR_DIAGNOSTIC_LOGS,
      });
      if (!response?.success) throw new Error(response?.error);
      setDiagnosticSummary({ total: 0, errors: 0 });
      setDiagnosticMessage("诊断日志已清空");
    } catch (error) {
      setDiagnosticMessage("清空日志失败");
      optionsLogger.error("清空诊断日志失败:", error);
    } finally {
      setDiagnosticBusy(false);
    }
  };

  const createDiagnosticExport = (records: DiagnosticLogRecord[]) => ({
    exportedAt: new Date().toISOString(),
    extension: browser.runtime.getManifest().name,
    version: browser.runtime.getManifest().version,
    records,
  });

  const copyDiagnostics = async () => {
    if (diagnosticBusy) return;
    setDiagnosticBusy(true);
    try {
      const records = await getDiagnosticLogs();
      await navigator.clipboard.writeText(
        JSON.stringify(createDiagnosticExport(records), null, 2)
      );
      setDiagnosticMessage("诊断日志已复制到剪贴板");
    } catch (error: any) {
      setDiagnosticMessage(`复制日志失败: ${error?.message || "未知错误"}`);
      optionsLogger.error("复制诊断日志失败:", error);
    } finally {
      setDiagnosticBusy(false);
    }
  };

  const downloadDiagnostics = async () => {
    if (diagnosticBusy) return;
    setDiagnosticBusy(true);
    try {
      const records = await getDiagnosticLogs();
      const blob = new Blob(
        [JSON.stringify(createDiagnosticExport(records), null, 2)],
        { type: "application/json" }
      );
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `human-text-diagnostics-${new Date()
        .toISOString()
        .replace(/[:.]/g, "-")}.json`;
      link.click();
      URL.revokeObjectURL(url);
      setDiagnosticMessage("诊断日志已开始下载");
    } catch (error: any) {
      setDiagnosticMessage(`下载日志失败: ${error?.message || "未知错误"}`);
      optionsLogger.error("下载诊断日志失败:", error);
    } finally {
      setDiagnosticBusy(false);
    }
  };

  const handleExportBackup = async () => {
    if (backupBusy) return;
    setBackupBusy(true);
    setBackupFeedback(null);
    try {
      const backup = await buildBackup();
      const blob = new Blob([JSON.stringify(backup, null, 2)], {
        type: "application/json",
      });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = createBackupFileName();
      link.click();
      URL.revokeObjectURL(url);
      optionsLogger.info("数据备份已导出", {
        history: backup.data.history.length,
        jargon: backup.data.jargon.length,
        sessions: backup.data.sessions.sessions.length,
      });
      setBackupFeedback({
        type: "success",
        text: `导出成功：已下载包含 ${backup.data.history.length} 条历史、${backup.data.jargon.length} 条生词、${backup.data.sessions.sessions.length} 个会话的备份文件。`,
      });
    } catch (error: any) {
      optionsLogger.error("导出备份失败:", error);
      setBackupFeedback({
        type: "error",
        text: `导出备份失败：${error?.message || "未知错误"}`,
      });
    } finally {
      setBackupBusy(false);
    }
  };

  const handleImportBackupFile = async (file: File) => {
    if (backupBusy) return;
    setBackupBusy(true);
    setBackupFeedback(null);
    try {
      let parsed: unknown;
      try {
        parsed = JSON.parse(await file.text());
      } catch {
        throw new Error("所选文件不是有效的 JSON 文件");
      }

      const validation = validateBackup(parsed);
      if (!validation.valid || !validation.backup) {
        throw new Error(validation.error || "备份文件格式不正确");
      }
      const backup = validation.backup;

      const confirmed = window.confirm(
        `导入备份将覆盖当前全部数据：\n\n` +
          `· 翻译历史 ${backup.data.history.length} 条\n` +
          `· 生词本 ${backup.data.jargon.length} 条\n` +
          `· 侧边栏会话 ${backup.data.sessions.sessions.length} 个\n` +
          `· 用户设置（API Key 不受影响，备份中也不包含 API Key）\n\n` +
          `当前的历史、生词本、会话与设置将被替换，且无法撤销。确定要继续吗？`
      );
      if (!confirmed) return;

      const result = await restoreBackup(backup);
      if (result.failed.length === 0) {
        setBackupFeedback({
          type: "success",
          text: `恢复成功：${formatSectionNames(result.restored)} 已覆盖导入。侧边栏如已打开，请关闭后重新打开即可看到恢复的会话；其他页面如未生效请刷新页面。`,
        });
      } else if (result.restored.length > 0) {
        setBackupFeedback({
          type: "error",
          text: `部分恢复成功：${formatSectionNames(result.restored)} 已导入，但 ${formatSectionNames(result.failed)} 失败。${(result.errors || []).join(" ")}`,
        });
      } else {
        throw new Error(
          (result.errors || ["所有数据均写入失败，请重试"]).join(" ")
        );
      }
      optionsLogger.info("数据备份恢复完成", {
        restored: result.restored,
        failed: result.failed,
      });
    } catch (error: any) {
      optionsLogger.error("导入备份失败:", error);
      setBackupFeedback({
        type: "error",
        text: `导入备份失败：${error?.message || "未知错误"}`,
      });
    } finally {
      setBackupBusy(false);
    }
  };

  const handleBackupFileChange = async (
    event: React.ChangeEvent<HTMLInputElement>
  ) => {
    const file = event.target.files?.[0];
    // 重置 input，允许用户连续选择同一个文件
    event.target.value = "";
    if (!file) return;
    await handleImportBackupFile(file);
  };

  const invalidateConnection = () => {
    ++apiRevision.current;
    if (testStatus !== "testing") {
      setTestStatus("idle");
      setTestMessage("");
    }
  };

  const patchInputs = (patch: Partial<Settings>, immediate = false) => {
    if ("apiKey" in patch || "baseUrl" in patch || "model" in patch) invalidateConnection();
    setSettings((prev) => ({ ...prev, ...patch }));
    pendingSettingsRef.current = { ...pendingSettingsRef.current, ...patch };
    // Invalidate completion messages from older writes while text is pending.
    ++saveRevisionRef.current;
    setSaveStatus("saving");
    if (autoSaveTimerRef.current) clearTimeout(autoSaveTimerRef.current);
    if (immediate) {
      void flushAutoSave();
    } else {
      autoSaveTimerRef.current = setTimeout(() => void flushAutoSave(), 400);
    }
  };

  const configuredKey = SettingsUtils.isApiKeyConfigured(settings.apiKey);
  const compatiblePreset = canApplyQuickPreset(settings);
  const canTest = configuredKey && Boolean(getApiOrigin(settings.baseUrl) && settings.model.trim());

  const handleInputChange = (field: keyof Settings, value: string | number | boolean) => {
    if (field === "baseUrl") {
      if (configuredKey && getApiOrigin(settings.baseUrl) !== getApiOrigin(value)) return;
      patchInputs({ baseUrl: String(value), ...(configuredKey ? {} : { apiKey: "" }) });
      return;
    }
    if (field === "apiKey") {
      patchInputs({ apiKey: String(value), baseUrl: settings.baseUrl, model: settings.model });
      return;
    }
    patchInputs({ [field]: value }, typeof value === "boolean");
  };

  const openShortcutSettings = () => {
    browser.tabs.create({ url: "chrome://extensions/shortcuts" });
  };

  // 测试API密钥连接并自动持久化
  const testApiKey = async () => {
    if (!canTest || testStatus === "testing") return;
    const revision = apiRevision.current;
    setTestStatus("testing");
    setTestMessage("正在测试API连接...");

    const report = (status: "success" | "error", message: string) => {
      if (!mountedRef.current) return;
      const sameConfiguration = apiRevision.current === revision;
      setTestStatus(sameConfiguration ? status : "idle");
      setTestMessage(sameConfiguration ? message : "");
    };

    try {
      const response = await browser.runtime.sendMessage({
        action: "testApiConnection",
        apiKey: settings.apiKey.trim(),
        baseUrl: settings.baseUrl.trim(),
        model: settings.model.trim(),
      });
      if (!response?.success) {
        report("error", `❌ 连接失败：${connectionErrorHint(response?.error)}`);
        return;
      }
      if (!mountedRef.current || apiRevision.current !== revision) {
        report("success", "");
        return;
      }
      const saved = await flushAutoSave();
      report(saved ? "success" : "error", saved
        ? "✅ API连接测试成功，设置已自动保存！接口有响应，试译可进一步确认模型可用。"
        : "连接测试成功，但设置未保存。请重试连接。");
    } catch {
      report("error", "❌ 测试失败，请检查扩展或网络后重试。");
    }
  };

  const handleReset = () => {
    if (confirm("确定要重置所有设置为默认值吗？")) {
      invalidateConnection();
      setSettings({ ...DEFAULT_SETTINGS, apiKey: "" });
      pendingSettingsRef.current = { ...DEFAULT_SETTINGS };
      void flushAutoSave();
      performFontScaleAction("reset");
    }
  };

  const diagnosticsActive = isDiagnosticSessionActive(
    diagnosticState,
    diagnosticNow
  );
  const diagnosticRemainingSeconds = diagnosticsActive
    ? Math.max(
        0,
        Math.ceil((diagnosticState.expiresAt - diagnosticNow) / 1000)
      )
    : 0;
  const diagnosticRemainingLabel = `${Math.floor(
    diagnosticRemainingSeconds / 60
  )
    .toString()
    .padStart(2, "0")}:${(diagnosticRemainingSeconds % 60)
    .toString()
    .padStart(2, "0")}`;

  const showApiSection = activeTab === "all" || activeTab === "api";
  const showInteractionSection =
    activeTab === "all" || activeTab === "interaction";
  const showAppearanceSection =
    activeTab === "all" || activeTab === "appearance";
  const showDiagnosticsSection =
    activeTab === "all" || activeTab === "diagnostics";

  return (
    <div className="options-container">
      {saveStatus !== "idle" && (
        <div className={`auto-save-toast global-save-status ${saveStatus}`} role="status" aria-live="polite">
          {saveStatus === "saving" && "正在保存…"}
          {saveStatus === "saved" && "设置已保存"}
          {saveStatus === "error" && (
            <>保存失败，请重试 <button type="button" onClick={() => void handleSave()}>重试保存</button></>
          )}
        </div>
      )}
      {/* 顶部 Header */}
      <header className="options-header">
        <div className="header-brand">
          <img
            src="/icon/48.png"
            alt="人话翻译器 Logo"
            className="header-logo"
            width={48}
            height={48}
          />
          <div className="header-title-group">
            <div className="header-title-row">
              <h1 className="header-title">人话翻译器</h1>
              <span className="header-version">v{manifestVersion}</span>
            </div>
            <p className="header-subtitle">
              借助 AI 的力量，将专业术语与行业黑话翻译成通俗易懂的「人话」
            </p>
          </div>
        </div>

        <div className="header-actions">
          {/* 在新标签页打开按钮 / 已在独立标签页 */}
          {isStandalone ? (
            <span
              className="tab-mode-badge"
              title="当前页面已在浏览器独立全屏标签页中运行"
            >
              <CheckCorrect theme="outline" size="14" />
              <span>已在独立标签页</span>
            </span>
          ) : (
            <button
              type="button"
              className="header-action-btn open-tab-btn"
              onClick={handleOpenInTab}
              title="在新标签页中打开完整设置页"
            >
              <OpenOne theme="outline" size="15" />
              <span>新标签页打开</span>
            </button>
          )}

          {/* 顶栏重置默认快捷按钮 */}
          <button
            type="button"
            className="header-action-btn"
            onClick={handleReset}
            title="重置所有设置项为初始默认值"
          >
            <Refresh theme="outline" size="15" />
            <span>重置默认</span>
          </button>

          {/* 全局保存状态指示器 */}
          <div className={`global-save-status ${saveStatus}`}>
            <span className="status-dot" />
            <span className="status-text">
              {saveStatus === "saving" && "正在保存..."}
              {saveStatus === "saved" && "设置已保存"}
              {saveStatus === "error" && "保存失败，请检查"}
              {saveStatus === "idle" && "设置就绪"}
            </span>
          </div>

          {/* 顶部快速保存 */}
          <button
            type="button"
            className={`header-action-btn primary-save ${saveStatus}`}
            onClick={() => void handleSave(true)}
            disabled={saveStatus === "saving"}
          >
            <SaveOne theme="outline" size="15" />
            <span>{saveStatus === "saving" ? "保存中" : "保存设置"}</span>
          </button>
        </div>
      </header>

      {/* 分类导航栏 */}
      <div className="options-layout">
      <nav ref={navigation} className="options-nav" aria-label="设置类别导航"
        onBlur={event => {
          if (!event.currentTarget.contains(event.relatedTarget)) setMenuOpen(false);
        }}
        onKeyDown={event => {
          if (event.key === "Escape" && menuOpen) {
            setMenuOpen(false);
            categoryButton.current?.focus();
          }
        }}>
        <h2 className="category-mobile">
          <button ref={categoryButton} type="button" aria-expanded={menuOpen}
            aria-controls="options-categories" onClick={() => setMenuOpen(!menuOpen)}>
            {title}<Down size="18" />
          </button>
        </h2>
        <div className="category-list" data-open={menuOpen} id="options-categories">
        {TABS.map((tab) => {
          const IconComp = tab.icon;
          const isActive = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              className={`nav-tab ${isActive ? "active" : ""}`}
              aria-current={isActive ? "page" : undefined}
              onClick={() => selectCategory(tab.id)}
            >
              <IconComp theme="outline" size="16" />
              <span>{tab.label}</span>
            </button>
          );
        })}
        </div>
      </nav>

      {/* 设置内容卡片 */}
      <main className="options-content">
        <h2 className="category-title">{title}</h2>
        {/* API 设置卡片 */}
        {showApiSection && (
          <>
            <section className="settings-section" data-category="api">
              <div className="section-header">
                <h2>API 设置</h2>
                <p className="section-desc">
                  配置 OpenAI 兼容格式的大语言模型服务接入点与认证密钥
                </p>
              </div>

              {showQuickSetup && setupHint.visible && (
                <section className="quick-setup" aria-label="第一次使用">
                  <button type="button" className="quick-setup-close" onClick={setupHint.dismiss} aria-label="关闭新手引导">×</button>
                  <h3>第一次使用</h3>
                  <p>选服务商，填入它的密钥，再点「测试连接」。</p>
                  <div className="chip-container">
                    {QUICK_SETUP_APIS.map((api) => {
                      const active = settings.baseUrl === api.url && settings.model === api.defaultModel;
                      return (
                        <button
                          key={api.name}
                          className={`api-hint chip ${active ? "active" : ""}`}
                          type="button"
                          aria-pressed={active}
                          disabled={configuredKey || !compatiblePreset}
                          onClick={() => {
                            if (configuredKey || !compatiblePreset || !api.defaultModel) return;
                            patchInputs({ baseUrl: api.url, model: api.defaultModel, apiKey: "" });
                            document.getElementById("apiKey")?.focus();
                          }}
                        >{api.name === "月之暗面" ? "Kimi" : api.name}</button>
                      );
                    })}
                  </div>
                  {configuredKey && <p>要换快速设置的服务商，请先清空已填的密钥。</p>}
                  {!compatiblePreset && <p>已修改地址或模型，请在下方继续手动配置。</p>}
                  {QUICK_SETUP_APIS.filter((api) => api.url === settings.baseUrl && api.platformUrl).map((api) => (
                    <a key={api.name} href={api.platformUrl} target="_blank" rel="noreferrer">
                      到 {api.name === "月之暗面" ? "Kimi" : api.name} 官网获取密钥 ↗
                    </a>
                  ))}
                </section>
              )}

              <div className="setting-item">
                <div className="api-key-header-row">
                  <label htmlFor="apiKey">API Key *</label>
                  <div className="api-key-status-group">
                    {configuredKey ? (
                      <span className="api-key-badge configured">
                        <Check theme="outline" size="12" />
                        已配置
                      </span>
                    ) : (
                      <span className="api-key-badge missing">
                        <Caution theme="outline" size="12" />
                        未配置
                      </span>
                    )}
                  </div>
                </div>
                <div className="api-key-input-group">
                  <input
                    type={showApiKey ? "text" : "password"}
                    id="apiKey"
                    value={settings.apiKey}
                    onChange={(e) => handleInputChange("apiKey", e.target.value)}
                    placeholder="请输入你的 API Key"
                  />
                  <button
                    type="button"
                    className="toggle-api-key-btn"
                    onClick={() => setShowApiKey(!showApiKey)}
                    title={showApiKey ? "隐藏 API Key" : "显示 API Key"}
                  >
                    {showApiKey ? (
                      <PreviewClose
                        theme="outline"
                        size="18"
                        fill="currentColor"
                        strokeLinejoin="bevel"
                        strokeLinecap="square"
                      />
                    ) : (
                      <PreviewCloseOne
                        theme="outline"
                        size="18"
                        fill="currentColor"
                        strokeLinejoin="bevel"
                        strokeLinecap="square"
                      />
                    )}
                  </button>
                  <button
                    className="test-api-btn"
                    onClick={testApiKey}
                    disabled={!canTest || testStatus === "testing"}
                  >
                    {testStatus === "testing" ? "测试中..." : "测试连接"}
                  </button>
                </div>
                <div className="setting-hint">
                  <span className="hint-label">获取 API Key 官方控制台:</span>
                  <div className="chip-container">
                    {API_PLATFORM_HINTS.filter((p) => p.url).map((platform) => (
                      <a
                        key={platform.name}
                        className="api-platform-hint chip link"
                        href={platform.url}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        {platform.name}
                        <span className="chip-external">↗</span>
                      </a>
                    ))}
                  </div>
                </div>
                {testStatus !== "idle" && (
                  <div className={`test-status ${testStatus}`} aria-live="polite">{testMessage}</div>
                )}
                {showQuickSetup && testStatus === "success" && (
                  <p className="setting-hint">
                    <a href={QUICK_SETUP_SAMPLE} target="_blank" rel="noreferrer">打开示例网页 ↗</a>
                    ，选中「Chrome Extension Manifest V3」，点「浮窗翻译」或用右键菜单「人话翻译」。
                  </p>
                )}
              </div>

              <div className="setting-item">
                <label htmlFor="baseUrl">API 地址</label>
                <input
                  type="text"
                  id="baseUrl"
                  value={settings.baseUrl}
                  onChange={(e) => handleInputChange("baseUrl", e.target.value)}
                  readOnly={configuredKey}
                  aria-describedby={configuredKey ? "api-address-locked-note" : undefined}
                  placeholder="https://api.deepseek.com/v1/chat/completions"
                />
                {configuredKey && (
                  <p id="api-address-locked-note" className="setting-hint">更换 API 地址或服务商前，请先清空上方密钥，再填入新服务商的密钥。</p>
                )}
                <div className="setting-hint">
                  <span className="hint-label">支持的 API 服务 (点击快速填入):</span>
                  <div className="chip-container">
                    {API_HINTS.map((api) => {
                      const isSelected = api.url
                        ? settings.baseUrl.trim() === api.url.trim()
                        : Boolean(settings.baseUrl.trim()) &&
                          !API_HINTS.some(
                            (h) => h.url && h.url.trim() === settings.baseUrl.trim()
                          );
                      const originLocked = configuredKey &&
                        (!api.url || getApiOrigin(api.url) !== getApiOrigin(settings.baseUrl));
                      return (
                        <button
                          type="button"
                          key={api.name}
                          className={`api-hint chip ${isSelected ? "active" : ""}`}
                          disabled={originLocked}
                          onClick={() => {
                            if (originLocked) return;
                            if (api.url) {
                              const recommendedModel = api.defaultModel && (!settings.model ||
                                API_HINTS.some((hint) => hint.defaultModel === settings.model))
                                ? api.defaultModel
                                : settings.model;
                              patchInputs({
                                baseUrl: api.url,
                                model: recommendedModel,
                                ...(configuredKey ? {} : { apiKey: "" }),
                              });
                            } else {
                              const input = document.getElementById("baseUrl");
                              input?.focus();
                            }
                          }}
                          title={
                            api.url
                              ? `点击填入: ${api.url}${api.defaultModel ? ` (推荐模型: ${api.defaultModel})` : ""}`
                              : "聚焦输入自定义地址"
                          }
                        >
                          {api.name}
                          {isSelected && <span className="chip-check">✓</span>}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>

              <div className="setting-item">
                <label htmlFor="model">模型 ID</label>
                <input
                  type="text"
                  id="model"
                  value={settings.model}
                  onChange={(e) => handleInputChange("model", e.target.value)}
                  placeholder="请输入模型ID，如：deepseek-flash"
                />
                <div className="setting-hint">
                  <p>网页元素问答会同时发送文本与截图，需要支持图片的模型。DeepSeek 请使用 deepseek-flash（V4.1 Flash），可配合思考模式。<a href="https://api-docs.deepseek.com/guides/vision/" target="_blank" rel="noreferrer">官方图片输入说明</a></p>
                  <span className="hint-label">常用模型推荐 (点击快速填入):</span>
                  <div className="model-hint-container chip-container">
                    {MODEL_HINTS.map((hint) => {
                      const isSelected = settings.model === hint;
                      return (
                        <button
                          type="button"
                          key={hint}
                          className={`model-hint chip ${isSelected ? "active" : ""}`}
                          onClick={() => handleInputChange("model", hint)}
                          title={`点击填入: ${hint}`}
                        >
                          {hint}
                          {isSelected && <span className="chip-check">✓</span>}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>

              <div className="setting-item">
                <label htmlFor="temperature">
                  Temperature 创造性 ({settings.temperature})
                </label>
                <input
                  type="range"
                  id="temperature"
                  min="0"
                  max="2"
                  step="0.1"
                  value={settings.temperature}
                  onChange={(e) =>
                    handleInputChange("temperature", parseFloat(e.target.value))
                  }
                />
                <div className="setting-hint">
                  控制模型回答的创造性与确定性，值越小越严谨，推荐值 0.3 ~ 0.7。
                </div>
              </div>
            </section>

            {/* 提示词设置卡片 */}
            <section className="settings-section" data-category="api">
              <div className="section-header">
                <h2>提示词设置</h2>
                <p className="section-desc">
                  分别配置普通解释和侧栏回顾使用的提示词
                </p>
              </div>

              <div className="setting-item">
                <label htmlFor="promptTemplate">提示词模板</label>
                <textarea
                  id="promptTemplate"
                  value={settings.promptTemplate}
                  onChange={(e) =>
                    handleInputChange("promptTemplate", e.target.value)
                  }
                  placeholder="请输入 AI 的解释方式和表达要求"
                  rows={4}
                />
                <div className="setting-hint">
                  提示词将作为系统指令发送给 AI，待翻译文本会自动作为用户消息发送，无需填写占位符。
                </div>
              </div>

              <div className="setting-item">
                <label htmlFor="recapPromptTemplate">回顾对话主线提示词</label>
                <textarea
                  id="recapPromptTemplate"
                  value={settings.recapPromptTemplate ?? DEFAULT_RECAP_PROMPT}
                  onChange={(event) =>
                    handleInputChange("recapPromptTemplate", event.target.value)
                  }
                  aria-describedby="recapPromptHint"
                  maxLength={MAX_RECAP_PROMPT_CHARS}
                  rows={8}
                />
                <div className="setting-hint" id="recapPromptHint">
                  修改后自动保存在本机。点侧栏「回顾对话主线」，就用这份提示词回顾当前对话。留空时使用默认提示词。
                </div>
                <button
                  type="button"
                  className="diagnostic-btn secondary"
                  onClick={() => {
                    handleInputChange("recapPromptTemplate", DEFAULT_RECAP_PROMPT);
                    void flushAutoSave();
                  }}
                >
                  恢复默认回顾提示词
                </button>
              </div>
            </section>
          </>
        )}

        {/* 交互偏好卡片 */}
        {showInteractionSection && (
          <>
            {import.meta.env.PILOT_PERSONAL && <PilotSettings />}

            <section className="settings-section" data-category="interaction">
              <div className="section-header">
                <h2>交互偏好设置</h2>
                <p className="section-desc">
                  个性化定制划选文字浮窗操作条、思考过程与上下文理解
                </p>
              </div>

              <div className="setting-item">
                <label htmlFor="thinkingEnabled">思考模式</label>
                <div className="switch-container">
                  <input
                    type="checkbox"
                    id="thinkingEnabled"
                    checked={settings.thinkingEnabled}
                    onChange={(e) =>
                      handleInputChange("thinkingEnabled", e.target.checked)
                    }
                    className="switch-input"
                  />
                  <label htmlFor="thinkingEnabled" className="switch-label"></label>
                </div>
                <div className="setting-hint">
                  开启后将折叠展示 AI 的推理思考链，清晰了解黑话翻译背后的拆解逻辑。
                </div>
              </div>

              <SelectionPresetsControl presets={settings.selectionPresets}
                onChange={selectionPresets => patchInputs({ selectionPresets })} />

              <div className="setting-item">
                <label htmlFor="genUiEnabled">自动交互讲解</label>
                <div className="switch-container">
                  <input
                    type="checkbox"
                    id="genUiEnabled"
                    checked={genUiFeature.enabled}
                    disabled={!genUiFeature.ready}
                    onChange={(event) => genUiFeature.toggle(event.target.checked)}
                    className="switch-input"
                  />
                  <label htmlFor="genUiEnabled" className="switch-label"></label>
                </div>
                <div className="setting-hint">
                  过程、关系或数值变化适合用图解释时，随回答一起展示。关闭后仍可点「画给我看」补图。
                </div>
              </div>

              <div className="setting-item">
                <label htmlFor="showNativeFollowUp">AI 网站追问</label>
                <div className="switch-container">
                  <input
                    type="checkbox"
                    id="showNativeFollowUp"
                    checked={settings.showNativeFollowUp}
                    onChange={(e) =>
                      handleInputChange("showNativeFollowUp", e.target.checked)
                    }
                    className="switch-input"
                  />
                  <label htmlFor="showNativeFollowUp" className="switch-label"></label>
                </div>
                <div className="setting-hint">
                  在 ChatGPT、Gemini、Kimi 的回复里选中文字时显示「追问」，只加入原网站输入框，不自动发送。
                </div>
              </div>

              <div className="setting-item">
                <label htmlFor="showSelectionToolbar">划词常用操作</label>
                <div className="switch-container">
                  <input
                    type="checkbox"
                    id="showSelectionToolbar"
                    checked={settings.showSelectionToolbar}
                    onChange={(e) =>
                      handleInputChange("showSelectionToolbar", e.target.checked)
                    }
                    className="switch-input"
                  />
                  <label htmlFor="showSelectionToolbar" className="switch-label"></label>
                </div>
                <div className="setting-hint">
                  选中文字时显示「浮窗翻译」「侧边栏追问」和「复制」。
                </div>
              </div>

              <div className="setting-item">
                <label htmlFor="contextualSelectionEnabled">结合当前段落解释</label>
                <div className="switch-container">
                  <input
                    type="checkbox"
                    id="contextualSelectionEnabled"
                    checked={settings.contextualSelectionEnabled}
                    onChange={(e) =>
                      handleInputChange(
                        "contextualSelectionEnabled",
                        e.target.checked
                      )
                    }
                    className="switch-input"
                  />
                  <label
                    htmlFor="contextualSelectionEnabled"
                    className="switch-label"
                  ></label>
                </div>
                <div className="setting-hint">
                  开启后，将选中文字和所在段落一起发给 AI，帮助它结合原文解释。
                  <SelectionContextHelp />
                </div>
              </div>

            </section>

            <section className="settings-section" data-category="interaction">
              <div className="section-header">
                <h2>快捷键设置</h2>
                <p className="section-desc">
                  配置全局快速调起人话翻译的快捷键组合
                </p>
              </div>

              <div className="setting-item">
                <label>当前快捷键</label>
                <div style={{ display: "flex", alignItems: "center", gap: "12px", flexWrap: "wrap" }}>
                  <div className="shortcut-display">{shortcut || "未设置"}</div>
                  <button className="shortcut-btn" onClick={openShortcutSettings}>
                    修改快捷键
                  </button>
                </div>
                <div className="setting-hint">
                  点击按钮打开 Chrome 扩展快捷键设置中心（支持自定义 Option+D / Alt+D 等快捷键）。
                </div>
              </div>
            </section>
          </>
        )}

        {/* 外观显示卡片 */}
        {showAppearanceSection && (
          <section className="settings-section" data-category="appearance">
            <div className="section-header">
              <h2>外观与显示</h2>
              <p className="section-desc">
                调整界面明暗色彩风格、全局字体显示比例与开发者调试日志
              </p>
            </div>

            <div className="setting-item">
              <label id="themeModeLabel">主题模式</label>
              <div className="theme-mode-buttons" role="group" aria-labelledby="themeModeLabel">
                {[
                  { value: THEME_MODES.LIGHT, label: "浅色", Icon: Sun },
                  { value: THEME_MODES.DARK, label: "深色", Icon: Moon },
                  { value: THEME_MODES.SYSTEM, label: "跟随系统", Icon: Computer },
                ].map(({ value, label, Icon }) => (
                  <button
                    key={value}
                    type="button"
                    aria-pressed={settings.theme === value}
                    onClick={() => patchInputs({ theme: value }, true)}
                  >
                    <Icon theme="outline" size="19" />
                    <span>{label}</span>
                  </button>
                ))}
              </div>
              <div className="setting-hint">
                选择界面色彩风格；选择“跟随系统”将随操作系统的暗黑模式自动切换。
              </div>
            </div>

            <div className="setting-item">
              <label>扩展字体大小</label>
              <FontScaleControl
                value={fontScalePercent}
                saveStatus={fontScaleSaveStatus}
                onDecrease={() => performFontScaleAction("decrease")}
                onReset={() => performFontScaleAction("reset")}
                onIncrease={() => performFontScaleAction("increase")}
              />
              <div className="setting-hint">
                同步调整侧边栏、Popup、设置页和网页内扩展浮窗文字；也可使用 Command/Ctrl + 加号、减号或 0。
              </div>

              {/* 实时字号效果预览卡片 */}
              <div className="font-scale-preview-card">
                <div className="preview-header">
                  <span>实时字号效果预览</span>
                  <span className="preview-scale-tag">当前缩放: {fontScalePercent}%</span>
                </div>
                <div className="preview-original">
                  <strong>选中文本（黑话原文）：</strong>
                  <span>
                    “我们本次 Q3 主要是对核心模块进行心智对齐，打通底层链路并赋能上游协同生态，沉淀行业抓手……”
                  </span>
                </div>
                <div className="preview-translation">
                  <strong>人话翻译：</strong>
                  <span>
                    “我们第三季度主要把大家的想法统一一下，修好底层接口，让其他业务团队用起来更省心，总结一套成熟好用的做法。”
                  </span>
                </div>
              </div>
            </div>

            <ChatGptWidthControl />

            <div className="setting-item">
              <label htmlFor="logLevel">日志级别</label>
              <select
                id="logLevel"
                value={settings.logLevel}
                onChange={(e) =>
                  handleInputChange("logLevel", e.target.value as LogLevel)
                }
                className="log-level-select"
              >
                <option value={LOG_LEVELS.OFF}>关闭日志</option>
                <option value={LOG_LEVELS.ERROR}>仅错误 (Error)</option>
                <option value={LOG_LEVELS.WARN}>警告及以上 (Warn)</option>
                <option value={LOG_LEVELS.INFO}>信息及以上 (Info)</option>
                <option value={LOG_LEVELS.DEBUG}>全部详细调试 (Debug)</option>
              </select>
              <div className="setting-hint">
                控制控制台中显示的日志级别，便于开发调试和日常使用排查。
              </div>
            </div>
          </section>
        )}

        {(activeTab === "all" || activeTab === "memory") && <MemorySettings />}

        {/* 备份与诊断卡片 */}
        {showDiagnosticsSection && (
          <>
            <section className="settings-section diagnostics-section" data-category="diagnostics">
              <div className="section-header">
                <h2>问题诊断</h2>
                <p className="section-desc">
                  临时开启会话级诊断记录，排查接口异常并导出脱敏日志
                </p>
              </div>

              <div className="diagnostic-status-row">
                <div>
                  <div
                    className={`diagnostic-status ${
                      diagnosticsActive ? "active" : "inactive"
                    }`}
                  >
                    <span className="diagnostic-status-dot" />
                    {diagnosticsActive
                      ? `正在记录 · ${diagnosticRemainingLabel}`
                      : "诊断未开启"}
                  </div>
                  <div className="diagnostic-summary">
                    <span>记录 {diagnosticSummary.total}</span>
                    <span>错误 {diagnosticSummary.errors}</span>
                    <span>
                      最近{" "}
                      {diagnosticSummary.latestTimestamp
                        ? new Date(
                            diagnosticSummary.latestTimestamp
                          ).toLocaleTimeString()
                        : "暂无"}
                    </span>
                  </div>
                </div>

                {diagnosticsActive ? (
                  <button
                    type="button"
                    className="diagnostic-btn stop"
                    onClick={endDiagnostics}
                    disabled={diagnosticBusy}
                  >
                    <PauseOne theme="outline" size="16" />
                    停止诊断
                  </button>
                ) : (
                  <button
                    type="button"
                    className="diagnostic-btn start"
                    onClick={beginDiagnostics}
                    disabled={diagnosticBusy}
                  >
                    <Bug theme="outline" size="16" />
                    开启 30 分钟诊断
                  </button>
                )}
              </div>

              <div className="diagnostic-actions">
                <button
                  type="button"
                  className="diagnostic-btn secondary"
                  onClick={copyDiagnostics}
                  disabled={diagnosticBusy || diagnosticSummary.total === 0}
                >
                  <Copy theme="outline" size="16" />
                  复制日志
                </button>
                <button
                  type="button"
                  className="diagnostic-btn secondary"
                  onClick={downloadDiagnostics}
                  disabled={diagnosticBusy || diagnosticSummary.total === 0}
                >
                  <Download theme="outline" size="16" />
                  下载 JSON
                </button>
                <button
                  type="button"
                  className="diagnostic-btn clear"
                  onClick={clearDiagnostics}
                  disabled={diagnosticBusy || diagnosticSummary.total === 0}
                >
                  <Clear theme="outline" size="16" />
                  清空日志
                </button>
              </div>

              {diagnosticMessage && (
                <div className="diagnostic-message" role="status">
                  {diagnosticMessage}
                </div>
              )}
              <div className="setting-hint" style={{ marginTop: "16px" }}>
                诊断记录仅保存在当前浏览器会话，API Key、原文、译文和图片会自动脱敏。
              </div>
            </section>

            <section className="settings-section" data-category="diagnostics">
              <div className="section-header">
                <h2>数据备份</h2>
                <p className="section-desc">
                  一键聚合导出翻译历史、生词本、会话与设置，支持跨设备还原
                </p>
              </div>

              <div className="setting-hint" style={{ marginBottom: "16px" }}>
                将翻译历史、生词本、侧边栏会话与用户设置聚合导出为一个 JSON
                文件，换机或重装扩展时可一键恢复。备份不包含 API Key 和讲解记忆。
              </div>

              <div className="diagnostic-actions">
                <button
                  type="button"
                  className="diagnostic-btn secondary"
                  onClick={handleExportBackup}
                  disabled={backupBusy}
                >
                  <Download theme="outline" size="16" />
                  导出完整备份
                </button>
                <button
                  type="button"
                  className="diagnostic-btn secondary"
                  onClick={() => backupFileInputRef.current?.click()}
                  disabled={backupBusy}
                >
                  <Upload theme="outline" size="16" />
                  导入备份文件
                </button>
                <input
                  ref={backupFileInputRef}
                  type="file"
                  accept="application/json,.json"
                  className="backup-file-input"
                  onChange={handleBackupFileChange}
                />
              </div>

              {backupFeedback && (
                <div
                  className={`backup-message ${backupFeedback.type}`}
                  role="status"
                >
                  {backupFeedback.text}
                </div>
              )}
              <div className="setting-hint" style={{ marginTop: "16px" }}>
                导入备份会覆盖当前的历史记录、生词本、侧边栏会话与设置项（API Key
                不受影响，绝不会被覆盖）；恢复后其他页面可能需要刷新生效。
              </div>
            </section>
          </>
        )}
      </main>
      </div>

      {/* 底部操作条 */}
      <footer className="options-footer">
        <div style={{ color: "var(--ht-muted)", fontSize: "calc(13px * var(--ht-font-scale, 1))" }}>
          人话翻译器 · 通俗易懂读懂大千世界
        </div>
        <div className="button-group">
          <button className="reset-btn" onClick={handleReset}>
            恢复默认配置
          </button>

          <button
            type="button"
            className={`save-btn ${saveStatus}`}
            onClick={() => void handleSave(true)}
            disabled={saveStatus === "saving"}
          >
            {saveStatus === "saving" && "保存中..."}
            {saveStatus === "saved" && "已保存"}
            {saveStatus === "error" && "保存失败"}
            {saveStatus === "idle" && "保存设置"}
          </button>
        </div>
      </footer>
    </div>
  );
}

export default Options;
