const path = require('node:path');
function buildPlan(args, host = process.platform, hostArch = process.arch) {
  const allowed = new Set(['--win', '--mac', '--arm64', '--x64', '--all']);
  if (args.some(arg => !allowed.has(arg)) || (args.includes('--win') && args.includes('--mac'))) {
    throw new Error('构建参数无效。使用 --win 或 --mac，以及可选的 --arm64 / --x64 / --all。');
  }
  const platform = args.includes('--win') ? 'win32' : args.includes('--mac') ? 'darwin' : host;
  if (!['win32', 'darwin'].includes(platform)) throw new Error('目前仅支持 Windows 和 macOS 构建。');
  if (args.filter(arg => ['--arm64', '--x64', '--all'].includes(arg)).length > 1) throw new Error('请只选择一个架构参数。');
  const archs = args.includes('--all') ? ['arm64', 'x64'] : [args.includes('--arm64') ? 'arm64' : args.includes('--x64') ? 'x64' : platform === 'win32' ? 'x64' : hostArch];
  if (archs.some(arch => !['arm64', 'x64'].includes(arch)) || (platform === 'win32' && archs.some(arch => arch !== 'x64'))) {
    throw new Error('Windows 版仅支持 x64；macOS 版支持 arm64 和 x64。');
  }
  return { platform, archs, formats: platform === 'darwin' ? ['dmg', 'zip'] : ['nsis'] };
}
function packagedExecutable(root, platform = process.platform, arch = process.arch) {
  if (platform === 'win32') return path.join(root, 'release/win-unpacked/Kanban.exe');
  if (platform === 'darwin') return path.join(root, arch === 'arm64' ? 'release/mac-arm64' : 'release/mac', 'Kanban.app/Contents/MacOS/Kanban');
  throw new Error('打包应用验证仅支持 Windows 和 macOS。');
}
module.exports = { buildPlan, packagedExecutable };
