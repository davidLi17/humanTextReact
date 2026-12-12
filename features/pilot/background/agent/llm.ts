import type { AgentSettings } from '../../shared/types';
import { recordDiagnosticLog } from '../../shared/diagnostics';
import type { OpenAIToolDef } from '../cdp/tools';

export type LLMContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string; detail?: 'low' | 'auto' | 'high' } };

export interface LLMToolCall {
  id: string;
  type: 'function';
  function: {
    name: string;
    arguments: string;
  };
}

export interface LLMMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | LLMContentPart[] | null;
  tool_calls?: LLMToolCall[];
  tool_call_id?: string;
  name?: string;
  reasoning_content?: string;
}

export interface StreamCallbacks {
  onContentDelta?: (delta: string, fullText: string) => void;
  onReasoningDelta?: (delta: string, fullReasoning: string) => void;
}

export interface LLMStreamResult {
  content: string;
  reasoning: string;
  toolCalls: LLMToolCall[];
  finishReason: string | null;
  promptTokens?: number;
}

export function assistantMessage(result: LLMStreamResult): LLMMessage {
  return { role: 'assistant', content: result.content || null,
    reasoning_content: result.reasoning,
    ...(result.toolCalls.length ? { tool_calls: result.toolCalls } : {}) };
}

export function buildChatRequest(
  settings: Pick<AgentSettings, 'model' | 'thinkingEnabled'>,
  messages: LLMMessage[], tools: OpenAIToolDef[],
): Record<string, unknown> {
  return {
    model: settings.model,
    thinking: { type: settings.thinkingEnabled ? 'enabled' : 'disabled' },
    messages: messages.map((message) => message.role === 'assistant'
      ? { ...message, reasoning_content: message.reasoning_content ?? '' } : message),
    tools, tool_choice: 'auto', stream: true,
  };
}

