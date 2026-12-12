import React, { useState } from 'react';
import {
  Caution,
  Camera,
  CheckOne,
  Down,
  Right,
  Time,
  LoadingOne,
  Shield,
  CloseOne,
} from '@icon-park/react';
import type { TimelineItem } from '../../shared/types';

type ToolTimelineItem = Extract<TimelineItem, { kind: 'tool' }>;

interface ToolStepCardProps {
  item: ToolTimelineItem;
  onPreviewImage: (dataUrl: string) => void;
}

function formatArgsBrief(name: string, args: Record<string, unknown>): string {
  if (name === 'navigate' && typeof args.url === 'string') return args.url;
  if (name === 'click' && typeof args.target === 'string') return `目标 ${args.target}`;
  if (name === 'fill') return `${String(args.target ?? '')} ← "${String(args.value ?? '').slice(0, 28)}"`;
  if (name === 'find_elements' && typeof args.query === 'string') return `「${args.query}」`;
  if (name === 'scroll') {
    if (args.target) return `至 ${String(args.target)}`;
    if (args.text) return `至「${String(args.text).slice(0, 20)}」`;
    return String(args.direction ?? 'down');
  }
  if (name === 'press_key' && typeof args.keys === 'string') return args.keys;
  if (name === 'manage_tab' && typeof args.action === 'string') return args.action;
  return '';
}

export const ToolStepCard: React.FC<ToolStepCardProps> = ({ item, onPreviewImage }) => {
  const [expanded, setExpanded] = useState(false);

  // Skip verbose card for internal finish_task since Outcome card renders right below it
  if (item.name === 'finish_task') return null;

  const briefArg = formatArgsBrief(item.name, item.args);

  return (
    <div className={`tool-card tool-card--${item.status}`}>
      <button
        type="button"
        className="tool-card-head"
        onClick={() => setExpanded((v) => !v)}
      >
        <span className="tool-status-icon">
          {item.status === 'running' && <LoadingOne size={14} className="spin" />}
          {item.status === 'success' && <CheckOne size={14} />}
          {item.status === 'error' && <CloseOne size={14} />}
          {item.status === 'denied' && <Caution size={14} />}
          {item.status === 'pending_approval' && <Shield size={14} />}
        </span>

        <div className="tool-head-main">
          <div className="tool-head-top">
            <span className="tool-label">{item.label}</span>
            {briefArg && <span className="tool-arg-pill">{briefArg}</span>}
          </div>
          {item.summary && <div className="tool-summary">{item.summary}</div>}
        </div>

        <div className="tool-head-right">
          {typeof item.durationMs === 'number' && (
            <span className="tool-duration">
              <Time size={11} />
              {item.durationMs < 1000
                ? `${item.durationMs}ms`
                : `${(item.durationMs / 1000).toFixed(1)}s`}
            </span>
          )}
          {expanded ? <Down size={14} /> : <Right size={14} />}
        </div>
      </button>

      {item.screenshotDataUrl && (
        <div className="tool-shot-wrap">
          <button
            type="button"
            className="tool-shot-btn"
            onClick={() => onPreviewImage(item.screenshotDataUrl!)}
            title="点击放大查看截图"
          >
            <img src={item.screenshotDataUrl} alt="页面截图" className="tool-shot-img" />
            <span className="tool-shot-tag">
              <Camera size={11} /> 点击放大
            </span>
          </button>
        </div>
      )}

      {expanded && (
        <div className="tool-detail">
          <div className="tool-detail-section">
            <div className="tool-detail-label">调用参数 ({item.name})</div>
            <pre className="tool-code">{JSON.stringify(item.args, null, 2)}</pre>
          </div>
          {item.resultPreview && (
            <div className="tool-detail-section">
              <div className="tool-detail-label">返回摘要</div>
              <pre className="tool-code">{item.resultPreview}</pre>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
