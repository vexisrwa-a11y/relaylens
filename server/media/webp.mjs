// WebP 无损（VP8L）编码器：静态 + 动画。
//
// 完整的 VP8L 压缩器很复杂，这里走一条"合法但朴素"的路线：
//   1. 把图量化成 ≤256 色调色板，使用 color-indexing transform；
//      ≤16 色时按规范把多个像素打包进一个字节（4bit/像素，≤4 色 2bit，≤2 色 1bit）。
//   2. 绿色通道用"256 个符号码长全为 8"的等长前缀码（合法的满树），
//      红/蓝/alpha/距离通道各只有一个符号，用 simple code，每像素 0 bit。
// 产物是标准 WebP，libwebp/浏览器/Pillow 都能解；代价只是压缩率一般。
// 探针用的图都是少色的文字/图形，体积完全可接受。

class BitWriter {
  constructor() {
    this.bytes = [];
    this.cur = 0;
    this.n = 0;
  }

  /** LSB-first 写入 nbits（≤24）位。 */
  put(value, nbits) {
    this.cur |= value << this.n;
    this.n += nbits;
    while (this.n >= 8) {
      this.bytes.push(this.cur & 0xff);
      this.cur >>>= 8;
      this.n -= 8;
    }
  }

  finish() {
    if (this.n > 0) {
      this.bytes.push(this.cur & 0xff);
      this.cur = 0;
      this.n = 0;
    }
    return Buffer.from(this.bytes);
  }
}

const REV8 = new Uint8Array(256);
for (let i = 0; i < 256; i++) {
  let r = 0;
  for (let b = 0; b < 8; b++) if (i & (1 << b)) r |= 1 << (7 - b);
  REV8[i] = r;
}

/** simple code：只有一个符号，读它不消耗任何 bit。 */
function writeSingleSymbolCode(bw, symbol) {
  bw.put(1, 1); // is_simple
  bw.put(0, 1); // num_symbols - 1
  if (symbol < 2) {
    bw.put(0, 1); // 首符号用 1 bit
    bw.put(symbol, 1);
  } else {
    bw.put(1, 1); // 首符号用 8 bit
    bw.put(symbol, 8);
  }
}

/**
 * normal code：符号 0..255 码长全为 8，其余符号码长为 0。
 * 码长本身用"码长码"传输：我们只让码长码里的符号"8"有非零长度，
 * 于是它成了单符号码，传输 256 个"8"一个 bit 都不用花。
 */
function writeFlat8Code(bw, alphabetSize) {
  bw.put(0, 1); // is_simple = 0
  // kCodeLengthCodeOrder = [17,18,0,1,2,3,4,5,16,6,7,8,...]，符号 8 位于下标 11
  bw.put(12 - 4, 4);
  for (let i = 0; i < 12; i++) bw.put(i === 11 ? 1 : 0, 3);
  if (alphabetSize > 256) {
    bw.put(1, 1); // use_max_symbol
    bw.put(3, 3); // length_nbits = 2 + 2*3 = 8
    bw.put(256 - 2, 8); // max_symbol = 256 → 只读 256 个码长，其余默认为 0
  } else {
    bw.put(0, 1);
  }
}

function writeFlat8Symbol(bw, symbol) {
  bw.put(REV8[symbol], 8); // 规范码 = 符号值，按 MSB 先行写入 LSB-first 位流
}

/** 量化到 6×6×6 色立方并收集实际用到的颜色。 */
function paletteize(canvas) {
  const { width, height, data } = canvas;
  const cubeToIndex = new Int16Array(216).fill(-1);
  const palette = [];
  const indices = new Uint8Array(width * height);
  for (let p = 0, i = 0; p < indices.length; p++, i += 4) {
    const r = Math.round(data[i] / 51);
    const g = Math.round(data[i + 1] / 51);
    const b = Math.round(data[i + 2] / 51);
    const cube = r * 36 + g * 6 + b;
    let idx = cubeToIndex[cube];
    if (idx < 0) {
      idx = palette.length;
      cubeToIndex[cube] = idx;
      palette.push([r * 51, g * 51, b * 51]);
    }
    indices[p] = idx;
  }
  return { palette, indices };
}

