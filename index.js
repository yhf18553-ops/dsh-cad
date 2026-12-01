/**
 * Host half of the CAD bundle: registers `cad_draw` / `cad_export`, teaches the
 * model the command DSL, keeps one drawing per Session, and writes the DXF /
 * SVG / JSON artifacts into the workspace.
 */

import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { spawn } from 'node:child_process';

import {
  applyDraw,
  createDrawing,
  drawingLabel,
  drawingStats,
  slugify,
} from './lib/engine.js';
import { renderDXF } from './lib/dxf.js';
import { renderSVG } from './lib/svg.js';

export const name = '@local/dsh-cad';
export const inject = ['systemPrompt'];

const MAX_PREVIEW_CHARS = 180_000;

/** One live drawing per Session id. */
const drawings = new Map();

function sessionKey(agent) {
  return agent && agent.id ? String(agent.id) : 'anonymous';
}

function cloneDrawing(drawing) {
  return JSON.parse(JSON.stringify(drawing));
}

function round(value) {
  return Math.round(value * 10) / 10;
}

async function workingDirectoryOf(ctx, agent) {
  try {
    const service = ctx.get('workingDirectory');
    if (service && agent) {
      const dir = await service.ensure(agent);
      if (typeof dir === 'string' && dir.trim() !== '') return dir;
    }
  } catch {
    // Fall through to the process directory.
  }
  return process.cwd();
}

function isInside(parent, child) {
  const rel = relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

/** Keep exports inside the Session workspace, like the file tools. */
function safeTargetPath(cwd, requested) {
  const target = isAbsolute(requested) ? resolve(requested) : resolve(cwd, requested);
  if (!isInside(cwd, target)) {
    throw new Error(`只能导出到工作区目录内（${cwd}），收到：${requested}`);
  }
  return target;
}

function artifactSource(drawing) {
  return {
    v: drawing.v,
    title: drawing.title,
    units: drawing.units,
    entities: drawing.entities,
    cursor: drawing.cursor,
  };
}

async function writeArtifacts(drawing, folder, stem) {
  await mkdir(folder, { recursive: true });
  const base = join(folder, stem);
  const svg = renderSVG(drawing, { mode: 'paper', sheet: true });
  const dxf = renderDXF(drawing);
  const files = {
    dxf: `${base}.dxf`,
    svg: `${base}.svg`,
    json: `${base}.json`,
  };
  await Promise.all([
    writeFile(files.dxf, dxf.dxf, 'utf8'),
    writeFile(files.svg, svg.svg, 'utf8'),
    writeFile(files.json, JSON.stringify(artifactSource(drawing), null, 2), 'utf8'),
  ]);
  return files;
}

function previewMeta(drawing, files) {
  const stats = drawingStats(drawing);
  const preview = renderSVG(drawing, { mode: 'preview', sheet: false });
  const title = drawing.title || 'CAD 图纸';
  return {
    v: 1,
    title,
    units: drawing.units,
    count: stats.count,
    layers: stats.layers,
    width: round(stats.width),
    height: round(stats.height),
    summary: `${stats.count} 实体 · ${round(stats.width)} × ${round(stats.height)} ${drawing.units}`,
    svg: preview.svg.length <= MAX_PREVIEW_CHARS ? preview.svg : null,
    files: files ? { dxf: files.dxf, svg: files.svg } : null,
  };
}

function summaryText(drawing, files, fileError) {
  const stats = drawingStats(drawing);
  const lines = [
    `[cad] 已绘制：${drawingLabel(drawing)}`,
    `实体 ${stats.count} · 图层 ${stats.layers.join(', ') || '—'} · 内容尺寸 ${round(stats.width)} × ${round(stats.height)} ${drawing.units}`,
  ];
  if (files) {
    lines.push(`文件（已自动导出）：${files.dxf}`);
    lines.push(`                      ${files.svg}`);
    lines.push('预览已内嵌在聊天工具卡片中。');
  } else if (fileError) {
    lines.push(`文件未导出：${fileError}`);
  }
  lines.push('如需指定导出路径或用系统 CAD 打开，调用 cad_export。');
  return lines.join('\n');
}

const DRAW_COMMANDS_HELP = [
  'line x1,y1 x2,y2',
  'rect x1,y1 x2,y2',
  'circle cx,cy r',
  'arc cx,cy r startDeg endDeg',
  'ellipse cx,cy rx ry [rotationDeg]',
  'polyline x1,y1 x2,y2 ... [closed]',
  'point x,y',
  'solid x1,y1 x2,y2 x3,y3 [x4,y4]',
  'text x,y "内容" [height] [rotationDeg]',
  'dim x1,y1 x2,y2 [offset] [horizontal|vertical|aligned] ["label"]',
  'layer NAME | color #rrggbb | width 0.35 | dash solid|dashed|center|hidden',
  'title 名称 | units mm|cm|m|in',
].join('；');

function createDrawTool(ctx) {
  return {
    name: 'cad_draw',
    description:
      '在当前会话的 CAD 图纸上绘制二维工程图（单位 mm，Y 向上），返回绘制摘要，并在聊天工具卡片中显示矢量预览；'
      + '同时自动把 DXF（可在 AutoCAD / 中望CAD / CAXA 打开）、SVG 和 JSON 源文件写入工作区 cad/ 目录。'
      + `commands 每行一条命令：${DRAW_COMMANDS_HELP}。`
      + '重复调用是追加绘制，replace:true 清空后重画。大图或程序化生成也可用 entities JSON 数组（字段与命令一致：type/a/b/c/r/points/text/dim...）。',
    parameters: {
      type: 'object',
      properties: {
        commands: {
          type: 'string',
          description: 'CAD 命令脚本，每行一条，例如 "rect 0,0 120,80" 或 "dim 0,0 120,0 14 horizontal"；# 开头为注释。',
        },
        entities: {
          type: 'array',
          items: { type: 'object' },
          description: '可选 JSON 实体数组，例如 {"type":"line","a":[0,0],"b":[100,0]}；与 commands 可同时使用。',
        },
        title: { type: 'string', description: '图纸标题（也用于导出文件名），例如 "法兰盘"。' },
        units: { type: 'string', enum: ['mm', 'cm', 'm', 'in'], description: '图纸单位，默认 mm。' },
        replace: { type: 'boolean', description: 'true 时清空当前图纸后重画；默认 false 追加。' },
        layer: { type: 'string', description: '本次绘制的默认图层，例如 CENTER、DIM。' },
        color: { type: 'string', description: '默认颜色，#rrggbb 或 red/cyan/blue 等。' },
        width: { type: 'number', description: '默认线宽（mm），默认 0.35。' },
        dash: { type: 'string', enum: ['solid', 'dashed', 'center', 'hidden'], description: '默认线型。' },
      },
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          summary: { type: 'string' },
          preview: { type: 'object' },
        },
        required: ['summary'],
        additionalProperties: true,
      },
      render(_args, value) {
        const textValue = value && typeof value === 'object' && typeof value.summary === 'string'
          ? value.summary
          : String(value ?? '');
        return [{ type: 'text', text: textValue }];
      },
      presentationMeta(_args, value) {
        if (value && typeof value === 'object' && value.preview && typeof value.preview === 'object') {
          return value.preview;
        }
        return null;
      },
    },
    async execute(args, exec) {
      const input = args && typeof args === 'object' && !Array.isArray(args) ? args : {};
      const key = sessionKey(exec.agent);
      const current = drawings.get(key);
      const draft = input.replace === true ? createDrawing(input.title ?? '') : cloneDrawing(current ?? createDrawing());

      applyDraw(draft, input);
      if (draft.entities.length === 0) {
        throw new Error('图纸为空：请在 commands 或 entities 中至少提供一个图元。');
      }
      drawings.set(key, draft);

      const cwd = await workingDirectoryOf(ctx, exec.agent);
      const stem = slugify(draft.title || 'drawing');
      let files = null;
      let fileError = null;
      try {
        files = await writeArtifacts(draft, join(cwd, 'cad'), stem);
      } catch (error) {
        fileError = error instanceof Error ? error.message : String(error);
      }

      const preview = previewMeta(draft, files);
      return {
        summary: summaryText(draft, files, fileError),
        preview,
      };
    },
    presentCall(args) {
      const title = args && typeof args === 'object' && typeof args.title === 'string' && args.title.trim()
        ? args.title.trim()
        : 'CAD 工程图';
      return { card: 'generic', title: `绘制 ${title}`, kind: 'other' };
    },
    presentResult() {
      return { card: 'generic', title: 'CAD 图纸' };
    },
  };
}

