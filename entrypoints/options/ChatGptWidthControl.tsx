import { useEffect, useRef, useState } from "react";
import { CHATGPT_WIDTH_KEY, normalizeChatGptWidth } from "../shared/chatGptWidth";

export default function ChatGptWidthControl() {
  const [value, setValue] = useState(100);
  const [ready, setReady] = useState(false);
  const queued = useRef(Promise.resolve());
  const revision = useRef(0);
  const pending = useRef(0);
  const saved = useRef(100);
  const [error, setError] = useState(false);

  useEffect(() => {
    let active = true;
    let changedSinceLoad = false;
    const changed = (changes: Record<string, { newValue?: unknown }>, area: string) => {
      if (!active || area !== "local" || !(CHATGPT_WIDTH_KEY in changes)) return;
      changedSinceLoad = true;
      if (pending.current === 0) {
        saved.current = normalizeChatGptWidth(changes[CHATGPT_WIDTH_KEY].newValue);
        setValue(saved.current);
      }
    };
    browser.storage.onChanged.addListener(changed);
    void browser.storage.local.get(CHATGPT_WIDTH_KEY).then(values => {
      if (!active) return;
      if (!changedSinceLoad) {
        saved.current = normalizeChatGptWidth(values[CHATGPT_WIDTH_KEY]);
        setValue(saved.current);
      }
      setReady(true);
    }).catch(() => { if (active) setError(true); });
    return () => {
      active = false;
      browser.storage.onChanged.removeListener(changed);
    };
  }, []);

  const save = (next: number) => {
    const request = ++revision.current;
    pending.current++;
    setValue(next);
    setError(false);
    queued.current = queued.current.then(async () => {
      try {
        await browser.storage.local.set({ [CHATGPT_WIDTH_KEY]: next });
        saved.current = next;
      } catch {
        if (request === revision.current) {
          setValue(saved.current);
          setError(true);
        }
      } finally {
        pending.current--;
      }
    });
  };

  return (
    <div className="setting-item">
      <label htmlFor="chatGptWidth">ChatGPT 对话宽度</label>
      <div style={{ display: "flex", alignItems: "center", gap: "0.75rem" }}>
        <input id="chatGptWidth" type="range" min={100} max={150} step={5}
          value={value} disabled={!ready}
          onChange={event => void save(Number(event.target.value))}
          style={{ flex: 1, minWidth: 0 }} />
        <output htmlFor="chatGptWidth">{value}%</output>
        <button type="button" disabled={!ready || value === 100}
          onClick={() => void save(100)}>恢复默认</button>
      </div>
      <div className="setting-hint">
        仅调节 ChatGPT 网页的正文和输入区域，立即生效；100% 为网站默认宽度。
      </div>
      {error && <div role="alert">未能保存或读取宽度，请重试。</div>}
    </div>
  );
}
