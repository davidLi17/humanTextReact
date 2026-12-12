/**
 * CSP-safe in-page visual feedback overlay using Shadow DOM + Constructable CSSStyleSheet
 * (adoptedStyleSheets bypasses strict style-src CSP policies, directly learning from Kimi v2.0.41).
 */

import { sendCDP } from './debugger';

const OVERLAY_CSS = `
:host {
  all: initial;
  position: fixed;
  inset: 0;
  z-index: 2147483647;
  pointer-events: none;
}
.bp-frame {
  position: fixed;
  inset: 0;
  border: 3px solid rgba(37, 99, 235, 0.72);
  box-shadow: inset 0 0 18px rgba(37, 99, 235, 0.25);
  border-radius: 4px;
  pointer-events: none;
  opacity: 0;
  transition: opacity 220ms ease;
}
.bp-frame[data-active="true"] {
  opacity: 1;
}
.bp-badge {
  position: fixed;
  top: 10px;
  right: 12px;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 5px 11px;
  border-radius: 999px;
  background: rgba(15, 23, 42, 0.9);
  color: #f8fafc;
  font: 500 12px/1.2 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  box-shadow: 0 4px 14px rgba(0, 0, 0, 0.28);
  opacity: 0;
  transform: translateY(-6px);
  transition: opacity 200ms ease, transform 200ms ease;
}
.bp-badge[data-active="true"] {
  opacity: 1;
  transform: translateY(0);
}
.bp-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: #38bdf8;
  box-shadow: 0 0 8px #38bdf8;
  animation: bp-pulse 1.2s ease-in-out infinite;
}
.bp-box {
  position: fixed;
  border: 2px solid #2563eb;
  background: rgba(37, 99, 235, 0.12);
  border-radius: 5px;
  box-shadow: 0 0 0 2px rgba(255, 255, 255, 0.75);
  pointer-events: none;
  opacity: 0;
  transition: all 180ms cubic-bezier(0.22, 1, 0.36, 1);
}
.bp-box[data-visible="true"] {
  opacity: 1;
}
.bp-pointer {
  position: fixed;
  left: 0;
  top: 0;
  width: 22px;
  height: 22px;
  margin-left: -3px;
  margin-top: -2px;
  opacity: 0;
  transition: transform 220ms cubic-bezier(0.22, 1, 0.36, 1), opacity 180ms ease;
  filter: drop-shadow(0 2px 6px rgba(15, 23, 42, 0.4));
}
.bp-pointer[data-visible="true"] {
  opacity: 1;
}
.bp-ripple {
  position: fixed;
  width: 14px;
  height: 14px;
  margin-left: -7px;
  margin-top: -7px;
  border-radius: 50%;
  border: 2.5px solid #2563eb;
  background: rgba(56, 189, 248, 0.25);
  animation: bp-ripple-out 650ms ease-out forwards;
}
@keyframes bp-pulse {
  0%, 100% { opacity: 1; transform: scale(1); }
  50% { opacity: 0.45; transform: scale(0.75); }
}
@keyframes bp-ripple-out {
  0% { opacity: 0.95; transform: scale(0.5); }
  100% { opacity: 0; transform: scale(3.2); }
}
`;

const OVERLAY_HTML = `
<div class="bp-root">
  <div class="bp-frame" data-active="false"></div>
  <div class="bp-badge" data-active="false"><span class="bp-dot"></span><span class="bp-badge-text">BrowserPilot 运行中</span></div>
  <div class="bp-box" data-visible="false"></div>
  <div class="bp-effects"></div>
  <div class="bp-pointer" data-visible="false">
    <svg viewBox="0 0 24 24" width="22" height="22" fill="none">
      <path d="M4 3L19.5 11.2L12.6 13.4L9.8 20.5L4 3Z" fill="#2563EB" stroke="#FFFFFF" stroke-width="1.8" stroke-linejoin="round"/>
    </svg>
  </div>
</div>
`;

