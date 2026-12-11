/* ==========================================================================
 * book.js —— 第五章 · 查书（book.html）
 *
 * 一件事：让游客能查一本书，站里没收录也能看到百科摘要。
 *
 * 两条腿：
 *   1) 百科检索：fetch('/api/book?q=…')（同源 Pages Function 代理百度百科，
 *      浏览器直连会被 CORS 与人机验证挡住，所以走后端）。代理没接上或返回失败时，
 *      页面给明确的说明和「重试」按钮，不降级成本地兜底数据。
 *   2) 站内匹配：通过 RM.api.feed({sort:'new',page:1..5}) 拉站内书评，
 *      命中书名 / 作者就给「站内已有 N 篇书评」+ 可点的书评列表。
 *      接口连不上时只提示「站内书目暂时取不到」，不影响百科结果本身。
 *
 * 约定（agent.md 7 / 8 / 11 / 12）：
 *   - 只用 RM.api 取站内数据，不自己 fetch feed.json；
 *   - 插进 DOM 的文字一律 textContent / createElement，不用 innerHTML 拼用户内容；
 *   - 不写死任何域名，接口只用同源相对路径；
 *   - 空态 / 骨架 / 提示条复用 components.css 的 .empty / .skel-card / .notice / .toast。
 * ========================================================================== */
