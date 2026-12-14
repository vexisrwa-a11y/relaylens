// 探针的运行上下文。每个探针拿到一个 Task：发请求、登记测试图、产出结论都通过它，
// 这样请求证据、token 消耗、反作弊要用的调用流水都能自动记下来。
import { createHash } from 'node:crypto';
import { traceOf } from '../upstream/client.mjs';
import { describeError } from '../upstream/errors.mjs';
import { encodePNG } from '../media/png.mjs';
import { encodeJPEG } from '../media/jpeg.mjs';
import { imageInfo } from '../media/inspect.mjs';

const MAX_TRACES = 14;
const MIME = { png: 'image/png', apng: 'image/png', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', pdf: 'application/pdf' };

/** 把失败的调用说成一句人话。 */
export function failureText(r) {
  if (!r) return '没有响应';
  if (r.netError) return `网络错误（${r.netError.kind}）：${r.netError.message}`;
  if (r.error) return describeError(r.error);
  return `HTTP ${r.status}`;
}

/** 这次失败是不是上游的临时状况（限流、5xx、网络抖动）—— 这类失败不能当作检测结论。 */
export function isTransient(r) {
  if (!r || r.ok) return false;
  if (r.netError) return true;
  return r.status === 408 || r.status === 425 || r.status === 429 || r.status >= 500 || r.status === 0;
}

export class Task {
  constructor({ def, client, family, rng, config, shared, role, media }) {
    this.def = def;
    this.client = client;
    this.family = family;
    this.traits = family.traits;
    this.rng = rng;
    this.config = config;
    this.shared = shared;
    this.role = role;
    this.media = media;
    this.requests = [];
    this.omitted = 0;
    this.images = [];
    this.tokens = { input: 0, output: 0 };
    this.requestCount = 0;
  }

  get protocol() {
    return this.client.protocol;
  }

  get isAnthropic() {
    return this.client.protocol === 'anthropic';
  }

  /** 发一次模型调用并记账。opts 透传给 UpstreamClient.call。 */
  async call(req, opts = {}) {
    const r = await this.client.call(req, opts);
    this.record(r, opts);
    return r;
  }

  /** count_tokens 等不走 call() 的请求也记一笔。 */
  countRequest(n = 1) {
    this.requestCount += n;
  }

  record(r, opts = {}) {
    this.requestCount += r.attempts ?? 1;
    const u = r.response?.usage;
    if (u) {
      this.tokens.input += u.promptTotal ?? 0;
      this.tokens.output += u.output ?? 0;
    }
    if (this.requests.length < MAX_TRACES) this.requests.push(traceOf(r));
    else this.omitted++;
    const text = r.response?.text ?? '';
    this.shared.calls.push({
      probe: this.def.id,
      label: r.label,
      protocol: r.protocol ?? this.client.protocol,
      // 故意发的非法请求（严格性、报错形态探针）：统计成功率时要排除
      intended: Boolean(opts.expectError),
      attempts: r.attempts ?? 1,
      retried: (r.retried ?? []).map((x) => x.reason),
      ok: r.ok,
      status: r.status,
      netError: r.netError?.kind ?? null,
      id: r.response?.id ?? null,
      model: r.response?.model ?? null,
      input: u?.promptTotal ?? null,
      output: u?.output ?? null,
      usagePresent: Boolean(u?.raw),
      ms: r.timing?.totalMs ?? null,
      ttfbMs: r.timing?.ttfbMs ?? null,
      stream: Boolean(r.stream?.sse),
      textLen: text.length,
      textHash: text ? createHash('sha1').update(text).digest('hex').slice(0, 16) : null,
      text: text.length > 1200 ? `${text.slice(0, 1200)}…` : text,
      errorShape: r.error?.shape ?? null,
      errorText: r.error ? `${r.error.type ?? ''} ${r.error.message ?? ''}`.slice(0, 600) : null,
      toolIds: (r.response?.toolCalls ?? []).map((c) => c.id).filter(Boolean),
      validateIssues: r.validateIssues ?? [],
    });
  }

  /**
   * 登记一张测试图：返回可以直接放进消息的内容块，同时把图存进报告的媒体库。
   * @param {Buffer} bytes 实际发给网关的文件
   * @param {object} o
   * @param {string} o.label 报告里显示的标题
   * @param {import('../media/canvas.mjs').Canvas} [o.canvas] 原始画布（文件很大时用它生成预览图）
   * @param {Buffer} [o.preview] 自带的预览文件（如动态 WebP 用等价的 GIF 做预览）
   * @param {string} [o.truth] 标准答案（展示用）
   */
  image(bytes, { label, canvas = null, preview = null, truth = null, mime = null } = {}) {
    const info = imageInfo(bytes);
    const realMime = mime ?? MIME[info?.format] ?? 'application/octet-stream';
    const key = `${this.role === 'control' ? 'c:' : ''}${this.def.id}#${this.images.length + 1}`;
    if (this.role === 'target') {
      let shown = preview ?? bytes;
      let shownMime = preview ? MIME[imageInfo(preview)?.format] ?? realMime : realMime;
      let scaled = false;
      if (!preview && bytes.length > 90_000 && canvas) {
        const factor = Math.max(1, Math.ceil(Math.max(canvas.width, canvas.height) / 760));
        const small = canvas.downscale(factor);
        const png = encodePNG(small);
        const jpg = encodeJPEG(small, 78);
        shown = png.length <= jpg.length ? png : jpg;
        shownMime = shown === png ? 'image/png' : 'image/jpeg';
        scaled = factor > 1 || shown !== bytes;
      }
      this.media[key] = {
        label,
        mime: shownMime,
        data: shown.toString('base64'),
        sentMime: realMime,
        sentBytes: bytes.length,
        width: info?.width ?? null,
        height: info?.height ?? null,
        frames: info?.frames ?? 1,
        animated: Boolean(info?.animated),
        format: info?.format ?? null,
        preview: scaled || Boolean(preview),
        truth,
      };
      this.images.push(key);
    }
    return { type: 'image', mime: realMime, data: bytes.toString('base64') };
  }

  /**
   * 登记一幅模型画出来的 SVG（已清洗）。目标站和对照组的都留下来，报告里并排展示。
   * @returns {string} 媒体库里的键
   */
  artwork(svg, { label }) {
    const key = `${this.role === 'control' ? 'c:' : ''}${this.def.id}#art`;
    this.media[key] = { kind: 'artwork', label, mime: 'image/svg+xml', data: Buffer.from(svg, 'utf8').toString('base64'), sentBytes: Buffer.byteLength(svg) };
    return key;
  }

  // ── 结论 ────────────────────────────────────────────────────────────────────

  outcome(status, summary, extra = {}) {
    return { status, summary, ...extra };
  }

  pass(summary, extra) {
    return this.outcome('pass', summary, extra);
  }

  warn(summary, extra) {
    return this.outcome('warn', summary, extra);
  }

  fail(summary, extra) {
    return this.outcome('fail', summary, extra);
  }

  info(summary, extra) {
    return this.outcome('info', summary, extra);
  }

  skip(summary, extra) {
    return this.outcome('skip', summary, extra);
  }

  error(summary, extra) {
    return this.outcome('error', summary, extra);
  }

  /** 调用失败时的统一出口：临时故障记"未完成"（降低覆盖率、不扣分）。 */
  upstreamError(r, what = '请求') {
    return this.error(`${what}失败：${failureText(r)}`, { transient: isTransient(r) });
  }
}
