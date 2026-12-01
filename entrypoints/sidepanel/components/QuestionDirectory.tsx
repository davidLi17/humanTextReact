import { useEffect, useId, useRef, useState } from "react";
import type { ChatMessage } from "../../shared/chatTypes";

interface Props {
  messages: ChatMessage[];
  onJump: (messageId: string) => void;
}

export function QuestionDirectory({ messages, onJump }: Props) {
  const [open, setOpen] = useState(false);
  const directoryId = useId();
  const wrapperRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const firstItemRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const closeOnOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && !wrapperRef.current?.contains(event.target)) {
        setOpen(false);
      }
    };
    document.addEventListener("pointerdown", closeOnOutside);
    return () => document.removeEventListener("pointerdown", closeOnOutside);
  }, [open]);

  // The chat stores some generated utility actions as user-role messages too.
  const questions = open ? messages.flatMap((message) => {
    if (
      message.role !== "user" ||
      message.conversationRecapMeta ||
      message.overviewMeta ||
      message.pageMeta?.contextOnly ||
      message.pageMeta?.isWebPageReading ||
      message.groundedGoalMeta ||
      message.refinementMeta
    ) return [];

    const title = message.content.trim().split(/\r?\n/, 1)[0].trim()
      || (message.images?.length ? "图片提问" : "");
    return title ? [{ id: message.id, title }] : [];
  }) : [];

  const close = () => {
    setOpen(false);
    triggerRef.current?.focus({ preventScroll: true });
  };

  return (
    <div
      className="question-directory"
      ref={wrapperRef}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
      }}
      onKeyDown={(event) => {
        if (open && event.key === "Escape") {
          event.stopPropagation();
          close();
        }
        if (open && event.key === "ArrowDown" && event.target === triggerRef.current && firstItemRef.current) {
          event.preventDefault();
          firstItemRef.current.focus();
        }
      }}
    >
      <button
        ref={triggerRef}
        type="button"
        className="question-directory-toggle"
        aria-expanded={open}
        aria-controls={open ? directoryId : undefined}
        title="跳转到当前对话中的问题"
        onClick={() => setOpen((previous) => !previous)}
      >
        目录
      </button>
      {open && (
        <section
          id={directoryId}
          className="question-directory-panel"
          aria-label="问题目录"
        >
          <div className="question-directory-heading">问题目录 <span>{questions.length} 个问题</span></div>
          {questions.length === 0 ? (
            <p className="question-directory-empty">当前对话还没有问题</p>
          ) : (
            <ol aria-label="当前对话的问题">
              {questions.map(({ id, title }, index) => (
                <li key={id}>
                  <button
                    ref={index === 0 ? firstItemRef : undefined}
                    type="button"
                    onClick={() => {
                      close();
                      onJump(id);
                    }}
                    title={title}
                  >
                    <span className="question-directory-number" aria-hidden="true">{index + 1}</span>
                    <span className="question-directory-title">{title}</span>
                  </button>
                </li>
              ))}
            </ol>
          )}
        </section>
      )}
    </div>
  );
}
