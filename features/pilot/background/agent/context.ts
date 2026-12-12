import type { AgentSettings } from '../../shared/types';
import type { LLMMessage } from './llm';

/** Remove images only; a task's text can share the same content array. */
export function pruneVisionImages(messages: LLMMessage[], keep: number): LLMMessage[] {
  let retained = 0;
  return [...messages].reverse().map((message) => {
    if (!Array.isArray(message.content)) return message;
    const content = [...message.content].reverse().filter((part) =>
      part.type !== 'image_url' || ++retained <= keep,
    ).reverse();
    return content.length === message.content.length ? message : {
      ...message,
      content: content.length ? content : '[历史截图已省略]',
    };
  }).reverse();
}

/** Repair old sliced histories and interrupted batches without replaying any action. */
export function repairToolPairs(messages: LLMMessage[]): LLMMessage[] {
  const result: LLMMessage[] = [];
  for (let i = 0; i < messages.length; i++) {
    const message = messages[i];
    if (message.role === 'tool') continue; // Orphan from legacy last-40 storage.
    result.push(message);
    if (!message.tool_calls?.length) continue;
    const outputs = new Map<string, LLMMessage>();
    let end = i + 1;
    while (messages[end]?.role === 'tool') {
      const output = messages[end++];
      if (output.tool_call_id) outputs.set(output.tool_call_id, output);
    }
    for (const call of message.tool_calls) {
      result.push(outputs.get(call.id) ?? {
        role: 'tool', tool_call_id: call.id, name: call.function.name,
        content: JSON.stringify({ ok: false, interrupted: true,
          message: '上次中断，未记录此操作的结果；它可能已经执行，请先核实，勿自动重做。' }),
      });
    }
    i = end - 1;
  }
  return result;
}

// Approximation only: Chinese characters ~1 token, other text ~4 chars/token.
export function estimateTextTokens(text: string): number {
  const cjk = (text.match(/[\u3000-\u9fff\uf900-\ufaff]/g) ?? []).length;
  return Math.ceil(cjk + (text.length - cjk) / 4);
}

export function estimateContextTokens(messages: LLMMessage[], toolTokens = 0): number {
  return toolTokens + messages.reduce((total, m) => total + 8
    + (Array.isArray(m.content)
      ? m.content.reduce((n, p) => n + (p.type === 'text' ? estimateTextTokens(p.text) : 1024), 0)
      : estimateTextTokens(m.content ?? ''))
    + estimateTextTokens(m.reasoning_content ?? '')
    + estimateTextTokens(JSON.stringify(m.tool_calls ?? [])), 0);
}

/** DSH pressure-first pruning + balanced groups; deliberately no text summarization. */
export function compactHistory(
  messages: LLMMessage[],
  settings: Pick<AgentSettings, 'contextWindowTokens' | 'compactionThreshold'>,
  toolTokens = 0,
  measuredTokens = estimateContextTokens(messages, toolTokens),
): { messages: LLMMessage[]; compacted: boolean; before: number; after: number } {
  const threshold = settings.contextWindowTokens * settings.compactionThreshold;
  if (measuredTokens < threshold) {
    return { messages, compacted: false, before: measuredTokens, after: measuredTokens };
  }
  const paired = repairToolPairs(messages);
  let lastGroup = -1;
  for (let i = paired.length - 1; i >= 0; i--) if (paired[i].tool_calls?.length) { lastGroup = i; break; }
  const textOnly = pruneVisionImages(paired, 0);
  const compacted: LLMMessage[] = [];
  for (let i = 0; i < textOnly.length; i++) {
    const m = textOnly[i];
    if (m.role === 'assistant' && m.tool_calls?.length && i < lastGroup) {
      const { tool_calls: _drop, ...reply } = m;
      if (reply.content) compacted.push(reply);
      i += m.tool_calls.length; // Drop the whole closed group, never half a pair.
    } else {
      compacted.push(m);
    }
  }
  return { messages: compacted, compacted: JSON.stringify(compacted) !== JSON.stringify(messages),
    before: measuredTokens, after: estimateContextTokens(compacted, toolTokens) };
}
