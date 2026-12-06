const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { buildPlan, packagedExecutable } = require('../scripts/build-plan.cjs');
const { kanbanMenuTemplate } = require('../electron/menu.cjs');

test('构建区分 Apple Silicon、Intel 与 Windows，不复用错误架构', () => {
  assert.deepEqual(buildPlan(['--mac'], 'darwin', 'arm64'), { platform: 'darwin', archs: ['arm64'], formats: ['dmg', 'zip'] });
  assert.deepEqual(buildPlan(['--mac', '--all'], 'darwin', 'arm64').archs, ['arm64', 'x64']);
  assert.deepEqual(buildPlan(['--mac', '--x64'], 'darwin', 'arm64').archs, ['x64']);
  assert.deepEqual(buildPlan(['--win'], 'win32', 'x64').archs, ['x64']);
  assert.throws(() => buildPlan(['--win', '--arm64']), /Windows/);
  assert.throws(() => buildPlan(['--mac', '--win']), /参数/);
  assert.equal(packagedExecutable('/source', 'darwin', 'arm64'), path.join('/source/release/mac-arm64/Kanban.app/Contents/MacOS/Kanban'));
  assert.equal(packagedExecutable('/source', 'win32', 'x64'), path.join('/source/release/win-unpacked/Kanban.exe'));
});

test('Mac 原生菜单保留文字剪贴板并分发思维导图命令', () => {
  const sent = [];
  const items = kanbanMenuTemplate('darwin', action => sent.push(action)).flatMap(menu => menu.submenu || []);
  for (const role of ['copy', 'cut', 'paste', 'quit']) assert.ok(items.some(item => item.role === role));
  for (const id of ['undo', 'redo', 'select-all']) items.find(item => item.id === id).click();
  assert.deepEqual(sent, ['undo', 'redo', 'select-all']);
  assert.equal(kanbanMenuTemplate('win32', () => {}), null);

  // 多语言支持：默认中文（zh-CN），支持切换英文（en）且两套词条键完全对齐
  const I18n = require('../renderer/i18n.js');
  assert.equal(I18n.DEFAULT_LOCALE, 'zh-CN');
  assert.deepEqual(Object.keys(I18n.messages['zh-CN']).sort(), Object.keys(I18n.messages.en).sort());
  const enMenus = kanbanMenuTemplate('darwin', action => sent.push(action), 'en');
  assert.equal(enMenus[1].label, 'Edit');
  const langSub = enMenus[0].submenu.find(item => Array.isArray(item.submenu))?.submenu || [];
  assert.equal(langSub.find(i => i.id === 'locale-en')?.checked, true);
});

test('Mac 图标具有可解析的 ICNS 容器和 1024 像素图层', () => {
  const mainSource = fs.readFileSync(path.join(__dirname, '../electron/kanban-main.cjs'), 'utf8');
  assert.match(mainSource, /app\.isPackaged\?'icon':'icon-debug'/);
  assert.match(mainSource, /app\.dock\?\.setIcon\(appIconPath\)/);
  const icon = fs.readFileSync(path.join(__dirname, '../assets/icon.icns'));
  const debugIcon = fs.readFileSync(path.join(__dirname, '../assets/icon-debug.png'));
  assert.equal(debugIcon.toString('hex', 0, 8), '89504e470d0a1a0a');
  assert.notDeepEqual(debugIcon, fs.readFileSync(path.join(__dirname, '../assets/icon.png')));
  assert.equal(icon.toString('ascii', 0, 4), 'icns');
  assert.equal(icon.readUInt32BE(4), icon.length);
  let offset = 8, retina = false;
  while (offset < icon.length) {
    const length = icon.readUInt32BE(offset + 4);
    assert.ok(length > 8 && offset + length <= icon.length);
    if (icon.toString('ascii', offset, offset + 4) === 'ic10') {
      assert.equal(icon.readUInt32BE(offset + 24), 1024);
      retina = true;
    }
    offset += length;
  }
  assert.equal(offset, icon.length);
  assert.ok(retina);
});
