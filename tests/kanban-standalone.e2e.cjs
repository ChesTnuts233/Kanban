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
  await fs.writeFile(path.join(sampleProjectDir, 'src', 'main.js'), 'export const product = \"Kanban Flow\";\n', 'utf8');
  await fs.writeFile(path.join(sampleProjectDir, '.env'), 'API_KEY=must-not-import\n', 'utf8');

  // 启动本地离线 Mock 模型服务，验证模型列表拉取与点击触发真实生成（连线阶段 0 请求）
  const apiCalls = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', chunk => { raw += chunk; });
    req.on('end', () => {
      apiCalls.push({ method: req.method, url: req.url, headers: req.headers, body: raw ? JSON.parse(raw) : null });
      res.setHeader('Content-Type', 'application/json');
      if (req.method === 'GET' && req.url === '/v1/models') {
        res.end(JSON.stringify({ data: [{ id: 'mock-gpt-4.1' }, { id: 'mock-o4-mini' }] }));
        return;
      }
      if (req.method === 'POST' && req.url === '/v1/responses') {
        const body = JSON.parse(raw);
        const sys = body.instructions || '';
        const isMd = /Markdown/i.test(sys);
        const responseCount = apiCalls.filter(call => call.url === '/v1/responses').length;
        const content = isMd
          ? '# 产品规格说明\n\n- **核心架构**：输入与 AI 参数解耦\n- **安全性**：密钥本机独立存储\n\n| 格式 | 支持 |\n| --- | --- |\n| HTML | 是 |\n| Markdown | 是 |'
          : '<!doctype html><html><head><style>.banner{color:#1d4ed8;padding:16px}</style></head><body><section class="banner"><h1>' + (responseCount === 1 ? 'AI 生成发布页' : 'AI 更新发布页') + '</h1><p>来自文本素材与提示词</p></section><script>evil()</script></body></html>';
        res.setHeader('Content-Type', 'text/event-stream');
        const midpoint = Math.ceil(content.length / 2);
        res.end([
          'event: response.output_text.delta',
          'data: ' + JSON.stringify({ type: 'response.output_text.delta', delta: content.slice(0, midpoint) }),
          '',
          'event: response.output_text.delta',
          'data: ' + JSON.stringify({ type: 'response.output_text.delta', delta: content.slice(midpoint) }),
          '',
          'event: response.completed',
          'data: ' + JSON.stringify({ type: 'response.completed', response: { output_text: content } }),
          '',
          'data: [DONE]'
        ].join('\n'));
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

    // 1. 普通思维导图主题与连线回归
    await page.locator('#map').click({ button: 'right', position: { x: 80, y: 80 } });
    await page.getByRole('menuitem', { name: '新建主题', exact: true }).click();
    await idle();
    await renameInline('独立导图');
    const rootId = (await state()).nodes[0].id;
    await context(card(rootId), '新建子主题');
    await renameInline('分支一');
    await context(card(rootId), '新建子主题');
    await renameInline('分支二');
    const childId = (await state()).nodes.find(n => n.name === '分支一').id;
    const secondId = (await state()).nodes.find(n => n.name === '分支二').id;
    assert.equal((await state()).nodes.length, 3);
    console.log('PASS 独立应用模式无 HUB 直接启动，右键创建父子主题');

    const box = await card(childId).boundingBox();
    await page.mouse.move(box.x + 40, box.y + 25);
    await page.mouse.down();
    await page.mouse.move(box.x + 120, box.y - 40, { steps: 10 });
    await page.mouse.up();
    await idle();
    const moved = (await state()).nodes.find(n => n.id === childId);
    await card(childId).click();
    await page.keyboard.press(mod + '+z');
    await idle();
    assert.notEqual((await state()).nodes.find(n => n.id === childId).x, moved.x);
    await page.keyboard.press(mod + '+Shift+z');
    await idle();
    assert.equal((await state()).nodes.find(n => n.id === childId).x, moved.x);

    const start = await card(childId).locator('.port').boundingBox();
    const end = await card(secondId).boundingBox();
    await page.mouse.move(start.x + 6, start.y + 6);
    await page.mouse.down();
    await page.mouse.move(end.x + 60, end.y + 25, { steps: 10 });
    await page.mouse.up();
    await idle();
    assert.equal((await state()).edges.length, 1);
    console.log('PASS 独立模式拖拽、撤销重做、关系连线正常');

    await context(card(secondId), '打开 HTML 编辑器');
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

    // 3. 新建三类输入节点（任务说明、提示词、导入本地文本内容）
    async function createInputNode(menuLabel, nameText, contentText) {
      await page.locator('#map').click({ button: 'right', position: { x: 24, y: 120 } });
      await page.getByRole('menuitem', { name: menuLabel, exact: true }).click();
      await page.locator('#input-dialog[open]').waitFor();
      await page.locator('#input-name').fill(nameText);
      await page.locator('#input-content').fill(contentText);
      await page.locator('#input-form button.primary').click();
      await page.locator('#input-dialog').waitFor({ state: 'hidden' });
      await idle();
      return (await state()).nodes.find(n => n.name === nameText);
    }

    const sampleTxtPath = path.join(userData, 'spec-input.md');
    await fs.writeFile(sampleTxtPath, '产品代号：Kanban Flow\n目标平台：macOS 与 Windows', 'utf8');
    const importedData = await page.evaluate(p => window.studio.importText({ filePath: p }), sampleTxtPath);
    assert.equal(importedData.ok, true);
    assert.match(importedData.data.content, /Kanban Flow/);

    const taskNode = await createInputNode('新建输入节点（任务说明）…', '发布页任务', '根据资料生成产品发布页与规格文档');
    const promptNode = await createInputNode('新建输入节点（提示词）…', '排版提示词', '保持结构清晰、语义化标签');
    await page.locator('#map').click({ button: 'right', position: { x: 24, y: 180 } });
    await page.getByRole('menuitem', { name: '新建输入节点（文本内容）…', exact: true }).click();
    await page.locator('#input-dialog[open]').waitFor();
    await page.locator('#input-name').fill('产品工程源码');
    await page.locator('#input-import-project').click();
    await idle();
    const importedProjectContent = await page.locator('#input-content').inputValue();
    assert.match(importedProjectContent, /【文件清单/);
    assert.match(importedProjectContent, /src\/main\.js/);
    assert.match(importedProjectContent, /Kanban Flow/);
    assert.doesNotMatch(importedProjectContent, /must-not-import/);
    await page.locator('#input-form button.primary').click();
    await page.locator('#input-dialog').waitFor({ state: 'hidden' });
    await idle();
    const textNode = (await state()).nodes.find(n => n.name === '产品工程源码');

    // 4. 新建 AI 节点：验证内部仅有提供商、模型与模型参数（无任务说明/提示词输入框）
    await page.locator('#map').click({ button: 'right', position: { x: 24, y: 240 } });
    await page.getByRole('menuitem', { name: '新建 AI 节点…', exact: true }).click();
    await page.locator('#ai-dialog[open]').waitFor();
    assert.equal(await page.locator('#ai-dialog textarea').count(), 0);
    await page.locator('#ai-node-name').fill('主力生成节点');
    await page.locator('#ai-provider').selectOption('sub2api');
    await page.locator('#ai-model-select').selectOption('mock-gpt-4.1');
    assert.equal(await page.locator('#ai-model').inputValue(), 'mock-gpt-4.1');
    await page.locator('#ai-temperature').fill('0.35');
    await page.locator('#ai-top-p').fill('0.9');
    await page.locator('#ai-max-tokens').fill('2048');
    assert.deepEqual(await page.locator('#ai-reasoning option').evaluateAll(options => options.map(option => option.value)), ['', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra']);
    await page.locator('#ai-reasoning').selectOption('ultra');
    await page.locator('#ai-form button.primary').click();
    await page.locator('#ai-dialog').waitFor({ state: 'hidden' });
    await idle();

    const aiNode = (await state()).nodes.find(n => n.name === '主力生成节点');
    assert.equal(aiNode.content, undefined);
    assert.deepEqual(aiNode.aiConfig, {
      providerId: 'sub2api',
      model: 'mock-gpt-4.1',
      temperature: 0.35,
      topP: 0.9,
      maxTokens: 2048,
      reasoningEffort: 'ultra',
      timeoutSeconds: 120
    });

    // 连入三个输入节点：连线本身绝不自动触发模型请求
    for (const inputItem of [taskNode, promptNode, textNode]) {
      await context(card(inputItem.id), '连接到…');
      await card(aiNode.id).click();
      await idle();
    }
    assert.equal(apiCalls.filter(c => c.url === '/v1/responses').length, 0);
    console.log('PASS 输入节点（任务说明/提示词/文本）连入纯参数 AI 节点且不自动触发请求');

    // 5. 点击「运行生成 HTML 页面」：真实调用模型接口并生成净化后的 HTML 工程节点
    await context(card(aiNode.id), '运行生成 HTML 页面');
    await page.waitForFunction(() => window.kanban.state().nodes.some(n => n.kind === 'html'));
    await idle();
    const chatCallsAfterHtml = apiCalls.filter(c => c.url === '/v1/responses');
    assert.equal(chatCallsAfterHtml.length, 1);
    assert.equal(chatCallsAfterHtml[0].headers.authorization, 'Bearer sk-e2e-secret-999');
    assert.equal(chatCallsAfterHtml[0].body.model, 'mock-gpt-4.1');
    assert.equal(chatCallsAfterHtml[0].body.temperature, 0.35);
    assert.equal(chatCallsAfterHtml[0].body.max_output_tokens, 2048);
    assert.deepEqual(chatCallsAfterHtml[0].body.reasoning, { effort: 'ultra' });
    assert.match(chatCallsAfterHtml[0].body.instructions, /保持结构清晰/);
    assert.match(chatCallsAfterHtml[0].body.input[0].content[0].text, /根据资料生成产品发布页/);
    assert.match(chatCallsAfterHtml[0].body.input[0].content[0].text, /Kanban Flow/);

    const htmlOut = (await state()).nodes.find(n => n.kind === 'html');
    const htmlProject = await page.evaluate(id => window.studio.libraryProject(id), htmlOut.pageId);
    assert.equal(htmlProject.ok, true);
    assert.match(JSON.stringify(htmlProject.data.data), /AI 生成发布页/);
    assert.match(JSON.stringify(htmlProject.data.data), /\.banner\{color:#1d4ed8/);
    assert.doesNotMatch(JSON.stringify(htmlProject.data.data), /evil\(\)/);
    await context(card(htmlOut.id), '编辑 HTML 页面');
    await page.locator('#toast.error').filter({ hasText: 'HUB' }).waitFor();

    // 已连接 HTML 输出时再次运行，只更新原页面内容，不创建第二个输出节点。
    await context(card(aiNode.id), '运行并更新已连接的 HTML 输出');
    await idle();
    const htmlOutputsAfterUpdate = (await state()).nodes.filter(n => n.kind === 'html' && n.name !== '手动 HTML 输出');
    assert.equal(htmlOutputsAfterUpdate.length, 1);
    assert.equal(htmlOutputsAfterUpdate[0].pageId, htmlOut.pageId);
    const updatedHtmlProject = await page.evaluate(id => window.studio.libraryProject(id), htmlOut.pageId);
    assert.match(JSON.stringify(updatedHtmlProject.data.data), /AI 更新发布页/);

    // 6. 第二个 AI 节点独立生成 Markdown，验证每个 AI 仅有一个输出。
    const mapBox = await page.locator('#map').boundingBox();
    await page.locator('#map').click({ button: 'right', position: { x: mapBox.width - 40, y: mapBox.height - 40 } });
    await page.getByRole('menuitem', { name: '新建 AI 节点…', exact: true }).click();
    await page.locator('#ai-dialog[open]').waitFor();
    await page.waitForTimeout(100);
    await page.locator('#ai-node-name').fill('文档生成节点');
    await page.locator('#ai-provider').selectOption('sub2api');
    await page.locator('#ai-model-select').selectOption('mock-gpt-4.1');
    await page.locator('#ai-form button.primary').click();
    await page.locator('#ai-dialog').waitFor({ state: 'hidden' });
    await idle();
    const markdownAiNode = (await state()).nodes.find(n => n.name === '文档生成节点');
    for (const inputItem of [taskNode, promptNode, textNode]) {
      await context(card(inputItem.id), '连接到…');
      await card(markdownAiNode.id).click();
      await idle();
    }
    await context(card(markdownAiNode.id), '运行生成 Markdown 文档');
    await page.waitForFunction(() => window.kanban.state().nodes.some(n => n.kind === 'markdown'));
    await idle();
    const mdOut = (await state()).nodes.find(n => n.kind === 'markdown');
    assert.match(mdOut.content, /# 产品规格说明/);

    await card(mdOut.id).dblclick();
    await page.locator('#markdown-dialog[open]').waitFor();
    assert.match(await page.locator('#md-preview').innerHTML(), /<h1>产品规格说明<\/h1>/);
    assert.match(await page.locator('#md-preview').innerHTML(), /<table>/);
    await page.locator('#md-cancel').click();
    await page.locator('#markdown-dialog').waitFor({ state: 'hidden' });

    const exportedMdPath = path.join(userData, 'exported-spec.md');
    const exportRes = await page.evaluate(
      ({ name, content, targetPath }) => window.studio.exportMarkdown({ name, content, targetPath }),
      { name: mdOut.name, content: mdOut.content, targetPath: exportedMdPath }
    );
    assert.equal(exportRes.ok && exportRes.data.exported, true);
    assert.match(await fs.readFile(exportedMdPath, 'utf8'), /# 产品规格说明/);
    console.log('PASS AI 节点真实生成 HTML 与 Markdown 文档、渲染预览及 .md 导出均通过');

    // 7. 不依赖 AI 节点，也可从画布空白处手动新建两类输出节点
    await page.locator('#map').click({ button: 'right', position: { x: 24, y: 360 } });
    await page.getByRole('menuitem', { name: '新建 HTML 输出节点…', exact: true }).click();
    await page.locator('#manual-html-dialog[open]').waitFor();
    await page.locator('#manual-html-name').fill('手动 HTML 输出');
    await page.locator('#manual-html-text').fill('<main><h1>手动页面</h1></main>');
    await page.locator('#manual-html-form button.primary').click();
    await page.locator('#manual-html-dialog').waitFor({ state: 'hidden' });
    await idle();

    await page.locator('#map').click({ button: 'right', position: { x: 24, y: 420 } });
    await page.getByRole('menuitem', { name: '新建 Markdown 输出节点…', exact: true }).click();
    await page.locator('#markdown-dialog[open]').waitFor();
    await page.locator('#md-name').fill('手动 Markdown 输出');
    await page.locator('#md-source').fill('# 手动文档\n\n不需要先创建 AI 节点。');
    await page.locator('#markdown-form button.primary').click();
    await page.locator('#markdown-dialog').waitFor({ state: 'hidden' });
    await idle();
    const manualOutputs = (await state()).nodes.filter(n => n.name.startsWith('手动 '));
    assert.deepEqual(manualOutputs.map(n => n.kind).sort(), ['html', 'markdown']);
    assert.equal(apiCalls.filter(c => c.url === '/v1/responses').length, 3);
    console.log('PASS 画布空白处可直接新建 HTML 与 Markdown 输出节点');

    // 8. 持久化与密钥不落导图文件校验
    const saved = await state();
    await page.reload();
    await page.locator('body[data-ready="true"]').waitFor();
    assert.deepEqual((await state()).nodes, saved.nodes);
    assert.deepEqual((await state()).edges, saved.edges);
    const rawMindmap = await fs.readFile(path.join(userData, 'mindmap.json'), 'utf8');
    assert.doesNotMatch(rawMindmap, /sk-e2e-secret-999/);
    const disk = JSON.parse(rawMindmap);
    assert.equal(disk.nodes.length, 12);
    assert.deepEqual(errors, []);
    console.log('PASS 独立模式持久化 mindmap.json 与密钥隔离校验通过');
  } finally {
    await app?.close().catch(() => {});
    await new Promise(resolve => server.close(resolve));
  }
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
