# CAD 工程绘图（DeepSeek Harness 插件）

让 DeepSeek 直接“动手画图”的 Harness 插件：模型调用 `cad_draw` 写 CAD 命令，插件生成**真实比例的二维工程图**，在聊天工具卡片里直接预览，并自动导出 DXF / SVG / JSON。

- **聊天内实时预览**：工具卡片渲染矢量图，可缩放、复制路径、下载 SVG。
- **DXF R12 导出**：AutoCAD、中望CAD、浩辰、CAXA、LibreCAD、QCAD、FreeCAD 等都能打开。
- **工程标注**：`dim` 命令自动生成尺寸线、箭头和实测数字（水平 / 垂直 / 平行）。
- **图层与线型**：`OUTLINE`、`CENTER`、`HIDDEN`、`DIM`、`TEXT`，也支持自定义图层。
- **每会话一张图纸**：追加式绘制，`replace:true` 重画；导出限制在工作区内，和文件工具的安全边界一致。

## 使用

装好后直接对 DeepSeek 说：

> 画一个 120×80 的安装板，四角 R8 圆角，中心 Ø20 孔，四角 Ø7 安装孔，标注总长总宽。

模型会调用 `cad_draw`，聊天里出现图纸卡片，同时生成：

```
<工作区>/cad/安装板.dxf
<工作区>/cad/安装板.svg
<工作区>/cad/安装板.json
```

要换路径或在 CAD 里打开：

> 把这张图导出到 output/，并用 CAD 打开。

对应 `cad_export({ path: "output/安装板.dxf", open: true })`。

## 命令参考

`commands` 每行一条，`#` 开头是注释：

| 命令 | 说明 |
| --- | --- |
| `line x1,y1 x2,y2` | 直线 |
| `rect x1,y1 x2,y2` | 矩形（两个对角点） |
| `circle cx,cy r` | 圆 |
| `arc cx,cy r 起始角 终止角` | 圆弧，逆时针，角度制 |
| `ellipse cx,cy rx ry [旋转角]` | 椭圆（折线拟合） |
| `polyline x1,y1 x2,y2 ... [closed]` | 折线 / 闭合多边形 |
| `point x,y` | 点 |
| `solid x1,y1 x2,y2 x3,y3` | 实心三角形（剖面箭头等） |
| `text x,y "内容" [字高] [旋转角]` | 单行文字 |
| `dim x1,y1 x2,y2 [偏移] [horizontal\|vertical\|aligned] ["文字"]` | 尺寸标注 |
| `layer NAME` | 切换后续图元图层（ASCII 名称） |
| `color #rrggbb` | 切换后续图元颜色 |
| `width 0.35` | 切换后续图元线宽（mm） |
| `dash solid\|dashed\|center\|hidden` | 切换后续图元线型 |
| `title 名称` | 设置图纸标题 |
| `units mm\|cm\|m\|in` | 设置单位 |

坐标单位 mm，原点左下，X 向右、Y 向上。默认字高 3.5、线宽 0.35。

也可以传 `entities` JSON 数组，字段与命令一致：

```json
{ "type": "line", "a": [0, 0], "b": [100, 0] }
```

## 安装状态

本插件以本地 bundle 形式安装在当前 profile（`desktop`），源码位于工作区的 `dsh-cad/`。修改 `lib/*.js` 或 `index.js` 后重新加载对应会话即可生效；改 `client.js` 需要重启 Harness（或等 Client bundle 重建）。

## 已知限制

- DXF 是 R12 格式，文字按 UTF-8 写入。现代 CAD/查看器一般正常；个别老版本 R12 读取器按 ANSI 代码页解释，中文标注可能乱码——聊天里的 SVG 预览不受影响。
- 未使用 AutoCAD COM 自动化：本机未安装 AutoCAD。插件导出标准 DXF，`cad_export({ open: true })` 会用系统默认程序打开，装了 CAD 就会在 CAD 界面中打开。
- 只支持二维；样条曲线、填充、块/属性、标注样式等高级 DXF 特性未实现。
- 导出路径被限制在会话工作区内。
