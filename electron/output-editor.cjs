const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const run = require('node:util').promisify(require('node:child_process').execFile);

const configPath = () => path.join(os.homedir(), '.kanban', 'editor-hub.json');
const legacyConfigPath = () => path.join(os.homedir(), '.docmap', 'editor-hub.json');

function detectHubFromRepoLayout() {
  const projectRoot = path.resolve(__dirname, '..');
  const parentDir = path.dirname(projectRoot);
  if (path.basename(parentDir) !== 'repos') return null;
  const hubHome = path.dirname(parentDir);
  const targetBase = path.resolve(hubHome, '..', '..');
  const binName = process.platform === 'win32' ? 'hub.exe' : 'hub';
  for (const rel of [path.join('c04-target', 'debug', binName), path.join('debug', binName)]) {
    const candidate = path.join(targetBase, rel);
    if (fsSync.existsSync(candidate)) {
      return { executable: candidate, hubHome };
    }
  }
  return null;
}

async function readBridgeConfig() {
  for (const file of [configPath(), legacyConfigPath()]) {
    try {
      return JSON.parse(await fs.readFile(file, 'utf8'));
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  return {};
}

async function cli() {
  const config = await readBridgeConfig();
  const autoDetected = !process.env.STUDIO_TEST_USER_DATA ? detectHubFromRepoLayout() : null;
  const executable = process.env.HUB_EXECUTABLE || config.executable || autoDetected?.executable;
  const hubHome = process.env.HUB_HOME || config.hubHome || autoDetected?.hubHome;
  if (!executable || !path.isAbsolute(executable) || !fsSync.existsSync(executable)) {
    throw new Error('此页面已保存。连接 HUB 后即可在 HTML Editor 中继续编辑此页面。');
  }
  return async (cap, input) => {
    const env = { ...process.env };
    if (hubHome) env.HUB_HOME = hubHome;
    delete env.ELECTRON_RUN_AS_NODE;
    if (config.node) env.HUB_NODE = config.node;
    if (process.platform === 'win32') {
      if (!env.SystemDrive) env.SystemDrive = path.parse(os.homedir()).root.replace(/[\\/]+$/, '') || 'C:';
      if (!env.USERNAME) env.USERNAME = os.userInfo().username;
    } else if (process.platform === 'darwin') {
      const extra = ['/opt/homebrew/bin', '/usr/local/bin'].filter(p => !(env.PATH || '').split(':').includes(p));
      if (extra.length) env.PATH = [...extra, env.PATH || ''].filter(Boolean).join(':');
    }
    const { stdout } = await run(executable, ['call', cap, '--input', JSON.stringify(input), '--json'], {
      env,
      timeout: 150000
    });
    return JSON.parse(stdout);
  };
}

function pathKey(file) {
  const normalized = path.resolve(file);
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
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
  invokeHub,
  cliFactory = () => module.exports.cli(),
  openPageFn = openPage,
  openBrowser
} = {}) {
  let hubError = null;
  if (hubMode) {
    if (connected && typeof invokeHub === 'function') {
      try {
        const result = await invokeHub({ action: 'open', nodeId: page.id });
        return { ...result, mode: 'editor' };
      } catch (error) {
        if (/已取消/.test(error?.message || '')) throw error;
        hubError = error;
      }
    } else {
      hubError = new Error('当前未连接 HUB。');
    }
  } else {
    try {
      const invoke = await cliFactory();
      const result = await openPageFn(page, invoke);
      return { ...result, mode: 'editor' };
    } catch (error) {
      if (/已取消|不是所选页面/.test(error?.message || '')) throw error;
      hubError = error;
    }
  }

  if (typeof openBrowser !== 'function') {
    throw hubError || new Error('无法打开 HTML 页面。');
  }
  const browserResult = await openBrowser(page);
  return { status: 'ready', mode: 'browser', ...browserResult };
}

module.exports = { configPath, cli, openPage, openNodeHtml };
