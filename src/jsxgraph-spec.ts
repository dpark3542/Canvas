type XY = [number, number];
type Bounds = [number, number, number, number];
type Formula = (x: number, values: ReadonlyMap<string, number>) => number;
export type GraphElement =
  | { id: string; type: 'point'; at: XY; fixed: boolean }
  | { id: string; type: 'slider'; min: number; max: number; value: number }
  | { id: string; type: 'plot'; formula: Formula; domain?: XY }
  | { id: string; type: 'curve'; fx: Formula; fy: Formula; domain: XY }
  | { id: string; type: 'segment' | 'line' | 'arrow' | 'circle' | 'polygon' | 'midpoint'; refs: string[] }
  | { id: string; type: 'intersection'; refs: string[]; index: number }
  | { id: string; type: 'glider'; refs: string[]; at: XY };
export type GraphStep = { label: string; highlight: string[]; active?: string };
export type GraphSpec = { bounds: Bounds; axes: boolean; elements: GraphElement[]; steps: GraphStep[] };

function invalid(): never { throw new Error('Invalid JSXGraph specification'); }
function object(value: unknown, keys: string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !keys.includes(key))) invalid();
  return value as Record<string, unknown>;
}
function array(value: unknown, limit: number): unknown[] {
  if (!Array.isArray(value) || value.length > limit) invalid();
  return value;
}
function number(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || Math.abs(value) > 1e6) invalid();
  return value;
}
function name(value: unknown): string {
  if (typeof value !== 'string' || !/^[A-Za-z][A-Za-z0-9_]{0,15}$/.test(value)) invalid();
  return value;
}
function flag(value: unknown, fallback = false): boolean {
  if (value === undefined) return fallback;
  if (typeof value !== 'boolean') invalid();
  return value;
}

const functions = new Map<string, (x: number) => number>([
  ['sin', Math.sin], ['cos', Math.cos], ['tan', Math.tan], ['asin', Math.asin], ['acos', Math.acos], ['atan', Math.atan],
  ['sqrt', Math.sqrt], ['abs', Math.abs], ['exp', Math.exp], ['ln', Math.log], ['log', Math.log], ['log10', Math.log10],
  ['floor', Math.floor], ['ceil', Math.ceil],
]);
const constants = new Map([['pi', Math.PI], ['e', Math.E]]);