(function () {
  'use strict';
  if (window.__RM_SHELL_TOP__) return;

  /* ---------------- 常量 ---------------- */
  /* 后端百科代理的路径（相对 API_BASE，由 js/api.js 的 bookSearch 统一发请求） */
  const API_URL = '/api/book';
  const HIST_KEY = 'rm-book-hist';
  const HIST_MAX = 8;
  const Q_MAX = 60;
  const SITE_MAX = 3;          // 每张词条卡最多列 3 篇站内书评
  const FEED_PAGES = [1, 2, 3, 4, 5];

  const SUGGEST_KEYS = ['dune', 'threeBody', 'toLive', 'sapiens'];

  const el = {};
  const state = {
    q: '',                 // 当前输入框里的词
    searching: false,
    siteReady: false,      // 站内书目是否已经取到（失败为 true 且 site=null）
    site: null,            // Map: 归一化书名 → [{id,title,book,author}]
    lastItems: [],
  };

  /* ---------------- 小工具 ---------------- */
  function $(id) { return document.getElementById(id); }

  function copy(path, vars) {
    return window.RM.copy('book.runtime.' + path, '', vars);
  }

  function suggestedQueries() {
    return SUGGEST_KEYS.map(function (key) { return copy('suggestions.' + key); }).filter(Boolean);
  }

  function make(tag, cls, value) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (value != null) n.textContent = String(value);
    return n;
  }

  /* 图标：svg 是 ui.js 里写死的常量字符串，不含用户内容，可以走 innerHTML */
  function icon(name, cls) {
    const span = document.createElement('span');
    if (cls) span.className = cls;
    const ui = window.RM && window.RM.ui;
    if (ui && typeof ui.icon === 'function') {
      const box = document.createElement('span');
      box.innerHTML = ui.icon(name);
      while (box.firstChild) span.appendChild(box.firstChild);
    }
    return span;
  }

  function toast(msg, kind) {
    if (window.RM && window.RM.ui && window.RM.ui.toast) window.RM.ui.toast(msg, kind || 'info');
  }

  /* 参数清洗：与 Function 端保持一致（去控制字符、合并空白、限 60 字） */
  function cleanQ(raw) {
    let s = String(raw == null ? '' : raw);
    s = s.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028\u2029]/g, ' ');
    s = s.replace(/\s+/g, ' ').trim();
    const chars = Array.from(s);
    if (chars.length > Q_MAX) s = chars.slice(0, Q_MAX).join('').trim();
    return s;
  }

  /* 书名归一化：去书名号、空格、标点，全角转半角，小写 */
  function norm(s) {
    return String(s == null ? '' : s)
      .replace(/[《》〈〉「」『』【】()（）\[\]·・:：,，.。!！?？、'"“”‘’\s\-—_/]/g, '')
      .replace(/[\uff01-\uff5e]/g, function (c) {
        return String.fromCharCode(c.charCodeAt(0) - 0xfee0);
      })
      .toLowerCase();
  }

  /* ======================================================================
   * 一、搜索历史（localStorage rm-book-hist，最多 8 条）
   * ==================================================================== */
  function readHist() {
    let list = [];
    try {
      const raw = window.localStorage.getItem(HIST_KEY);
      const data = raw ? JSON.parse(raw) : null;
      if (Array.isArray(data)) {
        list = data.filter(function (s) { return typeof s === 'string' && s.trim(); }).slice(0, HIST_MAX);
      }
    } catch (e) { list = []; }
    return list;
  }

  function writeHist(list) {
    try { window.localStorage.setItem(HIST_KEY, JSON.stringify(list.slice(0, HIST_MAX))); } catch (e) { /* 隐私模式忽略 */ }
  }

  function pushHist(q) {
    const key = q.toLowerCase();
    const list = readHist().filter(function (s) { return s.toLowerCase() !== key; });
    list.unshift(q);
    writeHist(list);
    paintHist();
  }

  function paintHist() {
    if (!el.hist || !el.histList) return;
    const list = readHist();
    el.histList.textContent = '';
    if (!list.length) {
      el.hist.hidden = true;
      return;
    }
    el.hist.hidden = false;
    list.forEach(function (q) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'bk-hist__item';
      btn.setAttribute('data-q', q);
      btn.appendChild(icon('search'));
      btn.appendChild(make('span', '', q));
      btn.title = copy('history.repeat', { query: q });
      el.histList.appendChild(btn);
    });
  }

  /* ======================================================================
   * 二、站内 60 本书：RM.API.feed 分页拉全，建「书名 → 书评」索引
   * ==================================================================== */
  function addIndex(map, key, post) {
    const k = norm(key);
    if (!k || k.length < 2) return;
    if (!map.has(k)) map.set(k, []);
    const arr = map.get(k);
    // 同一篇只记一次
    if (!arr.some(function (p) { return String(p.id) === String(post.id); })) arr.push(post);
  }

  function buildSiteIndex(posts) {
    const map = new Map();
    posts.forEach(function (p) {
      const books = Array.isArray(p.books) && p.books.length ? p.books : (p.book ? [p.book] : []);
      books.forEach(function (b) {
        if (!b) return;
        addIndex(map, b.name, p);
        if (b.author) addIndex(map, b.author, p);
        if (b.isbn) addIndex(map, b.isbn, p);
      });
    });
    return map;
  }

  async function loadSite() {
    const api = window.RM && window.RM.api;
    if (!api || typeof api.feed !== 'function') {
      state.siteReady = true;
      state.site = null;
      return;
    }
    /* 先探第 1 页：连不上就不要再打 4 个请求（真后端挂掉时每个请求还会重试一次，
     * 白白在控制台留一串 ERR_NAME_NOT_RESOLVED）。 */
    let first = null;
    try {
      first = await api.feed({ sort: 'new', page: 1 });
    } catch (err) {
      first = null;
    }
    if (!first || !Array.isArray(first.items)) {
      state.siteReady = true;
      state.site = null;
      return;
    }
    const rest = await Promise.all(FEED_PAGES.slice(1).map(function (n) {
      return api.feed({ sort: 'new', page: n }).catch(function () { return null; });
    }));
    const pages = [first].concat(rest);
    const posts = [];
    pages.forEach(function (res) {
      if (!res || !Array.isArray(res.items)) return;
      res.items.forEach(function (p) {
        if (!p || p.status !== 'approved') return;
        posts.push(p);
      });
    });
    state.siteReady = true;
    state.site = buildSiteIndex(posts);
  }

  /* 一本书在站内的命中：先精确，再互相包含（≥2 字，避免「三体」命中「三体2」以外的噪声） */
  function findSitePosts(word) {
    if (!state.site) return [];
    const key = norm(word);
    if (!key || key.length < 2) return [];
    const exact = state.site.get(key);
    if (exact && exact.length) return exact;
    const out = [];
    const seen = Object.create(null);
    state.site.forEach(function (arr, k) {
      if (k.length < 2) return;
      if (k.indexOf(key) < 0 && key.indexOf(k) < 0) return;
      arr.forEach(function (p) {
        if (seen[String(p.id)]) return;
        seen[String(p.id)] = true;
        out.push(p);
      });
    });
    return out;
  }

  /* ======================================================================
   * 三、取数据：走后端 /api/book（百度百科代理）
   * ==================================================================== */
  /* 返回三种：
   *   {ok:true, items}                     —— 代理成功
   *   {ok:false, reason:'blocked'|'timeout'|'empty'} —— 代理活着，但百科那边没给结果
   *   null                                 —— 代理本身不存在 / 连不上（后端没部署、网络断了）
   * 后两种都显示说明和「重试」，不生成任何占位内容。 */
  async function fetchBook(q) {
    if (window.RM && RM.api && typeof RM.api.bookSearch === 'function') {
      return RM.api.bookSearch(q);
    }
    /* 兜底：api.js 没加载时仍按契约请求一次（正常情况下不会走到） */
    const url = API_URL + '?q=' + encodeURIComponent(q);
    try {
      const res = await fetch(url, { headers: { Accept: 'application/json' }, cache: 'no-store' });
      if (!res.ok && res.status !== 400) return null;
      const json = await res.json();
      return json && typeof json.ok === 'boolean' ? json : null;
    } catch (err) { return null; }
  }

  /* ======================================================================
   * 四、渲染
   * ==================================================================== */
  function clearResults() {
    if (el.list) el.list.textContent = '';
  }

  function showState(node) {
    if (!el.state) return;
    el.state.textContent = '';
    el.state.hidden = !node;
    if (node) el.state.appendChild(node);
  }

  function skeleton() {
    const box = make('div', 'bk-skel');
    for (let i = 0; i < 2; i++) {
      const card = make('div', 'skel-card');
      card.setAttribute('aria-hidden', 'true');
      card.appendChild(make('span', 'skel skel--orb'));
      card.appendChild(make('span', 'skel skel--line'));
      card.appendChild(make('span', 'skel skel--line'));
      card.appendChild(make('span', 'skel skel--line skel--short'));
      box.appendChild(card);
    }
    const live = make('p', 'sr-only', copy('search.loadingStatus'));
    live.setAttribute('role', 'status');
    box.appendChild(live);
    return box;
  }

  function emptyNode(opts) {
    opts = opts || {};
    const box = make('div', 'empty bk-empty');
    box.appendChild(icon(opts.icon || 'search', 'empty__ico'));
    box.appendChild(make('p', 'empty__title', opts.title || copy('search.initialTitle')));
    if (opts.desc) box.appendChild(make('p', 'empty__desc', opts.desc));
    if (opts.suggests && opts.suggests.length) {
      const row = make('div', 'tag-row');
      row.style.justifyContent = 'center';
      opts.suggests.forEach(function (q) {
        const btn = make('button', 'chip', q);
        btn.type = 'button';
        btn.setAttribute('data-q', q);
        row.appendChild(btn);
      });
      box.appendChild(row);
    }
    if (opts.act && opts.label) {
      const btn = make('button', 'btn btn--ghost', opts.label);
      btn.type = 'button';
      btn.setAttribute('data-act', opts.act);
      box.appendChild(btn);
    } else if (opts.href && opts.label) {
      const a = make('a', 'btn btn--ghost', opts.label);
      a.href = opts.href;
      box.appendChild(a);
    }
    return box;
  }

  function noticeNode(tone, title, message, acts) {
    const box = make('div', 'notice' + (tone ? ' notice--' + tone : ''));
    box.appendChild(icon('alert'));
    const body = make('div');
    if (title) body.appendChild(make('p', 'notice__title', title));
    if (message) body.appendChild(make('p', '', message));
    if (acts && acts.length) {
      const row = make('div', 'bk-notice__acts');
      acts.forEach(function (a) {
        const node = make(a.href ? 'a' : 'button', 'btn btn--sm' + (a.primary ? ' btn--primary' : ''), a.label);
        if (a.href) node.href = a.href;
        else {
          node.type = 'button';
          if (a.act) node.setAttribute('data-act', a.act);
        }
        row.appendChild(node);
      });
      body.appendChild(row);
    }
    box.appendChild(body);
    return box;
  }

  function encyclopediaHref(item) {
    try {
      const url = new URL(item.url);
      if (url.protocol === 'https:' || url.protocol === 'http:') return url.href;
    } catch (e) { /* 无有效外链时按词条名查阅 */ }
    return 'https://baike.baidu.com/item/' + encodeURIComponent(item.title || state.q);
  }

  /* 一张词条卡 */
  function hitCard(item, index) {
    const li = make('li', 'bk-hit');

    const top = make('div', 'bk-hit__top');
    top.appendChild(make('span', 'bk-hit__no', String(index + 1 < 10 ? '0' : '') + (index + 1)));
    top.appendChild(make('h3', 'bk-hit__title', item.title || state.q));
    li.appendChild(top);

    const summary = make('p', 'bk-hit__summary' + (item.summary ? '' : ' is-empty'),
      item.summary || copy('hit.noSummary'));
    li.appendChild(summary);

    /* 站内命中 */
    const posts = findSitePosts(item.title || state.q);
    if (posts.length) {
      const block = make('div', 'bk-hit__site');
      const head = make('p', 'bk-hit__site-head');
      head.appendChild(icon('book'));
      head.appendChild(make('span', '', copy('hit.siteCount', { count: posts.length })));
      block.appendChild(head);

      const ul = make('ul', 'bk-hit__posts');
      posts.slice(0, SITE_MAX).forEach(function (p) {
        const row = make('li');
        const a = document.createElement('a');
        a.href = 'post.html?id=' + encodeURIComponent(p.id);
        a.appendChild(icon('arrow'));
        const bookName = (p.book && p.book.name) || item.title || '';
        const t = make('span', 'bk-hit__ptitle');
        t.appendChild(make('b', '', copy('hit.bookTitle', { book: bookName })));
        if (p.title) t.appendChild(document.createTextNode(copy('hit.reviewTitle', { title: p.title })));
        a.appendChild(t);
        row.appendChild(a);
        ul.appendChild(row);
      });
      block.appendChild(ul);

      if (posts.length > SITE_MAX) {
        const more = make('a', 'bk-hit__more', copy('hit.more', { count: posts.length - SITE_MAX }));
        more.href = 'explore.html?q=' + encodeURIComponent(item.title || state.q);
        block.appendChild(more);
      }
      li.appendChild(block);
    } else if (state.site) {
      /* 站内书目取到了，但这本书没人写过 */
      const none = make('div', 'bk-hit__none');
      none.appendChild(icon('book'));
      const span = make('span', '', copy('hit.noReviews') + ' ');
      const a = make('a', '', copy('hit.submit'));
      a.href = 'submit.html';
      span.appendChild(a);
      none.appendChild(span);
      li.appendChild(none);
    }

    const foot = make('div', 'bk-hit__foot');
    foot.appendChild(make('span', 'bk-hit__src', copy('hit.source')));
    const link = make('a', 'btn btn--sm bk-hit__link', copy('hit.openSource'));
    link.href = encyclopediaHref(item);
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.appendChild(icon('arrow'));
    foot.appendChild(link);
    li.appendChild(foot);

    return li;
  }

  /* 站内书目取不到时的提示（真后端连不上，不报错、不空屏） */
  function siteDownNotice() {
    return noticeNode('warn', copy('errors.siteTitle'), copy('errors.siteDescription'), [
      { href: 'explore.html', label: copy('actions.explore') },
    ]);
  }

  /* 单独一块：站内书目失败只在结果上方提示一次，不影响百科结果本身 */
  function paintSiteDown() {
    const host = el.siteDown;
    if (!host) return;
    host.textContent = '';
    if (state.siteReady && !state.site) host.appendChild(siteDownNotice());
  }

  function paintMeta(count) {
    if (el.meta) el.meta.textContent = count ? copy('search.resultCount', { count: count }) : '';
  }

  function renderItems(items) {
    clearResults();
    state.lastItems = items;
    const list = el.list;
    if (!list) return;
    items.forEach(function (item, i) { list.appendChild(hitCard(item, i)); });
    paintMeta(items.length);
  }

  function paintMode() {
    if (!el.mode) return;
    el.mode.textContent = window.RM.copy('book.search.mode', '');
    el.mode.setAttribute('data-mode', 'live');
  }

  /* ======================================================================
   * 五、搜索主流程
   * ==================================================================== */
  function setBusy(busy) {
    state.searching = busy;
    if (el.go) {
      el.go.disabled = busy;
      el.go.textContent = busy ? copy('search.busy') : copy('search.submit');
    }
    if (el.input) el.input.setAttribute('aria-busy', busy ? 'true' : 'false');
  }

  async function search(raw) {
    const q = cleanQ(raw);
    if (!q) {
      toast(copy('search.queryRequired'), 'warn');
      if (el.input) el.input.focus();
      return;
    }
    if (state.searching) return;

    state.q = q;
    if (el.input && el.input.value !== q) el.input.value = q;
    pushHist(q);
    setBusy(true);
    state.lastItems = [];
    showState(skeleton());
    paintMeta(0);
    clearResults();
    if (el.head) el.head.textContent = copy('search.loadingHeading', { query: q });

    let payload = null;
    try { payload = await fetchBook(q); } catch (err) { payload = null; }
    setBusy(false);

    if (payload && payload.ok && Array.isArray(payload.items) && payload.items.length) {
      showState(null);
      if (el.head) el.head.textContent = copy('search.resultsHeading', { query: q });
      renderItems(payload.items.slice(0, 6));
      paintSiteDown();
      return;
    }

    /* 失败：按 reason 分开引导（blocked / timeout / empty），都只给重试，不编造内容 */
    const reason = (payload && payload.reason) || 'blocked';
    const msg = (payload && payload.message) || '';
    const retry = { label: copy('actions.retry'), act: 'retry', primary: true };
    paintMeta(0);
    if (el.head) el.head.textContent = copy('search.failedHeading', { query: q });

    if (!payload) {
      showState(noticeNode('warn', copy('errors.proxyTitle'), copy('errors.proxyDescription'), [
        retry,
        { href: 'explore.html', label: copy('actions.explore') },
      ]));
      return;
    }

    if (reason === 'empty') {
      showState(emptyNode({
        icon: 'search',
        title: copy('errors.emptyTitle', { query: q }),
        desc: msg || copy('errors.emptyDescription'),
        suggests: suggestedQueries(),
        act: retry.act,
        label: retry.label,
      }));
    } else if (reason === 'timeout') {
      showState(noticeNode('warn', copy('errors.timeoutTitle'), msg || copy('errors.timeoutDescription'), [retry]));
    } else {
      showState(noticeNode('warn', copy('errors.blockedTitle'), msg || copy('errors.blockedDescription'), [retry]));
    }
  }

  /* ======================================================================
   * 六、事件绑定
   * ==================================================================== */
  function bind() {
    if (el.form) {
      el.form.addEventListener('submit', function (e) {
        e.preventDefault();
        search(el.input ? el.input.value : '');
      });
    }

    /* 空态 / 历史里的关键词纸签 */
    document.addEventListener('click', function (e) {
      const chip = e.target.closest('[data-q]');
      if (chip) {
        const q = chip.getAttribute('data-q') || '';
        if (el.input) el.input.value = q;
        search(q);
        return;
      }
      const act = e.target.closest('[data-act]');
      if (act && act.getAttribute('data-act') === 'retry') {
        search(state.q);
        return;
      }
      if (e.target.closest('#bkHistClear')) {
        writeHist([]);
        paintHist();
        toast(copy('history.cleared'), 'ok');
      }
    });

  }

  /* ======================================================================
   * 七、启动
   * ==================================================================== */
  function boot() {
    el.form = $('bkForm');
    el.input = $('bkInput');
    el.go = $('bkGo');
    el.hist = $('bkHist');
    el.histList = $('bkHistList');
    el.state = $('bkState');
    el.list = $('bkList');
    el.siteDown = $('bkSiteDown');
    el.head = $('bkHead');
    el.meta = $('bkMeta');
    el.mode = $('bkMode');

    paintMode();

    if (window.RM && window.RM.ui && window.RM.ui.bindChrome) window.RM.ui.bindChrome();

    paintHist();
    bind();

    /* 空态 */
    showState(emptyNode({
      icon: 'search',
      desc: copy('search.initialDescription'),
      suggests: suggestedQueries(),
    }));

    /* 站内书目后台加载；失败只影响「站内 N 篇书评」这一块，不影响搜索 */
    loadSite().then(function () {
      paintSiteDown();
      /* 已经出结果的话，补一次站内命中（用户可能先搜了再等书目） */
      if (state.lastItems.length && state.site) renderItems(state.lastItems);
    }).catch(function () {
      state.siteReady = true;
      state.site = null;
      paintSiteDown();
    });

    /* 深链：book.html?q=沙丘 直接开查（站内入口带词过来时用得上） */
    let preset = '';
    try { preset = cleanQ(new URLSearchParams(location.search).get('q') || ''); } catch (e) { preset = ''; }
    if (preset) {
      if (el.input) el.input.value = preset;
      search(preset);
    }
  }

  /* 给 .render/book-check.mjs 这类一次性自测脚本留的小接口 */
  window.RM = window.RM || {};
  window.RM.book = {
    histKey: HIST_KEY,
    mode: function () { return 'live'; },
    siteCount: function () { return state.site ? state.site.size : 0; },
    find: findSitePosts,
    search: search,
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
