import { useEffect, useState, type ReactNode } from "react";
import {
  PAUSE_KEY, RECORDS_KEY, sameAspect, validDraft,
  type ExplanationMemory, type MemoryDraft, type MemoryTurn,
} from "./explanationMemory";

const notice = "记忆保存在本机。讲到相关内容时，会把这条讲解偏好发给你选用的模型。";
const style = `
.ht-memory {font:inherit;font-size:13px;line-height:1.6;color:var(--ht-text,var(--color-text-primary));min-width:0;overflow-wrap:anywhere;margin:6px 0}
.ht-memory button,.ht-memory summary {font:inherit;color:inherit;background:none;cursor:pointer;border:0;padding:3px 6px;border-radius:6px;text-align:left;white-space:normal}
.ht-memory summary {display:list-item}
.ht-memory button:hover,.ht-memory summary:hover {background:var(--ht-hover,var(--color-bg-hover))}
.ht-memory button:disabled {opacity:.55;cursor:default}
.ht-memory button.primary {color:var(--ht-action,var(--color-action));background:var(--ht-selected,var(--color-primary-light));font-weight:600;padding:4px 10px}
.ht-memory .record {margin:6px 0;padding:9px;border:1px solid var(--ht-line,var(--color-border));border-radius:10px;background:var(--ht-surface,var(--color-bg-secondary))}
.ht-memory label {display:block;font:inherit;margin:4px 0}
.ht-memory input,.ht-memory textarea {display:block;width:100%;min-width:0;box-sizing:border-box;background:transparent;color:inherit;font:inherit;border:1px solid var(--ht-strong,var(--color-border-strong));padding:5px 7px;border-radius:6px;resize:vertical}
.ht-memory .hint {font-size:12px;color:var(--ht-muted,var(--color-text-secondary));margin:4px 0}
.ht-memory [role=alert] {font-weight:600;color:var(--ht-danger,var(--color-error))}
`;

export function MemoryArea({ children }: { children: ReactNode }) {
  return <div className="ht-memory"><style>{style}</style>{children}</div>;
}

interface State { records: ExplanationMemory[]; paused: boolean }
interface Change { saved: ExplanationMemory; previous: ExplanationMemory[] }

async function command(op: string, params = {}) {
  const result = await browser.runtime.sendMessage({ action: "explanationMemory", op, ...params });
  if (!result?.success) throw new Error("记忆操作失败");
  return result;
}

function useRecords() {
  const [state, setState] = useState<State>();
  const [failed, setFailed] = useState(false);
  async function refresh() {
    try {
      const result = await command("list");
      setState({ records: result.records ?? [], paused: result.paused === true });
      setFailed(false);
    } catch { setFailed(true); }
  }
  useEffect(() => {
    void refresh();
    const changed = (changes: Record<string, unknown>) => {
      if (PAUSE_KEY in changes || RECORDS_KEY in changes) void refresh();
    };
    browser.storage.onChanged.addListener(changed);
    return () => browser.storage.onChanged.removeListener(changed);
  }, []);
  async function update(op: string, params = {}) {
    try {
      const result = await command(op, params);
      await refresh();
      return result;
    } catch { setFailed(true); }
  }
  return { state, update, failure: failed && <div role="alert">记忆操作失败，请重试<button onClick={refresh}>刷新</button></div> };
}

type Editable = MemoryDraft & { id?: string };
function groupsText(d: MemoryDraft) {
  return d.matchAllGroups.map(g => g.join(" / ")).join(" + ");
}

function Editor({ initial, records, close, save }: {
  initial: Editable;
  records: ExplanationMemory[];
  close: () => void;
  save: (draft: Editable, consent: boolean) => Promise<void>;
}) {
  const [text, setText] = useState(initial.instruction);
  const [topic, setTopic] = useState(initial.topic);
  const [aspect, setAspect] = useState(initial.aspect);
  const [scope, setScope] = useState(groupsText(initial));
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const draft: Editable = {
    id: initial.id, topic: topic.trim(), instruction: text.trim(), aspect: aspect.trim(),
    kind: scope.trim() ? "concept" : "general",
    matchAllGroups: scope.trim() ? scope.split(/[+＋]/).map(g => g.split(/[/／]/).map(w => w.trim())) : [],
  };
  const old = records.find(m => sameAspect(m, draft));
  const valid = validDraft(draft);
  const first = !records.length;
  return <div className="record">
    <label>以后讲什么<input maxLength={48} value={topic} onChange={e => {
      if (scope === topic && initial.kind === "concept") setScope(e.target.value);
      setTopic(e.target.value);
    }} /></label>
    <label>怎么讲<textarea rows={2} maxLength={160} value={text} onChange={e => setText(e.target.value)} /></label>
    <details open={!initial.topic}>
      <summary>适用范围 · {scope || "所有普通讲解"}</summary>
      <label>事项<input value={aspect} maxLength={40} onChange={e => setAspect(e.target.value)} /></label>
      <label>关键词和别名<input value={scope} onChange={e => setScope(e.target.value)} /></label>
      <div className="hint">用 / 分隔同义词，用 + 连接必须同时出现的词组。留空适用于所有普通讲解。</div>
    </details>
    {old && old.instruction !== draft.instruction && <div>原来「{old.instruction}」 → 现在「{draft.instruction}」</div>}
    {first && <div className="hint">{notice}</div>}
    {!valid && <div className="hint">请填写简短的主题、事项和讲法，去掉网址、密钥和个人信息。</div>}
    {failed && <div role="alert">这次已调整，未保存</div>}
    <button type="button" className="primary" disabled={!valid || busy} onClick={async () => {
      setBusy(true);
      try { await save(draft, first); } catch { setFailed(true); } finally { setBusy(false); }
    }}>{failed ? "重试" : first ? "记住并启用" : "记住"}</button>
    <button type="button" onClick={close}>{initial.id ? "取消" : "仅本次"}</button>
  </div>;
}

