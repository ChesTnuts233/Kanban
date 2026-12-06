const http = require('node:http');
const crypto = require('node:crypto');
const { parseHTML } = require('linkedom');
const { sanitizeStyleText } = require('./html.cjs');
const { buildHtml } = require('./export.cjs');

const VOID_TAGS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img',
  'input', 'link', 'meta', 'param', 'source', 'track', 'wbr'
]);

const PREVIEW_CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline' https: http:; img-src data: blob: https: http:; font-src data: https: http:; connect-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

function escapeText(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function escapeAttr(value) {
  return escapeText(value).replace(/"/g, '&quot;');
}

function normalizeStyleMap(style) {
  if (!style) return '';
  if (typeof style === 'string') return style.trim();
  if (typeof style !== 'object' || Array.isArray(style)) return '';
  return Object.entries(style)
    .filter(([k, v]) => /^[a-zA-Z-]+$/.test(k) && v !== undefined && v !== null && String(v).trim() !== '')
    .map(([k, v]) => `${k}:${String(v).trim()}`)
    .join(';');
}

function collectAttributes(comp) {
  const attrs = {};
  if (comp?.attributes && typeof comp.attributes === 'object' && !Array.isArray(comp.attributes)) {
    for (const [key, val] of Object.entries(comp.attributes)) {
      if (/^[a-zA-Z_:][\w:.-]*$/.test(key) && val !== undefined && val !== null && val !== false) {
        attrs[key] = val === true ? '' : String(val);
      }
    }
  }
  const classNames = Array.isArray(comp?.classes)
    ? comp.classes.map(c => (typeof c === 'string' ? c : c?.name || '')).filter(Boolean)
    : [];
  if (classNames.length) {
    attrs.class = [attrs.class, ...classNames].filter(Boolean).join(' ');
  }
  const inlineStyle = normalizeStyleMap(comp?.style);
  if (inlineStyle) {
    attrs.style = [attrs.style ? attrs.style.replace(/;+\s*$/, '') : '', inlineStyle].filter(Boolean).join(';');
  }
  return attrs;
}

function serializeComponent(comp) {
  if (comp === null || comp === undefined || comp === false) return '';
  if (typeof comp === 'string') return comp;
  if (Array.isArray(comp)) return comp.map(serializeComponent).join('');
  if (typeof comp !== 'object') return '';
  if (comp.type === 'comment') return '';
  if (comp.type === 'textnode') return escapeText(comp.content || '');

  const rawTag = String(
    comp.tagName ||
    (comp.type === 'svg' ? 'svg' : comp.type === 'image' ? 'img' : comp.type === 'link' ? 'a' : 'div')
  ).toLowerCase();
  const tag = /^[a-z][a-z0-9:-]*$/.test(rawTag) ? rawTag : 'div';
  const attrs = collectAttributes(comp);
  const attrStr = Object.entries(attrs)
    .map(([k, v]) => (v === '' ? ` ${k}` : ` ${k}="${escapeAttr(v)}"`))
    .join('');
  if (VOID_TAGS.has(tag)) return `<${tag}${attrStr}>`;

  const inner =
    (typeof comp.content === 'string' ? comp.content : '') +
    serializeComponent(comp.components);
  return `<${tag}${attrStr}>${inner}</${tag}>`;
}

function serializeSelector(sel) {
  if (typeof sel === 'string') {
    const trimmed = sel.trim();
    if (!trimmed) return '';
    return /^[#.:[\]*]/.test(trimmed) ? trimmed : `.${trimmed}`;
  }
  if (sel && typeof sel === 'object' && typeof sel.name === 'string' && sel.name.trim()) {
    return (sel.type === 2 ? '#' : '.') + sel.name.trim();
  }
  return '';
}

function serializeStyles(styles) {
  if (!Array.isArray(styles) || !styles.length) return '';
  const rules = [];
  for (const item of styles) {
    if (!item || typeof item !== 'object') continue;
    const decls = normalizeStyleMap(item.style);
    if (!decls) continue;
    const baseSelectors = Array.isArray(item.selectors)
      ? item.selectors.map(serializeSelector).filter(Boolean).join('')
      : '';
    const stateSuffix = typeof item.state === 'string' && item.state.trim() ? `:${item.state.trim()}` : '';
    const combinedSelector = [
      baseSelectors ? `${baseSelectors}${stateSuffix}` : '',
      typeof item.selectorsAdd === 'string' ? item.selectorsAdd.trim() : ''
    ].filter(Boolean).join(', ');
    if (!combinedSelector) continue;
    const rule = `${combinedSelector}{${decls}}`;
    if (item.atRuleType === 'media' && typeof item.mediaText === 'string' && item.mediaText.trim()) {
      rules.push(`@media ${item.mediaText.trim()}{${rule}}`);
    } else {
      rules.push(rule);
    }
  }
  return sanitizeStyleText(rules.join('\n'));
}

function projectToPage(project, fallbackName = 'HTML 页面') {
  const page0 = project?.data?.pages?.[0] || {};
  const rootComp = page0?.frames?.[0]?.component ?? page0?.component ?? '';
  let rawBodyHtml = '';
  let bodyAttributes = {};

  if (typeof rootComp === 'string') {
    rawBodyHtml = rootComp;
  } else if (rootComp && typeof rootComp === 'object' && !Array.isArray(rootComp)) {
    const isWrapper = !rootComp.tagName || String(rootComp.tagName).toLowerCase() === 'body' || rootComp.type === 'wrapper';
    if (isWrapper) {
      const attrs = collectAttributes(rootComp);
      for (const [key, val] of Object.entries(attrs)) {
        if (/^(class|id|style|dir|lang|data-[\w-]+)$/.test(key)) bodyAttributes[key] = val;
      }
      rawBodyHtml = (typeof rootComp.content === 'string' ? rootComp.content : '') + serializeComponent(rootComp.components);
    } else {
      rawBodyHtml = serializeComponent(rootComp);
    }
  } else if (Array.isArray(rootComp)) {
    rawBodyHtml = serializeComponent(rootComp);
  }

  const wrapped = /<html[\s>]/i.test(rawBodyHtml) ? rawBodyHtml : '<html><head></head><body>' + rawBodyHtml + '</body></html>';
  const { document } = parseHTML(wrapped);
  const inlineStyles = [];
  document.querySelectorAll('style').forEach(node => {
    const cleaned = sanitizeStyleText(node.textContent);
    if (cleaned) inlineStyles.push(cleaned);
    node.remove();
  });

  const cssParts = [];
  if (project?.uiDesign && typeof project.uiBaseCss === 'string' && project.uiBaseCss.trim()) {
    cssParts.push(sanitizeStyleText(project.uiBaseCss));
  }
  const structuredCss = serializeStyles(project?.data?.styles);
  if (structuredCss) cssParts.push(structuredCss);
  if (inlineStyles.length) cssParts.push(inlineStyles.join('\n'));

  return {
    name: String(project?.name || fallbackName || 'HTML 页面').slice(0, 100),
    html: document.body.innerHTML,
    css: cssParts.join('\n'),
    js: typeof project?.js === 'string' ? project.js : '',
    bodyAttributes
  };
}

function projectToHtml(project, fallbackName = 'HTML 页面') {
  return buildHtml(projectToPage(project, fallbackName), true);
}

class BrowserPreview {
  constructor(loadHtml) {
    this.loadHtml = loadHtml;
    this.server = null;
    this.starting = null;
    this.origin = null;
    this.token = null;
  }

  async ensureServer() {
    if (this.server?.listening) return;
    if (this.starting) { await this.starting; return; }
    this.token = crypto.randomBytes(24).toString('hex');
    this.server = http.createServer((req, res) => this.respond(req, res));
    this.starting = new Promise((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(0, '127.0.0.1', () => {
        this.server.unref?.();
        this.origin = 'http://127.0.0.1:' + this.server.address().port;
        resolve();
      });
    });
    try { await this.starting; } finally { this.starting = null; }
  }

  async urlFor(pageId) {
    if (typeof pageId !== 'string' || !pageId.trim()) throw new Error('页面标识无效。');
    await this.ensureServer();
    return `${this.origin}/${this.token}/${encodeURIComponent(pageId)}`;
  }

  async respond(req, res) {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const send = (status, type, body) => {
      res.writeHead(status, { 'Content-Type': type });
      res.end(req.method === 'HEAD' ? '' : body);
    };
    if (!this.origin || req.headers.host !== new URL(this.origin).host || (req.headers.origin && req.headers.origin !== this.origin)) {
      return send(403, 'text/plain; charset=utf-8', 'Forbidden');
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return send(405, 'text/plain; charset=utf-8', 'Read only');
    }
    const pathname = new URL(req.url, this.origin).pathname;
    const prefix = `/${this.token}/`;
    if (!pathname.startsWith(prefix)) {
      return send(404, 'text/plain; charset=utf-8', 'Not found');
    }
    const encodedId = pathname.slice(prefix.length).replace(/\/+$/, '');
    if (!encodedId || encodedId.includes('/')) {
      return send(404, 'text/plain; charset=utf-8', 'Not found');
    }
    let pageId;
    try { pageId = decodeURIComponent(encodedId); } catch {
      return send(400, 'text/plain; charset=utf-8', 'Bad request');
    }
    try {
      const html = await this.loadHtml(pageId);
      res.setHeader('Content-Security-Policy', PREVIEW_CSP);
      return send(200, 'text/html; charset=utf-8', html);
    } catch {
      return send(404, 'text/plain; charset=utf-8', 'Page not found');
    }
  }

  async stop() {
    if (this.starting) await this.starting.catch(() => {});
    const server = this.server;
    this.server = null;
    this.origin = null;
    this.token = null;
    if (server?.listening) {
      await new Promise(resolve => {
        server.close(resolve);
        server.closeAllConnections?.();
      });
    }
  }
}

module.exports = { projectToPage, projectToHtml, BrowserPreview };
