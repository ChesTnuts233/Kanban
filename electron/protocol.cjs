function assertString(value, name, max = 250_000) {
  if (typeof value !== 'string' || value.length > max) throw new Error(name + ' 必须是长度不超过 ' + max + ' 的文本。');
  return value;
}
function plain(value) { return value !== null && typeof value === 'object' && !Array.isArray(value); }
function stringMap(value, name) {
  if (!plain(value) || Object.keys(value).length > 80) throw new Error(name + ' 必须是属性对象，最多 80 项。');
  for (const [key, item] of Object.entries(value)) {
    if (['__proto__', 'prototype', 'constructor'].includes(key)) throw new Error('不允许的属性名。');
    assertString(item, name + '.' + key, 10_000);
  }
  return value;
}
function parseJson(text) {
  assertString(text, '模型响应', 1_000_000);
  const fence = String.fromCharCode(96).repeat(3);
  let trimmed = text.trim();
  if (trimmed.startsWith(fence)) trimmed = trimmed.replace(new RegExp('^' + fence + '(?:json)?\\s*', 'i'), '').replace(new RegExp('\\s*' + fence + '$'), '');
  try { return JSON.parse(trimmed); } catch { throw new Error('模型未返回有效 JSON。请重试或切换模型；页面尚未修改。'); }
}
function validateResult(result, request) {
  if (!plain(result)) throw new Error('模型响应必须是 JSON 对象。');
  const summary = assertString(result.summary || '修改已完成', 'summary', 1000);
  if (request.mode === 'page') {
    const page = result.page;
    if (!plain(page)) throw new Error('生成结果缺少 page 对象。');
    const html = assertString(page.html, 'page.html');
    if (!html.trim()) throw new Error('模型生成的 HTML 为空。');
    const css = assertString(page.css || '', 'page.css');
    const js = assertString(page.js || '', 'page.js');
    if (/<\/style/i.test(css)) throw new Error('CSS 中包含无效的 style 结束标签。');
    return { summary, page: { html, css, js } };
  }
  const allowed = new Set(request.selection.map(item => item.id));
  if (!Array.isArray(result.updates) || !result.updates.length || result.updates.length > allowed.size) throw new Error('模型必须返回针对所选元素的非空 updates 数组。');
  const seen = new Set();
  const updates = result.updates.map(update => {
    if (!plain(update) || !allowed.has(update.id) || seen.has(update.id)) throw new Error('模型尝试修改未选中的元素或重复目标，已停止应用。');
    seen.add(update.id);
    const clean = { id: update.id };
    if ('text' in update && 'html' in update) throw new Error('同一元素不能同时设置 text 和 html。');
    if ('text' in update) clean.text = assertString(update.text, 'text', 20_000);
    if ('html' in update) clean.html = assertString(update.html, 'html');
    if ('styles' in update) clean.styles = stringMap(update.styles, 'styles');
    if ('attributes' in update) {
      clean.attributes = stringMap(update.attributes, 'attributes');
      for (const [key, value] of Object.entries(clean.attributes)) {
        if (!/^(title|alt|placeholder|href|src|target|rel|role|aria-[\w-]+|data-[\w-]+)$/.test(key)) throw new Error('不支持修改属性 ' + key + '。');
        if (['href', 'src'].includes(key) && !/^(https?:|mailto:|tel:|#|\/|\.\/|\.\.\/|data:image\/(png|jpeg|gif|webp);)/i.test(value)) throw new Error('链接或图片地址不受支持。');
      }
    }
    if (Object.keys(clean).length === 1) throw new Error('模型没有返回实际修改内容。');
    return clean;
  });
  return { summary, updates };
}
module.exports = { parseJson, validateResult, assertString };
