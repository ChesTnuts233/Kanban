// .kanban 单一自包含工程文件（v2 ZIP 容器 + SHA-256 清单校验 + 旧版纯 JSON 向后兼容）
// 完整收纳：思维导图拓扑、AI 多输入子节点与模型参数、Markdown 文档、全部 HTML Studio 页面工程、离线静态 HTML 快照、页面元素跳转关系与源码附件；严禁写入任何 API Key。
const { zipSync, unzipSync, strToU8, strFromU8 } = require('fflate');
const crypto = require('node:crypto');
const MindmapModel = require('../renderer/mindmap-model.js');
const { validateProject } = require('./storage.cjs');
const { buildHtml } = require('./export.cjs');
const { projectToPage } = require('./browser-preview.cjs');
const { inspectZip, idOK, pathOK, MAX_ZIP, MAX_TOTAL, MAX_FILE } = require('./editorhtml.cjs');

const ARCHIVE_FORMAT = 'kanban-project';
const ARCHIVE_VERSION = 2;
const MAX_ENTRIES = 2500;
const MAX_PAGES = 500;
const MAX_BUNDLES = 200;
const MAX_LINKS = 10000;
const MAX_LEGACY_JSON = 8 * 1024 * 1024;
const MAX_PROJECT_FILE = Math.ceil(MAX_ZIP * 4 / 3) + 12 * 1024 * 1024;
const ALLOWED_LINK_KINDS = new Set(['navigate', 'dialog', 'state']);
const EMBEDDED_ARCHIVE_SCRIPT_RE = /(<script\b[^>]*\bid\s*=\s*["']kanban-archive["'][^>]*>)([\s\S]*?)(<\/script>)/i;

const sha256 = bytes => crypto.createHash('sha256').update(bytes).digest('hex');

function normalizeIsoTime(value, fallback) {
  if (typeof value === 'string' && value.trim() && value.length <= 40) return value.trim();
  return fallback;
}

function validateAndNormalizeProjectPayload(input = {}) {
  if (!input || typeof input !== 'object') throw new Error('Kanban 工程数据结构无效。');
  const mindmap = MindmapModel.validate(MindmapModel.migrateLegacy(input.mindmap || MindmapModel.empty()));
  const rawPages = Array.isArray(input.pages) ? input.pages : [];
  const rawBundles = Array.isArray(input.bundles) ? input.bundles : [];
  const rawLinks = Array.isArray(input.links) ? input.links : [];

  if (rawPages.length > MAX_PAGES) throw new Error(`工程最多包含 ${MAX_PAGES} 个 HTML 页面。`);
  if (rawBundles.length > MAX_BUNDLES) throw new Error('工程分组数量超出限制。');
  if (rawLinks.length > MAX_LINKS) throw new Error('页面交互关系数量超出限制。');

  const now = new Date().toISOString();
  const pageIds = new Set();
  const pages = rawPages.map(page => {
    if (!page || typeof page !== 'object') throw new Error('HTML 页面条目无效。');
    if (!idOK(page.id) || pageIds.has(page.id)) throw new Error('HTML 页面标识无效或重复。');
    const name = typeof page.name === 'string' && page.name.trim() ? page.name.trim().slice(0, 100) : '未命名页面';
    const parentId = page.parentId ? String(page.parentId) : null;
    const bundleId = page.bundleId ? String(page.bundleId) : null;
    if (bundleId && !idOK(bundleId)) throw new Error('HTML 页面所属分组标识无效。');
    const project = validateProject(page.project);
    const html = typeof page.html === 'string' && page.html.trim()
      ? page.html
      : buildHtml({ ...projectToPage(project, name), name }, false);
    pageIds.add(page.id);
    return {
      id: page.id,
      name,
      parentId,
      alias: Boolean(page.alias),
      bundleId,
      createdAt: normalizeIsoTime(page.createdAt, now),
      updatedAt: normalizeIsoTime(page.updatedAt, now),
      project,
      html
    };
  });

  const pageMap = new Map(pages.map(p => [p.id, p]));
  for (const page of pages) {
    let cur = page;
    const visited = new Set([page.id]);
    while (cur.parentId) {
      if (!pageIds.has(cur.parentId) || visited.has(cur.parentId)) {
        throw new Error('HTML 页面目录层级缺失或存在循环。');
      }
      visited.add(cur.parentId);
      cur = pageMap.get(cur.parentId);
    }
  }

  for (const node of mindmap.nodes) {
    if (node.pageId != null && !pageIds.has(node.pageId)) {
      throw new Error(`导图节点「${node.name}」引用了不存在的 HTML 页面（${node.pageId}）。`);
    }
  }
  mindmap.hiddenPages = [...new Set((mindmap.hiddenPages || []).filter(id => pageIds.has(id)))];

  const bundleIds = new Set();
  const bundles = [];
  for (const bundle of rawBundles) {
    if (!bundle || typeof bundle !== 'object' || !idOK(bundle.id) || bundleIds.has(bundle.id)) {
      throw new Error('HTML 工程分组标识无效或重复。');
    }
    if (!pages.some(p => p.bundleId === bundle.id)) continue;
    const bundlePages = pages.filter(p => p.bundleId === bundle.id);
    const entryId = pageIds.has(bundle.entryId) ? bundle.entryId : bundlePages[0].id;
    const bName = typeof bundle.name === 'string' && bundle.name.trim() ? bundle.name.trim().slice(0, 100) : 'HTML 工程';
    bundleIds.add(bundle.id);
    bundles.push({ id: bundle.id, name: bName, entryId });
  }
  for (const page of pages) {
    if (page.bundleId && !bundleIds.has(page.bundleId)) {
      const fallbackBundle = { id: page.bundleId, name: 'HTML 工程', entryId: page.id };
      bundleIds.add(page.bundleId);
      bundles.push(fallbackBundle);
    }
  }

  const linkIds = new Set();
  const linkTriggers = new Set();
  const links = rawLinks.map(edge => {
    if (!edge || typeof edge !== 'object') throw new Error('页面交互连接无效。');
    const trigger = JSON.stringify([edge.sourceId, edge.elementId]);
    const kind = edge.kind || 'navigate';
    if (
      !idOK(edge.id) ||
      linkIds.has(edge.id) ||
      linkTriggers.has(trigger) ||
      !pageIds.has(edge.sourceId) ||
      !pageIds.has(edge.targetId) ||
      typeof edge.elementId !== 'string' ||
      !edge.elementId.trim() ||
      edge.elementId.length > 200 ||
      typeof edge.label !== 'string' ||
      edge.label.length > 100 ||
      !ALLOWED_LINK_KINDS.has(kind)
    ) {
      throw new Error('工程包含重复、缺失或无效的页面交互连接。');
    }
    linkIds.add(edge.id);
    linkTriggers.add(trigger);
    return {
      id: edge.id,
      sourceId: edge.sourceId,
      targetId: edge.targetId,
      elementId: edge.elementId.trim(),
      label: edge.label,
      kind
    };
  });

  const sources = Object.create(null);
  if (input.sources && typeof input.sources === 'object' && !Array.isArray(input.sources)) {
    for (const [name, content] of Object.entries(input.sources)) {
      if (!name.startsWith('source/') || name.startsWith('source/bundles/') || !pathOK(name) || typeof content !== 'string') {
        throw new Error('源码附件路径或内容无效。');
      }
      sources[name] = content;
    }
  }

  const bundleSources = Object.create(null);
  if (input.bundleSources && typeof input.bundleSources === 'object' && !Array.isArray(input.bundleSources)) {
    for (const [bId, map] of Object.entries(input.bundleSources)) {
      if (!bundleIds.has(bId) || !map || typeof map !== 'object' || Array.isArray(map)) continue;
      bundleSources[bId] = Object.create(null);
      for (const [srcPath, content] of Object.entries(map)) {
        if (!srcPath.startsWith('source/') || !pathOK(srcPath) || typeof content !== 'string') {
          throw new Error('分组源码附件路径或内容无效。');
        }
        bundleSources[bId][srcPath] = content;
      }
    }
  }

  const rootTopicName = mindmap.nodes.find(n => !n.parentId)?.name;
  const projectName = String(input.name || rootTopicName || 'Kanban 工程').trim().slice(0, 100) || 'Kanban 工程';
  const exportedAt = normalizeIsoTime(input.exportedAt, now);

  return {
    name: projectName,
    exportedAt,
    mindmap,
    pages,
    links,
    bundles,
    sources,
    bundleSources
  };
}

function encodeKanbanArchive(input) {
  const clean = validateAndNormalizeProjectPayload(input);
  const files = Object.create(null);
  const inventory = Object.create(null);
  let total = 0;

  function put(entryName, text) {
    if (!pathOK(entryName) || typeof text !== 'string') throw new Error('工程归档路径或内容无效。');
    if (files[entryName]) throw new Error('工程归档路径重复：' + entryName);
    const bytes = strToU8(text);
    total += bytes.length;
    if (bytes.length > MAX_FILE || total > MAX_TOTAL) throw new Error('工程解压后大小超过限制。');
    files[entryName] = bytes;
    inventory[entryName] = { bytes: bytes.length, sha256: sha256(bytes) };
  }

  put('mindmap.json', JSON.stringify(clean.mindmap, null, 2));

  const libraryDoc = {
    version: 1,
    nodes: clean.pages.map(p => ({
      id: p.id,
      name: p.name,
      parentId: p.parentId,
      alias: p.alias,
      ...(p.bundleId ? { bundleId: p.bundleId } : {}),
      createdAt: p.createdAt,
      updatedAt: p.updatedAt
    })),
    ...(clean.bundles.length ? { bundles: clean.bundles } : {})
  };
  put('library.json', JSON.stringify(libraryDoc, null, 2));
  put('relations.json', JSON.stringify(clean.links, null, 2));

  const manifestPages = clean.pages.map(page => {
    const projectFile = `pages/${page.id}/project.json`;
    const htmlFile = `pages/${page.id}/index.html`;
    put(projectFile, JSON.stringify(page.project));
    put(htmlFile, page.html);
    return {
      id: page.id,
      name: page.name,
      parentId: page.parentId,
      alias: page.alias,
      ...(page.bundleId ? { bundleId: page.bundleId } : {}),
      projectFile,
      htmlFile
    };
  });

  for (const [entryName, content] of Object.entries(clean.sources)) {
    put(entryName, content);
  }
  for (const [bundleId, srcMap] of Object.entries(clean.bundleSources)) {
    for (const [srcName, content] of Object.entries(srcMap)) {
      const archivePath = `source/bundles/${bundleId}/${srcName.slice('source/'.length)}`;
      put(archivePath, content);
    }
  }

  const manifest = {
    format: ARCHIVE_FORMAT,
    version: ARCHIVE_VERSION,
    name: clean.name,
    exportedAt: clean.exportedAt,
    mindmapFile: 'mindmap.json',
    libraryFile: 'library.json',
    relationsFile: 'relations.json',
    pages: manifestPages,
    files: inventory
  };
  files['manifest.json'] = strToU8(JSON.stringify(manifest, null, 2));

  if (Object.keys(files).length > MAX_ENTRIES) throw new Error('工程文件数量超过限制。');
  const zipped = Buffer.from(zipSync(files, { level: 6 }));
  if (zipped.length > MAX_ZIP) throw new Error('工程文件超过 64 MB。');
  return zipped;
}

function isZipHeader(buf) {
  return Buffer.isBuffer(buf) && buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b;
}

function isHtmlHeader(buf) {
  if (!Buffer.isBuffer(buf) || !buf.length) return false;
  const head = buf.subarray(0, Math.min(buf.length, 2048)).toString('utf8').replace(/^\uFEFF/, '').trimStart();
  return /^(?:<!doctype\s+html\b|<html\b|<!--[\s\S]*?(?:<!doctype\s+html\b|<html\b))/i.test(head);
}

function escapeHtmlText(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function decodeHtmlArchive(buffer) {
  if (buffer.length > MAX_PROJECT_FILE) {
    throw new Error('单文件 HTML 工程超过大小限制。');
  }
  if (buffer.includes(0)) {
    throw new Error('HTML 工程文件包含非法空字节。');
  }
  const htmlText = buffer.toString('utf8');
  const match = EMBEDDED_ARCHIVE_SCRIPT_RE.exec(htmlText);
  if (!match) {
    throw new Error('此 HTML 文件不包含内嵌的 Kanban 工程归档（缺少 #kanban-archive）。');
  }
  const openTag = match[1];
  const typeMatch = /\btype\s*=\s*["']([^"']+)["']/i.exec(openTag);
  if (typeMatch && !/^(?:application\/octet-stream|application\/x-kanban-archive|text\/plain)$/i.test(typeMatch[1].trim())) {
    throw new Error('内嵌 Kanban 归档脚本类型不受支持。');
  }
  const compact = match[2].replace(/\s+/g, '');
  if (!compact || compact.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(compact)) {
    throw new Error('HTML 文件中的 Kanban 归档 Base64 数据损坏。');
  }
  const zipBytes = Buffer.from(compact, 'base64');
  if (!isZipHeader(zipBytes) || zipBytes.length > MAX_ZIP) {
    throw new Error('HTML 文件内嵌的 Kanban ZIP 归档无效或超过 64 MB。');
  }
  const decoded = decodeZipArchive(zipBytes);
  return { ...decoded, container: 'kanban-html' };
}

function buildStandaloneViewerHtml(clean, base64Archive) {
  const pageMap = new Map(clean.pages.map(p => [p.id, p]));
  const childrenByParent = new Map();
  for (const node of clean.mindmap.nodes) {
    const key = node.parentId || '__root__';
    if (!childrenByParent.has(key)) childrenByParent.set(key, []);
    childrenByParent.get(key).push(node);
  }
  const renderTree = parentKey => {
    const items = childrenByParent.get(parentKey) || [];
    if (!items.length) return '';
    return '<ul>' + items.map(n => {
      const linkedPage = n.pageId ? pageMap.get(n.pageId) : null;
      const summary = n.summary ? `<p class="summary">${escapeHtmlText(n.summary)}</p>` : '';
      const badge = linkedPage ? ` <a class="badge" href="#page-${escapeHtmlText(linkedPage.id)}">HTML 页面</a>` : '';
      return `<li><div class="node"><strong>${escapeHtmlText(n.name)}</strong>${badge}${summary}</div>${renderTree(n.id)}</li>`;
    }).join('') + '</ul>';
  };
  const pageSections = clean.pages.map(p => (
    `<section class="page-card" id="page-${escapeHtmlText(p.id)}">` +
    `<header><h2>${escapeHtmlText(p.name)}</h2></header>` +
    `<iframe sandbox="allow-scripts" srcdoc="${escapeHtmlText(p.html)}" title="${escapeHtmlText(p.name)}"></iframe>` +
    `</section>`
  )).join('\n');

  return [
    '<!doctype html>',
    '<html lang="zh-CN">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${escapeHtmlText(clean.name)} — Kanban</title>`,
    '<style>',
    'body{margin:0;padding:28px;font:14px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;background:#f8fafc;color:#0f172a}',
    'main{max-width:1180px;margin:0 auto}h1{margin:0 0 8px;font-size:22px}.hint{margin:0 0 20px;color:#64748b;font-size:13px}',
    'ul{list-style:none;padding-left:20px;margin:8px 0;border-left:2px solid #cbd5e1}main>ul{padding-left:0;border-left:0}',
    '.node{background:#fff;border:1px solid #e2e8f0;border-radius:10px;padding:10px 14px;margin:8px 0;box-shadow:0 1px 2px rgba(15,23,42,.04)}',
    '.summary{margin:6px 0 0;color:#475569;font-size:13px;white-space:pre-wrap}',
    '.badge{display:inline-block;margin-left:8px;padding:2px 8px;border-radius:999px;background:#eff6ff;color:#1d4ed8;text-decoration:none;font-size:12px}',
    '.page-card{margin-top:24px;background:#fff;border:1px solid #e2e8f0;border-radius:12px;overflow:hidden}',
    '.page-card header{padding:10px 16px;background:#f1f5f9;border-bottom:1px solid #e2e8f0}.page-card h2{margin:0;font-size:15px}',
    '.page-card iframe{width:100%;height:520px;border:0;display:block;background:#fff}',
    '</style>',
    '</head>',
    '<body>',
    '<main>',
    `<h1>${escapeHtmlText(clean.name)}</h1>`,
    '<p class="hint">Kanban 单文件离线工程（双击可用 Kanban 打开编辑，也可直接在任意浏览器中离线浏览）</p>',
    renderTree('__root__'),
    pageSections,
    '</main>',
    `<script id="kanban-archive" type="application/octet-stream">${base64Archive}</script>`,
    '</body>',
    '</html>'
  ].join('\n');
}

function encodeKanbanHtmlArchive(input, { zipBytes = null, existingHtml = null } = {}) {
  const clean = validateAndNormalizeProjectPayload(input);
  const archiveBytes = Buffer.isBuffer(zipBytes) ? zipBytes : encodeKanbanArchive(clean);
  const base64Archive = archiveBytes.toString('base64');
  let html;
  if (
    typeof existingHtml === 'string' &&
    isHtmlHeader(Buffer.from(existingHtml.slice(0, 2048), 'utf8')) &&
    EMBEDDED_ARCHIVE_SCRIPT_RE.test(existingHtml)
  ) {
    html = existingHtml.replace(
      EMBEDDED_ARCHIVE_SCRIPT_RE,
      (_all, openTag, _oldPayload, closeTag) => `${openTag}${base64Archive}${closeTag}`
    );
  } else {
    html = buildStandaloneViewerHtml(clean, base64Archive);
  }
  const out = Buffer.from(html, 'utf8');
  if (out.length > MAX_PROJECT_FILE) {
    throw new Error('生成的 .kanban.html 工程文件超过大小限制。');
  }
  return out;
}

function decodeZipArchive(buffer) {
  const expected = inspectZip(buffer, MAX_ENTRIES);
  let total = 0;
  const files = unzipSync(new Uint8Array(buffer), {
    filter: file => {
      total += file.originalSize;
      if (!expected.has(file.name) || file.originalSize > MAX_FILE || total > MAX_TOTAL) {
        throw new Error('工程解压大小无效。');
      }
      return true;
    }
  });

  const readJson = name => {
    if (!files[name]) throw new Error('工程缺少文件：' + name);
    try {
      return JSON.parse(strFromU8(files[name]));
    } catch {
      throw new Error('工程 JSON 损坏：' + name);
    }
  };

  const manifest = readJson('manifest.json');
  if (
    !manifest ||
    manifest.format !== ARCHIVE_FORMAT ||
    manifest.version !== ARCHIVE_VERSION ||
    manifest.mindmapFile !== 'mindmap.json' ||
    manifest.libraryFile !== 'library.json' ||
    manifest.relationsFile !== 'relations.json' ||
    !manifest.files ||
    typeof manifest.files !== 'object' ||
    Array.isArray(manifest.files) ||
    !Array.isArray(manifest.pages)
  ) {
    throw new Error('不支持此 .kanban 工程归档版本或格式。');
  }

  if (Object.keys(files).length !== Object.keys(manifest.files).length + 1) {
    throw new Error('工程文件清单不一致。');
  }
  for (const [name, info] of Object.entries(manifest.files)) {
    if (
      !pathOK(name) ||
      !files[name] ||
      !info ||
      info.bytes !== files[name].length ||
      info.sha256 !== sha256(files[name])
    ) {
      throw new Error('工程文件校验失败：' + name);
    }
  }

  const mindmapRaw = readJson('mindmap.json');
  const libraryRaw = readJson('library.json');
  const relationsRaw = readJson('relations.json');

  if (!libraryRaw || libraryRaw.version !== 1 || !Array.isArray(libraryRaw.nodes)) {
    throw new Error('工程页面目录清单无效。');
  }
  if (libraryRaw.nodes.length !== manifest.pages.length) {
    throw new Error('工程页面清单与目录数量不一致。');
  }
  const libMetaById = new Map();
  for (const item of libraryRaw.nodes) {
    if (!item || !idOK(item.id) || libMetaById.has(item.id)) {
      throw new Error('工程页面目录节点标识无效。');
    }
    libMetaById.set(item.id, item);
  }

  const rawPages = manifest.pages.map(entry => {
    if (
      !entry ||
      !idOK(entry.id) ||
      entry.projectFile !== `pages/${entry.id}/project.json` ||
      entry.htmlFile !== `pages/${entry.id}/index.html` ||
      !files[entry.projectFile] ||
      !files[entry.htmlFile] ||
      !libMetaById.has(entry.id)
    ) {
      throw new Error('工程页面路径或元数据不合法。');
    }
    const meta = libMetaById.get(entry.id);
    return {
      id: entry.id,
      name: meta.name ?? entry.name,
      parentId: meta.parentId ?? entry.parentId ?? null,
      alias: Boolean(meta.alias ?? entry.alias),
      bundleId: meta.bundleId ?? entry.bundleId ?? null,
      createdAt: meta.createdAt,
      updatedAt: meta.updatedAt,
      project: readJson(entry.projectFile),
      html: strFromU8(files[entry.htmlFile])
    };
  });

  const declaredBundleIds = new Set(
    Array.isArray(libraryRaw.bundles)
      ? libraryRaw.bundles.filter(b => b && idOK(b.id)).map(b => b.id)
      : []
  );
  const sources = Object.create(null);
  const bundleSources = Object.create(null);

  for (const [entryName, bytes] of Object.entries(files)) {
    if (!entryName.startsWith('source/')) continue;
    const text = strFromU8(bytes);
    if (entryName.startsWith('source/bundles/')) {
      const rest = entryName.slice('source/bundles/'.length);
      const slash = rest.indexOf('/');
      if (slash <= 0 || slash === rest.length - 1) throw new Error('分组源码附件路径无效。');
      const bId = rest.slice(0, slash);
      const innerPath = 'source/' + rest.slice(slash + 1);
      if (!idOK(bId) || !declaredBundleIds.has(bId) || !pathOK(innerPath)) {
        throw new Error('分组源码附件引用无效。');
      }
      bundleSources[bId] ??= Object.create(null);
      bundleSources[bId][innerPath] = text;
    } else {
      sources[entryName] = text;
    }
  }

  const normalized = validateAndNormalizeProjectPayload({
    name: manifest.name,
    exportedAt: manifest.exportedAt,
    mindmap: mindmapRaw,
    pages: rawPages,
    links: relationsRaw,
    bundles: Array.isArray(libraryRaw.bundles) ? libraryRaw.bundles : [],
    sources,
    bundleSources
  });

  return {
    kind: 'archive',
    format: ARCHIVE_FORMAT,
    version: ARCHIVE_VERSION,
    ...normalized
  };
}

function decodeLegacyJson(buffer) {
  if (buffer.length > MAX_LEGACY_JSON) throw new Error('旧版 JSON 思维导图文件超过 8 MB。');
  if (buffer.includes(0)) throw new Error('工程文件格式无效（包含未知二进制数据）。');
  const text = buffer.toString('utf8').replace(/^\uFEFF/, '').trim();
  if (!text.startsWith('{')) throw new Error('不是有效的 Kanban 工程文件。');
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error('工程 JSON 已损坏，无法解析。');
  }
  const mindmap = MindmapModel.validate(MindmapModel.migrateLegacy(parsed));
  const rootName = mindmap.nodes.find(n => !n.parentId)?.name || '思维导图';
  return {
    kind: 'legacy-json',
    format: 'kanban-mindmap-json',
    version: 1,
    name: String(rootName).slice(0, 100),
    exportedAt: null,
    mindmap,
    pages: [],
    links: [],
    bundles: [],
    sources: {},
    bundleSources: {}
  };
}

function decodeKanbanFile(data) {
  if (!data || (!Buffer.isBuffer(data) && !(data instanceof Uint8Array))) {
    throw new Error('工程文件数据为空或无效。');
  }
  const buffer = Buffer.from(data);
  if (!buffer.length) throw new Error('工程文件为空。');
  if (isZipHeader(buffer)) return decodeZipArchive(buffer);
  if (isHtmlHeader(buffer)) return decodeHtmlArchive(buffer);
  return decodeLegacyJson(buffer);
}

module.exports = {
  ARCHIVE_FORMAT,
  ARCHIVE_VERSION,
  MAX_ZIP,
  MAX_PROJECT_FILE,
  isZipHeader,
  isHtmlHeader,
  encodeKanbanArchive,
  encodeKanbanHtmlArchive,
  decodeKanbanFile
};
