/**
 * A small 2D CAD engine: a tolerant command parser, a JSON entity model,
 * bounds, and dimension expansion shared by the SVG and DXF writers.
 *
 * Coordinates are millimetres in a Y-up model space. Rendering flips Y.
 * Nothing here imports a Node builtin, so the engine is testable in isolation.
 */

export const DRAWING_VERSION = 1;

/** Default entity appearance, also the initial command-cursor state. */
export const DEFAULT_STYLE = Object.freeze({
  layer: 'OUTLINE',
  color: null,
  width: 0.35,
  dash: 'solid',
});

/** Layers always present in the DXF table, with their preview/paper colors. */
export const BASE_LAYERS = Object.freeze({
  OUTLINE: { preview: '#e6f2ff', paper: '#111827', aci: 7, dash: 'solid' },
  CENTER: { preview: '#67e8f9', paper: '#0e7490', aci: 4, dash: 'center' },
  HIDDEN: { preview: '#94a3b8', paper: '#6b7280', aci: 8, dash: 'hidden' },
  DIM: { preview: '#7dd3fc', paper: '#0e7490', aci: 4, dash: 'solid' },
  TEXT: { preview: '#f1f5f9', paper: '#111827', aci: 7, dash: 'solid' },
  HATCH: { preview: '#64748b', paper: '#9ca3af', aci: 8, dash: 'solid' },
});

const DASHES = new Set(['solid', 'dashed', 'center', 'hidden']);
const DIM_DIRECTIONS = new Set(['auto', 'horizontal', 'vertical', 'aligned']);
const UNITS = new Set(['mm', 'cm', 'm', 'in', 'inch']);

const NAMED_COLORS = Object.freeze({
  white: '#f8fafc',
  black: '#0f172a',
  red: '#ef4444',
  yellow: '#facc15',
  green: '#22c55e',
  cyan: '#22d3ee',
  blue: '#3b82f6',
  magenta: '#e879f9',
  orange: '#fb923c',
  gray: '#94a3b8',
  grey: '#94a3b8',
});

const MAX_ENTITIES = 20000;
const MAX_PER_CALL = 4000;
const MAX_COORD = 1e7;

/** Create an empty drawing. */
export function createDrawing(title = '') {
  return {
    v: DRAWING_VERSION,
    title: cleanTitle(title),
    units: 'mm',
    entities: [],
    cursor: { ...DEFAULT_STYLE },
    updatedAt: 0,
  };
}

function cleanTitle(value) {
  if (value === undefined || value === null) return '';
  return String(value).replace(/\s+/g, ' ').trim().slice(0, 120);
}

function fail(message) {
  throw new Error(message);
}

function toNumber(value, label) {
  const n = typeof value === 'number' ? value : Number(String(value).trim());
  if (!Number.isFinite(n)) fail(`${label} 不是有效数字：${String(value)}`);
  if (Math.abs(n) > MAX_COORD) fail(`${label} 超出坐标范围 ±${MAX_COORD}`);
  return n;
}

function positive(value, label) {
  const n = toNumber(value, label);
  if (!(n > 0)) fail(`${label} 必须大于 0`);
  return n;
}

function parseCoord(token, label = '坐标') {
  const raw = typeof token === 'string' ? token : String(token ?? '');
  const parts = raw.replace(/[()]/g, '').split(',');
  if (parts.length !== 2) fail(`${label} 应为 "x,y"，收到 "${raw}"`);
  return [toNumber(parts[0], `${label} x`), toNumber(parts[1], `${label} y`)];
}

function point(value, label = '坐标') {
  if (Array.isArray(value) && value.length === 2) {
    return [toNumber(value[0], `${label} x`), toNumber(value[1], `${label} y`)];
  }
  if (value && typeof value === 'object' && 'x' in value && 'y' in value) {
    return [toNumber(value.x, `${label} x`), toNumber(value.y, `${label} y`)];
  }
  return parseCoord(value, label);
}

function normalizeLayer(value) {
  if (value === undefined || value === null || value === '') return DEFAULT_STYLE.layer;
  const layer = String(value).trim().toUpperCase();
  if (!/^[A-Z0-9_-]{1,31}$/.test(layer)) {
    fail(`图层名 "${String(value)}" 只能使用英文字母、数字、下划线或连字符（≤31 字符），例如 OUTLINE、DIM、BOLT`);
  }
  return layer;
}

