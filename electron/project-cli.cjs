const path = require('node:path');

const READABLE_SUFFIXES = ['.kanban.html', '.kanban', '.docmap'];
const WRITABLE_SUFFIXES = ['.kanban.html', '.kanban'];

function isKanbanProjectPath(filePath) {
  if (typeof filePath !== 'string') return false;
  const trimmed = filePath.trim();
  if (!trimmed) return false;
  const lower = path.basename(trimmed).toLowerCase();
  return READABLE_SUFFIXES.some(ext => lower.endsWith(ext) && lower.length > ext.length);
}

function isWritableKanbanProjectPath(filePath) {
  if (typeof filePath !== 'string') return false;
  const trimmed = filePath.trim();
  if (!trimmed) return false;
  const lower = path.basename(trimmed).toLowerCase();
  return WRITABLE_SUFFIXES.some(ext => lower.endsWith(ext) && lower.length > ext.length);
}

function isKanbanHtmlPath(filePath) {
  return typeof filePath === 'string' && /\.kanban\.html$/i.test(filePath.trim());
}

function projectStem(filePath) {
  const base = path.basename(String(filePath || ''));
  for (const suffix of READABLE_SUFFIXES) {
    if (base.toLowerCase().endsWith(suffix) && base.length > suffix.length) {
      return base.slice(0, -suffix.length);
    }
  }
  const ext = path.extname(base);
  return ext ? base.slice(0, -ext.length) : base;
}

function normalizeProjectSavePath(filePath, preferHtml = false) {
  const raw = String(filePath || '').trim();
  if (!raw) return preferHtml ? 'Kanban.kanban.html' : 'Kanban.kanban';
  if (/\.kanban\.html$/i.test(raw) || /\.kanban$/i.test(raw)) return raw;
  if (/\.html?$/i.test(raw)) return raw.replace(/\.html?$/i, '.kanban.html');
  return raw + (preferHtml ? '.kanban.html' : '.kanban');
}

function extractProjectPathFromArgv(
  argv,
  { cwd = process.cwd(), isPackaged = false, defaultApp = false } = {}
) {
  if (!Array.isArray(argv)) return null;
  const startIndex = defaultApp || !isPackaged ? 2 : 1;
  let matched = null;
  for (let i = startIndex; i < argv.length; i++) {
    const arg = argv[i];
    if (typeof arg !== 'string') continue;
    const trimmed = arg.trim();
    if (!trimmed || trimmed.startsWith('-')) continue;
    let candidate = trimmed;
    if (/^file:\/\//i.test(candidate)) {
      try {
        const { fileURLToPath } = require('node:url');
        candidate = fileURLToPath(candidate);
      } catch {
        continue;
      }
    }
    const resolved = path.isAbsolute(candidate)
      ? path.resolve(candidate)
      : path.resolve(cwd || process.cwd(), candidate);
    if (isKanbanProjectPath(resolved)) {
      matched = resolved;
    }
  }
  return matched;
}

module.exports = {
  READABLE_SUFFIXES,
  WRITABLE_SUFFIXES,
  isKanbanProjectPath,
  isWritableKanbanProjectPath,
  isKanbanHtmlPath,
  projectStem,
  normalizeProjectSavePath,
  extractProjectPathFromArgv
};