export function MemoryControls({ turn, retry }: { turn: MemoryTurn; retry: () => void }) {
  const { state, failure, update } = useRecords();
  const [editing, setEditing] = useState<Editable | undefined>(turn.suggestion);
  const [undo, setUndo] = useState<Change>();
  if (!state || state.paused) return failure || null;
  const used = turn.used.filter(item => state.records.some(m => item.id === m.id && item.updatedAt === m.updatedAt));
  return <>
    {failure}
    {!!used.length && <details>
      <summary>用了 {used.length} 条记忆</summary>
      {used.map(item => <div className="record" key={item.id}>
        <strong>{item.topic} · {item.aspect}</strong><div>{item.instruction}</div>
        <div className="hint">{item.kind === "general" ? "适用于所有普通讲解" : "本题命中各组关键词 · " + groupsText(item)}</div>
        <button type="button" onClick={() => setEditing(item)}>编辑</button>
        <button type="button" onClick={() => void update("remove", { id: item.id })}>忘记</button>
      </div>)}
      <button type="button" onClick={retry}>本次不用，重新讲</button>
    </details>}
    {editing && <Editor key={editing.id} initial={editing} records={state.records} close={() => setEditing(undefined)}
      save={async (draft, consent) => {
        const result = await update("save", { draft, consent });
        if (!result) throw new Error();
        setUndo({ saved: result.saved, previous: result.previous });
        setEditing(undefined);
      }} />}
    {undo && state.records.some(m => m.id === undo.saved.id && m.updatedAt === undo.saved.updatedAt) &&
      <div role="status">已记住 · <button type="button" onClick={async () => {
        if (await update("undo", undo)) setUndo(undefined);
      }}>撤销</button></div>}
  </>;
}

export function MemorySettings({ showTitle = true }: { showTitle?: boolean }) {
  const { state, failure, update } = useRecords();
  const [editing, setEditing] = useState<Editable>();
  const [undo, setUndo] = useState<Change>();
  return <section className="settings-section" data-category="memory">
    <div className="section-header">{showTitle && <h2>讲解记忆</h2>}<p className="section-desc">{notice} 备份不包含讲解记忆。</p></div>
    <MemoryArea>
      {failure}
      {state && <>
        <button type="button" className="primary" onClick={() => void update("pause", { value: !state.paused })}>
          {state.paused ? "恢复讲解记忆" : "暂停讲解记忆"}
        </button>
        <button type="button" disabled={state.paused} onClick={() => setEditing({
          kind: "concept", topic: "", aspect: "讲法", instruction: "", matchAllGroups: [],
        })}>添加讲法</button>
        <button type="button" disabled={!state.records.length} onClick={() => {
          if (confirm("清空全部讲解记忆？生词本和历史会保留。")) { setEditing(undefined); void update("clear"); }
        }}>清空</button>
        {state.paused && <div>已暂停。回答时不读取、不建议，也不保存新讲法。</div>}
        {undo && !state.paused && state.records.some(m => m.id === undo.saved.id && m.updatedAt === undo.saved.updatedAt) &&
          <div role="status">已记住 · <button type="button" onClick={async () => {
            if (await update("undo", undo)) setUndo(undefined);
          }}>撤销</button></div>}
        {editing && !state.paused && <Editor key={editing.id} initial={editing} records={state.records} close={() => setEditing(undefined)}
          save={async (draft, consent) => {
            const result = await update("save", { draft, consent });
            if (!result) throw new Error();
            setUndo({ saved: result.saved, previous: result.previous });
            setEditing(undefined);
          }} />}
        {!state.records.length && <div className="hint">尚未记住讲法。划选回答里的卡点，点「这里没看懂」即可补讲。</div>}
        {state.records.map(m => <div key={m.id} className="record">
          <strong>{m.topic} · {m.aspect}</strong><div>{m.instruction}</div>
          <div className="hint">{groupsText(m) || "所有普通讲解"} · {new Date(m.updatedAt).toLocaleDateString()}</div>
          <button type="button" disabled={state.paused} onClick={() => setEditing(m)}>编辑</button>
          <button type="button" onClick={() => { setEditing(undefined); void update("remove", { id: m.id }); }}>删除</button>
        </div>)}
      </>}
    </MemoryArea>
  </section>;
}