function normalizeColor(value) {
  if (value === undefined || value === null || value === '') return null;
  const raw = String(value).trim().toLowerCase();
  if (raw in NAMED_COLORS) return NAMED_COLORS[raw];
  let hex = raw.startsWith('#') ? raw.slice(1) : raw;
  if (/^[0-9a-f]{3}$/.test(hex)) hex = hex.split('').map(c => c + c).join('');
  if (!/^[0-9a-f]{6}$/.test(hex)) {
    fail(`颜色 "${String(value)}" 无效；请用 #rrggbb 或 white/black/red/yellow/green/cyan/blue/magenta/orange/gray`);
  }
  return `#${hex}`;
}

function normalizeDash(value) {
  if (value === undefined || value === null || value === '') return undefined;
  const dash = String(value).trim().toLowerCase();
  if (!DASHES.has(dash)) fail(`线型 "${String(value)}" 无效；可选 solid / dashed / center / hidden`);
  return dash;
}

/** Fold explicit style fields over the drawing cursor. */
function styleOf(source, cursor) {
  return {
    layer: source.layer === undefined ? cursor.layer : normalizeLayer(source.layer),
    color: source.color === undefined ? cursor.color : normalizeColor(source.color),
    width: source.width === undefined ? cursor.width : positive(source.width, '线宽 width'),
    dash: source.dash === undefined ? cursor.dash : (normalizeDash(source.dash) ?? cursor.dash),
  };
}

function pointInBounds(bounds, x, y) {
  if (x < bounds.minX) bounds.minX = x;
  if (y < bounds.minY) bounds.minY = y;
  if (x > bounds.maxX) bounds.maxX = x;
  if (y > bounds.maxY) bounds.maxY = y;
}

/** Approximate text width from cap height, counting CJK glyphs as square. */
export function estimateTextWidth(text, height) {
  let factor = 0;
  for (const ch of String(text)) {
    factor += /[\u2E80-\u9FFF\uF900-\uFAFF\uFF00-\uFFEF]/.test(ch) ? 1 : 0.56;
  }
  return factor * height;
}

function arcExtents(cx, cy, r, start, end) {
  let a1 = end;
  while (a1 <= start) a1 += 360;
  const bounds = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (const angle of [start, a1]) {
    const rad = (angle * Math.PI) / 180;
    pointInBounds(bounds, cx + r * Math.cos(rad), cy + r * Math.sin(rad));
  }
  for (const angle of [0, 90, 180, 270, 360, 450, 540, 630, 720]) {
    if (angle >= start && angle <= a1) {
      const rad = (angle * Math.PI) / 180;
      pointInBounds(bounds, cx + r * Math.cos(rad), cy + r * Math.sin(rad));
    }
  }
  return bounds;
}

/** Arc sampling shared by both renderers. */
export function sampleArc(cx, cy, r, start, end, segments = 64) {
  let a1 = end;
  while (a1 <= start) a1 += 360;
  const points = [];
  for (let i = 0; i <= segments; i++) {
    const angle = ((start + ((a1 - start) * i) / segments) * Math.PI) / 180;
    points.push([cx + r * Math.cos(angle), cy + r * Math.sin(angle)]);
  }
  return points;
}

export function sampleEllipse(cx, cy, rx, ry, rotation = 0, segments = 72) {
  const rot = (rotation * Math.PI) / 180;
  const cos = Math.cos(rot);
  const sin = Math.sin(rot);
  const points = [];
  for (let i = 0; i < segments; i++) {
    const t = (i / segments) * Math.PI * 2;
    const x = rx * Math.cos(t);
    const y = ry * Math.sin(t);
    points.push([cx + x * cos - y * sin, cy + x * sin + y * cos]);
  }
  return points;
}

function ellipseEntity(cx, cy, rx, ry, rotation, style) {
  return { type: 'polyline', points: sampleEllipse(cx, cy, rx, ry, rotation), closed: true, style };
}

