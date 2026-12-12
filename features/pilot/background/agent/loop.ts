/**
 * Multi-step Chrome Side Panel Agent execution loop.
 * Coordinates:
 * - Streaming OpenAI-compatible LLM calls
 * - CDP browser tool execution + visual page feedback
 * - Multimodal vision screenshot attachment (on-demand & optional Auto-Vision)
 * - Optional high-risk action approval pause/resume
 * - Session state persistence & live broadcast to Side Panel
 */

import {
  SESSIONS_STORAGE_KEY,
  CURRENT_SESSION_KEY,
  ACCEPTED_TASKS_KEY,
  TOOL_LABELS,
} from '../../shared/defaults';
import { recordDiagnosticLog } from '../../shared/diagnostics';
import { RequestTimeoutGuard } from '@/entrypoints/shared/requestTimeout';
import type {
  AgentSessionState,
  AgentSettings,
  PendingApproval,
  PlanStep,
  SavedSessionSummary,
  TabSummary,
  TimelineItem,
} from '../../shared/types';
import { claimTab, releaseTab, isTabAttached } from '../cdp/debugger';
import {
  BROWSER_TOOLS,
  captureViewportScreenshot,
  detectHighRiskAction,
  executeBrowserTool,
} from '../cdp/tools';
import { setActiveTabVisual } from '../cdp/visuals';
import {
  streamChatCompletion,
  assistantMessage,
  type LLMContentPart,
  type LLMMessage,
} from './llm';
import { buildSystemPrompt } from './prompt';
import { compactHistory, estimateContextTokens, estimateTextTokens, pruneVisionImages, repairToolPairs } from './context';

const MAX_SAVED_SESSIONS = 20;

