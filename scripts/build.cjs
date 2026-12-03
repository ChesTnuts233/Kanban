const path = require('node:path');
const { buildPlan } = require('./build-plan.cjs');
const plan = buildPlan(process.argv.slice(2));
if (plan.platform === 'darwin' && process.platform !== 'darwin') {
  console.error('Mac 安装包需要在 macOS 上构建。请在 Mac 运行 npm ci && npm run build:mac。');
  process.exit(1);
}
process.env.ELECTRON_BUILDER_CACHE = path.resolve(__dirname, '../.build-cache');
process.env.CSC_IDENTITY_AUTO_DISCOVERY ??= 'false';
require('./icon.cjs');
const { build, Platform, Arch } = require('electron-builder');
const platform = plan.platform === 'darwin' ? Platform.MAC : Platform.WINDOWS;
const config = plan.platform === 'win32' && process.platform === 'win32' ? { electronDist: 'node_modules/electron/dist' } : {};
build({ projectDir: path.resolve(__dirname, '..'), targets: platform.createTarget(plan.formats, ...plan.archs.map(arch => Arch[arch])), config, publish: 'never' })
  .then(files => console.log('构建产物：\n' + files.join('\n')))
  .catch(error => { console.error(error); process.exitCode = 1; });
