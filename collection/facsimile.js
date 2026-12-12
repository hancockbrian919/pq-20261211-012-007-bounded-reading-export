import {deflateSync} from 'node:zlib';

const width = 176;
const height = 230;

function crc(data) {
  let value = 0xffffffff;
  for (const byte of data) {
    value ^= byte;
    for (let i = 0; i < 8; i++) {
      value = (value >>> 1) ^ ((value & 1) ? 0xedb88320 : 0);
    }
  }
  return (value ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const result = Buffer.alloc(12 + data.length);
  result.writeUInt32BE(data.length, 0);
  result.write(type, 4, 4, 'ascii');
  result.set(data, 8);
  result.writeUInt32BE(crc(result.subarray(4, 8 + data.length)), 8 + data.length);
  return result;
}

function ink(x, y, tone, version) {
  const centered = x > 22 && x < 152;
  if (!centered) return false;
  if (y >= 26 && y < 31) return x < 110 + tone * 2;
  if (y >= 61 && y < 180 && y % 13 <= 2) {
    const edge = 112 + ((y + tone * 7 + version * 9) % 29);
    return x < edge && (x + tone + y) % 17 < 13;
  }
  return y > 194 && y < 199 && x > 104 && x < 143;
}

// 成套通信的影印示意：纸底平整、留白多、笔画成排，压缩后体积小，
// 便于慢网现场在首屏只取一到两张图。
function letterInk(x, y, tone, version) {
  if (x < 16 || x > 160) return false;
  // 外框与页眉线
  if ((y === 14 || y === 214) && x >= 16 && x <= 160) return true;
  if ((x === 16 || x === 160) && y >= 14 && y <= 214) return true;
  // 标题粗线（随版次/页调长度）
  if (y >= 26 && y <= 33) {
    const edge = 70 + ((tone * 11 + version * 13) % 56);
    return x >= 24 && x <= edge && (y - 26) % 2 === 0;
  }
  // 正文行：每行由若干长短不一的笔画段组成
  for (let line = 0; line < 14; line++) {
    const top = 46 + line * 11;
    if (y < top || y > top + 3) continue;
    const seed = (line * 31 + tone * 7 + version * 17) % 97;
    let cursor = 24;
    let segment = 0;
    while (cursor < 152) {
      const run = 5 + ((seed + segment * 13 + line) % 11);
      const gap = 2 + ((seed + segment * 7) % 4);
      if (x >= cursor && x < cursor + run) {
        // 笔画内留少量缺口，模拟手写字的不均匀
        return (x + y + segment + tone) % 9 !== 0;
      }
      cursor += run + gap;
      segment++;
    }
  }
  // 页码块
  if (y >= 200 && y <= 207) {
    const edge = 96 + ((tone + version) % 18);
    return x >= 84 && x <= edge && (y % 2 === 0);
  }
  return false;
}

export function facsimile(leaf) {
  const data = Buffer.alloc((width + 1) * height);
  const letterStyle = leaf.style === 'letter';
  for (let row = 0; row < height; row++) {
    for (let column = 0; column < width; column++) {
      let shade;
      let grain;
      if (letterStyle) {
        // 低幅纸纹，大部分像素接近同一底色，利于 deflate
        shade = (row * 5 + column * 11 + (row ^ column)) % 5;
        grain = letterInk(column, row, leaf.tone, leaf.version ?? 1);
        data[row * (width + 1) + column + 1] = grain ? 48 + shade * 6 : 238 + shade;
      } else {
        shade = (row * 13 + column * 31 + (row ^ column)) % 25;
        grain = ink(column, row, leaf.tone, leaf.version);
        data[row * (width + 1) + column + 1] = grain ? 58 + shade : 227 + shade;
      }
    }
  }
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head[8] = 8;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', head),
    chunk('IDAT', deflateSync(data, {level: 9})),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
