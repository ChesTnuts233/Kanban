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

test('输入（任务说明/提示词/文本）→ AI 节点 → HTML / Markdown 输出约束与旧数据迁移', () => {
  const taskInput = { id: 'i-task', name: '任务', parentId: null, x: 0, y: 0, kind: 'input', inputRole: 'task', content: '生成概览' };
  const promptInput = { id: 'i-prompt', name: '提示词', parentId: null, x: 0, y: 100, kind: 'input', inputRole: 'prompt', content: '专业简洁' };
  const textInput = { id: 'i-text', name: '资料', parentId: null, x: 0, y: 200, kind: 'input', inputRole: 'text', content: '核心指标 99.9%' };
  const ai = {
    id: 'a1',
    name: '生成模型',
    parentId: null,
    x: 280,
    y: 100,
    kind: 'ai',
    aiConfig: { providerId: 'openai', model: 'gpt-4o', temperature: 0.4, topP: 0.9, maxTokens: 4096, reasoningEffort: 'medium', timeoutSeconds: 120 }
  };
  const htmlOut = { id: 'h1', name: '网页输出', parentId: null, x: 560, y: 40, kind: 'html', pageId: 'p-1' };
  const mdOut = { id: 'm1', name: '文档输出', parentId: null, x: 560, y: 160, kind: 'markdown', content: '# 报告\n\n正文' };
  const plainTopic = { id: 't1', name: '普通主题', parentId: null, x: 560, y: 280 };

  const edges = [
    { id: 'e1', source: 'i-task', target: 'a1', ...M.flowEdge(taskInput, ai) },
    { id: 'e2', source: 'i-prompt', target: 'a1', ...M.flowEdge(promptInput, ai) },
    { id: 'e3', source: 'i-text', target: 'a1', ...M.flowEdge(textInput, ai) },
    { id: 'e4', source: 'a1', target: 'h1', ...M.flowEdge(ai, htmlOut) },
    { id: 'e5', source: 'a1', target: 'm1', ...M.flowEdge(ai, mdOut) }
  ];
  const valid = M.validate({ ...M.empty(), nodes: [taskInput, promptInput, textInput, ai, htmlOut, mdOut, plainTopic], edges: edges.slice(0, 4) });
  assert.equal(valid.edges.length, 4);
  assert.throws(() => M.validate({ ...M.empty(), nodes: [taskInput, promptInput, textInput, ai, htmlOut, mdOut], edges }), /只能连接一个输出/);
  assert.equal(M.migrateLegacy({ ...M.empty(), nodes: [ai, htmlOut, mdOut], edges: edges.slice(3) }).edges.length, 1);

  // AI 节点内部禁止保存任务说明/提示词或密钥等非模型参数属性
  assert.throws(() => M.validate({ ...M.empty(), nodes: [{ ...ai, content: '夹带提示词' }] }), /仅保存模型提供商/);
  assert.throws(() => M.validate({ ...M.empty(), nodes: [{ ...ai, aiConfig: { ...ai.aiConfig, apiKey: 'secret' } }] }), /仅允许配置/);

  // 输出严格限定在 HTML 和 Markdown
  assert.throws(() => M.flowEdge(ai, plainTopic), /仅限 HTML 页面或 Markdown 文档/);
  assert.throws(() => M.flowEdge(ai, taskInput), /仅限 HTML 页面或 Markdown 文档/);
  assert.throws(() => M.validate({ ...M.empty(), nodes: [{ id: 'x', name: 'PDF', parentId: null, x: 0, y: 0, kind: 'pdf', content: 'x' }] }), /仅限 HTML 页面或 Markdown 文档/);

  // 旧版 asset / 带内联 content 的 ai 节点平滑迁移为输入节点 + 纯模型参数 AI 节点
  const legacy = {
    version: 1,
    nodes: [
      { id: 'old-asset', name: '旧素材', parentId: null, x: 0, y: 0, kind: 'asset', content: '旧资料' },
      { id: 'old-ai', name: '旧AI', parentId: null, x: 260, y: 0, kind: 'ai', content: '旧任务说明' },
      { id: 'old-html', name: '旧页面', parentId: null, x: 520, y: 0, kind: 'html', pageId: 'p-old' }
    ],
    edges: [
      { id: 'oe1', source: 'old-asset', target: 'old-ai', sourcePort: 'material', targetPort: 'input', label: '输入 →' },
      { id: 'oe2', source: 'old-ai', target: 'old-html', sourcePort: 'html', targetPort: 'page', label: '输出 →' }
    ],
    hiddenPages: []
  };
  const migrated = M.validate(M.migrateLegacy(legacy));
  assert.equal(migrated.nodes.length, 4);
  const migratedAi = migrated.nodes.find(n => n.id === 'old-ai');
  assert.equal(migratedAi.content, undefined);
  assert.ok(migratedAi.aiConfig);
  assert.ok(migrated.nodes.some(n => n.kind === 'input' && n.inputRole === 'task' && n.content === '旧任务说明'));
});
