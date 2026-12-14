// 绘图对比的示例画作：由内置的"画师"（mock/artist.mjs）现画一组，首页和绘图页拿来展示"两边的画并排是什么样"。
// 它们是本站自己的代码生成的示意图，不是任何真实模型或真实中转站的输出 —— 页面上一律标注"示例"。
import { createHash } from 'node:crypto';
import { drawScene } from '../mock/artist.mjs';
import { seeded } from '../mock/artist-scenes.mjs';
import { inspectSvg, detailIndex } from './lib/svg.mjs';
import { subjectZh } from './lib/draw-subjects.mjs';

const SUBJECT = { animal: 'cat', vehicle: 'unicycle', scene: 'beach' };
const KINDS = [
  { kind: 'motion', title: '循环动画', code: 'K7M2QX' },
  { kind: 'static', title: '静态插画', code: 'R4T8WD' },
];

function measure(svg) {
  const m = inspectSvg(svg).metrics;
  return { detail: detailIndex(m), shapes: m.shapes, pathCommands: m.pathCommands, colors: m.colors, gradients: m.gradients, animations: m.animations };
}

/** @returns {{files: Map<string, {body: Buffer, etag: string}>, meta: {subject: string, pairs: object[]}}} */
export function buildDrawSamples() {
  const files = new Map();
  const pairs = KINDS.map(({ kind, title, code }) => {
    const metrics = {};
    for (const [side, quality] of [['official', 'rich'], ['relay', 'poor']]) {
      // 固定随机数：每次启动画出来的示例完全一样，页面内容和图片的缓存键才稳定
      const svg = drawScene({ ...SUBJECT, code, motion: kind === 'motion', quality, random: seeded(`sample:${kind}:${side}`) });
      const body = Buffer.from(svg, 'utf8');
      files.set(`${side}-${kind}.svg`, { body, etag: `"${createHash('sha1').update(body).digest('base64url').slice(0, 16)}"` });
      metrics[side] = measure(svg);
    }
    return { kind, title, code, official: `api/samples/draw/official-${kind}.svg`, relay: `api/samples/draw/relay-${kind}.svg`, metrics };
  });
  return { files, meta: { subject: subjectZh(SUBJECT), pairs } };
}
