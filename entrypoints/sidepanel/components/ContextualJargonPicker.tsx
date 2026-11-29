import { useEffect, useState } from "react";
import { readJargonRecommendationSource } from "@/entrypoints/shared/jargonStorage";
import { matchContextualJargon, type JargonReference } from "@/entrypoints/shared/contextualJargon";

export default function ContextualJargonPicker({
  text, url, onSend,
}: {
  text: string;
  url?: string;
  onSend: (references: JargonReference[]) => boolean;
}) {
  const [matches, setMatches] = useState<JargonReference[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  useEffect(() => {
    let active = true;
    const timer = setTimeout(() => {
      void readJargonRecommendationSource().then((items) => {
        if (active) setMatches(matchContextualJargon(items, text, url));
      }).catch(() => {});
    }, 180);
    return () => { active = false; clearTimeout(timer); };
  }, [text, url]);

  if (!matches.length) return null;
  const references = matches.filter((match) => selected.includes(match.id));
  return (
    <details className="contextual-jargon-picker" style={{ margin: "4px 8px" }}>
      <summary>找到 {matches.length} 条生词本释义</summary>
      <small>普通发送不附带词条。仅在本次发送勾选的释义或片段给已配置的 AI 服务。</small>
      {matches.map((match) => (
        <label key={match.id} style={{display: "block", overflowWrap: "anywhere"}}>
          <input type="checkbox" checked={selected.includes(match.id)} onChange={(event) => {
            const checked = event.target.checked;
            setSelected((current) => checked
              ? [...current, match.id] : current.filter((id) => id !== match.id));
          }} />
          {match.term}：{match.explanation}
        </label>
      ))}
      <button type="button" disabled={!references.length} onClick={() => {
        if (onSend(references)) setSelected([]);
      }}>带入选中释义并发送</button>
    </details>
  );
}
