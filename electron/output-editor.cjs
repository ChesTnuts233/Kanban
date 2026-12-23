const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const childProcess = require('node:child_process');
const defaultExecFile = require('node:util').promisify(childProcess.execFile);
const { atomicWrite, readProject: defaultReadProject } = require('./storage.cjs');

const configPath = () => path.join(os.homedir(), '.kanban', 'editor-hub.json');
const legacyConfigPath = () => path.join(os.homedir(), '.docmap', 'editor-hub.json');

function pathKey(file) {
  const normalized = path.resolve(file);
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}

function isFileSync(filePath) {
  if (!filePath || typeof filePath !== 'string' || !path.isAbsolute(filePath)) return false;
  try {
    return fsSync.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function resolveAdjacentAppExecutable(executable, platform = process.platform) {
  if (!executable) return null;
  const dir = path.dirname(executable);
  const daemonName = platform === 'win32' ? 'hubd.exe' : 'hubd';
  const appNames = platform === 'win32' ? ['hub-app.exe', 'HUB.exe'] : ['hub-app', 'HUB'];
  for (const name of appNames) {
    const candidate = path.join(dir, name);
    if (isFileSync(candidate) && isFileSync(path.join(dir, daemonName))) {
      return candidate;
    }
  }
  return null;
}

function detectHubHomeFromPath(startPath) {
  if (!startPath || typeof startPath !== 'string' || !path.isAbsolute(startPath)) return null;
  let current = path.resolve(startPath);
  for (let depth = 0; depth < 8; depth++) {
    const parent = path.dirname(current);
    if (parent === current) break;
    const base = path.basename(current);
    if (base === 'repos' || base === 'releases' || base === 'userdata') {
      return parent;
    }
    current = parent;
  }
  return null;
}

function detectHubFromRepoLayout(
  projectRoot = path.resolve(__dirname, '..'),
  platform = process.platform,
  extraRoots = []
) {
  let hubHome = null;
  for (const candidateRoot of [projectRoot, ...(Array.isArray(extraRoots) ? extraRoots : [])]) {
    hubHome = detectHubHomeFromPath(candidateRoot);
    if (hubHome) break;
  }
  if (!hubHome) return null;

  const targetBase = path.resolve(hubHome, '..', '..');
  const binName = platform === 'win32' ? 'hub.exe' : 'hub';
  const daemonName = platform === 'win32' ? 'hubd.exe' : 'hubd';
  const appName = platform === 'win32' ? 'hub-app.exe' : 'hub-app';

  const cliCandidates = [
    path.join(targetBase, 'c04-target', 'debug', binName),
    path.join(targetBase, 'debug', binName),
    ...(platform === 'darwin'
      ? [path.join(targetBase, 'local-debug', 'HUB-Debug.app', 'Contents', 'MacOS', binName)]
      : []),
    path.join(targetBase, 'c04-target', 'release', binName),
    path.join(targetBase, 'release', binName)
  ];
  const executable = cliCandidates.find(isFileSync) || null;
  if (!executable) return null;

  let appExecutable = null;
  if (platform === 'darwin') {
    const bundleApp = path.join(targetBase, 'local-debug', 'HUB-Debug.app', 'Contents', 'MacOS', appName);
    const bundleDaemon = path.join(targetBase, 'local-debug', 'HUB-Debug.app', 'Contents', 'MacOS', daemonName);
    const directDaemon = path.join(path.dirname(executable), daemonName);
    if (isFileSync(bundleApp) && isFileSync(bundleDaemon)) {
      const bundleMtime = fsSync.statSync(bundleDaemon).mtimeMs;
      const directMtime = isFileSync(directDaemon) ? fsSync.statSync(directDaemon).mtimeMs : 0;
      if (bundleMtime + 1000 >= directMtime) {
        appExecutable = bundleApp;
      }
    }
  }
  if (!appExecutable) {
    appExecutable = resolveAdjacentAppExecutable(executable, platform);
  }
  return { executable, appExecutable, hubHome };
}

function detectMacBundleHub(homedir = os.homedir(), mdfindFn = null) {
  const query = 'kMDItemCFBundleIdentifier == "org.makehub.desktop" || kMDItemCFBundleIdentifier == "org.makehub.desktop.debug"';
  let output = '';
  try {
    output = mdfindFn
      ? mdfindFn(query)
      : childProcess.execFileSync('/usr/bin/mdfind', [query], {
          encoding: 'utf8',
          timeout: 2000,
          stdio: ['ignore', 'pipe', 'ignore']
        });
  } catch {
    return null;
  }
  const bundles = String(output || '')
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => line.endsWith('.app') && path.isAbsolute(line));
  // 优先正式版 HUB.app，其次 HUB-Debug.app
  bundles.sort((a, b) => Number(a.endsWith('HUB-Debug.app')) - Number(b.endsWith('HUB-Debug.app')));
  for (const bundle of bundles) {
    const executable = path.join(bundle, 'Contents', 'MacOS', 'hub');
    if (!isFileSync(executable)) continue;
    const siblingDebugHome = bundle.endsWith('HUB-Debug.app')
      ? path.join(path.dirname(bundle), 'home')
      : null;
    const hubHome = siblingDebugHome && fsSync.existsSync(siblingDebugHome)
      ? siblingDebugHome
      : path.join(homedir, '.hub');
    return {
      executable,
      appExecutable: resolveAdjacentAppExecutable(executable, 'darwin'),
      hubHome
    };
  }
  return null;
}

function detectSystemHub({ platform = process.platform, homedir = os.homedir(), env = process.env, mdfindFn = null } = {}) {
  const binName = platform === 'win32' ? 'hub.exe' : 'hub';
  const candidates = [];
  if (platform === 'darwin') {
    candidates.push(
      '/Applications/HUB.app/Contents/MacOS/hub',
      path.join(homedir, 'Applications', 'HUB.app', 'Contents', 'MacOS', 'hub'),
      path.join(homedir, '.hub', 'bin', 'hub'),
      '/opt/homebrew/bin/hub',
      '/usr/local/bin/hub'
    );
  } else if (platform === 'win32') {
    if (env.LOCALAPPDATA) {
      candidates.push(
        path.join(env.LOCALAPPDATA, 'Programs', 'HUB', 'hub.exe'),
        path.join(env.LOCALAPPDATA, 'HUB', 'hub.exe')
      );
    }
    if (env.ProgramFiles) {
      candidates.push(path.join(env.ProgramFiles, 'HUB', 'hub.exe'));
    }
    candidates.push(path.join(homedir, '.hub', 'bin', 'hub.exe'));
  } else {
    candidates.push(path.join(homedir, '.hub', 'bin', 'hub'), '/usr/local/bin/hub');
  }
  for (const dir of (env.PATH || '').split(path.delimiter)) {
    if (dir && path.isAbsolute(dir)) {
      candidates.push(path.join(dir, binName));
    }
  }
  const executable = candidates.find(isFileSync) || null;
  if (executable) {
    return {
      executable,
      appExecutable: resolveAdjacentAppExecutable(executable, platform),
      hubHome: path.join(homedir, '.hub')
    };
  }
  if (platform === 'darwin') {
    return detectMacBundleHub(homedir, mdfindFn);
  }
  return null;
}

async function readBridgeConfig(customConfigFiles = null) {
  const files = Array.isArray(customConfigFiles)
    ? customConfigFiles
    : process.env.STUDIO_TEST_USER_DATA
      ? [path.join(process.env.STUDIO_TEST_USER_DATA, 'editor-hub.json')]
      : [configPath(), legacyConfigPath()];
  for (const file of files) {
    try {
      return JSON.parse(await fs.readFile(file, 'utf8'));
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  return {};
}

function buildHubEnv(baseEnv = process.env, { hubHome, node, platform = process.platform, homedir = os.homedir() } = {}) {
  const env = { ...baseEnv };
  for (const key of [
    'ELECTRON_RUN_AS_NODE',
    'HUB_TOKEN',
    'HUB_ENDPOINT',
    'HUB_TOOL_ID',
    'HUB_TOOL_DATA_DIR',
    'HUB_TOOL_CACHE_DIR',
    'HUB_TOOL_RUN_SOURCE',
    'STUDIO_TOOL_ROLE',
    'STUDIO_TOOL_DATA',
    'STUDIO_EXCHANGE',
    'STUDIO_TEST_USER_DATA'
  ]) {
    delete env[key];
  }
  if (hubHome) env.HUB_HOME = hubHome;
  if (node) env.HUB_NODE = node;
  if (platform === 'win32') {
    if (!env.SystemDrive) env.SystemDrive = path.parse(homedir).root.replace(/[\\/]+$/, '') || 'C:';
    if (!env.USERNAME) env.USERNAME = os.userInfo().username;
  } else {
    const extra = ['/opt/homebrew/bin', '/usr/local/bin', path.join(homedir, '.cargo', 'bin')]
      .filter(p => !(env.PATH || '').split(path.delimiter).includes(p));
    if (extra.length) env.PATH = [...extra, env.PATH || ''].filter(Boolean).join(path.delimiter);
  }
  return env;
}

async function resolveHubRuntime({
  env = process.env,
  platform = process.platform,
  homedir = os.homedir(),
  projectRoot = path.resolve(__dirname, '..'),
  userDataDir = null,
  configFiles = null,
  mdfindFn = null
} = {}) {
  const config = await readBridgeConfig(configFiles);
  const isolatedTest = Boolean(env.STUDIO_TEST_USER_DATA);
  const autoDetected = !isolatedTest
    ? (detectHubFromRepoLayout(projectRoot, platform, userDataDir ? [userDataDir] : [])
      || detectSystemHub({ platform, homedir, env, mdfindFn }))
    : null;

  const executable = env.HUB_EXECUTABLE || config.executable || autoDetected?.executable || null;
  if (!executable || !isFileSync(executable)) return null;

  const hubHome = path.resolve(
    env.HUB_HOME || config.hubHome || autoDetected?.hubHome || path.join(homedir, '.hub')
  );
  const explicitApp = env.HUB_APP_EXECUTABLE || config.appExecutable || null;
  const appExecutable = (explicitApp && isFileSync(explicitApp) ? explicitApp : null)
    || autoDetected?.appExecutable
    || resolveAdjacentAppExecutable(executable, platform);

  return {
    executable,
    appExecutable,
    hubHome,
    node: config.node || env.HUB_NODE || null,
    env: buildHubEnv(env, { hubHome, node: config.node || env.HUB_NODE, platform, homedir })
  };
}

function parseHubError(error) {
  const stderr = typeof error?.stderr === 'string' ? error.stderr.trim() : '';
  if (stderr) {
    const lines = stderr.split(/\r?\n/).reverse();
    for (const line of lines) {
      try {
        const parsed = JSON.parse(line);
        if (typeof parsed?.error === 'string' && parsed.error.trim()) {
          return new Error(parsed.error.trim());
        }
      } catch {}
    }
    return new Error(stderr);
  }
  return error instanceof Error ? error : new Error(String(error || 'HUB 调用失败'));
}

function invokeHubCli(execFileFn, executable, args, options) {
  if (process.env.STUDIO_TEST_USER_DATA && executable.endsWith('.cjs')) {
    const env = { ...options.env, ELECTRON_RUN_AS_NODE: '1' };
    return execFileFn(process.execPath, [executable, ...args], { ...options, env });
  }
  return execFileFn(executable, args, options);
}

async function isHubRunning(runtime, execFileFn = defaultExecFile) {
  try {
    const { stdout } = await invokeHubCli(execFileFn, runtime.executable, ['status', '--json'], {
      env: runtime.env,
      timeout: 5000
    });
    const parsed = JSON.parse(String(stdout || '').trim());
    return parsed?.running === true;
  } catch {
    return false;
  }
}

const startupPromises = new Map();

async function ensureHubRunning(runtime, {
  execFileFn = defaultExecFile,
  spawnFn = childProcess.spawn,
  sleepFn = ms => new Promise(resolve => setTimeout(resolve, ms)),
  appWaitMs = 8000,
  pollIntervalMs = 150,
  onStatus
} = {}) {
  if (await isHubRunning(runtime, execFileFn)) {
    return { started: false, method: 'running' };
  }
  const lockKey = pathKey(runtime.hubHome || runtime.executable);
  if (startupPromises.has(lockKey)) {
    return startupPromises.get(lockKey);
  }

  const task = (async () => {
    if (await isHubRunning(runtime, execFileFn)) {
      return { started: false, method: 'running' };
    }
    onStatus?.('starting', { hubHome: runtime.hubHome });

    if (runtime.appExecutable && isFileSync(runtime.appExecutable)) {
      let failed = false;
      try {
        const child = spawnFn(runtime.appExecutable, ['--hub-home', runtime.hubHome], {
          env: runtime.env,
          detached: true,
          stdio: 'ignore',
          windowsHide: false
        });
        child?.on?.('error', () => { failed = true; });
        child?.on?.('exit', () => { failed = true; });
        child?.unref?.();

        const deadline = Date.now() + appWaitMs;
        while (!failed && Date.now() < deadline) {
          await sleepFn(pollIntervalMs);
          if (await isHubRunning(runtime, execFileFn)) {
            onStatus?.('started', { method: 'app', hubHome: runtime.hubHome });
            return { started: true, method: 'app' };
          }
        }
      } catch {
        // 桌面端无法拉起时回退到 hub start 后台守护模式
      }
    }

    try {
      await invokeHubCli(execFileFn, runtime.executable, ['start', '--json'], {
        env: runtime.env,
        timeout: 20000
      });
    } catch (error) {
      if (!(await isHubRunning(runtime, execFileFn))) {
        throw new Error('自动启动本机 HUB 失败：' + parseHubError(error).message);
      }
    }
    if (!(await isHubRunning(runtime, execFileFn))) {
      throw new Error('本机 HUB 启动后仍未就绪，请检查 HUB 运行状态。');
    }
    onStatus?.('started', { method: 'cli', hubHome: runtime.hubHome });
    return { started: true, method: 'cli' };
  })();

  startupPromises.set(lockKey, task);
  try {
    return await task;
  } finally {
    if (startupPromises.get(lockKey) === task) {
      startupPromises.delete(lockKey);
    }
  }
}

async function cli(options = {}) {
  const runtime = options.runtime || await resolveHubRuntime(options);
  if (!runtime) {
    throw new Error(
      options.missingMessage
      || '当前为独立思维导图模式，未检测到本机 HUB，安装或连接 HUB 后即可打开 HTML 编辑器。'
    );
  }
  const execFileFn = options.execFileFn || defaultExecFile;
  await ensureHubRunning(runtime, options);
  const invoke = async (cap, input) => {
    try {
      const { stdout } = await invokeHubCli(
        execFileFn,
        runtime.executable,
        ['call', cap, '--input', JSON.stringify(input), '--json'],
        { env: runtime.env, timeout: 150000 }
      );
      return JSON.parse(stdout);
    } catch (error) {
      throw parseHubError(error);
    }
  };
  invoke.runtime = runtime;
  return invoke;
}

async function openPage(page, invoke) {
  const registered = await invoke('dev.kanban.app.library', {
    method: 'register',
    args: [page.path, page.name]
  });
  if (typeof registered?.id !== 'string') {
    throw new Error('HUB 未返回页面标识。');
  }
  const result = await invoke('dev.kanban.editor.open', {
    action: 'open',
    nodeId: registered.id
  });
  if (result?.status === 'ready' && (!result.path || pathKey(result.path) !== pathKey(page.path))) {
    throw new Error('编辑器返回的不是所选页面。');
  }
  return result;
}

async function openNodeHtml(page, {
  hubMode = false,
  connected = false,
  reconnectCli = false,
  userDataDir = null,
  invokeHub,
  cliFactory = opts => module.exports.cli(opts),
  openPageFn = openPage,
  openBrowser,
  onStatus
} = {}) {
  let hubError = null;
  if (hubMode && connected && typeof invokeHub === 'function') {
    try {
      const result = await invokeHub({ action: 'open', nodeId: page.id });
      return { ...result, mode: 'editor' };
    } catch (error) {
      if (/已取消/.test(error?.message || '')) throw error;
      hubError = error;
    }
  } else if (!hubMode || reconnectCli) {
    try {
      const invoke = await cliFactory({ onStatus, userDataDir });
      const result = await openPageFn(page, invoke);
      return { ...result, mode: 'editor' };
    } catch (error) {
      if (/已取消|不是所选页面/.test(error?.message || '')) throw error;
      hubError = error;
    }
  } else {
    hubError = new Error('当前未连接 HUB。');
  }

  if (typeof openBrowser !== 'function') {
    throw hubError || new Error('无法打开 HTML 页面。');
  }
  const browserResult = await openBrowser(page);
  return { status: 'ready', mode: 'browser', ...browserResult };
}

async function openEditorAction(input, {
  cliFactory = opts => module.exports.cli(opts),
  openPageFn = openPage,
  library = null,
  readProject = defaultReadProject,
  userDataDir = null,
  onStatus
} = {}) {
  const effectiveUserData = userDataDir || library?.directory || null;
  if (input?.action === 'open') {
    if (!library) throw new Error('缺少页面目录实例。');
    const pageNode = await library.find(input.nodeId);
    const invoke = await cliFactory({ onStatus, userDataDir: effectiveUserData });
    return openPageFn(pageNode, invoke);
  }
  const invoke = await cliFactory({ onStatus, userDataDir: effectiveUserData });
  const result = await invoke('dev.kanban.editor.open', input);
  if (
    result?.status === 'ready'
    && typeof result.path === 'string'
    && path.isAbsolute(result.path)
    && library
  ) {
    let pageName = typeof input?.name === 'string' && input.name.trim()
      ? input.name.trim()
      : path.basename(result.path, path.extname(result.path));
    try {
      const loaded = await readProject(result.path);
      if (loaded?.project?.name) pageName = loaded.project.name;
    } catch {}
    const registered = await library.register(result.path, pageName, input?.parentId || null);
    return { ...result, path: registered.path, pageId: registered.id };
  }
  return result;
}

async function resolveEditorExchangeDir(runtime, execFileFn = defaultExecFile) {
  let runSource = 'dev';
  try {
    const { stdout } = await invokeHubCli(execFileFn, runtime.executable, ['list', '--json'], {
      env: runtime.env,
      timeout: 10000
    });
    const tools = JSON.parse(String(stdout || '').trim());
    if (Array.isArray(tools)) {
      const editor = tools.find(item => item?.id === 'dev.kanban.editor');
      if (editor?.run_source === 'release' || editor?.run_source === 'dev') {
        runSource = editor.run_source;
      }
    }
  } catch {}
  return path.join(runtime.hubHome, 'cache', 'tools', 'dev.kanban.app', runSource, 'exchange');
}

async function renderItemsViaHub(items, {
  cliFactory = opts => module.exports.cli(opts),
  execFileFn = defaultExecFile,
  exchangeDir = null,
  userDataDir = null,
  onStatus
} = {}) {
  const invoke = await cliFactory({
    onStatus,
    userDataDir,
    missingMessage: '当前为独立思维导图模式，未检测到本机 HUB，连接 HUB 后才可生成 HTML 页面快照。'
  });
  const targetExchangeDir = exchangeDir
    || (invoke.runtime ? await resolveEditorExchangeDir(invoke.runtime, execFileFn) : null);
  if (!targetExchangeDir) {
    throw new Error('无法解析本机 HUB 快照交换目录。');
  }
  await fs.mkdir(targetExchangeDir, { recursive: true });
  const file = path.join(targetExchangeDir, crypto.randomUUID() + '.job.json');
  const resultPath = file + '.result.json';
  await atomicWrite(file, JSON.stringify({ items }));
  try {
    const result = await invoke('dev.kanban.editor.render', { jobPath: file });
    if (
      !result?.resultPath
      || pathKey(await fs.realpath(result.resultPath)) !== pathKey(await fs.realpath(resultPath))
    ) {
      throw new Error('页面快照返回了意外路径');
    }
    return JSON.parse(await fs.readFile(resultPath, 'utf8')).items;
  } finally {
    await fs.unlink(file).catch(() => {});
    await fs.unlink(resultPath).catch(() => {});
  }
}

module.exports = {
  configPath,
  detectHubFromRepoLayout,
  detectSystemHub,
  resolveHubRuntime,
  isHubRunning,
  ensureHubRunning,
  cli,
  openPage,
  openNodeHtml,
  openEditorAction,
  renderItemsViaHub
};
