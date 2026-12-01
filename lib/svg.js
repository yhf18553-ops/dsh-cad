/**
 * SVG writer for the CAD engine. Two palettes:
 *  - `preview`: dark model space, embedded in the chat card;
 *  - `paper`: white sheet for sharing/printing as a standalone .svg.
 *
 * The SVG is generated from the same primitives as the DXF, with text escaped,
 * so it is safe to inline into the Web UI.
 */

import {
  BASE_LAYERS,
  drawingBounds,
  entityPrimitives,
  sampleArc,
} from './engine.js';

const FONT = "'Microsoft YaHei', 'PingFang SC', 'Noto Sans SC', 'Segoe UI', sans-serif";

const PALETTES = {
  preview: {
    bg: '#0a1622',
    grid: '#12283a',
    axis: '#1d3b54',
    frame: '#1e3a52',
    text: '#e6f2ff',
    entity: '#dbeafe',
    dim: '#7dd3fc',
  },
  paper: {
    bg: '#ffffff',
    grid: '#eef2f7',
    axis: '#cbd5e1',
    frame: '#334155',
    text: '#111827',
    entity: '#111827',
    dim: '#0e7490',
  },
};

function xml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function n(value) {
  const rounded = Math.round(value * 100) / 100;
  return String(rounded);
}

function niceStep(raw) {
  if (!(raw > 0)) return 1;
  const exp = Math.floor(Math.log10(raw));
  const base = raw / 10 ** exp;
  const mult = base <= 1 ? 1 : base <= 2 ? 2 : base <= 5 ? 5 : 10;
  return mult * 10 ** exp;
}

function parseHex(hex) {
  const value = hex.replace('#', '');
  return [parseInt(value.slice(0, 2), 16), parseInt(value.slice(2, 4), 16), parseInt(value.slice(4, 6), 16)];
}

/** Keep user colors readable on the chosen background. */
function contrast(hex, mode) {
  if (!hex) return null;
  const [r, g, b] = parseHex(hex);
  const luma = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  const target = mode === 'preview' ? 255 : 0;
  const amount = mode === 'preview'
    ? (luma < 0.34 ? 0.62 : 0)
    : (luma > 0.82 ? 0.55 : 0);
  if (amount === 0) return hex;
  const mix = (channel) => Math.round(channel + (target - channel) * amount);
  return `#${[mix(r), mix(g), mix(b)].map(c => c.toString(16).padStart(2, '0')).join('')}`;
}

function layerDefaults(layer) {
  return BASE_LAYERS[layer] ?? null;
}

function resolveColor(style, mode, palette) {
  if (style.color) return contrast(style.color, mode);
  const layer = layerDefaults(style.layer);
  if (layer) return layer[mode];
  return palette.entity;
}

function resolveDash(style) {
  if (style.dash && style.dash !== 'solid') {
    return style.dash === 'dashed' ? 'dashed' : style.dash === 'center' ? 'center' : 'hidden';
  }
  const layer = layerDefaults(style.layer);
  return layer ? layer.dash : 'solid';
}

function dashArray(dash, unit) {
  switch (dash) {
    case 'dashed':
      return `${n(6 * unit)} ${n(3 * unit)}`;
    case 'center':
      return `${n(18 * unit)} ${n(3 * unit)} ${n(3 * unit)} ${n(3 * unit)}`;
    case 'hidden':
      return `${n(4 * unit)} ${n(2 * unit)}`;
    default:
      return null;
  }
}

/**
 * Render a drawing to a standalone SVG document.
 * @param {object} drawing
 * @param {{ mode?: 'preview'|'paper', sheet?: boolean }} [options]
 */
