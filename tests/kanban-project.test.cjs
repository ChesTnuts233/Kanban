const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { zipSync, unzipSync, strToU8, strFromU8 } = require('fflate');

const MindmapModel = require('../renderer/mindmap-model.js');
const { PageLibrary } = require('../electron/library.cjs');
const { MindmapStore } = require('../electron/mindmap-store.cjs');
const { readProject } = require('../electron/storage.cjs');
const { BrowserPreview, projectToHtml } = require('../electron/browser-preview.cjs');
const { encode: encodeBundle, decode: decodeBundle } = require('../electron/editorhtml.cjs');
const {
  ARCHIVE_FORMAT,
  ARCHIVE_VERSION,
  encodeKanbanArchive,
  encodeKanbanHtmlArchive,
  decodeKanbanFile
} = require('../electron/kanban-archive.cjs');
const projectCli = require('../electron/project-cli.cjs');

function sampleStudioProject(title, buttonId = 'go-next') {
  return {
    format: 'html-studio-v2',
    name: title,
    data: {
      pages: [
        {
          component: {
            tagName: 'body',
            attributes: { class: 'page-shell' },
            components: [
              {
                tagName: 'section',
                attributes: { class: 'hero-card' },
                components: [
                  { tagName: 'h1', components: [{ type: 'textnode', content: title }] },
                  {
                    tagName: 'button',
                    attributes: { id: buttonId, type: 'button' },
                    components: [{ type: 'textnode', content: '查看子模块' }]
                  }
                ]
              }
            ]
          }
        }
      ],
      styles: [
        {
          selectors: ['hero-card'],
          style: { padding: '24px', color: '#1e3a8a', background: '#eff6ff' }
        }
      ]
    },
    js: 'window.__pageReady = true;',
    activity: [{ prompt: '生成模块架构图', summary: '创建概览卡片', time: '2026-12-11T10:00:00.000Z' }]
  };
}

