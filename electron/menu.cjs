// 原生菜单只发送固定编辑命令，不向页面暴露通用 IPC。
function menuTemplate(platform, dispatch) {
  if (platform !== 'darwin') return null;
  const command = (id, label, accelerator) => ({ id, label, accelerator, click: () => dispatch(id) });
  return [
    { label: 'HTML Studio', submenu: [{ role: 'about', label: '关于 HTML Studio' }, { type: 'separator' }, command('settings-open', '模型设置…', 'Command+,'), { type: 'separator' }, { role: 'services', label: '服务' }, { type: 'separator' }, { role: 'hide', label: '隐藏 HTML Studio' }, { role: 'hideOthers', label: '隐藏其他应用' }, { role: 'unhide', label: '显示全部' }, { type: 'separator' }, { role: 'quit', label: '退出 HTML Studio' }] },
    { label: '文件', submenu: [command('new-project', '新建页面…', 'Command+N'), command('open-project', '打开工程…', 'Command+O'), command('save-project', '保存工程', 'Command+S'), command('save-as', '工程另存为…', 'Command+Shift+S'), { type: 'separator' }, command('import-html', '导入 HTML…'), command('export', '导出 HTML…', 'Command+Shift+E'), { type: 'separator' }, { role: 'close', label: '关闭窗口' }] },
    { label: '编辑', submenu: [command('undo', '撤销', 'Command+Z'), command('redo', '重做', 'Command+Shift+Z'), { type: 'separator' }, { role: 'cut', label: '剪切' }, { role: 'copy', label: '拷贝' }, { role: 'paste', label: '粘贴' }, { role: 'selectAll', label: '全选' }] },
    { label: '视图', submenu: [command('preview', '交互预览', 'Command+Shift+P'), { type: 'separator' }, { role: 'togglefullscreen', label: '切换全屏' }] },
    { role: 'windowMenu', label: '窗口' },
    { label: '帮助', submenu: [command('help-open', '使用帮助')] }
  ];
}
function kanbanMenuTemplate(platform, dispatch) {
  if (platform !== 'darwin') return null;
  const command = (id, label, accelerator) => ({ id, label, accelerator, click: () => dispatch(id) });
  return [
    { label: 'Kanban', submenu: [{ role: 'about', label: '关于 Kanban' }, { type: 'separator' }, { role: 'services', label: '服务' }, { type: 'separator' }, { role: 'hide', label: '隐藏 Kanban' }, { role: 'hideOthers', label: '隐藏其他应用' }, { role: 'unhide', label: '显示全部' }, { type: 'separator' }, { role: 'quit', label: '退出 Kanban' }] },
    { label: '编辑', submenu: [command('undo', '撤销', 'Command+Z'), command('redo', '重做', 'Command+Shift+Z'), { type: 'separator' }, { role: 'cut', label: '剪切' }, { role: 'copy', label: '拷贝' }, { role: 'paste', label: '粘贴' }, command('select-all', '全选', 'Command+A')] },
    { role: 'windowMenu', label: '窗口' }
  ];
}
module.exports = { menuTemplate, kanbanMenuTemplate };
