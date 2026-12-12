import { useMemoizedFn } from 'ahooks';
import { useEffect, useRef, useState } from 'react';
import type { AgentSessionState } from '../shared/types';
import { PanelConnection } from './connection';

const STORAGE_KEY = 'sidepanel_pilot_enabled';
type Owner = { requestId: string; sessionId: string; assistantMessageId: string };
type ActiveTask = Owner & { connection: PanelConnection; running: boolean };

export function usePilot(onDisabled: () => void, onStop: () => void, showError: (message: string) => void) {
  const [enabled, setEnabled] = useState<boolean>();
  const [saving, setSaving] = useState(false);
  const enabledRef = useRef(false);
  const active = useRef<ActiveTask | null>(null);
  const [traces, setTraces] = useState<Record<string, AgentSessionState>>({});

  const applyEnabled = useMemoizedFn((next: boolean) => {
    const wasEnabled = enabledRef.current;
    enabledRef.current = next;
    setEnabled(next);
    if (wasEnabled && !next) {
      onDisabled();
      if (active.current?.running) onStop();
    }
  });

  useEffect(() => {
    let useInitialValue = true;
    const changed = (changes: Record<string, { newValue?: unknown }>, area: string) => {
      if (area !== 'local' || !Object.hasOwn(changes, STORAGE_KEY)) return;
      useInitialValue = false;
      applyEnabled(changes[STORAGE_KEY].newValue === true);
    };
    browser.storage.onChanged.addListener(changed);
    void browser.storage.local.get(STORAGE_KEY).then(values => {
      if (useInitialValue) applyEnabled(values[STORAGE_KEY] === true);
    }).catch(() => { if (useInitialValue) applyEnabled(false); });
    return () => {
      useInitialValue = false;
      browser.storage.onChanged.removeListener(changed);
      active.current?.connection.disconnect();
    };
  }, [applyEnabled]);

  const toggle = async () => {
    if (saving || enabled === undefined) return;
    setSaving(true);
    try {
      await browser.storage.local.set({ [STORAGE_KEY]: !enabled });
      applyEnabled(!enabled);
    } catch {
      showError('操作浏览器开关未保存，请重试');
    } finally {
      setSaving(false);
    }
  };

  const watch = (owner: Owner) => {
    const { requestId, sessionId, assistantMessageId } = owner;
    const connection = new PanelConnection({ requestId, sessionId }, state => {
      if (active.current?.requestId !== requestId || state.status === 'idle') return;
      active.current.running = ['thinking', 'acting', 'awaiting_approval'].includes(state.status);
      setTraces(previous => ({ ...previous, [assistantMessageId]: state }));
      if (active.current.running && !enabledRef.current) onStop();
    });
    active.current = { ...owner, connection, running: false };
    connection.connect();
  };

  const finish = (requestId: string, stopped: boolean) => {
    const task = active.current;
    if (!task || task.requestId !== requestId) return;
    active.current = null;
    if (!stopped || !task.running) {
      task.connection.disconnect();
      return;
    }
    void task.connection.request({ type: 'STOP_TASK', requestId, sessionId: task.sessionId })
      .catch(error => showError(error.message))
      .finally(() => task.connection.disconnect());
    setTraces(previous => ({
      ...previous,
      [task.assistantMessageId]: { ...previous[task.assistantMessageId], status: 'stopped', pendingApproval: null },
    }));
  };

  const approve = (state: AgentSessionState, approved: boolean) => {
    const task = active.current;
    if (!task || task.requestId !== state.requestId || !state.pendingApproval) return;
    void task.connection.request({
      type: 'APPROVE_ACTION', requestId: task.requestId, sessionId: task.sessionId,
      approvalId: state.pendingApproval.approvalId, approved,
    }).catch(error => {
      if (task === active.current) showError(error.message);
    });
  };

  const forget = (assistantMessageId: string) => {
    setTraces(previous => {
      const next = { ...previous };
      delete next[assistantMessageId];
      return next;
    });
  };

  return {
    enabled, saving, toggle, isEnabled: () => enabledRef.current,
    traces, watch, finish, approve, forget, onStop,
  };
}

export type Pilot = ReturnType<typeof usePilot>;