/**
 * Normalize one JSON entity, inheriting the cursor style for missing fields.
 * Returns an entity array because rect/ellipse expand to polylines.
 */
function entityFromJson(raw, cursor) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail('entities 中的每一项都必须是对象');
  const type = String(raw.type ?? '').trim().toLowerCase();
  const style = styleOf(raw, cursor);
  switch (type) {
    case 'line': {
      const a = point(raw.a ?? raw.from ?? [raw.x1, raw.y1], 'line.a');
      const b = point(raw.b ?? raw.to ?? [raw.x2, raw.y2], 'line.b');
      return [{ type: 'line', a, b, style }];
    }
    case 'polyline': {
      const points = Array.isArray(raw.points) ? raw.points.map((p, i) => point(p, `points[${i}]`)) : null;
      if (!points || points.length < 2) fail('polyline.points 至少需要 2 个点');
      return [{ type: 'polyline', points, closed: raw.closed === true, style }];
    }
    case 'rect': {
      const a = point(raw.a ?? [raw.x1, raw.y1], 'rect.a');
      const b = point(raw.b ?? [raw.x2, raw.y2], 'rect.b');
      if (a[0] === b[0] || a[1] === b[1]) fail('rect 的两个角点在 x、y 上都不能相同');
      const [x1, y1] = [Math.min(a[0], b[0]), Math.min(a[1], b[1])];
      const [x2, y2] = [Math.max(a[0], b[0]), Math.max(a[1], b[1])];
      return [{
        type: 'polyline',
        points: [[x1, y1], [x2, y1], [x2, y2], [x1, y2]],
        closed: true,
        style,
      }];
    }
    case 'circle': {
      const c = point(raw.c ?? raw.center ?? [raw.cx, raw.cy], 'circle.center');
      return [{ type: 'circle', c, r: positive(raw.r ?? raw.radius, 'circle.r'), style }];
    }
    case 'arc': {
      const c = point(raw.c ?? raw.center ?? [raw.cx, raw.cy], 'arc.center');
      return [{
        type: 'arc',
        c,
        r: positive(raw.r ?? raw.radius, 'arc.r'),
        start: toNumber(raw.start ?? 0, 'arc.start'),
        end: toNumber(raw.end ?? 0, 'arc.end'),
        style,
      }];
    }
    case 'ellipse': {
      const c = point(raw.c ?? raw.center ?? [raw.cx, raw.cy], 'ellipse.center');
      return [ellipseEntity(
        c[0], c[1],
        positive(raw.rx, 'ellipse.rx'),
        positive(raw.ry, 'ellipse.ry'),
        toNumber(raw.rotation ?? 0, 'ellipse.rotation'),
        style,
      )];
    }
    case 'text': {
      const p = point(raw.p ?? raw.pos ?? [raw.x, raw.y], 'text.pos');
      const text = String(raw.text ?? raw.value ?? '').trim();
      if (!text) fail('text.text 不能为空');
      if (text.length > 500) fail('text.text 超过 500 字符');
      return [{
        type: 'text',
        p,
        text: text.replace(/[\r\n]+/g, ' '),
        height: raw.height === undefined ? null : positive(raw.height, 'text.height'),
        rotation: toNumber(raw.rotation ?? 0, 'text.rotation'),
        align: raw.align === 'center' || raw.align === 'right' ? raw.align : 'left',
        style,
      }];
    }
    case 'point': {
      return [{ type: 'point', p: point(raw.p ?? raw.pos ?? [raw.x, raw.y], 'point.p'), style }];
    }
    case 'solid': {
      const points = Array.isArray(raw.points) ? raw.points.map((p, i) => point(p, `solid.points[${i}]`)) : null;
      if (!points || points.length < 3) fail('solid.points 至少需要 3 个点');
      return [{ type: 'solid', points: points.slice(0, 4), style }];
    }
    case 'dim': {
      const a = point(raw.a ?? [raw.x1, raw.y1], 'dim.a');
      const b = point(raw.b ?? [raw.x2, raw.y2], 'dim.b');
      const direction = raw.direction === undefined ? 'auto' : String(raw.direction).toLowerCase();
      if (!DIM_DIRECTIONS.has(direction)) fail('dim.direction 可选 auto / horizontal / vertical / aligned');
      const dimStyle = {
        ...style,
        layer: raw.layer === undefined && cursor.layer === DEFAULT_STYLE.layer ? 'DIM' : style.layer,
      };
      return [{
        type: 'dim',
        a,
        b,
        offset: raw.offset === undefined ? null : toNumber(raw.offset, 'dim.offset'),
        direction,
        text: raw.text === undefined ? null : String(raw.text).trim(),
        height: raw.height === undefined ? null : positive(raw.height, 'dim.height'),
        style: dimStyle,
      }];
    }
    default:
      fail(`不支持的实体类型 "${type}"；可选 line / polyline / rect / circle / arc / ellipse / text / point / solid / dim`);
  }
}

