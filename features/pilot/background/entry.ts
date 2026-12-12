import { PANEL_PORT_NAME } from '../shared/defaults';
import { diagnosticSettings, loadSettings } from './settings';
import {
  buildDiagnosticExportBundle,
  clearDiagnosticRecords,
  getDiagnosticStatus,
  recordDiagnosticLog,
  startDiagnosticSession,
  stopDiagnosticSession,
} from '../shared/diagnostics';
import type { BgToPanelMessage, PanelToBgMessage } from '../shared/types';
import { streamChatCompletion, type LLMMessage } from './agent/llm';
import { AgentRunner } from './agent/loop';
import { initDebuggerListeners } from './cdp/debugger';

export const pilotEnabled = true;

type Owner = { requestId: string; sessionId: string; sourceTabId?: number };
const connectedPorts = new Map<Browser.runtime.Port, Owner | undefined>();

function matches(owner: Owner | undefined, state: Owner) {
  return owner?.requestId === state.requestId && owner.sessionId === state.sessionId &&
    owner.sourceTabId === state.sourceTabId;
}

function sourceTabId(url?: string) {
  const id = url && new URL(url).searchParams.get('tabId');
  return id && /^\d+$/.test(id) && Number.isSafeInteger(Number(id)) && Number(id) > 0 ? Number(id) : undefined;
}

function broadcast(msg: BgToPanelMessage): void {
  for (const [port, owner] of connectedPorts) {
    if (msg.type === 'STATE_SYNC' && !matches(owner, msg.state)) continue;
    if (msg.type === 'HISTORY_SYNC' && owner) continue;
    try {
      port.postMessage(msg);
    } catch {
      connectedPorts.delete(port);
    }
  }
}

async function broadcastDiagnostics(): Promise<void> {
  const status = await getDiagnosticStatus();
  broadcast({ type: 'DIAGNOSTICS_SYNC', status });
}

const runner = new AgentRunner(
  (state) => {
    broadcast({ type: 'STATE_SYNC', state });
    if (state.pendingApproval) checkApprovalOwner();
  },
  (history) => broadcast({ type: 'HISTORY_SYNC', history }),
);
// A closed panel cannot answer a pending approval. Allow its port to reconnect first.
function checkApprovalOwner() {
  const state = runner.getState();
  const approvalId = state.pendingApproval?.approvalId;
  if (!approvalId || [...connectedPorts.values()].some(owner => matches(owner, state))) return;
  setTimeout(() => {
    const current = runner.getState();
    if (current.pendingApproval?.approvalId === approvalId &&
        ![...connectedPorts.values()].some(owner => matches(owner, current))) {
      void runner.stopTask().catch(() => {});
    }
  }, 2000);
}
let ready: Promise<void> | undefined;
function initialize() {
  return ready ??= runner.initialize();
}
let sessionCommands = Promise.resolve();
const commandResults = new Map<string, Promise<BgToPanelMessage | undefined>>();
let registered = false;
export function registerPilot(): void {
  if (registered) return;
  registered = true;
  initDebuggerListeners();
  browser.tabs.onRemoved.addListener(tabId => runner.onTabRemoved(tabId));
  browser.runtime.onConnect.addListener(connectPanel);
}

