const fs = require('node:fs/promises');
const path = require('node:path');
const { parseHTML } = require('linkedom');
const mime = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf' };
const forbidden = 'script,iframe,object,embed,link,meta,base';
function cleanDocument(document) {
  document.querySelectorAll(forbidden).forEach(node => node.remove());
  document.querySelectorAll('*').forEach(node => {
    for (const attribute of [...node.attributes]) {
      const value = attribute.value.replace(/[\s\u0000-\u001f]/g, '');
      if (/^on/i.test(attribute.name) || ['srcdoc', 'srcset'].includes(attribute.name) || /^(javascript|vbscript|file):/i.test(value) || (/^(href|src|xlink:href|action|formaction)$/i.test(attribute.name) && /^data:/i.test(value) && !/^data:image\//i.test(value))) node.removeAttribute(attribute.name);
    }
  });
}
async function importHtml(file) {
  const root = await fs.realpath(path.dirname(file));
  const stat = await fs.stat(file);
  if (stat.size > 15 * 1024 * 1024) throw new Error('HTML 文件超过 15 MB。');
  const source = await fs.readFile(file, 'utf8');
  const { document } = parseHTML(/<html[\s>]/i.test(source) ? source : '<html><head></head><body>' + source + '</body></html>');
  const warnings = new Set(); let total = stat.size;
  async function localResource(reference, base = root) {
    if (!reference || /^(data:|#)/i.test(reference)) return null;
    if (/^(https?:)?\/\//i.test(reference)) { warnings.add('存在网络资源，离线时可能无法显示。'); return null; }
    if (/^[a-z][a-z\d+.-]*:/i.test(reference)) throw new Error('不支持的资源协议');
    const resolved = path.resolve(base, decodeURIComponent(reference.split(/[?#]/)[0]));
    const lexical = path.relative(root, resolved);
    if (lexical.startsWith('..' + path.sep) || lexical === '..' || path.isAbsolute(lexical)) throw new Error('资源位于所选 HTML 目录之外');
    const candidate = await fs.realpath(resolved);
    const relative = path.relative(root, candidate);
    if (relative.startsWith('..' + path.sep) || relative === '..' || path.isAbsolute(relative)) throw new Error('资源位于所选 HTML 目录之外');
    const info = await fs.stat(candidate);
    if (!info.isFile() || info.size > 8 * 1024 * 1024 || total + info.size > 25 * 1024 * 1024) throw new Error('资源过大');
    total += info.size;
    return { file: candidate, content: await fs.readFile(candidate) };
  }
  async function embed(reference, base) {
    try {
      const resource = await localResource(reference, base);
      if (!resource) return /^(data:image\/|https?:|\/\/)/i.test(reference) ? reference : '';
      const type = mime[path.extname(resource.file).toLowerCase()];
      if (!type) throw new Error('不支持的资源类型');
      return 'data:' + type + ';base64,' + resource.content.toString('base64');
    } catch (error) { warnings.add('资源未导入：' + reference.slice(0, 100) + '（' + error.message + '）'); return ''; }
  }
  async function embedCss(css, base) {
    css = css.replace(/@import\s+(?:url\([^)]*\)|[^;]+);?/gi, () => { warnings.add('CSS @import 未导入，请将依赖合并到本地 CSS。'); return ''; });
    const matches = [...css.matchAll(/url\(\s*(['"]?)([^)'"\s]+)\1\s*\)/gi)];
    for (const match of matches.reverse()) {
      const value = /^(data:|#)/i.test(match[2]) ? match[2] : await embed(match[2], base);
      css = css.slice(0, match.index) + 'url("' + value.replace(/"/g, '%22') + '")' + css.slice(match.index + match[0].length);
    }
    return css;
  }
  let css = ''; let js = '';
  for (const node of [...document.querySelectorAll('style,link[rel="stylesheet"]')]) {
    if (node.localName === 'style') css += '\n' + await embedCss(node.textContent, root);
    else {
      const href = node.getAttribute('href') || '';
      try { const resource = await localResource(href); if (resource) css += '\n' + await embedCss(resource.content.toString('utf8'), path.dirname(resource.file)); else warnings.add('未内嵌外部样式表：' + href.slice(0, 100)); } catch (error) { warnings.add('样式表未导入：' + href.slice(0, 100) + '（' + error.message + '）'); }
    }
    node.remove();
  }
  for (const node of [...document.querySelectorAll('script')]) {
    const type = node.getAttribute('type'); const src = node.getAttribute('src');
    if (type && !['text/javascript', 'application/javascript'].includes(type)) { warnings.add('模块脚本和非经典脚本未导入。'); continue; }
    if (src) {
      try { const resource = await localResource(src); if (resource) js += '\n;\n' + resource.content.toString('utf8'); else warnings.add('外部网络脚本未导入：' + src.slice(0, 100)); } catch (error) { warnings.add('脚本未导入：' + src.slice(0, 100) + '（' + error.message + '）'); }
    } else js += '\n;\n' + node.textContent;
  }
  for (const node of [...document.querySelectorAll('img,source,video,audio')]) {
    for (const attr of ['src', 'poster']) { const value = node.getAttribute(attr); if (value) { const embedded = await embed(value, root); if (embedded) node.setAttribute(attr, embedded); else node.removeAttribute(attr); } }
  }
  for (const node of [...document.querySelectorAll('[style]')]) node.setAttribute('style', await embedCss(node.getAttribute('style'), root));
  if ([...document.querySelectorAll('*')].some(el => [...el.attributes].some(attr => /^on/i.test(attr.name)))) warnings.add('内联事件属性已移除，请在脚本面板改用事件监听。');
  if (document.querySelector('iframe,object,embed')) warnings.add('嵌入式页面和插件内容已移除。');
  const title = document.querySelector('title')?.textContent || path.basename(file, path.extname(file));
  cleanDocument(document);
  const bodyAttributes = {};
  for (const attr of [...document.body.attributes]) if (/^(class|id|style|dir|lang|data-[\w-]+)$/.test(attr.name)) bodyAttributes[attr.name] = attr.value;
  return { name: title.slice(0, 100), html: document.body.innerHTML, css, js, bodyAttributes, warnings: [...warnings] };
}
function sanitizeFragment(html) {
  const { document } = parseHTML('<html><head></head><body>' + html + '</body></html>');
  cleanDocument(document); document.querySelectorAll('style').forEach(node => node.remove());
  return document.body.innerHTML;
}
function sanitizeStyleText(css) {
  return String(css || '')
    .replace(/<\/style/gi, '')
    .replace(/@import\s+(?:url\([^)]*\)|[^;]+);?/gi, '')
    .replace(/expression\s*\([^)]*\)/gi, '')
    .replace(/url\(\s*(['"]?)\s*(?:javascript|vbscript|data:(?!image\/))[^)]*\)/gi, 'url("")')
    .trim();
}
function prepareHtmlOutput(rawHtml) {
  const wrapped = /<html[\s>]/i.test(rawHtml) ? rawHtml : '<html><head></head><body>' + rawHtml + '</body></html>';
  const { document } = parseHTML(wrapped);
  const styles = [];
  document.querySelectorAll('style').forEach(node => {
    const cleaned = sanitizeStyleText(node.textContent);
    if (cleaned) styles.push(cleaned);
    node.remove();
  });
  cleanDocument(document);
  const cssBlock = styles.length ? '<style>' + styles.join('\n') + '</style>' : '';
  return cssBlock + document.body.innerHTML;
}
module.exports = { importHtml, sanitizeFragment, sanitizeStyleText, prepareHtmlOutput };
