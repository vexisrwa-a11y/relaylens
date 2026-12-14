// 从文件头解析图片的格式、尺寸与帧数。不解码像素。
// 用途：报告里展示测试图信息；模拟中转站据此计算图片 token、校验"坏图"。

function gifFrames(b) {
  let p = 13;
  if (b[10] & 0x80) p += 3 * (1 << ((b[10] & 7) + 1));
  let frames = 0;
  const skipSubBlocks = () => {
    while (p < b.length) {
      const n = b[p++];
      if (n === 0) return;
      p += n;
    }
  };
  while (p < b.length) {
    const tag = b[p++];
    if (tag === 0x3b) break;
    if (tag === 0x21) {
      p++;
      skipSubBlocks();
    } else if (tag === 0x2c) {
      frames++;
      const flags = b[p + 8];
      p += 9;
      if (flags & 0x80) p += 3 * (1 << ((flags & 7) + 1));
      p++;
      skipSubBlocks();
    } else {
      break;
    }
  }
  return frames;
}

/**
 * @param {Buffer} b
 * @returns {{format:string, width:number, height:number, frames:number, animated:boolean} | null}
 */
export function imageInfo(b) {
  if (!b || b.length < 12) return null;
  // PNG / APNG
  if (b.readUInt32BE(0) === 0x89504e47 && b.readUInt32BE(4) === 0x0d0a1a0a) {
    if (b.length < 33 || b.toString('latin1', 12, 16) !== 'IHDR') return null;
    const info = { format: 'png', width: b.readUInt32BE(16), height: b.readUInt32BE(20), frames: 1, animated: false };
    let p = 8;
    while (p + 12 <= b.length) {
      const len = b.readUInt32BE(p);
      const type = b.toString('latin1', p + 4, p + 8);
      if (type === 'acTL' && p + 16 <= b.length) {
        info.frames = b.readUInt32BE(p + 8);
        info.animated = info.frames > 1;
        info.format = 'apng';
      }
      if (type === 'IDAT' || type === 'IEND') break;
      p += 12 + len;
    }
    return info.width > 0 && info.height > 0 ? info : null;
  }
  // GIF
  const head = b.toString('latin1', 0, 6);
  if (head === 'GIF89a' || head === 'GIF87a') {
    const frames = gifFrames(b);
    if (frames === 0) return null;
    return { format: 'gif', width: b.readUInt16LE(6), height: b.readUInt16LE(8), frames, animated: frames > 1 };
  }
  // JPEG
  if (b[0] === 0xff && b[1] === 0xd8) {
    let p = 2;
    while (p + 9 < b.length) {
      if (b[p] !== 0xff) return null;
      const marker = b[p + 1];
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return { format: 'jpeg', width: b.readUInt16BE(p + 7), height: b.readUInt16BE(p + 5), frames: 1, animated: false };
      }
      p += 2 + b.readUInt16BE(p + 2);
    }
    return null;
  }
  // WebP
  if (b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') {
    const info = { format: 'webp', width: 0, height: 0, frames: 1, animated: false };
    let p = 12;
    let anmf = 0;
    while (p + 8 <= b.length) {
      const type = b.toString('latin1', p, p + 4);
      const len = b.readUInt32LE(p + 4);
      const d = p + 8;
      if (type === 'VP8X' && d + 10 <= b.length) {
        info.animated = Boolean(b[d] & 0x02);
        info.width = 1 + b.readUIntLE(d + 4, 3);
        info.height = 1 + b.readUIntLE(d + 7, 3);
      } else if (type === 'VP8L' && d + 5 <= b.length && !info.width) {
        const bits = b.readUInt32LE(d + 1);
        info.width = 1 + (bits & 0x3fff);
        info.height = 1 + ((bits >>> 14) & 0x3fff);
      } else if (type === 'VP8 ' && d + 10 <= b.length && !info.width) {
        info.width = b.readUInt16LE(d + 6) & 0x3fff;
        info.height = b.readUInt16LE(d + 8) & 0x3fff;
      } else if (type === 'ANMF') {
        anmf++;
      }
      p = d + len + (len & 1);
    }
    if (anmf) info.frames = anmf;
    info.animated = info.animated && anmf > 1;
    return info.width > 0 && info.height > 0 ? info : null;
  }
  if (b.toString('latin1', 0, 5) === '%PDF-') return { format: 'pdf', width: 0, height: 0, frames: 1, animated: false };
  return null;
}
