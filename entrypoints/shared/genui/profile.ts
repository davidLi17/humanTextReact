import { plotValue } from "./plot";
import { componentSchemas, idSchema, presentationIdSchema } from './catalog';
import type { ExplanationElement, ExplanationSpec, GenUiAttachment, GenUiRequestIntent } from './types';

export const MAX_GENUI_BYTES = 65_536;
export const MAX_GENUI_STORAGE_BYTES = 1_048_576;
const unsafeKeys = new Set(['__proto__', 'prototype', 'constructor']);
function fail(reason?: string): never { throw new Error(reason ? `GenUI: ${reason}` : 'Invalid explanation UI data'); }
export function assertSafeJson(value: unknown): void {
  const seen = new Set<object>();
  let nodes = 0;
  function visit(item: unknown, depth: number) {
    if (++nodes > 20_000 || depth > 24) fail();
    if (item === null || typeof item === 'string' || typeof item === 'boolean') return;
    if (typeof item === 'number' && Number.isFinite(item)) return;
    if (typeof item !== 'object' || !item || seen.has(item)) fail();
    const proto = Object.getPrototypeOf(item);
    if (Array.isArray(item) ? proto !== Array.prototype : proto !== Object.prototype && proto !== null) fail();
    seen.add(item);
    for (const key of Reflect.ownKeys(item)) {
      if (typeof key !== 'string' || unsafeKeys.has(key)) fail();
      const descriptor = Object.getOwnPropertyDescriptor(item, key)!;
      if (!('value' in descriptor)) fail();
      if (Array.isArray(item) && key === 'length') continue;
      visit(descriptor.value, depth + 1);
    }
    seen.delete(item);
  }
  visit(value, 0);
}
export function jsonByteLength(value: unknown): number { return new TextEncoder().encode(JSON.stringify(value)).length; }
function object(value: unknown, keys: string[]): Record<string, any> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail();
  if (Object.keys(value).some(key => !keys.includes(key))) fail();
  return value as Record<string, any>;
}
function id(value: unknown): string { return idSchema.parse(value); }
function unique(values: string[]) { if (new Set(values).size !== values.length) fail(); }

/** Model formatting is not a trust boundary: project onto known data fields. */
export function normalizeGeneratedProps(type: string, value: unknown, defaults = true): unknown {
  const schema = componentSchemas[type as keyof typeof componentSchemas];
  if (!schema) return value;
  const input = value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
  const props = Object.fromEntries(Object.keys(schema.shape).filter(key => input[key] !== undefined && input[key] !== null).map(key => [key, input[key]]));
  const project = (item: any, keys: string[]) => item && typeof item === 'object' && !Array.isArray(item)
    ? Object.fromEntries(keys.filter(key => item[key] !== undefined).map(key => [key, item[key]])) : item;
  const fields: Record<string, [string, string[]]> = {
    TreeInspector: ['nodes', ['id', 'label', 'parentId', 'description']],
    ConceptTabs: ['tabs', ['id', 'label', 'content']],
    StepViewer: ['steps', ['id', 'title', 'description']],
    CompareTable: ['columns', ['id', 'label']],
    Chart: ['series', ['name', 'values']],
  };
  const field = fields[type];
  const items = field ? props[field[0]] : undefined;
  if (field && Array.isArray(items)) props[field[0]] = items.map((item: any) => {
    const clean = project(item, field[1]);
    if (clean && typeof clean === 'object') {
      if (defaults && type === 'TreeInspector' && clean.parentId === undefined) clean.parentId = null;
      if (defaults && type === 'StepViewer' && clean.description == null) clean.description = '';
      if (type === 'TreeInspector' && clean.description === null) delete clean.description;
    }
    return clean;
  });
  if (type === 'CompareTable' && Array.isArray(props.rows)) props.rows = props.rows.map(item => project(item, ['id', 'cells']));
  return props;
}

