// PNG 与 APNG 编码器（真彩 RGB 8bit）。
//
// APNG 是"动图矩阵"的一员：不认识 APNG 的解码器只会看到默认图像（IDAT），
// 认识的会播放动画帧。我们支持把"默认图像"和"动画帧"做成不同内容，
// 借此观察中转站/后端的图片预处理栈到底是哪一种。
import zlib from 'node:zlib';

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

let crcTable = null;
function crc32(buf) {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c >>> 0;
    }
  }
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const head = Buffer.alloc(4);
  head.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const tail = Buffer.alloc(4);
  tail.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([head, body, tail]);
}

function ihdr(width, height) {
  const b = Buffer.alloc(13);
  b.writeUInt32BE(width, 0);
  b.writeUInt32BE(height, 4);
  b[8] = 8; // bit depth
  b[9] = 2; // color type: truecolor RGB
  b[10] = 0; // compression
  b[11] = 0; // filter
  b[12] = 0; // interlace
  return b;
}

/** 每行前面加一个过滤器字节 0（None），再整体 deflate。 */
function compressedScanlines(canvas) {
  const { width, height, data } = canvas;
  const raw = Buffer.alloc((width * 3 + 1) * height);
  let o = 0;
  for (let y = 0; y < height; y++) {
    raw[o++] = 0;
    let i = y * width * 4;
    for (let x = 0; x < width; x++, i += 4) {
      raw[o++] = data[i];
      raw[o++] = data[i + 1];
      raw[o++] = data[i + 2];
    }
  }
  return zlib.deflateSync(raw, { level: 9 });
}

export function encodePNG(canvas) {
  return Buffer.concat([
    SIGNATURE,
    chunk('IHDR', ihdr(canvas.width, canvas.height)),
    chunk('IDAT', compressedScanlines(canvas)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function fcTL(seq, width, height, delayMs) {
  const b = Buffer.alloc(26);
  b.writeUInt32BE(seq, 0);
  b.writeUInt32BE(width, 4);
  b.writeUInt32BE(height, 8);
  b.writeUInt32BE(0, 12); // x offset
  b.writeUInt32BE(0, 16); // y offset
  b.writeUInt16BE(Math.max(1, Math.round(delayMs)), 20); // delay numerator
  b.writeUInt16BE(1000, 22); // delay denominator → 毫秒
  b[24] = 0; // dispose_op: none
  b[25] = 0; // blend_op: source
  return b;
}

/**
 * 编码 APNG。
 * @param {Canvas[]} frames 动画帧（尺寸必须一致）
 * @param {object} opts
 * @param {number} [opts.delayMs=700] 每帧时长
 * @param {number} [opts.loops=0] 0 = 无限循环
 * @param {Canvas} [opts.defaultImage] 若提供，则它作为"不属于动画的默认图像"：
 *   不支持 APNG 的解码器只看到它；支持的解码器只播放 frames。
 */
export function encodeAPNG(frames, { delayMs = 700, loops = 0, defaultImage = null } = {}) {
  if (!frames.length) throw new Error('encodeAPNG: 至少需要一帧');
  const { width, height } = frames[0];
  for (const f of frames) {
    if (f.width !== width || f.height !== height) throw new Error('encodeAPNG: 帧尺寸不一致');
  }
  if (defaultImage && (defaultImage.width !== width || defaultImage.height !== height)) {
    throw new Error('encodeAPNG: 默认图像尺寸不一致');
  }

  const parts = [SIGNATURE, chunk('IHDR', ihdr(width, height))];
  const actl = Buffer.alloc(8);
  actl.writeUInt32BE(frames.length, 0);
  actl.writeUInt32BE(loops, 4);
  parts.push(chunk('acTL', actl));

  let seq = 0;
  const fdAT = (canvas) => {
    const z = compressedScanlines(canvas);
    const b = Buffer.alloc(4 + z.length);
    b.writeUInt32BE(seq++, 0);
    z.copy(b, 4);
    return chunk('fdAT', b);
  };

  if (defaultImage) {
    // IDAT 前没有 fcTL → 默认图像不参与动画。
    parts.push(chunk('IDAT', compressedScanlines(defaultImage)));
    for (const f of frames) {
      parts.push(chunk('fcTL', fcTL(seq++, width, height, delayMs)));
      parts.push(fdAT(f));
    }
  } else {
    parts.push(chunk('fcTL', fcTL(seq++, width, height, delayMs)));
    parts.push(chunk('IDAT', compressedScanlines(frames[0])));
    for (let i = 1; i < frames.length; i++) {
      parts.push(chunk('fcTL', fcTL(seq++, width, height, delayMs)));
      parts.push(fdAT(frames[i]));
    }
  }
  parts.push(chunk('IEND', Buffer.alloc(0)));
  return Buffer.concat(parts);
}