test('.kanban v2 单文件完整封装导图、多输入子节点、Markdown、全部 HTML 工程、离线快照、页面跳转与源码，并在全新空白环境 100% 无损恢复', async t => {
  const envA = await fs.mkdtemp(path.join(os.tmpdir(), 'kanban-proj-a-'));
  const envB = await fs.mkdtemp(path.join(os.tmpdir(), 'kanban-proj-b-'));
  t.after(async () => {
    await fs.rm(envA, { recursive: true, force: true });
    await fs.rm(envB, { recursive: true, force: true });
  });

  // 1. 在环境 A 构建包含多种数据的完整工作区
  const libraryA = new PageLibrary(envA);
  const storeA = new MindmapStore(envA, libraryA);

  const homeCreated = await libraryA.create(sampleStudioProject('系统架构总览', 'btn-detail'));
  const detailCreated = await libraryA.create(sampleStudioProject('执行层源码拓扑', 'btn-home'), homeCreated.node.id);
  await libraryA.rename(detailCreated.node.id, 'OpenCode 执行拓扑（别名）');
  await libraryA.connect({
    sourceId: homeCreated.node.id,
    targetId: detailCreated.node.id,
    elementId: 'btn-detail',
    label: '下钻执行层'
  });

  // 同时导入一份带源码附件的 .editorhtml 分组，验证隐藏分组页面与源码附件也随单一工程文件完整迁移
  const bundleBytes = encodeBundle({
    name: '附加组件包',
    entryId: 'widget',
    nodes: [
      {
        id: 'widget',
        name: '组件预览页',
        parentId: null,
        project: sampleStudioProject('组件预览页', 'btn-w'),
        page: { html: '<div id="btn-w">组件</div>', css: '#btn-w{color:green}', js: '' }
      }
    ],
    links: [],
    sources: { 'source/widgets/card.js': 'export const cardVersion = 2;\n' }
  });
  const importedBundle = await libraryA.importBundle(decodeBundle(bundleBytes));

  const mapA = {
    version: 1,
    nodes: [
      {
        id: 'node-root',
        name: '系统架构总览',
        parentId: null,
        x: 0,
        y: 80,
        color: 'purple',
        summary: '顶层架构总览简介\n支持悬停查看完整多行说明。',
        note: '根节点人工备注',
        pageId: homeCreated.node.id,
        ai: {
          inputs: [
            { id: 'in-task-1', role: 'task', name: '架构拆解任务', content: '梳理全仓核心模块并生成 SVG 拓扑。' },
            { id: 'in-prompt-1', role: 'prompt', name: '视觉规范', content: '采用双栏卡片与高对比度配色。' },
            { id: 'in-text-1', role: 'text', name: 'package.json', content: '{"name":"kanban","version":"1.5.1"}' }
          ],
          config: {
            providerId: 'sub2api',
            model: 'gpt-6.2-astra',
            temperature: 0.2,
            topP: 0.95,
            maxTokens: 4096,
            reasoningEffort: 'high',
            timeoutSeconds: 180
          },
          outputFormat: 'html',
          markdown: ''
        }
      },
      {
        id: 'node-exec',
        name: 'OpenCode 执行层',
        parentId: 'node-root',
        x: 286,
        y: 20,
        color: 'blue',
        collapsed: true,
        summary: '负责子进程事件流解析与只读沙箱授权。',
        pageId: detailCreated.node.id,
        ai: {
          inputs: [{ id: 'in-task-2', role: 'task', name: '任务说明', content: '绘制进程通信时序' }],
          config: {
            providerId: 'sub2api',
            model: 'claude-opus-5-5',
            temperature: null,
            topP: null,
            maxTokens: null,
            reasoningEffort: 'xhigh',
            timeoutSeconds: 120
          },
          outputFormat: 'html',
          markdown: ''
        }
      },
      {
        id: 'node-spec',
        name: '存储安全契约',
        parentId: 'node-root',
        x: 286,
        y: 140,
        color: 'green',
        summary: '定义单一 .kanban 工程文件归档结构与密钥隔离边界。',
        ai: {
          inputs: [{ id: 'in-task-3', role: 'task', name: '撰写契约', content: '输出存储安全规格说明' }],
          config: {
            providerId: 'openai',
            model: 'gpt-5.4',
            temperature: 0.3,
            topP: 1,
            maxTokens: 2000,
            reasoningEffort: 'medium',
            timeoutSeconds: 120
          },
          outputFormat: 'markdown',
          markdown: '# 存储安全契约\n\n1. 全量数据单文件自包含\n2. **严禁写入任何 API Key**'
        }
      }
    ],
    edges: [
      { id: 'edge-1', source: 'node-exec', target: 'node-spec', label: '遵循契约' }
    ],
    hiddenPages: [importedBundle.entryId]
  };
  await storeA.replace(mapA);

  // 2. 离线打包为单一 .kanban 工程文件（无需连接 HUB 或 HTML Editor）
  const workspaceA = await libraryA.exportWorkspace(new Set([homeCreated.node.id, detailCreated.node.id]));
  const archiveBytes = encodeKanbanArchive({
    name: 'Kanban 全量架构工程',
    mindmap: await storeA.load(),
    ...workspaceA,
    sources: { 'source/README.txt': 'Project portable note' }
  });

  assert.equal(archiveBytes.subarray(0, 2).toString('utf8'), 'PK');
  const rawEntries = unzipSync(archiveBytes);
  const manifest = JSON.parse(strFromU8(rawEntries['manifest.json']));
  assert.equal(manifest.format, ARCHIVE_FORMAT);
  assert.equal(manifest.version, ARCHIVE_VERSION);
  assert.equal(manifest.pages.length, 3);

  // 包内 library.json 绝不泄露源机器的本机磁盘绝对路径
  const libraryJsonText = strFromU8(rawEntries['library.json']);
  assert.ok(!libraryJsonText.includes(envA), '包内不得包含源机器绝对磁盘路径');

  // 包内静态 HTML 快照由离线渲染器直接生成，包含完整样式与组件内容
  const homeSnapshotHtml = strFromU8(rawEntries[`pages/${homeCreated.node.id}/index.html`]);
  assert.match(homeSnapshotHtml, /<!doctype html>/i);
  assert.match(homeSnapshotHtml, /系统架构总览/);
  assert.match(homeSnapshotHtml, /\.hero-card\{padding:24px;color:#1e3a8a;background:#eff6ff\}/);
  assert.match(homeSnapshotHtml, /id="btn-detail"/);

  // 3. 在全新空白环境 B 解包并恢复，验证零外部依赖完整可用
  const decoded = decodeKanbanFile(archiveBytes);
  assert.equal(decoded.kind, 'archive');
  assert.equal(decoded.name, 'Kanban 全量架构工程');

  const libraryB = new PageLibrary(envB);
  const storeB = new MindmapStore(envB, libraryB);
  await libraryB.replaceWorkspace(decoded);
  await storeB.replace(decoded.mindmap);

  // 再次 load() 不得产生任何多余或重复的自动导入节点
  const loadedB = await storeB.load();
  assert.equal(loadedB.nodes.length, 3);
  assert.deepEqual(loadedB.edges, mapA.edges);
  assert.deepEqual(loadedB.hiddenPages, [importedBundle.entryId]);

  const rootB = loadedB.nodes.find(n => n.id === 'node-root');
  const execB = loadedB.nodes.find(n => n.id === 'node-exec');
  const specB = loadedB.nodes.find(n => n.id === 'node-spec');
  assert.equal(rootB.summary, mapA.nodes[0].summary);
  assert.equal(rootB.note, '根节点人工备注');
  assert.deepEqual(rootB.ai.inputs, mapA.nodes[0].ai.inputs);
  assert.deepEqual(rootB.ai.config, mapA.nodes[0].ai.config);
  assert.equal(execB.collapsed, true);
  assert.equal(specB.ai.markdown, mapA.nodes[2].ai.markdown);

  const listB = await libraryB.list();
  assert.equal(listB.length, 3);
  assert.ok(listB.every(p => p.missing === false && p.path.startsWith(envB)));
  const detailMetaB = await libraryB.find(detailCreated.node.id);
  assert.equal(detailMetaB.name, 'OpenCode 执行拓扑（别名）');
  assert.equal(detailMetaB.parentId, homeCreated.node.id);
  assert.equal(detailMetaB.alias, true);

  const linksB = await libraryB.links();
  assert.equal(linksB.length, 1);
  assert.equal(linksB[0].sourceId, homeCreated.node.id);
  assert.equal(linksB[0].targetId, detailCreated.node.id);
  assert.equal(linksB[0].elementId, 'btn-detail');
  assert.equal(linksB[0].label, '下钻执行层');

  const bundleSnapB = await libraryB.bundleSnapshot(importedBundle.entryId);
  assert.deepEqual(bundleSnapB.sources, { 'source/widgets/card.js': 'export const cardVersion = 2;\n' });

  // 环境 B 离线内置浏览器预览可直接通过恢复后的 pageId 渲染完整 HTML
  const previewB = new BrowserPreview(async pageId => {
    const pageNode = await libraryB.find(pageId);
    const { project } = await readProject(pageNode.path);
    return projectToHtml(project, pageNode.name);
  });
  t.after(() => previewB.stop());
  const previewUrl = await previewB.urlFor(rootB.pageId);
  const res = await fetch(previewUrl);
  assert.equal(res.status, 200);
  const renderedHtml = await res.text();
  assert.match(renderedHtml, /系统架构总览/);
  assert.match(renderedHtml, /查看子模块/);
});

test('支持 0 个 HTML 页面的纯导图 / Markdown .kanban 归档，并严格拒绝写入任何 API Key 字段', () => {
  const pureMindmap = {
    version: 1,
    nodes: [
      {
        id: 'n1',
        name: '纯 Markdown 规划',
        parentId: null,
        x: 0,
        y: 0,
        color: 'orange',
        summary: '无 HTML 页面也可保存为标准 v2 .kanban',
        ai: {
          inputs: [{ id: 'i1', role: 'task', name: '任务', content: '整理季度路线图' }],
          config: { providerId: 'openai', model: 'gpt-5.4', temperature: null, topP: null, maxTokens: null, reasoningEffort: '', timeoutSeconds: 120 },
          outputFormat: 'markdown',
          markdown: '# 路线图\n\n- Q1\n- Q2'
        }
      }
    ],
    edges: [],
    hiddenPages: []
  };

  const bytes = encodeKanbanArchive({ name: '纯导图工程', mindmap: pureMindmap, pages: [], links: [] });
  const decoded = decodeKanbanFile(bytes);
  assert.equal(decoded.kind, 'archive');
  assert.equal(decoded.pages.length, 0);
  assert.equal(decoded.mindmap.nodes[0].ai.markdown, '# 路线图\n\n- Q1\n- Q2');

  // 试图在 ai.config 中夹带 apiKey / secret 必须直接拒绝打包
  const leaked = MindmapModel.clone(pureMindmap);
  leaked.nodes[0].ai.config.apiKey = 'sk-must-never-pack';
  assert.throws(() => encodeKanbanArchive({ name: '非法密钥包', mindmap: leaked }), /禁止包含密钥/);
});

test('拒绝损坏截断、SHA-256 篡改、路径穿越、超限炸弹及悬空 pageId 引用', () => {
  const validBytes = encodeKanbanArchive({
    name: '安全校验工程',
    mindmap: {
      version: 1,
      nodes: [{ id: 'root', name: '首页', parentId: null, x: 0, y: 0, pageId: 'page-1' }],
      edges: [],
      hiddenPages: []
    },
    pages: [{ id: 'page-1', name: '首页', parentId: null, project: sampleStudioProject('首页') }],
    links: []
  });

  // 1. 截断损坏
  assert.throws(() => decodeKanbanFile(validBytes.subarray(0, validBytes.length - 14)));

  // 2. 篡改包内文件内容导致 SHA-256 校验失败
  const entries = unzipSync(validBytes);
  const tamperedMap = JSON.parse(strFromU8(entries['mindmap.json']));
  tamperedMap.nodes[0].name = '被篡改标题';
  entries['mindmap.json'] = strToU8(JSON.stringify(tamperedMap));
  assert.throws(() => decodeKanbanFile(Buffer.from(zipSync(entries))), /校验失败/);

  // 3. 路径穿越
  assert.throws(() => decodeKanbanFile(Buffer.from(zipSync({ '../escape.json': strToU8('{}') }))), /危险路径/);

  // 4. 超大解压炸弹在解压前拦截
  const bomb = Buffer.from(validBytes);
  for (let i = 0; i < bomb.length - 46; i++) {
    if (bomb.readUInt32LE(i) === 0x02014b50) {
      bomb.writeUInt32LE(0x7fffffff, i + 24);
      break;
    }
  }
  assert.throws(() => decodeKanbanFile(bomb), /超限/);

  // 5. 导图节点引用不存在的 HTML 页面 ID 时拒绝打包
  assert.throws(
    () =>
      encodeKanbanArchive({
        name: '悬空引用',
        mindmap: {
          version: 1,
          nodes: [{ id: 'root', name: '首页', parentId: null, x: 0, y: 0, pageId: 'missing-page' }],
          edges: [],
          hiddenPages: []
        },
        pages: [],
        links: []
      }),
    /不存在的 HTML 页面/
  );
});

test('透明识别并 100% 向后兼容旧版纯 JSON .kanban 与 .docmap（含旧版多节点 AI 流程自动迁移）', () => {
  const legacyV1Json = JSON.stringify(
    {
      version: 1,
      revision: 12,
      nodes: [
        { id: 'r1', name: '旧版导图根主题', parentId: null, x: 120, y: 200, color: 'blue', note: '旧备注', summary: '旧简介' },
        { id: 'c1', name: '旧版子主题', parentId: 'r1', x: 400, y: 200 }
      ],
      edges: [{ id: 'e1', source: 'r1', target: 'c1', label: '关联' }],
      hiddenPages: []
    },
    null,
    2
  );

  // 带 UTF-8 BOM 的旧版 JSON 文件也能透明打开
  const withBom = Buffer.from('\uFEFF' + legacyV1Json, 'utf8');
  const decodedV1 = decodeKanbanFile(withBom);
  assert.equal(decodedV1.kind, 'legacy-json');
  assert.equal(decodedV1.mindmap.nodes.length, 2);
  assert.equal(decodedV1.mindmap.nodes[0].summary, '旧简介');
  assert.equal(decodedV1.mindmap.edges.length, 1);

  // 更早期的 input -> ai -> markdown 拆分节点格式同样透明迁移
  const legacyFlowJson = Buffer.from(
    JSON.stringify({
      version: 1,
      nodes: [
        { id: 'in1', kind: 'input', inputRole: 'task', name: '输入任务', content: '汇总旧文档', x: 0, y: 0 },
        { id: 'ai1', kind: 'ai', name: 'AI 节点', aiConfig: { providerId: 'openai', model: 'gpt-5.4' }, x: 200, y: 0 },
        { id: 'md1', kind: 'markdown', name: '旧输出规格', content: '# 旧规格正文', x: 400, y: 0 }
      ],
      edges: [
        { id: 'le1', source: 'in1', target: 'ai1', sourcePort: 'out', targetPort: 'in' },
        { id: 'le2', source: 'ai1', target: 'md1', sourcePort: 'out', targetPort: 'in' }
      ]
    }),
    'utf8'
  );
  const decodedFlow = decodeKanbanFile(legacyFlowJson);
  assert.equal(decodedFlow.kind, 'legacy-json');
  assert.equal(decodedFlow.mindmap.nodes.length, 1);
  assert.equal(decodedFlow.mindmap.nodes[0].name, '旧输出规格');
  assert.equal(decodedFlow.mindmap.nodes[0].ai.inputs[0].content, '汇总旧文档');
  assert.equal(decodedFlow.mindmap.nodes[0].ai.markdown, '# 旧规格正文');
});

test('.kanban.html 单文件网页工程完整封装与解包 v2 归档、保留自定义查看器外壳并校验 CLI 路径识别', () => {
  const payload = {
    name: '守骨人状态机',
    mindmap: {
      version: 1,
      nodes: [
        { id: 'n-ready', name: 'Ready 待命', parentId: null, x: 0, y: 0, summary: 'Boss 入场待命', pageId: 'p-ready' },
        { id: 'n-rite', name: 'Rite 仪式', parentId: 'n-ready', x: 286, y: 0, summary: '进入招式循环' }
      ],
      edges: [{ id: 'e-loop', source: 'n-rite', target: 'n-ready', label: '回环' }],
      hiddenPages: []
    },
    pages: [
      {
        id: 'p-ready',
        name: 'Ready 状态页',
        project: {
          format: 'html-studio-v2',
          name: 'Ready 状态页',
          data: { pages: [{ component: { tagName: 'body', components: '<main><h1>Ready</h1></main>' } }] },
          js: '',
          activity: []
        }
      }
    ],
    links: [],
    sources: { 'source/kanban-flow.json': '{"views":["main","flow"]}' }
  };

  // 1. 全新生成 .kanban.html 自包含网页并无损解包
  const htmlBytes = encodeKanbanHtmlArchive(payload);
  const htmlText = htmlBytes.toString('utf8');
  assert.match(htmlText, /^<!doctype html>/i);
  assert.match(htmlText, /<script id="kanban-archive" type="application\/octet-stream">[A-Za-z0-9+/=]+<\/script>/);

  const decoded = decodeKanbanFile(htmlBytes);
  assert.equal(decoded.kind, 'archive');
  assert.equal(decoded.container, 'kanban-html');
  assert.equal(decoded.name, '守骨人状态机');
  assert.equal(decoded.mindmap.nodes.length, 2);
  assert.equal(decoded.pages.length, 1);
  assert.equal(decoded.sources['source/kanban-flow.json'], '{"views":["main","flow"]}');

  // 2. 原地保存已有自定义查看器 .kanban.html 时保留外层自定义 HTML/CSS/JS 外壳，仅更新 #kanban-archive 载荷
  const customViewerShell = [
    '<!DOCTYPE html>',
    '<html lang="zh-CN"><head><meta charset="utf-8"><title>Custom Portable Viewer</title><style>.custom-shell{color:#2563eb}</style></head>',
    '<body><div id="custom-portable-root">Custom Flow UI</div>',
    '<script id="kanban-archive" type="application/octet-stream">OLD_PLACEHOLDER</script>',
    '<script>window.__PORTABLE_VIEWER__ = true;</script></body></html>'
  ].join('\n');
  const updatedPayload = {
    ...payload,
    mindmap: {
      ...payload.mindmap,
      nodes: [...payload.mindmap.nodes, { id: 'n-stun', name: 'Stun 破甲', parentId: 'n-rite', x: 572, y: 0 }]
    }
  };
  const preservedBytes = encodeKanbanHtmlArchive(updatedPayload, { existingHtml: customViewerShell });
  const preservedText = preservedBytes.toString('utf8');
  assert.match(preservedText, /Custom Portable Viewer/);
  assert.match(preservedText, /window\.__PORTABLE_VIEWER__ = true/);
  assert.doesNotMatch(preservedText, /OLD_PLACEHOLDER/);
  const redecoded = decodeKanbanFile(preservedBytes);
  assert.equal(redecoded.mindmap.nodes.length, 3);
  assert.equal(redecoded.sources['source/kanban-flow.json'], '{"views":["main","flow"]}');

  // 3. 普通 HTML（无 #kanban-archive）或损坏 Base64 明确拒绝
  assert.throws(() => decodeKanbanFile(Buffer.from('<!doctype html><html><body><h1>普通网页</h1></body></html>', 'utf8')), /缺少 #kanban-archive/);
  assert.throws(
    () => decodeKanbanFile(Buffer.from('<!doctype html><html><body><script id="kanban-archive" type="application/octet-stream">!!!bad!!!</script></body></html>', 'utf8')),
    /Base64 数据损坏/
  );

  // 4. CLI 扩展名与参数解析支持 .kanban.html / .kanban / .docmap，拒绝普通 .html
  assert.equal(projectCli.isKanbanProjectPath('/tmp/KNELL.kanban.html'), true);
  assert.equal(projectCli.isKanbanProjectPath('/tmp/KNELL.KANBAN.HTML'), true);
  assert.equal(projectCli.isKanbanProjectPath('/tmp/KNELL.kanban'), true);
  assert.equal(projectCli.isKanbanProjectPath('/tmp/normal.html'), false);
  assert.equal(projectCli.projectStem('/tmp/KNELL_BOSS.kanban.html'), 'KNELL_BOSS');
  assert.equal(projectCli.normalizeProjectSavePath('/tmp/out.html', true), '/tmp/out.kanban.html');
  assert.equal(
    projectCli.extractProjectPathFromArgv(['/Applications/Kanban.app/Contents/MacOS/Kanban', '--flag', '/tmp/boss.kanban.html'], { isPackaged: true }),
    path.resolve('/tmp/boss.kanban.html')
  );
});
