import { useEffect, useRef, useState } from "react";
import { MESSAGE_TYPES } from "../../shared/constants";
import { createRequestId } from "../../shared/requestProtocol";
import { MAX_PROGRESS_DRAFT_CHARS, normalizeProgressDraftSource } from "../../shared/progressDraft";
import "./ProgressDraft.less";

type Props = { getSource(): string };
const FAILED = "未能生成进度消息，请检查模型配置或重试。";

export function ProgressDraft({ getSource }: Props) {
  const [source, setSource] = useState<string | null>(null);
  const [preview, setPreview] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const request = useRef<string | null>(null);

  function cancel() {
    const id = request.current;
    request.current = null;
    if (id) void browser.runtime.sendMessage({
      action: MESSAGE_TYPES.CLEANUP, source: "sidepanel", requestId: id,
    }).catch(() => {});
  }

  useEffect(() => cancel, []);

  function reset() {
    setPreview("");
    setError("");
    setCopied(false);
  }

  async function generate() {
    const text = normalizeProgressDraftSource(source);
    if (!text || request.current) return;
    reset();
    let id: string | undefined;
    try {
      id = createRequestId();
      request.current = id;
      setPending(true);
      const reply = await browser.runtime.sendMessage({
        action: MESSAGE_TYPES.TRANSLATE,
        source: "sidepanel",
        targetKind: "sidepanel",
        sessionId: `progress-preview:${id}`,
        requestId: id,
        progressDraftPreview: true,
        text,
      });
      if (request.current !== id) return;
      if (!reply?.success || reply.requestId !== id || typeof reply.result !== "string" || !reply.result.trim()) {
        setError(FAILED);
      } else setPreview(reply.result.trim());
    } catch {
      if (!id || request.current === id) setError(FAILED);
    } finally {
      if (id && request.current === id) {
        request.current = null;
        setPending(false);
      }
    }
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(preview);
      setCopied(true);
    } catch {
      setError("自动复制失败，请选中预览文字手动复制。");
    }
  }

  if (source === null) return <button type="button" className="progress-draft-trigger" onClick={() => setSource(getSource())}>进度同步</button>;

  return <section className="progress-draft" aria-label="进度同步">
    <div className="progress-draft-heading">
      <strong>进度同步</strong>
      <button type="button" onClick={() => {
        cancel();
        reset();
        setPending(false);
        setSource(null);
      }}>关闭进度同步</button>
    </div>
    <p id="progress-draft-hint">只发送下方素材给已配置的模型。不带当前网页、图片、生词本或对话历史，不自动发给同事。</p>
    <label>进度素材
      <textarea value={source} rows={3} disabled={pending} aria-describedby="progress-draft-hint"
        placeholder="写下已确认的结果、交付时间、风险或下一步。"
        onChange={(event) => { setSource(event.target.value); reset(); }} />
    </label>
    {source.length > MAX_PROGRESS_DRAFT_CHARS && <p role="alert">素材超过 {MAX_PROGRESS_DRAFT_CHARS} 字，请先缩短。</p>}
    <button type="button" disabled={pending || !normalizeProgressDraftSource(source)} onClick={generate}>
      {pending ? "生成中…" : "生成可发版"}
    </button>
    {error && <p role="alert">{error}</p>}
    {preview && <div>
      <p>发送前核对日期、范围和承诺；「待确认」别当成承诺。</p>
      <label>进度消息预览<textarea readOnly rows={3} value={preview} /></label>
      <button type="button" onClick={copy}>复制进度消息</button>
      {copied && <span role="status">已复制</span>}
    </div>}
  </section>;
}
