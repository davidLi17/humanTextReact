import React, { Component, useMemo, useRef, useState } from "react";
import { FullScreen, OffScreen } from "@icon-park/react";
import type { GenUiAttachment } from "@/entrypoints/shared/genui/types";
import { normalizeGenUiAttachment, jsonByteLength, MAX_GENUI_BYTES } from "@/entrypoints/shared/genui/profile";
import { ExplanationRenderer, toRuntimeSpec } from "./registry";
import { GenUiStateContext, useGenUiState } from "./useGenUiState";
import "./genui.less";

class GenUiErrorBoundary extends Component<{ children: React.ReactNode; fallbackText: string }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() { return this.state.failed ? <div role="status"><p>交互卡片暂时无法显示，已切换为文字版本。</p><p className="genui-text">{this.props.fallbackText}</p></div> : this.props.children; }
}
interface Props {
  attachment: GenUiAttachment;
  content: string;
  sourceLabels: string[];
  onStateChange(state: NonNullable<GenUiAttachment["viewState"]>): void;
  /** A preview is rendered only after it passes the same strict attachment validation. */
  streaming?: boolean;
}
function ValidatedCard({ attachment, content, sourceLabels, onStateChange, streaming }: Omit<Props, "attachment"> & { attachment: GenUiAttachment }) {
  const [textOnly, setTextOnly] = useState(false);
  const [copyStatus, setCopyStatus] = useState("");
  const { viewState: initialState, ...baseAttachment } = attachment;
  const state = useGenUiState(initialState, onStateChange, Math.max(0, MAX_GENUI_BYTES - jsonByteLength(baseAttachment) - 13));
  const spec = useMemo(() => toRuntimeSpec(attachment.spec), [attachment.spec]);
  const [expanded, setExpanded] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const canvas = useRef<HTMLDialogElement>(null);
  const slot = useRef<HTMLElement>(null);
  const zoom = useRef<HTMLButtonElement>(null);

  // Promote the same DOM to the browser's top layer. Preserve chart instances,
  // control state, and the height occupied in the conversation.
  function toggleZoom() {
    const node = canvas.current;
    if (!node || !slot.current) return;
    if (!expanded) {
      slot.current.style.height = slot.current.offsetHeight + "px";
      node.close();
      node.showModal();
    } else {
      node.close();
      node.show();
      slot.current.style.height = "";
      zoom.current?.focus({ preventScroll: true });
    }
    setExpanded(!expanded);
  }

  return <section ref={slot} className="genui-message-card" aria-label="交互讲解卡片">
    <dialog open className="genui-canvas" ref={canvas} aria-label="图解"
      onCancel={event => { event.preventDefault(); if (expanded) toggleZoom(); }}>
      {expanded && <button type="button" className="diagram-exit" onClick={toggleZoom}>
        <OffScreen size="15" />退出放大
      </button>}
      <div hidden={collapsed}>
        {textOnly ? <p className="genui-text">{content}</p> : <GenUiErrorBoundary fallbackText={content}>
          <GenUiStateContext.Provider value={state}><ExplanationRenderer spec={spec} /></GenUiStateContext.Provider>
        </GenUiErrorBoundary>}
      </div>
      <div className="diagram-actions">
        {streaming && <small role="status">生成中</small>}
        {!expanded && <>
          <button type="button" aria-expanded={!collapsed} onClick={() => setCollapsed(!collapsed)}>
            {collapsed ? "展开图解" : "收起"}
          </button>
          {!collapsed && <button ref={zoom} type="button" onClick={toggleZoom}>
            <FullScreen size="13" />放大
          </button>}
        </>}
        {!collapsed && <details>
          <summary aria-label="更多图解操作">更多</summary>
          <div className="diagram-more">
            <button type="button" onClick={() => setTextOnly(!textOnly)}>{textOnly ? "交互版本" : "文字版本"}</button>
            <button type="button" onClick={async () => {
              try {
                if (!navigator.clipboard?.writeText) throw new Error("unavailable");
                await navigator.clipboard.writeText(content);
                setCopyStatus("已复制摘要");
              } catch { setCopyStatus("复制失败，请切换文字版本手动复制"); }
            }}>复制摘要</button>
            {copyStatus && <small role="status">{copyStatus}</small>}
            {sourceLabels.length > 0 && <small>{sourceLabels.join(" · ")}</small>}
          </div>
        </details>}
      </div>
      {state.pruned && <p role="status">较早的选择不会保存，仍可继续操作。</p>}
    </dialog>
  </section>;
}
export default function GenUiMessageCard(props: Props) {
  const attachment = useMemo(() => normalizeGenUiAttachment(props.attachment), [props.attachment]);
  if (!attachment) return <p className="genui-text">{props.content}</p>;
  return <ValidatedCard {...props} attachment={attachment} />;
}
