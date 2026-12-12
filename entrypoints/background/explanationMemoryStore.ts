import {
  PAUSE_KEY, RECORDS_KEY, replaceMemory, undoMemory, validMemory,
  selectMemories, suggestMemory, validDraft,
  type ExplanationMemory, type MemoryDraft, type MemoryInput, type MemoryTurn,
} from "../shared/explanationMemory";
import { createRequestId } from "../shared/requestProtocol";

async function readRecords(): Promise<ExplanationMemory[]> {
  const data = (await browser.storage.local.get(RECORDS_KEY))[RECORDS_KEY];
  return Array.isArray(data) ? data.filter(validMemory) : [];
}

async function paused() {
  return (await browser.storage.local.get(PAUSE_KEY))[PAUSE_KEY] === true;
}

export async function prepareMemoryTurn(input: MemoryInput, question: string, paragraph = ""): Promise<MemoryTurn> {
  const empty = { used: [] };
  try {
    if (input.skip || await paused()) return empty;
    const suggestion = suggestMemory(input, question);
    const intent = input.typed ? question : "";
    const used = input.mode || suggestion ? [] :
      selectMemories(await readRecords(), question + "\n" + paragraph, intent);
    return { used, suggestion: suggestion && validDraft(suggestion) ? suggestion : undefined };
  } catch {
    return empty;
  }
}

type Command =
  | { op: "list" }
  | { op: "clear" }
  | { op: "pause"; value: boolean }
  | { op: "remove"; id: string }
  | { op: "save"; draft: MemoryDraft & { id?: string }; consent: boolean }
  | { op: "undo"; saved: ExplanationMemory; previous: ExplanationMemory[] };

async function change(command: Command) {
  const local = browser.storage.local;
  if (command.op === "pause") {
    await local.set({ [PAUSE_KEY]: command.value });
    return { success: true };
  }
  const isPaused = await paused();
  const records = await readRecords();
  if (command.op === "list") return { success: true, records, paused: isPaused };
  if (command.op === "clear" || command.op === "remove") {
    await local.set({ [RECORDS_KEY]: command.op === "clear" ? [] : records.filter(m => m.id !== command.id) });
    return { success: true };
  }
  if (isPaused) throw new Error("已暂停讲解记忆");
  if (command.op === "undo" && validMemory(command.saved) && command.previous.every(validMemory)) {
    await local.set({ [RECORDS_KEY]: undoMemory(records, command.saved, command.previous) });
    return { success: true };
  }
  if (command.op !== "save" || (!records.length && !command.consent)) throw new Error("请先确认启用");
  const { id, kind, topic, aspect, instruction, matchAllGroups } = command.draft;
  const saved: ExplanationMemory = {
    id: id || createRequestId(), kind, topic, aspect, instruction, matchAllGroups,
    enabled: true, source: "user_confirmed", updatedAt: new Date().toISOString(),
  };
  if (!validMemory(saved)) throw new Error("请检查讲法和关键词");
  const result = replaceMemory(records, saved);
  await local.set({ [RECORDS_KEY]: result.records });
  return { success: true, saved, previous: result.previous };
}

// The popup, sidepanel and options page share a single writer.
let pending = Promise.resolve();
export function handleMemoryCommand(command: Command) {
  const job = pending.then(() => change(command));
  pending = job.then(() => {}, () => {});
  return job;
}
