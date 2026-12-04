const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
// 直接生成自有品牌图标，无外部素材、字体或图片依赖。
function roundedRect(x, y, left, top, right, bottom, radius) {
  const cx = Math.max(left + radius, Math.min(right - radius, x));
  const cy = Math.max(top + radius, Math.min(bottom - radius, y));
  return (x - cx) ** 2 + (y - cy) ** 2 <= radius ** 2;
}
function segmentDistance(x, y, x1, y1, x2, y2) {
  const dx = x2 - x1, dy = y2 - y1;
  const lengthSquared = dx * dx + dy * dy;
  const t = lengthSquared ? Math.max(0, Math.min(1, ((x - x1) * dx + (y - y1) * dy) / lengthSquared)) : 0;
  return Math.hypot(x - (x1 + t * dx), y - (y1 + t * dy));
}
function pngAt(size, yellowMask = false) {
const raw = Buffer.alloc((size * 4 + 1) * size);
for (let py = 0; py < size; py++) for (let px = 0; px < size; px++) {
  const x = px * 256 / size, y = py * 256 / size;
  const offset = py * (size * 4 + 1) + 1 + px * 4;
  const cx = Math.max(44, Math.min(211, x)); const cy = Math.max(44, Math.min(211, y));
  const inside = (x - cx) ** 2 + (y - cy) ** 2 <= 44 ** 2;
  const blend = y / 256;
  let baseColor = [
    Math.round(59 * (1 - blend) + 29 * blend),
    Math.round(130 * (1 - blend) + 78 * blend),
    Math.round(246 * (1 - blend) + 216 * blend)
  ];
  const connector = [
    [96, 128, 128, 128], [128, 128, 148, 76],
    [128, 128, 152, 128], [128, 128, 148, 180]
  ].some(([x1, y1, x2, y2]) => segmentDistance(x, y, x1, y1, x2, y2) <= 4);
  if (connector) baseColor = [191, 219, 254];
  if (roundedRect(x, y, 44, 102, 96, 154, 12)) baseColor = [255, 255, 255];
  if (roundedRect(x, y, 144, 56, 208, 96, 10)) baseColor = [239, 246, 255];
  if (roundedRect(x, y, 152, 108, 212, 148, 10)) baseColor = [219, 234, 254];
  if (roundedRect(x, y, 144, 160, 208, 200, 10)) baseColor = [239, 246, 255];
  if ((x - 70) ** 2 + (y - 128) ** 2 <= 9 ** 2) baseColor = [37, 99, 235];
  const maskColor = [255, 193, 7];
  const color = yellowMask ? baseColor.map((value, index) => Math.round(value * 0.55 + maskColor[index] * 0.45)) : baseColor;
  raw[offset] = color[0]; raw[offset + 1] = color[1]; raw[offset + 2] = color[2]; raw[offset + 3] = inside ? 255 : 0;
}
const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 6;
return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
function crc32(buffer) { let crc = 0xffffffff; for (const value of buffer) { crc ^= value; for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0); } return (crc ^ 0xffffffff) >>> 0; }
function chunk(type, data) { const name = Buffer.from(type); const result = Buffer.alloc(data.length + 12); result.writeUInt32BE(data.length); name.copy(result, 4); data.copy(result, 8); result.writeUInt32BE(crc32(Buffer.concat([name, data])), result.length - 4); return result; }
function icoAt(png) {
  const header = Buffer.alloc(22); header.writeUInt16LE(1, 2); header.writeUInt16LE(1, 4); header.writeUInt16LE(1, 10); header.writeUInt16LE(32, 12); header.writeUInt32LE(png.length, 14); header.writeUInt32LE(22, 18);
  return Buffer.concat([header, png]);
}
function icnsAt(yellowMask = false) {
  const entries = [['ic07', 128], ['ic08', 256], ['ic09', 512], ['ic10', 1024]].map(([type, size]) => {
    const data = pngAt(size, yellowMask); const entry = Buffer.alloc(8); entry.write(type); entry.writeUInt32BE(data.length + 8, 4); return Buffer.concat([entry, data]);
  });
  const icns = Buffer.alloc(8); icns.write('icns'); icns.writeUInt32BE(8 + entries.reduce((sum, entry) => sum + entry.length, 0), 4);
  return Buffer.concat([icns, ...entries]);
}
const directory = path.resolve(__dirname, '../assets'); fs.mkdirSync(directory, { recursive: true });
fs.writeFileSync(path.join(directory, 'icon.png'), pngAt(512));
fs.writeFileSync(path.join(directory, 'icon.ico'), icoAt(pngAt(256)));
fs.writeFileSync(path.join(directory, 'icon-debug.png'), pngAt(512, true));
fs.writeFileSync(path.join(directory, 'icon-debug.ico'), icoAt(pngAt(256, true)));
// ICNS 中直接存储高分辨率 PNG，避免依赖 macOS 的 iconutil。
fs.writeFileSync(path.join(directory, 'icon.icns'), icnsAt());
fs.writeFileSync(path.join(directory, 'icon-debug.icns'), icnsAt(true));
console.log('品牌图标与黄色蒙版 Debug 图标已生成。');
