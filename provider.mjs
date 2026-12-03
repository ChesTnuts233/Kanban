import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { connectFromEnvironment } from './sdk/index.mjs';

const require = createRequire(import.meta.url);
const { createChannel } = require('./electron/tool-channel.cjs');

export async function start(customConfig = {}) {
  const client = await connectFromEnvironment();
  const root = path.dirname(fileURLToPath(import.meta.url));
  const toolId = "dev.kanban.app";
  const allowed = ["dev.kanban.editor.open","dev.kanban.editor.render"];
  const runSource = process.env.HUB_TOOL_RUN_SOURCE || 'dev';
  const dataDir = customConfig.dataDir
    || process.env.HUB_TOOL_DATA_DIR
    || path.join(root, '.runtime-data');
  const exchangeDir = customConfig.exchangeDir
    || (process.env.HUB_HOME
      ? path.join(process.env.HUB_HOME, 'cache', 'tools', 'dev.kanban.app', runSource, 'exchange')
      : path.join(process.env.HUB_TOOL_CACHE_DIR || path.join(root, '.runtime-cache'), 'exchange'));
  await fs.mkdir(dataDir, { recursive: true });
  await fs.mkdir(exchangeDir, { recursive: true });

  const releaseWin = path.join(root, 'bin', "Kanban.exe");
  const releaseMac = path.join(root, 'bin', "Kanban.app/Contents/MacOS/Kanban");
  let executable, baseArgs;
  if (customConfig.electron) {
    executable = customConfig.electron;
    baseArgs = [path.join(root, 'electron', "kanban-main.cjs")];
  } else if (fsSync.existsSync(releaseWin)) {
    executable = releaseWin;
    baseArgs = [];
  } else if (fsSync.existsSync(releaseMac)) {
    executable = releaseMac;
    baseArgs = [];
  } else {
    executable = require('electron');
    baseArgs = [path.join(root, 'electron', "kanban-main.cjs")];
  }

  let child, channel, ready, opening = false;
  const cancelled = new Set();

  async function gui() {
    if (ready) return ready;
    ready = new Promise((resolve, reject) => {
      const env = {
        ...process.env,
        STUDIO_TOOL_ROLE: "kanban",
        STUDIO_TOOL_DATA: dataDir,
        STUDIO_EXCHANGE: exchangeDir
      };
      // 凭据仅驻留在 provider 进程，不暴露给 Electron GUI 与渲染层。
      for (const key of Object.keys(env)) {
        if (key.startsWith('HUB_') || key === 'ELECTRON_RUN_AS_NODE') delete env[key];
      }
      const debugPort = customConfig.debugPort || process.env.KANBAN_DEBUG_PORT;
      const inspectPort = customConfig.inspectPort || process.env.KANBAN_INSPECT_PORT;
      if (customConfig.test || process.env.KANBAN_HUB_TEST === '1') {
        env.STUDIO_TEST_USER_DATA = dataDir;
      }
      const args = [...baseArgs];
      if (debugPort) args.unshift('--remote-debugging-port=' + debugPort);
      if (inspectPort) args.unshift('--inspect=' + inspectPort);

      child = spawn(executable, args, {
        cwd: root,
        env,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe', 'ipc']
      });
      child.stdout.on('data', bytes => process.stdout.write(bytes));
      child.stderr.on('data', bytes => process.stderr.write(bytes));
      channel = createChannel(child);
      const launchedChild = child;
      const timer = setTimeout(() => {
        launchedChild.kill();
        reject(new Error('Kanban 界面启动超时'));
      }, 40000);
      channel.handle('ready', async () => {
        try {
          await client.invoke(toolId + '.keepalive', {}, 10000);
          clearTimeout(timer);
          resolve(channel);
          return true;
        } catch (error) {
          clearTimeout(timer);
          reject(error);
          launchedChild.kill();
          throw error;
        }
      });
      channel.handle('invoke', async ({ capability, input }) => {
        if (!allowed.includes(capability)) throw new Error('不允许调用此能力');
        return (await client.invoke(capability, input, 120000)).output;
      });
      channel.handle('cancelled', id => cancelled.has(id));
      child.once('error', error => {
        clearTimeout(timer);
        reject(error);
        if (child === launchedChild) ready = null;
      });
      child.once('exit', () => {
        clearTimeout(timer);
        reject(new Error('Kanban 窗口已关闭'));
        if (child === launchedChild) {
          ready = null;
          child = null;
        }
      });
    });
    try {
      return await ready;
    } catch (error) {
      ready = null;
      throw error;
    }
  }

  for (const name of ["open","library"]) {
    client.capability(name, async (input, context) => {
      if (name === 'open' && opening) throw new Error('正在打开页面，请等待当前操作完成');
      if (name === 'open') opening = true;
      const cancel = () => cancelled.add(context.invocationId);
      context.signal.addEventListener('abort', cancel, { once: true });
      try {
        const ipc = await gui();
        context.throwIfCancelled();
        return await ipc.call(name, { input, invocationId: context.invocationId });
      } finally {
        if (name === 'open') opening = false;
        context.signal.removeEventListener('abort', cancel);
        cancelled.delete(context.invocationId);
      }
    });
  }

  client.capability('keepalive', async () => ({ alive: Boolean(child) }));
  await client.registerCapabilities();
  await client.subscribe('dev.kanban.editor.saved', data => {
    channel?.call('saved', data, 5000).catch(() => {});
  });
  const heartbeat = setInterval(() => {
    if (child) client.invoke(toolId + '.keepalive', {}, 10000).catch(() => {});
  }, 30000);
  async function stop() {
    clearInterval(heartbeat);
    if (child?.connected) child.disconnect();
    await client.close();
  }
  process.on('SIGTERM', () => { stop().finally(() => process.exit()); });
  process.on('SIGINT', () => { stop().finally(() => process.exit()); });
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  await start();
}
