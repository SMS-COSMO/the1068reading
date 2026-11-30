/* ==========================================================================
 * ui.js —— 模板层与通用组件
 *
 * 所有插进 HTML 的文字必须走 RM.ui.esc()，不允许直接拼原始字符串。
 * 组件：行星 / 行星卡 / 评论 / 状态徽章 / 星系卡 / 星榜行 / 骨架 / 空态 /
 *      toast / modal / 顶栏与页脚绑定
 * ========================================================================== */
(function () {
  'use strict';
  const CFG = window.RM;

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
    if (diff < 0) return '刚刚';
    const min = Math.floor(diff / 60000);
    if (min < 1) return '刚刚';
    if (min < 60) return min + ' 分钟前';
    const hour = Math.floor(min / 60);
    if (hour < 24) return hour + ' 小时前';
    const day = Math.floor(hour / 24);
    if (day === 1) return '昨天';
    if (day < 7) return day + ' 天前';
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
    spark: '<path d="M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5L18 18M18 6l-2.5 2.5M8.5 15.5L6 18"/>',
    comment: '<path d="M21 12a8 8 0 0 1-8 8H7l-4 3v-6.5A8 8 0 0 1 11 4h2a8 8 0 0 1 8 8Z"/>',
    eye: '<path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/>',
    search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.6-3.6"/>',
    arrow: '<path d="M5 12h14M13 6l6 6-6 6"/>',
    close: '<path d="M6 6l12 12M18 6L6 18"/>',
    check: '<path d="M4 12l5 5L20 6"/>',
    x: '<path d="M7 7l10 10M17 7L7 17"/>',
    rocket: '<path d="M12 3c3 1 5 4 5 8l-2.5 5.5L12 15l-2.5 1.5L7 11c0-4 2-7 5-8Z"/><path d="M9.5 16.5 7 19M14.5 16.5 17 19"/><circle cx="12" cy="9" r="1.6"/>',
    orbit: '<circle cx="12" cy="12" r="3"/><ellipse cx="12" cy="12" rx="10" ry="4.6" transform="rotate(-24 12 12)"/>',
    ticket: '<path d="M3 8.5A2.5 2.5 0 0 1 5.5 6h13A2.5 2.5 0 0 1 21 8.5v1a2.5 2.5 0 0 0 0 5v1A2.5 2.5 0 0 1 18.5 18h-13A2.5 2.5 0 0 1 3 15.5v-1a2.5 2.5 0 0 0 0-5Z"/><path d="M12 7v10" stroke-dasharray="2 3"/>',
    book: '<path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H19v15.5A2.5 2.5 0 0 0 16.5 21H6.5"/><path d="M4 5.5V18"/>',
    user: '<circle cx="12" cy="8" r="3.6"/><path d="M4.5 20a7.5 7.5 0 0 1 15 0"/>',
    logout: '<path d="M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3"/><path d="M10 8l-4 4 4 4M6 12h9"/>',
    grid: '<path d="M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z"/>',
    send: '<path d="M21 3 10.5 13.5M21 3l-6.5 18-4-8-8-4Z"/>',
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7.5V12l3.2 2"/>',
    star: '<path d="m12 4 2.6 5.5 6 .8-4.4 4.2 1.1 5.9L12 17.6 6.7 20.4l1.1-5.9L3.4 10.3l6-.8Z"/>',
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

  /* ---------------- 行星 ---------------- */
  function planet(seed, hue, size, opts) {
    opts = opts || {};
    const h = hash(seed);
    const variant = h % 3;
    const ring = opts.ring != null ? opts.ring : h % 4 === 0;
    const tone = (hue == null) ? (h % 360) : hue;
    const style = '--hue:' + tone + (size ? ';--size:' + size + 'px' : '');
    const cls = 'planet planet--v' + variant + (ring ? ' planet--ring' : '') + (opts.cls ? ' ' + opts.cls : '');
    return '<span class="' + cls + '" style="' + style + '" aria-hidden="true">' +
      '<span class="planet__surface"></span>' + (ring ? '<span class="planet__ring"></span>' : '') +
      '</span>';
  }

  /* ---------------- 状态徽章 ---------------- */
  function statusChip(post) {
    const s = post && post.status;
    if (s === 'pending') return '<span class="chip chip--pending">' + icon('clock') + '审核中</span>';
    if (s === 'rejected') return '<span class="chip chip--bad">' + icon('x') + '未通过</span>';
    return '<span class="chip chip--ok">' + icon('check') + '已上线</span>';
  }
  function galaxyChip(category, small) {
    const g = CFG.galaxyOf(category);
    return '<span class="chip chip--galaxy' + (small ? ' chip--sm' : '') + '" style="--hue:' + g.hue + '">' +
      '<span class="dot"></span>' + esc(g.name) + '星系</span>';
  }

  /* ---------------- 行星卡 ---------------- */
  function postCard(post, opts) {
    opts = opts || {};
    const g = post.galaxy || CFG.galaxyOf(post.category);
    const href = CFG.PATHS.post + '?id=' + encodeURIComponent(post.id);
    const book = post.book ? (post.book.name || '') : '';
    const author = post.book && post.book.author ? post.book.author : '';
    const orderStyle = (opts && typeof opts.i === 'number') ? ';--i:' + opts.i : '';
    return '' +
      '<article class="pcard" style="--hue:' + g.hue + orderStyle + '" data-id="' + esc(post.id) + '">' +
        '<a class="pcard__hit" href="' + href + '" aria-label="查看《' + esc(book) + '》的推荐语">' +
          '<span class="pcard__orb"><span class="pcard__orbit" aria-hidden="true"></span>' +
            planet(post.id, g.hue, 62) + '</span>' +
          '<span class="pcard__main">' +
            '<span class="pcard__top">' + galaxyChip(post.category, true) +
              (post.rank && opts.rank !== false ? '<span class="pcard__rank">NO.' + post.rank + '</span>' : '') +
            '</span>' +
            '<span class="pcard__book">《' + highlight(book, opts.q) + '》' + (author ? '<em>' + esc(author) + '</em>' : '') + '</span>' +
            '<span class="pcard__title">' + highlight(post.title, opts.q) + '</span>' +
            '<span class="pcard__excerpt">' + highlight(post.preview, opts.q) + '</span>' +
            '<span class="pcard__meta">' +
              '<span class="meta-item">' + icon('user') + esc(post.author.name) + '</span>' +
              '<span class="meta-item">' + icon('clock') + esc(timeText(post.time)) + '</span>' +
            '</span>' +
          '</span>' +
        '</a>' +
        '<div class="pcard__foot">' +
          '<button type="button" class="like js-like" data-pid="' + esc(post.id) + '"' +
            ' aria-label="点亮这颗行星，当前 ' + num(post.likeCount) + ' 次共鸣"' +
            (post.liked ? ' data-liked="1" aria-pressed="true"' : ' aria-pressed="false"') + '>' +
            icon('spark') + '<span class="like__num">' + num(post.likeCount) + '</span>' +
            '<span class="like__label">共鸣</span></button>' +
          '<a class="foot-link" href="' + href + '#comments">' + icon('comment') + num(post.commentCount) + ' 条观测记录</a>' +
          '<span class="foot-item">' + icon('eye') + num(post.viewCount) + '</span>' +
        '</div>' +
      '</article>';
  }

  /* ---------------- 评论 ---------------- */
  function commentItem(c) {
    return '' +
      '<li class="comment" data-cid="' + esc(c.id) + '">' +
        '<span class="comment__ava" aria-hidden="true">' + esc(String(c.author.name || '?').slice(0, 1)) + '</span>' +
        '<div class="comment__body">' +
          '<p class="comment__head"><b>' + esc(c.author.name) + '</b><time>' + esc(timeText(c.time)) + '</time>' +
            (c.status === 'pending' ? '<span class="chip chip--pending chip--xs">审核中</span>' : '') + '</p>' +
          '<p class="comment__text">' + esc(c.content) + '</p>' +
          '<button type="button" class="comment__like js-clike" data-cid="' + esc(c.id) + '"' +
            (c.liked ? ' data-liked="1" aria-pressed="true"' : ' aria-pressed="false"') + '>' +
            icon('spark') + '<span>' + num(c.likeCount) + '</span></button>' +
        '</div>' +
      '</li>';
  }

  /* ---------------- 星系卡 ---------------- */
  function galaxyCard(g, count, opts) {
    opts = opts || {};
    const active = opts.active ? ' is-active' : '';
    return '' +
      '<button type="button" class="gcard' + active + '" data-galaxy="' + esc(g.id) + '" style="--hue:' + g.hue + '">' +
        '<span class="gcard__neb" aria-hidden="true"></span>' +
        '<span class="gcard__body">' +
          '<span class="gcard__en">' + esc(g.en) + '</span>' +
          '<span class="gcard__name">' + esc(g.name) + '星系</span>' +
          '<span class="gcard__blurb">' + esc(g.blurb) + '</span>' +
        '</span>' +
        '<span class="gcard__count">' + (count == null ? '—' : num(count)) + ' 颗行星</span>' +
      '</button>';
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
      '<span class="empty__ico">' + icon(opts.icon || 'orbit') + '</span>' +
      '<p class="empty__title">' + esc(opts.title || '这里还没有行星') + '</p>' +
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
    el.innerHTML = '<span class="toast__ico">' + icon(kind === 'ok' ? 'check' : kind === 'error' || kind === 'warn' ? 'alert' : 'star') + '</span>' +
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
    if (openModal) openModal.close();
    const host = document.createElement('div');
    host.className = 'modal modal--' + (opts.tone || 'cyan');
    host.innerHTML = '<div class="modal__scrim" data-close="1"></div>' +
      '<div class="modal__panel" role="dialog" aria-modal="true" aria-label="' + esc(opts.title || '对话框') + '">' +
        '<button type="button" class="modal__x" data-close="1" aria-label="关闭">' + icon('close') + '</button>' +
        (opts.title ? '<h2 class="modal__title">' + esc(opts.title) + '</h2>' : '') +
        '<div class="modal__body"></div>' +
      '</div>';
    const body = host.querySelector('.modal__body');
    if (opts.body instanceof Node) body.appendChild(opts.body);
    else if (opts.body) body.innerHTML = opts.body;
    document.body.appendChild(host);
    document.documentElement.classList.add('is-locked');

    const prevFocus = document.activeElement;
    function close() {
      if (!host.isConnected) return;
      host.classList.remove('is-in');
      document.documentElement.classList.remove('is-locked');
      document.removeEventListener('keydown', onKey);
      setTimeout(function () { host.remove(); }, 240);
      if (openModal && openModal.el === host) openModal = null;
      if (prevFocus && prevFocus.focus) { try { prevFocus.focus(); } catch (e) {} }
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
    openModal = { el: host, close: close };
    requestAnimationFrame(function () {
      host.classList.add('is-in');
      const first = host.querySelector('.modal__body textarea, .modal__body button, .modal__body input, .modal__x');
      if (first) first.focus();
    });
    return openModal;
  }

  /* ---------------- 通用交互绑定 ---------------- */
  function paintAuth() {
    const auth = window.RM.auth;
    const user = auth ? auth.user() : null;
    document.querySelectorAll('.js-auth-label').forEach(function (el) {
      el.textContent = user ? user.name : '登录';
    });
    document.querySelectorAll('.js-auth-state').forEach(function (el) {
      el.setAttribute('data-state', user ? (user.role === 'reviewer' ? 'reviewer' : 'reader') : 'guest');
      el.classList.toggle('is-in', !!user);
    });
  }

  function bindChrome() {
    paintAuth();

    /* 星野画布：页面只要放 <canvas data-sky> 就会自动跑起来，参数用 data-* 调 */
    document.querySelectorAll('[data-sky]').forEach(function (canvas) {
      if (canvas.dataset.skyReady || !window.RM.fx) return;
      canvas.dataset.skyReady = '1';
      window.RM.fx.starfield(canvas, {
        density: Number(canvas.dataset.skyDensity || 0.0001),
        max: Number(canvas.dataset.skyMax || 200),
        parallax: Number(canvas.dataset.skyParallax || 0.1),
        hue: 210,
      });
    });
    if (window.RM.auth) window.RM.auth.onChange(paintAuth);
    document.querySelectorAll('[data-year]').forEach(function (el) { el.textContent = String(new Date().getFullYear()); });

    /* 顶部身份按钮：未登录 → 登录；已登录 → 账号卡片（含退出） */
    document.addEventListener('click', function (e) {
      const el = e.target.closest('.js-auth');
      if (!el) return;
      e.preventDefault();
      const auth = window.RM.auth;
      const user = auth.user();
      if (!user) { auth.login(); return; }
      const box = document.createElement('div');
      box.className = 'account-card';
      box.innerHTML =
        '<p class="account-card__name">' + esc(user.name) + '</p>' +
        '<p class="account-card__role">' + (user.role === 'reviewer' ? '审核人' : '投稿人 · 可投稿与点赞') + '</p>' +
        '<div class="account-card__acts">' +
          '<button type="button" class="btn btn--ghost btn--sm" data-act="logout">退出登录</button>' +
        '</div>';
      const m = modal({ title: '观测员身份', body: box });
      box.addEventListener('click', function (ev) {
        if (ev.target.closest('[data-act="logout"]')) {
          auth.logout();
          m.close();
          toast('已退出观测站', 'info');
        }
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
    postCard: postCard,
    commentItem: commentItem,
    galaxyCard: galaxyCard,
    skeleton: skeleton,
    empty: empty,
    toast: toast,
    modal: modal,
    bindChrome: bindChrome,
    paintAuth: paintAuth,
  };
})();
