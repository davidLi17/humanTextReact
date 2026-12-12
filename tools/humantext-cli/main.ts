import { spawn } from "node:child_process";
import { basename } from "node:path";
import { parseArgs } from "node:util";
import { SERVICE_URL, startServer, type Command, type Reply } from "./server";

type Output = { ok: boolean; [field: string]: unknown };

function failed(code: string, message: string): Output {
  return { ok: false, error: { code, message } };
}

async function parseCommand([action, ...args]: string[]): Promise<Command | "status"> {
  if (action === "status" && !args.length) return "status";
  if (action !== "look" && action !== "do" && action !== "end") {
    throw new Error("用法：humantext status | look | do | end");
  }
  const { values } = parseArgs({
    args,
    options: {
      session: { type: "string" },
      tab: { type: "string" },
      shot: { type: "boolean" },
      open: { type: "string" },
      view: { type: "string" },
      file: { type: "string" },
      "close-created": { type: "boolean" },
    },
  });
  const { session, tab, open, shot, view, file } = values;
  if (!session?.trim()) throw new Error("请指定 --session S。");
  if ((action !== "look" && open !== undefined) ||
      (action !== "do" && (view !== undefined || file !== undefined)) ||
      (action !== "end" && values["close-created"]) ||
      (action === "end" && (tab !== undefined || shot))) {
    throw new Error(`${action} 不支持这些参数。`);
  }
  const command: Command = { v: 1, requestId: crypto.randomUUID(), session, action, args: {} };
  if (tab !== undefined) {
    if (!/^\d+$/.test(tab) || !Number.isSafeInteger(Number(tab))) throw new Error("--tab 需要标签号。");
    command.tabId = Number(tab);
  }
  if (shot) command.args.shot = true;
  if (open !== undefined) {
    if (!open || tab !== undefined) throw new Error("请单独指定 --open 地址或 --tab N。");
    command.args.openUrl = open;
  }
  if (action === "do") {
    if (!tab || !view || !file) throw new Error("do 需要 --tab N --view V --file steps.json。");
    const input = file === "-" ? await Bun.stdin.text() : await Bun.file(file).text();
    const steps = JSON.parse(input.replace(/^\uFEFF/, ""));
    if (!Array.isArray(steps) || !steps.length || steps.length > 10) {
      throw new Error("步骤文件应为含 1 到 10 个动作的 JSON 数组。");
    }
    command.viewId = view;
    command.args.steps = steps;
  }
  if (values["close-created"]) command.args.closeCreated = true;
  return command;
}

async function readStatus(url: string): Promise<Output> {
  const response = await fetch(`${url}/status`, { signal: AbortSignal.timeout(1500) });
  return await response.json() as Output;
}

async function ensureService(url: string) {
  try {
    return await readStatus(url);
  } catch {
    // Only retry the status probe. Replaying a command could click twice.
    const source = /^bun(?:\.exe)?$/i.test(basename(process.execPath));
    const args = source ? [import.meta.path, "--serve"] : ["--serve"];
    const child = spawn(process.execPath, args, { detached: true, windowsHide: true, stdio: "ignore" });
    child.unref();
    for (let i = 0; i < 50; i++) {
      await Bun.sleep(100);
      const status = await readStatus(url).catch(() => null);
      if (status) return status;
    }
    throw new Error(`无法启动本机服务 ${url}。`);
  }
}

async function send(url: string, command: Command) {
  const response = await fetch(`${url}/command`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(command),
    signal: AbortSignal.timeout(225_000),
  });
  return await response.json() as Reply;
}

export async function runCommand(argv: string[], url = SERVICE_URL): Promise<Output> {
  let command;
  try {
    command = await parseCommand(argv);
  } catch (error) {
    return failed("invalid_arguments", String(error));
  }
  try {
    const status = await ensureService(url);
    if (command === "status") return status;
  } catch (error) {
    return failed("service_unavailable", String(error));
  }

  try {
    const reply = await send(url, command);
    const { session, action, tabId } = command;
    let data = reply.data ?? {};
    if (action === "look" && data.tabId !== undefined && !data.page) data = { page: data };
    if (action === "do" && reply.ok && !data.page) {
      const snapshot = await send(url, {
        v: 1, requestId: crypto.randomUUID(), session, action: "look", tabId,
        args: command.args.shot ? { shot: true } : {},
      }).catch(() => null);
      if (snapshot?.ok) data.page = snapshot.data?.page ?? snapshot.data;
      else data.pageError = snapshot?.error ?? { code: "page_unavailable", message: "请用 look 重新读取。" };
    }
    return { ok: reply.ok, session, ...data, ...(reply.error && { error: reply.error }) };
  } catch {
    return failed("outcome_unknown", "连接中断，请先用 look 核对页面。");
  }
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  if (args.length === 1 && args[0] === "--serve") {
    startServer();
  } else {
    const output = await runCommand(args);
    console.log(JSON.stringify(output));
    process.exitCode = output.ok ? 0 : 1;
  }
}