// Parse arithmetic into functions we own. Never send chat strings to eval,
// JSXGraph's JessieCode engine, element attributes, or HTML.
function compile(value: unknown, variables: Set<string>, parameter: string): Formula {
  if (typeof value !== 'string' || value.length > 192) invalid();
  const tokens = value.match(/(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?|[A-Za-z][A-Za-z0-9_]*|[^\s]/g) ?? [];
  if (tokens.length > 64) invalid();
  let i = 0;
  const take = (token: string) => tokens[i] === token && (++i > 0);
  function atom(): Formula {
    if (take('(')) {
      const result = sum();
      if (!take(')')) invalid();
      return result;
    }
    const token = tokens[i++];
    if (!token) invalid();
    if (/^[\d.]/.test(token)) {
      const n = number(Number(token));
      return () => n;
    }
    const func = functions.get(token);
    if (func && take('(')) {
      const argument = sum();
      if (!take(')')) invalid();
      return (x, values) => func(argument(x, values));
    }
    if (token === parameter) return x => x;
    const constant = constants.get(token);
    if (constant !== undefined) return () => constant;
    if (variables.has(token)) return (_, values) => values.get(token) ?? NaN;
    return invalid();
  }
  function unary(): Formula {
    if (take('+')) return unary();
    if (take('-')) {
      const term = unary();
      return (x, values) => -term(x, values);
    }
    const base = atom();
    if (!take('^')) return base;
    const power = unary();
    return (x, values) => base(x, values) ** power(x, values);
  }
  function product(): Formula {
    let result = unary();
    while (tokens[i] === '*' || tokens[i] === '/') {
      const op = tokens[i++];
      const left = result, right = unary();
      result = op === '*' ? (x, v) => left(x, v) * right(x, v) : (x, v) => left(x, v) / right(x, v);
    }
    return result;
  }
  function sum(): Formula {
    let result = product();
    while (tokens[i] === '+' || tokens[i] === '-') {
      const op = tokens[i++];
      const left = result, right = product();
      result = op === '+' ? (x, v) => left(x, v) + right(x, v) : (x, v) => left(x, v) - right(x, v);
    }
    return result;
  }
  const formula = sum();
  if (i !== tokens.length) invalid();
  return formula;
}

const pointTypes = ['point', 'midpoint', 'intersection', 'glider'];
const curveTypes = ['segment', 'line', 'arrow', 'circle', 'plot', 'curve'];
function pair(value: unknown, ordered = false): XY {
  const result = array(value, 2).map(number) as XY;
  if (result.length !== 2 || (ordered && result[1] - result[0] < 1e-6)) invalid();
  return result;
}
function label(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 140 || /[\x00-\x1f]/.test(value)) invalid();
  return value;
}
export function parseGraph(source: string): GraphSpec {
  if (source.length > 16_384) invalid();
  const input = object(JSON.parse(source), ['bounds', 'axes', 'elements', 'steps', 'sliders', 'plots']);
  const ids = new Map<string, GraphElement['type']>();
  const vars = new Set<string>();
  // Both simple function plots and mixed constructions use the same renderer.
  const raw = [...array(input.sliders ?? [], 4).map(value => {
    const slider = object(value, ['name', 'min', 'max', 'value']);
    return { type: 'slider', id: slider.name, min: slider.min, max: slider.max, value: slider.value };
  }), ...array(input.elements ?? [], 100), ...array(input.plots ?? [], 8).map((expr, i) => ({ type: 'plot', id: 'f' + (i + 1), expr }))];
  function refs(value: unknown, allowed: string[], min = 2, max = min): string[] {
    const names = array(value, max).map(name);
    if (names.length < min || new Set(names).size !== names.length || names.some(id => !allowed.includes(ids.get(id) ?? ''))) invalid();
    return names;
  }
  let plots = 0;
  const elements = raw.map((value): GraphElement => {
    const raw = object(value, ['id', 'type', 'at', 'fixed', 'min', 'max', 'value', 'expr', 'fx', 'fy', 'domain', 'refs', 'index']);
    const id = name(raw.id), type = raw.type;
    if (ids.has(id)) invalid();
    let result: GraphElement;
    switch (type) {
      case 'point':
        result = { id, type, at: pair(raw.at), fixed: flag(raw.fixed) };
        break;
      case 'slider': {
        const min = number(raw.min), max = number(raw.max), initial = number(raw.value);
        if (id === 'x' || id === 't' || constants.has(id) || functions.has(id) || vars.size >= 4 || max - min < 1e-6 || initial < min || initial > max) invalid();
        vars.add(id);
        result = { id, type, min, max, value: initial };
        break;
      }
      case 'plot':
        if (++plots > 8) invalid();
        result = { id, type, formula: compile(raw.expr, new Set(vars), 'x'), domain: raw.domain === undefined ? undefined : pair(raw.domain, true) };
        break;
      case 'curve':
        if (++plots > 8) invalid();
        result = { id, type, fx: compile(raw.fx, new Set(vars), 't'), fy: compile(raw.fy, new Set(vars), 't'), domain: pair(raw.domain, true) };
        break;
      case 'segment': case 'line': case 'arrow': case 'circle': case 'midpoint': case 'polygon':
        result = { id, type, refs: type === 'polygon' ? refs(raw.refs, pointTypes, 3, 16) : refs(raw.refs, pointTypes) };
        break;
      case 'intersection': {
        const index = raw.index ?? 0;
        if (index !== 0 && index !== 1) invalid();
        result = { id, type, refs: refs(raw.refs, ['segment', 'line', 'arrow', 'circle']), index };
        break;
      }
      case 'glider':
        result = { id, type, refs: refs(raw.refs, curveTypes, 1), at: pair(raw.at) };
        break;
      default: return invalid();
    }
    ids.set(id, result.type);
    return result;
  });
  if (!elements.some(e => e.type !== 'slider')) invalid();
  const axes = flag(input.axes, plots > 0);
  const bounds = array(input.bounds ?? [-5, 4, 5, -4], 4).map(number) as Bounds;
  if (bounds.length !== 4 || bounds[2] - bounds[0] < 1e-4 || bounds[1] - bounds[3] < 1e-4) invalid();
  const steps = array(input.steps ?? [], 120).map(value => {
    const s = object(value, ['label', 'highlight', 'active']);
    const highlight = array(s.highlight ?? [], 100).map(name);
    const active = s.active === undefined ? undefined : name(s.active);
    if ([...highlight, ...(active ? [active] : [])].some(id => !ids.has(id) || ids.get(id) === 'slider')) invalid();
    return { label: label(s.label), highlight, active };
  });
  return { bounds, axes, elements, steps };
}
