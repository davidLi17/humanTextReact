import { DEFAULT_SELECTION_PRESETS, type SelectionPreset } from "../shared/selectionPresets";

export default function SelectionPresetsControl({ presets, onChange }: {
  presets: SelectionPreset[];
  onChange: (presets: SelectionPreset[]) => void;
}) {
  const update = (index: number, patch: Partial<SelectionPreset>) =>
    onChange(presets.map((item, position) => position === index ? { ...item, ...patch } : item));
  const move = (index: number, offset: number) => {
    const next = [...presets];
    [next[index], next[index + offset]] = [next[index + offset], next[index]];
    onChange(next);
  };
  return (
    <div className="setting-item selection-presets-control">
      <h3>划词预设提示词</h3>
      <p className="setting-hint">划词后点一下就能在浮窗出结果。前两个有效预设直接显示，其余放进「更多」。名称和提示词填完整后即可使用，修改会自动保存。</p>
      {presets.map((preset, index) => (
        <fieldset key={preset.id}>
          <legend>预设 {index + 1}</legend>
          <label htmlFor={`selection-preset-name-${preset.id}`}>按钮名称 {index + 1}</label>
          <input id={`selection-preset-name-${preset.id}`} value={preset.name} maxLength={40}
            onChange={event => update(index, { name: event.target.value })} />
          <label htmlFor={`selection-preset-prompt-${preset.id}`}>提示词 {index + 1}</label>
          <textarea id={`selection-preset-prompt-${preset.id}`} value={preset.prompt} rows={3}
            onChange={event => update(index, { prompt: event.target.value })} />
          <div className="selection-preset-actions">
            <button type="button" className="shortcut-btn" aria-label={`上移预设 ${index + 1}`} disabled={index === 0} onClick={() => move(index, -1)}>上移</button>
            <button type="button" className="shortcut-btn" aria-label={`下移预设 ${index + 1}`} disabled={index === presets.length - 1} onClick={() => move(index, 1)}>下移</button>
            <button type="button" className="shortcut-btn" aria-label={`删除预设 ${index + 1}`} onClick={() => onChange(presets.filter((_, position) => position !== index))}>删除</button>
          </div>
        </fieldset>
      ))}
      <div className="selection-preset-actions">
        <button type="button" className="shortcut-btn" onClick={() => onChange([...presets, {
          id: crypto.randomUUID(), name: "新预设", prompt: "请用通俗中文解释用户选中的内容，并给出一个具体例子。",
        }])}>添加预设</button>
        <button type="button" className="shortcut-btn" onClick={() => onChange(DEFAULT_SELECTION_PRESETS.map(item => ({ ...item })))}>恢复默认预设</button>
      </div>
    </div>
  );
}
