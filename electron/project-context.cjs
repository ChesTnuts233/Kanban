const fs = require('node:fs/promises');
const path = require('node:path');

const TEXT_EXTENSIONS = new Set([
  '.c', '.cc', '.cpp', '.cjs', '.css', '.csv', '.go', '.h', '.hpp', '.html', '.java', '.js', '.json',
  '.jsx', '.kt', '.md', '.markdown', '.mjs', '.php', '.properties', '.py', '.rb', '.rs', '.scss', '.sh',
  '.sql', '.svelte', '.swift', '.toml', '.ts', '.tsx', '.txt', '.vue', '.xml', '.yaml', '.yml'
]);
const TEXT_NAMES = new Set(['dockerfile', 'makefile', 'procfile', 'readme', 'license']);
const IGNORED_DIRECTORIES = new Set([
  '.git', '.hg', '.svn', '.cache', '.idea', '.vscode', 'node_modules', 'vendor', 'dist', 'build', 'release',
  'coverage', '.next', '.nuxt', 'target', '__pycache__'
]);

function isSensitiveName(name) {
  const lower = name.toLowerCase();
  return lower === '.env' || lower.startsWith('.env.') || /^(?:id_rsa|id_ed25519|credentials?|secrets?|tokens?)(?:\.|$)/i.test(lower);
}

function isTextCandidate(name) {
  const lower = name.toLowerCase();
  return !isSensitiveName(name) && (TEXT_EXTENSIONS.has(path.extname(lower)) || TEXT_NAMES.has(lower) || [...TEXT_NAMES].some(prefix => lower.startsWith(prefix + '.')));
}

async function importProjectDirectory(directory, options = {}) {
  if (typeof directory !== 'string' || !path.isAbsolute(directory)) throw new Error('请选择有效的工程目录。');
  const root = await fs.realpath(directory);
  if (!(await fs.stat(root)).isDirectory()) throw new Error('请选择工程目录，而不是单个文件。');
  const maxFiles = options.maxFiles || 200;
  const maxChars = options.maxChars || 180000;
  const candidates = [];
  let visited = 0;

  async function walk(current) {
    if (visited > 10000) throw new Error('工程目录条目过多，请选择更小的源码目录。');
    const entries = await fs.readdir(current, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      visited++;
      if (visited > 10000) throw new Error('工程目录条目过多，请选择更小的源码目录。');
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (!entry.name.startsWith('.') && !IGNORED_DIRECTORIES.has(entry.name.toLowerCase())) await walk(path.join(current, entry.name));
        continue;
      }
      if (!entry.isFile() || entry.name.startsWith('.') || !isTextCandidate(entry.name)) continue;
      const file = path.join(current, entry.name);
      const stat = await fs.stat(file);
      if (stat.size <= 512 * 1024) candidates.push({ file, relative: path.relative(root, file).split(path.sep).join('/'), size: stat.size });
    }
  }
  await walk(root);
  if (!candidates.length) throw new Error('所选目录中没有可导入的文本或源码文件。');

  const listed = candidates.slice(0, 1000);
  const lines = [
    '【工程目录】' + path.basename(root),
    '【绝对路径】' + root,
    '',
    '【文件清单 · ' + candidates.length + ' 个文本/源码文件】',
    ...listed.map(item => '- ' + item.relative),
    ...(candidates.length > listed.length ? ['- …另有 ' + (candidates.length - listed.length) + ' 个文件未列出'] : []),
    ''
  ];
  let content = lines.join('\n');
  let includedCount = 0;
  for (const item of candidates.slice(0, maxFiles)) {
    const raw = await fs.readFile(item.file);
    if (raw.includes(0)) continue;
    let source = raw.toString('utf8');
    if (source.length > 100000) source = source.slice(0, 100000) + '\n…（单文件内容已截断）';
    const section = '\n【源码：' + item.relative + '】\n' + source + '\n';
    if (content.length + section.length > maxChars) break;
    content += section;
    includedCount++;
  }
  const omittedCount = candidates.length - includedCount;
  if (omittedCount > 0) content += '\n【导入说明】受上下文大小限制，' + omittedCount + ' 个文件未附带源码正文；文件名仍保留在清单中。';
  if (content.length > 200000) content = content.slice(0, 199900) + '\n…（工程上下文已截断）';
  return {
    name: path.basename(root).slice(0, 100) || '工程源码',
    directory: root,
    fileCount: candidates.length,
    includedCount,
    omittedCount,
    content
  };
}

module.exports = { importProjectDirectory, isTextCandidate };
