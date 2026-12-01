window.__ModuleLoader__.load({
  id: '@local/dsh-cad',
  factory(require) {
    const React = require('react');
    const h = React.createElement;

    const NS = 'cad';
    const DICTS = {
      en: {
        zoomIn: 'Zoom in',
        zoomOut: 'Zoom out',
        resetZoom: 'Reset zoom',
        copyPath: 'Copy path',
        copied: 'Copied',
        copyFailed: 'Copy failed',
        download: 'Download SVG',
        fallbackTitle: 'CAD drawing',
        fallbackBody: 'Preview is unavailable for this result. The DXF/SVG files are still in the workspace cad/ folder.',
      },
      zh: {
        zoomIn: '放大',
        zoomOut: '缩小',
        resetZoom: '复位缩放',
        copyPath: '复制路径',
        copied: '已复制',
        copyFailed: '复制失败',
        download: '下载 SVG',
        fallbackTitle: 'CAD 图纸',
        fallbackBody: '这条结果没有可显示的预览；DXF/SVG 文件仍已写入工作区 cad/ 目录。',
      },
    };

    let translate = (key) => key;
    function t(key) {
      const value = translate(key);
      return typeof value === 'string' && value !== key ? value : key;
    }

    class Boundary extends React.Component {
      constructor(props) {
        super(props);
        this.state = { failed: false };
      }

      static getDerivedStateFromError() {
        return { failed: true };
      }

      componentDidCatch(error) {
        console.error('[dsh-cad] tool card failed', error);
      }

      render() {
        if (this.state.failed) return this.props.fallback;
        return this.props.children;
      }
    }

    const CARD_CSS = `
.cadcard{font-family:inherit;color:var(--dsw-alias-label-primary);border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);border-radius:12px;padding:10px 10px 8px;max-width:100%}
.cadcard-head{display:flex;align-items:baseline;justify-content:space-between;gap:10px;flex-wrap:wrap;padding:0 2px 8px}
.cadcard-title{font-size:13px;font-weight:600;line-height:1.35;letter-spacing:.1px}
.cadcard-meta{font-size:11px;color:var(--dsw-alias-label-secondary);white-space:nowrap}
.cadcard-view{position:relative;border:1px solid var(--dsw-alias-border-l1);border-radius:9px;background:#0a1622;overflow:hidden}
.cadcard-scroll{overflow:auto;max-height:640px}
.cadcard-svg{display:flex;justify-content:center;align-items:flex-start;min-width:100%}
.cadcard-svg svg{display:block;width:auto;height:auto;max-width:100%;max-height:min(62vh,580px)}
.cadcard-svg.zoomed svg{width:100%;max-width:none;max-height:none}
.cadcard-zoom{position:absolute;top:6px;right:6px;display:flex;gap:2px;padding:2px;border-radius:7px;background:rgba(10,22,34,.78);border:1px solid rgba(148,163,184,.28);backdrop-filter:blur(4px)}
.cadcard-btn{appearance:none;border:0;background:transparent;color:#cbd5e1;font:inherit;font-size:12px;line-height:1;min-width:24px;height:24px;padding:0 5px;border-radius:5px;cursor:pointer;display:inline-flex;align-items:center;justify-content:center}
.cadcard-btn:hover{background:rgba(148,163,184,.2);color:#f8fafc}
.cadcard-foot{display:flex;align-items:center;gap:8px;justify-content:space-between;padding:7px 2px 0;flex-wrap:wrap}
.cadcard-path{font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:10.5px;color:var(--dsw-alias-label-secondary);word-break:break-all;flex:1 1 240px;min-width:0}
.cadcard-actions{display:flex;gap:6px;flex:0 0 auto}
.cadcard-action{appearance:none;border:1px solid var(--dsw-alias-border-l1);background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:11px;line-height:1.2;padding:4px 7px;border-radius:6px;cursor:pointer}
.cadcard-action:hover{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary)}
.cadcard-fallback{font-size:12px;color:var(--dsw-alias-label-secondary);line-height:1.5}
`;

    function StyleTag() {
      return h('style', null, CARD_CSS);
    }

    function CadCard(props) {
      const meta = props.meta;
      const [zoom, setZoom] = React.useState(1);
      const [copied, setCopied] = React.useState('');
      const timer = React.useRef(null);

      React.useEffect(() => () => {
        if (timer.current) clearTimeout(timer.current);
      }, []);

      const dxfPath = meta && meta.files && typeof meta.files.dxf === 'string' ? meta.files.dxf : '';
      const zoomBy = (delta) => setZoom((value) => Math.min(4, Math.max(1, Math.round((value + delta) * 10) / 10)));

      const copyPath = async () => {
        if (!dxfPath) return;
        try {
          await navigator.clipboard.writeText(dxfPath);
          setCopied(t('copied'));
        } catch {
          setCopied(t('copyFailed'));
        }
        if (timer.current) clearTimeout(timer.current);
        timer.current = setTimeout(() => setCopied(''), 1600);
      };

      const download = () => {
        if (!meta || typeof meta.svg !== 'string') return;
        const safe = String(meta.title || 'cad').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-');
        const blob = new Blob([meta.svg], { type: 'image/svg+xml;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement('a');
        anchor.href = url;
        anchor.download = `${safe}.svg`;
        document.body.appendChild(anchor);
        anchor.click();
        anchor.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1500);
      };

      return h('div', { className: 'cadcard', 'data-dsh-cad-card': 'true' },
        h(StyleTag),
        h('div', { className: 'cadcard-head' },
          h('div', { className: 'cadcard-title' }, String(meta && meta.title ? meta.title : 'CAD')),
          h('div', { className: 'cadcard-meta' }, String(meta && meta.summary ? meta.summary : '')),
        ),
        h('div', { className: 'cadcard-view' },
          h('div', { className: 'cadcard-scroll' },
            h('div', {
              className: zoom > 1 ? 'cadcard-svg zoomed' : 'cadcard-svg',
              style: { width: `${zoom * 100}%` },
              dangerouslySetInnerHTML: { __html: meta.svg },
            }),
          ),
          h('div', { className: 'cadcard-zoom' },
            h('button', { className: 'cadcard-btn', type: 'button', onClick: () => zoomBy(-0.5), title: t('zoomOut'), 'aria-label': t('zoomOut') }, '−'),
            h('button', { className: 'cadcard-btn', type: 'button', onClick: () => setZoom(1), title: t('resetZoom'), 'aria-label': t('resetZoom') }, '⟲'),
            h('button', { className: 'cadcard-btn', type: 'button', onClick: () => zoomBy(0.5), title: t('zoomIn'), 'aria-label': t('zoomIn') }, '+'),
          ),
        ),
        h('div', { className: 'cadcard-foot' },
          h('div', { className: 'cadcard-path', title: dxfPath }, dxfPath),
          h('div', { className: 'cadcard-actions' },
            h('button', { className: 'cadcard-action', type: 'button', onClick: copyPath, disabled: !dxfPath }, copied || t('copyPath')),
            h('button', { className: 'cadcard-action', type: 'button', onClick: download }, t('download')),
          ),
        ),
      );
    }

    function Fallback(props) {
      return h('div', { className: 'cadcard' },
        h(StyleTag),
        h('div', { className: 'cadcard-title' }, t('fallbackTitle')),
        h('div', { className: 'cadcard-fallback' }, t('fallbackBody')),
      );
    }

    function CadToolView(props) {
      const meta = props && props.block && props.block.meta;
      const usable = meta && typeof meta.svg === 'string' && meta.svg.indexOf('<svg') !== -1;
      return h(Boundary, { fallback: h(Fallback, null) }, usable ? h(CadCard, { meta }) : h(Fallback, null));
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        const disposers = [];
        try {
          const locale = ctx.get('locale');
          if (locale && typeof locale.register === 'function') {
            for (const [lang, dict] of Object.entries(DICTS)) {
              try {
                disposers.push(locale.register(NS, lang, dict));
              } catch (error) {
                console.warn('[dsh-cad] locale registration failed', lang, error);
              }
            }
            if (typeof locale.bind === 'function') translate = locale.bind(NS);
          }
        } catch (error) {
          console.warn('[dsh-cad] locale service unavailable', error);
        }

        try {
          disposers.push(ctx.slots.inject('tool.call.toolview', () => ctx.slots.register({
            name: 'tool.call.toolview',
            key: 'cad_draw',
          }, CadToolView)));
        } catch (error) {
          console.error('[dsh-cad] tool view registration failed', error);
        }

        return () => {
          for (const dispose of disposers.reverse()) {
            try {
              dispose();
            } catch (error) {
              console.warn('[dsh-cad] dispose failed', error);
            }
          }
        };
      },
    };
  },
});
