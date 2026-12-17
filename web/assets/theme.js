// 放在 <head> 里同步执行（绘制之前），避免页面闪一下；所有页面（包括不加载应用脚本的专题页、404 页）都用它。
// 1. 套用访客上次选的配色、明暗与侧边栏状态；没选过就是暖橙、跟随系统、展开侧边栏。
// 2. 地址栏指向的不是首页（#/r/…、#/docs 之类）时，先把首页的介绍区块藏起来。
// 3. 页面就绪后接上外壳的交互：顶栏的"外观"弹层、手机端的抽屉菜单、收起侧边栏、官方 API 状态、
//    侧边栏里的检测次数和最近公开的检测（只有模型、得分、消耗和时间，没有接口地址）。
// 4. 应用脚本没能运行时（浏览器内核太旧，或脚本没加载完整）给出一句明确的提示，而不是留一个点了没反应的页面。
// 这个文件要在最旧的浏览器里也能跑，所以只用 ES5 的写法。
(function () {
  var root = document.documentElement;
  var THEME = 'relaylens.theme';
  var ACCENT = 'relaylens.accent';
  var SIDEBAR = 'relaylens.sidebar';
  var ACCENTS = ['orange', 'mono', 'mint', 'claude'];
  function read(key) {
    try {
      return localStorage.getItem(key);
    } catch (e) {
      return null; /* 读不到本地存储就用默认值 */
    }
  }
  function write(key, value) {
    try {
      localStorage.setItem(key, value);
    } catch (e) {
      /* 存不了就只在本次访问生效 */
    }
  }
  // 明暗：light / dark 写在 <html data-theme> 上；跟随系统时不写
  function applyMode(mode) {
    if (mode === 'light' || mode === 'dark') root.setAttribute('data-theme', mode);
    else root.removeAttribute('data-theme');
  }
  // 配色：暖橙是默认，不写 data-accent；其余三种写上名字
  function applyAccent(accent) {
    if (ACCENTS.indexOf(accent) > 0) root.setAttribute('data-accent', accent);
    else root.removeAttribute('data-accent');
  }
  applyMode(read(THEME));
  applyAccent(read(ACCENT));
  if (read(SIDEBAR) === 'mini') root.classList.add('sb-mini');
  var h = location.hash;
  if (h.indexOf('#/') === 0 && h !== '#/') root.classList.add('not-home');

  function each(selector, fn) {
    Array.prototype.forEach.call(document.querySelectorAll(selector), fn);
  }
  function on(selector, fn) {
    each(selector, function (el) {
      el.addEventListener('click', function (e) {
        fn(el, e);
      });
    });
  }
  // 浏览器地址栏的颜色跟着配色走：手机上和顶栏（侧边栏的底色）一样，宽屏上和页面底色一样
  function syncThemeColor() {
    if (!window.getComputedStyle) return;
    var cs = getComputedStyle(root);
    var bar = cs.getPropertyValue('--sb-bg').trim();
    var page = cs.getPropertyValue('--page').trim();
    each('meta[name="theme-color"]', function (m) {
      var v = (m.getAttribute('media') || '').indexOf('max-width') >= 0 ? bar : page;
      if (v) m.setAttribute('content', v);
    });
  }

  // —— 顶栏的"外观"弹层 ——
  function markLook() {
    var accent = root.getAttribute('data-accent') || 'orange';
    var mode = root.getAttribute('data-theme') || 'auto';
    each('[data-accent-set]', function (b) {
      b.setAttribute('aria-pressed', String(b.getAttribute('data-accent-set') === accent));
    });
    each('[data-mode-set]', function (b) {
      b.setAttribute('aria-pressed', String(b.getAttribute('data-mode-set') === mode));
    });
  }
  function lookPop() {
    return document.getElementById('look-pop');
  }
  function look(open, byKey) {
    var pop = lookPop();
    if (!pop || open === !pop.hidden) return;
    pop.hidden = !open;
    each('[data-look]', function (b) {
      b.setAttribute('aria-expanded', String(open));
    });
    if (open && byKey) {
      var cur = pop.querySelector('[aria-pressed="true"]') || pop.querySelector('button');
      if (cur) cur.focus();
    }
  }

  var opener = null;
  var byKeyboard = false;
  function menu(open) {
    if (open === root.classList.contains('menu-open')) return;
    root.classList.toggle('menu-open', open);
    each('[data-menu-open]', function (b) {
      b.setAttribute('aria-expanded', String(open));
    });
    var scrim = document.querySelector('.sb-scrim');
    if (scrim) scrim.hidden = !open;
    // 用键盘打开时把焦点送进菜单；用手指或鼠标点开的不动焦点（否则当前栏目上会多出一圈焦点框）
    if (open) {
      var first = document.querySelector('.sb-nav a[aria-current="page"]') || document.querySelector('.sb-nav a');
      if (first && byKeyboard) first.focus({ preventScroll: true });
    } else if (opener && byKeyboard) opener.focus({ preventScroll: true });
  }

  var pad = function (n) {
    return (n < 10 ? '0' : '') + n;
  };
  function paintStatus(data) {
    if (!data || !data.enabled || !data.items || !data.items.length) return;
    var when = data.updatedAt ? new Date(data.updatedAt) : null;
    each('[data-os]', function (box) {
      var list = box.querySelector('.os-list');
      list.textContent = '';
      data.items.forEach(function (it) {
        var a = document.createElement('a');
        a.className = 'os-item os-' + (/^(ok|warn|bad|info)$/.test(it.state) ? it.state : 'unknown');
        a.href = /^https:\/\//.test(it.url || '') ? it.url : '#';
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        a.title = it.name + ' 官方状态页';
        var dot = document.createElement('i');
        dot.className = 'os-dot';
        var name = document.createElement('span');
        name.textContent = it.name;
        var state = document.createElement('b');
        state.textContent = it.text;
        a.appendChild(dot);
        a.appendChild(name);
        a.appendChild(state);
        list.appendChild(a);
      });
      var time = box.querySelector('.os-time');
      if (time) time.textContent = when && !isNaN(when) ? pad(when.getHours()) + ':' + pad(when.getMinutes()) + ' 更新' : '';
      box.hidden = false;
    });
  }
  function getJson(path, then) {
    if (!window.fetch) return;
    fetch((root.dataset.base || '') + path)
      .then(function (r) {
        return r.ok ? r.json() : null;
      })
      .then(then)
      .catch(function () {
        /* 取不到就不显示这一块 */
      });
  }
  function loadStatus() {
    if (document.querySelector('[data-os]')) getJson('api/official-status', paintStatus);
  }

  // 12345 → "12,345"
  function count(n) {
    return typeof n === 'number' && isFinite(n) ? String(Math.max(0, Math.round(n))).replace(/\B(?=(\d{3})+(?!\d))/g, ',') : '0';
  }
  // 实测消耗：1234 → "1234 tok"，23456 → "2.3万 tok"
  function tokens(n) {
    if (typeof n !== 'number' || !(n > 0)) return '';
    if (n < 10000) return Math.round(n) + ' tok';
    var w = n / 10000;
    return (w >= 10 ? String(Math.round(w)) : w.toFixed(1).replace(/\.0$/, '')) + '万 tok';
  }
  // 一天以内显示"几分钟前"，更早的显示月/日 时:分
  function when(iso) {
    var d = new Date(iso);
    if (isNaN(d)) return '';
    var s = (Date.now() - d.getTime()) / 1000;
    if (s < 60) return '刚刚';
    if (s < 3600) return Math.floor(s / 60) + ' 分钟前';
    if (s < 86400) return Math.floor(s / 3600) + ' 小时前';
    return pad(d.getMonth() + 1) + '/' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
  }
  function paintStats(data) {
    var box = document.querySelector('[data-stats]');
    if (!box || !data || !data.stats || typeof data.stats.total !== 'number') return;
    each('[data-stat]', function (el) {
      el.textContent = count(data.stats[el.getAttribute('data-stat')]);
    });
    box.hidden = false;
  }
  function span(cls, text) {
    var el = document.createElement('span');
    el.className = cls;
    el.textContent = text;
    return el;
  }
  // 侧边栏"最近公开的检测"：全站报告的前几条。只用 textContent 填内容，不拼 HTML；列表里本来就没有接口地址
  function paintRecent(data) {
    var box = document.querySelector('[data-recent]');
    if (!box || !data || !data.enabled || !data.reports) return;
    var list = box.querySelector('.sb-feed-list');
    var home = root.dataset.base || './';
    list.textContent = '';
    var old = box.querySelector('.sb-feed-empty');
    if (old) old.parentNode.removeChild(old);
    data.reports.forEach(function (r) {
      if (!/^[a-f0-9]{24}$/.test(r.id || '')) return;
      var li = document.createElement('li');
      var a = document.createElement('a');
      a.href = home + '#/r/' + r.id;
      a.className = 'sbf-' + (/^(ok|warn|bad)$/.test(r.tone) ? r.tone : 'muted');
      a.title = (r.model || '') + ' · ' + (r.label || '');
      var meta = document.createElement('span');
      meta.className = 'sbf-meta';
      var score = document.createElement('b');
      score.className = 'sbf-score';
      score.textContent = typeof r.total === 'number' ? r.total + ' 分' : '—';
      meta.appendChild(score);
      var tok = tokens(r.tokens);
      if (tok) meta.appendChild(span('sbf-tok', tok));
      meta.appendChild(span('sbf-time', when(r.createdAt)));
      a.appendChild(span('sbf-model', r.model || '—'));
      a.appendChild(meta);
      li.appendChild(a);
      list.appendChild(li);
    });
    if (!list.firstChild) {
      var p = document.createElement('p');
      p.className = 'sb-feed-empty';
      p.textContent = '还没有公开的检测结果。检测时勾选"公开本次结果"，模型和得分就会出现在这里（不含接口地址）。';
      box.insertBefore(p, list);
    }
    box.hidden = false;
  }
  function loadFeed() {
    if (!document.querySelector('[data-stats]') && !document.querySelector('[data-recent]')) return;
    getJson('api/public/reports?size=14', function (data) {
      paintStats(data);
      paintRecent(data);
    });
  }

  document.addEventListener('DOMContentLoaded', function () {
    markLook();
    syncThemeColor();
    var mq = window.matchMedia ? matchMedia('(prefers-color-scheme: dark)') : null;
    if (mq && mq.addEventListener) mq.addEventListener('change', syncThemeColor);
    else if (mq && mq.addListener) mq.addListener(syncThemeColor);

    on('[data-look]', function (btn, e) {
      look(lookPop().hidden, e.detail === 0);
    });
    on('[data-accent-set]', function (btn) {
      var a = btn.getAttribute('data-accent-set');
      applyAccent(a);
      write(ACCENT, a);
      markLook();
      syncThemeColor();
    });
    on('[data-mode-set]', function (btn) {
      var m = btn.getAttribute('data-mode-set');
      applyMode(m);
      write(THEME, m);
      markLook();
      syncThemeColor();
    });
    // 点在弹层外面就收起
    document.addEventListener('click', function (e) {
      var pop = lookPop();
      if (!pop || pop.hidden) return;
      var t = e.target;
      while (t && t !== document) {
        if (t.className && typeof t.className === 'string' && /(^|\s)look(\s|$)/.test(t.className)) return;
        t = t.parentNode;
      }
      look(false);
    });

    on('[data-menu-open]', function (btn, e) {
      opener = btn;
      byKeyboard = e.detail === 0; // 键盘回车 / 空格触发的点击，detail 是 0
      menu(!root.classList.contains('menu-open'));
    });
    on('[data-menu-close]', function () {
      menu(false);
    });
    // 点了侧边栏里的任何链接（栏目、最近的检测、"全部"）都收起抽屉。最近的检测是后来才填进去的，所以在侧边栏上统一接住
    each('.sb', function (sb) {
      sb.addEventListener('click', function (e) {
        var t = e.target;
        while (t && t !== sb && t.tagName !== 'A') t = t.parentNode;
        if (!t || t === sb) return;
        opener = null;
        menu(false);
      });
    });
    document.addEventListener('keydown', function (e) {
      if (e.key !== 'Escape' && e.key !== 'Esc') return;
      var pop = lookPop();
      if (pop && !pop.hidden) {
        look(false);
        var btn = document.querySelector('[data-look]');
        if (btn) btn.focus();
        return;
      }
      menu(false);
    });
    each('[data-sb-fold]', function (btn) {
      btn.setAttribute('aria-pressed', String(root.classList.contains('sb-mini')));
    });
    on('[data-sb-fold]', function (btn) {
      var mini = root.classList.toggle('sb-mini');
      btn.setAttribute('aria-pressed', String(mini));
      write(SIDEBAR, mini ? 'mini' : 'full');
    });
    loadStatus();
    loadFeed();
    setInterval(loadStatus, 5 * 60 * 1000);
    // 次数和最近的检测两分钟刷新一次（页面在后台时不刷）；应用里一次检测跑完也会通知这里立即刷新
    setInterval(function () {
      if (!document.hidden) loadFeed();
    }, 2 * 60 * 1000);
    document.addEventListener('relaylens:feed', loadFeed);
    // 通用复制按钮：服务端直出的页面（更新日志等）没有应用脚本，也可以复制开源地址、本地运行命令
    document.addEventListener('click', function (e) {
      var t = e.target;
      while (t && t !== document && !(t.getAttribute && t.getAttribute('data-copy'))) t = t.parentNode;
      if (!t || t === document || t.disabled) return;
      var text = t.getAttribute('data-copy') || '';
      if (!text) return;
      var old = t.innerHTML;
      var done = function (ok) {
        t.textContent = ok ? '已复制' : '复制失败，请手动复制';
        setTimeout(function () { t.innerHTML = old; }, 1800);
      };
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(text).then(function () { done(true); }, function () { fallback(); });
        } else fallback();
      } catch (err) {
        fallback();
      }
      function fallback() {
        try {
          var ta = document.createElement('textarea');
          ta.value = text;
          ta.setAttribute('readonly', '');
          ta.className = 'offscreen';
          document.body.appendChild(ta);
          ta.select();
          var ok = document.execCommand('copy');
          document.body.removeChild(ta);
          done(ok);
        } catch (err2) {
          done(false);
        }
      }
    });
  });

  // 应用脚本（app.mjs）一开始运行就会在 <html> 上留下 data-app。页面加载完它还没出现，说明脚本没跑起来。
  window.addEventListener('load', function () {
    setTimeout(function () {
      if (root.getAttribute('data-app') || !document.querySelector('script[type="module"]')) return;
      var main = document.getElementById('main');
      if (!main || document.getElementById('app-stuck')) return;
      var wrap = document.createElement('div');
      wrap.id = 'app-stuck';
      wrap.className = 'app-stuck';
      var box = document.createElement('div');
      box.className = 'app-stuck-box';
      box.setAttribute('role', 'alert');
      var title = document.createElement('strong');
      title.textContent = '页面脚本没有运行起来';
      var text = document.createElement('span');
      text.textContent = '可能是浏览器内核版本太旧，或者网络没有把脚本加载完整，所以发起检测、查看报告这些功能暂时用不了。请先刷新重试；仍然不行，请升级浏览器，或换用新版的 Chrome、Edge、Safari 打开。';
      box.appendChild(title);
      box.appendChild(text);
      wrap.appendChild(box);
      main.insertBefore(wrap, main.firstChild);
      root.classList.remove('not-home'); // 介绍内容是服务端直出的，照常给访客看
    }, 1500);
  });
})();
