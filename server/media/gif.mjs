// GIF89a 编码器（静态 + 动画）。
//
// 动图帧感知是本站的重点探针：每一帧画不同的验证码，
// 看模型到底"看到了哪几帧"。所以这里必须产出标准、解码器无歧义的动画 GIF：
// 全局调色板、每帧整幅重绘、NETSCAPE2.0 循环扩展。

/** 6×6×6 色立方（216 色）作为全局调色板，剩余表项补黑。 */
function buildPalette() {
  const pal = Buffer.alloc(256 * 3);
  for (let r = 0; r < 6; r++) {
    for (let g = 0; g < 6; g++) {
      for (let b = 0; b < 6; b++) {
        const i = (r * 36 + g * 6 + b) * 3;
        pal[i] = r * 51;
        pal[i + 1] = g * 51;
        pal[i + 2] = b * 51;
      }
    }
  }
  return pal;
}

function quantize(canvas) {
  const { width, height, data } = canvas;
  const out = new Uint8Array(width * height);
  for (let p = 0, i = 0; p < out.length; p++, i += 4) {
    const r = Math.round(data[i] / 51);
    const g = Math.round(data[i + 1] / 51);
    const b = Math.round(data[i + 2] / 51);
    out[p] = r * 36 + g * 6 + b;
  }
  return out;
}

/**
 * GIF 变长码 LZW。码长递增的时机是经典坑：
 * 必须在"即将创建的表项编号 ≥ 2^当前码长"时先加宽，再登记表项。
 */
function lzwEncode(indices, minCodeSize) {
  const clearCode = 1 << minCodeSize;
  const eoiCode = clearCode + 1;
  let codeSize = minCodeSize + 1;
  let nextCode = eoiCode + 1;
  let table = new Map();

  const bytes = [];
  let cur = 0;
  let curBits = 0;
  const emit = (code) => {
    cur |= code << curBits;
    curBits += codeSize;
    while (curBits >= 8) {
      bytes.push(cur & 0xff);
      cur >>>= 8;
      curBits -= 8;
    }
  };

  emit(clearCode);
  let prefix = indices[0];
  for (let i = 1; i < indices.length; i++) {
    const k = indices[i];
    const key = (prefix << 8) | k;
    const found = table.get(key);
    if (found !== undefined) {
      prefix = found;
      continue;
    }
    emit(prefix);
    if (nextCode === 4096) {
      emit(clearCode);
      nextCode = eoiCode + 1;
      codeSize = minCodeSize + 1;
      table = new Map();
    } else {
      if (nextCode >= 1 << codeSize) codeSize++;
      table.set(key, nextCode++);
    }
    prefix = k;
  }
  emit(prefix);
  emit(eoiCode);
  if (curBits > 0) bytes.push(cur & 0xff);
  return bytes;
}

/** 把数据切成 ≤255 字节的子块，以 0 长度块结尾。 */
function subBlocks(bytes) {
  const parts = [];
  for (let i = 0; i < bytes.length; i += 255) {
    const slice = bytes.slice(i, i + 255);
    parts.push(Buffer.from([slice.length]), Buffer.from(slice));
  }
  parts.push(Buffer.from([0]));
  return Buffer.concat(parts);
}

function u16(v) {
  const b = Buffer.alloc(2);
  b.writeUInt16LE(v, 0);
  return b;
}

/**
 * @param {Canvas[]} frames 1 帧 = 静态 GIF；多帧 = 动画
 * @param {object} opts
 * @param {number} [opts.delayMs=700] 每帧时长（GIF 精度为 10ms）
 * @param {number} [opts.loops=0] 0 = 无限循环
 */
export function encodeGIF(frames, { delayMs = 700, loops = 0 } = {}) {
  if (!frames.length) throw new Error('encodeGIF: 至少需要一帧');
  const { width, height } = frames[0];
  for (const f of frames) {
    if (f.width !== width || f.height !== height) throw new Error('encodeGIF: 帧尺寸不一致');
  }
  if (width > 65535 || height > 65535) throw new Error('encodeGIF: 尺寸超限');

  const parts = [];
  parts.push(Buffer.from('GIF89a', 'latin1'));
  // Logical Screen Descriptor：有全局调色板、8bit 色深、256 项
  parts.push(u16(width), u16(height), Buffer.from([0xf7, 0x00, 0x00]));
  parts.push(buildPalette());

  const animated = frames.length > 1;
  if (animated) {
    parts.push(Buffer.from([0x21, 0xff, 0x0b]));
    parts.push(Buffer.from('NETSCAPE2.0', 'latin1'));
    parts.push(Buffer.from([0x03, 0x01]), u16(loops), Buffer.from([0x00]));
  }

  const delayCs = Math.max(2, Math.round(delayMs / 10));
  for (const frame of frames) {
    if (animated) {
      // Graphic Control Extension：disposal=1（保留），无透明色
      parts.push(Buffer.from([0x21, 0xf9, 0x04, 0x04]), u16(delayCs), Buffer.from([0x00, 0x00]));
    }
    // Image Descriptor：整幅、无局部调色板、非隔行
    parts.push(Buffer.from([0x2c]), u16(0), u16(0), u16(width), u16(height), Buffer.from([0x00]));
    const minCodeSize = 8;
    parts.push(Buffer.from([minCodeSize]));
    parts.push(subBlocks(lzwEncode(quantize(frame), minCodeSize)));
  }
  parts.push(Buffer.from([0x3b]));
  return Buffer.concat(parts);
}
