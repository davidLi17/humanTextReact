export const pilotEnabled = false;

function noop(..._args: unknown[]) {}

export function usePilot(_onDisabled: () => void, onStop: () => void, _showError: (message: string) => void) {
  return {
    enabled: false, saving: false, isEnabled: () => false,
    traces: {}, toggle: noop, watch: noop, finish: noop, stop: noop, approve: noop, forget: noop, onStop,
  };
}

export function PilotToggle(_props: Record<string, unknown>) {
  return null;
}

export function PilotTrace(_props: Record<string, unknown>) {
  return null;
}
