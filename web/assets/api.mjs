// 调用本站 API。全部用相对地址，所以站点挂在域名根下或某个子路径下都能用。
export class ApiError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

export async function api(path, { method = 'GET', body = null, token = null, signal = undefined, headers: extra = null } = {}) {
  const headers = { ...(extra || {}) };
  if (body != null) headers['Content-Type'] = 'application/json';
  if (token) headers['X-Owner-Token'] = token;
  let res;
  try {
    res = await fetch(`api/${path}`, { method, headers, body: body != null ? JSON.stringify(body) : undefined, cache: 'no-store', signal });
  } catch (e) {
    if (e?.name === 'AbortError') throw e;
    throw new ApiError('连不上检测站，请检查网络后重试。', 0);
  }
  let data = null;
  try {
    data = await res.json();
  } catch {
    /* 不是 JSON（例如被代理拦下来的错误页） */
  }
  if (!res.ok) throw new ApiError(data?.error ?? `请求失败（HTTP ${res.status}）`, res.status);
  return data;
}

let metaPromise = null;
/** 站点元信息（套餐、维度、检测项目录）。整个会话只取一次。 */
export function getMeta() {
  // 不用 ??= 这类较新的写法：旧内核的浏览器遇到不认识的语法，整个应用脚本都不会运行
  if (!metaPromise) {
    metaPromise = api('meta').catch((e) => {
      metaPromise = null;
      throw e;
    });
  }
  return metaPromise;
}
