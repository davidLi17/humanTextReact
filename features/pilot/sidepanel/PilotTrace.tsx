import { useState } from 'react';
import { MarkdownContent } from './components/MarkdownContent';
import { PlanCard } from './components/PlanCard';
import { ToolStepCard } from './components/ToolStepCard';
import type { Pilot } from './usePilot';

interface Props {
  pilot: Pilot;
  sessionId: string;
  assistantMessageId: string;
  streaming: boolean;
}

const labels = {
  idle: '', thinking: '思考中', acting: '执行中', awaiting_approval: '等待确认',
  completed: '已完成', partial: '部分完成', failed: '执行失败', stopped: '已停止',
};

export function PilotTrace({ pilot, sessionId, assistantMessageId, streaming }: Props) {
  const [preview, setPreview] = useState<string>();
  const state = pilot.traces[assistantMessageId];
  if (!state || state.sessionId !== sessionId) return null;
  const { activeTab, pendingApproval, status } = state;
  const running = streaming && ['thinking', 'acting', 'awaiting_approval'].includes(status);

  return (
    <section className="pilot-inline" aria-label="操作浏览器进度">
      <div className="pilot-heading">
        <strong title={activeTab?.url}>{activeTab?.title || activeTab?.url || '操作浏览器'}</strong>
        <span role="status">{labels[status]} · {state.currentStep}/{state.maxSteps}</span>
        {running && <button type="button" className="stop-btn" onClick={pilot.onStop}>停止</button>}
      </div>
      <PlanCard steps={state.plan} runStatus={status} />
      {state.timeline.map(item => {
        if (item.kind === 'tool') {
          return <ToolStepCard key={item.id} item={item} onPreviewImage={setPreview} />;
        }
        if (item.kind === 'assistant' && item.text) {
          return <MarkdownContent key={item.id} content={item.text} streaming={item.streaming} />;
        }
        return null;
      })}
      {running && pendingApproval && (
        <div className="pilot-approval">
          <strong>{pendingApproval.label}</strong>
          <p>{pendingApproval.reason}</p>
          <pre>{JSON.stringify(pendingApproval.args, null, 2)}</pre>
          <button type="button" onClick={() => pilot.approve(state, false)}>拒绝</button>
          <button type="button" onClick={() => pilot.approve(state, true)}>允许</button>
        </div>
      )}
      {preview && (
        <button type="button" className="pilot-preview" aria-label="关闭截图" onClick={() => setPreview(undefined)}>
          <img src={preview} alt="放大的页面截图" />
        </button>
      )}
    </section>
  );
}
