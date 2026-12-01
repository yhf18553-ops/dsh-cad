import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  applyDraw,
  createDrawing,
  drawingStats,
  slugify,
} from '../lib/engine.js';
import { renderDXF } from '../lib/dxf.js';
import { renderSVG } from '../lib/svg.js';

const here = dirname(fileURLToPath(import.meta.url));
const outDir = join(here, 'out');

function sampleDrawing() {
  const drawing = createDrawing('安装板');
  applyDraw(drawing, {
    commands: [
      'title 安装板',
      'layer OUTLINE',
      'line 8,0 112,0',
      'arc 112,8 8 270 360',
      'line 120,8 120,72',
      'arc 112,72 8 0 90',
      'line 112,80 8,80',
      'arc 8,72 8 90 180',
      'line 0,72 0,8',
      'arc 8,8 8 180 270',
      'circle 20,20 4',
      'circle 100,20 4',
      'circle 20,60 4',
      'circle 100,60 4',
      'circle 60,40 14',
      'layer CENTER',
      'line 15,20 25,20',
      'line 20,15 20,25',
      'line 95,20 105,20',
      'line 100,15 100,25',
      'line 15,60 25,60',
      'line 20,55 20,65',
      'line 95,60 105,60',
      'line 100,55 100,65',
      'line 46,40 74,40',
      'line 60,26 60,54',
      'layer DIM',
      'dim 0,0 120,0 -16 horizontal "120"',
      'dim 120,0 120,80 16 vertical "80"',
      'layer TEXT',
      'text 0,92 "安装板 120×80" 5',
    ].join('\n'),
  });
  return drawing;
}

function checkDXF(dxf) {
  const lines = dxf.split('\r\n');
  assert.equal(lines.at(-1), '', 'DXF ends with CRLF');
  const pairs = [];
  for (let i = 0; i < lines.length - 1; i += 2) {
    pairs.push([lines[i], lines[i + 1]]);
  }
  assert.ok(pairs.length > 20);
  assert.deepEqual(pairs[0], ['0', 'SECTION']);
  assert.deepEqual(pairs[1], ['2', 'HEADER']);

  const sections = pairs.filter(([code, value]) => code === '0' && value === 'SECTION').length;
  const ends = pairs.filter(([code, value]) => code === '0' && value === 'ENDSEC').length;
  assert.equal(sections, ends, 'every SECTION closes');
  assert.equal(pairs.at(-1)[1], 'EOF');

  const start = pairs.findIndex(([code, value]) => code === '2' && value === 'ENTITIES');
  assert.ok(start > 0, 'ENTITIES section exists');
  const end = pairs.findIndex((pair, index) => index > start && pair[0] === '0' && pair[1] === 'ENDSEC');
  const entities = pairs.slice(start + 1, end).filter(([code]) => code === '0');
  assert.ok(entities.length >= 18, `entity count ${entities.length}`);
  for (const [, type] of entities) {
    assert.ok(['LINE', 'POLYLINE', 'VERTEX', 'SEQEND', 'CIRCLE', 'ARC', 'TEXT', 'SOLID', 'POINT'].includes(type), `unexpected entity ${type}`);
  }

  const text = dxf;
  assert.ok(text.includes('\r\nCIRCLE\r\n'));
  assert.ok(text.includes('\r\nARC\r\n'));
  assert.ok(text.includes('\r\nTEXT\r\n'));
  assert.ok(text.includes('\r\nSOLID\r\n'), 'dimension arrowheads use SOLID');
  assert.ok(text.includes('\r\nLAYER\r\n'));
  assert.ok(text.includes('\r\nCENTER\r\n'));
  assert.ok(text.includes('\r\nDIM\r\n'));
  assert.ok(!/NaN|Infinity|undefined/.test(text), 'DXF has no broken numbers');
}

function checkSVG(svg) {
  assert.ok(svg.startsWith('<svg'), 'SVG root');
  assert.ok(svg.endsWith('</svg>'), 'SVG closes');
  assert.equal((svg.match(/<svg/g) ?? []).length, 1);
  assert.ok(svg.includes('<circle'), 'circle rendered');
  assert.ok(svg.includes('<text'), 'text rendered');
  assert.ok(svg.includes('stroke-dasharray'), 'dashed layer rendered');
  assert.ok(svg.includes('<polygon'), 'solid rendered');
  assert.ok(svg.includes('安装板'), 'CJK text kept');
  assert.ok(!/NaN|undefined/.test(svg), 'SVG has no broken numbers');
}

