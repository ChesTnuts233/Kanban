const { _electron: electron } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');

(async () => {
  const root = path.resolve(__dirname, '..');
  const userData = path.join(root, '.runtime-test', 'kanban-standalone-' + Date.now());
  await fs.mkdir(userData, { recursive: true });
  const env = { ...process.env, STUDIO_TEST_USER_DATA: userData };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.STUDIO_TOOL_ROLE;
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
    assert.equal(await page.locator('#map button').count(), 0);
    assert.equal(await page.evaluate(() => typeof grapesjs), 'undefined');

    const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
    const state = () => page.evaluate(() => window.kanban.state());
    const idle = () => page.evaluate(() => window.kanban.idle());
    async function context(target, label) {
      await target.click({ button: 'right' });
      await page.getByRole('menuitem', { name: label, exact: true }).click();
      await idle();
    }
    async function name(text) {
      await page.locator('.rename').waitFor();
      await page.locator('.rename').fill(text);
      await page.locator('.rename').press('Enter');
      await idle();
    }

    await context(page.locator('#map'), '新建主题');
    await name('独立导图');
    const rootId = (await state()).nodes[0].id;
    const card = id => page.locator('.topic[data-id="' + id + '"]');
    await context(card(rootId), '新建子主题');
    await name('分支一');
    await context(card(rootId), '新建子主题');
    await name('分支二');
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

    async function fillFlow(flowName, value) {
      await page.locator('#flow-name').fill(flowName);
      await page.locator('#flow-text').fill(value);
      await page.locator('#flow-form button.primary').click();
      await page.locator('#flow-dialog').waitFor({ state: 'hidden' });
      await idle();
    }
    async function newFlow(label, flowName, value) {
      await page.locator('#map').click({ button: 'right', position: { x: 8, y: 90 } });
      await page.getByRole('menuitem', { name: label, exact: true }).click();
      await fillFlow(flowName, value);
      return (await state()).nodes.find(n => n.name === flowName);
    }

    const asset = await newFlow('新建素材节点', '需求', '验收用资料');
    const ai = await newFlow('新建 AI 节点', '说明生成', '整理资料');
    await context(card(asset.id), '连接到…');
    await card(ai.id).click();
    await idle();
    await context(card(ai.id), '编辑任务说明');
    assert.match(await page.locator('#flow-inputs').innerText(), /验收用资料/);
    await page.locator('#flow-cancel').click();

    await context(card(ai.id), '新建 HTML 输出…');
    await fillFlow('说明页面', '<h1>验收页面</h1><script>bad()</script>');
    const out = (await state()).nodes.find(n => n.name === '说明页面');
    const project = await page.evaluate(id => window.studio.libraryProject(id), out.pageId);
    assert.ok(project.ok);
    assert.match(JSON.stringify(project.data.data), /验收页面/);
    assert.doesNotMatch(JSON.stringify(project.data.data), /bad\(\)/);
    await context(card(out.id), '编辑 HTML 页面');
    await page.locator('#toast.error').filter({ hasText: 'HUB' }).waitFor();
    assert.equal((await state()).nodes.length, 6);
    console.log('PASS 素材输入、AI 节点和静态 HTML 页面持久化，未配置 HUB 时保留输出');

    const saved = await state();
    await page.reload();
    await page.locator('body[data-ready="true"]').waitFor();
    assert.deepEqual((await state()).nodes, saved.nodes);
    assert.deepEqual((await state()).edges, saved.edges);
    const disk = JSON.parse(await fs.readFile(path.join(userData, 'mindmap.json'), 'utf8'));
    assert.equal(disk.nodes.length, 6);
    assert.deepEqual(errors, []);
    console.log('PASS 独立模式持久化 mindmap.json 校验通过');
  } finally {
    await app?.close().catch(() => {});
  }
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
