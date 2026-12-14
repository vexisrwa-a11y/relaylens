// Baseline JPEG 编码器（YCbCr 4:4:4，标准量化表 + Annex K 标准哈夫曼表）。
//
// 用途：图片格式矩阵里的 JPEG 一项。有损压缩会在文字边缘产生振铃，
// 这恰好能区分"真视觉模型"和"只对干净 PNG 做 OCR 的替身管线"。

const ZIGZAG = [
  0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5, 12, 19, 26, 33, 40, 48, 41, 34, 27, 20, 13, 6, 7, 14, 21,
  28, 35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30, 37, 44, 51, 58, 59, 52, 45, 38, 31, 39, 46, 53, 60, 61, 54,
  47, 55, 62, 63,
];

const Q_LUM = [
  16, 11, 10, 16, 24, 40, 51, 61, 12, 12, 14, 19, 26, 58, 60, 55, 14, 13, 16, 24, 40, 57, 69, 56, 14, 17, 22, 29, 51,
  87, 80, 62, 18, 22, 37, 56, 68, 109, 103, 77, 24, 35, 55, 64, 81, 104, 113, 92, 49, 64, 78, 87, 103, 121, 120, 101,
  72, 92, 95, 98, 112, 100, 103, 99,
];

const Q_CHR = [
  17, 18, 24, 47, 99, 99, 99, 99, 18, 21, 26, 66, 99, 99, 99, 99, 24, 26, 56, 99, 99, 99, 99, 99, 47, 66, 99, 99, 99,
  99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99,
  99, 99, 99, 99, 99, 99,
];

const DC_LUM_BITS = [0, 1, 5, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0];
const DC_CHR_BITS = [0, 3, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0];
const DC_VALS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];

const AC_LUM_BITS = [0, 2, 1, 3, 3, 2, 4, 3, 5, 5, 4, 4, 0, 0, 1, 0x7d];
const AC_LUM_VALS = [
  0x01, 0x02, 0x03, 0x00, 0x04, 0x11, 0x05, 0x12, 0x21, 0x31, 0x41, 0x06, 0x13, 0x51, 0x61, 0x07, 0x22, 0x71, 0x14,
  0x32, 0x81, 0x91, 0xa1, 0x08, 0x23, 0x42, 0xb1, 0xc1, 0x15, 0x52, 0xd1, 0xf0, 0x24, 0x33, 0x62, 0x72, 0x82, 0x09,
  0x0a, 0x16, 0x17, 0x18, 0x19, 0x1a, 0x25, 0x26, 0x27, 0x28, 0x29, 0x2a, 0x34, 0x35, 0x36, 0x37, 0x38, 0x39, 0x3a,
  0x43, 0x44, 0x45, 0x46, 0x47, 0x48, 0x49, 0x4a, 0x53, 0x54, 0x55, 0x56, 0x57, 0x58, 0x59, 0x5a, 0x63, 0x64, 0x65,
  0x66, 0x67, 0x68, 0x69, 0x6a, 0x73, 0x74, 0x75, 0x76, 0x77, 0x78, 0x79, 0x7a, 0x83, 0x84, 0x85, 0x86, 0x87, 0x88,
  0x89, 0x8a, 0x92, 0x93, 0x94, 0x95, 0x96, 0x97, 0x98, 0x99, 0x9a, 0xa2, 0xa3, 0xa4, 0xa5, 0xa6, 0xa7, 0xa8, 0xa9,
  0xaa, 0xb2, 0xb3, 0xb4, 0xb5, 0xb6, 0xb7, 0xb8, 0xb9, 0xba, 0xc2, 0xc3, 0xc4, 0xc5, 0xc6, 0xc7, 0xc8, 0xc9, 0xca,
  0xd2, 0xd3, 0xd4, 0xd5, 0xd6, 0xd7, 0xd8, 0xd9, 0xda, 0xe1, 0xe2, 0xe3, 0xe4, 0xe5, 0xe6, 0xe7, 0xe8, 0xe9, 0xea,
  0xf1, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8, 0xf9, 0xfa,
];

