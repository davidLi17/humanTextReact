import { startConnection } from "./connection";
import { createDispatcher, type Batch } from "./dispatch";

export function registerBridge() {
  // 独立分支可先构建连接部分，合入执行模块后由 Vite 静态打包。
  const modules = import.meta.glob<Batch>("../cdp/batch.ts", { eager: true });
  startConnection(createDispatcher(modules["../cdp/batch.ts"]));
}
