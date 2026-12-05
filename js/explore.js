/* ==========================================================================
 * explore.js —— 推荐页
 * 最新推荐 / 详情面板 / 分类书架 / 全部推荐（搜索·排序·筛选）/ 共鸣榜 / 页内目录
 * ========================================================================== */
(function () {
  'use strict';
  if (window.__RM_SHELL_TOP__) return;
  const RM = window.RM;
  const UI = RM.ui;
  const API = RM.api;

  const state = {
    sort: 'hot',
    galaxy: 'all',
    q: '',
    shown: 12,
    cache: {},            // sort -> Post[]
    byId: {},             // id -> Post
    liked: {},            // 本页点赞过的 id（用于计数 +1）
    meteorsOn: true,
    meteorPool: [],
    meteorIndex: 0,
    meteorTimer: 0,
    meteorNodes: 0,
    selected: null,
    ranked: [],
  };

  /* ====================================================================
   * 取数
   * ================================================================== */
  async function loadSort(sort) {
    if (state.cache[sort]) return state.cache[sort];
    const first = await API.feed({ sort: sort, page: 1 });
    const rest = await Promise.all([2, 3, 4, 5].map(function (p) {
      return API.feed({ sort: sort, page: p }).catch(function () { return { items: [] }; });
    }));
    const seen = {};
    const list = [];
    [first].concat(rest).forEach(function (page) {
      (page.items || []).forEach(function (post) {
        if (seen[post.id]) return;
        seen[post.id] = 1;
        list.push(post);
      });
    });
    state.cache[sort] = list;
    list.forEach(function (p) { state.byId[p.id] = p; });
    return list;
  }

  function ranked() {
    const hot = state.cache.hot || [];
    return hot.slice().sort(function (a, b) {
      return b.likeCount - a.likeCount || b.time - a.time;
    }).map(function (p, i) {
      const copy = Object.assign({}, p);
      copy.rank = i + 1;
      return copy;
    });
  }

  function likeCountOf(post) {
    return post.likeCount + (state.liked[post.id] ? 1 : 0);
  }

  function filtered() {
    const all = state.cache[state.sort] || [];
    let list = all;
    if (state.galaxy !== 'all') {
      list = list.filter(function (p) { return p.galaxy.id === state.galaxy; });
    }
    const q = state.q.trim().toLowerCase();
    if (q) {
      list = list.filter(function (p) {
        const hay = [
          p.title, p.preview, p.content,
          p.book ? p.book.name + ' ' + p.book.author + ' ' + p.book.publisher : '',
          p.author.name, p.category,
        ].join(' ').toLowerCase();
        return hay.indexOf(q) >= 0;
      });
    }
    return list;
  }

  /* ====================================================================
   * 分类 chips / 分类书架
   * ================================================================== */
  function galaxyCounts() {
    const all = state.cache.hot || [];
    const counts = {};
    all.forEach(function (p) { counts[p.galaxy.id] = (counts[p.galaxy.id] || 0) + 1; });
    return counts;
  }

  function renderChips() {
    const host = document.getElementById('galaxyChips');
    if (!host) return;
    const counts = galaxyCounts();
    const total = (state.cache.hot || []).length;
    let html = '<button type="button" class="fchip" data-galaxy="all" aria-pressed="' +
      (state.galaxy === 'all') + '" style="--hue:190"><span class="dot"></span>全部分类' +
      '<span class="fchip__num">' + total + '</span></button>';
    html += RM.GALAXIES.map(function (g) {
      return '<button type="button" class="fchip" data-galaxy="' + g.id + '" aria-pressed="' +
        (state.galaxy === g.id) + '" style="--hue:' + g.hue + '"><span class="dot"></span>' +
        UI.esc(g.name) + '<span class="fchip__num">' + (counts[g.id] || 0) + '</span></button>';
    }).join('');
    host.innerHTML = html;
  }

  function renderNebula() {
    const host = document.getElementById('nebulaGrid');
    if (!host) return;
    const counts = galaxyCounts();
    host.innerHTML = RM.GALAXIES.map(function (g) {
      return UI.galaxyCard(g, counts[g.id] || 0, { active: state.galaxy === g.id });
    }).join('');
    const clear = document.getElementById('clearGalaxy');
    if (clear) clear.hidden = state.galaxy === 'all';
  }

  function setGalaxy(id, scroll) {
    state.galaxy = id || 'all';
    state.shown = 12;
    renderChips();
    renderNebula();
    renderPlanets('reset');
    syncUrl();
    if (scroll) {
      const target = document.getElementById('planets');
      if (target) target.scrollIntoView({ behavior: RM.fx.reduce() ? 'auto' : 'smooth', block: 'start' });
    }
  }

  function setSort(sort) {
    if (state.sort === sort) return;
    state.sort = sort;
    state.shown = 12;
    document.querySelectorAll('#sortSeg button').forEach(function (b) {
      b.setAttribute('aria-selected', String(b.getAttribute('data-sort') === sort));
    });
    syncUrl();
    loadSort(sort).then(function () {
      renderPlanets('reset');
      renderRank();
    }).catch(showError);
  }

  /* ====================================================================
   * 全部推荐
   * ================================================================== */
  function renderPlanets(mode) {
    const grid = document.getElementById('planetGrid');
    if (!grid) return;
    const list = filtered();

    let meta = document.getElementById('resultMeta');
    if (!meta) {
      meta = document.createElement('div');
      meta.id = 'resultMeta';
      meta.className = 'planet-grid__meta';
      grid.parentNode.insertBefore(meta, grid);
    }

    if (!list.length) {
      grid.setAttribute('aria-busy', 'false');
      grid.innerHTML = '';
      meta.innerHTML = '';
      grid.insertAdjacentHTML('beforeend', UI.empty({
        icon: 'search',
        title: state.q ? '没有找到这条推荐' : '这个分类下还没有推荐',
        desc: state.q ? '换个书名、作者或关键词试试。' : '审核通过后会出现在这里，你也可以先投一篇。',
        action: { href: 'submit.html', label: '去投稿' },
      }));
      document.getElementById('loadMoreWrap').hidden = true;
      return;
    }

    const slice = list.slice(0, state.shown);
    const rankMap = {};
    state.ranked.forEach(function (r) { rankMap[r.id] = r.rank; });
    const cards = slice.map(function (p, i) {
      const rank = state.sort === 'hot' ? (rankMap[p.id] || 0) : 0;
      return UI.postCard(Object.assign({}, p, { likeCount: likeCountOf(p), rank: rank }), {
        q: state.q,
        rank: state.sort === 'hot',
        i: i % 12,
      });
    });

    grid.setAttribute('aria-busy', 'false');
    if (mode === 'append') {
      // 只追加新的一批：已经画了多少张，就从第几张往后插（避免重复渲染）
      const painted = grid.querySelectorAll('.pcard').length;
      grid.insertAdjacentHTML('beforeend', cards.slice(painted).join(''));
    } else {
      grid.innerHTML = cards.join('');
    }

    meta.innerHTML = '<span>' + (state.galaxy === 'all' ? '全部分类' : escGalaxy(state.galaxy)) +
      ' · 已有 ' + slice.length + ' / ' + list.length + ' 条推荐</span>' +
      '<span>' + (state.sort === 'hot' ? 'SORTED BY RESONANCE' : 'SORTED BY TIME') + '</span>';

    const wrap = document.getElementById('loadMoreWrap');
    wrap.hidden = state.shown >= list.length;
    // 「加载更多」做成页码：按钮上的页码 = 下一批的第一页
    const numEl = document.getElementById('loadMoreNum');
    if (numEl) numEl.textContent = '— ' + (Math.floor(state.shown / 12) + 1) + ' —';
  }

  function escGalaxy(id) {
    for (let i = 0; i < RM.GALAXIES.length; i++) if (RM.GALAXIES[i].id === id) return UI.esc(RM.GALAXIES[i].name);
    return '全部分类';
  }

  /* ====================================================================
   * 共鸣榜 + 我的位置
   * ================================================================== */
  function renderRank() {
    const list = state.ranked.length ? state.ranked : ranked();
    const host = document.getElementById('rankList');
    if (!host) return;
    if (!list.length) {
      host.innerHTML = UI.empty({ icon: 'book', title: '共鸣榜还是空的', desc: '等到有推荐上架，这里会按共鸣数排出名次。' });
      return;
    }
    host.innerHTML = list.slice(0, 10).map(function (p) {
      const n = p.rank;
      return '<a class="rank__row rank__row--' + (n <= 3 ? n : 'x') + '" href="post.html?id=' +
        encodeURIComponent(p.id) + '" style="--hue:' + p.galaxy.hue + '">' +
        '<span class="rank__no">' + (n < 10 ? '0' + n : n) + '</span>' +
        '<span class="rank__main">' + UI.planet(p.id, p.galaxy.hue, 34) +
          '<span class="rank__body">' +
            '<span class="rank__book">《' + UI.esc(p.book ? p.book.name : '') + '》</span>' +
            '<span class="rank__title">' + UI.esc(p.title) + '</span>' +
          '</span>' +
        '</span>' +
        '<span class="rank__likes">' + UI.icon('like') + UI.num(likeCountOf(p)) + '</span>' +
        '</a>';
    }).join('');
  }

  async function renderMine() {
    const host = document.getElementById('mineBody');
    if (!host) return;
    const user = RM.auth.user();
    if (!user) {
      host.innerHTML = '<p class="muted tiny">登录后可以看到自己投过的推荐在总榜的位置。</p>' +
        '<button type="button" class="btn btn--primary btn--sm js-auth">登录</button>';
      return;
    }
    host.innerHTML = '<p class="muted tiny">正在读取你的位置…</p>';
    try {
      const mine = await API.myPosts();
      const approved = mine.filter(function (p) { return p.status === 'approved'; });
      const pending = mine.filter(function (p) { return p.status === 'pending'; }).length;
      const list = state.ranked.length ? state.ranked : ranked();
      let best = null;
      approved.forEach(function (p) {
        const hit = list.filter(function (x) { return String(x.id) === String(p.id); })[0];
        if (hit && (!best || hit.rank < best.rank)) best = { rank: hit.rank, post: hit };
      });

      let html = '';
      if (best) {
        html += '<p class="mine-card__rank">#' + best.rank + '<small>共 ' + list.length + ' 条推荐</small></p>' +
          '<p class="muted tiny">《' + UI.esc(best.post.book ? best.post.book.name : '') + '》' + UI.esc(best.post.title) + '</p>';
      } else {
        html += '<p class="muted tiny">' + (approved.length ? '你的推荐还没进前 50，继续攒共鸣。' : '你还没有上架的推荐。') + '</p>';
      }
      html += '<div class="mine-card__row"><span>已上架</span><b>' + approved.length + '</b></div>' +
        '<div class="mine-card__row"><span>审核中</span><b>' + pending + '</b></div>' +
        '<div class="mine-card__row"><span>当前身份</span><b>' + UI.esc(user.name) + '</b></div>' +
        '<div class="mine-card__acts">' +
          '<a class="btn btn--sm" href="submit.html#mine">查看我的投稿</a>' +
          '<a class="btn btn--sm btn--ghost" href="submit.html">再投一篇</a>' +
        '</div>';
      host.innerHTML = html;
    } catch (err) {
      host.innerHTML = '<p class="muted tiny">' + UI.esc(err.message || '读取失败') + '</p>';
    }
  }

  /* ====================================================================
   * 最新推荐（滚动纸条）
   * ================================================================== */
  function paintHeadStats() {
    const all = state.cache.hot || [];
    const galaxies = {};
    const authors = {};
    let likes = 0;
    all.forEach(function (p) {
      galaxies[p.galaxy.id] = 1;
      authors[p.author.name] = 1;
      likes += likeCountOf(p);
    });
    const set = function (key, value) {
      document.querySelectorAll('.js-head-stat[data-head="' + key + '"]').forEach(function (el) {
        el.textContent = typeof value === 'number' ? String(value) : value;
      });
    };
    set('posts', all.length);
    set('galaxies', Object.keys(galaxies).length);
    set('likes', likes);
    set('authors', Object.keys(authors).length);
  }

  function buildMeteorPool() {
    const hot = (state.cache.hot || []).slice(0, 24);
    state.meteorPool = hot;
    state.meteorIndex = 0;
    const count = document.getElementById('meteorCount');
    if (count) count.textContent = String((state.cache.hot || []).length) + ' 条推荐';
  }

  function spawnMeteor() {
    const stage = document.getElementById('meteorStage');
    if (!stage || !state.meteorsOn) return;
    const pool = state.meteorPool;
    if (!pool.length) return;
    // 小屏上同时滚动的推荐纸条少一点，避免纸条在推荐速览上叠成一团
    const limit = window.innerWidth < 500 ? 4 : window.innerWidth < 980 ? 6 : 11;
    if (state.meteorNodes >= limit) return;

    const post = pool[state.meteorIndex % pool.length];
    state.meteorIndex++;

    const el = document.createElement('button');
    el.type = 'button';
    el.className = 'meteor';
    el.setAttribute('aria-label', '查看《' + (post.book ? post.book.name : '') + '》的推荐语');
    el.style.setProperty('--x', (32 + Math.random() * 62).toFixed(1) + '%');
    el.style.setProperty('--y', (7 + Math.random() * 30).toFixed(1) + '%');
    el.style.setProperty('--tilt', (-7 + Math.random() * 14).toFixed(1) + 'deg');
    el.style.setProperty('--dur', (7 + Math.random() * 5).toFixed(1) + 's');
    el.style.setProperty('--delay', '0s');
    el.style.setProperty('--travel', (window.innerWidth < 500 ? 105 + Math.random() * 40 : 80 + Math.random() * 40).toFixed(0) + 'vw');
    el.style.setProperty('--hue', post.galaxy.hue);
    el.innerHTML = '<span class="meteor__streak"></span><span class="meteor__label"><b>《' +
      UI.esc(post.book ? post.book.name : '') + '》</b><em>' + UI.esc(post.author.name) + '</em></span>';

    el.addEventListener('click', function () {
      selectPost(post);
      const hint = document.getElementById('meteorHint');
      if (hint) hint.classList.add('is-hidden');
    });
    el.addEventListener('animationend', function () {
      el.remove();
      state.meteorNodes = Math.max(0, state.meteorNodes - 1);
    });

    stage.appendChild(el);
    state.meteorNodes++;
  }

  function startMeteors() {
    stopMeteors();
    if (!state.meteorsOn) return;
    // 先铺满一波，避免开屏空窗；一条一条错开，别让纸条挤在同一条线上
    for (let i = 0; i < 4; i++) setTimeout(spawnMeteor, i * 620);
    state.meteorTimer = window.setInterval(spawnMeteor, 1250);
  }

  function stopMeteors() {
    if (state.meteorTimer) window.clearInterval(state.meteorTimer);
    state.meteorTimer = 0;
  }

  function toggleMeteors() {
    state.meteorsOn = !state.meteorsOn;
    const btn = document.getElementById('meteorToggle');
    const stage = document.getElementById('meteorStage');
    if (btn) {
      btn.setAttribute('aria-pressed', String(state.meteorsOn));
      btn.querySelector('span').textContent = state.meteorsOn ? '暂停滚动' : '继续滚动';
    }
    if (stage) stage.classList.toggle('is-paused', !state.meteorsOn);
    if (state.meteorsOn) startMeteors();
    else stopMeteors();
  }

  /* ====================================================================
   * 详情面板
   * ================================================================== */
  function selectPost(post) {
    state.selected = post;
    const empty = document.getElementById('observeEmpty');
    const body = document.getElementById('observeBody');
    if (!empty || !body) return;
    empty.hidden = true;
    body.hidden = false;
    body.style.setProperty('--hue', post.galaxy.hue);
    const liked = post.liked || !!state.liked[post.id];
    body.innerHTML =
      '<div class="observe__head">' +
        '<span class="observe__orb">' + UI.planet(post.id, post.galaxy.hue, 84) + '</span>' +
        '<div>' +
          '<span class="observe__galaxy chip chip--galaxy chip--sm" style="--hue:' + post.galaxy.hue + '">' +
            '<span class="dot"></span>' + UI.esc(post.category) + '</span>' +
          '<p class="observe__book">《' + UI.esc(post.book ? post.book.name : '未知书籍') + '》</p>' +
          '<p class="observe__bookby">' + UI.esc(post.book && post.book.author ? post.book.author : '') +
            (post.book && post.book.publisher ? ' · ' + UI.esc(post.book.publisher) : '') + '</p>' +
        '</div>' +
      '</div>' +
      '<p class="observe__title-text">' + UI.esc(post.title) + '</p>' +
      '<p class="observe__excerpt">' + UI.esc(post.preview) + '</p>' +
      '<div class="observe__meta">' +
        '<span>推荐人 · ' + UI.esc(post.author.name) + '</span>' +
        '<span>' + UI.esc(UI.timeText(post.time)) + '</span>' +
        '<span>' + UI.num(likeCountOf(post)) + ' 次共鸣</span>' +
      '</div>' +
      '<div class="observe__acts">' +
        '<button type="button" class="like js-like" data-pid="' + UI.esc(post.id) + '"' +
          (liked ? ' data-liked="1" aria-pressed="true"' : ' aria-pressed="false"') + '>' +
          UI.icon('like') + '<span class="like__num">' + UI.num(likeCountOf(post)) + '</span>' +
          '<span class="like__label">共鸣</span></button>' +
        '<a class="btn btn--sm" href="post.html?id=' + encodeURIComponent(post.id) + '">读完整推荐语</a>' +
      '</div>' +
      '<p class="observe__hint">这只是节选。点右边进去，可以看全文、留言、看别人怎么说。</p>';
  }

  /* ====================================================================
   * 点赞
   * ================================================================== */
  function paintLike(pid) {
    state.liked[pid] = true;
    const post = state.byId[pid];
    document.querySelectorAll('.js-like[data-pid="' + pid + '"]').forEach(function (btn) {
      btn.dataset.liked = '1';
      btn.setAttribute('aria-pressed', 'true');
      const numEl = btn.querySelector('.like__num') || btn.querySelector('span');
      if (numEl && post) numEl.textContent = UI.num(likeCountOf(post));
    });
    renderRank();
    if (state.selected && String(state.selected.id) === String(pid)) {
      state.selected.liked = true;
    }
  }

  async function handleLike(pid, btn) {
    if (btn && btn.dataset.liked === '1') {
      UI.toast('已经给这条推荐送过共鸣了', 'info');
      return;
    }
    if (btn) btn.disabled = true;
    try {
      await API.likePost(pid);
      paintLike(pid);
    } catch (err) {
      if (err && Number(err.status) === 401) {
        /* 本地有 token 但后端不认：说明登录已过期，重新走一次登录 */
        UI.toast('登录已过期，请重新登录', 'warn');
        RM.auth.login();
      } else {
        UI.toast((err && err.message) || '点赞失败，稍后再试', 'error');
      }
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  /* ====================================================================
   * 事件绑定
   * ================================================================== */
  function syncUrl() {
    const params = new URLSearchParams();
    if (state.galaxy !== 'all') params.set('g', state.galaxy);
    if (state.sort !== 'hot') params.set('sort', state.sort);
    const qs = params.toString();
    try { history.replaceState(null, '', location.pathname + (qs ? '?' + qs : '')); } catch (e) {}
  }

  function bindEvents() {
    const grid = document.getElementById('planetGrid');
    document.addEventListener('click', function (e) {
      const like = e.target.closest('.js-like');
      if (like) {
        e.preventDefault();
        handleLike(like.getAttribute('data-pid'), like);
        return;
      }
      const galaxy = e.target.closest('[data-galaxy]');
      if (galaxy) {
        e.preventDefault();
        const id = galaxy.getAttribute('data-galaxy');
        setGalaxy(state.galaxy === id ? 'all' : id, true);
      }
    });

    const chips = document.getElementById('galaxyChips');
    if (chips) chips.addEventListener('click', function () {});

    document.querySelectorAll('#sortSeg button').forEach(function (btn) {
      btn.addEventListener('click', function () { setSort(btn.getAttribute('data-sort')); });
    });

    const clear = document.getElementById('clearGalaxy');
    if (clear) clear.addEventListener('click', function () { setGalaxy('all', true); });

    const loadMore = document.getElementById('loadMore');
    if (loadMore) {
      loadMore.addEventListener('click', function () {
        state.shown += 12;
        renderPlanets('append');
      });
    }

    const search = document.getElementById('searchInput');
    if (search) {
      let timer = 0;
      search.addEventListener('input', function () {
        clearTimeout(timer);
        timer = setTimeout(function () {
          state.q = search.value;
          state.shown = 12;
          renderPlanets('reset');
        }, 260);
      });
      search.addEventListener('search', function () {
        state.q = search.value;
        state.shown = 12;
        renderPlanets('reset');
      });
    }

    const toggle = document.getElementById('meteorToggle');
    if (toggle) toggle.addEventListener('click', toggleMeteors);

    document.addEventListener('rm:auth', function () { renderMine(); });

    if (grid) {
      // 键盘：卡片本身是链接，浏览器默认行为已经够用
    }
  }

  /* ====================================================================
   * 错误
   * ================================================================== */
  async function loadAll() {
    await loadSort('hot');
    if (state.sort === 'new') await loadSort('new');
    state.ranked = ranked();
    buildMeteorPool();
    renderChips();
    renderNebula();
    renderPlanets('reset');
    renderRank();
    paintHeadStats();
    renderMine();
    startMeteors();
  }

  function showError(err) {
    const grid = document.getElementById('planetGrid');
    const msg = (err && err.message) || '推荐数据暂时读不到';
    const needLogin = !!err && Number(err.status) === 401;
    UI.toast(msg, 'error');
    if (grid) {
      grid.setAttribute('aria-busy', 'false');
      grid.innerHTML = UI.empty({
        icon: needLogin ? 'lock' : 'alert',
        title: needLogin ? '登录后再看推荐' : '推荐数据加载失败',
        desc: needLogin ? '推荐接口要求先登录，登录后会自动回到这一页。' : msg + '。检查网络后再试一次。',
        action: { href: '#', label: needLogin ? '去登录' : '重试' },
      });
      const btn = grid.querySelector('.empty .btn');
      if (btn) {
        btn.addEventListener('click', function (e) {
          e.preventDefault();
          if (needLogin) RM.auth.login();
          else retryLoad();
        });
      }
    }
    const lm = document.getElementById('loadMoreWrap');
    if (lm) lm.hidden = true;
  }

  async function retryLoad() {
    state.cache = {};
    state.byId = {};
    state.ranked = [];
    const grid = document.getElementById('planetGrid');
    if (grid) {
      grid.setAttribute('aria-busy', 'true');
      grid.innerHTML = UI.skeleton(4);
    }
    try {
      await loadAll();
    } catch (err) {
      showError(err);
    }
  }

  /* ====================================================================
   * 启动
   * ================================================================== */
  async function boot() {
    UI.bindChrome();

    const params = new URLSearchParams(location.search);
    if (params.get('g')) state.galaxy = params.get('g');
    if (params.get('sort') === 'new') state.sort = 'new';
    // 从站内搜索入口过来：把 q 填进搜索框并直接筛
    const q = params.get('q');
    if (q) {
      state.q = q;
      const box = document.getElementById('searchInput');
      if (box) box.value = q;
    }

    const sourceChip = document.getElementById('sourceChip');
    if (sourceChip) sourceChip.textContent = '线上接口';

    document.querySelectorAll('#sortSeg button').forEach(function (b) {
      b.setAttribute('aria-selected', String(b.getAttribute('data-sort') === state.sort));
    });

    // 骨架
    const grid = document.getElementById('planetGrid');
    if (grid) grid.innerHTML = UI.skeleton(4);

    try {
      await loadAll();
    } catch (err) {
      showError(err);
    }

    bindEvents();
    RM.fx.reveal(document);

    if (state.galaxy !== 'all') {
      const target = document.getElementById('planets');
      if (target) setTimeout(function () { target.scrollIntoView({ block: 'start' }); }, 300);
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