/** Keep usable items; presentation mistakes must not invalidate sibling content. */
function recoverGeneratedProps(type: string, value: unknown, defaults: boolean): unknown {
  const props = normalizeGeneratedProps(type, value, defaults) as Record<string, any>;
  if (!props || typeof props !== 'object') return props;
  const fields = { TreeInspector: 'nodes', ConceptTabs: 'tabs', StepViewer: 'steps', CompareTable: 'columns' } as const;
  const field = fields[type as keyof typeof fields];
  if (field && Array.isArray(props[field])) {
    const schema = (componentSchemas as any)[type].shape[field].element;
    const seen = new Set<string>();
    props[field] = props[field].filter((item: unknown) => {
      const parsed = schema.safeParse(item);
      if (!parsed.success || seen.has(parsed.data.id)) return false;
      seen.add(parsed.data.id);
      return true;
    });
  }
  if (type === 'TreeInspector' && Array.isArray(props.nodes)) {
    // Keep the first rooted, connected tree, skipping orphaned/cyclic branches.
    const root = props.nodes.find((node: any) => node.parentId === null);
    const connected = new Set<string>(root ? [root.id] : []);
    for (let i = 0; i < props.nodes.length; i++) {
      for (const node of props.nodes) if (connected.has(node.parentId)) connected.add(node.id);
    }
    props.nodes = props.nodes.filter((node: any) => connected.has(node.id));
  }
  if (type === 'CompareTable' && Array.isArray(props.columns) && Array.isArray(props.rows)) {
    const seen = new Set<string>();
    props.rows = props.rows.flatMap((row: any) => {
      if (!row || !presentationIdSchema.safeParse(row.id).success || seen.has(row.id)) return [];
      seen.add(row.id);
      const cells = Object.fromEntries(props.columns.map((column: any) =>
        [column.id, typeof row.cells?.[column.id] === 'string' ? row.cells[column.id] : '']));
      const parsed = componentSchemas.CompareTable.shape.rows.element.safeParse({ id: row.id, cells });
      return parsed.success ? [parsed.data] : [];
    });
  }
  if (type === 'Chart' && Array.isArray(props.categories) && Array.isArray(props.series)) {
    const series = props.series.filter((entry: any) => entry && typeof entry.name === 'string' && Array.isArray(entry.values) && entry.values.length);
    const selected = props.type === 'pie' ? series.slice(0, 1) : series;
    // Preserve supplied category/value pairs only; never pad or invent numeric data.
    const indices = props.categories.flatMap((category: unknown, index: number) =>
      componentSchemas.Chart.shape.categories.element.safeParse(category).success && selected.length &&
      selected.every((entry: any) => componentSchemas.Chart.shape.series.element.shape.values.element.safeParse(entry.values[index]).success &&
        (props.type !== 'pie' || entry.values[index] >= 0)) ? [index] : []);
    props.categories = indices.map((index: number) => props.categories[index]);
    props.series = selected.map((entry: any) => ({ name: entry.name, values: indices.map((index: number) => entry.values[index]) }));
  }
  return props;
}