function ensureOverlayScript(): string {
  return `
  if (!window.__bpVisuals || !window.__bpVisuals.host?.isConnected) {
    document.querySelectorAll('[data-bp-visual-host]').forEach((el) => el.remove());
    const host = document.createElement('div');
    host.setAttribute('data-bp-visual-host', '1');
    const shadow = host.attachShadow({ mode: 'open' });
    try {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(${JSON.stringify(OVERLAY_CSS)});
      shadow.adoptedStyleSheets = [sheet];
    } catch {
      const style = document.createElement('style');
      style.textContent = ${JSON.stringify(OVERLAY_CSS)};
      shadow.appendChild(style);
    }
    const wrap = document.createElement('div');
    wrap.innerHTML = ${JSON.stringify(OVERLAY_HTML)};
    shadow.appendChild(wrap.firstElementChild);
    document.documentElement.appendChild(host);
    window.__bpVisuals = {
      host,
      frame: shadow.querySelector('.bp-frame'),
      badge: shadow.querySelector('.bp-badge'),
      badgeText: shadow.querySelector('.bp-badge-text'),
      box: shadow.querySelector('.bp-box'),
      pointer: shadow.querySelector('.bp-pointer'),
      effects: shadow.querySelector('.bp-effects'),
      boxTimer: null,
      pointerTimer: null,
    };
  }
  `;
}

export async function setActiveTabVisual(tabId: number, active: boolean, statusText?: string): Promise<void> {
  try {
    if (!active) {
      await sendCDP(
        tabId,
        'Runtime.evaluate',
        {
          expression: `(() => {
            const v = window.__bpVisuals;
            if (!v) return;
            if (v.boxTimer) clearTimeout(v.boxTimer);
            if (v.pointerTimer) clearTimeout(v.pointerTimer);
            v.host?.remove();
            delete window.__bpVisuals;
          })()`,
          returnByValue: true,
        },
        { timeoutMs: 2500 },
      );
      return;
    }

    await sendCDP(
      tabId,
      'Runtime.evaluate',
      {
        expression: `(() => {
          ${ensureOverlayScript()}
          const v = window.__bpVisuals;
          v.frame.dataset.active = 'true';
          v.badge.dataset.active = 'true';
          if (${JSON.stringify(statusText ?? '')}) {
            v.badgeText.textContent = ${JSON.stringify(statusText ?? '')};
          }
        })()`,
        returnByValue: true,
      },
      { timeoutMs: 2500 },
    );
  } catch {
    // Visual feedback is best-effort and must never fail an action
  }
}

export async function showActionVisual(
  tabId: number,
  x: number,
  y: number,
  rect?: { left: number; top: number; width: number; height: number },
  statusText?: string,
  ripple = true,
): Promise<void> {
  try {
    await sendCDP(
      tabId,
      'Runtime.evaluate',
      {
        expression: `(() => {
          ${ensureOverlayScript()}
          const v = window.__bpVisuals;
          v.frame.dataset.active = 'true';
          v.badge.dataset.active = 'true';
          if (${JSON.stringify(statusText ?? '')}) {
            v.badgeText.textContent = ${JSON.stringify(statusText ?? '')};
          }
          const cx = Math.max(2, Math.min(window.innerWidth - 2, ${JSON.stringify(x)}));
          const cy = Math.max(2, Math.min(window.innerHeight - 2, ${JSON.stringify(y)}));
          v.pointer.style.transform = 'translate3d(' + cx + 'px,' + cy + 'px,0)';
          v.pointer.dataset.visible = 'true';
          if (v.pointerTimer) clearTimeout(v.pointerTimer);
          v.pointerTimer = setTimeout(() => { v.pointer.dataset.visible = 'false'; }, 2400);

          const r = ${JSON.stringify(rect ?? null)};
          if (r && r.width > 0 && r.height > 0) {
            v.box.style.left = Math.max(0, r.left - 2) + 'px';
            v.box.style.top = Math.max(0, r.top - 2) + 'px';
            v.box.style.width = (r.width + 4) + 'px';
            v.box.style.height = (r.height + 4) + 'px';
            v.box.dataset.visible = 'true';
            if (v.boxTimer) clearTimeout(v.boxTimer);
            v.boxTimer = setTimeout(() => { v.box.dataset.visible = 'false'; }, 1600);
          }

          if (${JSON.stringify(ripple)}) {
            const rip = document.createElement('div');
            rip.className = 'bp-ripple';
            rip.style.left = cx + 'px';
            rip.style.top = cy + 'px';
            v.effects.appendChild(rip);
            setTimeout(() => rip.remove(), 700);
          }
        })()`,
        returnByValue: true,
      },
      { timeoutMs: 2500 },
    );
  } catch {
    // Best-effort only
  }
}
