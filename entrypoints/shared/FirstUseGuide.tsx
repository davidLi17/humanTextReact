import { useEffect, useRef, useState } from "react";
import { canShowOnboarding, dismissOnboarding, markOnboardingSeen, watchOnboardingCompletion, type OnboardingStep } from "./onboarding";
import "./FirstUseGuide.less";

export const ONBOARDING_EXAMPLE = "我们需要对齐颗粒度，形成增长飞轮。";
export const ONBOARDING_EXPLANATION = "先统一做事的细节，再让增长持续起来。";

export function useFirstUseHint(step: OnboardingStep, enabled = true) {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    let completed = false;
    const unwatch = watchOnboardingCompletion(() => {
      completed = true;
      setVisible(false);
    });
    void canShowOnboarding(step).then(show => {
      if (!active || completed || !show) return;
      setVisible(true);
      // Keep the currently visible hint; only the next visit skips a viewed step.
      void markOnboardingSeen(step).catch(() => {});
    });
    return () => { active = false; unwatch(); };
  }, [step, enabled]);

  const dismiss = () => {
    setVisible(false);
    void dismissOnboarding().catch(() => {});
  };
  return { visible, dismiss };
}

/** An offline example: no credentials, model request, draft changes or fake history. */
export default function FirstUseGuide({ onOpenSettings }: { onOpenSettings: () => void }) {
  const { visible, dismiss } = useFirstUseHint("example");
  const [showResult, setShowResult] = useState(false);
  const exampleRef = useRef<HTMLParagraphElement>(null);
  if (!visible) return null;

  const selectExample = () => {
    const selection = window.getSelection();
    if (!selection?.isCollapsed && exampleRef.current?.contains(selection?.anchorNode || null)) {
      exampleRef.current?.parentElement?.querySelector<HTMLButtonElement>(".first-use-translate")?.focus({ preventScroll: true });
    }
  };

  return <section className="first-use-guide" aria-label="试试划词翻译">
    <button type="button" className="first-use-close" aria-label="关闭新手引导" onClick={dismiss}>×</button>
    <p className="first-use-instruction">试试划这一句，再点「浮窗翻译」。</p>
    <p className="first-use-example" ref={exampleRef} onMouseUp={selectExample}>{ONBOARDING_EXAMPLE}</p>
    {!showResult ? <button type="button" className="first-use-translate" onClick={() => setShowResult(true)}>浮窗翻译</button> : <>
      <div className="first-use-result" role="status">
        <strong>示例译文</strong>
        <p>{ONBOARDING_EXPLANATION}</p>
      </div>
      <p>网页里也这样划词，解释会出现在选区旁。</p>
      <button type="button" className="first-use-setup" onClick={onOpenSettings}>翻译其他文字，先去设置填写密钥</button>
    </>}
  </section>;
}
