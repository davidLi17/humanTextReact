import { Browser } from '@icon-park/react';
import type { Pilot } from './usePilot';

export function PilotToggle({ pilot }: { pilot: Pilot }) {
  return (
    <button
      type="button"
      className="pilot-toggle sidepanel-web-check-toggle"
      aria-pressed={pilot.enabled === true}
      disabled={pilot.enabled === undefined || pilot.saving}
      onClick={pilot.toggle}
    >
      <Browser size="14" aria-hidden="true" />
      <span>操作浏览器</span>
    </button>
  );
}