/** Normalize generated presentation data before applying the data-only boundary. */
export function recoverGeneratedExplanationSpec(value: unknown, defaults = true): { spec: ExplanationSpec; warnings: string[] } {
  assertSafeJson(value);
  if (jsonByteLength(value) > MAX_GENUI_BYTES) fail();
  const raw = value as Record<string, any>;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail();
  const source = object(raw.elements, Object.keys(raw.elements || {}));
  const entries = Object.entries(source);
  if (!entries.length || entries.length > 100) fail();
  const warnings = new Set<string>();
  const candidates: Record<string, ExplanationElement> = {};
  const names = new Map(entries.map(([key], index) => [key, idSchema.safeParse(key).success ? key : `generated-${index}`]));
  // Reserve generated names without colliding with a model's existing valid IDs.
  for (const [key, name] of names) if (key !== name) {
    let next = name;
    while (entries.some(([existing]) => existing === next) || [...names].some(([other, mapped]) => other !== key && mapped === next)) next += '-';
    names.set(key, next);
  }
  for (const [key, entry] of entries) {
    try {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) fail();
      const element = entry as Record<string, any>;
      const name = names.get(key)!;
      const standalone = validateExplanationSpec({ root: name, elements: { [name]: {
        type: element.type, props: recoverGeneratedProps(element.type, element.props, defaults), children: [],
      } } });
      const children = element.type === 'Card' && Array.isArray(element.children)
        ? element.children.filter((child: unknown): child is string => typeof child === 'string').map((child: string) => names.get(child) || child) : [];
      candidates[name] = { ...standalone.elements[name], children } as ExplanationElement;
    } catch (error) {
      warnings.add(error instanceof Error && error.message.startsWith('GenUI: ') ? error.message.slice(7) : '部分组件字段不符合格式要求');
    }
  }
  const elements: Record<string, ExplanationElement> = {};
  const visited = new Set<string>();
  function visit(key: string, depth: number): boolean {
    if (!Object.hasOwn(candidates, key) || visited.has(key) || depth > 8) { warnings.add('部分缺失、重复或过深的组件引用已省略'); return false; }
    visited.add(key);
    const element = candidates[key];
    const children = element.children.filter(child => visit(child, depth + 1));
    elements[key] = { ...element, children } as ExplanationElement;
    return true;
  }
  let root = typeof raw.root === 'string' ? names.get(raw.root) : undefined;
  if (!root || !candidates[root]) root = Object.keys(candidates).find(key => candidates[key].type === 'Card');
  if (root) visit(root, 1);
  const remaining = Object.keys(candidates).filter(key => !visited.has(key));
  if (remaining.length || !root) {
    if (!root || candidates[root].type !== 'Card') {
      let wrapper = 'generated-root';
      while (Object.hasOwn(candidates, wrapper)) wrapper += '-';
      if (Object.keys(candidates).length >= 100) fail();
      elements[wrapper] = { type: 'Card', props: {}, children: root ? [root] : [] };
      root = wrapper;
    }
    for (const key of remaining) if (!visited.has(key) && visit(key, 2)) elements[root].children.push(key);
    warnings.add('已保留可独立显示的组件并整理层级');
  }
  // A title alone is not a usable substitute for the omitted answer/chart.
  if (!root || (warnings.size > 0 && !Object.values(elements).some(element => element.type !== 'Card'))) fail([...warnings][0] || '没有可显示的交互组件');
  return { spec: validateExplanationSpec({ root, elements }), warnings: [...warnings] };
}