/** 编码一帧为裸 VP8L 位流（不含 RIFF 外壳）。 */
function encodeVP8L(canvas) {
  const { width, height } = canvas;
  if (width > 16384 || height > 16384) throw new Error('encodeWebP: 尺寸超限');
  const { palette, indices } = paletteize(canvas);
  const n = palette.length;

  const bw = new BitWriter();
  bw.put(0x2f, 8); // 签名
  bw.put(width - 1, 14);
  bw.put(height - 1, 14);
  bw.put(0, 1); // alpha_is_used
  bw.put(0, 3); // version

  // ── color indexing transform ──
  bw.put(1, 1); // 有变换
  bw.put(3, 2); // COLOR_INDEXING_TRANSFORM
  bw.put(n - 1, 8);
  // 调色板作为 n×1 的子图（非 level0：没有 meta-prefix 位）
  bw.put(0, 1); // 无 color cache
  writeFlat8Code(bw, 280); // green
  writeFlat8Code(bw, 256); // red
  writeFlat8Code(bw, 256); // blue
  writeFlat8Code(bw, 256); // alpha
  writeSingleSymbolCode(bw, 0); // distance（不会用到）
  let prev = [0, 0, 0, 0]; // r,g,b,a
  for (const [r, g, b] of palette) {
    const cur = [r, g, b, 255];
    // 调色板按"与前一项的差"存储；每像素符号顺序：green, red, blue, alpha
    writeFlat8Symbol(bw, (cur[1] - prev[1]) & 0xff);
    writeFlat8Symbol(bw, (cur[0] - prev[0]) & 0xff);
    writeFlat8Symbol(bw, (cur[2] - prev[2]) & 0xff);
    writeFlat8Symbol(bw, (cur[3] - prev[3]) & 0xff);
    prev = cur;
  }
  bw.put(0, 1); // 没有更多变换

  // ── 主图（level0）──
  bw.put(0, 1); // 无 color cache
  bw.put(0, 1); // 无 meta prefix codes
  writeFlat8Code(bw, 280); // green：打包后的调色板下标
  writeSingleSymbolCode(bw, 0); // red
  writeSingleSymbolCode(bw, 0); // blue
  writeSingleSymbolCode(bw, 255); // alpha
  writeSingleSymbolCode(bw, 0); // distance

  // 像素打包：≤2 色 8 像素/字节，≤4 色 4 像素/字节，≤16 色 2 像素/字节，否则 1 像素/字节
  const widthBits = n <= 2 ? 3 : n <= 4 ? 2 : n <= 16 ? 1 : 0;
  const perByte = 1 << widthBits;
  const bitsPerPixel = 8 >> widthBits;
  const packedWidth = Math.ceil(width / perByte);
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let px = 0; px < packedWidth; px++) {
      let packed = 0;
      for (let k = 0; k < perByte; k++) {
        const x = px * perByte + k;
        if (x < width) packed |= indices[row + x] << (k * bitsPerPixel); // 最左像素在最低位
      }
      writeFlat8Symbol(bw, packed);
    }
  }
  return bw.finish();
}

function riffChunk(fourcc, payload) {
  const head = Buffer.alloc(8);
  head.write(fourcc, 0, 'latin1');
  head.writeUInt32LE(payload.length, 4);
  return payload.length % 2 ? Buffer.concat([head, payload, Buffer.from([0])]) : Buffer.concat([head, payload]);
}

function riffFile(chunks) {
  const body = Buffer.concat([Buffer.from('WEBP', 'latin1'), ...chunks]);
  const head = Buffer.alloc(8);
  head.write('RIFF', 0, 'latin1');
  head.writeUInt32LE(body.length, 4);
  return Buffer.concat([head, body]);
}

function u24(v) {
  return Buffer.from([v & 0xff, (v >> 8) & 0xff, (v >> 16) & 0xff]);
}

/** 静态无损 WebP。 */
export function encodeWebP(canvas) {
  return riffFile([riffChunk('VP8L', encodeVP8L(canvas))]);
}

/**
 * 动画 WebP（每帧整幅、无混合）。
 * @param {Canvas[]} frames
 * @param {object} opts
 * @param {number} [opts.delayMs=700]
 * @param {number} [opts.loops=0] 0 = 无限循环
 */
export function encodeAnimatedWebP(frames, { delayMs = 700, loops = 0 } = {}) {
  if (!frames.length) throw new Error('encodeAnimatedWebP: 至少需要一帧');
  const { width, height } = frames[0];
  for (const f of frames) {
    if (f.width !== width || f.height !== height) throw new Error('encodeAnimatedWebP: 帧尺寸不一致');
  }
  const vp8x = Buffer.concat([Buffer.from([0x02, 0, 0, 0]), u24(width - 1), u24(height - 1)]); // 0x02 = 动画标志
  const anim = Buffer.alloc(6);
  anim.writeUInt32LE(0xffffffff, 0); // 背景色
  anim.writeUInt16LE(loops, 4);
  const chunks = [riffChunk('VP8X', vp8x), riffChunk('ANIM', anim)];
  for (const frame of frames) {
    const header = Buffer.concat([
      u24(0), // x / 2
      u24(0), // y / 2
      u24(width - 1),
      u24(height - 1),
      u24(Math.max(1, Math.round(delayMs))),
      Buffer.from([0x02]), // 不混合、不清除
    ]);
    chunks.push(riffChunk('ANMF', Buffer.concat([header, riffChunk('VP8L', encodeVP8L(frame))])));
  }
  return riffFile(chunks);
}
