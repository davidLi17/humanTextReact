import { trackSessions } from "./sessions";

import type { BridgeRequest, BridgeReply, Failure, Step } from "../../shared/protocol";
export type { BridgeRequest } from "../../shared/protocol";
type Result = { ok: boolean; error?: Failure; [key: string]: unknown };

export interface Batch {
  lookPage(input: { session: string; tabId?: number; openUrl?: string; shot?: boolean }): Promise<Result>;
  runSteps(input: { session: string; tabId: number; viewId?: string; steps: Step[]; shot?: boolean }): Promise<Result>;
  endSession(input: { session: string; closeCreated?: boolean }): Promise<Result>;
}

export function createDispatcher(batch: Batch) {
  const sessions = trackSessions(input => batch.endSession(input));
  async function dispatch({ requestId, session, action, tabId, viewId, args = {} }: BridgeRequest): Promise<BridgeReply> {
    const header = { v: 1, requestId } as const;
    try {
      let result: Result;
      switch (action) {
        case "look":
          sessions.add(session);
          result = await batch.lookPage({ session, tabId, openUrl: args.openUrl, shot: args.shot });
          break;
        case "do":
          if (tabId == null || !Array.isArray(args.steps)) {
            return { ...header, ok: false, error: { code: "invalid_request", message: "缺少标签号或操作步骤" } };
          }
          sessions.add(session);
          result = await batch.runSteps({ session, tabId, viewId, steps: args.steps, shot: args.shot });
          break;
        case "end":
          result = await batch.endSession({ session, closeCreated: args.closeCreated });
          if (result.ok) sessions.remove(session);
          break;
        default:
          return { ...header, ok: false, error: { code: "invalid_action", message: "未知的浏览器操作" } };
      }
      const { ok, error, ...data } = result;
      return { ...header, ok, data, ...(error && { error }) };
    } catch (cause) {
      const failure = cause as Partial<Failure>;
      const error = {
        code: failure.code ?? "execution_failed",
        message: failure.message ?? String(cause),
        failedStep: failure.failedStep,
      };
      return { ...header, ok: false, error };
    }
  }
  return { dispatch, release: sessions.release };
}

export type Dispatcher = ReturnType<typeof createDispatcher>;