export function validateExplanationSpec(value: unknown): ExplanationSpec {
  assertSafeJson(value);
  if (jsonByteLength(value) > MAX_GENUI_BYTES) fail();
  const raw = object(value, ['root', 'elements']);
  const root = id(raw.root);
  const source = object(raw.elements, Object.keys(raw.elements || {}));
  const entries = Object.entries(source);
  if (entries.length < 1 || entries.length > 100) fail();
  const elements: Record<string, ExplanationElement> = {};
  for (const [key, entry] of entries) {
    id(key);
    const element = object(entry, ['type', 'props', 'children']);
    if (typeof element.type !== 'string' || !Object.hasOwn(componentSchemas, element.type)) fail();
    const type = element.type as keyof typeof componentSchemas;
    const props = componentSchemas[type].parse(element.props);
    // json-render leaves may omit children; preview already treats omission as an empty list.
    const rawChildren = element.children === undefined ? [] : element.children;
    if (!Array.isArray(rawChildren) || rawChildren.length > 100) fail('组件 children 必须是数组且最多包含100项');
    const children = rawChildren.map(id);
    unique(children);
    if (type !== 'Card' && children.length) fail('只有 Card 组件可以包含子元素');
    if (type === 'TreeInspector') {
      const nodes = (props as typeof componentSchemas.TreeInspector._output).nodes;
      unique(nodes.map(node => node.id));
      if (nodes.filter(node => node.parentId === null).length !== 1) fail();
      const parents = new Map(nodes.map(node => [node.id, node.parentId]));
      for (const node of nodes) {
        const visited = new Set<string>();
        let current: string | null = node.id;
        while (current !== null) {
          if (!parents.has(current) || visited.has(current) || visited.size >= 100) fail();
          visited.add(current);
          current = parents.get(current)!;
        }
      }
    }
    if (type === 'ConceptTabs') unique((props as typeof componentSchemas.ConceptTabs._output).tabs.map(tab => tab.id));
    if (type === 'StepViewer') unique((props as typeof componentSchemas.StepViewer._output).steps.map(step => step.id));
    if (type === 'CompareTable') {
      const table = props as typeof componentSchemas.CompareTable._output;
      unique(table.columns.map(column => column.id)); unique(table.rows.map(row => row.id));
      const keys = table.columns.map(column => column.id);
      for (const row of table.rows) {
        if (Object.keys(row.cells).length !== keys.length || keys.some(key => !Object.hasOwn(row.cells, key))) fail();
      }
    }
    if (type === 'FlowDiagram') {
      const { nodes, routes } = props as typeof componentSchemas.FlowDiagram._output;
      const ids = nodes.map(node => node.id);
      unique(ids);
      unique(routes.map(route => route.label));
      for (const route of routes) for (const link of route.links) {
        if (link.from === link.to || !ids.includes(link.from) || !ids.includes(link.to)) fail('路径节点无效');
      }
    }
    if (type === 'VariablePlot') {
      const plot = props as typeof componentSchemas.VariablePlot._output;
      const { min, max, step, initial, outputs } = plot;
      if (max <= min || step > max - min || (max - min) / step > 10000 ||
          !validPlotValue(plot, initial) || !validPlotValue(plot, max)) fail('变量范围或步长无效');
      for (const output of outputs) {
        const { operation, factor } = output;
        const a = plotValue(output, min), b = plotValue(output, max);
        if (a === b || !Number.isFinite(Math.abs(a) + Math.abs(b))) fail('数值范围无效');
        if (operation === 'divide' && min <= 0 && max >= 0) fail('除数不能为零');
        if (['multiply', 'divide'].includes(operation) && !factor) fail('系数不能为零');
      }
    }
    if (type === 'Chart') {
      const chart = props as typeof componentSchemas.Chart._output;
      if (chart.type === 'pie' && chart.series.length !== 1) fail('饼图必须只有一组数值');
      if (chart.series.some(series => series.values.length !== chart.categories.length)) fail('图表分类数量与数值数量不一致');
      if (chart.type === 'pie' && chart.series[0].values.some(value => value < 0)) fail('饼图不能包含负数');
    }
    elements[key] = { type, props, children } as ExplanationElement;
  }
  const visited = new Set<string>();
  function walk(key: string, depth: number) {
    if (depth > 8 || !Object.hasOwn(elements, key) || visited.has(key)) fail('交互元素引用缺失、重复、成环或层级过深');
    visited.add(key);
    elements[key].children.forEach(child => walk(child, depth + 1));
  }
  walk(root, 1);
  if (visited.size !== entries.length) fail('包含未连接到根节点的交互元素');
  return { root, elements };
}

function validPlotValue(plot: typeof componentSchemas.VariablePlot._output, value: unknown): value is number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < plot.min || value > plot.max) return false;
  const index = (value - plot.min) / plot.step;
  return Math.abs(index - Math.round(index)) < 1e-7;
}

export function normalizeGenUiAttachment(value: unknown): GenUiAttachment | undefined {
  try {
    assertSafeJson(value);
    if (jsonByteLength(value) > MAX_GENUI_BYTES) fail();
    const raw = object(value, ['id', 'protocolVersion', 'catalogVersion', 'revision', 'spec', 'sourceMessageIds', 'contextFingerprint', 'fallbackText', 'viewState']);
    if (raw.protocolVersion !== 1 || raw.catalogVersion !== 'explanation-v1' || !Number.isSafeInteger(raw.revision) || raw.revision < 1) fail();
    const spec = validateExplanationSpec(raw.spec);
    if (!Array.isArray(raw.sourceMessageIds) || !raw.sourceMessageIds.length || raw.sourceMessageIds.length > 100) fail();
    const sourceMessageIds = raw.sourceMessageIds.map(id); unique(sourceMessageIds);
    const result: GenUiAttachment = { id: id(raw.id), protocolVersion: 1, catalogVersion: 'explanation-v1', revision: raw.revision, spec, sourceMessageIds, contextFingerprint: id(raw.contextFingerprint) };
    if (raw.fallbackText !== undefined) {
      if (typeof raw.fallbackText !== 'string' || !raw.fallbackText.trim() || raw.fallbackText.length > 16_000) fail();
      result.fallbackText = raw.fallbackText;
    }
    if (raw.viewState !== undefined) {
      const state = object(raw.viewState, Object.keys(spec.elements));
      result.viewState = {};
      for (const [key, input] of Object.entries(state)) {
        const entry = object(input, ['selectedNodeId', 'activeTabId', 'step', 'route', 'value']);
        const element = spec.elements[key];
        const clean: NonNullable<GenUiAttachment['viewState']>[string] = {};
        if (entry.selectedNodeId !== undefined) {
          if (element.type !== 'TreeInspector' || !element.props.nodes.some(node => node.id === entry.selectedNodeId)) fail();
          clean.selectedNodeId = presentationIdSchema.parse(entry.selectedNodeId);
        }
        if (entry.activeTabId !== undefined) {
          if (element.type !== 'ConceptTabs' || !element.props.tabs.some(tab => tab.id === entry.activeTabId)) fail();
          clean.activeTabId = presentationIdSchema.parse(entry.activeTabId);
        }
        if (entry.step !== undefined) {
          if (element.type !== 'StepViewer' || !Number.isInteger(entry.step) || entry.step < 0 || entry.step >= element.props.steps.length) fail();
          clean.step = entry.step;
        }
        if (entry.route !== undefined) {
          if (element.type !== 'FlowDiagram' || !Number.isInteger(entry.route) || !element.props.routes[entry.route]) fail();
          clean.route = entry.route;
        }
        if (entry.value !== undefined) {
          if (element.type !== 'VariablePlot' || !validPlotValue(element.props, entry.value)) fail();
          clean.value = entry.value;
        }
        result.viewState[key] = clean;
      }
    }
    return result;
  } catch { return undefined; }
}

