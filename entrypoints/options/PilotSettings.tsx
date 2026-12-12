import { useEffect, useState } from "react";

const ENABLED = "pilot_bridge_enabled";
const STATUS = "pilot_bridge_status";
const PREFS = "bp_preferences_v1";
const defaults = { autoVision: false, approval: false, maxSteps: 25 };

export function PilotSettings() {
  const [enabled, setEnabled] = useState(true);
  const [status, setStatus] = useState("未连接");
  const [prefs, setPrefs] = useState(defaults);

  useEffect(() => {
    const refresh = async () => {
      const [local, session] = await Promise.all([
        browser.storage.local.get<{ [ENABLED]?: boolean; [PREFS]?: typeof defaults }>([ENABLED, PREFS]),
        browser.storage.session.get<{ [STATUS]?: string }>(STATUS),
      ]);
      setEnabled(local[ENABLED] !== false);
      setPrefs({ ...defaults, ...local[PREFS] });
      setStatus(session[STATUS] ?? "未连接");
    };
    const onChange = (changes: Record<string, unknown>, area: string) => {
      if ((area === "local" && (ENABLED in changes || PREFS in changes)) ||
          (area === "session" && STATUS in changes)) void refresh();
    };
    browser.storage.onChanged.addListener(onChange);
    void refresh();
    return () => browser.storage.onChanged.removeListener(onChange);
  }, []);

  function toggle(key: "bridge" | "approval" | "autoVision", label: string) {
    const id = "pilot-" + key;
    return (
      <div className="setting-item">
        <label htmlFor={id}>
          {label}
          {key === "bridge" && <span role="status"> · {enabled ? status : "已关闭"}</span>}
        </label>
        <div className="switch-container">
          <input type="checkbox" id={id} className="switch-input"
            checked={key === "bridge" ? enabled : prefs[key]}
            onChange={event => {
              const checked = event.target.checked;
              if (key === "bridge") {
                void browser.storage.local.set({ [ENABLED]: checked });
              } else {
                void browser.storage.local.set({ [PREFS]: { ...prefs, [key]: checked } });
              }
            }}
          />
          <label htmlFor={id} className="switch-label" />
        </div>
      </div>
    );
  }

  return (
    <section className="settings-section" data-category="interaction">
      <div className="section-header"><h2>操作浏览器</h2></div>
      {toggle("bridge", "本机命令行连接")}
      {toggle("approval", "高风险操作先确认")}
      {toggle("autoVision", "自动截图")}
    </section>
  );
}
