const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { importProjectDirectory } = require('../electron/project-context.cjs');

test('工程目录导入包含文件清单与源码，并跳过依赖、隐藏文件、密钥和二进制内容', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'kanban-project-context-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.mkdir(path.join(root, 'src'), { recursive: true });
  await fs.mkdir(path.join(root, 'node_modules', 'pkg'), { recursive: true });
  await fs.writeFile(path.join(root, 'README.md'), '# 示例工程');
  await fs.writeFile(path.join(root, 'src', 'index.js'), 'export const answer = 42;');
  await fs.writeFile(path.join(root, '.env'), 'API_KEY=secret');
  await fs.writeFile(path.join(root, 'credentials.json'), '{"token":"secret"}');
  await fs.writeFile(path.join(root, 'node_modules', 'pkg', 'index.js'), 'doNotImport()');
  await fs.writeFile(path.join(root, 'image.png'), Buffer.from([0, 1, 2, 3]));

  const imported = await importProjectDirectory(root);
  assert.equal(imported.fileCount, 2);
  assert.equal(imported.includedCount, 2);
  assert.match(imported.content, /README\.md/);
  assert.match(imported.content, /src\/index\.js/);
  assert.match(imported.content, /answer = 42/);
  assert.doesNotMatch(imported.content, /API_KEY|doNotImport|credentials/);
});