const AC_CHR_BITS = [0, 2, 1, 2, 4, 4, 3, 4, 7, 5, 4, 4, 0, 1, 2, 0x77];
const AC_CHR_VALS = [
  0x00, 0x01, 0x02, 0x03, 0x11, 0x04, 0x05, 0x21, 0x31, 0x06, 0x12, 0x41, 0x51, 0x07, 0x61, 0x71, 0x13, 0x22, 0x32,
  0x81, 0x08, 0x14, 0x42, 0x91, 0xa1, 0xb1, 0xc1, 0x09, 0x23, 0x33, 0x52, 0xf0, 0x15, 0x62, 0x72, 0xd1, 0x0a, 0x16,
  0x24, 0x34, 0xe1, 0x25, 0xf1, 0x17, 0x18, 0x19, 0x1a, 0x26, 0x27, 0x28, 0x29, 0x2a, 0x35, 0x36, 0x37, 0x38, 0x39,
  0x3a, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48, 0x49, 0x4a, 0x53, 0x54, 0x55, 0x56, 0x57, 0x58, 0x59, 0x5a, 0x63, 0x64,
  0x65, 0x66, 0x67, 0x68, 0x69, 0x6a, 0x73, 0x74, 0x75, 0x76, 0x77, 0x78, 0x79, 0x7a, 0x82, 0x83, 0x84, 0x85, 0x86,
  0x87, 0x88, 0x89, 0x8a, 0x92, 0x93, 0x94, 0x95, 0x96, 0x97, 0x98, 0x99, 0x9a, 0xa2, 0xa3, 0xa4, 0xa5, 0xa6, 0xa7,
  0xa8, 0xa9, 0xaa, 0xb2, 0xb3, 0xb4, 0xb5, 0xb6, 0xb7, 0xb8, 0xb9, 0xba, 0xc2, 0xc3, 0xc4, 0xc5, 0xc6, 0xc7, 0xc8,
  0xc9, 0xca, 0xd2, 0xd3, 0xd4, 0xd5, 0xd6, 0xd7, 0xd8, 0xd9, 0xda, 0xe2, 0xe3, 0xe4, 0xe5, 0xe6, 0xe7, 0xe8, 0xe9,
  0xea, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8, 0xf9, 0xfa,
];

function assertTable(bits, vals, name) {
  const total = bits.reduce((a, b) => a + b, 0);
  if (total !== vals.length) throw new Error(`JPEG 哈夫曼表 ${name} 不自洽: bits 合计 ${total}, vals ${vals.length}`);
}
assertTable(DC_LUM_BITS, DC_VALS, 'DC_LUM');
assertTable(DC_CHR_BITS, DC_VALS, 'DC_CHR');
assertTable(AC_LUM_BITS, AC_LUM_VALS, 'AC_LUM');
assertTable(AC_CHR_BITS, AC_CHR_VALS, 'AC_CHR');

function buildHuffman(bits, vals) {
  const code = new Uint16Array(256);
  const size = new Uint8Array(256);
  let c = 0;
  let k = 0;
  for (let len = 1; len <= 16; len++) {
    for (let i = 0; i < bits[len - 1]; i++) {
      code[vals[k]] = c;
      size[vals[k]] = len;
      c++;
      k++;
    }
    c <<= 1;
  }
  return { code, size };
}

function scaledTable(base, quality) {
  const q = Math.max(1, Math.min(100, Math.round(quality)));
  const scale = q < 50 ? Math.floor(5000 / q) : 200 - q * 2;
  return base.map((v) => Math.max(1, Math.min(255, Math.floor((v * scale + 50) / 100))));
}

// 一维 DCT 系数表：COS[u*8+x] = c(u)/2 · cos((2x+1)uπ/16)
const COS = new Float64Array(64);
for (let u = 0; u < 8; u++) {
  const cu = u === 0 ? Math.SQRT1_2 : 1;
  for (let x = 0; x < 8; x++) COS[u * 8 + x] = (cu / 2) * Math.cos(((2 * x + 1) * u * Math.PI) / 16);
}

function fdct(block, out, tmp) {
  for (let y = 0; y < 8; y++) {
    for (let u = 0; u < 8; u++) {
      let s = 0;
      for (let x = 0; x < 8; x++) s += block[y * 8 + x] * COS[u * 8 + x];
      tmp[y * 8 + u] = s;
    }
  }
  for (let u = 0; u < 8; u++) {
    for (let v = 0; v < 8; v++) {
      let s = 0;
      for (let y = 0; y < 8; y++) s += tmp[y * 8 + u] * COS[v * 8 + y];
      out[v * 8 + u] = s;
    }
  }
}

class BitWriter {
  constructor() {
    this.bytes = [];
    this.acc = 0;
    this.n = 0;
  }

  put(code, size) {
    this.acc = (this.acc << size) | code;
    this.n += size;
    while (this.n >= 8) {
      const byte = (this.acc >>> (this.n - 8)) & 0xff;
      this.bytes.push(byte);
      if (byte === 0xff) this.bytes.push(0x00); // 字节填充
      this.n -= 8;
    }
    this.acc &= (1 << this.n) - 1;
  }

  flush() {
    if (this.n > 0) this.put((1 << (8 - this.n)) - 1, 8 - this.n); // 用 1 补齐
  }
}

function category(v) {
  let a = v < 0 ? -v : v;
  let c = 0;
  while (a) {
    c++;
    a >>= 1;
  }
  return c;
}

