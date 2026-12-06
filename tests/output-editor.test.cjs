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

test('统一思维导图节点内嵌三段式 AI 结构、任意分支连线与旧版散落节点自动合并迁移', () => {
  const root = { id: 'root', name: '产品总览', parentId: null, x: 0, y: 0 };
  const archNode = {
    id: 'arch',
    name: '系统结构',
    parentId: 'root',
    x: 260,
    y: 0,
    summary: '涵盖主进程存储、导图画布与外部 OpenCode Agent 协作链路。',
    pageId: 'p-arch',
    ai: {
      inputs: { task: '整理系统分层', prompt: '保持精炼', text: '模块清单' },
      config: { providerId: 'sub2api', model: 'gpt-6.2-astra', temperature: 0.3, topP: 0.9, maxTokens: 4096, reasoningEffort: 'medium', timeoutSeconds: 120 },
      outputFormat: 'html',
      markdown: ''
    }
  };
  const specNode = {
    id: 'spec',
    name: '接口规范',
    parentId: 'root',
    x: 260,
    y: 120,
    summary: '定义跨工具 HUB 调用与协议约束。',
    ai: {
      inputs: { task: '编写接口文档', prompt: '', text: '' },
      config: { providerId: 'openai', model: 'gpt-4.1', temperature: null, topP: null, maxTokens: null, reasoningEffort: '', timeoutSeconds: 120 },
      outputFormat: 'markdown',
      markdown: '# 接口规范\n\n正文内容'
    }
  };

  // 所有思维导图节点均可挂载父子分支，也可建立任意跨分支关系连线（不再因端口类型报错）
  const valid = M.validate({
    ...M.empty(),
    nodes: [root, archNode, specNode],
    edges: [{ id: 'e-rel', source: 'arch', target: 'spec', label: '依赖规范' }]
  });
  assert.equal(valid.nodes.length, 3);
  assert.equal(valid.edges.length, 1);
  assert.equal(valid.nodes[1].summary, archNode.summary);

  // 禁止在节点或 AI 配置中保存密钥、未知顶层字段或非 HTML/Markdown 输出格式
  assert.throws(() => M.validate({ ...M.empty(), nodes: [{ ...archNode, ai: { ...archNode.ai, config: { ...archNode.ai.config, apiKey: 'secret' } } }] }), /禁止包含密钥/);
  assert.throws(() => M.validate({ ...M.empty(), nodes: [{ ...specNode, ai: { ...specNode.ai, outputFormat: 'pdf' } }] }), /仅限 HTML 页面或 Markdown 文档/);
  assert.throws(() => M.validate({ ...M.empty(), nodes: [{ ...root, content: '旧字段' }] }), /未允许的属性/);

  // 旧版拆分在画布上的 input + ai + html/markdown 节点自动吸收合并为统一思维导图节点
  const legacySeparated = {
    version: 1,
    nodes: [
      { id: 'topic-1', name: '中心主题', parentId: null, x: 0, y: 0 },
      { id: 'in-task', name: '任务', parentId: null, x: 0, y: 120, kind: 'input', inputRole: 'task', content: '分析工程架构' },
      { id: 'in-prompt', name: '提示词', parentId: null, x: 0, y: 220, kind: 'input', inputRole: 'prompt', content: '结构清晰' },
      { id: 'old-ai', name: 'AI 节点', parentId: null, x: 260, y: 160, kind: 'ai', aiConfig: { providerId: 'sub2api', model: 'gpt-6.2-astra', temperature: null, topP: null, maxTokens: null, reasoningEffort: 'high', timeoutSeconds: 120 } },
      { id: 'out-html', name: 'HTML Editor 的系统结构', parentId: null, x: 520, y: 160, kind: 'html', pageId: 'p-old' }
    ],
    edges: [
      { id: 'oe1', source: 'in-task', target: 'old-ai', sourcePort: 'task', targetPort: 'input', label: '任务说明 →' },
      { id: 'oe2', source: 'in-prompt', target: 'old-ai', sourcePort: 'prompt', targetPort: 'input', label: '提示词 →' },
      { id: 'oe3', source: 'old-ai', target: 'out-html', sourcePort: 'output', targetPort: 'html', label: 'HTML 输出 →' }
    ],
    hiddenPages: []
  };
  const migrated = M.validate(M.migrateLegacy(legacySeparated));
  assert.equal(migrated.nodes.length, 2);
  const mergedNode = migrated.nodes.find(n => n.id === 'old-ai');
  assert.equal(mergedNode.name, 'HTML Editor 的系统结构');
  assert.equal(mergedNode.pageId, 'p-old');
  assert.deepEqual(mergedNode.ai.inputs, [
    { id: 'in-task', role: 'task', name: '任务', content: '分析工程架构' },
    { id: 'in-prompt', role: 'prompt', name: '提示词', content: '结构清晰' }
  ]);
  assert.equal(mergedNode.ai.config.model, 'gpt-6.2-astra');
  assert.equal(mergedNode.ai.outputFormat, 'html');

  // 支持同一节点内挂载多个命名输入子节点（包含多个同角色文本/提示词子节点）
  const multiSubnodeValidated = M.validate({
    ...M.empty(),
    nodes: [{
      id: 'multi-1',
      name: '多输入节点',
      parentId: null,
      x: 0,
      y: 0,
      ai: {
        inputs: [
          { id: 's1', role: 'task', name: '架构目标', content: '生成系统分层图' },
          { id: 's2', role: 'prompt', name: '视觉约束', content: '采用亮色工程蓝图' },
          { id: 's3', role: 'text', name: 'package.json', content: '{"name":"kanban"}' },
          { id: 's4', role: 'text', name: 'hub.tool.toml', content: 'id = "dev.kanban.app"' }
        ],
        config: M.defaultAiConfig({ providerId: 'sub2api', model: 'gpt-6.2-astra' }),
        outputFormat: 'html',
        markdown: ''
      }
    }]
  });
  assert.equal(multiSubnodeValidated.nodes[0].ai.inputs.length, 4);
  assert.equal(multiSubnodeValidated.nodes[0].ai.inputs[3].name, 'hub.tool.toml');
});
