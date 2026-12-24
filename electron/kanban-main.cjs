const {app,BrowserWindow,ipcMain,dialog,Menu,safeStorage,shell} = require('electron');
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const {pathToFileURL} = require('node:url');
const {PageLibrary} = require('./library.cjs');
const {atomicWrite,validateProject,readProject} = require('./storage.cjs');
const {buildLinkedHtml} = require('./interaction.cjs');
const {kanbanMenuTemplate} = require('./menu.cjs');
const {AiProviderStore} = require('./ai-providers.cjs');
const kanbanArchive = require('./kanban-archive.cjs');
const projectCli = require('./project-cli.cjs');
const MindmapModel = require('../renderer/mindmap-model.js');
const I18n = require('../renderer/i18n.js');
if (process.env.STUDIO_TOOL_ROLE === 'kanban' && !process.connected) throw new Error('请通过 HUB 打开 Kanban');
const hubMode = Boolean(process.connected && process.env.STUDIO_TOOL_ROLE === 'kanban');
const channel = hubMode ? require('./tool-channel.cjs').createChannel(process) : null;
const debugMode = !app.isPackaged && process.env.STUDIO_DEBUG === '1';
if (hubMode) app.setPath('userData',path.resolve(process.env.STUDIO_TOOL_DATA));
else if (process.env.STUDIO_TEST_USER_DATA) app.setPath('userData',path.resolve(process.env.STUDIO_TEST_USER_DATA));
else if (debugMode && process.env.STUDIO_DEBUG_USER_DATA) app.setPath('userData',path.resolve(process.env.STUDIO_DEBUG_USER_DATA));
const indexPath=path.join(__dirname,'../renderer/kanban.html');
const appIconPath=path.join(__dirname,'../assets/'+(app.isPackaged?'icon':'icon-debug')+(process.platform==='win32'?'.ico':'.png'));
let library, mindmap, aiProviders, browserPreview, mainWindow, previewSessionReady=false, quitting=false, desktopReady=false;
let currentLocale = I18n.DEFAULT_LOCALE, currentProjectFile = null, settingsQueue = Promise.resolve();
// Finder 可能在 Electron 就绪前发送路径。只有主进程能提供待打开的工程；必须在 requestSingleInstanceLock 之前注册 open-file 才能捕获冷启动首次双击。
let pendingFinderFile = null;
let canvasReady = false;
let activateWindow = () => {};
function notifyFinderOpen() {
  if (canvasReady && pendingFinderFile) mainWindow?.webContents.send('kanban:menu', 'open-finder-project');
}
if (!hubMode) {
  const startupProject = projectCli.extractProjectPathFromArgv(process.argv, {
    isPackaged: app.isPackaged,
    defaultApp: Boolean(process.defaultApp)
  });
  if (startupProject) pendingFinderFile = startupProject;
  app.on('open-file', (event, file) => {
    if (!path.isAbsolute(file) || !projectCli.isKanbanProjectPath(file)) return;
    event.preventDefault();
    pendingFinderFile = path.resolve(file);
    activateWindow();
    notifyFinderOpen();
  });
}
const uiSettingsFile = () => path.join(app.getPath('userData'), 'ui-settings.json');
const tr = (key, params) => I18n.translate(currentLocale, key, params);
function projectFileMeta() {
  return {
    projectFile: currentProjectFile,
    projectFileName: currentProjectFile ? path.basename(currentProjectFile) : null
  };
}
async function loadUiSettings() {
  try {
    const raw = JSON.parse(await fs.readFile(uiSettingsFile(), 'utf8'));
    currentLocale = I18n.SUPPORTED_LOCALES.includes(raw?.locale) ? raw.locale : I18n.DEFAULT_LOCALE;
    if (typeof raw?.projectFile === 'string' && path.isAbsolute(raw.projectFile)) {
      const exists = await fs.stat(raw.projectFile).then(s => s.isFile()).catch(() => false);
      currentProjectFile = exists ? path.resolve(raw.projectFile) : null;
    } else {
      currentProjectFile = null;
    }
  } catch {
    currentLocale = I18n.DEFAULT_LOCALE;
    currentProjectFile = null;
  }
  return { locale: currentLocale, ...projectFileMeta() };
}
function persistUiSettings() {
  settingsQueue = settingsQueue.catch(() => {}).then(async () => {
    await atomicWrite(
      uiSettingsFile(),
      JSON.stringify({ version: 1, locale: currentLocale, projectFile: currentProjectFile }, null, 2),
      true
    );
    return { locale: currentLocale, ...projectFileMeta() };
  });
  return settingsQueue;
}
function rebuildAppMenu() {
  const template = kanbanMenuTemplate(process.platform, action => {
    if (typeof action === 'string' && action.startsWith('locale:')) {
      const next = action.slice('locale:'.length);
      saveUiLocale(next).then(saved => mainWindow?.webContents.send('kanban:menu', 'locale:' + saved.locale)).catch(() => {});
      return;
    }
    if (mainWindow && BrowserWindow.getFocusedWindow() === mainWindow) mainWindow.webContents.send('kanban:menu', action);
  }, currentLocale);
  Menu.setApplicationMenu(template ? Menu.buildFromTemplate(template) : null);
}
function saveUiLocale(nextLocale) {
  if (!I18n.SUPPORTED_LOCALES.includes(nextLocale)) {
    return Promise.reject(new Error('Unsupported locale'));
  }
  currentLocale = nextLocale;
  return persistUiSettings().then(saved => {
    rebuildAppMenu();
    return saved;
  });
}
const previews=new Set();
const allowedMethods = new Set(['list','links','find','register','rename','move','remove','connect','disconnect']);
function trusted(event) { return event.sender === mainWindow?.webContents && event.senderFrame?.url === pathToFileURL(indexPath).href; }
function handle(name,fn) { ipcMain.handle(name,async(event,...args)=>{if(!trusted(event))return {ok:false,error:'无权执行此操作'};try{return {ok:true,data:await fn(...args)};}catch(error){return {ok:false,error:error.message};}}); }
function refresh() { mainWindow?.webContents.send('kanban:changed'); }
function notifyHubStatus(stage) {
  if (stage === 'starting' || stage === 'started') {
    mainWindow?.webContents.send('kanban:hub-status', { stage });
  }
}
async function renderItems(items) {
  if (hubMode && process.connected) {
    const file=path.join(process.env.STUDIO_EXCHANGE,crypto.randomUUID()+'.job.json');
    const resultPath=file+'.result.json';
    await atomicWrite(file,JSON.stringify({items}));
    try {
      const result=await channel.call('invoke',{capability:'dev.kanban.editor.render',input:{jobPath:file}});
      if(result.resultPath!==resultPath)throw new Error('页面快照返回了意外路径');
      return JSON.parse(await fs.readFile(resultPath,'utf8')).items;
    } finally { await fs.unlink(file).catch(()=>{}); await fs.unlink(resultPath).catch(()=>{}); }
  }
  const bridge=require('./output-editor.cjs');
  return bridge.renderItemsViaHub(items,{onStatus:notifyHubStatus,userDataDir:app.getPath('userData')});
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
    if(!mainWindow || mainWindow.isDestroyed())await createKanbanWindow();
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
  const logDir=hubMode ? path.join(path.dirname(process.env.STUDIO_EXCHANGE),'debug-logs') : process.env.STUDIO_DEBUG_LOG_DIR || path.join(app.getPath('userData'),'debug-logs');
  const agentLog=require('./agent-log.cjs').createAgentLog(logDir);
  agentLog.ready();
  const permissions=require('./agent-files.cjs').createPermissions();
  const authorize=(inputs,provider)=>permissions(inputs,provider,async (scope,dest)=>{
    const answer=await dialog.showMessageBox(mainWindow,{type:'question',message:tr('dlg.authMessage'),detail:tr('dlg.authDetail',{scope,name:dest.name,baseUrl:dest.baseUrl}),buttons:[tr('dlg.cancel'),tr('dlg.allowRead')],defaultId:0,cancelId:0});
    return answer.response===1;
  });
  handle('settings:get', async () => ({ locale: currentLocale, ...projectFileMeta() }));
  handle('settings:set-locale', locale => saveUiLocale(locale));
  handle('providers:list', () => aiProviders.list());
  handle('providers:save', input => aiProviders.saveProvider(input));
  handle('providers:remove', providerId => aiProviders.removeProvider(providerId));
  handle('providers:models', input => aiProviders.fetchModels(input));
  handle('kanban:run-ai', async ({name, outputFormat, aiConfig, inputs, targetPageId, deferOutput}) => {
    const safeName = typeof name === 'string' && name.trim() ? name.trim().slice(0, 100) : (outputFormat === 'markdown' ? 'AI Markdown 文档' : 'AI HTML 页面');
    const run=agentLog.start(aiConfig);
    const report=(message,level='info')=>{
      if (level === 'info' || level === 'error') run.record('agent',level,message);
      mainWindow?.webContents.send('kanban:agent-read',{message:'['+run.id.slice(0,8)+'] '+message,level});
    };
    let generated;
    try {
      generated=await aiProviders.generate({name:safeName,aiConfig,outputFormat,inputs,authorize,report});
      await run.record('generation-complete');
    } catch(error) {
      await run.record('generation-failed','error',error.message);
      throw new Error('['+run.id.slice(0,8)+'] '+error.message);
    }
    if (deferOutput === true) return {...generated,name:safeName};
    if (generated.outputFormat === 'html') {
      const content = require('./html.cjs').prepareHtmlOutput(generated.content);
      const project = {format:'html-studio-v2',name:safeName,data:{pages:[{component:{tagName:'body',components:content}}]},js:'',activity:[]};
      const saved=typeof targetPageId==='string'&&targetPageId?await library.update(targetPageId,project):await library.create(project);
      return {outputFormat:'html', pageId:saved.node.id, summary:generated.summary, name:safeName, updated:Boolean(targetPageId)};
    }
    return {outputFormat:'markdown', content:generated.content, summary:generated.summary, name:safeName};
  });
  handle('kanban:create-output', async ({name,html,targetPageId}) => {
    if (typeof name !== 'string' || !name.trim() || name.length > 100 || typeof html !== 'string' || html.length > 1000000) throw new Error('页面名称或 HTML 内容无效。');
    const content = require('./html.cjs').prepareHtmlOutput(html);
    const project = {format:'html-studio-v2',name:name.trim(),data:{pages:[{component:{tagName:'body',components:content}}]},js:'',activity:[]};
    return (targetPageId ? await library.update(targetPageId,project) : await library.create(project)).node.id;
  });
  handle('kanban:import-text', async ({filePath} = {}) => {
    let file = null;
    if (process.env.STUDIO_TEST_USER_DATA && typeof filePath === 'string' && path.isAbsolute(filePath)) {
      file = filePath;
    } else {
      const result = await dialog.showOpenDialog(mainWindow, {
        title: tr('dlg.importTextTitle'),
        properties: ['openFile'],
        filters: [
          {name: tr('dlg.importTextFilter'), extensions: ['md','markdown','txt','json','html','css','js','ts','jsx','tsx','py','rs','go','yaml','yml','toml','csv','xml','sql','sh','ps1']},
          {name: tr('dlg.allFilesFilter'), extensions: ['*']}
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
      const result = await dialog.showOpenDialog(mainWindow, {title:tr('dlg.importProjectTitle'),properties:['openDirectory']});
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
        title: tr('dlg.exportMdTitle'),
        defaultPath: defaultName.toLowerCase().endsWith('.md') ? defaultName : defaultName + '.md',
        filters: [{name: tr('dlg.exportMdFilter'), extensions: ['md', 'markdown']}]
      });
      if (result.canceled || !result.filePath) return {exported: false};
      file = /\.(md|markdown)$/i.test(result.filePath) ? result.filePath : result.filePath + '.md';
    }
    await atomicWrite(file, content, true);
    return {exported: true, path: file};
  });
  async function saveKanbanProject({ document: inputDoc = null, saveAs = false, filePath = null, bind = true } = {}) {
    const savedDoc = inputDoc ? await mindmap.save(inputDoc) : await mindmap.load();
    const libraryNodes = await library.list();
    const knownLibIds = new Set(libraryNodes.map(n => n.id));
    const referencedIds = new Set(
      savedDoc.nodes.map(n => n.pageId).filter(id => id && knownLibIds.has(id))
    );
    const workspace = await library.exportWorkspace(referencedIds);
    const exportedPageIds = new Set(workspace.pages.map(p => p.id));
    const archiveMindmap = MindmapModel.clone(savedDoc);
    for (const n of archiveMindmap.nodes) {
      if (n.pageId && !exportedPageIds.has(n.pageId)) delete n.pageId;
    }
    archiveMindmap.hiddenPages = (archiveMindmap.hiddenPages || []).filter(id => exportedPageIds.has(id));

    let file = null;
    if (process.env.STUDIO_TEST_USER_DATA && typeof filePath === 'string' && path.isAbsolute(filePath)) {
      file = projectCli.normalizeProjectSavePath(filePath);
    } else if (!saveAs && bind && currentProjectFile) {
      file = currentProjectFile;
    } else {
      let defaultPath = currentProjectFile;
      const preferHtml = projectCli.isKanbanHtmlPath(defaultPath);
      if (!defaultPath) {
        const rootTitle = (savedDoc.nodes.find(n => !n.parentId)?.name || '').trim().replace(/[<>:"/\\|?*]/g, '-').slice(0, 80);
        defaultPath = rootTitle
          ? projectCli.normalizeProjectSavePath(rootTitle, false)
          : tr('dlg.saveProjectDefault');
      }
      const filters = preferHtml
        ? [
            { name: tr('dlg.projectHtmlFilter'), extensions: ['html'] },
            { name: tr('dlg.projectFilter'), extensions: ['kanban'] }
          ]
        : [
            { name: tr('dlg.projectFilter'), extensions: ['kanban'] },
            { name: tr('dlg.projectHtmlFilter'), extensions: ['html'] }
          ];
      const result = await dialog.showSaveDialog(mainWindow, {
        title: tr(saveAs ? 'dlg.saveProjectAsTitle' : 'dlg.saveProjectTitle'),
        defaultPath,
        filters
      });
      if (result.canceled || !result.filePath) {
        return {
          document: savedDoc,
          saved: false,
          exported: false,
          path: null,
          ...projectFileMeta(),
          pages: workspace.pages.length,
          links: workspace.links.length
        };
      }
      file = projectCli.normalizeProjectSavePath(result.filePath, preferHtml);
    }

    const resolvedFile = path.resolve(file);
    const archivePayload = {
      name: projectCli.projectStem(resolvedFile),
      mindmap: archiveMindmap,
      ...workspace
    };
    const zipBytes = kanbanArchive.encodeKanbanArchive(archivePayload);
    let bytes = zipBytes;
    if (projectCli.isKanbanHtmlPath(resolvedFile)) {
      let existingHtml = null;
      const htmlShellSource = await fs.stat(resolvedFile).then(s => s.isFile() ? resolvedFile : null).catch(() => null)
        || (projectCli.isKanbanHtmlPath(currentProjectFile) ? currentProjectFile : null);
      if (htmlShellSource) {
        existingHtml = await fs.readFile(htmlShellSource, 'utf8').catch(() => null);
      }
      bytes = kanbanArchive.encodeKanbanHtmlArchive(archivePayload, { zipBytes, existingHtml });
    }
    await atomicWrite(resolvedFile, bytes, true);
    if (bind) {
      currentProjectFile = resolvedFile;
      await persistUiSettings();
    }
    return {
      document: savedDoc,
      saved: true,
      exported: true,
      path: resolvedFile,
      ...projectFileMeta(),
      pages: workspace.pages.length,
      links: workspace.links.length
    };
  }

  async function openKanbanProject({ filePath = null, fromFinder = false } = {}) {
    let file = null;
    if (fromFinder) {
      file = pendingFinderFile;
      pendingFinderFile = null;
      if (!file) return null;
    } else if (process.env.STUDIO_TEST_USER_DATA && typeof filePath === 'string' && path.isAbsolute(filePath)) {
      file = filePath;
    } else {
      const result = await dialog.showOpenDialog(mainWindow, {
        title: tr('dlg.openProjectTitle'),
        properties: ['openFile'],
        filters: [{ name: tr('dlg.projectFilter'), extensions: ['kanban', 'html', 'htm', 'docmap'] }]
      });
      if (result.canceled || !result.filePaths?.[0]) return null;
      file = result.filePaths[0];
    }
    const resolvedFile = path.resolve(file);
    const stat = await fs.stat(resolvedFile);
    if (!stat.isFile() || stat.size > kanbanArchive.MAX_PROJECT_FILE) {
      throw new Error('工程文件无效或超过大小限制。');
    }
    const decoded = kanbanArchive.decodeKanbanFile(await fs.readFile(resolvedFile));
    if (fromFinder) {
      const current = await mindmap.read();
      if (current.nodes.length) {
        const mindmapMtime = await fs.stat(mindmap.file).then(s => s.mtimeMs).catch(() => 0);
        if (resolvedFile === currentProjectFile && mindmapMtime >= stat.mtimeMs) return null;
        const boundStat = currentProjectFile
          ? await fs.stat(currentProjectFile).catch(() => null)
          : null;
        const hasUnsavedChanges = !boundStat || mindmapMtime > boundStat.mtimeMs + 1500;
        if (hasUnsavedChanges) {
          const { response } = await dialog.showMessageBox(mainWindow, {
            type: 'question', title: tr('dlg.openProjectTitle'),
            message: tr('dlg.replaceCanvas', { name: path.basename(resolvedFile) }),
            buttons: [tr('dlg.cancel'), tr('dlg.openProjectTitle')], cancelId: 0, defaultId: 0
          });
          if (response !== 1) return null;
        }
      }
    }
    if (decoded.kind === 'archive') {
      await library.replaceWorkspace(decoded);
      const savedDoc = await mindmap.replace(decoded.mindmap);
      currentProjectFile = resolvedFile;
      await persistUiSettings();
      refresh();
      return {
        document: savedDoc,
        kind: 'archive',
        path: resolvedFile,
        ...projectFileMeta(),
        pages: decoded.pages.length,
        links: decoded.links.length
      };
    }

    const localPages = await library.list();
    const validLocalIds = new Set(localPages.filter(p => !p.missing).map(p => p.id));
    for (const n of decoded.mindmap.nodes) {
      if (n.pageId && !validLocalIds.has(n.pageId)) delete n.pageId;
    }
    const usedPageIds = new Set(decoded.mindmap.nodes.map(n => n.pageId).filter(Boolean));
    decoded.mindmap.hiddenPages = [
      ...new Set([
        ...(decoded.mindmap.hiddenPages || []),
        ...localPages.map(p => p.id).filter(id => !usedPageIds.has(id))
      ])
    ];
    const savedDoc = await mindmap.replace(decoded.mindmap);
    currentProjectFile = projectCli.isWritableKanbanProjectPath(resolvedFile) ? resolvedFile : null;
    await persistUiSettings();
    refresh();
    return {
      document: savedDoc,
      kind: 'legacy-json',
      path: resolvedFile,
      ...projectFileMeta(),
      pages: usedPageIds.size,
      links: 0
    };
  }

  async function newKanbanProject({ skipConfirm = false } = {}) {
    const cur = await mindmap.read();
    const bypassConfirm = Boolean(skipConfirm && process.env.STUDIO_TEST_USER_DATA);
    if (cur.nodes.length > 0 && !bypassConfirm) {
      const { response } = await dialog.showMessageBox(mainWindow, {
        type: 'question',
        title: tr('dlg.newProjectTitle'),
        message: tr('dlg.newProjectMessage'),
        detail: tr('dlg.newProjectDetail'),
        buttons: [tr('dlg.cancel'), tr('dlg.newProjectConfirm')],
        defaultId: 0,
        cancelId: 0
      });
      if (response !== 1) return null;
    }
    await library.replaceWorkspace({ pages: [], links: [], bundles: [], bundleSources: {}, sources: {} });
    const savedDoc = await mindmap.replace(MindmapModel.empty());
    currentProjectFile = null;
    await persistUiSettings();
    refresh();
    return { document: savedDoc, ...projectFileMeta() };
  }

  handle('mindmap:load', () => mindmap.load());
  handle('mindmap:save', input => mindmap.save(input));
  handle('project:new', input => newKanbanProject(input || {}));
  handle('project:open', input => openKanbanProject(input || {}));
  handle('project:save', input => saveKanbanProject(input || {}));
  handle('mindmap:export', input => saveKanbanProject({ document: input, saveAs: true, bind: false }));
  handle('mindmap:import', async input => {
    const opened = await openKanbanProject(input || {});
    return opened ? opened.document : null;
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
  handle('kanban:ready', () => {
    if (hubMode) return channel.call('ready', {});
    canvasReady = true;
    notifyFinderOpen();
    return {standalone:true};
  });
  handle('kanban:render',renderItems);
  handle('kanban:snapshot',async id=>{const node=await library.find(id);return (await renderItems([{id,project:(await readProject(node.path)).project}]))[0].page;});
  handle('kanban:open-html',async input=>{
    const pageId=typeof input==='string'?input:input?.nodeId;
    const pageNode=await library.find(pageId);
    await readProject(pageNode.path);
    const url=await browserPreview.urlFor(pageNode.id);
    await shell.openExternal(url);
    return {status:'ready',mode:'browser',url,name:pageNode.name};
  });
  handle('kanban:open-editor',async input=>{
    const bridge=require('./output-editor.cjs');
    if(input?.action==='open'){
      const pageNode=await library.find(input.nodeId);
      if(input.fallbackBrowser){
        await readProject(pageNode.path);
        return bridge.openNodeHtml(pageNode,{
          hubMode,
          connected:Boolean(process.connected),
          reconnectCli:true,
          userDataDir:app.getPath('userData'),
          onStatus:notifyHubStatus,
          invokeHub:async payload=>{
            const result=await channel.call('invoke',{capability:'dev.kanban.editor.open',input:payload});
            refresh();
            return result;
          },
          openBrowser:async target=>{
            const url=await browserPreview.urlFor(target.id);
            await shell.openExternal(url);
            return {url};
          }
        });
      }
      if(!hubMode||!process.connected){
        const result=await bridge.openEditorAction(input,{library,readProject,onStatus:notifyHubStatus});
        refresh();
        return result;
      }
    }
    if(!hubMode||!process.connected){
      const result=await bridge.openEditorAction(input,{library,readProject,onStatus:notifyHubStatus});
      refresh();
      return result;
    }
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
    mindmap.queue.then(() => {closing = true; mainWindow?.close(); if (quitting) app.quit();}).catch(error => {quitting = false; dialog.showErrorBox(tr('dlg.unsavedTitle'), error.message);});
  });
  for (const event of ['maximize','unmaximize','enter-full-screen','leave-full-screen']) mainWindow.on(event, () => mainWindow?.webContents.send('kanban:window-state',{maximized:Boolean(mainWindow?.isMaximized() || mainWindow?.isFullScreen())}));
  mainWindow.webContents.setWindowOpenHandler(()=>({action:'deny'}));
  mainWindow.webContents.on('will-navigate',event=>event.preventDefault());
  mainWindow.on('closed',()=>{canvasReady=false;for(const win of previews)win.close();mainWindow=null;});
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
  const {BrowserPreview,projectToHtml}=require('./browser-preview.cjs');
  browserPreview=new BrowserPreview(async pageId=>{
    const pageNode=await library.find(pageId);
    const {project}=await readProject(pageNode.path);
    const html=projectToHtml(project,pageNode.name);
    const outgoing=(await library.links()).filter(l=>l.sourceId===pageId);
    if(!outgoing.length)return html;
    const routes=JSON.stringify(outgoing.map(({elementId,targetId})=>({elementId,targetId}))).replace(/</g,'\\u003c');
    const navScript='<script>(()=>{const routes='+routes+';window.addEventListener("click",e=>{let el=e.target;while(el&&el.nodeType===1){const r=routes.find(x=>x.elementId===el.id);if(r){if(el.disabled||el.getAttribute("aria-disabled")==="true")return;e.preventDefault();location.href=encodeURIComponent(r.targetId);return;}el=el.parentElement;}},true);})();</script>';
    return html.replace('</head>',()=>navScript+'</head>');
  });
  app.on('will-quit',()=>{browserPreview?.stop().catch(()=>{});});
  const activate = () => {
    if (quitting || !desktopReady) return;
    if (!mainWindow) createKanbanWindow().catch(error => dialog.showErrorBox(tr('dlg.startupFailed'), error.message));
    else { if (mainWindow.isMinimized()) mainWindow.restore(); mainWindow.show(); mainWindow.focus(); }
  };
  activateWindow = activate;
  if (!hubMode) {
    app.on('second-instance', (_event, commandLine, workingDirectory) => {
      const cliProject = projectCli.extractProjectPathFromArgv(commandLine, {
        cwd: workingDirectory || process.cwd(),
        isPackaged: app.isPackaged,
        defaultApp: Boolean(process.defaultApp)
      });
      if (cliProject) {
        pendingFinderFile = cliProject;
      }
      activate();
      if (cliProject) notifyFinderOpen();
    });
    app.on('activate', () => { if (app.isReady()) activate(); });
    app.on('before-quit', () => { quitting = true; });
  }
  app.whenReady().then(async()=>{
    await loadUiSettings();
    app.dock?.setIcon(appIconPath);
    installKanbanHandlers(); installLibraryHandlers();
    rebuildAppMenu();
    await createKanbanWindow();
    desktopReady = true;
  }).catch(error=>{dialog.showErrorBox(tr('dlg.startupFailed'),error.message);app.exit(1);});
}
app.on('window-all-closed',()=>{if(hubMode||process.platform!=='darwin'||quitting)app.quit();});

function installLibraryHandlers() {
  const archive = require('./editorhtml.cjs');
  const bundleHash = value => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
  async function saveBundle(bundle) {
    const bytes=archive.encode(bundle);
    const result=await dialog.showSaveDialog(mainWindow,{title:tr('dlg.saveBundleTitle'),defaultPath:bundle.name.replace(/[<>:"/\\|?*]/g,'-')+'.editorhtml',filters:[{name:tr('dlg.bundleFilter'),extensions:['editorhtml']}]});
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
    const result=await dialog.showOpenDialog(mainWindow,{title:tr('dlg.openBundleTitle'),properties:['openFile'],filters:[{name:tr('dlg.bundleFilter'),extensions:['editorhtml']}]});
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
    const result=await dialog.showSaveDialog(mainWindow,{title:tr('dlg.publishTitle'),defaultPath:tr('dlg.publishDefault'),filters:[{name:'HTML',extensions:['html']}]});
    if(result.canceled||!result.filePath)return null;
    await atomicWrite(result.filePath,html);return result.filePath;
  });
  handle('library:rename', input => library.rename(input.id,input.name));
  handle('library:move', input => library.move(input.id,input.parentId));
  handle('library:remove', async input => {
    const node=await library.find(input.id);
    const {response}=await dialog.showMessageBox(mainWindow,{type:'question',title:tr('dlg.removePageTitle'),message:tr('dlg.removePageMessage',{name:node.name}),detail:tr('dlg.removePageDetail'),buttons:[tr('dlg.cancel'),tr('dlg.removeConfirm')],defaultId:0,cancelId:0});
    return response===1 ? library.remove(input.id) : false;
  });
}
async function openPreview(html,name) {
    const file = path.join(app.getPath('temp'), 'html-studio-' + crypto.randomUUID() + '.html');
    await fs.writeFile(file, html, 'utf8');
    const win = new BrowserWindow({ title: (name || 'Page') + tr('dlg.previewSuffix'), width: 1120, height: 800, show: !process.env.STUDIO_TEST_USER_DATA, autoHideMenuBar: true, icon: appIconPath, webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true, partition: 'studio-preview' } });
    previews.add(win);
    if (!previewSessionReady) { win.webContents.session.on('will-download', event => event.preventDefault()); previewSessionReady = true; }
    win.webContents.session.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (event, url) => { if (!url.startsWith(pathToFileURL(file).href + '#') && url !== pathToFileURL(file).href) event.preventDefault(); });
    win.on('closed', () => { previews.delete(win); fs.unlink(file).catch(() => {}); });
    await win.loadFile(file); return true;
}
