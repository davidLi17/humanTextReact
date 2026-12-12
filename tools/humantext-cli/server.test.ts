import { expect, test } from "bun:test";
import { unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runCommand } from "./main";
import { startServer, type Command } from "./server";

function fakeExtension(handle: (command: Command, reply: (data: object) => void) => void) {
  const server = startServer(0);
  const url = `http://127.0.0.1:${server.port}`;
  // The extension project includes DOM types, which omit Bun's headers option.
  const BunSocket = WebSocket as typeof WebSocket & {
    new (url: string, options: Bun.WebSocketOptions): WebSocket;
  };
  const ws = new BunSocket(`ws://127.0.0.1:${server.port}/ws`, {
    headers: { Origin: "chrome-extension://test" },
  });
  ws.onopen = () => ws.send(JSON.stringify({ type: "hello", version: "1.2.3" }));
  ws.onmessage = ({ data }) => {
    const request = JSON.parse(data);
    if (request.type === "ping") return ws.send('{"type":"pong"}');
    handle(request, (result) => {
      ws.send(JSON.stringify({ v: 1, requestId: request.requestId, ok: true, data: result }));
    });
  };
  return {
    run: (...args: string[]) => runCommand(args, url),
    async stop() {
      ws.close();
      await server.stop(true);
    },
  };
}

test("status、look、do、end 通过同一个扩展连接，原样传递动作并带回最新页面", async () => {
  const requests: Command[] = [];
  const page = {
    tabId: 17, viewId: "v7", title: "文章", url: "https://example.com/",
    text: "中文说明", tree: "@e3 textbox 搜索", headings: ["文章"], viewport: { scrollY: 0 }, truncated: false,
  };
  const steps = [{ action: "find_elements", args: { query: "中文说明" } }];
  const file = join(tmpdir(), `humantext-${crypto.randomUUID()}.json`);
  await Bun.write(file, JSON.stringify(steps));
  const client = fakeExtension((request, reply) => {
    requests.push(request);
    if (request.action === "look") reply({ page });
    if (request.action === "do") reply({ completed: 1, steps: [{ ok: true }], page: { ...page, viewId: "v8" } });
    if (request.action === "end") reply({ released: [17], closed: [17], kept: [] });
  });
  try {
    expect(await client.run("look", "--session", "docs", "--open", page.url, "--shot"))
      .toEqual({ ok: true, session: "docs", page });
    expect(await client.run("status"))
      .toMatchObject({ ok: true, running: true, extensionConnected: true, extensionVersion: "1.2.3", protocol: 1 });
    expect(await client.run("do", "--session", "docs", "--tab", "17", "--view", "v7", "--file", file))
      .toEqual({ ok: true, session: "docs", completed: 1, steps: [{ ok: true }], page: { ...page, viewId: "v8" } });
    expect(await client.run("end", "--session", "docs", "--close-created"))
      .toEqual({ ok: true, session: "docs", released: [17], closed: [17], kept: [] });
    const common = { v: 1, requestId: expect.any(String), session: "docs" } as const;
    expect(requests).toEqual([
      { ...common, action: "look", args: { openUrl: page.url, shot: true } },
      { ...common, action: "do", tabId: 17, viewId: "v7", args: { steps } },
      { ...common, action: "end", args: { closeCreated: true } },
    ]);
  } finally {
    await client.stop();
    await unlink(file);
  }
});

test("两次 look 反序回包仍分别拿到对应的标签页", async () => {
  const replies: Array<() => void> = [];
  const client = fakeExtension((command, reply) => {
    replies.push(() => reply({ page: { tabId: command.tabId } }));
    if (replies.length === 2) replies.reverse().forEach((send) => send());
  });
  try {
    const results = await Promise.all(["17", "18"].map((tab) => client.run("look", "--session", "docs", "--tab", tab)));
    expect(results.map((result) => result.page)).toEqual([{ tabId: 17 }, { tabId: 18 }]);
  } finally {
    await client.stop();
  }
});

test("网页来源无法访问状态、发送命令或升级 WebSocket", async () => {
  const server = startServer(0);
  try {
    for (const path of ["/status", "/command", "/ws"]) {
      const response = await fetch(`http://127.0.0.1:${server.port}${path}`, {
        method: path === "/command" ? "POST" : "GET",
        headers: { Origin: "https://example.com" },
      });
      expect(response.status).toBe(403);
    }
  } finally {
    await server.stop(true);
  }
});
