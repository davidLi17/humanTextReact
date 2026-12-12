import React, { useState } from 'react';
import {
  CheckOne,
  Down,
  Up,
  Round,
  List,
  LoadingOne,
  CloseOne,
} from '@icon-park/react';
import type { PlanStep, RunStatus } from '../../shared/types';

interface PlanCardProps {
  steps: PlanStep[];
  runStatus?: RunStatus;
}

export const PlanCard: React.FC<PlanCardProps> = ({ steps, runStatus }) => {
  const [collapsed, setCollapsed] = useState(false);

  if (steps.length === 0) return null;

  // Belt-and-suspenders UI safeguard for legacy saved sessions
  const isTerminal =
    runStatus === 'completed' ||
    runStatus === 'partial' ||
    runStatus === 'failed' ||
    runStatus === 'stopped';

  const displaySteps: PlanStep[] = steps.map((step) => {
    if (!isTerminal) return step;
    if (runStatus === 'completed' && (step.status === 'in_progress' || step.status === 'pending')) {
      return { ...step, status: 'completed' };
    }
    if (step.status === 'in_progress') {
      return { ...step, status: 'failed' };
    }
    return step;
  });

  const doneCount = displaySteps.filter((s) => s.status === 'completed').length;
  const activeStep = displaySteps.find((s) => s.status === 'in_progress');
  const progressPct = Math.round((doneCount / displaySteps.length) * 100);

  return (
    <div className="plan-card">
      <button
        type="button"
        className="plan-header"
        onClick={() => setCollapsed((v) => !v)}
      >
        <div className="plan-header-left">
          <List size={15} className="plan-icon" />
          <span className="plan-title">执行计划</span>
          <span className="plan-count">
            {doneCount}/{displaySteps.length}
          </span>
          {collapsed && activeStep && (
            <span className="plan-active-preview">· {activeStep.title}</span>
          )}
        </div>
        {collapsed ? <Down size={15} /> : <Up size={15} />}
      </button>

      <div className="plan-bar-track">
        <div className="plan-bar-fill" style={{ width: `${progressPct}%` }} />
      </div>

      {!collapsed && (
        <ul className="plan-list">
          {displaySteps.map((step) => (
            <li key={step.id} className={`plan-item plan-item--${step.status}`}>
              <span className="plan-step-icon">
                {step.status === 'completed' && <CheckOne size={14} />}
                {step.status === 'in_progress' && <LoadingOne size={14} className="spin" />}
                {step.status === 'failed' && <CloseOne size={14} />}
                {step.status === 'pending' && <Round size={14} />}
              </span>
              <div className="plan-step-body">
                <span className="plan-step-title">{step.title}</span>
                {step.note && <span className="plan-step-note">{step.note}</span>}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
};
