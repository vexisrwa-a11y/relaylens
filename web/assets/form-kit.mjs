// 表单的通用交互：常用模型按钮、显示 / 隐藏密钥、获取模型列表、选项卡、提交检测、图表入场动画。
import { api } from './api.mjs';
import { saveMine } from './local.mjs';

export function hostOf(url) {
  try {
    return new URL(/^[a-z]+:\/\//i.test(url) ? url : `https://${url}`).host;
  } catch {
    return url;
  }
}

export const fail = (box, msg) => {
  box.textContent = msg;
  box.hidden = !msg;
};

/** 提交一次检测；成功后记进"我的报告"并跳到进度页。 */
export async function launch(body, entry, box, btn) {
  fail(box, '');
  btn.disabled = true;
  try {
    const r = await api('jobs', { method: 'POST', body });
    saveMine({ id: r.id, token: r.token, createdAt: new Date().toISOString(), ...entry });
    location.hash = `#/job/${r.id}`;
  } catch (err) {
    fail(box, err.message);
    btn.disabled = false;
  }
}

/** 接上一个表单里的通用控件（常用模型、显示密钥、更多模型）。 */
export function bindFormKit(form, alive) {
  for (const box of form.querySelectorAll('[data-chips-for]')) {
    const input = form.querySelector(`#${CSS.escape(box.dataset.chipsFor)}`);
    const sync = () => {
      for (const b of box.querySelectorAll('.chip-btn')) b.setAttribute('aria-pressed', String(b.dataset.model === input.value.trim()));
    };
    box.addEventListener('click', (e) => {
      const b = e.target.closest('.chip-btn');
      if (!b) return;
      input.value = b.dataset.model;
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    input.addEventListener('input', sync);
    sync();
  }
  for (const btn of form.querySelectorAll('[data-toggle-key]')) {
    btn.addEventListener('click', () => {
      const input = btn.parentElement.querySelector('input');
      const showing = input.type === 'text';
      input.type = showing ? 'password' : 'text';
      btn.textContent = showing ? '显示' : '隐藏';
    });
  }
  const more = form.querySelector('[data-fetch-models]');
  more?.addEventListener('click', async () => {
    const hint = form.querySelector('[data-models-hint]');
    const input = more.parentElement.querySelector('input');
    const data = new FormData(form);
    if (!String(data.get('baseUrl')).trim() || !String(data.get('apiKey')).trim()) {
      hint.textContent = '先填好接口地址和密钥，再获取这个中转站的模型列表。';
      return;
    }
    more.disabled = true;
    hint.textContent = '正在向中转站查询模型列表…';
    try {
      const r = await api('models', { method: 'POST', body: { baseUrl: data.get('baseUrl'), apiKey: data.get('apiKey') } });
      if (!alive()) return;
      if (r.ok) {
        const list = form.querySelector(`#${CSS.escape(input.getAttribute('list'))}`);
        list.textContent = '';
        for (const m of r.models) list.appendChild(Object.assign(document.createElement('option'), { value: m }));
        hint.textContent = `中转站列出了 ${r.models.length} 个模型：点击输入框即可选择。`;
        input.focus();
      } else hint.textContent = `没拿到模型列表（${r.error}）。可以直接手填模型名。`;
    } catch (err) {
      hint.textContent = err.message;
    } finally {
      more.disabled = false;
    }
  });
}

/** 选项卡：点击切换，左右方向键在选项卡之间移动。返回 show(id)。signal 中止时解除监听。 */
export function bindTabs(root, signal) {
  const tabs = [...root.querySelectorAll('[role="tab"]')];
  const show = (id, focus = false) => {
    if (!tabs.some((t) => t.dataset.tab === id)) return;
    for (const t of tabs) {
      const on = t.dataset.tab === id;
      t.setAttribute('aria-selected', String(on));
      t.tabIndex = on ? 0 : -1;
      if (on && focus) t.focus();
    }
    for (const p of root.querySelectorAll('[data-panel]')) p.hidden = p.dataset.panel !== id;
  };
  const onClick = (e) => {
    const t = e.target.closest('[role="tab"]');
    if (t && root.contains(t)) show(t.dataset.tab);
  };
  const onKey = (e) => {
    if (!e.target.matches?.('[role="tab"]') || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return;
    e.preventDefault();
    const i = tabs.indexOf(e.target);
    show(tabs[(i + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length].dataset.tab, true);
  };
  root.addEventListener('click', onClick);
  root.addEventListener('keydown', onKey);
  // 自己解除监听，不靠 addEventListener 的 signal 选项：旧内核不认识那个选项，监听会一直留着、越积越多
  signal?.addEventListener('abort', () => {
    root.removeEventListener('click', onClick);
    root.removeEventListener('keydown', onKey);
  });
  return show;
}

/**
 * 图表的入场动画：带 data-reveal 的元素滚进视野时才开始"长出来"。
 * 不支持 IntersectionObserver 或访客要求减少动效时什么都不做（图表直接显示成最终的样子）。
 */
export function reveal(root = document) {
  const items = [...root.querySelectorAll('[data-reveal]:not([data-revealed])')];
  if (!items.length || !('IntersectionObserver' in window) || matchMedia('(prefers-reduced-motion: reduce)').matches) return () => {};
  const io = new IntersectionObserver(
    (entries) => {
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        e.target.classList.remove('anim-wait');
        io.unobserve(e.target);
      }
    },
    // 只要露出一点就开始（图表可能比屏幕还高，按"露出四分之一"算会永远等不到）；底部留一条边，别在刚冒头时就播完
    { threshold: 0, rootMargin: '0px 0px -8% 0px' },
  );
  for (const el of items) {
    el.dataset.revealed = '1';
    el.classList.add('anim-wait');
    io.observe(el);
  }
  // 打印（或存成 PDF）之前把还没播的都放出来，否则没滚到的图表会是空的
  const showAll = () => {
    for (const el of items) el.classList.remove('anim-wait');
  };
  window.addEventListener('beforeprint', showAll);
  return () => {
    io.disconnect();
    window.removeEventListener('beforeprint', showAll);
  };
}
