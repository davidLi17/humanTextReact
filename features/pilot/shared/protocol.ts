export type Step = { action: string; args?: Record<string, unknown> };
export type Failure = { code: string; message: string; failedStep?: number };

export interface BridgeRequest {
  v: 1;
  requestId: string;
  session: string;
  action: "look" | "do" | "end";
  tabId?: number;
  viewId?: string;
  args: { openUrl?: string; shot?: boolean; steps?: Step[]; closeCreated?: boolean };
}

export interface BridgeReply {
  v: 1;
  requestId: string;
  ok: boolean;
  data?: Record<string, unknown>;
  error?: Failure;
}
