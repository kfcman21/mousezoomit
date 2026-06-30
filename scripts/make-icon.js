'use strict';
// build/icon.ico 생성기 — 마우스 모양(흰 바디 + 잉크 외곽선 + 잉크 스크롤휠).
// src/main.js 의 drawMouseRaw 와 동일한 셰이프를 PNG 임베디드 ICO 로 패킹한다.
// 사용: node scripts/make-icon.js

const fs = require('fs');
const path = require('path');

// ---- PNG 인코더(zlib 없이 store deflate) -------------------------------------
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xEDB88320 & -(c & 1));
  }
  return (~c) >>> 0;
}
function pngChunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0);
  const t = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
  return Buffer.concat([len, t, data, crc]);
}
function rawDeflate(data) {
  const out = [0x78, 0x01];
  let i = 0;
  while (i < data.length) {
    const block = data.slice(i, i + 65535);
    const last = i + block.length >= data.length ? 1 : 0;
    out.push(last, block.length & 0xff, (block.length >>> 8) & 0xff,
      (~block.length) & 0xff, ((~block.length) >>> 8) & 0xff);
    for (const b of block) out.push(b);
    i += block.length;
  }
  let a = 1, b = 0;
  for (const x of data) { a = (a + x) % 65521; b = (b + a) % 65521; }
  out.push((b >>> 8) & 0xff, b & 0xff, (a >>> 8) & 0xff, a & 0xff);
  return Buffer.from(out);
}

// ---- 마우스 셰이프(main.js drawMouseRaw 와 동일) ------------------------------
function drawMouseRaw(size) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  const cx = size / 2, cy = size / 2;
  const hw = size * 0.30, hh = size * 0.40, r = hw;
  const stroke = Math.max(1.4, size * 0.075);
  const wcx = cx, wcy = cy - hh * 0.46;
  const whw = Math.max(0.8, size * 0.035), whh = size * 0.11, wr = whw;
  const clamp = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
  const rr = (px, py, ccx, ccy, ihw, ihh, ir) => {
    const dx = Math.max(Math.abs(px - ccx) - (ihw - ir), 0);
    const dy = Math.max(Math.abs(py - ccy) - (ihh - ir), 0);
    return Math.hypot(dx, dy) - ir;
  };
  let p = 0;
  for (let y = 0; y < size; y++) {
    raw[p++] = 0;
    for (let x = 0; x < size; x++) {
      const px = x + 0.5, py = y + 0.5;
      const d = rr(px, py, cx, cy, hw, hh, r);
      const shapeA = clamp(0.5 - d);
      const fillA = clamp(0.5 - (d + stroke));
      const dw = rr(px, py, wcx, wcy, whw, whh, wr);
      const wheelA = clamp(0.5 - dw) * fillA;
      let g = 17 + 238 * fillA;
      g = g * (1 - wheelA) + 17 * wheelA;
      raw[p++] = g; raw[p++] = g; raw[p++] = g;
      raw[p++] = Math.round(255 * shapeA);
    }
  }
  return raw;
}
function mousePng(size) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 6;
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([
    sig, pngChunk('IHDR', ihdr),
    pngChunk('IDAT', rawDeflate(drawMouseRaw(size))),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

// ---- ICO 패킹(PNG 임베디드, Vista+ / electron-builder 호환) --------------------
function buildIco(sizes) {
  const pngs = sizes.map(mousePng);
  const count = pngs.length;
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);     // reserved
  header.writeUInt16LE(1, 2);     // type = icon
  header.writeUInt16LE(count, 4); // image count
  const dir = Buffer.alloc(16 * count);
  let offset = 6 + 16 * count;
  sizes.forEach((s, i) => {
    const b = dir.subarray(16 * i, 16 * i + 16);
    b[0] = s >= 256 ? 0 : s; // width  (0 = 256)
    b[1] = s >= 256 ? 0 : s; // height
    b[2] = 0; b[3] = 0;      // colors, reserved
    b.writeUInt16LE(1, 4);   // planes
    b.writeUInt16LE(32, 6);  // bit count
    b.writeUInt32LE(pngs[i].length, 8);
    b.writeUInt32LE(offset, 12);
    offset += pngs[i].length;
  });
  return Buffer.concat([header, dir, ...pngs]);
}

const outDir = path.join(__dirname, '..', 'build');
fs.mkdirSync(outDir, { recursive: true });
const outFile = path.join(outDir, 'icon.ico');
fs.writeFileSync(outFile, buildIco([16, 24, 32, 48, 64, 128, 256]));
console.log('wrote', outFile);