/* ------------------------------------------------------------------ */
/* Command DSL                                                        */
/* ------------------------------------------------------------------ */

function tokenize(source) {
  const tokens = [];
  let i = 0;
  while (i < source.length) {
    while (i < source.length && /\s/.test(source[i])) i++;
    if (i >= source.length) break;
    if (source[i] === '"') {
      i++;
      const start = i;
      while (i < source.length && source[i] !== '"') i++;
      tokens.push({ value: source.slice(start, i), quoted: true });
      i++;
    } else {
      const start = i;
      while (i < source.length && !/\s/.test(source[i])) i++;
      tokens.push({ value: source.slice(start, i), quoted: false });
    }
  }
  return tokens;
}

function isNumericToken(token) {
  return token !== undefined && /^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/.test(token.value);
}

function restOf(source) {
  return source.replace(/^[a-zA-Z]+\s*/, '').trim().replace(/^"(.*)"$/, '$1');
}

function parseCommand(drawing, source) {
  const match = /^([a-zA-Z]+)\s*(.*)$/.exec(source);
  if (!match) fail('无法识别的命令');
  const command = match[1].toLowerCase();
  const args = match[2];
  const tokens = tokenize(args);
  const cursor = drawing.cursor;
  const style = { ...cursor };
  const add = (entity) => drawing.entities.push(entity);

  switch (command) {
    case 'line': {
      if (tokens.length < 2) fail('用法：line x1,y1 x2,y2');
      add({ type: 'line', a: parseCoord(tokens[0].value, '起点'), b: parseCoord(tokens[1].value, '终点'), style });
      break;
    }
    case 'rect': {
      if (tokens.length < 2) fail('用法：rect x1,y1 x2,y2（两个对角点）');
      const a = parseCoord(tokens[0].value, '角点 1');
      const b = parseCoord(tokens[1].value, '角点 2');
      if (a[0] === b[0] || a[1] === b[1]) fail('rect 的两个角点在 x、y 上都不能相同');
      const [x1, y1] = [Math.min(a[0], b[0]), Math.min(a[1], b[1])];
      const [x2, y2] = [Math.max(a[0], b[0]), Math.max(a[1], b[1])];
      add({ type: 'polyline', points: [[x1, y1], [x2, y1], [x2, y2], [x1, y2]], closed: true, style });
      break;
    }
    case 'circle': {
      if (tokens.length < 2) fail('用法：circle cx,cy r');
      add({ type: 'circle', c: parseCoord(tokens[0].value, '圆心'), r: positive(tokens[1].value, '半径'), style });
      break;
    }
    case 'arc': {
      if (tokens.length < 4) fail('用法：arc cx,cy r startDeg endDeg（逆时针）');
      add({
        type: 'arc',
        c: parseCoord(tokens[0].value, '圆心'),
        r: positive(tokens[1].value, '半径'),
        start: toNumber(tokens[2].value, '起始角'),
        end: toNumber(tokens[3].value, '终止角'),
        style,
      });
      break;
    }
    case 'ellipse': {
      if (tokens.length < 3) fail('用法：ellipse cx,cy rx ry [rotationDeg]');
      const c = parseCoord(tokens[0].value, '中心');
      add(ellipseEntity(
        c[0], c[1],
        positive(tokens[1].value, 'rx'),
        positive(tokens[2].value, 'ry'),
        tokens[3] ? toNumber(tokens[3].value, '旋转角') : 0,
        style,
      ));
      break;
    }
    case 'polyline':
    case 'polygon': {
      const points = [];
      let index = 0;
      while (index < tokens.length) {
        if (/^[+-]?(\d|\.)/.test(tokens[index].value) && tokens[index].value.includes(',')) {
          points.push(parseCoord(tokens[index].value, `点 ${index + 1}`));
          index++;
          continue;
        }
        break;
      }
      if (points.length < 2) fail('用法：polyline x1,y1 x2,y2 ... [closed]');
      let closed = command === 'polygon';
      if (index < tokens.length) {
        const flag = tokens[index].value.toLowerCase();
        if (flag === 'closed' || flag === 'c') closed = true;
        else fail(`polyline 尾部只能写 closed，收到 "${tokens[index].value}"`);
        index++;
      }
      if (index < tokens.length) fail('polyline 点数与坐标不匹配');
      add({ type: 'polyline', points, closed, style });
      break;
    }
    case 'point': {
      if (tokens.length < 1) fail('用法：point x,y');
      add({ type: 'point', p: parseCoord(tokens[0].value, '点'), style });
      break;
    }
    case 'solid': {
      if (tokens.length < 3) fail('用法：solid x1,y1 x2,y2 x3,y3 [x4,y4]');
      add({
        type: 'solid',
        points: tokens.slice(0, 4).map((t, i) => parseCoord(t.value, `点 ${i + 1}`)),
        style,
      });
      break;
    }
    case 'text': {
      if (tokens.length < 2) fail('用法：text x,y "内容" [字高] [旋转角]');
      const p = parseCoord(tokens[0].value, '文字位置');
      let content = tokens[1].value;
      let index = 2;
      if (!tokens[1].quoted) {
        while (index < tokens.length && !isNumericToken(tokens[index])) {
          content += ` ${tokens[index].value}`;
          index++;
        }
      }
      const height = index < tokens.length ? positive(tokens[index++].value, '字高') : null;
      const rotation = index < tokens.length ? toNumber(tokens[index++].value, '旋转角') : 0;
      if (index < tokens.length) fail('text 参数过多');
      content = content.trim();
      if (!content) fail('text 内容不能为空');
      add({ type: 'text', p, text: content, height, rotation, align: 'left', style });
      break;
    }
    case 'dim': {
      if (tokens.length < 2) fail('用法：dim x1,y1 x2,y2 [偏移] [horizontal|vertical|aligned] ["标注文字"]');
      const a = parseCoord(tokens[0].value, '标注点 1');
      const b = parseCoord(tokens[1].value, '标注点 2');
      let index = 2;
      const offset = index < tokens.length && isNumericToken(tokens[index]) ? toNumber(tokens[index++].value, '偏移') : null;
      let direction = 'auto';
      if (index < tokens.length && DIM_DIRECTIONS.has(tokens[index].value.toLowerCase())) {
        direction = tokens[index++].value.toLowerCase();
      }
      const text = index < tokens.length ? tokens.slice(index).map(t => t.value).join(' ').trim() : null;
      const dimStyle = { ...style, layer: cursor.layer === DEFAULT_STYLE.layer ? 'DIM' : cursor.layer };
      add({ type: 'dim', a, b, offset, direction, text, height: null, style: dimStyle });
      break;
    }
    case 'layer':
      drawing.cursor.layer = normalizeLayer(restOf(source));
      break;
    case 'color':
      drawing.cursor.color = normalizeColor(restOf(source));
      break;
    case 'width':
      drawing.cursor.width = positive(restOf(source), '线宽');
      break;
    case 'dash':
      drawing.cursor.dash = normalizeDash(restOf(source)) ?? 'solid';
      break;
    case 'units': {
      const units = restOf(source).toLowerCase();
      if (!UNITS.has(units)) fail('units 可选 mm / cm / m / in');
      drawing.units = units === 'inch' ? 'in' : units;
      break;
    }
    case 'title': {
      const title = restOf(source);
      if (title) drawing.title = cleanTitle(title);
      break;
    }
    default:
      fail(`不支持的命令 "${command}"；可用 line / rect / circle / arc / ellipse / polyline / point / solid / text / dim / layer / color / width / dash / units / title`);
  }
}

