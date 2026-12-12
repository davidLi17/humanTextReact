import React, { useState } from "react";
import { useDebounceFn } from "ahooks";
import { Computer, DatabaseNetwork, FileText, People, Server, SettingTwo } from "@icon-park/react";
import type { componentSchemas } from "@/entrypoints/shared/genui/catalog";
import { formatNumber, plotFormula, plotValue, type Plot } from "@/entrypoints/shared/genui/plot";
import { useElementViewState } from "../useGenUiState";

type Flow = typeof componentSchemas.FlowDiagram._output;
const icons = { device: Computer, store: DatabaseNetwork, server: Server, person: People, file: FileText, process: SettingTwo };

export function FlowDiagram({ elementId, nodes, routes }: Flow & { elementId: string }) {
  const [state, update] = useElementViewState(elementId);
  const index = state.route ?? 0;
  const route = routes[index] ?? routes[0];
  const active = new Set(route.links.flatMap(link => [link.from, link.to]));
  const position = (id: string) => (nodes.findIndex(node => node.id === id) + .5) * 100 / nodes.length;
  return <div className="diagram-flow">
    {routes.length > 1 && <div className="diagram-choices" role="group" aria-label="对比路径">
      {routes.map((item, i) => <button type="button" key={item.label} aria-pressed={i === index}
        onClick={() => update({ route: i })}>{item.label}</button>)}
    </div>}
    {routes.length === 1 && <strong>{route.label}</strong>}
    <div className="diagram-lanes">
      <div className="diagram-nodes">
        {nodes.map(node => {
          const Icon = icons[node.icon ?? "process"];
          return <div key={node.id} data-active={active.has(node.id)}>
            <Icon size="19" theme="outline" />{node.label}
          </div>;
        })}
      </div>
      <div className="diagram-links">
        {nodes.map(node => <i key={node.id} style={{ left: position(node.id) + "%" }} />)}
        {route.links.map(({ from, to, label }, i) => {
          const a = position(from), b = position(to);
          return <div key={i} className="diagram-link" data-direction={a < b ? "right" : "left"}
            role="img" aria-label={`${nodes.find(n => n.id === from)!.label} → ${nodes.find(n => n.id === to)!.label} · ${label}`}>
            <span style={{ marginLeft: `clamp(0%, ${(a + b) / 2 - 25}%, 50%)` }}>{label}</span>
            <div className="diagram-arrow" style={{ left: Math.min(a,b) + "%", width: Math.abs(b-a) + "%" }} />
          </div>;
        })}
      </div>
    </div>
    {route.note && <p className="diagram-note" aria-live="polite">{route.note}</p>}
  </div>;
}

function Measure({ output, x, min, max }: { output: Plot["outputs"][number]; x: number; min: number; max: number }) {
  const first = plotValue(output, min), last = plotValue(output, max);
  const low = Math.min(0, first, last), high = Math.max(0, first, last);
  const value = plotValue(output, x);
  const width = Math.abs(value) / (high - low) * 100;
  const start = (Math.min(0, value) - low) / (high - low) * 100;
  return <div className="diagram-measure">
    <div className="diagram-reading">
      <span>{output.label}</span>
      <strong>{formatNumber(value)} <small>{output.unit}</small></strong>
    </div>
    <div className="diagram-track" role="meter" aria-label={output.label}
      aria-valuenow={value} aria-valuemin={low} aria-valuemax={high}
      aria-valuetext={`${formatNumber(value)} ${output.unit}`}>
      <div style={{ width: width + "%", left: start + "%" }} />
    </div>
    <div className="diagram-axis"><span>{formatNumber(low)}</span><span>{formatNumber(high)} {output.unit}</span></div>
    <div className="diagram-formula">{plotFormula(output, x)} = {formatNumber(value)} {output.unit}</div>
  </div>;
}

export function VariablePlot({ elementId, label, unit, min, max, initial, step, outputs }: Plot & { elementId: string }) {
  const [state, update] = useElementViewState(elementId);
  const [value, setValue] = useState(state.value ?? initial);
  // Drag locally at pointer speed. Save one settled value to the session.
  const save = useDebounceFn((value: number) => update({ value }), { wait: 180 });
  return <div className="diagram-plot">
    {outputs.map((output, i) => <Measure key={i} output={output} x={value} min={min} max={max} />)}
    <label className="diagram-slider">
      <span className="diagram-reading">{label}<b>{value} {unit}</b></span>
      <input type="range" min={min} max={max} step={step} value={value} aria-label={label}
        aria-valuetext={`${value} ${unit}`}
        onChange={event => {
          const next = Number(event.currentTarget.value);
          setValue(next);
          save.run(next);
        }}
        onPointerUp={save.flush} onKeyUp={save.flush} onBlur={save.flush} />
      <span className="diagram-axis"><span>{min}</span><span>{max} {unit}</span></span>
    </label>
  </div>;
}
