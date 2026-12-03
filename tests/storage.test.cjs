const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { atomicWrite, validateProject, readProject, fingerprint, Store } = require('../electron/storage.cjs');
const { importHtml } = require('../electron/html.cjs');
const { buildHtml } = require('../electron/export.cjs');
const sample = { format: 'html-studio-v1', data: { pages: [{ component: '<p>示例</p>' }], styles: [] }, js: '' };
async function workspace(t) { const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-test-')); t.after(() => fs.rm(dir, { recursive: true, force: true })); return dir; }
test('工程兼容 v1，拒绝损坏结构和原型属性', () => {
  assert.equal(validateProject(sample).format, 'html-studio-v2');
  assert.throws(() => validateProject({ ...sample, data: {} }), /页面/);
  assert.throws(() => validateProject(JSON.parse('{"format":"html-studio-v1","data":{"pages":[{}],"__proto__":{}},"js":""}')), /无效属性/);
});
test('原子保存保留上一版备份，磁盘指纹能发现外部修改', async t => {
  const dir = await workspace(t); const file = path.join(dir, 'page.json');
  await atomicWrite(file, JSON.stringify(sample)); const before = await fingerprint(file);
  await atomicWrite(file, JSON.stringify({ ...sample, name: '新版' }), true);
  assert.notEqual(await fingerprint(file), before);
  assert.equal((await readProject(file)).project.name, '新版');
  assert.equal((await readProject(file + '.bak')).project.name, '未命名页面');
  assert.equal((await fs.readdir(dir)).some(name => name.endsWith('.tmp')), false);
});
test('串行草稿写入和最近工程去重', async t => {
  const dir = await workspace(t); const store = new Store(dir);
  await Promise.all([store.write('recovery', { revision: 1 }), store.write('recovery', { revision: 2 })]);
  assert.equal((await store.read('recovery')).revision, 2);
  await store.recent('one.json', '一'); await store.recent('two.json', '二'); await store.recent('one.json', '一新版');
  assert.deepEqual((await store.read('recent')).map(x => x.path), ['one.json', 'two.json']);
});
test('HTML 导入内嵌同目录 CSS、图片和脚本，导出可独立运行', async t => {
  const dir = await workspace(t);
  await fs.writeFile(path.join(dir, 'pic.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>');
  await fs.writeFile(path.join(dir, 'style.css'), 'h1{color:red}.hero{background:url(pic.svg)}');
  await fs.writeFile(path.join(dir, 'app.js'), 'document.title="已运行";');
  const file = path.join(dir, 'index.html');
  await fs.writeFile(file, '<!doctype html><html><head><title>导入页</title><link rel="stylesheet" href="style.css"></head><body class="test-body"><h1>标题</h1><img src="pic.svg"><script src="app.js"></script></body></html>');
  const page = await importHtml(file);
  assert.equal(page.name, '导入页'); assert.equal(page.bodyAttributes.class, 'test-body');
  assert.match(page.html, /data:image\/svg\+xml;base64,/); assert.match(page.css, /data:image/);
  assert.match(page.js, /document.title/); assert.equal(page.html.includes('<script'), false);
  assert.deepEqual(page.warnings, []);
  const exported = buildHtml(page); assert.match(exported, /<title>导入页<\/title>/); assert.match(exported, /class="test-body"/);
});
test('HTML 导入阻止目录越界，报告被移除的执行入口', async t => {
  const dir = await workspace(t); const child = path.join(dir, 'page'); await fs.mkdir(child);
  await fs.writeFile(path.join(dir, 'outside.svg'), '<svg/>');
  const file = path.join(child, 'index.html');
  await fs.writeFile(file, '<html><body><img src="../outside.svg"><a href="javascript:alert(1)" onclick="alert(2)">点击</a><iframe src="file:///secret"></iframe><script type="module">import x from "x"</script></body></html>');
  const page = await importHtml(file);
  assert.ok(page.warnings.some(x => x.includes('目录之外')));
  assert.ok(page.warnings.some(x => x.includes('内联事件')));
  assert.ok(page.warnings.some(x => x.includes('模块脚本')));
  assert.equal(/javascript:|onclick|iframe/.test(page.html), false);
});
test('支持没有 html/body 外壳的 HTML 片段', async t => {
  const dir = await workspace(t); const file = path.join(dir, 'fragment.html');
  await fs.writeFile(file, '<h1>片段标题</h1><p>片段内容</p>');
  const page = await importHtml(file);
  assert.match(page.html, /片段标题/); assert.match(page.html, /片段内容/);
});