/* ------------------------------------------------------------------ */
/* Public draw API                                                    */
/* ------------------------------------------------------------------ */

/**
 * Append drawing content. `commands` runs first, then `entities`; both inherit
 * and may update the drawing's style cursor.
 * @returns {{added:number, total:number}}
 */
export function applyDraw(drawing, input = {}) {
  const before = drawing.entities.length;
  let added = 0;

  if (input.title !== undefined) drawing.title = cleanTitle(input.title);
  if (input.units !== undefined) {
    const units = String(input.units).toLowerCase();
    if (!UNITS.has(units)) fail('units 可选 mm / cm / m / in');
    drawing.units = units === 'inch' ? 'in' : units;
  }
  if (input.layer !== undefined) drawing.cursor.layer = normalizeLayer(input.layer);
  if (input.color !== undefined) drawing.cursor.color = normalizeColor(input.color);
  if (input.width !== undefined) drawing.cursor.width = positive(input.width, '线宽');
  if (input.dash !== undefined) drawing.cursor.dash = normalizeDash(input.dash) ?? 'solid';

  if (typeof input.commands === 'string' && input.commands.trim() !== '') {
    const lines = String(input.commands).split(/\r?\n/);
    lines.forEach((line, index) => {
      const text = line.trim();
      if (!text || text.startsWith('#')) return;
      try {
        parseCommand(drawing, text);
        added++;
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        fail(`commands 第 ${index + 1} 行 "${text.slice(0, 80)}"：${reason}`);
      }
    });
  }

  if (input.entities !== undefined) {
    if (!Array.isArray(input.entities)) fail('entities 必须是数组');
    input.entities.forEach((raw, index) => {
      try {
        const list = entityFromJson(raw, drawing.cursor);
        drawing.entities.push(...list);
        added += list.length;
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        fail(`entities[${index}]：${reason}`);
      }
    });
  }

  if (added > MAX_PER_CALL) fail(`单次最多绘制 ${MAX_PER_CALL} 个实体，本次 ${added} 个`);
  if (drawing.entities.length > MAX_ENTITIES) fail(`图纸实体总数超过上限 ${MAX_ENTITIES}`);

  drawing.updatedAt = Date.now();
  return { added, total: drawing.entities.length - before };
}

