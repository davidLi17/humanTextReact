import type { AgentSessionState, BgToPanelMessage, PanelCommand } from '../shared/types';
import { PANEL_PORT_NAME } from '../shared/defaults';

type Task = { requestId: string; sessionId: string };
type Ack = Extract<BgToPanelMessage, { type: 'COMMAND_ACK' }>;
type Command = Extract<PanelCommand, { type: 'APPROVE_ACTION' | 'STOP_TASK' }>;

/** One port per translation. Reconnecting must only fetch progress, never resubmit the prompt. */
export class PanelConnection {
  private port: ReturnType<typeof browser.runtime.connect> | null = null;
  private reconnectTimer?: number;
  private pending = new Map<string, (ack?: Ack) => void>();

  constructor(private task: Task, private receive: (state: AgentSessionState) => void) {}

  connect() {
    if (this.port) return;
    window.clearTimeout(this.reconnectTimer);
    const port = browser.runtime.connect({ name: PANEL_PORT_NAME });
    this.port = port;
    port.onMessage.addListener((message: BgToPanelMessage) => {
      if (this.port !== port) return;
      if (message.type === 'COMMAND_ACK') this.pending.get(message.commandId)?.(message);
      if (message.type !== 'STATE_SYNC') return;
      const { state } = message;
      if (state.requestId === this.task.requestId && state.sessionId === this.task.sessionId) {
        this.receive(state);
      }
    });
    port.onDisconnect.addListener(() => {
      void browser.runtime.lastError;
      if (this.port !== port) return;
      this.port = null;
      this.reconnectTimer = window.setTimeout(() => this.connect(), 500);
    });
    port.postMessage({ type: 'GET_STATE', ...this.task } satisfies PanelCommand);
  }

  request(command: Command): Promise<void> {
    const commandId = crypto.randomUUID();
    return new Promise((resolve, reject) => {
      let timer: number;
      const send = (retry: boolean) => {
        timer = window.setTimeout(() => {
          if (retry) return send(false);
          this.pending.delete(commandId);
          reject(new Error('后台未确认收到操作，请重试'));
        }, 8000);
        try {
          this.connect();
          this.port!.postMessage({ ...command, commandId });
        } catch (error) {
          window.clearTimeout(timer);
          this.pending.delete(commandId);
          reject(error);
        }
      };
      this.pending.set(commandId, (ack) => {
        window.clearTimeout(timer);
        this.pending.delete(commandId);
        if (ack?.ok) resolve();
        else reject(new Error(ack?.error || '操作未确认'));
      });
      send(true);
    });
  }

  disconnect() {
    window.clearTimeout(this.reconnectTimer);
    const port = this.port;
    this.port = null;
    port?.disconnect();
    for (const cancel of this.pending.values()) cancel();
  }
}
