export interface SelectionPreset {
  id: string;
  name: string;
  prompt: string;
}

export const DEFAULT_SELECTION_PRESETS: SelectionPreset[] = [
  {
    id: "example",
    name: "举个例子",
    prompt: "请用中文，用一个生活中常见的具体例子讲清用户选中的词或句子。先用一句大白话说清它的意思，再讲例子中的人、动作和结果，最后说明例子如何对应原概念。结合提供的原文理解含义，避免用另一个难懂术语解释它。直接给出解释，不要向用户追问。",
  },
  {
    id: "plain-language",
    name: "说人话",
    prompt: "请把用户选中的文字改写成自然、直接的大白话。结合提供的原文确定含义，保留原意、关键事实、数字和因果关系，把黑话和抽象说法换成具体的人、动作和结果。先给可直接使用的改写；只有确有必要时再简短解释难点。使用中文，不编造原文没有的信息，不要向用户追问。",
  },
  {
    id: "compare",
    name: "有啥区别",
    prompt: "请用中文讲清用户选中内容和容易混淆的相近概念有什么区别。结合提供的原文确定讨论对象，自行选择最容易混淆的一到两个概念，先点明最关键的差别，再用同一个生活场景对比各自的作用、使用时机和结果。首次出现的术语顺手解释；没有公认的相近概念时如实说明，不硬凑对比，不要向用户追问。",
  },
  {
    id: "why",
    name: "为什么",
    prompt: "请用中文讲清用户选中的概念、做法或说法为什么会出现，它要解决什么具体问题。结合提供的原文，先说人们遇到了什么困难，再说明这个做法如何处理、带来什么结果，以及适用条件。用一个熟悉的小例子串起原因和结果；原文无法确定的原因请明确区分推测，不编造动机，不要向用户追问。",
  },
];

/** Missing settings upgrade to defaults; an explicitly empty list stays empty. */
export function normalizeSelectionPresets(value: unknown): SelectionPreset[] {
  if (!Array.isArray(value)) return DEFAULT_SELECTION_PRESETS.map(item => ({ ...item }));
  const ids = new Set<string>();
  return value.flatMap((item, index) => {
    if (!item || typeof item.name !== "string" || typeof item.prompt !== "string") return [];
    let id = typeof item.id === "string" && item.id.trim() ? item.id : `preset-${index}`;
    while (ids.has(id)) id += "-copy";
    ids.add(id);
    return [{ id, name: item.name, prompt: item.prompt }];
  });
}
