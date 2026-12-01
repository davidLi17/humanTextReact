export const MAX_RECAP_PROMPT_CHARS = 2_000;

export const DEFAULT_RECAP_PROMPT = `# ReCap

请回顾当前对话，整理以下内容：

## 1. 对话主线

梳理这段对话的背景、目标、主要讨论和推进过程，让我能快速回忆起我们做了什么。

## 2. 对我最重要的信息

提炼本次对话中最值得保留的内容
根据对话内容组织，过滤重复和没有实际价值的细节。

## 3. 踩坑与经验

回顾在当前对话执行任务的时候有没有走弯路。

这里的“坑”指：在我给你任务后，你在理解、分析、执行、协作或验证过程中走了弯路，实际影响了交付时间或交付质量。

只整理值得以后避免的具体问题，说明：
- 当时要完成什么
- 走了什么弯路，产生了什么实际影响
- 下次遇到类似任务应该怎么做，才能更快或做得更好

如果没有值得保留的踩坑经验，直接说明即可，不必为了凑内容而总结。

检查现有记忆，把以后仍然有用的经验保存到合适的记忆中；相关记忆已经存在时，优先更新原有内容`;

export function isCustomRecapPrompt(value: unknown): value is string {
  return typeof value === "string" && value.length <= MAX_RECAP_PROMPT_CHARS &&
    value.trim().length > 0;
}

export function resolveRecapPrompt(value: unknown): string {
  return isCustomRecapPrompt(value) ? value : DEFAULT_RECAP_PROMPT;
}
