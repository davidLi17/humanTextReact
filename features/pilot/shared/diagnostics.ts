/**
 * Diagnostic logging & auto-redaction engine for BrowserPilot.
 * Inspired by davidLi17/humanTextReact's logger/diagnostics architecture:
 * - Strict automatic redaction of API keys, Bearer tokens, cookies, screenshots/base64, and full URLs
 * - Bounded browser.storage.session ring buffer (max 500 records / 512 KB) with serialized write queue
 * - Always captures errors/warnings + key lifecycle events, plus optional 30-minute full verbose diagnostic mode
 * - One-click redacted JSON bundle export for copying or downloading when troubleshooting issues
 */

import type {
  AgentSessionState,
  AgentSettings,
  DiagnosticContext,
  DiagnosticLevel,
  DiagnosticLogRecord,
  DiagnosticLogSummary,
  DiagnosticSessionState,
  DiagnosticStatusPayload,
} from './types';

export const DIAGNOSTIC_STATE_KEY = 'bp_diagnostic_state_v1';
export const DIAGNOSTIC_LOGS_KEY = 'bp_diagnostic_logs_v1';
export const DIAGNOSTIC_DURATION_MS = 30 * 60 * 1000;
export const MAX_DIAGNOSTIC_RECORDS = 500;
export const MAX_DIAGNOSTIC_BYTES = 512 * 1024;

const REDACTED_VALUE = '[REDACTED]';
const SENSITIVE_KEY_PATTERN =
  /(api.?key|authorization|token|cookie|password|secret|credential)/i;
const PRIVATE_PAYLOAD_KEY_PATTERN =
  /(screenshot.?data.?url|image.?url|image.?data|base64|reasoning.?content|raw.?html|page.?text)/i;

function summarizeRedactedText(value: string): string {
  return `[REDACTED_TEXT length=${value.length}]`;
}

