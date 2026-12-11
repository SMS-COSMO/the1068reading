/* ==========================================================================
 * ui.js —— 模板层与通用组件
 *
 * 所有插进 HTML 的文字必须走 RM.ui.esc()，不允许直接拼原始字符串。
 * 组件：推荐 / 推荐卡 / 评论 / 状态徽章 / 分类卡 / 共鸣榜行 / 骨架 / 空态 /
 *      toast / modal / 顶栏与页脚绑定
 * ========================================================================== */
(function () {
  'use strict';
  const CFG = window.RM;
  const uiCopy = (key, vars) => CFG.copy('ui.' + key, '', vars);

  /* ---------------- 小工具 ---------------- */
  const ESC_MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  function esc(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) { return ESC_MAP[c]; });
  }
  function hash(str) {
    let h = 2166136261;
    const s = String(str);
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }
  function num(n) {
    n = Number(n) || 0;
    if (n >= 10000) return (n / 10000).toFixed(1).replace(/\.0$/, '') + 'w';
    if (n >= 1000) return (n / 1000).toFixed(1).replace(/\.0$/, '') + 'k';
    return String(n);
  }
  function pad(n) { return n < 10 ? '0' + n : String(n); }

  function timeText(ts) {
    if (!ts) return '';
    const diff = Date.now() - ts;
    if (diff < 0) return uiCopy('time.now');
    const min = Math.floor(diff / 60000);
    if (min < 1) return uiCopy('time.now');
    if (min < 60) return uiCopy('time.minute', { count: min });
    const hour = Math.floor(min / 60);
    if (hour < 24) return uiCopy('time.hour', { count: hour });
    const day = Math.floor(hour / 24);
    if (day === 1) return uiCopy('time.yesterday');
    if (day < 7) return uiCopy('time.day', { count: day });
    const d = new Date(ts);
    return pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }
  function dateText(ts) {
    if (!ts) return '';
    const d = new Date(ts);
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) +
      ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
  }

  function highlight(text, q) {
    const safe = esc(text);
    const key = String(q || '').trim();
    if (!key) return safe;
    try {
      const re = new RegExp('(' + key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ')', 'gi');
      return safe.replace(re, '<mark class="hl">$1</mark>');
    } catch (e) { return safe; }
  }

  /* ---------------- 图标（线性、1.6 描边） ---------------- */
  const ICONS = {
    like: '<path d="M12 20.4S4 15.6 4 10.4A4.4 4.4 0 0 1 12 7.6a4.4 4.4 0 0 1 8 2.8c0 5.2-8 10-8 10Z"/>',
    comment: '<path d="M21 12a8 8 0 0 1-8 8H7l-4 3v-6.5A8 8 0 0 1 11 4h2a8 8 0 0 1 8 8Z"/>',
    eye: '<path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/>',
    search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.6-3.6"/>',
    arrow: '<path d="M5 12h14M13 6l6 6-6 6"/>',
    close: '<path d="M6 6l12 12M18 6L6 18"/>',
    check: '<path d="M4 12l5 5L20 6"/>',
    x: '<path d="M7 7l10 10M17 7L7 17"/>',
    ticket: '<path d="M3 8.5A2.5 2.5 0 0 1 5.5 6h13A2.5 2.5 0 0 1 21 8.5v1a2.5 2.5 0 0 0 0 5v1A2.5 2.5 0 0 1 18.5 18h-13A2.5 2.5 0 0 1 3 15.5v-1a2.5 2.5 0 0 0 0-5Z"/><path d="M12 7v10" stroke-dasharray="2 3"/>',
    book: '<path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H19v15.5A2.5 2.5 0 0 0 16.5 21H6.5"/><path d="M4 5.5V18"/>',
    user: '<circle cx="12" cy="8" r="3.6"/><path d="M4.5 20a7.5 7.5 0 0 1 15 0"/>',
    logout: '<path d="M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3"/><path d="M10 8l-4 4 4 4M6 12h9"/>',
    grid: '<path d="M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z"/>',
    send: '<path d="M21 3 10.5 13.5M21 3l-6.5 18-4-8-8-4Z"/>',
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7.5V12l3.2 2"/>',
    filter: '<path d="M4 6h16M7 12h10M10 18h4"/>',
    refresh: '<path d="M20 12a8 8 0 1 1-2.3-5.6M20 4v5h-5"/>',
    alert: '<path d="M12 4 2.5 20h19L12 4Z"/><path d="M12 10v4M12 17.2v.2"/>',
    lock: '<rect x="4.5" y="10" width="15" height="10" rx="2.5"/><path d="M8.5 10V7.5a3.5 3.5 0 0 1 7 0V10"/>',
  };
  function icon(name, cls) {
    const body = ICONS[name] || '';
    return '<svg class="ico ' + (cls || '') + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" ' +
      'stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + body + '</svg>';
  }

  /* 保留旧调用名；实际渲染的是素面小章。 */
  function planet(seed, hue, size, opts) {
    const cls = opts && opts.cls ? ' ' + esc(opts.cls) : '';
    const style = Number.isFinite(size) ? ' style="--size:' + size + 'px"' : '';
    return '<span class="planet' + cls + '"' + style + ' aria-hidden="true"><span class="planet__surface"></span></span>';
  }

  /* ---------------- 状态徽章 ---------------- */
  function statusChip(post) {
    const s = post && post.status;
    if (s === 'pending') return '<span class="chip chip--pending">' + icon('clock') + esc(uiCopy('status.pending')) + '</span>';
    if (s === 'rejected') return '<span class="chip chip--bad">' + icon('x') + esc(uiCopy('status.rejected')) + '</span>';
    return '<span class="chip chip--ok">' + icon('check') + esc(uiCopy('status.approved')) + '</span>';
  }
  function galaxyChip(category, small) {
    const g = CFG.galaxyOf(category);
    return '<span class="chip chip--galaxy' + (small ? ' chip--sm' : '') + '" style="--hue:' + g.hue + '">' +
      '<span class="dot"></span>' + esc(g.name) + '</span>';
  }

  /* ---------------- 评论 ---------------- */
  function commentItem(c) {
    return '' +
      '<li class="comment" data-cid="' + esc(c.id) + '">' +
        '<span class="comment__ava" aria-hidden="true">' + esc(String(c.author.name || '?').slice(0, 1)) + '</span>' +
        '<div class="comment__body">' +
          '<p class="comment__head"><b>' + esc(c.author.name) + '</b><time>' + esc(timeText(c.time)) + '</time>' +
            (c.status === 'pending' ? '<span class="chip chip--pending chip--xs">' + esc(uiCopy('status.pending')) + '</span>' : '') + '</p>' +
          '<p class="comment__text">' + esc(c.content) + '</p>' +
          '<button type="button" class="comment__like js-clike" data-cid="' + esc(c.id) + '" aria-label="' + esc(uiCopy('commentLike', { count: num(c.likeCount) })) + '"' +
            (c.liked ? ' data-liked="1" aria-pressed="true"' : ' aria-pressed="false"') + '>' +
            icon('like') + '<span>' + num(c.likeCount) + '</span></button>' +
        '</div>' +
      '</li>';
  }

  /* ---------------- 空态 / 骨架 ---------------- */
  function skeleton(n) {
    let out = '';
    for (let i = 0; i < (n || 4); i++) out += '<div class="skel-card" aria-hidden="true"><span class="skel skel--orb"></span><span class="skel skel--line"></span><span class="skel skel--line"></span><span class="skel skel--line skel--short"></span></div>';
    return out;
  }
  function empty(opts) {
    opts = opts || {};
    return '<div class="empty">' +
      '<span class="empty__ico">' + icon(opts.icon || 'book') + '</span>' +
      '<p class="empty__title">' + esc(opts.title || uiCopy('empty')) + '</p>' +
      (opts.desc ? '<p class="empty__desc">' + esc(opts.desc) + '</p>' : '') +
      (opts.action ? '<a class="btn btn--ghost" href="' + esc(opts.action.href) + '">' + esc(opts.action.label) + '</a>' : '') +
      '</div>';
  }

  /* ---------------- toast ---------------- */
  let toastHost = null;
  function ensureToastHost() {
    if (toastHost && document.body.contains(toastHost)) return toastHost;
    toastHost = document.createElement('div');
    toastHost.className = 'toasts';
    toastHost.setAttribute('role', 'status');
    toastHost.setAttribute('aria-live', 'polite');
    document.body.appendChild(toastHost);
    return toastHost;
  }
  /* 同一句话在短时间重复弹（真后端连不上时首页要同时取 4 个接口，
   * 每条都失败就会叠 4 张一样的提示）——按文案去重，2.4 秒内只留一张。 */
  let lastToastText = '';
  let lastToastAt = 0;

  function toast(message, kind) {
    if (!message) return;
    const now = Date.now();
    if (message === lastToastText && now - lastToastAt < 2400) return;
    lastToastText = message;
    lastToastAt = now;
    const host = ensureToastHost();
    const el = document.createElement('div');
    el.className = 'toast toast--' + (kind || 'info');
    el.innerHTML = '<span class="toast__ico">' + icon(kind === 'ok' ? 'check' : kind === 'error' || kind === 'warn' ? 'alert' : 'book') + '</span>' +
      '<span class="toast__text">' + esc(message) + '</span>';
    host.appendChild(el);
    requestAnimationFrame(function () { el.classList.add('is-in'); });
    const ttl = kind === 'error' ? 5200 : 3600;
    setTimeout(function () {
      el.classList.remove('is-in');
      setTimeout(function () { el.remove(); }, 320);
    }, ttl);
  }

  /* ---------------- modal ---------------- */
  let openModal = null;
  function modal(opts) {
    opts = opts || {};
    const focusReturn = openModal ? openModal.focusReturn : document.activeElement;
    if (openModal) openModal.close(false);
    const host = document.createElement('div');
    host.className = 'modal modal--' + (opts.tone || 'cyan');
    host.innerHTML = '<div class="modal__scrim" data-close="1"></div>' +
      '<div class="modal__panel" role="dialog" aria-modal="true" aria-label="' + esc(opts.title || uiCopy('dialog.label')) + '">' +
        '<button type="button" class="modal__x" data-close="1" aria-label="' + esc(uiCopy('dialog.close')) + '">' + icon('close') + '</button>' +
        (opts.title ? '<h2 class="modal__title">' + esc(opts.title) + '</h2>' : '') +
        '<div class="modal__body"></div>' +
      '</div>';
    const body = host.querySelector('.modal__body');
    if (opts.body instanceof Node) body.appendChild(opts.body);
    else if (opts.body) body.innerHTML = opts.body;
    document.body.appendChild(host);
    document.documentElement.classList.add('is-locked');

    let closed = false;
    function close(restore = true) {
      if (closed) return;
      closed = true;
      host.inert = true;
      host.classList.remove('is-in');
      document.documentElement.classList.remove('is-locked');
      document.removeEventListener('keydown', onKey);
      setTimeout(function () { host.remove(); }, 240);
      if (openModal && openModal.el === host) openModal = null;
      if (restore && focusReturn?.isConnected) focusReturn.focus();
      if (opts.onClose) opts.onClose();
    }
    function onKey(e) {
      if (e.key === 'Escape') close();
      if (e.key === 'Tab') {
        const items = host.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])');
        if (!items.length) return;
        const first = items[0], last = items[items.length - 1];
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      }
    }
    host.addEventListener('click', function (e) {
      if (e.target.closest('[data-close]')) close();
    });
    document.addEventListener('keydown', onKey);
    const dialog = openModal = { el: host, close: close, focusReturn: focusReturn };
    requestAnimationFrame(function () {
      if (closed) return;
      host.classList.add('is-in');
      const first = host.querySelector('.modal__body textarea, .modal__body button, .modal__body input, .modal__x');
      if (first) first.focus();
    });
    return dialog;
  }

  /* ---------------- 顶部 3px 加载进度条 ----------------
   * 登录跳转前 / 接口请求期间显示；结束（成功 / 失败 / 超时）一律走满后隐藏。
   * 用 in-flight 计数，另加 20s 兜底强制收尾，保证任何情况下都不会卡死。 */
  const _progress = (function () {
    let el = null;
    let inflight = 0;
    let watchdog = 0;
    let hideTimers = [];

    function clearHideTimers() {
      hideTimers.forEach(clearTimeout);
      hideTimers = [];
    }
    function ensure() {
      if (el && document.body.contains(el)) return el;
      el = document.createElement('div');
      el.className = 'rm-progress-bar';
      el.setAttribute('aria-hidden', 'true');
      document.body.appendChild(el);
      return el;
    }
    function show() {
      clearHideTimers();
      const node = ensure();
      node.style.opacity = '';
      node.classList.remove('is-done');
      node.classList.add('is-on');
      clearTimeout(watchdog);
      watchdog = setTimeout(function () { inflight = 0; hide(); }, 20000);
    }
    function hide() {
      clearTimeout(watchdog);
      watchdog = 0;
      clearHideTimers();
      if (!el) return;
      el.classList.remove('is-on');
      el.classList.add('is-done');            /* 走满到 100% */
      hideTimers.push(setTimeout(function () { if (el) el.style.opacity = '0'; }, 280));   /* 再淡出 */
      hideTimers.push(setTimeout(function () {
        if (!el) return;
        el.classList.remove('is-done', 'is-on');
        el.style.opacity = '';
      }, 640));
    }

    return {
      /* 单个请求/跳转开始 */
      start: function () { inflight += 1; if (inflight === 1) show(); },
      /* 单个请求/跳转结束（成功、失败、超时都算） */
      done: function () { inflight = Math.max(0, inflight - 1); if (inflight === 0) hide(); },
      /* 登录回跳成功：从 0 补一次「走满再隐藏」 */
      finish: function () {
        inflight = 0;
        ensure();
        show();
        hideTimers.push(setTimeout(hide, 90));
      },
      /* 强制归零收尾（不显示） */
      reset: function () {
        inflight = 0;
        clearHideTimers();
        if (el) {
          el.classList.remove('is-on', 'is-done');
          el.style.opacity = '0';
        }
      },
    };
  })();

  /* ---------------- 登录按钮 loading 态 ---------------- */
  function setAuthLoading(btn, loading) {
    if (!btn) return;
    const label = btn.querySelector('.js-auth-label');
    if (loading) {
      if (btn.getAttribute('data-loading') === '1') return;
      btn.setAttribute('data-loading', '1');
      btn.classList.add('is-loading');
      btn.setAttribute('aria-busy', 'true');
      btn.disabled = true;
      if (label) { btn.setAttribute('data-label', label.textContent); label.textContent = uiCopy('account.loading'); }
      if (!btn.querySelector('.js-auth-spinner')) {
        const sp = document.createElement('span');
        sp.className = 'js-auth-spinner';
        sp.setAttribute('aria-hidden', 'true');
        sp.innerHTML = icon('refresh');
        btn.insertBefore(sp, label || null);
      }
    } else {
      if (btn.getAttribute('data-loading') !== '1') return;
      btn.removeAttribute('data-loading');
      btn.classList.remove('is-loading');
      btn.removeAttribute('aria-busy');
      btn.disabled = false;
      const sp = btn.querySelector('.js-auth-spinner');
      if (sp) sp.remove();
      if (label) label.textContent = btn.getAttribute('data-label') || CFG.copy('auth.login');
      btn.removeAttribute('data-label');
    }
  }

  /* ---------------- 确认弹层（返回 Promise<boolean>） ---------------- */
  function confirm(opts) {
    opts = opts || {};
    return new Promise(function (resolve) {
      const body = document.createElement('div');
      body.className = 'confirm-box';
      const text = document.createElement('p');
      text.className = 'confirm-box__text';
      text.textContent = opts.body || '';
      const acts = document.createElement('div');
      acts.className = 'confirm-box__acts';
      const cancel = document.createElement('button');
      cancel.type = 'button';
      cancel.className = 'btn btn--ghost';
      cancel.textContent = opts.cancelLabel || uiCopy('dialog.cancel');
      const ok = document.createElement('button');
      ok.type = 'button';
      ok.className = 'btn btn--primary';
      ok.textContent = opts.confirmLabel || uiCopy('dialog.confirm');
      acts.appendChild(cancel);
      acts.appendChild(ok);
      body.appendChild(text);
      body.appendChild(acts);

      let settled = false;
      const m = modal({ title: opts.title || uiCopy('dialog.confirm'), body: body, onClose: () => finish(false) });
      function finish(v) {
        if (settled) return;
        settled = true;
        if (m) m.close();
        resolve(v);
      }
      ok.addEventListener('click', function () { finish(true); });
      cancel.addEventListener('click', function () { finish(false); });
    });
  }

  /* 不重写后端响应；断网等本地错误由 API 分支提供文案。 */
  /* ---------------- 通用交互绑定 ---------------- */
  function paintAuth() {
    const auth = window.RM.auth;
    const user = auth ? auth.user() : null;
    document.querySelectorAll('.js-auth-label').forEach(function (el) {
      el.textContent = user ? user.name : CFG.copy('auth.login');
    });
    document.querySelectorAll('.js-auth-state').forEach(function (el) {
      el.setAttribute('data-state', user ? 'reader' : 'guest');
      el.classList.toggle('is-in', !!user);
    });
    /* 回跳/身份刷新后，把可能的 loading 态复位 */
    document.querySelectorAll('.js-auth').forEach(function (btn) { setAuthLoading(btn, false); });
  }

  /* ---------------- 接口请求期间显示进度条（包裹 fetch，不改 api.js） ---------------- */
  function trackFetch() {
    if (!window.fetch || window.__rmFetchTracked) return;
    window.__rmFetchTracked = true;
    const orig = window.fetch;
    window.fetch = function () {
      _progress.start();
      const p = orig.apply(this, arguments);
      const end = function () { _progress.done(); };
      p.then(end, end);
      return p;
    };
  }

  let chromeBound = false;
  function bindChrome() {
    paintAuth();
    if (chromeBound) return;
    chromeBound = true;
    registerMessageBridge();

    if (window.RM.auth) window.RM.auth.onChange(paintAuth);
    document.querySelectorAll('[data-year]').forEach(function (el) { el.textContent = String(new Date().getFullYear()); });

    /* 顶部身份按钮：未登录 → 登录（带 loading）；已登录 → 账号卡片（退出前先确认） */
    document.addEventListener('click', function (e) {
      const el = e.target.closest('.js-auth');
      if (!el) return;
      e.preventDefault();
      const auth = window.RM.auth;
      if (!auth) return;
      const user = auth.user();
      if (!user) {
        if (el.getAttribute('data-loading') === '1') return;
        setAuthLoading(el, true);
        /* 进度条：跳转前显示并持续，回跳成功后由 auth.handleRedirect 收尾 */
        _progress.start();
        auth.login();
        /* 万一跳转没发生（被拦截等），别把按钮卡在 loading */
        setTimeout(function () {
          if (document.body.contains(el) && el.getAttribute('data-loading') === '1') setAuthLoading(el, false);
          _progress.done();
        }, 6000);
        return;
      }
      const box = document.createElement('div');
      box.className = 'account-card';
      box.innerHTML =
        '<p class="account-card__name">' + esc(user.name) + '</p>' +
        '<p class="account-card__role">' + esc(uiCopy('account.role')) + '</p>' +
        '<div class="account-card__acts">' +
          '<button type="button" class="btn btn--ghost btn--sm" data-act="logout">' + esc(uiCopy('account.logout')) + '</button>' +
        '</div>';
      const m = modal({ title: uiCopy('account.label'), body: box });
      box.addEventListener('click', function (ev) {
        if (!ev.target.closest('[data-act="logout"]')) return;
        confirm({
          title: uiCopy('account.logout'),
          body: uiCopy('account.logoutBody'),
          confirmLabel: uiCopy('account.logoutConfirm'),
          cancelLabel: uiCopy('account.logoutCancel'),
        }).then(function (ok) {
          if (!ok) return;
          auth.logout();
          m.close();
          toast(uiCopy('account.signedOut'), 'info');
        });
      });
    });

    /* 页面内相对链接统一补站点前缀（部署在子目录时更稳） */
    /* 顶部导航当前页高亮 */
    const here = location.pathname.split('/').pop() || 'index.html';
    document.querySelectorAll('.nav a').forEach(function (a) {
      const target = (a.getAttribute('href') || '').split('?')[0];
      if (target === here) a.setAttribute('aria-current', 'page');
    });

    /* 滚动：顶栏收缩 + 进度条 */
    const bar = document.getElementById('scroll-progress');
    const head = document.querySelector('.hud-bar');
    let ticking = false;
    function onScroll() {
      if (ticking) return;
      ticking = true;
      requestAnimationFrame(function () {
        const y = window.scrollY || 0;
        const max = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
        if (bar) bar.style.transform = 'scaleX(' + Math.min(1, y / max) + ')';
        if (head) head.classList.toggle('is-scrolled', y > 24);
        ticking = false;
      });
    }
    window.addEventListener('scroll', onScroll, { passive: true });
    onScroll();
  }

  /* 后端 message 一律进 toast。
   * 注意：ui.js 在 api.js 之前加载，这里不能立即注册，必须等 DOM 就绪后 api 已经挂上。 */
  function registerMessageBridge() {
    if (!window.RM.api || window.RM.api.__toastBound) return;
    window.RM.api.__toastBound = true;
    window.RM.api.onMessage(function (text, kind) {
      toast(text, kind === 'ok' ? 'ok' : kind === 'error' ? 'error' : kind === 'warn' ? 'warn' : 'info');
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', registerMessageBridge);
  else registerMessageBridge();

  /* 尽早包裹 fetch（ui.js 在 api.js 之前执行），接口请求期间显示进度条 */
  trackFetch();

  window.RM.ui = {
    esc: esc,
    num: num,
    hash: hash,
    timeText: timeText,
    dateText: dateText,
    highlight: highlight,
    icon: icon,
    planet: planet,
    statusChip: statusChip,
    galaxyChip: galaxyChip,
    commentItem: commentItem,
    skeleton: skeleton,
    empty: empty,
    toast: toast,
    modal: modal,
    confirm: confirm,
    progress: _progress,
    bindChrome: bindChrome,
    paintAuth: paintAuth,
  };
})();