function segment(marker, payload) {
  const head = Buffer.alloc(4);
  head[0] = 0xff;
  head[1] = marker;
  head.writeUInt16BE(payload.length + 2, 2);
  return Buffer.concat([head, payload]);
}

/**
 * @param {Canvas} canvas
 * @param {number} [quality=85] 1..100
 */
export function encodeJPEG(canvas, quality = 85) {
  const { width, height, data } = canvas;
  const qLum = scaledTable(Q_LUM, quality);
  const qChr = scaledTable(Q_CHR, quality);
  const hDcLum = buildHuffman(DC_LUM_BITS, DC_VALS);
  const hDcChr = buildHuffman(DC_CHR_BITS, DC_VALS);
  const hAcLum = buildHuffman(AC_LUM_BITS, AC_LUM_VALS);
  const hAcChr = buildHuffman(AC_CHR_BITS, AC_CHR_VALS);

  const bw = new BitWriter();
  const blocks = [new Float64Array(64), new Float64Array(64), new Float64Array(64)];
  const coef = new Float64Array(64);
  const tmp = new Float64Array(64);
  const prevDC = [0, 0, 0];
  const comps = [
    { q: qLum, dc: hDcLum, ac: hAcLum },
    { q: qChr, dc: hDcChr, ac: hAcChr },
    { q: qChr, dc: hDcChr, ac: hAcChr },
  ];

  for (let by = 0; by < height; by += 8) {
    for (let bx = 0; bx < width; bx += 8) {
      // 取 8×8 块（越界处复制边缘像素），转 YCbCr 并做电平平移
      for (let y = 0; y < 8; y++) {
        const sy = Math.min(height - 1, by + y);
        for (let x = 0; x < 8; x++) {
          const sx = Math.min(width - 1, bx + x);
          const i = (sy * width + sx) * 4;
          const r = data[i];
          const g = data[i + 1];
          const b = data[i + 2];
          const o = y * 8 + x;
          blocks[0][o] = 0.299 * r + 0.587 * g + 0.114 * b - 128;
          blocks[1][o] = -0.168736 * r - 0.331264 * g + 0.5 * b;
          blocks[2][o] = 0.5 * r - 0.418688 * g - 0.081312 * b;
        }
      }
      for (let c = 0; c < 3; c++) {
        const { q, dc, ac } = comps[c];
        fdct(blocks[c], coef, tmp);
        // DC
        const dcVal = Math.round(coef[0] / q[0]);
        const diff = dcVal - prevDC[c];
        prevDC[c] = dcVal;
        const dcCat = category(diff);
        bw.put(dc.code[dcCat], dc.size[dcCat]);
        if (dcCat) bw.put(diff >= 0 ? diff : diff + (1 << dcCat) - 1, dcCat);
        // AC（之字形顺序）
        let run = 0;
        for (let k = 1; k < 64; k++) {
          const n = ZIGZAG[k];
          const v = Math.round(coef[n] / q[n]);
          if (v === 0) {
            run++;
            continue;
          }
          while (run > 15) {
            bw.put(ac.code[0xf0], ac.size[0xf0]); // ZRL
            run -= 16;
          }
          const cat = category(v);
          const sym = (run << 4) | cat;
          bw.put(ac.code[sym], ac.size[sym]);
          bw.put(v >= 0 ? v : v + (1 << cat) - 1, cat);
          run = 0;
        }
        if (run > 0) bw.put(ac.code[0x00], ac.size[0x00]); // EOB
      }
    }
  }
  bw.flush();

  const dqt = (id, table) => Buffer.from([id, ...ZIGZAG.map((n) => table[n])]);
  const dht = (cls, id, bits, vals) => Buffer.from([(cls << 4) | id, ...bits, ...vals]);
  const sof = Buffer.alloc(15);
  sof[0] = 8;
  sof.writeUInt16BE(height, 1);
  sof.writeUInt16BE(width, 3);
  sof[5] = 3;
  sof.set([1, 0x11, 0, 2, 0x11, 1, 3, 0x11, 1], 6);

  return Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    segment(0xe0, Buffer.from([0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00])),
    segment(0xdb, dqt(0, qLum)),
    segment(0xdb, dqt(1, qChr)),
    segment(0xc0, sof),
    segment(0xc4, dht(0, 0, DC_LUM_BITS, DC_VALS)),
    segment(0xc4, dht(1, 0, AC_LUM_BITS, AC_LUM_VALS)),
    segment(0xc4, dht(0, 1, DC_CHR_BITS, DC_VALS)),
    segment(0xc4, dht(1, 1, AC_CHR_BITS, AC_CHR_VALS)),
    segment(0xda, Buffer.from([3, 1, 0x00, 2, 0x11, 3, 0x11, 0, 63, 0])),
    Buffer.from(bw.bytes),
    Buffer.from([0xff, 0xd9]),
  ]);
}