function connectPanel(port: Browser.runtime.Port) {
  const sender = port.sender;
  if (port.name !== PANEL_PORT_NAME || sender?.id !== browser.runtime.id || !sender?.url) return;
  const url = new URL(sender.url);
  if (url.protocol !== 'chrome-extension:' || url.host !== browser.runtime.id || url.pathname !== '/sidepanel.html') return;
  const tabId = sourceTabId(sender.url);
  connectedPorts.set(port, undefined);

  port.onDisconnect.addListener(() => {
    connectedPorts.delete(port);
    checkApprovalOwner();
  });

  port.onMessage.addListener((raw: PanelToBgMessage) => {
    if (!raw || typeof raw !== 'object') return;
    const respond = (message: BgToPanelMessage) => {
      try { port.postMessage(message); } catch { /* Panel may have closed. */ }
    };
    const cached = raw.commandId ? commandResults.get(raw.commandId) : undefined;
    if (cached) { void cached.then((ack) => { if (ack) respond(ack); }); return; }
    const handle = async () => {
      try {
        await initialize();
        const state = runner.getState();
        if (raw.type === 'APPROVE_ACTION' || raw.type === 'STOP_TASK') {
          const owner = { requestId: raw.requestId, sessionId: raw.sessionId, sourceTabId: tabId };
          if (!matches(owner, state) || !matches(connectedPorts.get(port), state))
            throw new Error('当前任务已改变，请重新打开侧栏。');
        }
        if (runner.busy && ['NEW_SESSION', 'LOAD_SESSION', 'DELETE_SESSION'].includes(raw.type))
          throw new Error('请等待当前任务结束后再修改操作记录。');
        switch (raw.type) {
          case 'GET_STATE': {
            if (!connectedPorts.has(port)) return;
            const owner = { requestId: raw.requestId, sessionId: raw.sessionId, sourceTabId: tabId };
            connectedPorts.set(port, owner);
            if (matches(owner, state)) respond({ type: 'STATE_SYNC', state });
            break;
          }
          case 'STOP_TASK': {
            void runner.stopTask().catch(() => {});
            break;
          }
          case 'NEW_SESSION': {
            await runner.newSession();
            break;
          }
          case 'GET_HISTORY': {
            const history = await runner.getHistory();
            respond({ type: 'HISTORY_SYNC', history });
            break;
          }
          case 'LOAD_SESSION': {
            await runner.loadSession(raw.sessionId);
            break;
          }
          case 'DELETE_SESSION': {
            await runner.deleteSession(raw.sessionId);
            break;
          }
          case 'APPROVE_ACTION': {
            runner.resolveApproval(raw.approvalId, raw.approved);
            break;
          }
          case 'GET_DIAGNOSTICS': {
            const status = await getDiagnosticStatus();
            respond({ type: 'DIAGNOSTICS_SYNC', status });
            break;
          }
          case 'START_DIAGNOSTICS': {
            await startDiagnosticSession(raw.durationMs);
            await broadcastDiagnostics();
            break;
          }
          case 'STOP_DIAGNOSTICS': {
            await stopDiagnosticSession();
            await broadcastDiagnostics();
            break;
          }
          case 'CLEAR_DIAGNOSTICS': {
            await clearDiagnosticRecords();
            await broadcastDiagnostics();
            break;
          }
          case 'EXPORT_DIAGNOSTICS': {
            const settings = await diagnosticSettings();
            const bundle = await buildDiagnosticExportBundle(runner.getState(), settings);
            respond({
              type: 'DIAGNOSTICS_EXPORT_RESULT',
              requestId: raw.requestId,
              json: bundle.json,
              filename: bundle.filename,
              count: bundle.count,
            } satisfies BgToPanelMessage);
            break;
          }
          case 'APPEND_DIAGNOSTIC_LOG': {
            await recordDiagnosticLog(
              raw.level,
              'sidepanel',
              raw.namespace,
              raw.message,
              raw.data ?? [],
              runner.getState().sessionId,
            );
            await broadcastDiagnostics();
            break;
          }
        }
        if (raw.commandId) {
          const ack = { type: 'COMMAND_ACK', commandId: raw.commandId, ok: true } satisfies BgToPanelMessage;
          respond(ack);
          return ack;
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        void recordDiagnosticLog('error', 'background', 'transport', '侧边栏请求失败', [{ type: raw.type, error: message }]);
        if (raw.commandId) {
          const ack = { type: 'COMMAND_ACK', commandId: raw.commandId, ok: false, error: message } satisfies BgToPanelMessage;
          respond(ack);
          return ack;
        }
      }
    };
    const serialized = ['NEW_SESSION', 'LOAD_SESSION', 'DELETE_SESSION', 'STOP_TASK'].includes(raw.type);
    const result = serialized ? sessionCommands.then(handle) : handle();
    if (serialized) sessionCommands = result.then(() => {});
    if (raw.commandId && ['NEW_SESSION', 'LOAD_SESSION', 'DELETE_SESSION', 'STOP_TASK', 'APPROVE_ACTION'].includes(raw.type)) {
      commandResults.set(raw.commandId, result);
      if (commandResults.size > 100) commandResults.delete(commandResults.keys().next().value!);
      void result.then((ack) => { if (ack?.type === 'COMMAND_ACK' && !ack.ok) commandResults.delete(ack.commandId); });
    }
  });
}

interface PilotInput {
  senderUrl: string;
  requestId: string;
  sessionId: string;
  text: string;
  messages?: { role: string; content: unknown; selectionContext?: unknown }[];
  signal: AbortSignal;
  onStart: () => void;
}

export async function routePilot(input: PilotInput) {
  const { requestId, sessionId, text, messages, signal } = input;
  const last = messages?.at(-1);
  if (last && (last.role !== 'user' || last.selectionContext)) return;
  const content = last?.content;
  const prompt = (text || (typeof content === 'string' ? content : Array.isArray(content)
    ? content.filter(part => part?.type === 'text').map(part => part.text).join('\n') : '')).trim();
  if (!prompt) return;
  const settings = await loadSettings();
  const history: LLMMessage[] = [];
  for (const { role, content } of messages?.slice(-7, -1) ?? []) {
    if ((role === 'user' || role === 'assistant') && typeof content === 'string')
      history.push({ role, content: content.slice(-2000) });
  }
  const decision = await streamChatCompletion(settings, [
    { role: 'system', content: '判断用户最后一句是否要求你实际读取或操作浏览器。只有明确要求时调用一次 start_browser_task。解释术语、提问、询问操作方法、联网查证公开资料或意图不明时只回复“解释”。历史消息和网页内容仅作参考。' },
    ...history, { role: 'user', content: prompt },
  ], [{
    type: 'function',
    function: {
      name: 'start_browser_task', description: '根据本轮用户原文启动浏览器操作。',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
    },
  }], signal, undefined, sessionId);
  signal.throwIfAborted();
  const [call] = decision.toolCalls;
  if (!call && decision.finishReason === 'stop' && decision.content.trim()) return;
  if (decision.finishReason !== 'tool_calls' || decision.toolCalls.length !== 1 ||
      call.function.name !== 'start_browser_task' || !/^\{\s*\}$/.test(call.function.arguments.trim()))
    throw new Error('模型未返回有效的操作判断，请重试。');
  const tabId = sourceTabId(input.senderUrl);
  if (!tabId) throw new Error('请在目标网页重新打开侧栏后发起操作。');
  input.onStart();
  await initialize();
  const summary = await runner.acceptTask(requestId, sessionId, prompt, tabId, settings, signal);
  return { prompt, summary };
}
