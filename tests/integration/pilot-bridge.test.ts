import { expect, mock, test } from "bun:test";
import { startConnection } from "../../features/pilot/background/bridge/connection";
import { createDispatcher } from "../../features/pilot/background/bridge/dispatch";

test("默认连接本机服务，转发 look 并按请求编号回包，关闭开关后断线并清除闹钟", async () => {
  const request = {
    v: 1, requestId: "r1", action: "look", session: "docs", tabId: 17, args: { shot: true },
  };
  const page = { tabId: 17, viewId: "v7", title: "中文页面" };
  const lookPage = mock(async () => ({ ok: true, session: "docs", page }));
  const dispatcher = createDispatcher({
    lookPage, runSteps: async () => ({ ok: true }), endSession: async () => ({ ok: true }),
  });
  const reply = Promise.withResolvers<unknown>();
  const closed = Promise.withResolvers<void>();
  const messages: unknown[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    fetch(req, server) {
      if (!server.upgrade(req)) return new Response(null, { status: 400 });
    },
    websocket: {
      message(ws, raw) {
        const message = JSON.parse(raw.toString());
        messages.push(message);
        if (message.type === "hello") {
          ws.send('{"type":"ping"}');
          ws.send(JSON.stringify(request));
        } else if (message.requestId) reply.resolve(message);
      },
      close() { closed.resolve(); },
    },
  });

  let change!: (changes: Record<string, { newValue: boolean }>, area: string) => void;
  const create = mock(() => {});
  const clear = mock(() => {});
  const saved = Object.getOwnPropertyDescriptor(globalThis, "browser");
  Object.defineProperty(globalThis, "browser", { configurable: true, value: {
    runtime: { getManifest: () => ({ version: "1.0" }) },
    storage: {
      local: { get: async () => ({}) },
      session: { set: async () => {} },
      onChanged: { addListener: (fn: typeof change) => { change = fn; } },
    },
    alarms: { create, clear, onAlarm: { addListener() {} } },
  } });
  const dial = mock((url: string) => new WebSocket(url.replace(":17683/", ":" + server.port + "/")));
  const toggle = (newValue: boolean) => change({ pilot_bridge_enabled: { newValue } }, "local");
  try {
    startConnection(dispatcher, dial);
    expect(await reply.promise).toEqual({ v: 1, requestId: "r1", ok: true, data: { session: "docs", page } });
    expect(dial).toHaveBeenCalledWith("ws://127.0.0.1:17683/ws");
    expect(create).toHaveBeenCalledWith("pilot-bridge-reconcile", { periodInMinutes: 0.5 });
    expect(messages.slice(0, 2)).toEqual([{ type: "hello", version: "1.0" }, { type: "pong" }]);
    expect(lookPage).toHaveBeenCalledWith({ session: "docs", tabId: 17, shot: true, openUrl: undefined });
    toggle(false);
    await closed.promise;
    expect(clear).toHaveBeenCalledWith("pilot-bridge-reconcile");
    toggle(true);
    expect(dial).toHaveBeenCalledTimes(2);
  } finally {
    toggle(false);
    server.stop(true);
    if (saved) Object.defineProperty(globalThis, "browser", saved);
    else Reflect.deleteProperty(globalThis, "browser");
  }
});