export function normalizeGenUiRequestIntent(value: unknown): GenUiRequestIntent | undefined {
  try {
    assertSafeJson(value);
    const raw = object(value, ['version', 'sourceMessageIds', 'contextFingerprint']);
    if (raw.version !== 1 || !Array.isArray(raw.sourceMessageIds) || !raw.sourceMessageIds.length || raw.sourceMessageIds.length > 100) fail();
    const sourceMessageIds = raw.sourceMessageIds.map(id); unique(sourceMessageIds);
    return { version: 1, sourceMessageIds, contextFingerprint: id(raw.contextFingerprint) };
  } catch { return undefined; }
}

/** Remove invalid UI only, retaining the original readable message and legacy fields. */
export function normalizeGenUiSessions<T extends { messages: any[] }>(sessions: T[]): T[] {
  const candidates: Array<{ message: Record<string, any>; bytes: number; time: number; order: number }> = [];
  const result = sessions.map(session => {
    const ids = new Set(session.messages.filter(message => message && typeof message.id === 'string').map(message => message.id));
    return { ...session, messages: session.messages.map(message => {
      if (!message || typeof message !== 'object') return message;
      // Streaming previews are transient. Only a finalized, validated attachment belongs in history.
      const { genUi: raw, genUiRequest: request, genUiPreview: _preview, genUiPending: _pending, ...rest } = message;
      const intent = message.role === 'user' ? normalizeGenUiRequestIntent(request) : undefined;
      // Restored intent is inert metadata, never permission. Drop dangling source references.
      if (intent && intent.sourceMessageIds.every(sourceId => ids.has(sourceId))) rest.genUiRequest = intent;
      const genUi = message.role === 'assistant' ? normalizeGenUiAttachment(raw) : undefined;
      if (genUi) {
        rest.genUi = genUi;
        candidates.push({ message: rest, bytes: jsonByteLength(genUi), time: Number.isFinite(message.createdAt) ? message.createdAt : 0, order: candidates.length });
      }
      return rest;
    }) };
  });
  let bytes = candidates.reduce((total, item) => total + item.bytes, 0);
  // Oldest first: expend transient navigation state before removing any explanation.
  candidates.sort((a, b) => a.time - b.time || a.order - b.order);
  for (const item of candidates) {
    if (bytes <= MAX_GENUI_STORAGE_BYTES) break;
    if (item.message.genUi.viewState !== undefined) {
      delete item.message.genUi.viewState;
      const next = jsonByteLength(item.message.genUi);
      bytes -= item.bytes - next;
      item.bytes = next;
    }
  }
  for (const item of candidates) {
    if (bytes <= MAX_GENUI_STORAGE_BYTES) break;
    delete item.message.genUi;
    bytes -= item.bytes;
  }
  return result;
}