const drawing = sampleDrawing();
const stats = drawingStats(drawing);
assert.ok(stats.count >= 20, `entities ${stats.count}`);
assert.ok(stats.layers.includes('OUTLINE'));
assert.ok(stats.layers.includes('CENTER'));
assert.ok(stats.layers.includes('DIM'));
assert.ok(stats.width > 120 && stats.width < 180, `width ${stats.width}`);
assert.ok(stats.height > 90 && stats.height < 150, `height ${stats.height}`);

const dxf = renderDXF(drawing);
checkDXF(dxf.dxf);

const preview = renderSVG(drawing, { mode: 'preview', sheet: false });
const paper = renderSVG(drawing, { mode: 'paper', sheet: true });
checkSVG(preview.svg);
checkSVG(paper.svg);

// Dimensions must measure real geometry, not a made-up label.
const d = createDrawing('dim-check');
applyDraw(d, { commands: 'rect 0,0 120,80\ndim 0,0 120,0 12 horizontal' });
const dimSvg = renderSVG(d, { mode: 'paper' });
assert.ok(dimSvg.svg.includes('>120</text>'), 'auto dimension label is 120');

// Aligned dimension text is the measured length (100 for a 60-80-100 triangle).
applyDraw(d, { commands: 'dim 0,0 60,80 15 aligned' });
const aligned = renderSVG(d, { mode: 'paper' });
assert.ok(aligned.svg.includes('>100</text>'), 'aligned dimension label is 100');

// Entity JSON path with center-aligned text.
const jsonDrawing = createDrawing('json');
applyDraw(jsonDrawing, {
  entities: [
    { type: 'polyline', points: [[0, 0], [40, 0], [40, 25], [0, 25]], closed: true },
    { type: 'text', p: [20, 30], text: '中心', height: 4, align: 'center' },
  ],
});
assert.equal(drawingStats(jsonDrawing).count, 2);
const jsonDxf = renderDXF(jsonDrawing).dxf;
assert.ok(jsonDxf.includes('\r\nPOLYLINE\r\n'), 'closed polyline emitted');
assert.ok(jsonDxf.includes('\r\nSEQEND\r\n'));
assert.equal((jsonDxf.match(/VERTEX/g) ?? []).length, 4);

// Invalid input is rejected with a line number and does not need to be atomic here.
assert.throws(() => applyDraw(createDrawing('x'), { commands: 'line 0,0\ntitle x' }), /第 1 行/);
assert.throws(() => applyDraw(createDrawing('x'), { commands: 'wrong 0,0' }), /不支持的命令/);
assert.throws(() => applyDraw(createDrawing('x'), { commands: 'circle 0,0 0' }), /必须大于 0/);

// Empty drawing still renders a placeholder instead of throwing.
const empty = renderSVG(createDrawing(''));
assert.ok(empty.svg.includes('空白图纸'));

assert.equal(slugify('法兰盘 A/B'), '法兰盘-A-B');
assert.equal(slugify('   '), 'drawing');

await mkdir(outDir, { recursive: true });
await writeFile(join(outDir, 'paper.svg'), paper.svg, 'utf8');
await writeFile(join(outDir, 'preview.svg'), preview.svg, 'utf8');
await writeFile(join(outDir, 'flange.dxf'), dxf.dxf, 'utf8');
await writeFile(join(outDir, 'preview.html'), `<!doctype html>
<html><head><meta charset="utf-8"><style>
html,body{margin:0;background:#0a1622}
.wrap{padding:28px;max-width:1060px;margin:0 auto}
.card{border:1px solid #1e3a52;border-radius:12px;background:#0f1c2b;padding:12px}
.title{color:#e6f2ff;font:600 15px/1.4 "Microsoft YaHei",sans-serif;margin:0 0 8px}
.meta{color:#8fb3cc;font:12px/1.4 "Microsoft YaHei",sans-serif;margin:0 0 10px}
</style></head><body><div class="wrap"><div class="card">
<div class="title">${drawing.title}</div><div class="meta">${stats.count} 实体 · ${Math.round(stats.width)} × ${Math.round(stats.height)} mm</div>
${preview.svg}
</div></div></body></html>`, 'utf8');

console.log(JSON.stringify({
  entities: stats.count,
  layers: stats.layers,
  size: [Math.round(stats.width * 10) / 10, Math.round(stats.height * 10) / 10],
  svgBytes: preview.svg.length,
  dxfBytes: dxf.dxf.length,
  outDir,
}, null, 2));