export async function streamChatCompletion(
  settings: Pick<AgentSettings, 'baseUrl' | 'apiKey' | 'model' | 'thinkingEnabled'>,
  messages: LLMMessage[],
  tools: OpenAIToolDef[],
  signal: AbortSignal,
  callbacks?: StreamCallbacks,
  sessionId?: string,
): Promise<LLMStreamResult> {
  const url = settings.baseUrl;
  signal = AbortSignal.any([signal, AbortSignal.timeout(180_000)]);
  const payloadObj = buildChatRequest(settings, messages, tools);
  const requestBody = JSON.stringify(payloadObj);

  void recordDiagnosticLog(
    'debug',
    'background',
    'llm',
    '发起流式模型请求',
    [
      {
        model: settings.model,
        thinking: payloadObj.thinking,
        messageCount: messages.length,
        toolCount: tools.length,
      },
    ],
    sessionId,
  );

  let response: Response | null = null;
  let lastErr: unknown = null;
  const maxAttempts = 3;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    signal.throwIfAborted();
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer ' + settings.apiKey.trim(),
        },
        signal,
        body: requestBody,
      });
      if (res.ok) {
        response = res;
        break;
      }
      const errText = await res.text().catch(() => '');
      let parsedMsg = errText.slice(0, 400);
      try {
        const json = JSON.parse(errText) as { error?: { message?: string } };
        if (json.error?.message) parsedMsg = json.error.message;
      } catch {
        // Keep raw text
      }
      const retryable = res.status === 429 || res.status >= 500;
      lastErr = new Error(`模型请求失败 (HTTP ${res.status}): ${parsedMsg}`);
      void recordDiagnosticLog(
        retryable && attempt < maxAttempts ? 'warn' : 'error',
        'background',
        'llm',
        `模型接口返回 HTTP ${res.status}`,
        [{ attempt, maxAttempts, retryable, model: settings.model, error: parsedMsg }],
        sessionId,
      );
      if (!retryable || attempt === maxAttempts) {
        throw lastErr;
      }
    } catch (err) {
      if (signal.aborted) throw err;
      lastErr = err;
      const msg = err instanceof Error ? err.message : String(err);
      const isNetworkErr = /failed to fetch|network|reset|timeout|socket/i.test(msg);
      void recordDiagnosticLog(
        isNetworkErr && attempt < maxAttempts ? 'warn' : 'error',
        'background',
        'llm',
        `模型请求异常 (第 ${attempt}/${maxAttempts} 次)`,
        [{ model: settings.model, isNetworkErr, error: msg }],
        sessionId,
      );
      if (!isNetworkErr || attempt === maxAttempts) {
        throw err;
      }
    }
    await new Promise<void>((resolve, reject) => {
      const delay = attempt * 900;
      const onAbort = () => {
        clearTimeout(t);
        reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
      };
      const t = setTimeout(() => {
        signal.removeEventListener('abort', onAbort);
        resolve();
      }, delay);
      signal.addEventListener('abort', onAbort, { once: true });
    });
  }

  if (!response) {
    throw lastErr instanceof Error ? lastErr : new Error('模型请求失败');
  }

  if (!response.body) {
    throw new Error('模型接口未返回响应流');
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let content = '';
  let reasoning = '';
  let finishReason: string | null = null;
  let promptTokens: number | undefined;

  const toolCallMap = new Map<
    number,
    { id: string; name: string; arguments: string }
  >();

  const processLine = (line: string) => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith(':')) return;
    if (!trimmed.startsWith('data:')) return;
    const payload = trimmed.slice(5).trim();
    if (payload === '[DONE]') return;

    let chunk: {
      usage?: { prompt_tokens?: number };
      error?: { message?: string };
      choices?: Array<{
        finish_reason?: string | null;
        delta?: {
          content?: string | null;
          reasoning_content?: string | null;
          tool_calls?: Array<{
            index?: number;
            id?: string;
            function?: { name?: string; arguments?: string };
          }>;
        };
      }>;
    };
    try {
      chunk = JSON.parse(payload);
    } catch {
      throw new Error('模型返回了无法解析的数据。');
    }

    if (chunk.error?.message) {
      void recordDiagnosticLog(
        'error',
        'background',
        'llm',
        '模型流式返回错误帧',
        [{ model: settings.model, error: chunk.error.message }],
        sessionId,
      );
      throw new Error(`模型流式错误: ${chunk.error.message}`);
    }

    if (typeof chunk.usage?.prompt_tokens === 'number') promptTokens = chunk.usage.prompt_tokens;
    const choice = chunk.choices?.[0];
    if (!choice) return;
    if (choice.finish_reason) finishReason = choice.finish_reason;

    const delta = choice.delta;
    if (!delta) return;

    const rDelta = delta.reasoning_content;
    if (typeof rDelta === 'string' && rDelta.length > 0) {
      reasoning += rDelta;
      callbacks?.onReasoningDelta?.(rDelta, reasoning);
    }

    if (typeof delta.content === 'string' && delta.content.length > 0) {
      content += delta.content;
      callbacks?.onContentDelta?.(delta.content, content);
    }

    if (Array.isArray(delta.tool_calls)) {
      for (const tc of delta.tool_calls) {
        const idx = typeof tc.index === 'number' ? tc.index : 0;
        let slot = toolCallMap.get(idx);
        if (!slot) {
          slot = {
            id: tc.id || `call_${idx}_${Date.now()}`,
            name: '',
            arguments: '',
          };
          toolCallMap.set(idx, slot);
        }
        if (tc.id) slot.id = tc.id;
        if (tc.function?.name) slot.name += tc.function.name;
        if (tc.function?.arguments) slot.arguments += tc.function.arguments;
      }
    }
  };

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        processLine(line);
      }
    }
    if (buffer.trim()) {
      processLine(buffer);
    }
  } finally {
    reader.releaseLock();
  }

  if ([...toolCallMap.values()].some(call => !call.name.trim())) throw new Error('模型返回的工具缺少名称。');
  const toolCalls: LLMToolCall[] = [...toolCallMap.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, tc]) => ({
      id: tc.id,
      type: 'function',
      function: {
        name: tc.name.trim(),
        arguments: tc.arguments || '{}',
      },
    }));

  return { content, reasoning, toolCalls, finishReason, promptTokens };
}
