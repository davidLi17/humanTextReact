export type RunStatus =
  | 'idle'
  | 'thinking'
  | 'acting'
  | 'awaiting_approval'
  | 'completed'
  | 'partial'
  | 'failed'
  | 'stopped';

export type ApprovalMode = 'auto' | 'risk';

export type ThemeMode = 'system' | 'light' | 'dark';

export type ReasoningEffort =
  | 'auto'
  | 'none'
  | 'minimal'
  | 'low'
  | 'medium'
  | 'high'
  | 'max';

export interface AgentSettings {
  baseUrl: string;
  apiKey: string;
  model: string;
  reasoningEffort: ReasoningEffort;
  autoVision: boolean;
  approvalMode: ApprovalMode;
  maxSteps: number;
  contextWindowTokens: number;
  compactionThreshold: number;
  keepVisionImages: number;
  theme: ThemeMode;
}

export interface PlanStep {
  id: string;
  title: string;
  status: 'pending' | 'in_progress' | 'completed' | 'failed';
  note?: string;
}

export interface TabSummary {
  id: number;
  title: string;
  url: string;
  favIconUrl?: string;
  active: boolean;
  windowId: number;
  groupId: number;
}

export type TimelineItem =
  | {
      kind: 'user';
      id: string;
      text: string;
      timestamp: number;
    }
  | {
      kind: 'assistant';
      id: string;
      text: string;
      reasoning?: string;
      streaming?: boolean;
      timestamp: number;
    }
  | {
      kind: 'tool';
      id: string;
      toolCallId: string;
      name: string;
      label: string;
      args: Record<string, unknown>;
      status: 'pending_approval' | 'running' | 'success' | 'error' | 'denied';
      riskReason?: string;
      summary?: string;
      resultPreview?: string;
      screenshotDataUrl?: string;
      durationMs?: number;
      timestamp: number;
    }
  | {
      kind: 'outcome';
      id: string;
      status: 'success' | 'partial' | 'failed' | 'stopped';
      summary: string;
      details?: string;
      stepsExecuted: number;
      failedSteps?: string[];
      interrupted?: boolean;
      timestamp: number;
    };

export interface PendingApproval {
  approvalId: string;
  toolCallId: string;
  toolName: string;
  label: string;
  args: Record<string, unknown>;
  reason: string;
}

export interface AgentSessionState {
  requestId?: string;
  sessionId: string;
  title: string;
  status: RunStatus;
  activeTab: TabSummary | null;
  plan: PlanStep[];
  timeline: TimelineItem[];
  currentStep: number;
  maxSteps: number;
  pendingApproval: PendingApproval | null;
  errorMessage: string | null;
  storageWarning?: string | null;
  contextNotice?: string | null;
  updatedAt: number;
}

export interface SavedSessionSummary {
  sessionId: string;
  title: string;
  status: RunStatus;
  stepCount: number;
  updatedAt: number;
}

export type DiagnosticLevel = 'debug' | 'info' | 'warn' | 'error';
export type DiagnosticContext = 'background' | 'sidepanel';

export interface DiagnosticLogRecord {
  id: string;
  timestamp: number;
  level: DiagnosticLevel;
  context: DiagnosticContext;
  namespace: string;
  message: string;
  data: unknown[];
  sessionId?: string;
  extensionVersion?: string;
}

export interface DiagnosticSessionState {
  enabled: boolean;
  startedAt: number;
  expiresAt: number;
}

export interface DiagnosticLogSummary {
  total: number;
  errors: number;
  warnings: number;
  latestTimestamp?: number;
}

export interface DiagnosticStatusPayload {
  session: DiagnosticSessionState | null;
  summary: DiagnosticLogSummary;
}

export type PanelCommand =
  | { type: 'GET_STATE'; requestId: string; sessionId: string }
  | { type: 'STOP_TASK'; requestId: string; sessionId: string }
  | { type: 'NEW_SESSION' }
  | { type: 'LOAD_SESSION'; sessionId: string }
  | { type: 'DELETE_SESSION'; sessionId: string }
  | { type: 'APPROVE_ACTION'; requestId: string; sessionId: string; approvalId: string; approved: boolean }
  | { type: 'REFRESH_TAB' }
  | { type: 'GET_HISTORY' }
  | { type: 'GET_DIAGNOSTICS' }
  | { type: 'START_DIAGNOSTICS'; durationMs?: number }
  | { type: 'STOP_DIAGNOSTICS' }
  | { type: 'CLEAR_DIAGNOSTICS' }
  | { type: 'EXPORT_DIAGNOSTICS'; requestId: string }
  | {
      type: 'APPEND_DIAGNOSTIC_LOG';
      level: DiagnosticLevel;
      namespace: string;
      message: string;
      data?: unknown[];
    };

export type PanelToBgMessage = PanelCommand & { commandId?: string };

export type BgToPanelMessage =
  | { type: 'COMMAND_ACK'; commandId: string; ok: boolean; error?: string }
  | { type: 'STATE_SYNC'; state: AgentSessionState }
  | { type: 'HISTORY_SYNC'; history: SavedSessionSummary[] }
  | { type: 'DIAGNOSTICS_SYNC'; status: DiagnosticStatusPayload }
  | { type: 'DIAGNOSTICS_EXPORT_RESULT'; requestId: string; json: string; filename: string; count: number };
