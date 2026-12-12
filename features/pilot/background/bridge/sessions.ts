// 标签绑定和快照由 batch 管理。这里只记录本机命令行占用的会话，关闭连接时释放。
export function trackSessions(endSession: (input: { session: string }) => Promise<unknown>) {
  const sessions = new Set<string>();
  return {
    add: (session: string) => sessions.add(session),
    remove: (session: string) => sessions.delete(session),
    release() {
      const active = [...sessions];
      sessions.clear();
      return Promise.allSettled(active.map(session => endSession({ session })));
    },
  };
}