function uid(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

function toTabSummary(tab: Browser.tabs.Tab): TabSummary {
  return {
    id: tab.id ?? -1,
    title: tab.title ?? '无标题标签页',
    url: tab.url ?? '',
    favIconUrl: tab.favIconUrl,
    active: Boolean(tab.active),
    windowId: tab.windowId,
    groupId: tab.groupId,
  };
}

function isControllableUrl(url?: string): boolean {
  if (!url) return false;
  return /^https?:\/\//i.test(url);
}

interface StoredSessionRecord {
  state: AgentSessionState;
  messages: LLMMessage[];
}

export class AgentRunner {
  private state: AgentSessionState;
  private messages: LLMMessage[] = [];
  private abortController: AbortController | null = null;
  private approvalResolvers = new Map<string, (approved: boolean) => void>();
  private controlledTabId: number | null = null;
  private activeRun: Promise<string> | null = null;
  private acceptedTasks: string[] = [];
  private keepVisionImages = 2;
  private saveQueue: Promise<void> = Promise.resolve();
  private onStateChange: (state: AgentSessionState) => void;
  private onHistoryChange: (history: SavedSessionSummary[]) => void;

  constructor(
    onStateChange: (state: AgentSessionState) => void,
    onHistoryChange: (history: SavedSessionSummary[]) => void,
  ) {
    this.onStateChange = onStateChange;
    this.onHistoryChange = onHistoryChange;
    this.state = this.createFreshState(null);
  }

  private createFreshState(activeTab: TabSummary | null): AgentSessionState {
    return {
      sessionId: uid('sess'),
      requestId: '',
      title: '新任务',
      status: 'idle',
      activeTab,
      plan: [],
      timeline: [],
      currentStep: 0,
      maxSteps: 25,
      pendingApproval: null,
      errorMessage: null,
      updatedAt: Date.now(),
    };
  }

  public getState(): AgentSessionState {
    if (this.abortController && !['thinking', 'acting', 'awaiting_approval'].includes(this.state.status)) {
      return { ...this.state, status: 'acting' };
    }
    return this.state;
  }

  private emit(): void {
    // Terminal state is published only after this run releases its debugger and saves.
    if (this.abortController && !['thinking', 'acting', 'awaiting_approval'].includes(this.state.status)) return;
    this.state.updatedAt = Date.now();
    this.onStateChange({
      ...this.state,
      plan: [...this.state.plan],
      timeline: [...this.state.timeline],
    });
  }

  public async initialize(): Promise<void> {
    const raw = await browser.storage.local.get([CURRENT_SESSION_KEY, ACCEPTED_TASKS_KEY]);
    this.acceptedTasks = (raw[ACCEPTED_TASKS_KEY] as string[]) ?? [];
    const map = await this.readSessionsMap();
    const record = map[raw[CURRENT_SESSION_KEY] as string] ??
      Object.values(map).sort((a, b) => b.state.updatedAt - a.state.updatedAt)[0];
    if (record) {
      this.state = record.state;
      this.messages = this.restoreMessages(record.messages ?? []);
      this.markInterrupted();
      await this.persistCurrentSession();
    }
  }

  private restoreMessages(messages: LLMMessage[]): LLMMessage[] {
    const paired = repairToolPairs(messages);
    return [{ role: 'system', content: buildSystemPrompt() }, ...paired.filter((m) => m.role !== 'system')];
  }

  private markInterrupted(): void {
    if (['thinking', 'acting', 'awaiting_approval'].includes(this.state.status)) {
      this.state.status = 'stopped';
      this.state.pendingApproval = null;
      this.settlePlanOnTerminal('stopped');
      this.state.plan = this.state.plan.map((step) => step.note === '已手动停止' ? { ...step, note: '上次中断' } : step);
      this.state.timeline = this.state.timeline.map((item) => {
        if (item.kind === 'assistant') return { ...item, streaming: false };
        if (item.kind === 'tool' && ['running', 'pending_approval'].includes(item.status))
          return { ...item, status: 'error', summary: '上次中断，操作结果未知，请先核实' };
        return item;
      });
      this.state.timeline.push({ kind: 'outcome', id: uid('out'), status: 'stopped', interrupted: true,
        summary: '上次执行中断。已恢复保存到的文字进度，不会自动继续；操作结果请先核实。',
        timestamp: Date.now(), stepsExecuted: this.state.currentStep });
    }
  }

  public get busy(): boolean {
    return this.activeRun !== null;
  }

  public async acceptTask(requestId: string, sessionId: string, prompt: string, tabId: number,
    settings: AgentSettings, signal: AbortSignal): Promise<string> {
    if (this.activeRun) throw new Error('当前任务仍在执行，请等待或停止后再发送。');
    if (this.acceptedTasks.includes(requestId)) throw new Error('该请求已经处理，请查看操作记录。');
    const controller = new AbortController();
    const cancel = () => controller.abort(signal.reason);
    signal.throwIfAborted();
    signal.addEventListener('abort', cancel, { once: true });
    // Keep the worker awake even before the first debugger attach or while awaiting approval.
    const keepAlive = new RequestTimeoutGuard(controller, { armStreamingTimeouts: false });
    this.abortController = controller;
    try {
      this.activeRun = this.run(requestId, sessionId, prompt, tabId, settings, controller);
      return await this.activeRun;
    } finally {
      keepAlive.dispose();
      signal.removeEventListener('abort', cancel);
      this.abortController = null;
      this.activeRun = null;
    }
  }

  private async run(requestId: string, sessionId: string, prompt: string, tabId: number,
    settings: AgentSettings, controller: AbortController): Promise<string> {
    const previous = { state: this.state, messages: this.messages };
    const history = this.state.sessionId === sessionId ? this.messages
      : (await this.readSessionsMap())[sessionId]?.messages ?? [];
    controller.signal.throwIfAborted();
    // Only the current turn belongs on this answer's progress card.
    this.state = {
      ...this.createFreshState(null), requestId, sessionId, sourceTabId: tabId,
      title: prompt.slice(0, 32), status: 'thinking', maxSteps: settings.maxSteps,
      timeline: [{ kind: 'user', id: uid('usr'), text: prompt, timestamp: Date.now() }],
    };
    const userMessage: LLMMessage = { role: 'user', content: prompt };
    this.messages = [...this.restoreMessages(history), userMessage];
    this.acceptedTasks.push(requestId);
    this.acceptedTasks = this.acceptedTasks.slice(-100);
    try { await this.persistCurrentSession(true); }
    catch (error) {
      this.state = previous.state;
      this.messages = previous.messages;
      this.acceptedTasks = this.acceptedTasks.filter(id => id !== requestId);
      throw error;
    }
    this.emit();
    await this.executeTask(prompt, userMessage, tabId, settings, controller);
    const last = this.state.timeline.at(-1);
    if (last?.kind === 'outcome') return last.details ? last.summary + '\n\n' + last.details : last.summary;
    if (last?.kind === 'assistant' && last.text) return last.text;
    return this.state.errorMessage || '任务已结束，模型没有返回摘要。';
  }

  private settlePlanOnTerminal(outcome: 'success' | 'partial' | 'failed' | 'stopped'): void {
    if (this.state.plan.length === 0) return;
    this.state.plan = this.state.plan.map((step) => {
      if (outcome === 'success') {
        if (step.status === 'in_progress' || step.status === 'pending') {
          const cleanedNote =
            step.note && /^正在/.test(step.note.trim()) ? undefined : step.note;
          return {
            ...step,
            status: 'completed',
            ...(cleanedNote ? { note: cleanedNote } : { note: undefined }),
          };
        }
        return step;
      }
      if (step.status === 'in_progress') {
        return {
          ...step,
          status: 'failed',
          note:
            outcome === 'stopped'
              ? '已手动停止'
              : outcome === 'partial'
                ? '达到步数上限暂停'
                : step.note,
        };
      }
      return step;
    });
  }

  public async newSession(): Promise<void> {
    await this.stopTask();
    await this.persistCurrentSession(true);
    this.messages = [];
    this.controlledTabId = null;
    this.state = this.createFreshState(null);
    await this.persistCurrentSession();
    this.emit();
  }

  public async getHistory(): Promise<SavedSessionSummary[]> {
    const map = await this.readSessionsMap();
    return Object.values(map)
      .map((rec) => ({
        sessionId: rec.state.sessionId,
        title: rec.state.title,
        status: rec.state.status,
        stepCount: rec.state.currentStep,
        updatedAt: rec.state.updatedAt,
      }))
      .sort((a, b) => b.updatedAt - a.updatedAt);
  }

  public async loadSession(sessionId: string): Promise<void> {
    await this.stopTask();
    await this.persistCurrentSession(true);
    const map = await this.readSessionsMap();
    const rec = map[sessionId];
    if (!rec) throw new Error('该对话不存在或已删除');
    this.state = {
      ...rec.state,
      pendingApproval: null,
    };
    this.messages = this.restoreMessages(rec.messages ?? []);
    this.markInterrupted();
    this.controlledTabId = null;
    this.state.contextNotice = '已恢复完整保存的文字历史；旧截图不会从磁盘恢复。旧版已截掉的文字无法找回。';
    await this.persistCurrentSession();
    this.emit();
  }

  public async deleteSession(sessionId: string): Promise<void> {
    if (this.state.sessionId === sessionId) { await this.stopTask(); await this.newSession(); }
    const map = await this.readSessionsMap();
    delete map[sessionId];
    await browser.storage.local.set({ [SESSIONS_STORAGE_KEY]: map });
    this.onHistoryChange(await this.getHistory());
  }

  private async readSessionsMap(): Promise<Record<string, StoredSessionRecord>> {
    const raw = await browser.storage.local.get(SESSIONS_STORAGE_KEY);
    return (raw?.[SESSIONS_STORAGE_KEY] as Record<string, StoredSessionRecord>) ?? {};
  }

  private persistCurrentSession(strict = false): Promise<void> {
    const save = this.saveQueue.then(() => this.writeCurrentSession(strict));
    this.saveQueue = save.catch(() => {});
    return save;
  }

  private async writeCurrentSession(strict: boolean): Promise<void> {
    try {
      this.state.updatedAt = Date.now();
      const map = await this.readSessionsMap();
      // Strip heavy base64 screenshots from stored LLM messages to stay well within storage quota
      const compactMessages = this.messages.map((m) => {
        if (!Array.isArray(m.content)) return m;
        return {
          ...m,
          content: m.content.filter((p) => p.type === 'text'),
        };
      });
      const compactTimeline = this.state.timeline.map((item) => {
        if (item.kind !== 'tool') return item;
        const { screenshotDataUrl: _drop, ...rest } = item;
        return rest;
      });

      map[this.state.sessionId] = {
        state: {
          ...this.state,
          timeline: compactTimeline,
          pendingApproval: null,
        },
        messages: compactMessages,
      };

      // Prune oldest sessions
      const entries = Object.entries(map).sort((a, b) => b[1].state.updatedAt - a[1].state.updatedAt);
      const trimmed: Record<string, StoredSessionRecord> = {};
      for (const [k, v] of entries.slice(0, MAX_SAVED_SESSIONS)) {
        trimmed[k] = v;
      }

      await browser.storage.local.set({ [SESSIONS_STORAGE_KEY]: trimmed,
        [CURRENT_SESSION_KEY]: this.state.sessionId, [ACCEPTED_TASKS_KEY]: this.acceptedTasks });
      const hadWarning = Boolean(this.state.storageWarning);
      this.state.storageWarning = null;
      if (hadWarning) this.emit();
      this.onHistoryChange(await this.getHistory());
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.state.storageWarning = `对话未能保存：${message}。本次进度仍在内存中，关闭后台可能丢失。`;
      void recordDiagnosticLog('error', 'background', 'storage', '对话保存失败', [{ error: message }], this.state.sessionId);
      this.emit();
      if (strict) throw new Error(this.state.storageWarning);
    }
  }

  public resolveApproval(approvalId: string, approved: boolean): void {
    const resolver = this.approvalResolvers.get(approvalId);
    if (resolver) {
      this.approvalResolvers.delete(approvalId);
      resolver(approved);
    }
  }

  public onTabRemoved(tabId: number) {
    if (this.controlledTabId === tabId) {
      this.abortController?.abort(new DOMException('目标标签页已关闭', 'AbortError'));
    }
  }

  public async stopTask(): Promise<void> {
    if (this.abortController) {
      this.abortController.abort(new DOMException('用户已手动停止任务', 'AbortError'));
    }
    for (const [, resolve] of this.approvalResolvers) {
      resolve(false);
    }
    this.approvalResolvers.clear();
    this.state.pendingApproval = null;

    await this.activeRun;
  }

  private pruneOldVisionMessages(): void {
    this.messages = pruneVisionImages(this.messages, this.keepVisionImages);
  }

  private pushVisionAttachment(dataUrl: string, caption: string): void {
    const parts: LLMContentPart[] = [
      { type: 'text', text: caption },
      { type: 'image_url', image_url: { url: dataUrl, detail: 'auto' } },
    ];
    this.messages.push({ role: 'user', content: parts });
    this.pruneOldVisionMessages();
  }

  private async requestUserApproval(
    toolCallId: string,
    toolName: string,
    label: string,
    args: Record<string, unknown>,
    reason: string,
    signal: AbortSignal,
  ): Promise<boolean> {
    const approvalId = uid('appr');
    const pending: PendingApproval = {
      approvalId,
      toolCallId,
      toolName,
      label,
      args,
      reason,
    };
    this.state.pendingApproval = pending;
    this.state.status = 'awaiting_approval';
    this.emit();
    void this.persistCurrentSession();

    return new Promise<boolean>((resolve) => {
      const onAbort = () => {
        this.approvalResolvers.delete(approvalId);
        this.state.pendingApproval = null;
        resolve(false);
      };
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener('abort', onAbort, { once: true });
      this.approvalResolvers.set(approvalId, (approved) => {
        signal.removeEventListener('abort', onAbort);
        this.state.pendingApproval = null;
        resolve(approved);
      });
    });
  }

  private async executeTask(cleanPrompt: string, userMessage: LLMMessage, explicitTabId: number,
    settings: AgentSettings, controller: AbortController): Promise<void> {
    const ownedTabs = new Set<number>();
    const selectTab = (tabId: number | null) => {
      if (tabId !== null) {
        claimTab(tabId, controller);
        ownedTabs.add(tabId);
      }
      this.controlledTabId = tabId;
      this.state.activeTab = null;
    };
    const signal = controller.signal;
    const timelineStart = this.state.timeline.length;
    let finishedExplicitly = false;
    let outcomeEmitted = false;
    let stepsThisTurn = 0;
    let toolsThisTurn = 0;
    let measuredTokens: number | undefined;
    let lastEstimate = 0;
    try {
      signal.throwIfAborted();
      this.keepVisionImages = settings.keepVisionImages;
      const activeTab = toTabSummary(await browser.tabs.get(explicitTabId));
      selectTab(explicitTabId);
      this.state.activeTab = activeTab;
      const allTabs = await browser.tabs.query({});

      this.state.errorMessage = null;
      this.state.maxSteps = settings.maxSteps;
      this.state.status = 'thinking';
      this.emit();

      void recordDiagnosticLog(
        'info',
        'background',
        'loop',
        '开始执行浏览器任务',
        [
          {
            model: settings.model,
            thinkingEnabled: settings.thinkingEnabled,
            autoVision: settings.autoVision,
            approvalMode: settings.approvalMode,
            activeTabUrl: activeTab?.url ?? '',
            tabCount: allTabs.length,
          },
        ],
        this.state.sessionId,
      );

      // Build initial user turn (optionally with an initial viewport screenshot if Auto-Vision is ON)
      let initialShotUrl: string | undefined;
      if (settings.autoVision && activeTab && isControllableUrl(activeTab.url)) {
        const shotStart = Date.now();
        try {
          const shot = await captureViewportScreenshot(activeTab.id, { quality: 60, signal });
          initialShotUrl = shot.dataUrl;
          this.state.timeline.push({
            kind: 'tool',
            id: uid('tool'),
            toolCallId: uid('autovision'),
            name: 'screenshot',
            label: '自动视觉采样',
            args: { mode: 'auto_vision_initial' },
            status: 'success',
            summary: `已自动截取当前页面画面（${Math.round(shot.byteLength / 1024)} KB JPEG）并附带给视觉模型`,
            screenshotDataUrl: shot.dataUrl,
            durationMs: Date.now() - shotStart,
            timestamp: Date.now(),
          });
          this.emit();
        } catch (err) {
          void recordDiagnosticLog(
            'warn',
            'background',
            'vision',
            '初始自动视觉截图失败，已回退纯文本模式',
            [{ error: err instanceof Error ? err.message : String(err) }],
            this.state.sessionId,
          );
        }
      }

      const tabContextNote = `[本轮浏览器状态] 共 ${allTabs.length} 个标签页；自动视觉${settings.autoVision ? '开启' : '关闭'}。\n` + (activeTab
        ? `[当前标签页 #${activeTab.id}] ${activeTab.title} (${activeTab.url})\n\n用户任务：${cleanPrompt}`
        : `用户任务：${cleanPrompt}`) + (activeTab && !isControllableUrl(activeTab.url)
          ? '\n提示：当前是浏览器内置页或受限地址，不能读取、截图或执行页面脚本。请直接说明限制；不要反复尝试，也不要把打开普通网页当作读到了此页。仍可列出、分组标签页。' : '');
      if (activeTab && !isControllableUrl(activeTab.url)) this.state.contextNotice = '当前页无法读取、截图或执行页面脚本；可继续管理标签页。';

      if (initialShotUrl) {
        userMessage.content = [
            { type: 'text', text: `${tabContextNote}\n（已自动附带当前网页视口截图）` },
            { type: 'image_url', image_url: { url: initialShotUrl, detail: 'auto' } },
          ];
        this.pruneOldVisionMessages();
      } else {
        userMessage.content = tabContextNote;
      }
      await this.persistCurrentSession();
      while (stepsThisTurn < settings.maxSteps) {
        signal.throwIfAborted();
        stepsThisTurn++;
        this.state.currentStep++;
        this.state.status = 'thinking';

        const assistantItemId = uid('ast');
        let assistantItemAdded = false;
        let lastEmitAt = 0;
        let lastCheckpoint = 0;
        let checkpointPending = false;

        const ensureAssistantItem = () => {
          if (!assistantItemAdded) {
            assistantItemAdded = true;
            this.state.timeline.push({
              kind: 'assistant',
              id: assistantItemId,
              text: '',
              reasoning: '',
              streaming: true,
              timestamp: Date.now(),
            });
          }
        };

        const updateAssistantItem = (text: string, reasoning: string, streaming: boolean) => {
          ensureAssistantItem();
          const idx = this.state.timeline.findIndex((x) => x.id === assistantItemId);
          if (idx >= 0 && this.state.timeline[idx].kind === 'assistant') {
            this.state.timeline[idx] = {
              ...this.state.timeline[idx],
              text,
              reasoning: reasoning || undefined,
              streaming,
            };
          }
          const now = Date.now();
          if (streaming && !checkpointPending && now - lastCheckpoint >= 3000) {
            lastCheckpoint = now;
            checkpointPending = true;
            void this.persistCurrentSession().finally(() => { checkpointPending = false; });
          }
          if (!streaming || now - lastEmitAt > 60) {
            lastEmitAt = now;
            this.emit();
          }
        };

        this.emit();

        let latestContent = '';
        let latestReasoning = '';

        const currentTab = this.controlledTabId === null ? null
          : await browser.tabs.get(this.controlledTabId);
        const tabTools = ['update_plan', 'finish_task', 'list_tabs', 'manage_tab', 'navigate'];
        const availableTools = !currentTab || !isControllableUrl(currentTab.url)
          ? BROWSER_TOOLS.filter((tool) => tabTools.includes(tool.function.name)) : BROWSER_TOOLS;
        const toolTokens = estimateTextTokens(JSON.stringify(availableTools));
        const estimate = estimateContextTokens(this.messages, toolTokens);
        const pressure = measuredTokens === undefined ? estimate : Math.max(estimate, measuredTokens + estimate - lastEstimate);
        const compact = compactHistory(this.messages, settings, toolTokens, pressure);
        if (compact.compacted) {
          this.messages = compact.messages;
          measuredTokens = undefined;
          this.state.contextNotice = `上下文达到 ${Math.round(settings.compactionThreshold * 100)}% 阈值，已移除旧截图和旧工具调用组，保留用户文字、Agent 回复与最新工具组。估算 ${compact.before} → ${compact.after} token（模型计算用量单位）。`;
          await this.persistCurrentSession();
          this.emit();
        }
        const requestEstimate = estimateContextTokens(this.messages, toolTokens);
        if (requestEstimate >= settings.contextWindowTokens) throw new Error('保留的文字和最新工具结果已达到上下文容量，请新建对话或在设置中核对模型上下文大小。');
        const llmResult = await streamChatCompletion(
          settings,
          this.messages,
          availableTools,
          signal,
          {
            onContentDelta: (_d, full) => {
              latestContent = full;
              updateAssistantItem(full, latestReasoning, true);
            },
            onReasoningDelta: (_d, full) => {
              latestReasoning = full;
              updateAssistantItem(latestContent, full, true);
            },
          },
          this.state.sessionId,
        );
        measuredTokens = llmResult.promptTokens;
        lastEstimate = requestEstimate;
        signal.throwIfAborted();

        if (llmResult.content || llmResult.reasoning) {
          updateAssistantItem(llmResult.content, llmResult.reasoning, false);
        }

        if (llmResult.toolCalls.length && llmResult.finishReason !== 'tool_calls') {
          throw new Error('工具调用没有正常结束，请检查页面后重试。');
        }

        // Push assistant message into LLM history
        const assistantMsg = assistantMessage(llmResult);
        this.messages.push(assistantMsg);

        // No tool calls -> treat model's text answer as final response
        if (llmResult.toolCalls.length === 0) {
          this.state.status = 'completed';
          if (toolsThisTurn > 0) this.state.timeline.push({
            kind: 'outcome',
            id: uid('out'),
            status: 'partial',
            summary: '模型已结束回复，但没有提供任务完成验证。请结合以上回复和操作记录确认结果。',
            stepsExecuted: stepsThisTurn,
            timestamp: Date.now(),
          });
          if (toolsThisTurn > 0) { this.state.status = 'partial'; this.settlePlanOnTerminal('partial'); }
          outcomeEmitted = true;
          this.emit();
          break;
        }

        // Execute tool calls sequentially
        let pendingAutoVisionTab: number | null = null;
        let lastMutatedToolItemId: string | null = null;
        let explicitScreenshotCaptured = false;
        const batchImages: Array<{ dataUrl: string; caption: string }> = [];
        await this.persistCurrentSession();

        for (const tc of llmResult.toolCalls) {
          signal.throwIfAborted();
          if (this.controlledTabId !== null) await browser.tabs.get(this.controlledTabId);
          const toolName = tc.function.name;
          toolsThisTurn++;
          const label = TOOL_LABELS[toolName] ?? toolName;
          let parsedArgs: Record<string, unknown> = {};
          try {
            parsedArgs = tc.function.arguments ? JSON.parse(tc.function.arguments) : {};
          } catch {
            throw new Error('模型返回的工具参数无效。');
          }

          const toolItemId = uid('tool');
          const toolStartAt = Date.now();
          const riskReason =
            settings.approvalMode === 'risk' ? await detectHighRiskAction(toolName, parsedArgs, this.controlledTabId, signal) : null;

          this.state.timeline.push({
            kind: 'tool',
            id: toolItemId,
            toolCallId: tc.id,
            name: toolName,
            label,
            args: parsedArgs,
            status: riskReason ? 'pending_approval' : 'running',
            ...(riskReason ? { riskReason } : {}),
            timestamp: toolStartAt,
          });
          this.state.status = riskReason ? 'awaiting_approval' : 'acting';
          this.emit();
          await this.persistCurrentSession();

          const patchToolItem = (patch: Partial<Extract<TimelineItem, { kind: 'tool' }>>) => {
            const idx = this.state.timeline.findIndex((x) => x.id === toolItemId);
            if (idx >= 0 && this.state.timeline[idx].kind === 'tool') {
              this.state.timeline[idx] = { ...this.state.timeline[idx], ...patch };
              this.emit();
            }
          };

          if (riskReason) {
            const approved = await this.requestUserApproval(
              tc.id,
              toolName,
              label,
              parsedArgs,
              riskReason,
              signal,
            );
            if (!approved) {
              patchToolItem({
                status: 'denied',
                summary: '用户已拒绝此高风险操作',
                durationMs: Date.now() - toolStartAt,
              });
              this.messages.push({
                role: 'tool',
                tool_call_id: tc.id,
                name: toolName,
                content: JSON.stringify({
                  ok: false,
                  deniedByUser: true,
                  message: '用户拒绝执行该高风险操作，请调整方案或向用户说明情况。',
                }),
              });
              await this.persistCurrentSession();
              continue;
            }
            patchToolItem({ status: 'running' });
            this.state.status = 'acting';
            this.emit();
          }

          try {
            const res = await executeBrowserTool(toolName, parsedArgs, {
              tabId: this.controlledTabId,
              currentPlan: this.state.plan,
              setTabId: selectTab,
              onPlanUpdate: (steps: PlanStep[]) => {
                this.state.plan = steps;
                this.emit();
              },
              onFinish: (outcome) => {
                finishedExplicitly = true;
                this.state.status =
                  outcome.status === 'success'
                    ? 'completed'
                    : outcome.status === 'partial'
                      ? 'partial'
                      : 'failed';
                this.settlePlanOnTerminal(outcome.status);
                void recordDiagnosticLog(
                  outcome.status === 'failed' ? 'error' : 'info',
                  'background',
                  'loop',
                  `任务结束 (${outcome.status})`,
                  [{ stepsExecuted: stepsThisTurn, planCount: this.state.plan.length }],
                  this.state.sessionId,
                );
                this.state.timeline.push({
                  kind: 'outcome',
                  id: uid('out'),
                  status: outcome.status,
                  summary: outcome.summary,
                  details: outcome.details,
                  stepsExecuted: stepsThisTurn,
                  timestamp: Date.now(),
                });
                outcomeEmitted = true;
                this.emit();
              },
              signal,
            });

            const previewRaw = JSON.stringify(res.output);
            patchToolItem({
              status: res.output.ok === false ? 'error' : 'success',
              summary: res.summary,
              resultPreview: previewRaw.length > 1600 ? `${previewRaw.slice(0, 1600)}…` : previewRaw,
              ...(res.screenshotDataUrl ? { screenshotDataUrl: res.screenshotDataUrl } : {}),
              durationMs: Date.now() - toolStartAt,
            });

            this.messages.push({
              role: 'tool',
              tool_call_id: tc.id,
              name: toolName,
              content: previewRaw.length > 22_000 ? `${previewRaw.slice(0, 22_000)}…[已截断]` : previewRaw,
            });

            if (res.screenshotDataUrl) {
              explicitScreenshotCaptured = true;
              batchImages.push({ dataUrl: res.screenshotDataUrl,
                caption: `[工具 screenshot 返回的最新页面截图，对应 tool_call_id=${tc.id}]` });
            } else if (res.mutatedPage && settings.autoVision && this.controlledTabId !== null) {
              pendingAutoVisionTab = this.controlledTabId;
              lastMutatedToolItemId = toolItemId;
            }

            // Refresh active tab badge after navigation / click / tab ops
            if (this.controlledTabId !== null && res.mutatedPage) {
              this.state.activeTab = toTabSummary(await browser.tabs.get(this.controlledTabId));
              this.emit();
            }

            if (res.isTerminal) {
              for (const skipped of llmResult.toolCalls.slice(llmResult.toolCalls.indexOf(tc) + 1)) {
                this.messages.push({ role: 'tool', tool_call_id: skipped.id, name: skipped.function.name,
                  content: JSON.stringify({ ok: false, skipped: true, message: '任务已结束，此调用未执行。' }) });
              }
              break;
            }
          } catch (err) {
            if (signal.aborted) throw err;
            const errMsg = err instanceof Error ? err.message : String(err);
            void recordDiagnosticLog(
              'error',
              'background',
              'tool',
              `工具 ${toolName} 执行失败`,
              [{ toolName, args: parsedArgs, error: errMsg }],
              this.state.sessionId,
            );
            patchToolItem({
              status: 'error',
              summary: errMsg.slice(0, 140),
              resultPreview: errMsg,
              durationMs: Date.now() - toolStartAt,
            });
            this.messages.push({
              role: 'tool',
              tool_call_id: tc.id,
              name: toolName,
              content: JSON.stringify({ ok: false, error: errMsg }),
            });
          }
          await this.persistCurrentSession();
        }
        // Images are user messages; put them after ALL results of a parallel tool batch.
        for (const image of batchImages) this.pushVisionAttachment(image.dataUrl, image.caption);
        await this.persistCurrentSession();

        if (finishedExplicitly) {
          break;
        }

        // Attach one post-action Auto-Vision screenshot after the tool batch if the page mutated
        if (
          pendingAutoVisionTab !== null && pendingAutoVisionTab === this.controlledTabId &&
          !explicitScreenshotCaptured &&
          settings.autoVision
        ) {
          try {
            const tab = await browser.tabs.get(pendingAutoVisionTab);
            if (isControllableUrl(tab.url)) {
              const shot = await captureViewportScreenshot(pendingAutoVisionTab, {
                quality: 58,
                signal,
              });
              this.pushVisionAttachment(
                shot.dataUrl,
                `[自动视觉同步] 执行操作后的当前页面画面（${tab.title || ''} | ${tab.url || ''}）`,
              );
              if (lastMutatedToolItemId) {
                const idx = this.state.timeline.findIndex((x) => x.id === lastMutatedToolItemId);
                if (idx >= 0 && this.state.timeline[idx].kind === 'tool') {
                  this.state.timeline[idx] = {
                    ...this.state.timeline[idx],
                    screenshotDataUrl: shot.dataUrl,
                  };
                  this.emit();
                }
              }
            }
          } catch {
            // Non-fatal
          }
        }
      }

      if (!outcomeEmitted && !signal.aborted) {
        this.state.status = 'partial';
        this.settlePlanOnTerminal('partial');
        this.state.timeline.push({
          kind: 'outcome',
          id: uid('out'),
          status: 'partial',
          summary: `已达到单轮最大步数上限（${settings.maxSteps} 步），任务暂停。你可以继续发送指令让我接着完成。`,
          stepsExecuted: stepsThisTurn,
          timestamp: Date.now(),
        });
        this.emit();
      }
    } catch (err) {
      if (signal.aborted) {
        this.state.status = 'stopped';
        this.settlePlanOnTerminal('stopped');
        this.state.timeline.push({ kind: 'outcome', id: uid('out'), status: 'stopped',
          summary: signal.reason?.message === '目标标签页已关闭'
            ? '目标标签页已关闭，任务已停止。'
            : '任务已由用户停止。已发生的浏览器操作不会撤销，继续前请核实当前页面。',
          stepsExecuted: stepsThisTurn, timestamp: Date.now() });
      } else {
        const msg = err instanceof Error ? err.message : String(err);
        this.state.status = 'failed';
        this.state.errorMessage = msg;
        this.settlePlanOnTerminal('failed');
        void recordDiagnosticLog(
          'error',
          'background',
          'loop',
          '任务执行异常中断',
          [{ step: stepsThisTurn, error: msg }],
          this.state.sessionId,
        );
        this.state.timeline.push({
          kind: 'outcome',
          id: uid('out'),
          status: 'failed',
          summary: `任务执行中断：${msg}`,
          stepsExecuted: stepsThisTurn,
          timestamp: Date.now(),
        });
        this.emit();
      }
    } finally {
      try {
        this.controlledTabId = null;
        for (const tabId of ownedTabs) {
          if (isTabAttached(tabId)) await setActiveTabVisual(tabId, false);
          await releaseTab(tabId, controller);
        }
      } catch (error) {
        this.state.errorMessage = `任务清理失败：${error instanceof Error ? error.message : String(error)}`;
      }
      this.messages = repairToolPairs(this.messages);
      const failures = this.state.timeline.slice(timelineStart).filter(
        (item): item is Extract<TimelineItem, { kind: 'tool' }> => item.kind === 'tool' && ['error', 'denied'].includes(item.status),
      ).map((item) => `${item.label}：${item.summary ?? item.status}`);
      this.state.timeline = this.state.timeline.map((item, index) => {
        if (item.kind === 'assistant') return { ...item, streaming: false };
        if (index >= timelineStart && item.kind === 'outcome') return { ...item, failedSteps: failures };
        if (index >= timelineStart && item.kind === 'tool' && ['running', 'pending_approval'].includes(item.status))
          return { ...item, status: 'error', summary: '执行中断，结果未知' };
        return item;
      });
      this.state.pendingApproval = null;
      await this.persistCurrentSession();
      this.abortController = null;
      this.emit();
      void recordDiagnosticLog('info', 'background', 'loop', '任务清理结束，可接收下一条',
        [{ status: this.state.status, stepsThisTurn }], this.state.sessionId);
    }
  }
}
