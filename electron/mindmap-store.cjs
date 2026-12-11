const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const Model = require('../renderer/mindmap-model.js');
const { atomicWrite } = require('./storage.cjs');

class MindmapStore {
  constructor(directory, library) {
    this.file = path.join(directory, 'mindmap.json');
    this.library = library;
    this.queue = Promise.resolve();
  }
  serial(fn) { const job = this.queue.catch(() => {}).then(fn); this.queue = job; return job; }
  async read() {
    try {
      const value = JSON.parse(await fs.readFile(this.file, 'utf8'));
      if (!Number.isInteger(value.revision) || value.revision < 0) throw new Error('版本无效');
      return { ...Model.validate(Model.migrateLegacy(value)), revision: value.revision };
    } catch (error) {
      if (error.code === 'ENOENT') return { ...Model.empty(), revision: 0 };
      throw new Error('思维导图文件无法读取，原文件已保留：' + error.message);
    }
  }
  load() { return this.serial(async () => {
    const value = await this.read(), pages = await this.library.list();
    const known = new Set([...value.nodes.map(n => n.pageId), ...value.hiddenPages]);
    const imported = pages.filter(p => !known.has(p.id));
    const pageMap = new Map(value.nodes.filter(n => n.pageId).map(n => [n.pageId, n.id]));
    for (const page of imported) pageMap.set(page.id, crypto.randomUUID());
    for (const page of imported) value.nodes.push({ id: pageMap.get(page.id), name: page.name, pageId: page.id, parentId: pageMap.get(page.parentId) || null, x: 0, y: value.nodes.length * 100, color: 'neutral', note: '' });
    if (imported.length) {
      if (value.revision === 0) Model.arrange(value);
      value.revision++; await atomicWrite(this.file, JSON.stringify(value, null, 2), true);
    }
    return value;
  }); }
  save(input) { return this.serial(async () => {
    const current = await this.read();
    if (input.revision !== current.revision) throw new Error('思维导图已更新，请重新载入后再编辑。');
    const value = { ...Model.validate(input), revision: current.revision + 1 };
    await atomicWrite(this.file, JSON.stringify(value, null, 2), true);
    return value;
  }); }
  replace(input) { return this.serial(async () => {
    const current = await this.read();
    const value = { ...Model.validate(Model.migrateLegacy(input)), revision: current.revision + 1 };
    await atomicWrite(this.file, JSON.stringify(value, null, 2), true);
    return value;
  }); }
}
module.exports = { MindmapStore };
