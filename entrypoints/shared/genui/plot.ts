import type { componentSchemas } from './catalog';

export type Plot = typeof componentSchemas.VariablePlot._output;
type Output = Plot['outputs'][number];

export function plotValue({ operation, factor, offset = 0 }: Output, x: number) {
  switch (operation) {
    case 'divide': return factor / x + offset;
    case 'multiply': return factor * x + offset;
    case 'subtract': return factor - x + offset;
    case 'add': return factor + x + offset;
  }
}

export function formatNumber(value: number) {
  return String(Number(value.toPrecision(6)));
}

export function plotFormula({ operation, factor, offset = 0 }: Output, x: number) {
  const symbol = { multiply: '×', divide: '÷', subtract: '−', add: '+' }[operation];
  return [factor, symbol, x < 0 ? `(${x})` : x, ...(offset ? [offset < 0 ? '−' : '+', Math.abs(offset)] : [])].join(' ');
}
