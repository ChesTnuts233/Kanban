const { assertString } = require('./protocol.cjs');
const { sanitizeFragment } = require('./html.cjs');
function escape(value) { return String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
function buildHtml(page, preview = false) {
  assertString(page.html, 'HTML', 30_000_000);
  assertString(page.css || '', 'CSS', 30_000_000);
  assertString(page.js || '', 'JavaScript', 2_000_000);
  const css = (page.css || '').replace(/<\/style/gi, '<\\/style');
  const js = (page.js || '').replace(/<\/script/gi, '<\\/script');
  const policy = preview ? '<meta http-equiv="Content-Security-Policy" content="default-src &#39;none&#39;; script-src &#39;unsafe-inline&#39;; style-src &#39;unsafe-inline&#39; https: http:; img-src data: blob: https: http:; font-src data: https: http:; connect-src &#39;none&#39;; base-uri &#39;none&#39;; form-action &#39;none&#39;">' : '';
  const attrs = Object.entries(page.bodyAttributes || {}).filter(([key]) => /^(class|id|style|dir|lang|data-[\w-]+)$/.test(key)).map(([key,value]) => key + '="' + escape(value) + '"').join(' ');
  return ['<!doctype html>', '<html lang="zh-CN">', '<head>', '<meta charset="UTF-8">', '<meta name="viewport" content="width=device-width, initial-scale=1.0">', policy, '<title>' + escape(page.name || 'HTML Studio · 页面作品') + '</title>', '<style>', css, '</style>', '</head>', '<body ' + attrs + '>', sanitizeFragment(page.html), js ? '<script>\n' + js + '\n</script>' : '', '</body>', '</html>'].join('\n');
}
module.exports = { buildHtml };
