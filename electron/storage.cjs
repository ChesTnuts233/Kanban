const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const LIMIT = 30 * 1024 * 1024;

async function atomicWrite(file, content, backup = false) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const temp = file + '.' + crypto.randomUUID() + '.tmp';
  try {
    const handle = await fs.open(temp, 'wx');
    try {
      if (Buffer.isBuffer(content) || content instanceof Uint8Array) {
        await handle.writeFile(content);
      } else {
        await handle.writeFile(String(content), 'utf8');
      }
      await handle.sync();
    } finally { await handle.close(); }
    if (backup) {
      try { await fs.copyFile(file, file + '.bak'); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
    await fs.rename(temp, file);
  } finally { await fs.unlink(temp).catch(() => {}); }
}
function validateProject(input) {
  if (!input || !['html-studio-v1', 'html-studio-v2'].includes(input.format)) throw new Error('不是受支持的 HTML Studio 工程。');
  if (!input.data || !Array.isArray(input.data.pages) || !input.data.pages.length || input.data.pages.length > 1) throw new Error('工程必须包含一个有效页面。');
  if (typeof input.js !== 'string' || input.js.length > 2_000_000) throw new Error('工程脚本格式或大小无效。');
  const text = JSON.stringify(input);
  if (Buffer.byteLength(text) > LIMIT) throw new Error('工程超过 30 MB，请减少内嵌资源。');
  let count = 0;
  function check(value, depth = 0) {
    if (++count > 150000 || depth > 100) throw new Error('工程结构过深或过大。');
    if (value && typeof value === 'object') for (const [key, child] of Object.entries(value)) {
      if (['__proto__', 'prototype', 'constructor'].includes(key)) throw new Error('工程包含无效属性。');
      check(child, depth + 1);
    }
  }
  check(input.data);
  const design = input.uiDesign ? { uiDesign: require('./ui-design.cjs').metadata(input.uiDesign) } : {};
  if(input.uiBaseCss!==undefined){if(typeof input.uiBaseCss!=='string'||input.uiBaseCss.length>3000000)throw new Error('设计基础样式无效。');design.uiBaseCss=input.uiBaseCss;}
  if (input.uiDesign && input.js.trim()) throw new Error('界面设计工程不能包含页面脚本；行为逻辑请由 agent 接入。');
  return { format: 'html-studio-v2', name: String(input.name || '未命名页面').slice(0, 100), data: input.data, js: input.js, ...design, activity: Array.isArray(input.activity) ? input.activity.slice(-30).map(item => ({ prompt: String(item.prompt || '').slice(0, 10000), summary: String(item.summary || '').slice(0, 1000), time: String(item.time || '').slice(0, 40) })) : [] };
}
async function readProject(file) {
  const stat = await fs.stat(file);
  if (stat.size > LIMIT) throw new Error('工程超过 30 MB。');
  let parsed;
  try { parsed = JSON.parse(await fs.readFile(file, 'utf8')); } catch { throw new Error('工程 JSON 已损坏。可尝试同目录的 .bak 备份文件。'); }
  return { project: validateProject(parsed), stamp: await fingerprint(file) };
}
async function fingerprint(file) {
  try { return crypto.createHash('sha256').update(await fs.readFile(file)).digest('hex'); } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}
class Store {
  constructor(directory) { this.directory = directory; this.queue = Promise.resolve(); }
  file(name) { return path.join(this.directory, name + '.json'); }
  async read(name, fallback = null) { try { return JSON.parse(await fs.readFile(this.file(name), 'utf8')); } catch { return fallback; } }
  write(name, value) {
    // 串行化自动草稿与配置写入，防止较早请求覆盖较新状态。
    const job = this.queue.catch(() => {}).then(() => atomicWrite(this.file(name), JSON.stringify(value)));
    this.queue = job; return job;
  }
  async recent(file, name) {
    const previous = await this.read('recent', []);
    const entries = [{ path: file, name, time: new Date().toISOString() }, ...previous.filter(item => item.path !== file)].slice(0, 12);
    await this.write('recent', entries); return entries;
  }
}
module.exports = { atomicWrite, validateProject, readProject, fingerprint, Store, LIMIT };
