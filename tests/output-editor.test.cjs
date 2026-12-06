const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { openPage, openNodeHtml } = require('../electron/output-editor.cjs');
const { projectToHtml, BrowserPreview } = require('../electron/browser-preview.cjs');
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

test('节点打开 HTML 默认经 HUB 中转到 HTML Editor，HUB 不可用时自动回退默认浏览器', async () => {
  const page = { id: 'p-1', path: path.resolve('demo.studio.json'), name: '演示页' };

  // 1. HUB 模式在线：优先调用 dev.kanban.editor.open，不触发浏览器回退
  let browserOpened = 0;
  const hubCalls = [];
  const viaHub = await openNodeHtml(page, {
    hubMode: true,
    connected: true,
    invokeHub: async payload => { hubCalls.push(payload); return { status: 'ready', path: page.path }; },
    openBrowser: async () => { browserOpened++; return { url: 'http://127.0.0.1:1/x' }; }
  });
  assert.equal(viaHub.mode, 'editor');
  assert.deepEqual(hubCalls, [{ action: 'open', nodeId: 'p-1' }]);
  assert.equal(browserOpened, 0);

  // 2. HUB 模式离线或调用失败：回退到默认浏览器
  const hubOfflineFallback = await openNodeHtml(page, {
    hubMode: true,
    connected: false,
    openBrowser: async target => { browserOpened++; return { url: 'http://127.0.0.1:1/' + target.id }; }
  });
  assert.equal(hubOfflineFallback.mode, 'browser');
  assert.equal(hubOfflineFallback.url, 'http://127.0.0.1:1/p-1');
  assert.equal(browserOpened, 1);

  // 3. 独立模式但本机 HUB CLI 可用：经 HUB CLI 注册并打开 HTML Editor
  const cliCalls = [];
  const viaCli = await openNodeHtml(page, {
    hubMode: false,
    cliFactory: async () => async (cap, input) => {
      cliCalls.push([cap, input]);
      return cap.endsWith('.library') ? { id: 'hub-node-9' } : { status: 'ready', path: page.path };
    },
    openBrowser: async () => { browserOpened++; return { url: 'http://127.0.0.1:1/x' }; }
  });
  assert.equal(viaCli.mode, 'editor');
  assert.equal(cliCalls.length, 2);
  assert.equal(browserOpened, 1);

  // 4. 独立模式无 HUB（或 HUB 调用失败）：自动回退默认浏览器打开
  const standaloneFallback = await openNodeHtml(page, {
    hubMode: false,
    cliFactory: async () => { throw new Error('连接 HUB 后即可在 HTML Editor 中继续编辑'); },
    openBrowser: async target => { browserOpened++; return { url: 'http://127.0.0.1:9999/' + target.id }; }
  });
  assert.equal(standaloneFallback.mode, 'browser');
  assert.equal(standaloneFallback.url, 'http://127.0.0.1:9999/p-1');
  assert.equal(browserOpened, 2);

  // 5. 用户主动取消或路径校验异常时不误弹浏览器
  await assert.rejects(
    openNodeHtml(page, {
      hubMode: true,
      connected: true,
      invokeHub: async () => { throw new Error('打开操作已取消'); },
      openBrowser: async () => { browserOpened++; return { url: 'http://127.0.0.1:1/x' }; }
    }),
    /已取消/
  );
  assert.equal(browserOpened, 2);
});

test('浏览器回退渲染完整保留节点生成的样式与结构，并通过本地只读服务安全提供页面', async t => {
  const kanbanGenerated = {
    format: 'html-studio-v2',
    name: '架构看板',
    data: {
      pages: [{
        component: {
          tagName: 'body',
          components: '<style>.hero{color:#1d4ed8;padding:20px}</style><main class="hero"><h1>核心模块</h1></main><script>evil()</script>'
        }
      }]
    },
    js: ''
  };
  const html = projectToHtml(kanbanGenerated);
  assert.match(html, /<title>架构看板<\/title>/);
  assert.match(html, /\.hero\{color:#1d4ed8;padding:20px\}/);
  assert.match(html, /<main class="hero"><h1>核心模块<\/h1><\/main>/);
  assert.doesNotMatch(html, /evil\(\)/);

  const editorSaved = {
    format: 'html-studio-v2',
    name: '可视化编辑页',
    data: {
      pages: [{
        frames: [{
          component: {
            type: 'wrapper',
            attributes: { 'data-theme': 'blueprint' },
            components: [
              { tagName: 'section', classes: ['card'], attributes: { id: 'sec-1' }, components: [{ type: 'textnode', content: 'A & B' }] }
            ]
          }
        }]
      }],
      styles: [{ selectors: ['card'], style: { background: '#f8fafc', padding: '16px' } }]
    },
    js: ''
  };
  const editorHtml = projectToHtml(editorSaved);
  assert.match(editorHtml, /data-theme="blueprint"/);
  assert.match(editorHtml, /\.card\{background:#f8fafc;padding:16px\}/);
  assert.match(editorHtml, /<section id="sec-1" class="card">A &amp; B<\/section>/);

  const preview = new BrowserPreview(async id => {
    if (id !== 'page-ok') throw new Error('missing');
    return html;
  });
  t.after(() => preview.stop());
  const url = await preview.urlFor('page-ok');
  const okRes = await fetch(url);
  assert.equal(okRes.status, 200);
  assert.match(okRes.headers.get('content-type') || '', /text\/html/);
  assert.match(okRes.headers.get('content-security-policy') || '', /default-src 'none'/);
  assert.match(await okRes.text(), /核心模块/);

  const postRes = await fetch(url, { method: 'POST' });
  assert.equal(postRes.status, 405);
  const badTokenRes = await fetch(new URL('/wrong-token/page-ok', url));
  assert.equal(badTokenRes.status, 404);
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