function openWithSystem(file) {
  const platform = process.platform;
  const command = platform === 'win32' ? 'cmd.exe' : platform === 'darwin' ? 'open' : 'xdg-open';
  const args = platform === 'win32' ? ['/c', 'start', '', file] : [file];
  const child = spawn(command, args, { detached: true, stdio: 'ignore', windowsHide: true });
  child.unref();
}

function createExportTool(ctx) {
  return {
    name: 'cad_export',
    description:
      '导出当前会话的 CAD 图纸。默认导出 DXF + SVG 到工作区 cad/ 目录；可指定 path（只允许工作区内的文件或目录）与 format，'
      + 'open:true 会用系统默认程序打开 DXF（安装了 CAD 时即在其界面中打开）。',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '导出文件或目录，例如 "output/法兰盘.dxf"；相对路径基于工作区。默认 “cad/<标题>.dxf”。' },
        format: { type: 'string', enum: ['dxf', 'svg', 'both'], description: '导出格式，默认 both。' },
        open: { type: 'boolean', description: '导出后用系统默认程序打开 DXF，默认 false。' },
      },
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: { summary: { type: 'string' } },
        required: ['summary'],
        additionalProperties: true,
      },
      render(_args, value) {
        return [{ type: 'text', text: value && typeof value === 'object' ? String(value.summary ?? '') : String(value ?? '') }];
      },
    },
    async execute(args, exec) {
      const input = args && typeof args === 'object' && !Array.isArray(args) ? args : {};
      const key = sessionKey(exec.agent);
      const drawing = drawings.get(key);
      if (!drawing || drawing.entities.length === 0) {
        throw new Error('当前会话还没有图纸，请先调用 cad_draw 绘制。');
      }

      const cwd = await workingDirectoryOf(ctx, exec.agent);
      const format = input.format === 'dxf' || input.format === 'svg' ? input.format : 'both';
      const stem = slugify(drawing.title || 'drawing');
      const requested = typeof input.path === 'string' && input.path.trim() !== '' ? input.path.trim() : null;

      let targetBase;
      let chosen = format;
      if (requested) {
        const target = safeTargetPath(cwd, requested);
        if (/\.dxf$/i.test(target)) {
          targetBase = target.replace(/\.dxf$/i, '');
          chosen = 'dxf';
        } else if (/\.svg$/i.test(target)) {
          targetBase = target.replace(/\.svg$/i, '');
          chosen = 'svg';
        } else {
          targetBase = join(target, stem);
        }
      } else {
        targetBase = join(cwd, 'cad', stem);
      }

      await mkdir(dirname(targetBase), { recursive: true });
      const written = [];
      let dxfFile = null;
      if (chosen === 'dxf' || chosen === 'both') {
        dxfFile = `${targetBase}.dxf`;
        await writeFile(dxfFile, renderDXF(drawing).dxf, 'utf8');
        written.push(dxfFile);
      }
      if (chosen === 'svg' || chosen === 'both') {
        const svg = renderSVG(drawing, { mode: 'paper', sheet: true });
        const svgFile = `${targetBase}.svg`;
        await writeFile(svgFile, svg.svg, 'utf8');
        written.push(svgFile);
      }

      let opened = false;
      if (input.open === true && dxfFile) {
        try {
          openWithSystem(dxfFile);
          opened = true;
        } catch (error) {
          const reason = error instanceof Error ? error.message : String(error);
          throw new Error(`文件已导出，但打开失败：${reason}。可手动打开 ${dxfFile}`);
        }
      }

      const stats = drawingStats(drawing);
      const lines = [
        `[cad] 已导出：${drawingLabel(drawing)}`,
        `实体 ${stats.count} · 尺寸 ${round(stats.width)} × ${round(stats.height)} ${drawing.units}`,
        ...written.map(file => `文件：${file}`),
      ];
      if (opened) lines.push('已请求系统默认程序打开 DXF。');
      return { summary: lines.join('\n') };
    },
    presentCall() {
      return { card: 'generic', title: '导出 CAD 图纸', kind: 'other' };
    },
    presentResult() {
      return { card: 'generic', title: '导出 CAD 图纸' };
    },
  };
}

