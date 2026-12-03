(function(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.StudioDesignContract = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function() {
  'use strict';
  function parse(html) {
    // GrapesJS 会导出 body 外壳，运行模板只保留其内部；统一 Node 与浏览器的解析行为。
    const body = html.trimStart().startsWith('<body') ? html : '<body>' + html + '</body>';
    const source = '<!doctype html><html><head></head>' + body + '</html>';
    if (typeof DOMParser !== 'undefined') return new DOMParser().parseFromString(source, 'text/html');
    return require('linkedom').parseHTML(source).document;
  }
  function validate(html, contract, options = {}) {
    const errors = [];
    if (typeof html !== 'string' || html.length > 4000000 || !contract) return ['界面模板或契约无效。'];
    const doc = parse(html);
    if (doc.querySelector('script,iframe,object,embed,link,base,meta,style')) errors.push('界面模板不能包含脚本、嵌入页面或外部加载标签。');
    const ids = new Set();
    for (const el of doc.querySelectorAll('*')) {
      if (el.id) { if (ids.has(el.id)) errors.push('重复 ID：' + el.id); ids.add(el.id); }
      for (const a of el.attributes) {
        if (/^on/i.test(a.name) || a.name === 'srcdoc' || /^(?:javascript|vbscript):/i.test([...a.value].filter(char => char.charCodeAt(0) > 32).join(''))) errors.push('不允许执行属性：' + a.name);
      }
    }
    for (const spec of contract.required) {
      const el = doc.getElementById(spec.id);
      if (!el) { errors.push('缺少行为节点 #' + spec.id); continue; }
      if (el.localName !== spec.tag) errors.push('#' + spec.id + ' 必须保留 ' + spec.tag + ' 标签');
      for (const [key, value] of Object.entries(spec.attributes)) if (el.getAttribute(key) !== value) errors.push('#' + spec.id + ' 必须保留 ' + key);
    }
    for (const hook of contract.hooks) {
      const found = [...doc.querySelectorAll(hook.tag)].some(el => Object.entries(hook.attributes).every(([key,value]) => el.getAttribute(key) === value));
      if (!found) errors.push('缺少行为绑定：' + JSON.stringify(hook.attributes));
    }
    for (const selector of contract.selectors) if (!doc.querySelector(selector)) errors.push('缺少布局容器：' + selector);
    for (const slot of contract.slots) {
      const el = doc.getElementById(slot.id);
      if (!el || el.getAttribute('data-ui-slot') !== slot.name) errors.push('缺少受保护插槽：' + slot.name);
      else if (el.innerHTML.trim()) errors.push('插槽 #' + slot.id + ' 的内容由控制器管理，请保持为空');
    }
    if (!options.design && doc.querySelector('[data-design-open]')) errors.push('运行模板中残留设计预览标记');
    return [...new Set(errors)];
  }
  function assert(html, contract, options) {
    const errors = validate(html, contract, options);
    if (errors.length) throw new Error('界面契约检查失败：\n' + errors.slice(0, 12).join('\n'));
  }
  function runtime(html) {
    const doc = parse(html);
    doc.querySelectorAll('[data-design-open]').forEach(el => { el.removeAttribute('open'); el.removeAttribute('data-design-open'); });
    return doc.body.innerHTML;
  }
  return { parse, validate, assert, runtime };
});