export function redactSecretsInString(value: string): string {
  return value
    .replace(/(bearer\s+)[^\s,;'"`]+/gi, '$1[REDACTED]')
    .replace(/(api[\s_-]?key\s*[:=]\s*)[^\s,;'"`]+/gi, '$1[REDACTED]')
    .replace(/((?:access[\s_-]?|refresh[\s_-]?|auth[\s_-]?)?token\s*[:=]\s*)[^\s,;'"`&]+/gi, '$1[REDACTED]')
    .replace(/\bsk-or-v1-[a-zA-Z0-9_-]{8,}/g, '[REDACTED_KEY]')
    .replace(/\bsk-[a-zA-Z0-9_-]{16,}/g, '[REDACTED_KEY]')
    .replace(/data:image\/[a-zA-Z0-9.+-]+;base64,[A-Za-z0-9+/=]{32,}/g, '[REDACTED_IMAGE_DATA_URL]');
}

export function sanitizeUrl(value: string): string {
  try {
    const url = new URL(value);
    if (url.protocol === 'http:' || url.protocol === 'https:') {
      return `${url.protocol}//${url.host}`;
    }
    return `${url.protocol}//[redacted]`;
  } catch {
    return summarizeRedactedText(value);
  }
}

export function sanitizeLogValue(
  value: unknown,
  key = '',
  seen = new WeakSet<object>(),
  depth = 0,
): unknown {
  if (SENSITIVE_KEY_PATTERN.test(key)) {
    return REDACTED_VALUE;
  }
  if (typeof value === 'string' && PRIVATE_PAYLOAD_KEY_PATTERN.test(key)) {
    return summarizeRedactedText(value);
  }
  if (typeof value === 'string' && /url$/i.test(key) && key !== 'baseUrl') {
    return sanitizeUrl(value);
  }
  if (typeof value === 'string' && key === 'baseUrl') {
    return sanitizeUrl(value);
  }
  if (
    value === null ||
    typeof value === 'undefined' ||
    typeof value === 'number' ||
    typeof value === 'boolean'
  ) {
    return value;
  }
  if (typeof value === 'string') {
    const redacted = redactSecretsInString(value);
    return redacted.length > 1000 ? `${redacted.slice(0, 1000)}...[truncated]` : redacted;
  }
  if (typeof value === 'bigint') {
    return value.toString();
  }
  if (typeof value === 'function') {
    return `[Function ${value.name || 'anonymous'}]`;
  }
  if (value instanceof Error) {
    return {
      name: value.name,
      message: redactSecretsInString(value.message),
      stack: value.stack ? redactSecretsInString(value.stack).slice(0, 2500) : undefined,
    };
  }
  if (typeof value !== 'object') {
    return String(value);
  }
  if (depth >= 5) {
    return '[MaxDepth]';
  }
  if (seen.has(value)) {
    return '[Circular]';
  }

  seen.add(value);
  if (Array.isArray(value)) {
    return value.slice(0, 40).map((item) => sanitizeLogValue(item, key, seen, depth + 1));
  }

  const sanitized: Record<string, unknown> = {};
  for (const [entryKey, entryValue] of Object.entries(value)) {
    sanitized[entryKey] = sanitizeLogValue(entryValue, entryKey, seen, depth + 1);
  }
  return sanitized;
}

export function isDiagnosticSessionActive(
  state: DiagnosticSessionState | null | undefined,
  now = Date.now(),
): state is DiagnosticSessionState {
  return Boolean(state?.enabled && state.expiresAt > now);
}

export function trimDiagnosticRecords(
  records: DiagnosticLogRecord[],
  maxRecords = MAX_DIAGNOSTIC_RECORDS,
  maxBytes = MAX_DIAGNOSTIC_BYTES,
): DiagnosticLogRecord[] {
  const trimmed = records.slice(-maxRecords);
  while (
    trimmed.length > 0 &&
    new TextEncoder().encode(JSON.stringify(trimmed)).byteLength > maxBytes
  ) {
    trimmed.shift();
  }
  return trimmed;
}

export function summarizeDiagnosticRecords(records: DiagnosticLogRecord[]): DiagnosticLogSummary {
  return {
    total: records.length,
    errors: records.filter((r) => r.level === 'error').length,
    warnings: records.filter((r) => r.level === 'warn').length,
    latestTimestamp: records.length > 0 ? records[records.length - 1].timestamp : undefined,
  };
}

let writeQueue: Promise<void> = Promise.resolve();
let recordSeq = 0;

function getSessionStorage(): Browser.storage.StorageArea | null {
  return browser?.storage?.session ?? browser?.storage?.local ?? null;
}

export async function getDiagnosticSessionState(): Promise<DiagnosticSessionState | null> {
  try {
    const raw = await browser.storage.local.get(DIAGNOSTIC_STATE_KEY);
    const state = raw?.[DIAGNOSTIC_STATE_KEY] as DiagnosticSessionState | undefined;
    if (!state) return null;
    if (!isDiagnosticSessionActive(state)) {
      await browser.storage.local.remove(DIAGNOSTIC_STATE_KEY).catch(() => {});
      return null;
    }
    return state;
  } catch {
    return null;
  }
}

export async function getDiagnosticRecords(): Promise<DiagnosticLogRecord[]> {
  await writeQueue.catch(() => undefined);
  const store = getSessionStorage();
  if (!store) return [];
  try {
    const raw = await store.get(DIAGNOSTIC_LOGS_KEY);
    return Array.isArray(raw?.[DIAGNOSTIC_LOGS_KEY])
      ? (raw[DIAGNOSTIC_LOGS_KEY] as DiagnosticLogRecord[])
      : [];
  } catch {
    return [];
  }
}

export function appendDiagnosticRecords(records: DiagnosticLogRecord[]): Promise<void> {
  if (records.length === 0) return Promise.resolve();
  writeQueue = writeQueue.catch(() => undefined).then(async () => {
    const store = getSessionStorage();
    if (!store) return;
    try {
      const raw = await store.get(DIAGNOSTIC_LOGS_KEY);
      const current = Array.isArray(raw?.[DIAGNOSTIC_LOGS_KEY])
        ? (raw[DIAGNOSTIC_LOGS_KEY] as DiagnosticLogRecord[])
        : [];
      const next = trimDiagnosticRecords([...current, ...records]);
      await store.set({ [DIAGNOSTIC_LOGS_KEY]: next });
    } catch {
      // Never throw from diagnostic logger
    }
  });
  return writeQueue;
}

export async function clearDiagnosticRecords(): Promise<void> {
  writeQueue = writeQueue.catch(() => undefined).then(async () => {
    const store = getSessionStorage();
    if (!store) return;
    await store.remove(DIAGNOSTIC_LOGS_KEY).catch(() => {});
  });
  await writeQueue;
}

export async function startDiagnosticSession(
  durationMs = DIAGNOSTIC_DURATION_MS,
): Promise<DiagnosticSessionState> {
  const startedAt = Date.now();
  const state: DiagnosticSessionState = {
    enabled: true,
    startedAt,
    expiresAt: startedAt + durationMs,
  };
  await browser.storage.local.set({ [DIAGNOSTIC_STATE_KEY]: state });
  await recordDiagnosticLog('info', 'background', 'diagnostics', '已开启 30 分钟详细诊断模式', [
    { durationMinutes: Math.round(durationMs / 60000) },
  ]);
  return state;
}

export async function stopDiagnosticSession(): Promise<void> {
  await browser.storage.local.remove(DIAGNOSTIC_STATE_KEY).catch(() => {});
  await recordDiagnosticLog('info', 'background', 'diagnostics', '已停止详细诊断模式');
}

export async function getDiagnosticStatus(): Promise<DiagnosticStatusPayload> {
  const [session, records] = await Promise.all([
    getDiagnosticSessionState(),
    getDiagnosticRecords(),
  ]);
  return {
    session,
    summary: summarizeDiagnosticRecords(records),
  };
}

export async function recordDiagnosticLog(
  level: DiagnosticLevel,
  context: DiagnosticContext,
  namespace: string,
  message: string,
  data: unknown[] = [],
  sessionId?: string,
): Promise<DiagnosticLogRecord | null> {
  // Always capture warn & error (and key lifecycle info events); capture debug only when 30-min verbose mode is active
  if (level === 'debug') {
    const active = await getDiagnosticSessionState();
    if (!active) return null;
  }

  recordSeq += 1;
  const now = Date.now();
  const extVersion = browser?.runtime?.getManifest?.()?.version ?? '1.0.0';
  const record: DiagnosticLogRecord = {
    id: `${now}-${recordSeq}`,
    timestamp: now,
    level,
    context,
    namespace: `browserpilot:${namespace}`,
    message: String(sanitizeLogValue(message)).slice(0, 1000),
    data: data.slice(0, 12).map((item) => sanitizeLogValue(item)),
    ...(sessionId ? { sessionId } : {}),
    extensionVersion: extVersion,
  };

  const consoleFn =
    level === 'error'
      ? console.error
      : level === 'warn'
        ? console.warn
        : level === 'debug'
          ? console.debug
          : console.info;
  consoleFn(`[${record.namespace}][${context}] ${record.message}`, ...record.data);

  await appendDiagnosticRecords([record]);
  return record;
}

export async function buildDiagnosticExportBundle(
  sessionState: AgentSessionState,
  settings: Omit<AgentSettings, 'apiKey'> & { apiKeyConfigured: boolean },
): Promise<{ json: string; filename: string; count: number }> {
  const [diagSession, records] = await Promise.all([
    getDiagnosticSessionState(),
    getDiagnosticRecords(),
  ]);
  const extVersion = browser?.runtime?.getManifest?.()?.version ?? '1.0.0';

  const bundle = {
    schema: 'browserpilot-diagnostic-report/v1',
    exportedAt: new Date().toISOString(),
    extensionVersion: extVersion,
    verboseSessionActive: Boolean(diagSession),
    settingsSummary: {
      baseUrlOrigin: sanitizeUrl(settings.baseUrl),
      apiKeyConfigured: settings.apiKeyConfigured,
      model: settings.model,
      thinkingEnabled: settings.thinkingEnabled,
      autoVision: settings.autoVision,
      approvalMode: settings.approvalMode,
      maxSteps: settings.maxSteps,
    },
    currentSession: {
      sessionId: sessionState.sessionId,
      status: sessionState.status,
      currentStep: sessionState.currentStep,
      maxSteps: sessionState.maxSteps,
      activeTabOrigin: sessionState.activeTab?.url ? sanitizeUrl(sessionState.activeTab.url) : null,
      errorMessage: sessionState.errorMessage
        ? redactSecretsInString(sessionState.errorMessage)
        : null,
      plan: sessionState.plan.map((p) => ({
        id: p.id,
        title: p.title,
        status: p.status,
      })),
      recentTools: sessionState.timeline
        .filter((t): t is Extract<typeof t, { kind: 'tool' }> => t.kind === 'tool')
        .slice(-20)
        .map((t) => ({
          name: t.name,
          status: t.status,
          durationMs: t.durationMs,
          summary: t.summary ? redactSecretsInString(t.summary).slice(0, 200) : undefined,
        })),
    },
    summary: summarizeDiagnosticRecords(records),
    records,
  };

  const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  return {
    json: JSON.stringify(bundle, null, 2),
    filename: `browserpilot-diagnostics-${ts}.json`,
    count: records.length,
  };
}