export function renderSVG(drawing, options = {}) {
  const mode = options.mode === 'paper' ? 'paper' : 'preview';
  const palette = PALETTES[mode];
  const sheet = options.sheet !== undefined ? options.sheet : mode === 'paper';
  const bounds = drawingBounds(drawing);

  if (!bounds) {
    const width = 640;
    const height = 360;
    return {
      svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}">`
        + `<rect width="${width}" height="${height}" fill="${palette.bg}"/>`
        + `<text x="${width / 2}" y="${height / 2}" fill="${palette.text}" font-family="${FONT}" font-size="22" text-anchor="middle">空白图纸</text>`
        + '</svg>',
      width,
      height,
      unit: 1,
      pxWidth: width,
      pxHeight: height,
    };
  }

  const unit = bounds.unit;
  const pad = Math.max(1.5, bounds.diag * 0.055);
  const minX = bounds.minX - pad;
  const minY = bounds.minY - pad;
  const maxX = bounds.maxX + pad;
  const maxY = bounds.maxY + pad;
  const width = Math.max(maxX - minX, 1);
  const height = Math.max(maxY - minY, 1);
  const tx = (x) => x - minX;
  const ty = (y) => maxY - y;

  const pxWidth = Math.round(Math.min(1800, Math.max(820, width * (mode === 'preview' ? 6 : 4))));
  const pxHeight = Math.round((pxWidth * height) / width);

  const parts = [];
  parts.push(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${n(width)} ${n(height)}" width="${pxWidth}" height="${pxHeight}" role="img">`);
  parts.push(`<title>${xml(drawing.title || 'CAD 图纸')}</title>`);
  parts.push(`<rect x="0" y="0" width="${n(width)}" height="${n(height)}" fill="${palette.bg}"/>`);

  if (mode === 'preview') {
    const step = niceStep(Math.max(width, height) / 9);
    const grid = [];
    for (let x = Math.ceil(minX / step) * step; x <= maxX; x += step) {
      grid.push(`M${n(tx(x))} 0V${n(height)}`);
    }
    for (let y = Math.ceil(minY / step) * step; y <= maxY; y += step) {
      grid.push(`M0 ${n(ty(y))}H${n(width)}`);
    }
    if (grid.length > 0) {
      parts.push(`<path d="${grid.join('')}" fill="none" stroke="${palette.grid}" stroke-width="${n(Math.max(0.35, unit * 0.12))}"/>`);
    }
    const axes = [];
    if (minX <= 0 && maxX >= 0) axes.push(`M${n(tx(0))} 0V${n(height)}`);
    if (minY <= 0 && maxY >= 0) axes.push(`M0 ${n(ty(0))}H${n(width)}`);
    if (axes.length > 0) {
      parts.push(`<path d="${axes.map(d => d.replace(/^M/, 'M')).join('')}" fill="none" stroke="${palette.axis}" stroke-width="${n(Math.max(0.5, unit * 0.2))}" stroke-dasharray="${n(3 * unit)} ${n(2 * unit)}"/>`);
    }
  }

  if (sheet) {
    const inset = Math.max(1, pad * 0.45);
    parts.push(`<rect x="${n(inset)}" y="${n(inset)}" width="${n(width - inset * 2)}" height="${n(height - inset * 2)}" fill="none" stroke="${palette.frame}" stroke-width="${n(Math.max(0.35, unit * 0.16))}"/>`);
  }

  const strokes = [];
  const fills = [];
  const texts = [];

  const addStroke = (element) => strokes.push(element);
  const styleAttrs = (style, dashOverride) => {
    const color = resolveColor(style, mode, palette);
    const dash = dashArray(dashOverride ?? resolveDash(style), unit);
    const strokeWidth = Math.max((style.width ?? 0.35) * Math.max(unit, 0.55), 0.06);
    return `stroke="${color}" stroke-width="${n(strokeWidth)}"${dash ? ` stroke-dasharray="${dash}"` : ''}`;
  };

  for (const entity of drawing.entities) {
    for (const primitive of entityPrimitives(entity, unit)) {
      switch (primitive.kind) {
        case 'line':
          addStroke(`<line x1="${n(tx(primitive.a[0]))}" y1="${n(ty(primitive.a[1]))}" x2="${n(tx(primitive.b[0]))}" y2="${n(ty(primitive.b[1]))}" ${styleAttrs(primitive.style)}/>`);
          break;
        case 'polyline': {
          const points = primitive.points.map(([x, y]) => `${n(tx(x))},${n(ty(y))}`).join(' ');
          addStroke(primitive.closed
            ? `<polygon points="${points}" ${styleAttrs(primitive.style)}/>`
            : `<polyline points="${points}" fill="none" ${styleAttrs(primitive.style)}/>`);
          break;
        }
        case 'circle':
          addStroke(`<circle cx="${n(tx(primitive.c[0]))}" cy="${n(ty(primitive.c[1]))}" r="${n(primitive.r)}" ${styleAttrs(primitive.style)}/>`);
          break;
        case 'arc': {
          const points = sampleArc(primitive.c[0], primitive.c[1], primitive.r, primitive.start, primitive.end, 72)
            .map(([x, y]) => `${n(tx(x))},${n(ty(y))}`)
            .join(' ');
          addStroke(`<polyline points="${points}" fill="none" ${styleAttrs(primitive.style)}/>`);
          break;
        }
        case 'solid': {
          const points = primitive.points.map(([x, y]) => `${n(tx(x))},${n(ty(y))}`).join(' ');
          fills.push(`<polygon points="${points}" fill="${resolveColor(primitive.style, mode, palette)}" stroke="none"/>`);
          break;
        }
        case 'point': {
          const size = Math.max(1.2, 1.6 * unit);
          const cx = tx(primitive.p[0]);
          const cy = ty(primitive.p[1]);
          addStroke(`<path d="M${n(cx - size)} ${n(cy)}H${n(cx + size)}M${n(cx)} ${n(cy - size)}V${n(cy + size)}" ${styleAttrs(primitive.style)}/>`);
          break;
        }
        case 'text': {
          const color = resolveColor(primitive.style, mode, palette);
          const anchor = primitive.align === 'center' ? 'middle' : primitive.align === 'right' ? 'end' : 'start';
          const fontSize = primitive.height * 1.38;
          const rotation = primitive.rotation ? ` transform="rotate(${n(-primitive.rotation)} ${n(tx(primitive.p[0]))} ${n(ty(primitive.p[1]))})"` : '';
          texts.push(`<text x="${n(tx(primitive.p[0]))}" y="${n(ty(primitive.p[1]))}" fill="${color}" font-family="${FONT}" font-size="${n(fontSize)}" text-anchor="${anchor}"${rotation}>${xml(primitive.text)}</text>`);
          break;
        }
        default:
          break;
      }
    }
  }

  parts.push(`<g fill="none" stroke-linecap="round" stroke-linejoin="round">${strokes.join('')}</g>`);
  parts.push(`<g>${fills.join('')}</g>`);
  parts.push(`<g>${texts.join('')}</g>`);
  parts.push('</svg>');

  return {
    svg: parts.join(''),
    width,
    height,
    unit,
    pxWidth,
    pxHeight,
  };
}
