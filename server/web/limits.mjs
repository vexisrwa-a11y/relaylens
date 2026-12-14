// 进程内的滑动窗口限流。单机部署够用；重启后计数清零。
export class RateLimiter {
  constructor() {
    this.hits = new Map();
    // 每个桶用过的最长窗口：清理时按它保留记录（大多数桶是一小时以内，个别按天算）
    this.windows = new Map();
    this.timer = setInterval(() => this.sweep(), 60_000);
    this.timer.unref?.();
  }

  /** 记一次并判断是否超限。返回 {ok, retryAfterSec}。 */
  take(bucket, key, limit, windowMs) {
    if ((this.windows.get(bucket) ?? 0) < windowMs) this.windows.set(bucket, windowMs);
    const now = Date.now();
    const k = `${bucket}\n${key}`;
    const list = (this.hits.get(k) ?? []).filter((t) => now - t < windowMs);
    if (list.length >= limit) {
      this.hits.set(k, list);
      return { ok: false, retryAfterSec: Math.max(1, Math.ceil((list[0] + windowMs - now) / 1000)) };
    }
    list.push(now);
    this.hits.set(k, list);
    return { ok: true, retryAfterSec: 0 };
  }

  /** 只看不记：这个桶在窗口内是不是已经到了上限。返回值和 take 一样。 */
  peek(bucket, key, limit, windowMs) {
    const now = Date.now();
    const list = (this.hits.get(`${bucket}\n${key}`) ?? []).filter((t) => now - t < windowMs);
    return list.length >= limit ? { ok: false, retryAfterSec: Math.max(1, Math.ceil((list[0] + windowMs - now) / 1000)) } : { ok: true, retryAfterSec: 0 };
  }

  sweep() {
    const now = Date.now();
    for (const [k, list] of this.hits) {
      const keepMs = this.windows.get(k.slice(0, k.indexOf('\n'))) ?? 3_600_000;
      const keep = list.filter((t) => now - t < keepMs);
      if (keep.length) this.hits.set(k, keep);
      else this.hits.delete(k);
    }
  }

  stop() {
    clearInterval(this.timer);
  }
}
