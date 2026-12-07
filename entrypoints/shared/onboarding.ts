export const ONBOARDING_KEYS = {
  completed: "onboarding_completed_v1",
  example: "onboarding_example_seen_v1",
  selection: "onboarding_selection_seen_v1",
  setup: "onboarding_setup_seen_v1",
} as const;

export type OnboardingStep = "example" | "selection" | "setup";
const USAGE_KEYS = ["translationHistory", "sidepanel_chat_sessions", "jargon_vault_items"];
const storageApi = () => (globalThis as any).browser?.storage || (globalThis as any).chrome?.storage;

export function hasOnboardingUsage(stored: Record<string, unknown>): boolean {
  return ["translationHistory", "jargon_vault_items"].some(key =>
    Array.isArray(stored[key]) && stored[key].length > 0
  ) || (Array.isArray(stored.sidepanel_chat_sessions) && stored.sidepanel_chat_sessions.some(
    session => Array.isArray(session?.messages) && session.messages.length > 0
  ));
}

/** Missing storage hides tips rather than briefly showing them to existing users. */
export async function canShowOnboarding(step: OnboardingStep): Promise<boolean> {
  try {
    const local = storageApi()?.local;
    if (!local) return false;
    const stored = await local.get([...Object.values(ONBOARDING_KEYS), ...USAGE_KEYS]);
    if (hasOnboardingUsage(stored)) {
      await local.set({ [ONBOARDING_KEYS.completed]: true });
      return false;
    }
    return stored[ONBOARDING_KEYS.completed] !== true && stored[ONBOARDING_KEYS[step]] !== true;
  } catch {
    return false;
  }
}

export async function markOnboardingSeen(step: OnboardingStep): Promise<void> {
  await storageApi()?.local.set({ [ONBOARDING_KEYS[step]]: true });
}

export async function dismissOnboarding(): Promise<void> {
  await storageApi()?.local.set({ [ONBOARDING_KEYS.completed]: true });
}

/** Empty auto-created sessions do not count as use; completion survives deleting history. */
export function watchOnboardingCompletion(onCompleted: () => void): () => void {
  const storage = storageApi();
  const listener = (changes: Record<string, { newValue?: unknown }>, area: string) => {
    if (area !== "local") return;
    const next = Object.fromEntries(Object.entries(changes).map(([key, value]) => [key, value.newValue]));
    if (next[ONBOARDING_KEYS.completed] === true || hasOnboardingUsage(next)) {
      onCompleted();
      if (next[ONBOARDING_KEYS.completed] !== true) void dismissOnboarding().catch(() => {});
    }
  };
  storage?.onChanged?.addListener(listener);
  return () => storage?.onChanged?.removeListener(listener);
}
