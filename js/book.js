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
  const API_URL = '/api/book';
  const HIST_KEY = 'rm-book-hist';
  const HIST_MAX = 8;
  const Q_MAX = 60;
  const SITE_MAX = 3;          // 每张词条卡最多列 3 篇站内书评
  const FEED_PAGES = [1, 2, 3, 4, 5];

  /* 搜索建议：第一次进页面时的空态里给几个能立刻点开的例子 */
  const SUGGESTS = ['沙丘', '三体', '活着', '人类简史'];

  const el = {};
  const state = {
    q: '',                 // 当前输入框里的词
    searching: false,
    siteReady: false,      // 站内书目是否已经取到（失败为 true 且 site=null）
    site: null,            // Map: 归一化书名 → [{id,title,book,author}]
    siteError: '',
    lastItems: [],
  };

  /* ---------------- 小工具 ---------------- */
  function $(id) { return document.getElementById(id); }

  function text(node, value) {
    node.textContent = value == null ? '' : String(value);
    return node;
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
      btn.title = '再查一次：' + q;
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
      state.siteError = '站内书目接口没加载出来';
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
      state.siteError = '站内书目暂时取不到';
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
    state.siteError = '';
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
   * 三、取数据：只走真实的 /api/book 代理
   * ==================================================================== */
  /* 返回两种：
   *   {ok:true, items}                     —— 代理成功
   *   {ok:false, reason:'blocked'|'timeout'|'empty'} —— 代理活着，但百科那边没给结果
   *   null                                 —— 代理本身不存在 / 连不上（静态服务、网络断了）
   * 后两种都显示说明和「重试」，不生成任何占位内容。 */
  async function fetchBook(q) {
    const url = API_URL + '?q=' + encodeURIComponent(q);
    const ctrl = new AbortController();
    const timer = setTimeout(function () { ctrl.abort(); }, 9000);
    try {
      const res = await fetch(url, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        credentials: 'same-origin',
        cache: 'no-store',
        signal: ctrl.signal,
      });
      /* 404 / 405 / 5xx：这个站没有可用的代理（静态托管没有 Pages Functions） */
      if (res.status === 404 || res.status === 405 || res.status >= 500) return null;
      const type = String(res.headers.get('content-type') || '');
      if (type && type.indexOf('json') < 0) return null;   // 返回了 HTML（错误页 / 首页）
      const text = await res.text();
      let json = null;
      try { json = text ? JSON.parse(text) : null; } catch (e) { json = null; }
      if (!json || typeof json.ok !== 'boolean') return null;
      return json;
    } catch (err) {
      return null;   // 断网 / 超时 / CORS：同样按「没有代理」处理
    } finally {
      clearTimeout(timer);
    }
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
    box.setAttribute('aria-hidden', 'true');
    for (let i = 0; i < 2; i++) {
      const card = make('div', 'skel-card');
      card.appendChild(make('span', 'skel skel--orb'));
      card.appendChild(make('span', 'skel skel--line'));
      card.appendChild(make('span', 'skel skel--line'));
      card.appendChild(make('span', 'skel skel--line skel--short'));
      box.appendChild(card);
    }
    const live = make('p', 'sr-only', '正在查百科…');
    live.setAttribute('role', 'status');
    box.appendChild(live);
    return box;
  }

  function emptyNode(opts) {
    opts = opts || {};
    const box = make('div', 'empty bk-empty');
    box.appendChild(icon(opts.icon || 'search', 'empty__ico'));
    box.appendChild(make('p', 'empty__title', opts.title || '先搜一本书'));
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

  /* 一张词条卡 */
  function hitCard(item, index) {
    const li = make('li', 'bk-hit');

    const top = make('div', 'bk-hit__top');
    top.appendChild(make('span', 'bk-hit__no', String(index + 1 < 10 ? '0' : '') + (index + 1)));
    top.appendChild(make('h3', 'bk-hit__title', item.title || state.q));
    li.appendChild(top);

    const summary = make('p', 'bk-hit__summary' + (item.summary ? '' : ' is-empty'),
      item.summary || '这个词条暂时没有摘要，点右边去百科看原文。');
    li.appendChild(summary);

    /* 站内命中 */
    const posts = findSitePosts(item.title || state.q);
    if (posts.length) {
      const block = make('div', 'bk-hit__site');
      const head = make('p', 'bk-hit__site-head');
      head.appendChild(icon('book'));
      head.appendChild(make('span', '', '站内已有 ' + posts.length + ' 篇书评'));
      block.appendChild(head);

      const ul = make('ul', 'bk-hit__posts');
      posts.slice(0, SITE_MAX).forEach(function (p) {
        const row = make('li');
        const a = document.createElement('a');
        a.href = 'post.html?id=' + encodeURIComponent(p.id);
        a.appendChild(icon('arrow'));
        const bookName = (p.book && p.book.name) || item.title || '';
        const t = make('span', 'bk-hit__ptitle');
        t.appendChild(make('b', '', '《' + bookName + '》'));
        if (p.title) t.appendChild(document.createTextNode(' · ' + p.title));
        a.appendChild(t);
        row.appendChild(a);
        ul.appendChild(row);
      });
      block.appendChild(ul);

      if (posts.length > SITE_MAX) {
        const more = make('a', 'bk-hit__more', '还有 ' + (posts.length - SITE_MAX) + ' 篇，去星图看全部 →');
        more.href = 'explore.html?q=' + encodeURIComponent(item.title || state.q);
        block.appendChild(more);
      }
      li.appendChild(block);
    } else if (state.site) {
      /* 站内书目取到了，但这本书没人写过 */
      const none = make('div', 'bk-hit__none');
      none.appendChild(icon('orbit'));
      const span = make('span');
      span.appendChild(document.createTextNode('站里还没收录这本书，欢迎去 '));
      const a = make('a', '', '投稿推荐语');
      a.href = 'submit.html';
      span.appendChild(a);
      span.appendChild(document.createTextNode('，让它也变成一颗行星。'));
      none.appendChild(span);
      li.appendChild(none);
    }

    const foot = make('div', 'bk-hit__foot');
    foot.appendChild(make('span', 'bk-hit__src', '百度百科 · 词条摘要'));
    const link = make('a', 'btn btn--sm bk-hit__link', '去百科看');
    link.href = item.url || ('https://baike.baidu.com/item/' + encodeURIComponent(item.title || state.q));
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.appendChild(icon('arrow'));
    foot.appendChild(link);
    li.appendChild(foot);

    return li;
  }

  /* 站内书目取不到时的提示（真后端连不上，不报错、不空屏） */
  function siteDownNotice() {
    return noticeNode('warn', '站内书目暂时取不到',
      '校园接口连不上，所以「站内已有 N 篇书评」这一块先空着；百科结果本身照常能查。',
      [
        { href: 'explore.html', label: '去星图翻翻' },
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
    if (!el.meta) return;
    if (!count) {
      el.meta.textContent = '';
      return;
    }
    el.meta.textContent = count + ' 条百科结果';
  }

  function renderItems(items, q) {
    clearResults();
    state.lastItems = items;
    const list = el.list;
    if (!list) return;
    items.forEach(function (item, i) { list.appendChild(hitCard(item, i)); });
    paintMeta(items.length);
  }

  function paintMode() {
    if (!el.mode) return;
    el.mode.textContent = '真实检索 · 百度百科';
    el.mode.setAttribute('data-mode', 'live');
  }

  /* ======================================================================
   * 五、搜索主流程
   * ==================================================================== */
  function setBusy(busy) {
    state.searching = busy;
    if (el.go) {
      el.go.disabled = busy;
      el.go.textContent = busy ? '查询中…' : '查一查';
    }
    if (el.input) el.input.setAttribute('aria-busy', busy ? 'true' : 'false');
  }

  async function search(raw) {
    const q = cleanQ(raw);
    if (!q) {
      toast('先输入书名、作者或 ISBN', 'warn');
      if (el.input) el.input.focus();
      return;
    }
    if (state.searching) return;

    state.q = q;
    if (el.input && el.input.value !== q) el.input.value = q;
    pushHist(q);
    setBusy(true);
    showState(skeleton());
    paintMeta(0);
    clearResults();
    if (el.head) el.head.textContent = '正在查「' + q + '」…';

    let payload = null;
    try { payload = await fetchBook(q); } catch (err) { payload = null; }
    setBusy(false);

    if (payload && payload.ok && Array.isArray(payload.items) && payload.items.length) {
      showState(null);
      if (el.head) el.head.textContent = '「' + q + '」的百科结果';
      renderItems(payload.items.slice(0, 6), q);
      paintSiteDown();
      return;
    }

    /* 失败：按 reason 分开引导（blocked / timeout / empty），都只给重试，不编造内容 */
    const reason = (payload && payload.reason) || 'blocked';
    const msg = (payload && payload.message) || '';
    state.lastItems = [];
    paintMeta(0);
    if (el.head) el.head.textContent = '「' + q + '」没查到';

    if (!payload) {
      showState(noticeNode('warn', '百科代理没接上',
        '这个部署环境没有可用的 /api/book 代理（静态托管没有 Pages Functions），或者网络暂时不通。部署到有 Functions 的环境后就能查百科；也可以先回星图翻翻站内书评。',
        [
          { label: '重试', act: 'retry', primary: true },
          { href: 'explore.html', label: '去星图翻翻' },
        ]));
      return;
    }

    if (reason === 'empty') {
      showState(emptyNode({
        icon: 'orbit',
        title: '百科里没找到「' + q + '」',
        desc: msg || '换个书名、作者或 ISBN 试试。',
        suggests: SUGGESTS,
        act: 'retry',
        label: '重试',
      }));
    } else if (reason === 'timeout') {
      showState(noticeNode('warn', '百科那边有点慢', msg || '等了一会儿没等到回应，再试一次。', [
        { label: '重试', act: 'retry', primary: true },
      ]));
    } else {
      showState(noticeNode('warn', '百科暂时查不了', msg || '对方要求人机验证，代理也过不去。稍后再试一次。', [
        { label: '重试', act: 'retry', primary: true },
      ]));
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
        toast('搜索历史已清空', 'ok');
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
      title: '先搜一本书',
      desc: '书名、作者、ISBN 都能查。站里收录过的会同时列出同学写的书评；没收录的也能看百科摘要。',
      suggests: SUGGESTS,
    }));

    /* 站内书目后台加载；失败只影响「站内 N 篇书评」这一块，不影响搜索 */
    loadSite().then(function () {
      paintSiteDown();
      /* 已经出结果的话，补一次站内命中（用户可能先搜了再等书目） */
      if (state.lastItems.length && state.site) renderItems(state.lastItems, state.q);
    }).catch(function () {
      state.siteReady = true;
      state.site = null;
      state.siteError = '站内书目暂时取不到';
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
