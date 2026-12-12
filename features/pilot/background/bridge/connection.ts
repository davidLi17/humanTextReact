import type { BridgeRequest, Dispatcher } from "./dispatch";

const URL = "ws://127.0.0.1:17683/ws";
const ENABLED = "pilot_bridge_enabled";
const ALARM = "pilot-bridge-reconcile";
const RETRY_MS = [1000, 3000];

export function startConnection(dispatcher: Dispatcher, dial = (url: string) => new WebSocket(url)) {
  let socket: WebSocket | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let attempts = 0;
  let enabled = false;
  let revision = 0;

  function status(value: string) {
    void browser.storage.session.set({ pilot_bridge_status: value });
  }

  function disconnect(code?: number) {
    const previous = socket;
    socket = undefined;
    clearTimeout(timeout);
    previous?.close();
    if (previous) void dispatcher.release();
    status(enabled ? "未连接" : "已关闭");
    if (enabled && code !== 4409 && attempts < RETRY_MS.length) {
      retry = setTimeout(connect, RETRY_MS[attempts++]);
    }
  }

  function connect() {
    retry = undefined;
    if (!enabled || socket) return;
    status("连接中");
    const ws = socket = dial(URL);
    timeout = setTimeout(disconnect, 10_000);

    // 服务每 20 秒发一次 ping。收到任何消息都说明连接仍然存活。
    function keepAlive() {
      clearTimeout(timeout);
      timeout = setTimeout(disconnect, 45_000);
    }

    ws.onopen = () => {
      if (socket !== ws) return;
      attempts = 0;
      keepAlive();
      ws.send(JSON.stringify({ type: "hello", version: browser.runtime.getManifest().version }));
      status("已连接");
    };
    ws.onclose = event => {
      if (socket === ws) disconnect(event.code);
    };
    ws.onmessage = async event => {
      if (socket !== ws) return;
      keepAlive();
      let message;
      try {
        message = JSON.parse(event.data);
      } catch {
        return;
      }
      if (message?.type === "ping") {
        ws.send('{"type":"pong"}');
      } else if (message?.v === 1 && message.requestId) {
        const reply = await dispatcher.dispatch(message as BridgeRequest);
        // 不把上一条连接的结果交给重连后的服务。
        if (socket === ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(reply));
      }
    };
  }

  function apply(next: boolean) {
    enabled = next;
    if (!enabled) {
      clearTimeout(retry);
      retry = undefined;
      disconnect();
      void browser.alarms.clear(ALARM);
    } else if (!socket && !retry) {
      attempts = 0;
      connect();
    }
  }

  function configure(next: boolean) {
    revision++;
    if (next) void browser.alarms.create(ALARM, { periodInMinutes: 0.5 });
    apply(next);
  }

  browser.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && changes[ENABLED]) configure(changes[ENABLED].newValue !== false);
  });
  browser.alarms.onAlarm.addListener(alarm => {
    if (alarm.name === ALARM) void reconcile(false);
  });

  async function reconcile(starting: boolean) {
    const current = revision;
    const saved = await browser.storage.local.get(ENABLED);
    if (current !== revision) return;
    if (starting) configure(saved[ENABLED] !== false);
    else apply(saved[ENABLED] !== false);
  }

  void reconcile(true);
}