/* ------------------------------------------------------------------ */
/* Primitives, dimensions, bounds                                     */
/* ------------------------------------------------------------------ */

/** Reference scale for a drawing: roughly "one design unit" for text/arrows. */
export function unitFor(drawing) {
  const raw = geometryBounds(drawing);
  if (!raw) return 1;
  const diag = Math.hypot(raw.width, raw.height);
  if (!Number.isFinite(diag) || diag <= 0) return 1;
  return Math.min(50, Math.max(0.5, diag / 120));
}

function primitiveStyle(style) {
  return { ...style };
}

function dimensionText(entity, unit) {
  const a = entity.a;
  const b = entity.b;
  const height = entity.height ?? 3.5 * unit;
  const offset = entity.offset ?? 10 * unit;
  const style = primitiveStyle(entity.style);
  const text = (entity.text && entity.text.length > 0 ? entity.text : null);

  let direction = entity.direction;
  if (direction === 'auto') {
    direction = Math.abs(b[0] - a[0]) >= Math.abs(b[1] - a[1]) ? 'horizontal' : 'vertical';
  }

  const out = [];
  const arrow = 2.5 * unit;
  const gap = 1.2 * unit;
  const overshoot = 2 * unit;
  const line = (p1, p2) => out.push({ kind: 'line', a: p1, b: p2, style });
  const label = (p, value, rotation) => out.push({
    kind: 'text',
    p,
    text: text ?? formatLength(value),
    height,
    rotation,
    align: 'center',
    style,
  });
  const triangle = (tip, along, normal) => {
    const half = arrow / 6;
    const base = [tip[0] - along[0] * arrow, tip[1] - along[1] * arrow];
    out.push({
      kind: 'solid',
      points: [
        tip,
        [base[0] + normal[0] * half, base[1] + normal[1] * half],
        [base[0] - normal[0] * half, base[1] - normal[1] * half],
      ],
      style,
    });
  };

  if (direction === 'horizontal' || direction === 'vertical') {
    const horizontal = direction === 'horizontal';
    const sign = offset >= 0 ? 1 : -1;
    if (horizontal) {
      const baseY = sign > 0 ? Math.max(a[1], b[1]) + offset : Math.min(a[1], b[1]) + offset;
      const x1 = a[0];
      const x2 = b[0];
      line([x1, a[1] + sign * gap], [x1, baseY + sign * overshoot]);
      line([x2, b[1] + sign * gap], [x2, baseY + sign * overshoot]);
      line([x1, baseY], [x2, baseY]);
      const along = x2 >= x1 ? [1, 0] : [-1, 0];
      triangle([x1, baseY], along, [0, 1]);
      triangle([x2, baseY], [-along[0], -along[1]], [0, 1]);
      label([(x1 + x2) / 2, baseY + (sign > 0 ? 1.05 : -1.6) * height], Math.abs(x2 - x1), 0);
    } else {
      const baseX = sign > 0 ? Math.max(a[0], b[0]) + offset : Math.min(a[0], b[0]) + offset;
      const y1 = a[1];
      const y2 = b[1];
      line([a[0] + sign * gap, y1], [baseX + sign * overshoot, y1]);
      line([b[0] + sign * gap, y2], [baseX + sign * overshoot, y2]);
      line([baseX, y1], [baseX, y2]);
      const along = y2 >= y1 ? [0, 1] : [0, -1];
      triangle([baseX, y1], along, [1, 0]);
      triangle([baseX, y2], [-along[0], -along[1]], [1, 0]);
      label([baseX + sign * 1.9 * height, (y1 + y2) / 2], Math.abs(y2 - y1), 90);
    }
    return out;
  }

  // aligned
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const length = Math.hypot(dx, dy);
  if (length === 0) fail('dim 的两个标注点不能重合');
  const u = [dx / length, dy / length];
  const n = [-u[1], u[0]];
  const sign = offset >= 0 ? 1 : -1;
  const q1 = [a[0] + n[0] * offset, a[1] + n[1] * offset];
  const q2 = [b[0] + n[0] * offset, b[1] + n[1] * offset];
  line([a[0] + n[0] * sign * gap, a[1] + n[1] * sign * gap], [q1[0] + n[0] * sign * overshoot, q1[1] + n[1] * sign * overshoot]);
  line([b[0] + n[0] * sign * gap, b[1] + n[1] * sign * gap], [q2[0] + n[0] * sign * overshoot, q2[1] + n[1] * sign * overshoot]);
  line(q1, q2);
  triangle(q1, u, n);
  triangle(q2, [-u[0], -u[1]], n);
  let angle = (Math.atan2(dy, dx) * 180) / Math.PI;
  if (angle > 90 || angle < -90) angle += 180;
  const side = sign > 0 ? 1.05 : -1.6;
  const mid = [(q1[0] + q2[0]) / 2 + n[0] * side * height, (q1[1] + q2[1]) / 2 + n[1] * side * height];
  label(mid, length, angle);
  return out;
}

