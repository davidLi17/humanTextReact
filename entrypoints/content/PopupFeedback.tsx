import { useState } from "react";
import { createRoot } from "react-dom/client";
import { MemoryArea, MemoryControls } from "../shared/ExplanationMemoryControls";
import { REFINEMENT_LABELS, type ExplanationRefinementMode } from "../shared/explanationRefinement";
import type { MemoryInput, MemoryTurn } from "../shared/explanationMemory";

interface Props {
  answer: HTMLElement;
  turn?: MemoryTurn;
  retry: (input: MemoryInput) => void;
  back?: () => void;
}

function PopupFeedback({ answer, turn, retry, back }: Props) {
  const [focus, setFocus] = useState<string>();
  return <MemoryArea>
    {turn && (turn.suggestion || !!turn.used.length) &&
      <MemoryControls turn={turn} retry={() => retry({ skip: true })} />}
    <button type="button" onMouseDown={e => e.preventDefault()} onClick={() => {
      if (focus !== undefined) return setFocus(undefined);
      const selection = window.getSelection();
      const inAnswer = selection && answer.contains(selection.anchorNode) && answer.contains(selection.focusNode);
      setFocus(inAnswer ? selection.toString().trim().slice(0, 1000) : "");
    }}>这里没看懂</button>
    {back && <button type="button" onClick={back}>返回上一版</button>}
    {focus !== undefined && <div className="record">
      {focus && <div className="hint">补讲「{focus.slice(0, 40)}」</div>}
      {(Object.keys(REFINEMENT_LABELS) as ExplanationRefinementMode[]).map(mode =>
        <button type="button" key={mode} onClick={() => retry({ mode, focus })}>{REFINEMENT_LABELS[mode]}</button>)}
    </div>}
  </MemoryArea>;
}

export function mountFeedback(host: HTMLElement) {
  const root = createRoot(host.attachShadow({ mode: "closed" }));
  return {
    render: (props: Props, key?: string) => root.render(<PopupFeedback key={key} {...props} />),
    destroy: () => root.unmount(),
  };
}
