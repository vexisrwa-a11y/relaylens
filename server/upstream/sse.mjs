// 增量 SSE 解析器。除了解析事件本身，还记录每个事件的到达时刻 ——
// "假流式"（网关把完整回答攒好再一次性吐出来）正是靠到达时间分布识别的。

export class SSEParser {
  constructor() {
    this.buffer = '';
    this.decoder = new TextDecoder('utf-8');
    this.events = [];
    this.malformed = 0; // 既不是合法字段也不是注释的行数
    this.comments = 0; // ": ping" 之类的注释行
    this._event = null;
    this._data = [];
    this._id = null;
    this._hasField = false;
  }

  /**
   * 喂入一块数据。
   * @param {Buffer|Uint8Array} chunk
   * @param {number} tMs 该数据块到达的时刻（相对请求开始，毫秒）
   * @returns {Array} 本次新解析出的事件
   */
  feed(chunk, tMs) {
    this.buffer += this.decoder.decode(chunk, { stream: true });
    return this._drain(tMs, false);
  }

  /** 流结束时调用，处理末尾没有空行收尾的残留事件。 */
  end(tMs) {
    this.buffer += this.decoder.decode();
    return this._drain(tMs, true);
  }

  _drain(tMs, final) {
    const fresh = [];
    for (;;) {
      const m = /\r\n|\n|\r/.exec(this.buffer);
      if (!m) break;
      // 单独的 \r 落在缓冲区末尾时，可能是 \r\n 被拆成了两块，等下一块再判断
      if (m[0] === '\r' && m.index === this.buffer.length - 1 && !final) break;
      const line = this.buffer.slice(0, m.index);
      this.buffer = this.buffer.slice(m.index + m[0].length);
      const ev = this._line(line, tMs);
      if (ev) fresh.push(ev);
    }
    if (final) {
      if (this.buffer.length) {
        const ev = this._line(this.buffer, tMs);
        this.buffer = '';
        if (ev) fresh.push(ev);
      }
      const ev = this._dispatch(tMs);
      if (ev) fresh.push(ev);
    }
    return fresh;
  }

  _line(line, tMs) {
    if (line === '') return this._dispatch(tMs);
    if (line.startsWith(':')) {
      this.comments++;
      return null;
    }
    const colon = line.indexOf(':');
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? '' : line.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    switch (field) {
      case 'event':
        this._event = value;
        this._hasField = true;
        break;
      case 'data':
        this._data.push(value);
        this._hasField = true;
        break;
      case 'id':
        this._id = value;
        this._hasField = true;
        break;
      case 'retry':
        this._hasField = true;
        break;
      default:
        this.malformed++;
    }
    return null;
  }

  _dispatch(tMs) {
    if (!this._hasField) return null;
    const data = this._data.join('\n');
    const ev = { t: Math.round(tMs * 10) / 10, event: this._event, data, id: this._id, json: undefined, parseError: false };
    if (data && data !== '[DONE]') {
      try {
        ev.json = JSON.parse(data);
      } catch {
        ev.parseError = true;
      }
    }
    this._event = null;
    this._data = [];
    this._id = null;
    this._hasField = false;
    this.events.push(ev);
    return ev;
  }
}

/**
 * 对一串"内容增量"的到达时刻做统计，用来判断是不是真流式。
 * @param {number[]} times 每个内容增量事件的到达时刻（毫秒，升序）
 * @param {number[]} sizes 每个增量的字符数
 * @param {number} totalMs 整个请求耗时
 */
export function streamTimingStats(times, sizes, totalMs) {
  const n = times.length;
  if (n === 0) return { chunks: 0 };
  const first = times[0];
  const last = times[n - 1];
  const span = last - first;
  const gaps = [];
  for (let i = 1; i < n; i++) gaps.push(times[i] - times[i - 1]);
  const mean = gaps.length ? gaps.reduce((a, b) => a + b, 0) / gaps.length : 0;
  const variance = gaps.length ? gaps.reduce((a, b) => a + (b - mean) ** 2, 0) / gaps.length : 0;
  const sorted = gaps.slice().sort((a, b) => a - b);
  const pct = (p) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] : 0);
  // "同一批到达"：与前一个增量间隔 < 2ms，说明它们在同一个 TCP 包/同一次 flush 里
  const burst = gaps.filter((g) => g < 2).length;
  const chars = sizes.reduce((a, b) => a + b, 0);
  const sizeMean = chars / n;
  const sizeVar = sizes.reduce((a, b) => a + (b - sizeMean) ** 2, 0) / n;
  return {
    chunks: n,
    chars,
    firstMs: Math.round(first),
    lastMs: Math.round(last),
    spanMs: Math.round(span),
    totalMs: Math.round(totalMs),
    // 首个增量出现在整个请求时长的什么位置：真流式通常很靠前；攒完再吐的假流式接近 1
    firstRatio: totalMs > 0 ? first / totalMs : null,
    // 所有增量占据了多长的时间跨度：假流式时接近 0
    spanRatio: totalMs > 0 ? span / totalMs : null,
    gapMeanMs: Math.round(mean * 10) / 10,
    gapP50Ms: Math.round(pct(0.5) * 10) / 10,
    gapP95Ms: Math.round(pct(0.95) * 10) / 10,
    gapMaxMs: Math.round((sorted[sorted.length - 1] ?? 0) * 10) / 10,
    gapCv: mean > 0 ? Math.sqrt(variance) / mean : null,
    burstRatio: gaps.length ? burst / gaps.length : 0,
    sizeMean: Math.round(sizeMean * 10) / 10,
    sizeCv: sizeMean > 0 ? Math.sqrt(sizeVar) / sizeMean : null,
  };
}