/** Expand any entity into line/polyline/circle/arc/text/solid/point primitives. */
export function entityPrimitives(entity, unit) {
  const style = primitiveStyle(entity.style);
  switch (entity.type) {
    case 'line':
      return [{ kind: 'line', a: entity.a, b: entity.b, style }];
    case 'polyline':
      return [{ kind: 'polyline', points: entity.points, closed: entity.closed, style }];
    case 'circle':
      return [{ kind: 'circle', c: entity.c, r: entity.r, style }];
    case 'arc':
      return [{ kind: 'arc', c: entity.c, r: entity.r, start: entity.start, end: entity.end, style }];
    case 'text':
      return [{
        kind: 'text',
        p: entity.p,
        text: entity.text,
        height: entity.height ?? 3.5 * unit,
        rotation: entity.rotation,
        align: entity.align,
        style,
      }];
    case 'point':
      return [{ kind: 'point', p: entity.p, style }];
    case 'solid':
      return [{ kind: 'solid', points: entity.points, style }];
    case 'dim':
      return dimensionText(entity, unit);
    default:
      return [];
  }
}

function textExtent(primitive, bounds) {
  const height = primitive.height;
  const width = estimateTextWidth(primitive.text, height);
  let x0 = primitive.p[0];
  if (primitive.align === 'center') x0 -= width / 2;
  else if (primitive.align === 'right') x0 -= width;
  pointInBounds(bounds, x0, primitive.p[1] - height * 0.25);
  pointInBounds(bounds, x0 + width, primitive.p[1] + height);
}

