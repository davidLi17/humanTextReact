import { startConnection } from "./connection";
import { createDispatcher } from "./dispatch";
import { lookPage, runSteps, endSession } from "../cdp/batch";

export function registerBridge() {
  startConnection(createDispatcher({ lookPage, runSteps, endSession }));
}
