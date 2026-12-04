const {app,BrowserWindow,ipcMain,dialog,Menu,safeStorage} = require('electron');
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const {pathToFileURL} = require('node:url');
const {PageLibrary} = require('./library.cjs');
const {atomicWrite,validateProject,readProject} = require('./storage.cjs');
const {buildLinkedHtml} = require('./interaction.cjs');
const {kanbanMenuTemplate} = require('./menu.cjs');
const {AiProviderStore} = require('./ai-providers.cjs');
if (process.env.STUDIO_TOOL_ROLE === 'kanban' && !process.connected) throw new Error('请通过 HUB 打开 Kanban');
const hubMode = Boolean(process.connected && process.env.STUDIO_TOOL_ROLE === 'kanban');
const channel = hubMode ? require('./tool-channel.cjs').createChannel(process) : null;
const debugMode = !app.isPackaged && process.env.STUDIO_DEBUG === '1';
if (hubMode) app.setPath('userData',path.resolve(process.env.STUDIO_TOOL_DATA));
else if (process.env.STUDIO_TEST_USER_DATA) app.setPath('userData',path.resolve(process.env.STUDIO_TEST_USER_DATA));
else if (debugMode && process.env.STUDIO_DEBUG_USER_DATA) app.setPath('userData',path.resolve(process.env.STUDIO_DEBUG_USER_DATA));
const indexPath=path.join(__dirname,'../renderer/kanban.html');
const appIconPath=path.join(__dirname,'../assets/'+(app.isPackaged?'icon':'icon-debug')+(process.platform==='win32'?'.ico':'.png'));
let library, mindmap, aiProviders, mainWindow, previewSessionReady=false, quitting=false, desktopReady=false;
const previews=new Set();
const allowedMethods = new Set(['list','links','find','register','rename','move','remove','connect','disconnect']);
function trusted(event) { return event.sender === mainWindow?.webContents && event.senderFrame?.url === pathToFileURL(indexPath).href; }
function handle(name,fn) { ipcMain.handle(name,async(event,...args)=>{if(!trusted(event))return {ok:false,error:'无权执行此操作'};try{return {ok:true,data:await fn(...args)};}catch(error){return {ok:false,error:error.message};}}); }
function refresh() { mainWindow?.webContents.send('kanban:changed'); }
async function renderItems(items) {
  if (!hubMode || !process.connected) throw new Error('当前为独立思维导图模式，连接 HUB 后才可生成 HTML 页面快照。');
  const file=path.join(process.env.STUDIO_EXCHANGE,crypto.randomUUID()+'.job.json');
  const resultPath=file+'.result.json';
  await atomicWrite(file,JSON.stringify({items}));
  try {
    const result=await channel.call('invoke',{capability:'dev.kanban.editor.render',input:{jobPath:file}});
    if(result.resultPath!==resultPath)throw new Error('页面快照返回了意外路径');
    return JSON.parse(await fs.readFile(resultPath,'utf8')).items;
  } finally { await fs.unlink(file).catch(()=>{}); await fs.unlink(resultPath).catch(()=>{}); }
}
if (hubMode) {
  channel.handle('library',async ({input})=>{
    if(!allowedMethods.has(input.method)||!Array.isArray(input.args))throw new Error('目录接口无效');
    if(input.method==='register') {
      if(typeof input.args[0]!=='string'||!path.isAbsolute(input.args[0]))throw new Error('页面路径必须为本机绝对路径');
      await readProject(input.args[0]);
    }
    const result=await library[input.method](...input.args);
    if(!['list','links','find'].includes(input.method))refresh();
    return result;
  });
  channel.handle('open',async({input} = {})=>{
    if(!mainWindow)await createKanbanWindow();
    if(mainWindow.isMinimized())mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
    if(input?.devTools && !app.isPackaged && !mainWindow.webContents.isDevToolsOpened()){
      mainWindow.webContents.openDevTools({mode:'detach'});
    }
    return {status:'ready'};
  });
  channel.handle('saved',async data=>{const node=await library.find(data.nodeId);if(library.pathKey(node.path)===library.pathKey(data.path)){refresh();mainWindow?.webContents.send('kanban:saved',{nodeId:node.id,name:data.name});}return true;});
  process.on('disconnect',()=>mainWindow?.webContents.send('kanban:offline'));
}
function installKanbanHandlers() {
  handle('providers:list', () => aiProviders.list());
  handle('providers:save', input => aiProviders.saveProvider(input));
  handle('providers:remove', providerId => aiProviders.removeProvider(providerId));
  handle('providers:models', input => aiProviders.fetchModels(input));
  handle('kanban:run-ai', async ({name, outputFormat, aiConfig, inputs, targetPageId}) => {
    const safeName = typeof name === 'string' && name.trim() ? name.trim().slice(0, 100) : (outputFormat === 'markdown' ? 'AI Markdown 文档' : 'AI HTML 页面');
    const generated = await aiProviders.generate({aiConfig, outputFormat, inputs});
    if (generated.outputFormat === 'html') {
      const content = require('./html.cjs').prepareHtmlOutput(generated.content);
      const project = {format:'html-studio-v2',name:safeName,data:{pages:[{component:{tagName:'body',components:content}}]},js:'',activity:[]};
      const saved=typeof targetPageId==='string'&&targetPageId?await library.update(targetPageId,project):await library.create(project);
      return {outputFormat:'html', pageId:saved.node.id, name:safeName, updated:Boolean(targetPageId)};
    }
    return {outputFormat:'markdown', content:generated.content, name:safeName};
  });
  handle('kanban:create-output', async ({name,html}) => {
    if (typeof name !== 'string' || !name.trim() || name.length > 100 || typeof html !== 'string' || html.length > 1000000) throw new Error('页面名称或 HTML 内容无效。');
    const content = require('./html.cjs').prepareHtmlOutput(html);
    const project = {format:'html-studio-v2',name:name.trim(),data:{pages:[{component:{tagName:'body',components:content}}]},js:'',activity:[]};
    return (await library.create(project)).node.id;
  });
  handle('kanban:import-text', async ({filePath} = {}) => {
    let file = null;
    if (process.env.STUDIO_TEST_USER_DATA && typeof filePath === 'string' && path.isAbsolute(filePath)) {
      file = filePath;
    } else {
      const result = await dialog.showOpenDialog(mainWindow, {
        title: '导入输入文本文件',
        properties: ['openFile'],
        filters: [
          {name: '文本、Markdown 与代码文件', extensions: ['md','markdown','txt','json','html','css','js','ts','jsx','tsx','py','rs','go','yaml','yml','toml','csv','xml','sql','sh','ps1']},
          {name: '所有文件', extensions: ['*']}
        ]
      });
      if (result.canceled || !result.filePaths?.[0]) return null;
      file = result.filePaths[0];
    }
    const stat = await fs.stat(file);
    if (!stat.isFile() || stat.size > 512 * 1024) throw new Error('文本文件不能超过 512 KB。');
    const raw = await fs.readFile(file);
    if (raw.includes(0)) throw new Error('所选文件包含二进制字节，请选择纯文本或代码文件。');
    const content = raw.toString('utf8');
    if (content.length > 200000) throw new Error('输入文本不能超过 200000 字。');
    return {name: path.basename(file, path.extname(file)).slice(0, 100), fileName: path.basename(file), content};
  });
  handle('kanban:import-project', async ({directoryPath} = {}) => {
    let directory = null;
    if (process.env.STUDIO_TEST_USER_DATA && typeof directoryPath === 'string' && path.isAbsolute(directoryPath)) {
      directory = directoryPath;
    } else if (process.env.STUDIO_TEST_USER_DATA && process.env.STUDIO_TEST_PROJECT_DIR) {
      directory = process.env.STUDIO_TEST_PROJECT_DIR;
    } else {
      const result = await dialog.showOpenDialog(mainWindow, {title:'导入工程源码目录',properties:['openDirectory']});
      if (result.canceled || !result.filePaths?.[0]) return null;
      directory = result.filePaths[0];
    }
    return require('./project-context.cjs').importProjectDirectory(directory);
  });
  handle('kanban:export-markdown', async ({name, content, targetPath} = {}) => {
    if (typeof content !== 'string' || content.length > 500000) throw new Error('Markdown 文档内容无效。');
    const defaultName = String(name || '文档').trim().replace(/[<>:"/\\|?*]/g, '-').slice(0, 100) || '文档';
    let file = null;
    if (process.env.STUDIO_TEST_USER_DATA && typeof targetPath === 'string' && path.isAbsolute(targetPath)) {
      file = targetPath;
    } else {
      const result = await dialog.showSaveDialog(mainWindow, {
        title: '导出 Markdown 文档',
        defaultPath: defaultName.toLowerCase().endsWith('.md') ? defaultName : defaultName + '.md',
        filters: [{name: 'Markdown 文档', extensions: ['md', 'markdown']}]
      });
      if (result.canceled || !result.filePath) return {exported: false};
      file = /\.(md|markdown)$/i.test(result.filePath) ? result.filePath : result.filePath + '.md';
    }
    await atomicWrite(file, content, true);
    return {exported: true, path: file};
  });
  handle('mindmap:load', () => mindmap.load());
  handle('mindmap:save', input => mindmap.save(input));
  handle('mindmap:export', async input => {
    const saved = await mindmap.save(input);
    const result = await dialog.showSaveDialog(mainWindow, {title:'保存思维导图副本', defaultPath:'我的思维导图.kanban', filters:[{name:'Kanban 思维导图',extensions:['kanban']}]});
    if (!result.canceled && result.filePath) await atomicWrite(result.filePath, JSON.stringify(saved,null,2), true);
    return {document:saved,exported:!result.canceled && Boolean(result.filePath)};
  });
  handle('mindmap:import', async () => {
    const result = await dialog.showOpenDialog(mainWindow, {title:'打开思维导图',properties:['openFile'],filters:[{name:'Kanban 思维导图',extensions:['kanban','docmap']}]});
    if (result.canceled) return null;
    const file = result.filePaths[0];
    if ((await fs.stat(file)).size > 8 * 1024 * 1024) throw new Error('思维导图文件超过 8 MB。');
    const M = require('../renderer/mindmap-model.js');
    return M.validate(M.migrateLegacy(JSON.parse(await fs.readFile(file,'utf8'))));
  });
  handle('kanban:window', async action => {
    if (action === 'minimize') mainWindow.minimize();
    else if (action === 'maximize') {
      if (process.platform === 'darwin' && mainWindow.isFullScreen()) mainWindow.setFullScreen(false);
      else mainWindow.isMaximized() ? mainWindow.unmaximize() : mainWindow.maximize();
    }
    else if (action === 'close') mainWindow.close();
    else if (action !== 'state') throw new Error('无效的窗口操作');
    return {maximized:Boolean(mainWindow?.isMaximized() || mainWindow?.isFullScreen()), version:app.getVersion()};
  });
  handle('kanban:ready',()=>hubMode ? channel.call('ready',{}) : {standalone:true});
  handle('kanban:render',renderItems);
  handle('kanban:snapshot',async id=>{const node=await library.find(id);return (await renderItems([{id,project:(await readProject(node.path)).project}]))[0].page;});
  handle('kanban:open-editor',async input=>{
    if(!hubMode && input?.action==='open'){
      const bridge=require('./output-editor.cjs');
      return bridge.openPage(await library.find(input.nodeId),await bridge.cli());
    }
    if(!hubMode||!process.connected)throw new Error('当前为独立思维导图模式，连接 HUB 后即可打开 HTML 编辑器。');
    if(input.action==='open')await library.find(input.nodeId);
    const result=await channel.call('invoke',{capability:'dev.kanban.editor.open',input});refresh();return result;
  });
  // 下列归档与目录接口由 Kanban 独占；它只保存页面数据，不解释 GrapesJS 模型。
}
async function createKanbanWindow() {
  let closing = false;
  mainWindow=new BrowserWindow({title:'Kanban',width:1320,height:900,minWidth:540,minHeight:360,frame:false,backgroundColor:'#f8f9fc',show:false,icon:appIconPath,webPreferences:{preload:path.join(__dirname,'kanban-preload.cjs'),sandbox:true,contextIsolation:true,nodeIntegration:false}});
  mainWindow.on('close', event => {
    if (closing) return;
    event.preventDefault();
    mindmap.queue.then(() => {closing = true; mainWindow?.close(); if (quitting) app.quit();}).catch(error => {quitting = false; dialog.showErrorBox('思维导图尚未保存', error.message);});
  });
  for (const event of ['maximize','unmaximize','enter-full-screen','leave-full-screen']) mainWindow.on(event, () => mainWindow?.webContents.send('kanban:window-state',{maximized:Boolean(mainWindow?.isMaximized() || mainWindow?.isFullScreen())}));
  mainWindow.webContents.setWindowOpenHandler(()=>({action:'deny'}));
  mainWindow.webContents.on('will-navigate',event=>event.preventDefault());
  mainWindow.on('closed',()=>{for(const win of previews)win.close();mainWindow=null;});
  await mainWindow.loadFile(indexPath);
  if (!hubMode && !process.env.STUDIO_TEST_USER_DATA) mainWindow.show();
  if (debugMode) {
    if (process.env.STUDIO_DEBUG_DEVTOOLS !== '0') {
      mainWindow.webContents.once('devtools-opened', () => console.info('[Kanban Debug] DevTools opened'));
      mainWindow.webContents.openDevTools({ mode: 'detach' });
    }
    console.info('[Kanban Debug] ready; hubMode=' + hubMode + '; userData=' + app.getPath('userData'));
  }
}
if (!hubMode && !process.env.STUDIO_TEST_USER_DATA && !app.requestSingleInstanceLock()) app.quit();
else {
  library=new PageLibrary(app.getPath('userData'));
  mindmap = new (require('./mindmap-store.cjs').MindmapStore)(app.getPath('userData'), library);
  aiProviders = new AiProviderStore(app.getPath('userData'), {safeStorage, testMode: Boolean(process.env.STUDIO_TEST_USER_DATA)});
  const activate = () => {
    if (quitting || !desktopReady) return;
    if (!mainWindow) createKanbanWindow().catch(error => dialog.showErrorBox('Kanban 启动失败', error.message));
    else { if (mainWindow.isMinimized()) mainWindow.restore(); mainWindow.show(); mainWindow.focus(); }
  };
  if (!hubMode) {
    app.on('second-instance', activate);
    app.on('activate', () => { if (app.isReady()) activate(); });
    app.on('before-quit', () => { quitting = true; });
  }
  app.whenReady().then(async()=>{
    app.dock?.setIcon(appIconPath);
    installKanbanHandlers(); installLibraryHandlers();
    const template = kanbanMenuTemplate(process.platform, action => {
      if (mainWindow && BrowserWindow.getFocusedWindow() === mainWindow) mainWindow.webContents.send('kanban:menu', action);
    });
    Menu.setApplicationMenu(template ? Menu.buildFromTemplate(template) : null);
    await createKanbanWindow();
    desktopReady = true;
  }).catch(error=>{dialog.showErrorBox('Kanban 启动失败',error.message);app.exit(1);});
}
app.on('window-all-closed',()=>{if(hubMode||process.platform!=='darwin'||quitting)app.quit();});

function installLibraryHandlers() {
  const archive = require('./editorhtml.cjs');
  const bundleHash = value => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
  async function saveBundle(bundle) {
    const bytes=archive.encode(bundle);
    const result=await dialog.showSaveDialog(mainWindow,{title:'保存 HTML 工程包',defaultPath:bundle.name.replace(/[<>:"/\\|?*]/g,'-')+'.editorhtml',filters:[{name:'HTML 工程包',extensions:['editorhtml']}]});
    if(result.canceled||!result.filePath)return null;
    const file=result.filePath.toLowerCase().endsWith('.editorhtml')?result.filePath:result.filePath+'.editorhtml';
    await atomicWrite(file,bytes,true);return {path:file,pages:bundle.nodes.length,links:bundle.links.length};
  }
  handle('bundle:snapshot',async selectedId=>{const snapshot=await library.bundleSnapshot(selectedId);return {...snapshot,snapshotHash:bundleHash(snapshot)};});
  handle('bundle:export',async input=>{
    const snapshot=await library.bundleSnapshot(input?.selectedId);
    if(bundleHash(snapshot)!==input?.snapshotHash)throw new Error('页面或关系在打包期间发生变化，请重新保存工程包。');
    if(!Array.isArray(input.pages)||input.pages.length!==snapshot.nodes.length)throw new Error('缺少页面 HTML 快照。');
    const nodes=snapshot.nodes.map(node=>{const page=input.pages.find(page=>page.id===node.id);if(!page)throw new Error('缺少页面 HTML。');return {...node,page};});
    return saveBundle({...snapshot,nodes});
  });
  handle('bundle:import',async()=>{
    const result=await dialog.showOpenDialog(mainWindow,{title:'打开 HTML 工程包',properties:['openFile'],filters:[{name:'HTML 工程包',extensions:['editorhtml']}]});
    if(result.canceled||!result.filePaths?.[0])return null;
    const file=result.filePaths[0];if((await fs.stat(file)).size>archive.MAX_ZIP)throw new Error('工程包超过 64 MB。');
    return library.importBundle(archive.decode(await fs.readFile(file)));
  });
  handle('library:list', () => library.list());
  handle('library:links', () => library.links());
  handle('library:project', async id => {
    const node=await library.find(id);
    try {return (await readProject(node.path)).project;}
    catch(error){throw new Error('无法读取“'+node.name+'”：'+error.message);}
  });
  handle('library:connect', input => library.connect(input));
  handle('library:disconnect', id => library.disconnect(id));
  handle('library:publish', async input => {
    if(!input||!Array.isArray(input.pages))throw new Error('导出页面无效。');
    const nodes=await library.list(),ids=new Set(input.pages.map(p=>p.id));
    if(input.pages.some(p=>!nodes.some(n=>n.id===p.id)))throw new Error('页面目录已变化，请重新导出。');
    const links=(await library.links()).filter(link=>ids.has(link.sourceId));
    const html=buildLinkedHtml({pages:input.pages,entryId:input.entryId,links});
    if(input.preview)return openPreview(html,'页面交互');
    const result=await dialog.showSaveDialog(mainWindow,{title:'导出关联页面（单个 HTML）',defaultPath:'交互页面.html',filters:[{name:'HTML',extensions:['html']}]});
    if(result.canceled||!result.filePath)return null;
    await atomicWrite(result.filePath,html);return result.filePath;
  });
  handle('library:rename', input => library.rename(input.id,input.name));
  handle('library:move', input => library.move(input.id,input.parentId));
  handle('library:remove', async input => {
    const node=await library.find(input.id);
    const {response}=await dialog.showMessageBox(mainWindow,{type:'question',title:'从首页移除页面？',message:'移除“'+node.name+'”？',detail:'不删除工程文件。子页面将移到上一级；与此页面有关的交互连接会一起移除。',buttons:['取消','移除'],defaultId:0,cancelId:0});
    return response===1 ? library.remove(input.id) : false;
  });
}
async function openPreview(html,name) {
    const file = path.join(app.getPath('temp'), 'html-studio-' + crypto.randomUUID() + '.html');
    await fs.writeFile(file, html, 'utf8');
    const win = new BrowserWindow({ title: (name || '页面') + ' · 预览', width: 1120, height: 800, show: !process.env.STUDIO_TEST_USER_DATA, autoHideMenuBar: true, icon: appIconPath, webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true, partition: 'studio-preview' } });
    previews.add(win);
    if (!previewSessionReady) { win.webContents.session.on('will-download', event => event.preventDefault()); previewSessionReady = true; }
    win.webContents.session.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (event, url) => { if (!url.startsWith(pathToFileURL(file).href + '#') && url !== pathToFileURL(file).href) event.preventDefault(); });
    win.on('closed', () => { previews.delete(win); fs.unlink(file).catch(() => {}); });
    await win.loadFile(file); return true;
}