function primitiveBounds(primitive, bounds) {
  switch (primitive.kind) {
    case 'line':
      pointInBounds(bounds, primitive.a[0], primitive.a[1]);
      pointInBounds(bounds, primitive.b[0], primitive.b[1]);
      break;
    case 'polyline':
      primitive.points.forEach(([x, y]) => pointInBounds(bounds, x, y));
      break;
    case 'circle': {
      const [x, y] = primitive.c;
      pointInBounds(bounds, x - primitive.r, y - primitive.r);
      pointInBounds(bounds, x + primitive.r, y + primitive.r);
      break;
    }
    case 'arc': {
      const extents = arcExtents(primitive.c[0], primitive.c[1], primitive.r, primitive.start, primitive.end);
      pointInBounds(bounds, extents.minX, extents.minY);
      pointInBounds(bounds, extents.maxX, extents.maxY);
      break;
    }
    case 'text':
      textExtent(primitive, bounds);
      break;
    case 'point':
      pointInBounds(bounds, primitive.p[0], primitive.p[1]);
      break;
    case 'solid':
      primitive.points.forEach(([x, y]) => pointInBounds(bounds, x, y));
      break;
    default:
      break;
  }
}

function geometryBounds(drawing) {
  const bounds = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (const entity of drawing.entities) {
    if (entity.type === 'text' || entity.type === 'dim') continue;
    for (const primitive of entityPrimitives(entity, 1)) primitiveBounds(primitive, bounds);
  }
  if (!Number.isFinite(bounds.minX)) return null;
  return finalizeBounds(bounds);
}

function finalizeBounds(bounds) {
  return {
    minX: bounds.minX,
    minY: bounds.minY,
    maxX: bounds.maxX,
    maxY: bounds.maxY,
    width: Math.max(bounds.maxX - bounds.minX, 0),
    height: Math.max(bounds.maxY - bounds.minY, 0),
  };
}

/** Bounds of every drawn primitive (dimensions and text included). */
export function drawingBounds(drawing) {
  const unit = unitFor(drawing);
  const bounds = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (const entity of drawing.entities) {
    for (const primitive of entityPrimitives(entity, unit)) primitiveBounds(primitive, bounds);
  }
  if (!Number.isFinite(bounds.minX)) return null;
  const result = finalizeBounds(bounds);
  return { ...result, unit, diag: Math.hypot(result.width, result.height) };
}

/* ------------------------------------------------------------------ */
/* Formatting helpers                                                 */
/* ------------------------------------------------------------------ */

export function formatNumber(value) {
  if (!Number.isFinite(value)) return '0';
  const rounded = Math.round(value * 1000) / 1000;
  return String(rounded);
}

export function formatLength(value) {
  if (!Number.isFinite(value)) return '0';
  const rounded = Math.round(value * 100) / 100;
  return String(rounded);
}

/** A filesystem-safe, human-readable file stem that keeps CJK characters. */
export function slugify(title, fallback = 'drawing') {
  const cleaned = String(title ?? '')
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, '-')
    .replace(/^[.\-\s]+|[.\-\s]+$/g, '')
    .slice(0, 48);
  return cleaned || fallback;
}

export function drawingLabel(drawing) {
  return drawing.title || '未命名图纸';
}

/** One-line statistics for the tool result and the client card. */
export function drawingStats(drawing) {
  const bounds = drawingBounds(drawing);
  const layers = [...new Set(drawing.entities.map(entity => entity.style.layer))].filter(Boolean);
  const unit = bounds ? bounds.unit : 1;
  return {
    count: drawing.entities.length,
    layers,
    width: bounds ? bounds.width : 0,
    height: bounds ? bounds.height : 0,
    unit,
    diag: bounds ? bounds.diag : 0,
  };
}
