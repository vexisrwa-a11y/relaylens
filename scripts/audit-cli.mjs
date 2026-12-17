#!/usr/bin/env node
// 命令行检测：不启动网页服务，直接对一个网关跑一遍检测并打印结果。
//
//   RELAY_KEY=sk-xxx node scripts/audit-cli.mjs --url https://relay.example/v1 --model claude-opus-5-5 [选项]
//
//   --suite quick|standard|deep     套餐（默认 standard）
//   --suite draw                    绘图对比：让模型画一幅插画和一段循环动画；配合 --control-url 与官方的同题画作比较
//   --art DIR                       绘图对比时把两边的画作（SVG）写到这个目录
//   --protocol auto|anthropic|openai-chat|openai-responses|gemini
//   --groups identity,vision,…      只跑部分维度
//   --control-url URL               官方对照组地址（密钥读 CONTROL_KEY 环境变量）
//   --json FILE                     把完整报告写到文件
//   --verbose                       打印每一项的结论
//   --mock PERSONA                  对内置的模拟中转站检测（不需要地址和密钥；角色名见 mock/mock-relay.mjs）
//
// 密钥只从环境变量读取，不接受命令行参数（避免留在 shell 历史和进程列表里）。
import { writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { runAudit } from '../server/engine/runner.mjs';
import { STATUS_LABEL } from '../server/engine/defs.mjs';

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const key = a.slice(2);
    const next = argv[i + 1];
    if (next == null || next.startsWith('--')) out[key] = true;
    else {
      out[key] = next;
      i++;
    }
  }
  return out;
}

const ICON = { pass: '✓', warn: '!', fail: '✗', info: 'i', skip: '-', error: '?' };

export function printReport(report, { verbose = false } = {}) {
  const lines = [];
  const s = report.score;
  lines.push(`目标  ${report.target.host}  ${report.target.model}  ${report.target.protocolLabel ?? '（未确定协议）'}`);
  lines.push(`结论  ${report.verdict.label} —— ${report.verdict.headline}`);
  if (report.suite === 'draw') {
    // 绘图对比不谈总分：每幅画一行，给出相对官方的比例
    lines.push('');
    for (const p of report.probes) {
      const theirs = p.control?.metrics?.detail;
      const versus = p.ratio != null ? `相对官方 ${Math.round(p.ratio * 100)}%（精细度 ${p.metrics?.detail ?? '—'} 分对 ${theirs ?? '—'} 分）` : p.metrics ? `精细度 ${p.metrics.detail} 分（没有官方对照）` : '';
      lines.push(`  ${ICON[p.status]} ${p.title}  ${STATUS_LABEL[p.status]}  ${versus}`);
      lines.push(`      ${p.subject ? `题目：${p.subject}（校验码 ${p.code}）。` : ''}${p.summary}`);
    }
    for (const x of (report.signals ?? []).filter((x) => !x.fromProbe)) lines.push('', `  [确凿] ${x.title}：${x.detail}`);
    lines.push('', `请求 ${report.usage.requests} 次，输入 ${report.usage.inputTokens} token，输出 ${report.usage.outputTokens} token，用时 ${(report.durationMs / 1000).toFixed(1)} 秒`);
    return lines.join('\n');
  }
  lines.push(`得分  ${s.total ?? '—'} (${s.grade})   覆盖率 ${s.coverage}%${s.capped ? `   ${s.capped.reason}` : ''}`);
  if (report.channel) lines.push(`渠道  ${report.channel.label}${report.channel.confidenceLabel && report.channel.confidence !== 'none' ? `（把握：${report.channel.confidenceLabel}）` : ''}`);
  lines.push('');
  for (const d of report.dimensions) {
    const c = d.counts;
    lines.push(`  ${d.title.padEnd(8, '　')} ${String(d.score ?? '—').padStart(3)}   通过 ${c.pass} 存疑 ${c.warn} 未通过 ${c.fail} 仅记录 ${c.info} 不适用 ${c.skip} 未完成 ${c.error}`);
  }
  if (report.findings.length) {
    lines.push('');
    lines.push('主要发现：');
    for (const f of report.findings) lines.push(`  [${f.critical ? '确凿' : f.tone === 'bad' ? '异常' : f.tone === 'warn' ? '疑点' : '说明'}] ${f.text}`);
  }
  if (verbose) {
    lines.push('');
    for (const p of report.probes) lines.push(`  ${ICON[p.status]} ${p.id.padEnd(24)} ${STATUS_LABEL[p.status]}${p.excused ? '（对照组豁免）' : ''}  ${p.summary}`);
  }
  lines.push('');
  lines.push(`请求 ${report.usage.requests} 次，输入 ${report.usage.inputTokens} token，输出 ${report.usage.outputTokens} token，用时 ${(report.durationMs / 1000).toFixed(1)} 秒`);
  return lines.join('\n');
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  let mock = null;
  const config = {
    baseUrl: args.url,
    apiKey: process.env.RELAY_KEY,
    model: args.model,
    protocol: args.protocol ?? 'auto',
    suite: args.suite ?? 'standard',
    groups: args.groups ? String(args.groups).split(',') : null,
    seed: args.seed != null ? Number(args.seed) : undefined,
    allowPrivate: Boolean(args['allow-private']),
  };
  if (args.mock) {
    const { startMockRelay } = await import('../mock/mock-relay.mjs');
    mock = await startMockRelay();
    Object.assign(config, { baseUrl: mock.url(String(args.mock)), apiKey: 'mock-key', model: args.model ?? 'claude-opus-5-5', allowPrivate: true, oracle: true });
    if (args.control) config.control = { baseUrl: mock.url('honest'), apiKey: 'mock-key' };
  }
  if (args['control-url']) config.control = { baseUrl: args['control-url'], apiKey: process.env.CONTROL_KEY, model: args['control-model'] };
  if (!config.baseUrl || !config.apiKey || !config.model) {
    console.error('用法：RELAY_KEY=密钥 node scripts/audit-cli.mjs --url 接口地址 --model 模型名 [--suite quick|standard|deep|draw] [--verbose] [--json 文件]\n      node scripts/audit-cli.mjs --mock honest --verbose\n      node scripts/audit-cli.mjs --mock downgrade --suite draw --control --art ./画作');
    process.exit(2);
  }
  const report = await runAudit(config, {
    onEvent: (e) => {
      if (!process.stderr.isTTY) return;
      if (e.type === 'stage') process.stderr.write(`\n» ${e.text}\n`);
      else if (e.type === 'probe' && e.state === 'done' && e.role === 'target') process.stderr.write(`  ${ICON[e.status]} ${e.id}\n`);
    },
  });
  if (args.json) writeFileSync(String(args.json), JSON.stringify(report, null, 1));
  if (args.art && report.suite === 'draw') {
    const dir = String(args.art);
    mkdirSync(dir, { recursive: true });
    for (const [key, m] of Object.entries(report.media ?? {})) {
      if (m.kind !== 'artwork') continue;
      const name = `${key.replace(/^c:/, '').replace(/#art$/, '').replace(/[^\w.-]/g, '_')}-${key.startsWith('c:') ? 'official' : 'relay'}.svg`;
      writeFileSync(path.join(dir, name), Buffer.from(m.data, 'base64'));
      process.stderr.write(`画作已写入 ${path.join(dir, name)}\n`);
    }
  }
  console.log(printReport(report, { verbose: Boolean(args.verbose) }));
  if (mock) await mock.close();
  process.exit(report.status === 'done' ? 0 : 1);
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('audit-cli.mjs')) await main();
