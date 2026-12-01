/**
 * DXF R12 (AC1009) writer. R12 is the most forgiving DXF dialect and opens in
 * AutoCAD, ZWCAD/中望CAD, GstarCAD, CAXA, LibreCAD, QCAD, FreeCAD and most
 * online viewers. Entities are emitted as LINE / POLYLINE / CIRCLE / ARC /
 * TEXT / SOLID / POINT; dimensions are pre-expanded into linework + text by
 * the engine, so no DIMENSION entities or styles are required.
 *
 * Text is written as UTF-8 (modern readers handle it; an old R12 reader that
 * assumes the ANSI code page may garble non-ASCII annotations — the SVG
 * preview is unaffected).
 */

import {
  BASE_LAYERS,
  drawingBounds,
  entityPrimitives,
} from './engine.js';

const ACI_TABLE = [
  { aci: 1, rgb: [239, 68, 68] },
  { aci: 2, rgb: [250, 204, 21] },
  { aci: 3, rgb: [34, 197, 94] },
  { aci: 4, rgb: [34, 211, 238] },
  { aci: 5, rgb: [59, 130, 246] },
  { aci: 6, rgb: [232, 121, 249] },
  { aci: 7, rgb: [241, 245, 249] },
  { aci: 8, rgb: [148, 163, 184] },
  { aci: 30, rgb: [251, 146, 60] },
];

function num(value) {
  if (!Number.isFinite(value)) return '0';
  const text = value.toFixed(6).replace(/0+$/, '').replace(/\.$/, '');
  return text === '-0' ? '0' : text;
}

function text(value) {
  return String(value).replace(/[\r\n]+/g, ' ').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');
}

function colorAci(hex) {
  if (!hex) return 256;
  const raw = hex.replace('#', '');
  const rgb = [parseInt(raw.slice(0, 2), 16), parseInt(raw.slice(2, 4), 16), parseInt(raw.slice(4, 6), 16)];
  let best = 7;
  let bestDistance = Infinity;
  for (const entry of ACI_TABLE) {
    const distance = (entry.rgb[0] - rgb[0]) ** 2 + (entry.rgb[1] - rgb[1]) ** 2 + (entry.rgb[2] - rgb[2]) ** 2;
    if (distance < bestDistance) {
      bestDistance = distance;
      best = entry.aci;
    }
  }
  return best;
}

function layerLinetype(name) {
  if (name === 'CENTER') return 'CENTER';
  if (name === 'HIDDEN') return 'HIDDEN';
  return 'CONTINUOUS';
}

function resolveDash(style) {
  if (style.dash && style.dash !== 'solid') return style.dash;
  const layer = BASE_LAYERS[style.layer];
  return layer ? layer.dash : 'solid';
}

function dashLinetype(style) {
  const dash = resolveDash(style);
  return dash === 'dashed' ? 'DASHED' : dash === 'center' ? 'CENTER' : dash === 'hidden' ? 'HIDDEN' : 'CONTINUOUS';
}

class Writer {
  constructor() {
    this.lines = [];
  }

  g(code, value) {
    this.lines.push(String(code));
    this.lines.push(String(value));
  }

  n(code, value) {
    this.g(code, num(value));
  }

  toString() {
    return `${this.lines.join('\r\n')}\r\n`;
  }
}

function header(w, bounds) {
  w.g(0, 'SECTION');
  w.g(2, 'HEADER');
  w.g(9, '$ACADVER');
  w.g(1, 'AC1009');
  w.g(9, '$INSBASE');
  w.n(10, 0);
  w.n(20, 0);
  w.n(30, 0);
  const minX = bounds ? bounds.minX : 0;
  const minY = bounds ? bounds.minY : 0;
  const maxX = bounds ? bounds.maxX : 100;
  const maxY = bounds ? bounds.maxY : 100;
  w.g(9, '$EXTMIN');
  w.n(10, minX);
  w.n(20, minY);
  w.n(30, 0);
  w.g(9, '$EXTMAX');
  w.n(10, maxX);
  w.n(20, maxY);
  w.n(30, 0);
  w.g(9, '$LTSCALE');
  w.n(40, 1);
  w.g(9, '$MEASUREMENT');
  w.g(70, 1);
  w.g(0, 'ENDSEC');
}

function tables(w, layers) {
  w.g(0, 'SECTION');
  w.g(2, 'TABLES');

  const ltypes = [
    ['CONTINUOUS', 0, 'Solid line', 0, []],
    ['DASHED', 2, 'Dashed __ __ __', 0.75, [0.5, -0.25]],
    ['CENTER', 4, 'Center ____ _ ____ _', 2.0, [1.25, -0.25, 0.25, -0.25]],
    ['HIDDEN', 2, 'Hidden __ __ __', 0.375, [0.25, -0.125]],
  ];
  w.g(0, 'TABLE');
  w.g(2, 'LTYPE');
  w.g(70, ltypes.length);
  for (const [name, count, description, total, dashes] of ltypes) {
    w.g(0, 'LTYPE');
    w.g(2, name);
    w.g(70, 0);
    w.g(3, description);
    w.g(72, 65);
    w.g(73, count);
    w.n(40, total);
    for (const dash of dashes) w.n(49, dash);
  }
  w.g(0, 'ENDTAB');

  w.g(0, 'TABLE');
  w.g(2, 'LAYER');
  w.g(70, layers.length);
  for (const layer of layers) {
    w.g(0, 'LAYER');
    w.g(2, layer.name);
    w.g(70, 0);
    w.g(62, layer.aci);
    w.g(6, layer.linetype);
  }
  w.g(0, 'ENDTAB');

  w.g(0, 'TABLE');
  w.g(2, 'STYLE');
  w.g(70, 1);
  w.g(0, 'STYLE');
  w.g(2, 'STANDARD');
  w.g(70, 0);
  w.n(40, 0);
  w.n(41, 1);
  w.n(50, 0);
  w.g(71, 0);
  w.n(42, 3.5);
  w.g(3, 'txt');
  w.g(4, '');
  w.g(0, 'ENDTAB');

  w.g(0, 'ENDSEC');
}

