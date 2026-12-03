const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const contract = require('../renderer/design-contract.js');
const screens = ['workspace', 'home', 'settings'];
const hash = value => crypto.createHash('sha256').update(value).digest('hex');
const defaultRoot = path.resolve(__dirname, '..');
function metadata(input) {
  if (!input || input.schema !== 1 || !screens.includes(input.screenId) || input.contractVersion !== 1 || typeof input.baseVersion !== 'string' || !input.baseHashes) throw new Error('界面设计元数据无效。');
  const baseHashes = {};
  for (const key of ['html', 'css', 'contracts', 'baseCss']) {
    if (!/^[a-f0-9]{64}$/.test(input.baseHashes[key])) throw new Error('界面设计源码指纹无效。');
    baseHashes[key] = input.baseHashes[key];
  }
  return { schema: 1, contractVersion: 1, screenId: input.screenId, baseVersion: input.baseVersion.slice(0, 40), baseHashes };
}
function source(screenId, root = defaultRoot) {
  if (!screens.includes(screenId)) throw new Error('未知的界面模板。');
  const read = file => fs.readFileSync(path.join(root, 'renderer', file), 'utf8');
  const html = read('views/' + screenId + '.html'), css = read('views/' + screenId + '.css');
  const contractsText = read('views/contracts.json'), contracts = JSON.parse(contractsText);
  const baseCss = ['style.css','home.css','relations.css'].map(read).join('\n');
  const uiDesign = { schema: 1, contractVersion: contracts.version, screenId, baseVersion: JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version, baseHashes: { html: hash(html), css: hash(css), contracts: hash(contractsText), baseCss: hash(baseCss) } };
  const doc = contract.parse(html);
  if (screenId === 'settings') doc.querySelector('dialog').setAttribute('data-design-open', 'true');
  if (screenId === 'settings') doc.querySelector('dialog').setAttribute('open', '');
  return { name: 'Editor 界面 · ' + contracts.screens[screenId].title, html: doc.body.innerHTML, css, js: '', bodyAttributes: { 'data-view': screenId === 'home' ? 'home' : 'editor', 'data-ui-design': screenId }, uiDesign, contract: contracts.screens[screenId] };
}
function createHandoff(input, root = defaultRoot) {
  const meta = metadata(input.uiDesign), current = source(meta.screenId, root);
  if (typeof input.css !== 'string' || input.css.length > 4000000 || /<\/style|@import/i.test(input.css)) throw new Error('设计 CSS 无效或包含外部导入。');
  contract.assert(input.html, current.contract, { design: true });
  const html = contract.runtime(input.html);
  contract.assert(html, current.contract);
  const read = file => fs.readFileSync(path.join(root, 'renderer', file), 'utf8');
  const combined = [...screens, 'dialogs'].map(screen => screen === meta.screenId ? html : read('views/' + screen + '.html')).join('\n');
  contract.assert(combined, { required: [], hooks: [], selectors: [], slots: [] });
  const previewCss = ['style.css','home.css','relations.css'].map(read).join('\n') + '\n' + input.css + '\n' + read('design-preview.css');
  const preview = '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; img-src data:; font-src data:"><title>Editor 界面设计预览</title><style>' + previewCss.replace(/<\/style/gi, '<\\/style') + '</style></head><body data-view="' + (meta.screenId === 'home' ? 'home' : 'editor') + '" data-ui-design="' + meta.screenId + '">' + contract.parse(input.html).body.innerHTML + '</body></html>';
  return { format: 'html-studio-ui-v1', uiDesign: meta, files: { template: 'renderer/views/' + meta.screenId + '.html', style: 'renderer/views/' + meta.screenId + '.css' }, html, css: input.css, previewHtml: preview, instructions: '先运行 node scripts/apply-ui-design.cjs <设计包> --check。仅在源码副本中使用 --apply。保留控制器、preload、IPC 和平台修复；审阅 CSS、键盘操作与响应式布局，运行 npm test 和 npm run test:design，再构建并运行 npm run test:packaged。不得把静态设计稿当作新功能已经实现。不要修改固定 contracts.json 来绕过检查。' };
}
function checkHandoff(input, root = defaultRoot) {
  if (input?.format !== 'html-studio-ui-v1') throw new Error('不是 Editor 界面设计包。');
  const meta = metadata(input.uiDesign), current = source(meta.screenId, root);
  for (const key of Object.keys(current.uiDesign.baseHashes)) if (current.uiDesign.baseHashes[key] !== meta.baseHashes[key]) throw new Error('源码指纹冲突：' + key + ' 已变化，请由 agent 合并差异，不可直接覆盖。');
  const expected = { template: 'renderer/views/' + meta.screenId + '.html', style: 'renderer/views/' + meta.screenId + '.css' };
  if (input.files?.template !== expected.template || input.files?.style !== expected.style) throw new Error('设计包文件映射不在白名单中。');
  const clean = createHandoff(input, root);
  return { ...clean, files: expected };
}
module.exports = { metadata, source, createHandoff, checkHandoff };
