#!/usr/bin/env node
// 把上游的数字指纹库（chanshui 仓库里的 internal/fingerprint/bank.generated.json，
// 源自 Ikaleio/lm-detector ← ModelTrace）裁剪成本项目使用的精简版。
//
// 用法：node scripts/build-fingerprint-bank.mjs <bank.generated.json> [输出路径]
//
// 只保留归因算法真正用到的字段；浮点数保持原始精度（算法移植用参考答案逐位校验）。
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const [src, outArg] = process.argv.slice(2);
if (!src) {
  console.error('用法：node scripts/build-fingerprint-bank.mjs <bank.generated.json> [输出路径]');
  process.exit(2);
}
const out = outArg ?? path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'server', 'data', 'fingerprint-bank.json');
const rawBytes = readFileSync(src);
const raw = JSON.parse(rawBytes.toString('utf8'));
const n = raw.numeric;
if (!n?.robust?.hellinger || !n?.robust?.ordered_blocks) throw new Error('输入文件不是预期的指纹库结构');

const ids = n.models.map((m) => m.id);
if (JSON.stringify(ids) !== JSON.stringify(n.robust.model_order)) throw new Error('models 顺序与 robust.model_order 不一致');

const slim = {
  provenance: {
    note: '数字指纹基线，转换自 kiss-kedaya/chanshui 的 internal/fingerprint/bank.generated.json',
    upstream: raw.source ?? null,
    sourceSha256: createHash('sha256').update(rawBytes).digest('hex'),
    method: n.method ?? null,
    licenses: 'chanshui (MIT) · Ikaleio/lm-detector (MIT) · ModelTrace (MIT)。详见 THIRD_PARTY_NOTICES.md',
  },
  minimumValidNumbers: n.minimum_valid_numbers,
  calibration: Object.fromEntries(Object.entries(n.calibration).map(([k, v]) => [k, { beta: v.beta, cvAccuracy: v.cv_accuracy }])),
  models: n.models.map((m) => ({
    id: m.id,
    name: m.display_name,
    family: m.family,
    familyName: m.family_name,
    aliases: m.aliases ?? [],
    samples: m.response_count ?? null,
    counts: m.counts,
  })),
  hellinger: {
    mean: n.robust.hellinger.feature_mean,
    scale: n.robust.hellinger.feature_scale,
    nuisance: n.robust.hellinger.nuisance_basis,
    centroids: n.robust.hellinger.centroids,
  },
  ordered: {
    weight: n.robust.ordered_blocks.weight,
    mean: n.robust.ordered_blocks.feature_mean,
    scale: n.robust.ordered_blocks.feature_scale,
    nuisance: n.robust.ordered_blocks.nuisance_basis,
    centroids: n.robust.ordered_blocks.centroids,
    envCentroids: n.robust.ordered_blocks.environment_centroids,
  },
};
const text = JSON.stringify(slim);
writeFileSync(out, text);
console.log(`已写入 ${out}（${(text.length / 1024).toFixed(0)} KB，${slim.models.length} 个模型）`);