function blocks(w) {
  w.g(0, 'SECTION');
  w.g(2, 'BLOCKS');
  w.g(0, 'ENDSEC');
}

function entityHead(w, type, style, linetype) {
  w.g(0, type);
  w.g(8, style.layer);
  w.g(62, colorAci(style.color));
  w.g(6, linetype);
}

function writeEntity(w, primitive) {
  const style = primitive.style;
  const linetype = dashLinetype(style);
  switch (primitive.kind) {
    case 'line': {
      entityHead(w, 'LINE', style, linetype);
      w.n(10, primitive.a[0]);
      w.n(20, primitive.a[1]);
      w.n(30, 0);
      w.n(11, primitive.b[0]);
      w.n(21, primitive.b[1]);
      w.n(31, 0);
      break;
    }
    case 'polyline': {
      w.g(0, 'POLYLINE');
      w.g(8, style.layer);
      w.g(62, colorAci(style.color));
      w.g(6, linetype);
      w.g(66, 1);
      w.n(10, 0);
      w.n(20, 0);
      w.n(30, 0);
      w.g(70, primitive.closed ? 1 : 0);
      for (const [x, y] of primitive.points) {
        w.g(0, 'VERTEX');
        w.g(8, style.layer);
        w.n(10, x);
        w.n(20, y);
        w.n(30, 0);
      }
      w.g(0, 'SEQEND');
      w.g(8, style.layer);
      break;
    }
    case 'circle':
      entityHead(w, 'CIRCLE', style, linetype);
      w.n(10, primitive.c[0]);
      w.n(20, primitive.c[1]);
      w.n(30, 0);
      w.n(40, primitive.r);
      break;
    case 'arc':
      entityHead(w, 'ARC', style, linetype);
      w.n(10, primitive.c[0]);
      w.n(20, primitive.c[1]);
      w.n(30, 0);
      w.n(40, primitive.r);
      w.n(50, primitive.start);
      w.n(51, primitive.end);
      break;
    case 'text': {
      entityHead(w, 'TEXT', style, linetype);
      w.n(10, primitive.p[0]);
      w.n(20, primitive.p[1]);
      w.n(30, 0);
      w.n(40, primitive.height);
      w.g(1, text(primitive.text));
      w.n(50, primitive.rotation || 0);
      w.g(7, 'STANDARD');
      w.g(72, primitive.align === 'center' ? 1 : primitive.align === 'right' ? 2 : 0);
      w.g(73, 0);
      if (primitive.align === 'center' || primitive.align === 'right') {
        w.n(11, primitive.p[0]);
        w.n(21, primitive.p[1]);
        w.n(31, 0);
      }
      break;
    }
    case 'solid': {
      const points = primitive.points.length === 4
        ? primitive.points
        : [primitive.points[0], primitive.points[1], primitive.points[2], primitive.points[2]];
      entityHead(w, 'SOLID', style, linetype);
      points.forEach(([x, y], index) => {
        w.n(10 + index, x);
        w.n(20 + index, y);
        w.n(30 + index, 0);
      });
      break;
    }
    case 'point':
      entityHead(w, 'POINT', style, linetype);
      w.n(10, primitive.p[0]);
      w.n(20, primitive.p[1]);
      w.n(30, 0);
      break;
    default:
      break;
  }
}

/**
 * Render a drawing to DXF text.
 * @returns {{dxf: string, entities: number, bounds: object|null}}
 */
export function renderDXF(drawing) {
  const bounds = drawingBounds(drawing);
  const unit = bounds ? bounds.unit : 1;
  const primitives = [];
  for (const entity of drawing.entities) {
    primitives.push(...entityPrimitives(entity, unit));
  }

  const layerMap = new Map();
  for (const name of Object.keys(BASE_LAYERS)) {
    layerMap.set(name, {
      name,
      aci: BASE_LAYERS[name].aci,
      linetype: layerLinetype(name),
    });
  }
  for (const primitive of primitives) {
    const name = primitive.style.layer;
    if (!layerMap.has(name)) {
      layerMap.set(name, { name, aci: colorAci(primitive.style.color), linetype: layerLinetype(name) });
    }
  }

  const w = new Writer();
  header(w, bounds);
  tables(w, [...layerMap.values()]);
  blocks(w);
  w.g(0, 'SECTION');
  w.g(2, 'ENTITIES');
  for (const primitive of primitives) writeEntity(w, primitive);
  w.g(0, 'ENDSEC');
  w.g(0, 'EOF');

  return {
    dxf: w.toString(),
    entities: drawing.entities.length,
    bounds,
    sampledArcs: 0,
  };
}
