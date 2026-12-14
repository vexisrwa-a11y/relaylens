// 极简 RGBA 画布：只实现探针出图需要的图元，全部带抗锯齿。
// 没有依赖 node-canvas / sharp —— 这些原生模块在很多部署环境装不上。
import { textToPolylines, measureText } from './font.mjs';

function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function distSqToSegment(px, py, ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  let t = len2 === 0 ? 0 : ((px - ax) * dx + (py - ay) * dy) / len2;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  const cx = ax + t * dx - px;
  const cy = ay + t * dy - py;
  return cx * cx + cy * cy;
}

export class Canvas {
  constructor(width, height, bg = [255, 255, 255]) {
    if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
      throw new Error(`Canvas: 非法尺寸 ${width}x${height}`);
    }
    this.width = width;
    this.height = height;
    this.data = new Uint8ClampedArray(width * height * 4);
    this.fill(bg);
  }

  clone() {
    const c = new Canvas(this.width, this.height);
    c.data.set(this.data);
    return c;
  }

  fill([r, g, b]) {
    const d = this.data;
    for (let i = 0; i < d.length; i += 4) {
      d[i] = r;
      d[i + 1] = g;
      d[i + 2] = b;
      d[i + 3] = 255;
    }
    return this;
  }

  /** 以不透明度 a（0..1）把颜色混到 (x, y) 上。越界静默忽略。 */
  blend(x, y, color, a) {
    if (a <= 0 || x < 0 || y < 0 || x >= this.width || y >= this.height) return;
    const d = this.data;
    const i = (y * this.width + x) * 4;
    if (a >= 1) {
      d[i] = color[0];
      d[i + 1] = color[1];
      d[i + 2] = color[2];
    } else {
      d[i] += (color[0] - d[i]) * a;
      d[i + 1] += (color[1] - d[i + 1]) * a;
      d[i + 2] += (color[2] - d[i + 2]) * a;
    }
  }

  getPixel(x, y) {
    const i = (y * this.width + x) * 4;
    return [this.data[i], this.data[i + 1], this.data[i + 2]];
  }

  /** 轴对齐实心矩形（坐标取整）。 */
  fillRect(x, y, w, h, color, alpha = 1) {
    const x0 = Math.max(0, Math.round(x));
    const y0 = Math.max(0, Math.round(y));
    const x1 = Math.min(this.width, Math.round(x + w));
    const y1 = Math.min(this.height, Math.round(y + h));
    for (let yy = y0; yy < y1; yy++) {
      for (let xx = x0; xx < x1; xx++) this.blend(xx, yy, color, alpha);
    }
    return this;
  }

  strokeRect(x, y, w, h, t, color) {
    this.fillRect(x, y, w, t, color);
    this.fillRect(x, y + h - t, w, t, color);
    this.fillRect(x, y, t, h, color);
    this.fillRect(x + w - t, y, t, h, color);
    return this;
  }

  fillCircle(cx, cy, r, color, alpha = 1) {
    const x0 = Math.max(0, Math.floor(cx - r - 1));
    const x1 = Math.min(this.width - 1, Math.ceil(cx + r + 1));
    const y0 = Math.max(0, Math.floor(cy - r - 1));
    const y1 = Math.min(this.height - 1, Math.ceil(cy + r + 1));
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const dx = x + 0.5 - cx;
        const dy = y + 0.5 - cy;
        const a = clamp01(r + 0.5 - Math.sqrt(dx * dx + dy * dy));
        if (a > 0) this.blend(x, y, color, a * alpha);
      }
    }
    return this;
  }

  /** 圆环（描边圆）。 */
  strokeCircle(cx, cy, r, thickness, color) {
    const half = thickness / 2;
    const x0 = Math.max(0, Math.floor(cx - r - half - 1));
    const x1 = Math.min(this.width - 1, Math.ceil(cx + r + half + 1));
    const y0 = Math.max(0, Math.floor(cy - r - half - 1));
    const y1 = Math.min(this.height - 1, Math.ceil(cy + r + half + 1));
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const dx = x + 0.5 - cx;
        const dy = y + 0.5 - cy;
        const d = Math.abs(Math.sqrt(dx * dx + dy * dy) - r);
        const a = clamp01(half + 0.5 - d);
        if (a > 0) this.blend(x, y, color, a);
      }
    }
    return this;
  }

  /**
   * 用圆头粗笔画一组折线。对每个像素取"到所有线段的最小距离"再算覆盖率，
   * 这样折线拐角处不会因为重复混色而变深。
   */
  strokePolylines(polylines, halfWidth, color) {
    const segs = [];
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const line of polylines) {
      for (const [px, py] of line) {
        if (px < minX) minX = px;
        if (px > maxX) maxX = px;
        if (py < minY) minY = py;
        if (py > maxY) maxY = py;
      }
      if (line.length === 1) segs.push([line[0][0], line[0][1], line[0][0], line[0][1]]);
      for (let i = 0; i < line.length - 1; i++) {
        segs.push([line[i][0], line[i][1], line[i + 1][0], line[i + 1][1]]);
      }
    }
    if (segs.length === 0) return this;
    const pad = halfWidth + 1;
    const x0 = Math.max(0, Math.floor(minX - pad));
    const x1 = Math.min(this.width - 1, Math.ceil(maxX + pad));
    const y0 = Math.max(0, Math.floor(minY - pad));
    const y1 = Math.min(this.height - 1, Math.ceil(maxY + pad));
    const limit = (halfWidth + 0.5) * (halfWidth + 0.5);
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const px = x + 0.5;
        const py = y + 0.5;
        let best = Infinity;
        for (let s = 0; s < segs.length; s++) {
          const g = segs[s];
          const d2 = distSqToSegment(px, py, g[0], g[1], g[2], g[3]);
          if (d2 < best) best = d2;
        }
        if (best < limit) {
          const a = halfWidth + 0.5 - Math.sqrt(best);
          this.blend(x, y, color, a > 1 ? 1 : a);
        }
      }
    }
    return this;
  }

  drawLine(x0, y0, x1, y1, thickness, color) {
    return this.strokePolylines([[[x0, y0], [x1, y1]]], thickness / 2, color);
  }

  /** 实心多边形，3×3 超采样抗锯齿（奇偶规则）。 */
  fillPolygon(points, color) {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const [px, py] of points) {
      if (px < minX) minX = px;
      if (px > maxX) maxX = px;
      if (py < minY) minY = py;
      if (py > maxY) maxY = py;
    }
    const x0 = Math.max(0, Math.floor(minX));
    const x1 = Math.min(this.width - 1, Math.ceil(maxX));
    const y0 = Math.max(0, Math.floor(minY));
    const y1 = Math.min(this.height - 1, Math.ceil(maxY));
    const n = points.length;
    const inside = (sx, sy) => {
      let hit = false;
      for (let i = 0, j = n - 1; i < n; j = i++) {
        const xi = points[i][0];
        const yi = points[i][1];
        const xj = points[j][0];
        const yj = points[j][1];
        if (yi > sy !== yj > sy && sx < ((xj - xi) * (sy - yi)) / (yj - yi) + xi) hit = !hit;
      }
      return hit;
    };
    const offs = [1 / 6, 0.5, 5 / 6];
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        let cnt = 0;
        for (const oy of offs) for (const ox of offs) if (inside(x + ox, y + oy)) cnt++;
        if (cnt) this.blend(x, y, color, cnt / 9);
      }
    }
    return this;
  }

  /**
   * 画文本。(x, y) 为左上角；size 为大写字母高度（像素）；
   * weight 为笔画半宽占单位格的比例（0.42 ≈ 中粗）。
   */
  drawText(text, x, y, { size = 32, color = [0, 0, 0], weight = 0.42 } = {}) {
    const unit = size / 6;
    const half = Math.max(0.35, weight * unit);
    const chars = String(text);
    for (let i = 0; i < chars.length; i++) {
      const glyphX = x + i * 5.7 * unit;
      const lines = textToPolylines(chars[i], glyphX, y, size);
      if (lines.length) this.strokePolylines(lines, half, color);
    }
    return this;
  }

  /** 以 (cx, cy) 为中心画文本。 */
  drawTextCentered(text, cx, cy, opts = {}) {
    const size = opts.size ?? 32;
    const w = measureText(text, size);
    return this.drawText(text, cx - w / 2, cy - size / 2, opts);
  }

  /** 加亮度噪声，让 JPEG/照片类测试图不那么"干净"。 */
  addNoise(amplitude, rng) {
    const d = this.data;
    for (let i = 0; i < d.length; i += 4) {
      const n = (rng.float() * 2 - 1) * amplitude;
      d[i] += n;
      d[i + 1] += n;
      d[i + 2] += n;
    }
    return this;
  }

  /** 整数倍盒式缩小，返回新画布。用于报告里的缩略图。 */
  downscale(factor) {
    const f = Math.max(1, Math.floor(factor));
    if (f === 1) return this.clone();
    const w = Math.max(1, Math.floor(this.width / f));
    const h = Math.max(1, Math.floor(this.height / f));
    const out = new Canvas(w, h);
    const src = this.data;
    const dst = out.data;
    const area = f * f;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        let r = 0;
        let g = 0;
        let b = 0;
        for (let yy = 0; yy < f; yy++) {
          let i = ((y * f + yy) * this.width + x * f) * 4;
          for (let xx = 0; xx < f; xx++, i += 4) {
            r += src[i];
            g += src[i + 1];
            b += src[i + 2];
          }
        }
        const o = (y * w + x) * 4;
        dst[o] = r / area;
        dst[o + 1] = g / area;
        dst[o + 2] = b / area;
        dst[o + 3] = 255;
      }
    }
    return out;
  }
}

export { measureText };
