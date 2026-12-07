export function createOnboardingStorage(initial: Record<string, unknown> = {}) {
  const stored = { ...initial };
  const listeners = new Set<(changes: Record<string, { newValue?: unknown }>, area: string) => void>();
  const browser = {
    storage: {
      local: {
        async get(keys: string | string[]) {
          return Object.fromEntries((Array.isArray(keys) ? keys : [keys]).filter(key => key in stored).map(key => [key, stored[key]]));
        },
        async set(items: Record<string, unknown>) {
          Object.assign(stored, items);
          const changes = Object.fromEntries(Object.entries(items).map(([key, newValue]) => [key, { newValue }]));
          listeners.forEach(listener => listener(changes, "local"));
        },
      },
      sync: { async get() { return {}; } },
      onChanged: {
        addListener: (listener: any) => { listeners.add(listener); },
        removeListener: (listener: any) => { listeners.delete(listener); },
      },
    },
  };
  return { browser, stored, listeners };
}
