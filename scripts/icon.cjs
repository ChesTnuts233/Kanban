const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
// 直接生成自有品牌图标，无外部素材、字体或图片依赖。
function pngAt(size) {
const raw = Buffer.alloc((size * 4 + 1) * size);
for (let py = 0; py < size; py++) for (let px = 0; px < size; px++) {
  const x = px * 256 / size, y = py * 256 / size;
  const offset = py * (size * 4 + 1) + 1 + px * 4;
  const cx = Math.max(44, Math.min(211, x)); const cy = Math.max(44, Math.min(211, y));
  const inside = (x - cx) ** 2 + (y - cy) ** 2 <= 44 ** 2;
  const letter = (x >= 66 && x <= 88 && y >= 50 && y <= 199) || (x >= 88 && x <= 148 && y >= 108 && y <= 131) || (x >= 130 && x <= 152 && y >= 122 && y <= 199) || ((x - 183) ** 2 + (y - 188) ** 2 <= 12 ** 2);
  const color = letter ? [239, 244, 221] : [38, 90, 69];
  raw[offset] = color[0]; raw[offset + 1] = color[1]; raw[offset + 2] = color[2]; raw[offset + 3] = inside ? 255 : 0;
}
const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 6;
return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
function crc32(buffer) { let crc = 0xffffffff; for (const value of buffer) { crc ^= value; for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0); } return (crc ^ 0xffffffff) >>> 0; }
function chunk(type, data) { const name = Buffer.from(type); const result = Buffer.alloc(data.length + 12); result.writeUInt32BE(data.length); name.copy(result, 4); data.copy(result, 8); result.writeUInt32BE(crc32(Buffer.concat([name, data])), result.length - 4); return result; }
const png = pngAt(256);
const header = Buffer.alloc(22); header.writeUInt16LE(1, 2); header.writeUInt16LE(1, 4); header.writeUInt16LE(1, 10); header.writeUInt16LE(32, 12); header.writeUInt32LE(png.length, 14); header.writeUInt32LE(22, 18);
const directory = path.resolve(__dirname, '../assets'); fs.mkdirSync(directory, { recursive: true });
fs.writeFileSync(path.join(directory, 'icon.png'), pngAt(512)); fs.writeFileSync(path.join(directory, 'icon.ico'), Buffer.concat([header, png]));
// ICNS 中直接存储高分辨率 PNG，避免依赖 macOS 的 iconutil。
const entries = [['ic07', 128], ['ic08', 256], ['ic09', 512], ['ic10', 1024]].map(([type, size]) => {
  const data = pngAt(size); const entry = Buffer.alloc(8); entry.write(type); entry.writeUInt32BE(data.length + 8, 4); return Buffer.concat([entry, data]);
});
const icns = Buffer.alloc(8); icns.write('icns'); icns.writeUInt32BE(8 + entries.reduce((sum, entry) => sum + entry.length, 0), 4);
fs.writeFileSync(path.join(directory, 'icon.icns'), Buffer.concat([icns, ...entries]));
console.log('品牌图标已生成。');