const CAD_PROMPT = `## CAD 工程图（cad_draw / cad_export）
你可以直接画二维工程图：cad_draw 把图元写入当前会话的图纸，聊天工具卡片会显示矢量预览，同时自动导出 DXF/SVG 到工作区 cad/ 目录；用户要文件、要指定路径或要在 CAD 里打开时用 cad_export。

坐标单位 mm，原点在左下，X 向右、Y 向上；默认字高 3.5、线宽 0.35。内置图层：OUTLINE（轮廓）、CENTER（中心线）、HIDDEN（虚线）、DIM（标注）、TEXT（文字）。
commands 每行一条命令（可先用 layer/color/width/dash 设置后续样式）：
- line x1,y1 x2,y2；rect x1,y1 x2,y2；circle cx,cy r；arc cx,cy r 起始角 终止角（逆时针，单位度）；ellipse cx,cy rx ry [旋转角]
- polyline x1,y1 x2,y2 ... [closed]；point x,y；solid x1,y1 x2,y2 x3,y3
- text x,y "内容" [字高] [旋转角]
- dim x1,y1 x2,y2 [偏移] [horizontal|vertical|aligned] ["标注文字"]（自动画尺寸线、箭头和数字）
- title 名称；units mm|cm|m|in
规则：
1. 一次调用尽量画完整张图（几十条命令没问题）；重复调用是追加，replace:true 清空重画。
2. 尺寸必须与几何一致：先算坐标再写 dim；标注文字默认自动取实测长度，不要编造数字。偏移量为正表示标在 X 轴上方 / Y 轴右侧，为负表示下方 / 左侧；总体尺寸标在零件外侧（下方用负偏移，右侧用正偏移）。
3. 工程图应有标题、主要轮廓、必要的中线/虚线，以及总体长宽方向的 dim；文字放在空白处，避免压线。
4. 用户只说要“画个图”时，默认画一张比例正确、带关键尺寸的二维工程图；完成后用一两句话说明关键尺寸和文件位置，不要贴 SVG/DXF 源码。
5. 用户要打开 CAD：cad_export({ open: true }) 会用系统默认程序打开 DXF。`;

export function apply(ctx) {
  ctx.systemPrompt.section({
    name: 'cad:drafting',
    order: 620,
    text: CAD_PROMPT,
  });

  ctx.inject(['tools'], (toolsCtx) => {
    toolsCtx.effect(function* registerCadTools() {
      yield toolsCtx.tools.register(createDrawTool(ctx));
      yield toolsCtx.tools.register(createExportTool(ctx));
    }, 'dsh-cad: cad tools');
  });
}
