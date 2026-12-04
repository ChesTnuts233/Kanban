const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { openPage } = require('../electron/output-editor.cjs');
const M = require('../renderer/mindmap-model.js');

test('独立画布将原工程登记到 HUB，然后用 HUB 返回的 ID 打开同一文件', async () => {
  const page = { id: 'local', path: path.resolve('report.studio.json'), name: '验收报告' };
  const calls = [];
  const result = await openPage(page, async (name, input) => {
    calls.push([name, input]);
    return calls.length === 1 ? { id: 'registered' } : { status: 'ready', path: page.path };
  });
  assert.equal(result.status, 'ready');
  assert.deepEqual(calls, [
    ['dev.kanban.app.library', { method: 'register', args: [page.path, page.name] }],
    ['dev.kanban.editor.open', { action: 'open', nodeId: 'registered' }]
  ]);
  await assert.rejects(
    openPage(page, async name => name.endsWith('.library') ? { id: 'registered' } : { status: 'ready', path: path.resolve('other.json') }),
    /不是所选页面/
  );
});

test('素材→AI→HTML 输出节点连线端口校验与非法方向拦截', () => {
  const asset = { id: 's1', name: '需求素材', parentId: null, x: 0, y: 0, kind: 'asset', content: '资料正文' };
  const ai = { id: 'a1', name: 'AI 整理', parentId: null, x: 260, y: 0, kind: 'ai', content: '生成说明' };
  const html = { id: 'h1', name: '说明页', parentId: null, x: 520, y: 0, kind: 'html', pageId: 'p-1' };
  const e1 = { id: 'e1', source: 's1', target: 'a1', ...M.flowEdge(asset, ai) };
  const e2 = { id: 'e2', source: 'a1', target: 'h1', ...M.flowEdge(ai, html) };
  assert.equal(M.validate({ ...M.empty(), nodes: [asset, ai, html], edges: [e1, e2] }).edges.length, 2);
  assert.throws(() => M.flowEdge(ai, asset), /素材连到 AI/);
  assert.throws(() => M.validate({ ...M.empty(), nodes: [asset, ai], edges: [{ id: 'bad', source: 's1', target: 'a1', sourcePort: 'wrong', targetPort: 'input' }] }), /端口不匹配/);
});
