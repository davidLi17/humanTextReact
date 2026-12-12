import type * as Panel from "../../features/pilot/sidepanel/entry";

export const pilotEnabled = false;

function noop() {}

export const usePilot: typeof Panel.usePilot = (_onDisabled, onStop) => {
  return {
    enabled: false, saving: false, isEnabled: () => false,
    traces: {}, toggle: async () => {}, watch: noop, finish: noop, approve: noop, forget: noop, onStop,
  };
};

export function PilotToggle(_props: Parameters<typeof Panel.PilotToggle>[0]) {
  return null;
}

export function PilotTrace(_props: Parameters<typeof Panel.PilotTrace>[0]) {
  return null;
}
