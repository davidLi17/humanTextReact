import { tmpdir } from "node:os";
import { join } from "node:path";

export const PORT = 17683;
const HOST = "127.0.0.1";
export const SERVICE_URL = `http://${HOST}:${PORT}`;

export interface Command {
  v: 1;
  requestId: string;
  session: string;
  action: "look" | "do" | "end";
  tabId?: number;
  viewId?: string;
  args: Record<string, unknown>;
}

type Data = Record<string, unknown>;
export interface Reply {
  v: 1;
  requestId: string;
  ok: boolean;
  data?: Data;
  error?: { code: string; message: string; failedStep?: number };
}

type Peer = Bun.ServerWebSocket<{ version?: string; heartbeat?: ReturnType<typeof setInterval> }>;

async function saveScreenshot(data: Data) {
  for (const key of ["screenshotDataUrl", "screenshot", "shot"]) {
    const value = data[key];
    if (typeof value !== "string") continue;
    const match = /^data:image\/(jpeg|png|webp);base64,(.+)$/.exec(value);
    if (!match) continue;
    const path = join(tmpdir(), `humantext-${crypto.randomUUID()}.${match[1]}`);
    await Bun.write(path, Buffer.from(match[2], "base64"));
    delete data[key];
    data.screenshotPath = path;
  }
}

export function startServer(port = PORT) {
  let extension: Peer | undefined;
  const pending = new Map<string, (reply: Reply) => void>();
  const waiting = new Set<() => void>();

  function failure(requestId: string, code: string, message: string): Reply {
    return { v: 1, requestId, ok: false, error: { code, message } };
  }

  function unknown(requestId: string) {
    return failure(requestId, "outcome_unknown", "未收到执行结果，请先用 look 核对页面。");
  }

  async function forward(command: Command): Promise<Reply> {
    const { requestId } = command;
    if (!extension) {
      await new Promise<void>((resolve) => {
        const ready = () => {
          clearTimeout(timeout);
          waiting.delete(ready);
          resolve();
        };
        const timeout = setTimeout(ready, 35_000);
        waiting.add(ready);
      });
    }
    const peer = extension;
    if (!peer) {
      return failure(requestId, "extension_not_connected", "请打开 Chrome 并启用人话翻译器自用版的本机连接。");
    }
    if (pending.has(requestId)) {
      return failure(requestId, "duplicate_request", "请求编号正在使用。");
    }
    return new Promise((resolve) => {
      const finish = (reply: Reply) => {
        clearTimeout(timeout);
        pending.delete(requestId);
        resolve(reply);
      };
      const timeout = setTimeout(() => finish(unknown(requestId)), 180_000);
      pending.set(requestId, finish);
      if (peer.send(JSON.stringify(command)) === 0) finish(unknown(requestId));
    });
  }

  return Bun.serve<Peer["data"]>({
    hostname: HOST,
    port,
    idleTimeout: 240,
    async fetch(req, server) {
      const origin = req.headers.get("origin");
      if (origin !== null && !origin.startsWith("chrome-extension://")) {
        return Response.json({ ok: false, error: { code: "forbidden_origin", message: "拒绝网页来源。" } }, { status: 403 });
      }
      const { pathname } = new URL(req.url);
      if (pathname === "/ws" && server.upgrade(req, { data: {} })) return;
      if (pathname === "/status" && req.method === "GET") {
        return Response.json({
          ok: true,
          running: true,
          addr: `${HOST}:${server.port}`,
          protocol: 1,
          extensionConnected: !!extension,
          extensionVersion: extension?.data.version ?? null,
          next: extension ? "使用 humantext look --session S 查看页面。" : "请打开 Chrome 并启用人话翻译器自用版的本机连接。",
        });
      }
      if (pathname !== "/command" || req.method !== "POST") return new Response(null, { status: 404 });
      const command = await req.json().catch(() => null) as Command | null;
      if (command?.v !== 1 || !command.requestId || !command.session || !["look", "do", "end"].includes(command.action)) {
        return Response.json(failure(command?.requestId ?? "", "invalid_request", "请求格式错误。"), { status: 400 });
      }
      const reply = await forward(command);
      if (reply.data) {
        try {
          await saveScreenshot(reply.data);
          if (reply.data.page) await saveScreenshot(reply.data.page as Data);
        } catch (error) {
          reply.data.screenshotError = String(error);
        }
      }
      return Response.json(reply);
    },
    websocket: {
      message(ws, raw) {
        let msg;
        try {
          msg = JSON.parse(raw.toString());
        } catch {
          return ws.close(1007, "Invalid JSON");
        }
        if (msg?.type === "hello" && ws !== extension) {
          if (extension) return ws.close(4409, "Already connected");
          extension = ws;
          ws.data.version = msg.version;
          ws.data.heartbeat = setInterval(() => ws.send('{"type":"ping"}'), 20_000);
          for (const ready of waiting) ready();
          return;
        }
        if (ws !== extension || msg?.type === "pong") return;
        if (msg?.v === 1 && typeof msg.ok === "boolean") pending.get(msg.requestId)?.(msg);
      },
      close(ws) {
        clearInterval(ws.data.heartbeat);
        if (ws !== extension) return;
        extension = undefined;
        for (const [id, finish] of pending) finish(unknown(id));
      },
    },
  });
}
