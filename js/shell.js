/* ==========================================================================
 * shell.js —— 全站常驻播放器外壳（跨页面音乐不中断）
 *
 * 静态站点是多页的：每点一个链接，浏览器会换掉整个 document，<audio> 和
 * Web Audio 的 AudioContext 也会跟着销毁。这个文件把「播放器」留在最外层：
 *
 *   顶层窗口（shell）
 *   ├── iframe（当前页面，正常加载 / 正常执行所有页面脚本）
 *   ├── 底部播放条 / 播放详情（music.js，只在顶层初始化）
 *   └── 顶部细进度线 + 页面标题 / URL 同步
 *
 * 链接点击由 iframe 内的 shell.js 捕获后 postMessage 给顶层，顶层用
 * history.pushState 记账、用 location.replace 换 iframe 的内容，所以：
 *   - 音乐永远不中断（顶层 document 不换）；
 *   - 地址栏、前进/后退、刷新、深链都还是普通页面的行为；
 *   - 页面脚本无需改写：iframe 里就是一次普通的整页加载。
 *
 * 降级：file://、?noshell=1、被别的站点 iframe 嵌入时都不启用外壳，
 * 页面按原来的多页方式工作（音乐只在当前页播放）。
 * ========================================================================== */
(function () {
  'use strict';

  var isTop = window.top === window.self;

  /* ====================================================================
   * 一、在 iframe 里：把站内链接交给顶层，自己只负责正常显示
   * ==================================================================== */
  if (!isTop) {
    setupFrame();
    return;
  }

  /* ====================================================================
   * 二、在最外层：判断要不要启用外壳
   * ==================================================================== */
  var params = null;
  try { params = new URLSearchParams(window.location.search); } catch (e) { params = null; }
  var disabled = location.protocol === 'file:' ||
    (params && params.has('noshell')) ||
    window.__RM_SHELL_DISABLED__ === true;

  if (disabled) {
    window.__RM_SHELL_TOP__ = false;
    return;
  }
  window.__RM_SHELL_TOP__ = true;

  var frame = null;
  var routeBar = null;
  var shellStyle = null;
  var currentUrl = location.href;
  var frameScroll = 0;
  var pendingRestore = 0;
  var pendingNav = false;
  var lastTitle = '';
  var pollTimer = 0;
  var bodyObserver = null;
  var observedDoc = null;
  var hideBarTimer = 0;
  var ready = false;

  function rm() { return window.RM || {}; }

  function onReady(fn) {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', fn, { once: true });
    else fn();
  }

  function injectStyle() {
    if (document.getElementById('rm-shell-style')) return;
    shellStyle = document.createElement('style');
    shellStyle.id = 'rm-shell-style';
    shellStyle.textContent = [
      'html.rm-shell,html.rm-shell body{height:100%!important;min-height:0!important;overflow:hidden!important;}',
      'html.rm-shell body{display:block!important;margin:0!important;padding:0!important;background:#f8f3e7!important;}',
      'html.rm-shell body::before,html.rm-shell body::after{display:none!important;}',
      'html.rm-shell body>*:not(.rm-shell-frame):not(.music-dock):not(.music-player):not(.rm-shell-ui){display:none!important;}',
      'html.rm-shell .rm-shell-frame{position:fixed;left:0;top:0;width:100%;height:100%;border:0;display:block;background:#f8f3e7;z-index:1;}',
      'html.rm-shell .rm-routebar{position:fixed;left:0;top:0;width:100%;height:2px;z-index:150;pointer-events:none;',
      'background:linear-gradient(90deg,transparent 0%,hsl(38 64% 46%) 38%,hsl(38 74% 52%) 62%,transparent 100%);',
      'transform:scaleX(0);transform-origin:0 50%;opacity:0;transition:transform .9s cubic-bezier(.2,.8,.2,1),opacity .2s ease;}',
      'html.rm-shell .rm-routebar.is-on{transform:scaleX(1);opacity:1;}',
      'html.rm-shell .rm-routebar.is-done{opacity:0;transition:opacity .24s ease;}',
      'html.rm-shell .rm-shell-fallback{position:fixed;left:50%;bottom:calc(96px + env(safe-area-inset-bottom));z-index:160;',
      'transform:translateX(-50%);max-width:min(92vw,420px);padding:10px 14px;border:1px solid hsl(38 32% 62%);border-radius:10px;',
      'background:#fffdf7;color:#221d16;font:13px/1.6 "Noto Sans SC",system-ui,sans-serif;text-align:center;box-shadow:0 12px 30px -18px rgb(72 52 24/.6);}',
      'html.rm-shell .rm-shell-fallback a{color:#7a4b1e;text-decoration:underline;}',
      '@media (prefers-reduced-motion: reduce){html.rm-shell .rm-routebar{transition:none!important;}}'
    ].join('');
    (document.head || document.documentElement).appendChild(shellStyle);
  }

  function fitFrame() {
    if (!frame) return;
    var vv = window.visualViewport;
    var h = vv ? vv.height : window.innerHeight;
    var top = vv ? vv.offsetTop : 0;
    if (!isFinite(h) || h < 80) h = window.innerHeight || 600;
    frame.style.height = Math.round(h) + 'px';
    frame.style.top = Math.round(top) + 'px';
  }

  function showBar() {
    if (!routeBar) return;
    if (hideBarTimer) { clearTimeout(hideBarTimer); hideBarTimer = 0; }
    routeBar.classList.remove('is-done');
    routeBar.classList.add('is-on');
  }

  function hideBar() {
    if (!routeBar) return;
    if (hideBarTimer) clearTimeout(hideBarTimer);
    hideBarTimer = setTimeout(function () {
      hideBarTimer = 0;
      routeBar.classList.remove('is-on');
      routeBar.classList.add('is-done');
    }, 160);
  }

  function saveScroll() {
    if (!history.state || history.state.__rm !== 1) return;
    try {
      var st = history.state;
      st.scrollY = frameScroll || 0;
      history.replaceState(st, '', location.href);
    } catch (e) { /* 忽略 */ }
  }

  function go(url, push) {
    if (!frame || !url) return;
    if (push) {
      saveScroll();
      try {
        history.pushState({ __rm: 1, url: url, scrollY: 0 }, '', url);
      } catch (e) {
        location.href = url;
        return;
      }
    }
    frameScroll = 0;
    pendingRestore = 0;
    pendingNav = true;
    showBar();
    try {
      frame.contentWindow.location.replace(url);
    } catch (e) {
      frame.src = url;
    }
  }

  function syncMeta(doc, href) {
    if (!doc) return;
    if (doc.title && doc.title !== lastTitle) {
      lastTitle = doc.title;
      document.title = doc.title;
      if (frame) frame.title = doc.title;
    }
    setMeta('name', 'description', pickAttr(doc, 'meta[name="description"]', 'content'));
    setLink('canonical', pickAttr(doc, 'link[rel="canonical"]', 'href'), href);
    setMeta('property', 'og:title', pickAttr(doc, 'meta[property="og:title"]', 'content'));
    setMeta('property', 'og:description', pickAttr(doc, 'meta[property="og:description"]', 'content'));
    setMeta('property', 'og:url', href);
    setMeta('name', 'twitter:card', pickAttr(doc, 'meta[name="twitter:card"]', 'content'));
  }

  function pickAttr(doc, selector, attr) {
    var el = doc.querySelector(selector);
    return el ? el.getAttribute(attr) || '' : '';
  }

  function setMeta(attrName, key, value) {
    if (value == null) return;
    var el = document.querySelector('meta[' + attrName + '="' + key + '"]');
    if (!el) {
      el = document.createElement('meta');
      el.setAttribute(attrName, key);
      document.head.appendChild(el);
    }
    el.setAttribute('content', String(value));
  }

  function setLink(rel, value, fallback) {
    var el = document.querySelector('link[rel="' + rel + '"]');
    if (!value) value = fallback || '';
    if (el && value) el.setAttribute('href', value);
  }

  function syncBody(doc) {
    if (!doc || !doc.body) return;
    var cls = doc.body.className || '';
    if (document.body.className !== cls) document.body.className = cls;
  }

  function syncDock(doc) {
    if (!doc || !doc.documentElement) return;
    var dock = document.querySelector('[data-music-dock]');
    var h = dock ? Math.round(dock.getBoundingClientRect().height) : 0;
    if (h > 0) {
      doc.documentElement.style.setProperty('--music-dock-h', h + 'px');
      doc.documentElement.classList.add('has-music-dock');
    } else {
      doc.documentElement.classList.remove('has-music-dock');
    }
  }

  function syncFrame() {
    if (!frame) return;
    var doc = null;
    try { doc = frame.contentDocument; } catch (e) { doc = null; }
    if (!doc || !doc.body) return;
    syncBody(doc);
    syncDock(doc);
    if (doc.title && doc.title !== lastTitle) {
      lastTitle = doc.title;
      document.title = doc.title;
      if (frame) frame.title = doc.title;
    }
    // 播放详情打开时把 iframe 设为 inert：焦点留在对话框里，触控也不会穿透
    try {
      if (document.documentElement.classList.contains('is-music-open')) frame.setAttribute('inert', '');
      else frame.removeAttribute('inert');
    } catch (e) { /* 老浏览器忽略 */ }
  }

  function restoreScroll(win) {
    if (!pendingRestore) return;
    var y = pendingRestore;
    pendingRestore = 0;
    var tries = 0;
    function apply() {
      tries += 1;
      try { win.scrollTo(0, y); } catch (e) { /* 忽略 */ }
      if (tries < 3) setTimeout(apply, tries === 1 ? 80 : 260);
    }
    apply();
  }

  function onFrameLoad() {
    if (!frame || !ready) return;
    var win = frame.contentWindow;
    var doc = null;
    try { doc = win.document; } catch (e) {
      // 跨域页面：把它提到顶层，别把外站困在 iframe 里
      try { location.assign(frame.src || win.location.href); } catch (err) { /* 忽略 */ }
      return;
    }
    if (!doc || !doc.body || doc.URL === 'about:blank') return;

    var href = '';
    try { href = win.location.href; } catch (e) { href = ''; }
    if (!href || href === 'about:blank') return;

    if (href !== location.href) {
      try {
        var st = history.state && history.state.__rm === 1 ? history.state : { __rm: 1, scrollY: 0 };
        st.url = href;
        history.replaceState(st, '', href);
      } catch (e) { /* 忽略 */ }
    }
    currentUrl = href;
    pendingNav = false;
    hideBar();
    syncMeta(doc, href);
    syncBody(doc);
    syncDock(doc);
    observeBody(doc);
    restoreScroll(win);
    fitFrame();

    // bfcache 返回：再对一次 URL / 标题 / 页面类
    try {
      if (!win.__rmShellPageShow) {
        win.__rmShellPageShow = true;
        win.addEventListener('pageshow', function () {
          var d = null;
          try { d = win.document; } catch (e) { return; }
          var h = '';
          try { h = win.location.href; } catch (e) { h = ''; }
          if (h && h !== location.href) {
            try {
              var s = history.state && history.state.__rm === 1 ? history.state : { __rm: 1, scrollY: 0 };
              s.url = h;
              history.replaceState(s, '', h);
            } catch (e) { /* 忽略 */ }
          }
          if (d) { syncMeta(d, h); syncBody(d); syncDock(d); }
        });
      }
    } catch (e) { /* 忽略 */ }
  }

  function observeBody(doc) {
    if (!doc || !doc.body) return;
    if (observedDoc === doc) return;
    if (bodyObserver) { bodyObserver.disconnect(); bodyObserver = null; }
    observedDoc = doc;
    try {
      bodyObserver = new MutationObserver(function () {
        syncBody(doc);
        syncDock(doc);
      });
      bodyObserver.observe(doc.body, { attributes: true, attributeFilter: ['class'] });
    } catch (e) { bodyObserver = null; }
  }

  function onMessage(e) {
    if (!frame || e.source !== frame.contentWindow) return;
    var d = e.data;
    if (!d || typeof d !== 'object' || !d.__rm) return;
    if (d.__rm === 'navigate' && typeof d.url === 'string') {
      go(d.url, true);
    } else if (d.__rm === 'external' && typeof d.url === 'string') {
      location.assign(d.url);
    } else if (d.__rm === 'hash') {
      try {
        var u = new URL(location.href);
        u.hash = typeof d.hash === 'string' ? d.hash : '';
        history.replaceState(history.state, '', u.href);
      } catch (err) { /* 忽略 */ }
    } else if (d.__rm === 'scroll') {
      frameScroll = Number(d.y) || 0;
    }
  }

  function onPopState(e) {
    if (!frame) return;
    var st = e.state || {};
    var url = typeof st.url === 'string' ? st.url : location.href;
    frameScroll = 0;
    pendingRestore = Number(st.scrollY) || 0;
    pendingNav = true;
    showBar();
    try {
      frame.contentWindow.location.replace(url);
    } catch (err) {
      frame.src = url;
    }
  }

  function init() {
    injectStyle();
    document.documentElement.classList.add('rm-shell');

    routeBar = document.createElement('div');
    routeBar.className = 'rm-shell-ui rm-routebar';
    routeBar.setAttribute('aria-hidden', 'true');
    document.body.appendChild(routeBar);

    frame = document.createElement('iframe');
    frame.className = 'rm-shell-frame';
    frame.title = document.title || 'COSMO 读书月';
    frame.setAttribute('allow', 'autoplay; fullscreen');
    frame.setAttribute('referrerpolicy', 'same-origin');
    document.body.appendChild(frame);

    currentUrl = location.href;
    try { history.replaceState({ __rm: 1, url: currentUrl, scrollY: 0 }, '', currentUrl); } catch (e) { /* 忽略 */ }
    ready = true;

    frame.addEventListener('load', onFrameLoad);
    try {
      if (frame.contentWindow) frame.contentWindow.location.replace(currentUrl);
      else frame.src = currentUrl;
    } catch (e) { frame.src = currentUrl; }

    window.addEventListener('message', onMessage);
    window.addEventListener('popstate', onPopState);
    window.addEventListener('resize', fitFrame, { passive: true });
    window.addEventListener('orientationchange', fitFrame, { passive: true });
    if (window.visualViewport) {
      window.visualViewport.addEventListener('resize', fitFrame, { passive: true });
      window.visualViewport.addEventListener('scroll', fitFrame, { passive: true });
    }

    fitFrame();
    pollTimer = window.setInterval(syncFrame, 500);
    window.addEventListener('pagehide', function () {
      if (pollTimer) { clearInterval(pollTimer); pollTimer = 0; }
    });
    // 兜底提示：iframe 12 秒还没出现在 DOM 里，给一个直接打开的入口
    setTimeout(function () {
      try {
        if (!frame.contentDocument || !frame.contentDocument.body) {
          if (document.querySelector('.rm-shell-fallback')) return;
          var note = document.createElement('div');
          note.className = 'rm-shell-ui rm-shell-fallback';
          var direct = '';
          try {
            var u = new URL(location.href);
            u.searchParams.set('noshell', '1');
            u.hash = '';
            direct = u.href;
          } catch (e) { direct = location.href; }
          note.innerHTML = '页面加载得有点慢，<a href="' + escapeHtml(direct) + '">直接打开这一页</a>';
          document.body.appendChild(note);
        }
      } catch (e) { /* 忽略 */ }
    }, 12000);
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  /* ====================================================================
   * 三、iframe 侧：正常页面 + 链接转交
   * ==================================================================== */
  function setupFrame() {
    var RM = window.RM = window.RM || {};
    RM.__frame = true;
    window.__RM_SHELL_FRAME__ = true;
    var origin = location.origin;

    function isPageLink(url) {
      if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
      if (url.origin !== location.origin) return false;
      var path = url.pathname;
      if (path.charAt(path.length - 1) === '/') return true;
      var last = path.split('/').pop() || '';
      if (!last) return true;
      if (/\.html?$/i.test(last)) return true;
      if (last.indexOf('.') === -1) return true; // 无扩展名的站内路由
      return false;
    }

    document.addEventListener('click', function (e) {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      var a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
      if (!a) return;
      if (a.target && a.target !== '_self') return;
      if (a.hasAttribute('download')) return;
      var raw = a.getAttribute('href') || '';
      if (!raw || raw.charAt(0) === '#') return;
      var url = null;
      try { url = new URL(a.href, location.href); } catch (err) { return; }
      if (url.origin !== location.origin) {
        if (url.protocol === 'http:' || url.protocol === 'https:') {
          e.preventDefault();
          try { parent.postMessage({ __rm: 'external', url: url.href }, origin); } catch (err) { /* 忽略 */ }
        }
        return;
      }
      if (!isPageLink(url)) return;
      if (url.pathname === location.pathname && url.search === location.search) return; // 同页：锚点交给浏览器
      e.preventDefault();
      try { parent.postMessage({ __rm: 'navigate', url: url.href }, origin); } catch (err) { /* 忽略 */ }
    }, false);

    window.addEventListener('hashchange', function () {
      try { parent.postMessage({ __rm: 'hash', hash: location.hash, url: location.href }, origin); } catch (e) { /* 忽略 */ }
    });

    var scrollTimer = 0;
    window.addEventListener('scroll', function () {
      if (scrollTimer) return;
      scrollTimer = window.setTimeout(function () {
        scrollTimer = 0;
        try { parent.postMessage({ __rm: 'scroll', y: window.scrollY || 0 }, origin); } catch (e) { /* 忽略 */ }
      }, 120);
    }, { passive: true });
  }

  onReady(init);
})();
