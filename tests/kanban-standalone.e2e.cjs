const { _electron: electron } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const path = require('node:path');

(async () => {
  const root = path.resolve(__dirname, '..');
  const userData = path.join(root, '.runtime-test', 'kanban-standalone-' + Date.now());
  await fs.mkdir(userData, { recursive: true });
  const sampleProjectDir = path.join(userData, 'sample-project');
  await fs.mkdir(path.join(sampleProjectDir, 'src'), { recursive: true });
  await fs.writeFile(path.join(sampleProjectDir, 'README.md'), '# Kanban Flow\n\n用于验证工程源码导入。', 'utf8');
  await fs.writeFile(path.join(sampleProjectDir, 'src', 'main.js'), 'export const product = "Kanban Flow";\n', 'utf8');
  await fs.writeFile(path.join(sampleProjectDir, '.env'), 'API_KEY=must-not-import\n', 'utf8');

  // 启动本地离线 Mock 模型服务，验证模型列表拉取、三段式工作台点击触发生成与节点简介同步回写
  const apiCalls = [];
  let holdGeneration;
  let toolPath = 'proof.md';
  const agentRoot = await fs.mkdtemp(path.join(require('node:os').tmpdir(), 'kanban-agent-'));
  const agentMarker = require('node:crypto').randomUUID();
  await fs.writeFile(path.join(agentRoot, 'proof.md'), agentMarker);

  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', chunk => { raw += chunk; });
    req.on('end', async () => {
      apiCalls.push({ method: req.method, url: req.url, headers: req.headers, body: raw ? JSON.parse(raw) : null });
      res.setHeader('Content-Type', 'application/json');
      if (req.method === 'GET' && req.url === '/v1/models') {
        res.end(JSON.stringify({ data: [{ id: 'mock-gpt-4.1' }, { id: 'mock-o4-mini' }] }));
        return;
      }
      if (req.method === 'POST' && req.url === '/v1/responses') {
        if (holdGeneration) await holdGeneration;
        const body = JSON.parse(raw);
        if (body.tools?.length) {
          const output = body.input.find(entry => entry.type === 'function_call_output');
          if (!output) {
            const thought = { id: 'msg_thought', type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '先读取目标文件核实工程标记。', annotations: [] }] };
            const fc = { id: 'fc_test', type: 'function_call', call_id: 'call_test', name: 'project_read_file', arguments: JSON.stringify({ path: toolPath, start: 1 }) };
            const events = [
              { type: 'response.output_item.added', output_index: 0, item: thought },
              { type: 'response.output_text.delta', item_id: thought.id, output_index: 0, content_index: 0, delta: '先读取目标文件核实工程标记。' },
              { type: 'response.output_item.done', output_index: 0, item: { ...thought, status: 'completed' } },
              { type: 'response.output_item.added', output_index: 1, item: fc },
              { type: 'response.output_item.done', output_index: 1, item: { ...fc, status: 'completed' } },
              { type: 'response.completed', response: { id: 'resp_1', created_at: 1, model: body.model, output: [thought, fc], usage: { input_tokens: 10, output_tokens: 10, total_tokens: 20 } } }
            ];
            res.setHeader('Content-Type', 'text/event-stream');
            res.end(events.map(event => 'data: ' + JSON.stringify(event) + '\n\n').join(''));
            return;
          }
          const htmlReply = 'NODE_SUMMARY: 已核实工程文件并更新系统结构页面。\n---\n<h1>' + JSON.stringify(output.output) + '</h1>';
          const item = { id: 'msg_test', type: 'message', role: 'assistant', content: [] };
          const events = [
            { type: 'response.output_item.added', output_index: 0, item },
            { type: 'response.output_text.delta', item_id: item.id, output_index: 0, content_index: 0, delta: htmlReply },
            { type: 'response.output_item.done', output_index: 0, item: { ...item, status: 'completed' } },
            { type: 'response.completed', response: { id: 'resp_2', created_at: 2, model: body.model, output: [item], usage: { input_tokens: 10, output_tokens: 10, total_tokens: 20 } } }
          ];
          res.setHeader('Content-Type', 'text/event-stream');
          res.end(events.map(event => 'data: ' + JSON.stringify(event) + '\n\n').join(''));
          return;
        }
        const isMd = raw.includes('直接输出结构清晰的 Markdown');
        const responseCount = apiCalls.filter(call => call.url === '/v1/responses').length;
        const content = isMd
          ? 'NODE_SUMMARY: 概括产品双端同步规范与安全存储策略。\n---\n# 产品规格说明\n\n- **核心架构**：节点内嵌三段式 AI 工作台\n- **安全性**：密钥本机独立存储\n\n| 格式 | 支持 |\n| --- | --- |\n| HTML | 是 |\n| Markdown | 是 |'
          : 'NODE_SUMMARY: ' + (responseCount === 1 ? '展示系统核心分层与模块边界概览。' : '更新后的系统核心分层与实时发布概览。') + '\n---\n<!doctype html><html><head><style>.banner{color:#1d4ed8;padding:16px}</style></head><body><section class="banner"><h1>' + (responseCount === 1 ? 'AI 生成发布页' : 'AI 更新发布页') + '</h1><p>来自文本素材与提示词</p></section><script>evil()</script></body></html>';
        res.setHeader('Content-Type', 'text/event-stream');
        const item = { id: 'msg_doc', type: 'message', role: 'assistant', content: [] };
        const reasoning = { id: 'r1', type: 'reasoning', summary: [] };
        const events = [
          { type: 'response.output_item.added', output_index: 0, item: reasoning },
          { type: 'response.reasoning_summary_part.added', item_id: 'r1', summary_index: 0, part: { type: 'summary_text', text: '' } },
          { type: 'response.reasoning_summary_text.delta', item_id: 'r1', summary_index: 0, delta: '整理页面结构' },
          { type: 'response.output_item.done', output_index: 0, item: { ...reasoning, summary: [{ type: 'summary_text', text: '整理页面结构' }] } },
          { type: 'response.output_item.added', output_index: 1, item },
          { type: 'response.output_text.delta', item_id: item.id, output_index: 1, content_index: 0, delta: content },
          { type: 'response.output_item.done', output_index: 1, item: { ...item, status: 'completed', content: [{ type: 'output_text', text: content, annotations: [] }] } },
          { type: 'response.completed', response: { id: 'resp', created_at: 1, model: body.model, output: [item], usage: { input_tokens: 10, output_tokens: 10, total_tokens: 20 } } }
        ];
        res.end(events.map(e => 'data: ' + JSON.stringify(e) + '\n\n').join(''));
        return;
      }
      res.statusCode = 404;
      res.end(JSON.stringify({ error: 'not found' }));
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const mockPort = server.address().port;
  const mockBaseUrl = `http://127.0.0.1:${mockPort}/v1`;

  const env = { ...process.env, STUDIO_TEST_USER_DATA: userData, STUDIO_TEST_PROJECT_DIR: sampleProjectDir };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.STUDIO_TOOL_ROLE;
  delete env.HUB_EXECUTABLE;

  let app;
  const errors = [];
  try {
    app = await electron.launch({
      ...(process.env.STUDIO_EXECUTABLE
        ? { executablePath: process.env.STUDIO_EXECUTABLE, args: [] }
        : { args: [path.join(root, 'electron/kanban-main.cjs')] }),
      env,
      timeout: 60000
    });
    const page = await app.firstWindow();
    page.setDefaultTimeout(15000);
    page.on('pageerror', error => errors.push(error.message));
    await page.waitForSelector('body[data-ready="true"]', { timeout: 30000 });
    assert.equal(await page.evaluate(() => typeof grapesjs), 'undefined');

    const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
    const state = () => page.evaluate(() => window.kanban.state());
    const idle = () => page.evaluate(() => window.kanban.idle());
    const card = id => page.locator('.topic[data-id="' + id + '"]');

    async function context(target, label) {
      await target.click({ button: 'right' });
      await page.getByRole('menuitem', { name: label, exact: true }).click();
      await idle();
    }
    async function renameInline(text) {
      await page.locator('.rename').waitFor();
      await page.locator('.rename').fill(text);
      await page.locator('.rename').press('Enter');
      await idle();
    }

    // 1. 统一思维导图父子分支与任意连线回归
    await page.locator('#map').click({ button: 'right', position: { x: 80, y: 80 } });
    await page.getByRole('menuitem', { name: '新建主题', exact: true }).click();
    await idle();
    await renameInline('产品总览');
    const rootId = (await state()).nodes[0].id;
    await context(card(rootId), '新建子主题');
    await renameInline('系统结构');
    await context(card(rootId), '新建子主题');
    await renameInline('产品规格');
    const archId = (await state()).nodes.find(n => n.name === '系统结构').id;
    const specId = (await state()).nodes.find(n => n.name === '产品规格').id;
    assert.equal((await state()).nodes.length, 3);
    console.log('PASS 独立应用模式无 HUB 直接启动，右键创建思维导图父子分支');

    await context(card(rootId), '重命名');
    await page.locator('.rename').fill('编辑后总览');
    await context(card(archId), '重命名');
    assert.equal(await page.locator('.rename').inputValue(), '系统结构');
    await page.locator('.rename').press('Escape');
    assert.equal((await state()).nodes.find(n => n.id === rootId).name, '编辑后总览');

    // 右键弹出菜单后，左键点击画布空白处必须立即关闭菜单
    await card(archId).click({ button: 'right' });
    await page.locator('#menu:not([hidden])').waitFor();
    await page.locator('#map').click({ position: { x: 16, y: 16 } });
    await page.locator('#menu').waitFor({ state: 'hidden' });
    if (process.platform === 'darwin') {
      const target = card(archId), pos = { clientX: 120, clientY: 140, button: 2 };
      await target.dispatchEvent('pointerdown', { ...pos, pointerType: 'mouse', buttons: 2 });
      const entry = page.getByRole('menuitem', { name: '重命名', exact: true });
      await entry.waitFor();
      const first = await entry.elementHandle();
      await target.evaluate((el, coords) => el.dispatchEvent(new MouseEvent('contextmenu', { ...coords, bubbles: true, cancelable: true })), pos);
      assert.equal(await first.evaluate(el => el.isConnected), true);
      await entry.click();
      assert.equal(await page.locator('.rename').inputValue(), '系统结构');
      await page.locator('.rename').press('Escape');
      await card(rootId).click({ modifiers: ['Control'] });
      await page.getByRole('menuitem', { name: '重命名', exact: true }).waitFor();
      await page.keyboard.press('Escape');
    }
    await app.evaluate(({ dialog }) => {
      const original = dialog.showSaveDialog;
      dialog.showSaveDialog = () => new Promise(resolve => { globalThis.finishTestSave = () => { dialog.showSaveDialog = original; resolve({ canceled: true }); }; });
    });
    await page.locator('[data-menu="file"]').click();
    await page.getByRole('menuitem', { name: '工程另存为…', exact: true }).click();
    await card(specId).click({ button: 'right' });
    await page.getByRole('menuitem', { name: '正在处理画布操作…' }).waitFor();
    await app.evaluate(() => globalThis.finishTestSave());
    await page.getByRole('menuitem', { name: '重命名', exact: true }).click();
    assert.equal(await page.locator('.rename').inputValue(), '产品规格');
    await page.locator('.rename').press('Escape');
    console.log('PASS 重命名、Mac Control 点按及保存等待期间均不吞掉节点菜单');

    const box = await card(archId).boundingBox();
    await page.mouse.move(box.x + 40, box.y + 25);
    await page.mouse.down();
    await page.mouse.move(box.x + 120, box.y - 40, { steps: 10 });
    await page.mouse.up();
    await idle();
    const moved = (await state()).nodes.find(n => n.id === archId);
    await card(archId).click();
    await page.keyboard.press(mod + '+z');
    await idle();
    assert.notEqual((await state()).nodes.find(n => n.id === archId).x, moved.x);
    await page.keyboard.press(mod + '+Shift+z');
    await idle();
    assert.equal((await state()).nodes.find(n => n.id === archId).x, moved.x);

    const start = await card(archId).locator('.port').boundingBox();
    const end = await card(specId).boundingBox();
    await page.mouse.move(start.x + 6, start.y + 6);
    await page.mouse.down();
    await page.mouse.move(end.x + 60, end.y + 25, { steps: 10 });
    await page.mouse.up();
    await idle();
    assert.equal((await state()).edges.length, 1);
    // 选中节点时自动启用聚焦聚光灯，且所有树连线与跨节点连线均为纯直角正交折线（无曲线或斜线）
    await card(archId).click();
    assert.equal(await page.locator('#map.has-focus').count(), 1);
    assert.equal(await page.locator('#edges .relationship.active-rel').count(), 1);
    assert.equal(await card(specId).evaluate(el => el.classList.contains('related-peer')), true);
    const allOrthogonal = await page.evaluate(() => {
      const paths = [...document.querySelectorAll('#edges path.branch, #edges path.relationship')];
      if (!paths.length) return false;
      return paths.every(p => {
        const d = p.getAttribute('d') || '';
        if (/[CQSTA]/i.test(d)) return false;
        const pts = [...d.matchAll(/(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)/g)].map(m => [Number(m[1]), Number(m[2])]);
        for (let i = 0; i < pts.length - 1; i++) {
          if (pts[i][0] !== pts[i + 1][0] && pts[i][1] !== pts[i + 1][1]) return false;
        }
        return pts.length >= 2;
      });
    });
    assert.equal(allOrthogonal, true);
    // 自动整理保持严格从左到右单向树形结构：根节点位于左侧，子节点统一向右对齐展开
    await page.locator('[data-menu="edit"]').click();
    await page.getByRole('menuitem', { name: '自动整理', exact: true }).click();
    await idle();
    const arrangedNodes = (await state()).nodes;
    const rNode = arrangedNodes.find(n => n.id === rootId);
    const aNode = arrangedNodes.find(n => n.id === archId);
    const sNode = arrangedNodes.find(n => n.id === specId);
    assert.equal(rNode.x, 0);
    assert.equal(aNode.x, sNode.x);
    assert.ok(aNode.x > rNode.x);
    assert.equal(await card(archId).getAttribute('data-side'), 'right');
    assert.equal(await card(specId).getAttribute('data-side'), 'right');
    console.log('PASS 独立模式拖拽、撤销重做、从左到右树形自动整理、直角避障连线与聚焦高亮正常');

    await context(card(specId), '打开 HTML 编辑器');
    await page.locator('#toast.error').waitFor({ state: 'visible' });
    assert.match(await page.locator('#toast').textContent(), /独立思维导图模式/);
    console.log('PASS 独立模式点击打开 HTML 编辑器给出清晰提示且不崩溃');

    // 2. 全局模型服务商配置 + 自动拉取模型列表
    await page.locator('button[data-menu="ai"]').click();
    await page.getByRole('menuitem', { name: '模型服务商设置…', exact: true }).click();
    await page.locator('#provider-dialog[open]').waitFor();
    await page.locator('#provider-protocol').selectOption('sub2api');
    await page.locator('#provider-base-url').fill(mockBaseUrl);
    await page.locator('#provider-api-key').fill('sk-e2e-secret-999');
    await page.locator('#provider-fetch-models').click();
    await idle();
    await page.locator('#provider-models-preview .model-chip').first().waitFor();
    assert.match(await page.locator('#provider-models-preview').innerText(), /mock-gpt-4\.1/);
    await page.locator('#provider-form button.primary').click();
    await page.locator('#provider-dialog').waitFor({ state: 'hidden' });
    await idle();
    assert.equal(apiCalls.filter(c => c.url === '/v1/models').length, 1);
    console.log('PASS 全局模型服务商保存密钥并拉取模型列表成功');

    // 3. 双击「系统结构」思维导图节点，打开固定三段式工作台（输入 → AI 模型与运行 → 输出与节点简介）
    const sampleTxtPath = path.join(userData, 'spec-input.md');
    await fs.writeFile(sampleTxtPath, '产品代号：Kanban Flow\n目标平台：macOS 与 Windows', 'utf8');
    const importedData = await page.evaluate(p => window.studio.importText({ filePath: p }), sampleTxtPath);
    assert.equal(importedData.ok, true);
    assert.match(importedData.data.content, /Kanban Flow/);

    await card(archId).dblclick();
    await page.locator('#workbench-dialog[open]').waitFor();
    assert.equal(await page.locator('#wb-node-name').inputValue(), '系统结构');

    // 左侧以多个输入子节点形式组织输入给 AI 的内容（任务说明子节点 + 提示词子节点 + 导入工程源码子节点）
    assert.equal(await page.locator('#wb-subnode-list .wb-subnode').count(), 1);
    await page.locator('#wb-input-name').fill('发布页生成任务');
    await page.locator('#wb-input-content').fill('根据资料生成产品发布页与系统结构说明');
    await page.locator('[data-add-subnode="prompt"]').click();
    assert.equal(await page.locator('#wb-subnode-list .wb-subnode').count(), 2);
    await page.locator('#wb-input-name').fill('排版规范');
    await page.locator('#wb-input-content').fill('保持结构清晰，使用小标题。');
    await page.locator('#wb-import-project').click();
    await idle();
    assert.equal(await page.locator('#wb-subnode-list .wb-subnode').count(), 3);
    const importedProjectContent = await page.locator('#wb-input-content').inputValue();
    assert.match(importedProjectContent, /【文件清单/);
    assert.match(importedProjectContent, /src\/main\.js/);
    assert.match(importedProjectContent, /Kanban Flow/);
    assert.doesNotMatch(importedProjectContent, /must-not-import/);

    // 支持新增并删除多余子节点，子画布卡片仅显示标题行，悬停时展示完整输入内容
    await page.locator('[data-add-subnode="text"]').click();
    assert.equal(await page.locator('#wb-subnode-list .wb-subnode').count(), 4);
    await page.locator('#wb-subnode-list .wb-subnode').nth(3).locator('.wb-subnode-del').click();
    assert.equal(await page.locator('#wb-subnode-list .wb-subnode').count(), 3);
    assert.equal(await page.locator('#wb-subnode-list .wb-subnode-preview').count(), 0);
    await page.locator('#wb-subnode-list .wb-subnode').first().hover();
    await page.locator('#wb-subnode-tooltip:not([hidden])').waitFor();
    assert.match(await page.locator('#wb-subnode-tooltip').innerText(), /发布页生成任务[\s\S]*根据资料生成产品发布页与系统结构说明/);

    // 中间配置模型与参数
    await page.locator('#wb-provider').selectOption('sub2api');
    await page.locator('#wb-model-select').selectOption('mock-gpt-4.1');
    assert.equal(await page.locator('#wb-model').inputValue(), 'mock-gpt-4.1');
    await page.locator('#wb-temperature').fill('0.35');
    await page.locator('#wb-top-p').fill('0.9');
    await page.locator('#wb-max-tokens').fill('2048');
    assert.deepEqual(await page.locator('#wb-reasoning option').evaluateAll(options => options.map(option => option.value)), ['', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra']);
    await page.locator('#wb-reasoning').selectOption('ultra');
    await page.locator('#wb-output-format').selectOption('html');

    // 仅保存工作台配置绝不自动触发模型请求
    await page.locator('#wb-save').click();
    await page.locator('#workbench-dialog').waitFor({ state: 'hidden' });
    await idle();
    assert.equal(apiCalls.filter(c => c.url === '/v1/responses').length, 0);

    const savedArch = (await state()).nodes.find(n => n.id === archId);
    assert.equal(savedArch.parentId, rootId);
    assert.equal(savedArch.ai.inputs.length, 3);
    assert.equal(savedArch.ai.inputs[0].name, '发布页生成任务');
    assert.equal(savedArch.ai.inputs[1].name, '排版规范');
    // 平时不显示右上角 AI / HTML / MD 静态标识，仅在工作中显示状态
    assert.equal(await card(archId).locator('.page-mark').count(), 0);
    assert.deepEqual(savedArch.ai.config, {
      providerId: 'sub2api',
      model: 'mock-gpt-4.1',
      temperature: 0.35,
      topP: 0.9,
      maxTokens: 2048,
      reasoningEffort: 'ultra',
      timeoutSeconds: 120
    });
    // 配置过 AI 的节点依然是标准思维导图节点，可任意连线到根主题而不报错
    await context(card(archId), '连接到…');
    await card(rootId).click();
    await idle();
    assert.equal((await state()).edges.length, 2);
    console.log('PASS 双击思维导图节点保存内嵌三段式配置，不自动发请求且支持任意导图连线');

    // 4. 验证版本冲突可见、草稿保留且可安全退出
    await card(archId).dblclick();
    await page.locator('#workbench-dialog[open]').waitFor();
    assert.equal(await page.locator('#wb-subnode-list .wb-subnode').count(), 3);
    const pendingDraft = '版本冲突时保留这段任务草稿';
    await page.locator('#wb-subnode-list .wb-subnode').first().click();
    await page.locator('#wb-input-content').fill(pendingDraft);
    assert.equal(await page.evaluate(async () => (await window.studio.mindmapSave(window.kanban.state())).ok), true);
    await page.locator('#wb-save').click();
    await page.locator('#wb-error').filter({ hasText: '重新载入' }).waitFor();
    assert.equal(await page.locator('#wb-input-content').inputValue(), pendingDraft);
    await page.keyboard.press('Escape');
    await page.locator('#workbench-dialog').waitFor({ state: 'hidden' });
    await page.locator('[data-menu="view"]').click();
    await page.getByRole('menuitem', { name: '重新载入', exact: true }).click();
    await idle();
    assert.equal((await state()).nodes.find(n => n.id === archId).ai.inputs[0].content, '根据资料生成产品发布页与系统结构说明');
    console.log('PASS 工作台版本冲突提示清晰、草稿保留且可退出');

    // 5. 运行 AI 生成 HTML 页面与节点简介，验证非阻塞「工作中…」与卡片简介回显
    let releaseGeneration;
    holdGeneration = new Promise(resolve => { releaseGeneration = resolve; });
    await context(card(archId), '运行 AI 生成 / 更新');
    try {
      await card(archId).locator('.page-mark').filter({ hasText: '工作中' }).waitFor();
      await card(specId).click();
      await page.keyboard.press('F2');
      await renameInline('模型工作时改名规格');
      assert.equal((await state()).nodes.find(n => n.id === specId).name, '模型工作时改名规格');
      assert.equal(await card(archId).getAttribute('aria-busy'), 'true');
    } finally { releaseGeneration(); holdGeneration = null; }

    await page.waitForFunction(id => Boolean(window.kanban.state().nodes.find(n => n.id === id)?.pageId), archId);
    await idle();

    // 画布节点仅显示精简标题（不常驻渲染简介文本），悬停节点时通过浮层完整展示简介且自动避让窗口边界
    assert.equal((await state()).nodes.length, 3);
    assert.equal(await card(archId).locator('.page-mark').count(), 0);
    assert.equal(await card(archId).locator('.topic-sub').count(), 0);
    assert.equal((await card(archId).innerText()).trim(), '系统结构');
    const archAfterHtml = (await state()).nodes.find(n => n.id === archId);
    assert.equal(archAfterHtml.summary, '展示系统核心分层与模块边界概览。');
    await card(archId).hover();
    await page.locator('#node-tooltip:not([hidden])').waitFor();
    assert.match(await page.locator('#node-tooltip').innerText(), /展示系统核心分层与模块边界概览。/);
    const tipRect = await page.locator('#node-tooltip').boundingBox();
    const vp = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
    assert.ok(tipRect.x >= 8 && tipRect.x + tipRect.width <= vp.width - 8 && tipRect.y >= 44 && tipRect.y + tipRect.height <= vp.height - 32);
    await page.mouse.move(12, 60);
    await page.locator('#node-tooltip').waitFor({ state: 'hidden' });

    const chatCallsAfterHtml = apiCalls.filter(c => c.url === '/v1/responses');
    assert.equal(chatCallsAfterHtml.length, 1);
    assert.equal(chatCallsAfterHtml[0].headers.authorization, 'Bearer sk-e2e-secret-999');
    assert.equal(chatCallsAfterHtml[0].body.model, 'mock-gpt-4.1');
    assert.equal(chatCallsAfterHtml[0].body.max_output_tokens, 2048);
    assert.deepEqual(chatCallsAfterHtml[0].body.reasoning, { effort: 'ultra', summary: 'auto' });
    assert.equal(await page.locator('#console-rows .console-entry').filter({ hasText: /模型推理摘要：.*整理页面结构/ }).count(), 1);
    assert.match(JSON.stringify(chatCallsAfterHtml[0].body.input), /保持结构清晰/);
    assert.match(JSON.stringify(chatCallsAfterHtml[0].body.input), /根据资料生成产品发布页/);
    assert.match(JSON.stringify(chatCallsAfterHtml[0].body.input), /Kanban Flow/);

    const htmlProject = await page.evaluate(id => window.studio.libraryProject(id), archAfterHtml.pageId);
    assert.equal(htmlProject.ok, true);
    assert.match(JSON.stringify(htmlProject.data.data), /AI 生成发布页/);
    assert.match(JSON.stringify(htmlProject.data.data), /\.banner\{color:#1d4ed8/);
    assert.doesNotMatch(JSON.stringify(htmlProject.data.data), /evil\(\)/);
    assert.doesNotMatch(JSON.stringify(htmlProject.data.data), /NODE_SUMMARY/);

    // 再次运行只更新同一节点的 pageId 与节点简介
    await context(card(archId), '运行 AI 生成 / 更新');
    await page.waitForFunction(id => document.querySelector('.topic[data-id="' + id + '"]').getAttribute('aria-busy') === 'false', archId);
    await idle();
    const archAfterSecondRun = (await state()).nodes.find(n => n.id === archId);
    assert.equal(archAfterSecondRun.pageId, archAfterHtml.pageId);
    assert.equal(archAfterSecondRun.summary, '更新后的系统核心分层与实时发布概览。');
    const updatedHtmlProject = await page.evaluate(id => window.studio.libraryProject(id), archAfterHtml.pageId);
    assert.match(JSON.stringify(updatedHtmlProject.data.data), /AI 更新发布页/);

    // 双击已生成 HTML 的节点：优先通过 HUB 打开 HTML Editor，未连接 HUB 时自动用默认浏览器打开节点生成的 HTML 内容
    await app.evaluate(({ shell }) => {
      globalThis.__openedExternalUrls = [];
      shell.openExternal = async url => { globalThis.__openedExternalUrls.push(url); };
    });
    await card(archId).dblclick();
    await idle();
    assert.equal(await page.locator('#workbench-dialog[open]').count(), 0);
    assert.equal(await page.locator('#toast.error').count(), 0);
    assert.match(await page.locator('#toast').textContent(), /默认浏览器.*系统结构/);
    const browserUrls = await app.evaluate(() => globalThis.__openedExternalUrls);
    assert.equal(browserUrls.length, 1);
    const previewRes = await fetch(browserUrls[0]);
    assert.equal(previewRes.status, 200);
    const previewHtml = await previewRes.text();
    assert.match(previewHtml, /<title>系统结构<\/title>/);
    assert.match(previewHtml, /\.banner\{color:#1d4ed8;padding:16px\}/);
    assert.match(previewHtml, /<h1>AI 更新发布页<\/h1>/);
    assert.doesNotMatch(previewHtml, /evil\(\)/);

    // 即使本机 HUB 可用：双击同一节点依然直接打开生成的 HTML 页面（不误弹 HTML 编辑器）；显式点击「打开 HTML 编辑器」才经 HUB 打开编辑页
    const outputEditorModPath = path.join(root, 'electron/output-editor.cjs');
    await app.evaluate((_electron, modPath) => {
      const bridge = process.mainModule.require(modPath);
      globalThis.__origCli = bridge.cli;
      globalThis.__hubInvocations = [];
      bridge.cli = async () => async (cap, input) => {
        globalThis.__hubInvocations.push([cap, input]);
        if (cap === 'dev.kanban.app.library') return { id: 'hub-reg-arch', path: input.args[0] };
        if (cap === 'dev.kanban.editor.open') return { status: 'ready', path: globalThis.__hubInvocations[0][1].args[0] };
        throw new Error('unexpected capability: ' + cap);
      };
    }, outputEditorModPath);
    try {
      await card(archId).dblclick();
      await idle();
      assert.equal((await app.evaluate(() => globalThis.__hubInvocations)).length, 0);
      assert.equal((await app.evaluate(() => globalThis.__openedExternalUrls)).length, 2);

      await context(card(archId), '打开 HTML 编辑器');
      await idle();
      const hubInvocations = await app.evaluate(() => globalThis.__hubInvocations);
      assert.equal(hubInvocations.length, 2);
      assert.equal(hubInvocations[0][0], 'dev.kanban.app.library');
      assert.equal(hubInvocations[1][0], 'dev.kanban.editor.open');
      assert.equal((await app.evaluate(() => globalThis.__openedExternalUrls)).length, 2);
    } finally {
      await app.evaluate((_electron, modPath) => {
        const bridge = process.mainModule.require(modPath);
        if (bridge && globalThis.__origCli) bridge.cli = globalThis.__origCli;
      }, outputEditorModPath);
    }
    console.log('PASS 双击已生成 HTML 的节点始终直接打开生成的 HTML 页面，显式点击打开 HTML 编辑器才经 HUB 打开编辑页面');

    // 6. 双击「模型工作时改名规格」节点，在工作台内直接运行生成 Markdown 文档与节点简介并预览导出
    await card(specId).dblclick();
    await page.locator('#workbench-dialog[open]').waitFor();
    await page.locator('#wb-input-content').fill('整理产品核心规格说明');
    await page.locator('#wb-provider').selectOption('sub2api');
    await page.locator('#wb-model-select').selectOption('mock-gpt-4.1');
    await page.locator('#wb-output-format').selectOption('markdown');
    await page.locator('#wb-run-ai').click();
    await page.waitForFunction(id => Boolean(window.kanban.state().nodes.find(n => n.id === id)?.ai?.markdown), specId);
    await idle();

    assert.equal(await page.locator('#wb-summary').inputValue(), '概括产品双端同步规范与安全存储策略。');
    assert.match(await page.locator('#md-preview').innerHTML(), /<h1>产品规格说明<\/h1>/);
    assert.match(await page.locator('#md-preview').innerHTML(), /<table>/);
    await page.locator('#wb-cancel').click();
    await page.locator('#workbench-dialog').waitFor({ state: 'hidden' });
    assert.equal(await card(specId).locator('.topic-sub').count(), 0);
    await card(specId).hover();
    await page.locator('#node-tooltip:not([hidden])').waitFor();
    assert.match(await page.locator('#node-tooltip').innerText(), /概括产品双端同步规范与安全存储策略。/);
    await page.mouse.move(12, 60);

    const specNode = (await state()).nodes.find(n => n.id === specId);
    const exportedMdPath = path.join(userData, 'exported-spec.md');
    const exportRes = await page.evaluate(
      ({ name, content, targetPath }) => window.studio.exportMarkdown({ name, content, targetPath }),
      { name: specNode.name, content: specNode.ai.markdown, targetPath: exportedMdPath }
    );
    assert.equal(exportRes.ok && exportRes.data.exported, true);
    assert.match(await fs.readFile(exportedMdPath, 'utf8'), /# 产品规格说明/);
    console.log('PASS 节点内嵌 AI 生成 HTML 与 Markdown、自动回写节点简介、实时预览及 .md 导出均通过');

    // 7. 不调用 AI 也可在节点工作台手动写入 HTML 并保存
    await card(rootId).dblclick();
    await page.locator('#workbench-dialog[open]').waitFor();
    await page.locator('#wb-output-format').selectOption('html');
    await page.locator('#wb-html-source').fill('<main><h1>手动总览页</h1></main>');
    const multiLineSummary = '第一行：手写的总览节点介绍\n第二行：完整保留多行换行与长文本细节说明，节点卡片本身仅显示标题。';
    await page.locator('#wb-summary').fill(multiLineSummary);
    await page.locator('#wb-save').click();
    await page.locator('#workbench-dialog').waitFor({ state: 'hidden' });
    await idle();
    assert.ok((await state()).nodes.find(n => n.id === rootId).pageId);
    assert.equal(await card(rootId).locator('.topic-sub').count(), 0);
    await card(rootId).hover();
    await page.locator('#node-tooltip:not([hidden])').waitFor();
    assert.equal(await page.locator('#node-tooltip .hover-popover-body').textContent(), multiLineSummary);
    await page.mouse.move(12, 60);
    assert.equal(apiCalls.filter(c => c.url === '/v1/responses').length, 3);
    console.log('PASS 节点工作台支持手动写入 HTML 与自定义节点简介');

    // 8. 持久化、工程授权读取、Console 思考过程与密钥隔离校验
    const saved = await state();
    await page.reload();
    await page.locator('body[data-ready="true"]').waitFor();
    assert.deepEqual((await state()).nodes, saved.nodes);
    assert.deepEqual((await state()).edges, saved.edges);
    const rawMindmap = await fs.readFile(path.join(userData, 'mindmap.json'), 'utf8');
    assert.doesNotMatch(rawMindmap, /sk-e2e-secret-999/);

    const agentInput = {
      name: archAfterHtml.name,
      outputFormat: 'html',
      targetPageId: archAfterHtml.pageId,
      aiConfig: archAfterHtml.ai.config,
      inputs: { task: '读取 "' + agentRoot + '" 并生成页面', prompt: '', text: '' }
    };
    await app.evaluate(({ dialog }) => { dialog.showMessageBox = async () => ({ response: 0 }); });
    const denied = await page.evaluate(input => window.studio.runAi(input), agentInput);
    assert.equal(denied.ok, false);
    assert.match(denied.error, /未授权/);
    assert.equal(apiCalls.filter(call => call.body?.tools?.length).length, 0);

    await app.evaluate(({ dialog }) => { dialog.showMessageBox = async () => ({ response: 1 }); });
    const generated = await page.evaluate(input => window.studio.runAi(input), agentInput);
    assert.equal(generated.ok, true, generated.error);
    assert.equal(generated.data.pageId, archAfterHtml.pageId);
    assert.equal(generated.data.summary, '已核实工程文件并更新系统结构页面。');
    const proof = await page.evaluate(id => window.studio.libraryProject(id), archAfterHtml.pageId);
    assert.ok(JSON.stringify(proof.data).includes(agentMarker));
    assert.equal(apiCalls.filter(call => call.body?.tools?.length).length, 2);

    toolPath = 'missing.md';
    const failed = await page.evaluate(input => window.studio.runAi(input), agentInput);
    assert.equal(failed.ok, false);
    assert.match(failed.error, /read_file.*missing.md.*ENOENT/);

    const journal = await fs.readFile(path.join(userData, 'debug-logs', 'agent.jsonl'), 'utf8');
    assert.ok(!journal.includes(agentMarker) && !journal.includes('sk-e2e-secret-999') && !journal.includes('先读取目标文件核实工程标记'));
    const records = journal.trim().split('\n').map(line => JSON.parse(line));
    const failure = records.findLast(record => record.event === 'generation-failed');
    assert.equal(failure.model, archAfterHtml.ai.config.model);
    assert.match(failure.message, /ENOENT/);
    assert.ok(records.some(record => record.runId === failure.runId && record.event === 'start'));

    await page.locator('#console-toggle').click();
    await page.locator('#console-rows [data-level="error"]').filter({ hasText: 'ENOENT' }).first().waitFor();
    const logs = await page.locator('#console-rows').innerText();
    assert.ok(logs.includes('思考过程：') && logs.includes('先读取目标文件核实工程标记'));
    assert.ok(logs.includes('完成 read_file · proof.md'));
    assert.ok(!logs.includes(agentMarker));
    assert.deepEqual((await page.evaluate(id => window.studio.libraryProject(id), archAfterHtml.pageId)).data, proof.data);
    await page.locator('#console-clear').click();
    assert.equal(await page.locator('.console-entry').count(), 0);
    await page.locator('#console-toggle').click();
    console.log('PASS 底部 Console 显示思考过程与失败文件错误码、不记录正文，并可清空收起');
    console.log('PASS 工程 Agent 拒绝授权时零请求；授权后实际读取标记并更新节点 HTML');

    // 9. 多语言本地化校验：默认为中文（zh-CN），支持实时切换英文（en）并跨重载持久化，再切回中文
    assert.equal(await page.evaluate(() => document.documentElement.lang), 'zh-CN');
    assert.equal(await page.locator('[data-menu="file"]').textContent(), '文件');
    await page.locator('[data-menu="language"]').click();
    await page.getByRole('menuitem', { name: 'English', exact: true }).click();
    await idle();
    assert.equal(await page.evaluate(() => document.documentElement.lang), 'en');
    assert.equal(await page.locator('[data-menu="file"]').textContent(), 'File');
    assert.equal(await page.locator('[data-menu="ai"]').textContent(), 'AI Services');
    await card(specId).dblclick();
    await page.locator('#workbench-dialog[open]').waitFor();
    assert.equal(await page.locator('#wb-save').textContent(), 'Save Node');
    await page.locator('#wb-cancel').click();
    await page.locator('#workbench-dialog').waitFor({ state: 'hidden' });
    await card(archId).dblclick();
    await idle();
    assert.match(await page.locator('#toast').textContent(), /default browser/);

    await page.reload();
    await page.locator('body[data-ready="true"]').waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.lang), 'en');
    assert.equal(await page.locator('[data-menu="view"]').textContent(), 'View');

    await page.locator('[data-menu="language"]').click();
    await page.getByRole('menuitem', { name: '简体中文', exact: true }).click();
    await idle();
    assert.equal(await page.evaluate(() => document.documentElement.lang), 'zh-CN');
    assert.equal(await page.locator('[data-menu="file"]').textContent(), '文件');
    console.log('PASS 多语言默认中文、实时切换英文与持久化恢复校验通过');

    // 10. 单一 .kanban 工程文件全量保存与全新空白环境（离线无 HUB）跨机/跨目录无损打开校验
    const beforeArchiveState = await state();
    const rootPageId = beforeArchiveState.nodes.find(n => n.id === rootId).pageId;
    const archPageId = beforeArchiveState.nodes.find(n => n.id === archId).pageId;
    const connectRes = await page.evaluate(
      input => window.studio.libraryConnect(input),
      { sourceId: rootPageId, targetId: archPageId, elementId: 'nav-arch-btn', label: '跳转系统结构' }
    );
    assert.equal(connectRes.ok, true);

    const portableFile = path.join(userData, 'portable-all-in-one.kanban');
    const firstSave = await page.evaluate(
      ({ doc, filePath }) => window.studio.projectSave({ document: doc, filePath }),
      { doc: beforeArchiveState, filePath: portableFile }
    );
    assert.equal(firstSave.ok && firstSave.data.saved, true);
    assert.equal(firstSave.data.projectFileName, 'portable-all-in-one.kanban');

    // 绑定外部 .kanban 路径后，在界面修改节点标题并按快捷键直接保存工程，验证无需弹框即可同步更新该 .kanban 文件
    await page.reload();
    await page.locator('body[data-ready="true"]').waitFor();
    assert.equal(await page.locator('#titlebar .window-title').textContent(), 'Kanban — portable-all-in-one.kanban');
    await context(card(rootId), '重命名');
    await renameInline('单文件直存总览');
    await page.keyboard.press(mod + '+s');
    await idle();
    assert.match(await page.locator('#toast').textContent(), /工程已保存：portable-all-in-one\.kanban/);

    // 校验磁盘上的 .kanban 单文件为 ZIP 容器，包含全部 HTML 快照与工程且严禁泄露任何 API Key
    const archiveRaw = await fs.readFile(portableFile);
    assert.equal(archiveRaw.subarray(0, 2).toString('utf8'), 'PK');
    assert.equal(archiveRaw.includes(Buffer.from('sk-e2e-secret-999')), false);
    const { unzipSync, strFromU8 } = require('fflate');
    const unzipped = unzipSync(archiveRaw);
    for (const [entryName, entryBytes] of Object.entries(unzipped)) {
      const text = strFromU8(entryBytes);
      assert.ok(!text.includes('sk-e2e-secret-999'), `归档条目 ${entryName} 绝不能包含 API Key`);
    }
    assert.ok(unzipped[`pages/${archPageId}/project.json`]);
    assert.ok(unzipped[`pages/${archPageId}/index.html`]);
    assert.ok(strFromU8(unzipped[`pages/${archPageId}/index.html`]).includes(agentMarker));

    // 启动全新空白 userDataB 的独立离线 Electron 实例（模拟另一台电脑 KooPC 拉取后直接打开 .kanban 文件）
    const userDataB = path.join(root, '.runtime-test', 'kanban-standalone-envB-' + Date.now());
    await fs.mkdir(userDataB, { recursive: true });
    const envB = { ...env, STUDIO_TEST_USER_DATA: userDataB };
    let appB;
    try {
      appB = await electron.launch({
        ...(process.env.STUDIO_EXECUTABLE
          ? { executablePath: process.env.STUDIO_EXECUTABLE, args: [] }
          : { args: [path.join(root, 'electron/kanban-main.cjs')] }),
        env: envB,
        timeout: 60000
      });
      const pageB = await appB.firstWindow();
      pageB.setDefaultTimeout(15000);
      pageB.on('pageerror', error => errors.push('envB: ' + error.message));
      await pageB.waitForSelector('body[data-ready="true"]', { timeout: 30000 });
      assert.equal((await pageB.evaluate(() => window.kanban.state())).nodes.length, 0);

      // 同时验证全新环境兼容打开旧版纯 JSON .kanban，再打开新版全量 .kanban 单文件工程
      const legacyJsonFile = path.join(userDataB, 'legacy-v1.kanban');
      await fs.writeFile(
        legacyJsonFile,
        JSON.stringify({
          version: 1,
          nodes: [{ id: 'leg-1', name: '旧版纯JSON节点', parentId: null, x: 0, y: 0, summary: '旧版兼容简介' }],
          edges: [],
          hiddenPages: []
        }),
        'utf8'
      );
      // Finder 交付的文件应进入同一套工程载入流程，并同步画布及标题。
      if (process.platform === 'darwin') {
        await appB.evaluate(({ app }, file) => {
          app.emit('open-file', { preventDefault() {} }, file);
        }, legacyJsonFile);
        await pageB.waitForFunction(file => window.kanban.projectFile() === file, legacyJsonFile);
        assert.equal((await pageB.evaluate(() => window.kanban.state())).nodes[0].id, 'leg-1');
      }
      const legacyOpened = await pageB.evaluate(p => window.studio.projectOpen({ filePath: p }), legacyJsonFile);
      assert.equal(legacyOpened.ok && legacyOpened.data.kind === 'legacy-json', true);

      // 打开全量自包含 portable-all-in-one.kanban 并触发界面同步
      const openedB = await pageB.evaluate(p => window.studio.projectOpen({ filePath: p }), portableFile);
      assert.equal(openedB.ok && openedB.data.kind === 'archive', true);
      assert.equal(openedB.data.pages, 2);
      assert.equal(openedB.data.links, 1);

      // 同时验证另存为 .kanban.html 单文件网页工程，以及 macOS open-file 双击直开 .kanban.html
      const portableHtmlFile = path.join(userDataB, 'portable-all-in-one.kanban.html');
      const savedHtmlProj = await pageB.evaluate(p => window.studio.projectSave({ filePath: p }), portableHtmlFile);
      assert.equal(savedHtmlProj.ok && savedHtmlProj.data.saved, true);
      const savedHtmlRaw = await fs.readFile(portableHtmlFile, 'utf8');
      assert.match(savedHtmlRaw, /^<!doctype html>/i);
      assert.match(savedHtmlRaw, /<script id="kanban-archive" type="application\/octet-stream">/);
      if (process.platform === 'darwin') {
        await appB.evaluate(({ app }, file) => {
          app.emit('open-file', { preventDefault() {} }, file);
        }, portableHtmlFile);
        await pageB.waitForFunction(file => window.kanban.projectFile() === file, portableHtmlFile);
      }

      // 切回 portable-all-in-one.kanban 继续原有全量校验
      await pageB.evaluate(p => window.studio.projectOpen({ filePath: p }), portableFile);
      await pageB.reload();
      await pageB.locator('body[data-ready="true"]').waitFor();
      assert.equal(await pageB.locator('#titlebar .window-title').textContent(), 'Kanban — portable-all-in-one.kanban');

      const stateB = await pageB.evaluate(() => window.kanban.state());
      assert.equal(stateB.nodes.length, 3);
      assert.equal(stateB.edges.length, 2);
      assert.equal(stateB.nodes.find(n => n.id === rootId).name, '单文件直存总览');

      // 验证悬停简介、AI 多输入子节点、Markdown 预览、页面跳转连接及离线 HTML 预览在空白环境 B 全部 100% 可用
      await pageB.locator(`.topic[data-id="${rootId}"]`).hover();
      await pageB.locator('#node-tooltip:not([hidden])').waitFor();
      assert.equal(await pageB.locator('#node-tooltip .hover-popover-body').textContent(), multiLineSummary);

      await pageB.locator(`.topic[data-id="${specId}"]`).dblclick();
      await pageB.locator('#workbench-dialog[open]').waitFor();
      assert.match(await pageB.locator('#md-preview').innerHTML(), /<h1>产品规格说明<\/h1>/);
      await pageB.locator('#wb-cancel').click();
      await pageB.locator('#workbench-dialog').waitFor({ state: 'hidden' });

      await pageB.locator(`.topic[data-id="${archId}"]`).click();
      await pageB.keyboard.press('Enter');
      await pageB.locator('#workbench-dialog[open]').waitFor();
      assert.equal(await pageB.locator('#wb-subnode-list .wb-subnode').count(), 3);
      assert.equal(await pageB.locator('#wb-reasoning').inputValue(), 'ultra');
      await pageB.locator('#wb-cancel').click();
      await pageB.locator('#workbench-dialog').waitFor({ state: 'hidden' });

      const linksInB = await pageB.evaluate(() => window.studio.libraryLinks());
      assert.equal(linksInB.ok && linksInB.data.length === 1, true);
      assert.equal(linksInB.data[0].label, '跳转系统结构');

      await appB.evaluate(({ shell }) => {
        globalThis.__envBOpenedUrls = [];
        shell.openExternal = async url => { globalThis.__envBOpenedUrls.push(url); };
      });
      await pageB.locator(`.topic[data-id="${archId}"]`).dblclick();
      await pageB.evaluate(() => window.kanban.idle());
      const envBUrls = await appB.evaluate(() => globalThis.__envBOpenedUrls);
      assert.equal(envBUrls.length, 1);
      const envBHtml = await (await fetch(envBUrls[0])).text();
      assert.ok(envBHtml.includes(agentMarker));
      console.log('PASS 单一 .kanban 工程文件全量保存并在全新空白离线环境无损恢复导图、多输入子节点、Markdown、HTML 工程与页面跳转关系');
    } finally {
      await appB?.close().catch(() => {});
    }

    // 9. 本机存在未启动的 HUB 时：在独立模式下点击「打开 HTML 编辑器」自动拉起本机 HUB、创建并回绑节点 HTML 页面
    {
      const mockHubDir = path.join(userData, 'mock-hub');
      const mockHubHome = path.join(mockHubDir, 'home');
      const mockStateFile = path.join(mockHubDir, 'hub-running.json');
      const mockCreatedPage = path.join(mockHubDir, 'auto-started-page.studio.json');
      await fs.mkdir(mockHubHome, { recursive: true });

      const mockScriptJs = path.join(mockHubDir, 'mock-hub-cli.cjs');
      await fs.writeFile(mockScriptJs, [
        "const fs = require('node:fs');",
        `const stateFile = ${JSON.stringify(mockStateFile)};`,
        `const createdPage = ${JSON.stringify(mockCreatedPage)};`,
        "const args = process.argv.slice(2);",
        "const isRunning = () => { try { return JSON.parse(fs.readFileSync(stateFile, 'utf8')).running === true; } catch { return false; } };",
        "if (args[0] === 'status') {",
        "  process.stdout.write(JSON.stringify({ running: isRunning() }));",
        "  process.exit(0);",
        "}",
        "if (args[0] === 'start') {",
        "  fs.writeFileSync(stateFile, JSON.stringify({ running: true, startedBy: 'cli' }));",
        "  process.stdout.write(JSON.stringify({ ok: true, running: true }));",
        "  process.exit(0);",
        "}",
        "if (args[0] === 'call') {",
        "  if (!isRunning()) { process.stderr.write(JSON.stringify({ ok: false, error: 'HUB 未启动' })); process.exit(1); }",
        "  const cap = args[1];",
        "  const idx = args.indexOf('--input');",
        "  const input = idx >= 0 ? JSON.parse(args[idx + 1]) : {};",
        "  if (cap === 'dev.kanban.editor.open') {",
        "    const proj = { format: 'html-studio-v2', name: input.name || '自动拉起页', data: { pages: [{ component: { tagName: 'body', components: '<section><h1>Auto HUB Editor</h1></section>' } }] }, js: '', activity: [] };",
        "    fs.writeFileSync(createdPage, JSON.stringify(proj, null, 2));",
        "    process.stdout.write(JSON.stringify({ status: 'ready', path: createdPage, documentId: 'doc-auto-1' }));",
        "    process.exit(0);",
        "  }",
        "}",
        "process.stderr.write('unexpected mock hub args: ' + args.join(' '));",
        "process.exit(2);"
      ].join('\n'), 'utf8');

      await fs.writeFile(
        path.join(userData, 'editor-hub.json'),
        JSON.stringify({ executable: mockScriptJs, hubHome: mockHubHome }, null, 2),
        'utf8'
      );

      // 确认初始状态 HUB 未运行；对尚无 pageId 的 specId 右键点击「打开 HTML 编辑器」应自动启动 HUB 并绑定新页面
      assert.equal(await fs.stat(mockStateFile).then(() => true).catch(() => false), false);
      await context(card(specId), '打开 HTML 编辑器');
      await idle();

      const startedState = JSON.parse(await fs.readFile(mockStateFile, 'utf8'));
      assert.equal(startedState.running, true);
      const updatedSpecNode = (await state()).nodes.find(n => n.id === specId);
      assert.ok(updatedSpecNode.pageId, '自动启动本机 HUB 后应将新建的 HTML 页面回绑到当前导图节点');
      const consoleLogText = await page.locator('#console-rows').textContent();
      assert.match(consoleLogText, /检测到本机 HUB 未启动，正在自动启动 HUB/);
      assert.match(consoleLogText, /本机 HUB 已启动/);
      console.log('PASS 独立模式下检测到本机 HUB 未启动时自动拉起 HUB 并打开 HTML 编辑器回绑节点成功');
    }

    assert.deepEqual(errors, []);
    console.log('PASS 独立模式持久化 mindmap.json 与密钥隔离校验通过');
  } finally {
    await app?.close().catch(() => {});
    await fs.rm(agentRoot, { recursive: true, force: true });
    await new Promise(resolve => server.close(resolve));
  }
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
