/* ==========================================================================
 * submit.js —— 投稿区（发射台）
 *
 * 结构：登录门禁 → 投稿表单（星系单选 / 字数计数 / ISBN 弱校验）→ 成功态
 *       → 我的投稿（状态筛选 + 驳回原因 + 星榜名次）→ 个人位置
 *
 * 数据只走 RM.api.*，文字一律 RM.ui.esc()，错误一律 toast，不 alert。
 * ========================================================================== */
(function () {
  'use strict';
  if (window.__RM_SHELL_TOP__) return;
  const RM = window.RM;
  const UI = RM.ui;
  const API = RM.api;

  const MIN_TITLE = 4;
  const MAX_TITLE = 40;
  const MIN_BODY = 20;
  const MAX_BODY = 800;
  /* 登录回跳会把整个页面重新加载一次：草稿存 sessionStorage（同标签页有效），
   * 回跳后回填，页面文案承诺的「刚写的内容不会丢」才成立。 */
  const DRAFT_KEY = 'rm-submit-draft';

  const TABS = [
    { id: 'all', label: '全部' },
    { id: 'pending', label: '审核中' },
    { id: 'approved', label: '已上线' },
    { id: 'rejected', label: '未通过' },
  ];

  const state = {
    galaxy: '',
    filter: 'all',
    mine: [],
    ranks: null,
    loadedOnce: false,
    submitting: false,
  };

  const el = {};
  function $(id) { return document.getElementById(id); }

  /* ======================================================================
   * 星系单选
   * ==================================================================== */
  function renderGalaxies() {
    el.picker.innerHTML = RM.GALAXIES.map(function (g) {
      return '<button type="button" class="chip chip--galaxy" style="--hue:' + g.hue + '"' +
        ' data-galaxy="' + UI.esc(g.name) + '" aria-pressed="false"' +
        ' title="' + UI.esc(g.blurb) + '">' +
        '<span class="dot"></span>' + UI.esc(g.name) + '星系</button>';
    }).join('');
  }

  function selectGalaxy(name) {
    state.galaxy = name || '';
    Array.prototype.forEach.call(el.picker.querySelectorAll('[data-galaxy]'), function (btn) {
      btn.setAttribute('aria-pressed', btn.getAttribute('data-galaxy') === state.galaxy ? 'true' : 'false');
    });
  }

  function bindGalaxies() {
    el.picker.addEventListener('click', function (e) {
      const btn = e.target.closest('[data-galaxy]');
      if (!btn) return;
      const name = btn.getAttribute('data-galaxy');
      selectGalaxy(state.galaxy === name ? '' : name);
    });
  }

  /* ======================================================================
   * 字数计数与提交按钮状态
   * ==================================================================== */
  function paintCounters() {
    const t = el.title.value.trim().length;
    const b = el.body.value.trim().length;

    el.titleCounter.textContent = t + ' / ' + MAX_TITLE;
    el.titleCounter.classList.toggle('is-low', t > 0 && t < MIN_TITLE);

    el.bodyCounter.textContent = b + ' / ' + MAX_BODY;
    el.bodyCounter.classList.toggle('is-low', b < MIN_BODY);

    if (b === 0) el.bodyHint.textContent = '至少 20 字才能点亮';
    else if (b < MIN_BODY) el.bodyHint.textContent = '还差 ' + (MIN_BODY - b) + ' 字才能点亮';
    else el.bodyHint.textContent = '长度够点亮了，可以发射';
    el.bodyHint.classList.toggle('is-low', b > 0 && b < MIN_BODY);

    if (!state.submitting) el.submitBtn.disabled = b < MIN_BODY;
  }

  function setBusy(busy) {
    state.submitting = busy;
    el.submitLabel.textContent = busy ? '发射中…' : '发射 · 提交审核';
    el.submitBtn.classList.toggle('is-busy', busy);
    el.submitBtn.disabled = busy || el.body.value.trim().length < MIN_BODY;
    el.form.setAttribute('aria-busy', busy ? 'true' : 'false');
  }

  function focusField(input) {
    if (!input) return;
    input.focus({ preventScroll: false });
    if (input.scrollIntoView) input.scrollIntoView({ block: 'center' });
  }

  function normalizeIsbn(raw) {
    return String(raw || '').replace(/[\s-]/g, '');
  }

  /* ======================================================================
   * 提交
   * ==================================================================== */
  async function onSubmit(e) {
    e.preventDefault();
    if (state.submitting) return;

    const bookName = el.book.value.trim();
    const author = el.author.value.trim();
    const publisher = el.publisher.value.trim();
    const isbn = normalizeIsbn(el.isbn.value);
    const title = el.title.value.trim();
    const content = el.body.value.trim();

    if (!bookName) {
      UI.toast('请填写书名，行星得先有个名字', 'error');
      focusField(el.book);
      return;
    }
    /* 后端 publishPostSchema 要求书名 / 作者 / 出版社都非空，这里先拦一次，
     * 免得填完正文才被后端 400 打回来。 */
    if (!author) {
      UI.toast('请填写作者，后端要求每本书都有作者', 'error');
      focusField(el.author);
      return;
    }
    if (!publisher) {
      UI.toast('请填写出版社，后端要求每本书都有出版社', 'error');
      focusField(el.publisher);
      return;
    }
    if (isbn && !/^(\d{10}|\d{13})$/.test(isbn)) {
      UI.toast('ISBN 要填 10 位或 13 位数字，不填也可以', 'error');
      focusField(el.isbn);
      return;
    }
    if (!state.galaxy) {
      UI.toast('先给这本书选一个星系，只能选一个', 'error');
      if (el.picker.scrollIntoView) el.picker.scrollIntoView({ block: 'center' });
      return;
    }
    if (title.length < MIN_TITLE) {
      UI.toast('推荐语标题至少 4 个字', 'error');
      focusField(el.title);
      return;
    }
    if (title.length > MAX_TITLE) {
      UI.toast('推荐语标题不要超过 40 个字', 'error');
      focusField(el.title);
      return;
    }
    if (content.length < MIN_BODY) {
      UI.toast('推荐语至少写 20 个字，不然行星点不亮', 'error');
      focusField(el.body);
      return;
    }

    if (!RM.auth.isLoggedIn()) saveDraft();
    const logged = await RM.auth.requireLogin({ reason: '登录后才能把推荐语发射出去' });
    if (!logged) return;

    setBusy(true);
    try {
      const post = await API.publishPost({
        title: title,
        category: state.galaxy,
        book: { name: bookName, author: author, publisher: publisher, isbn: isbn },
        content: content,
      });
      showSuccess(post, bookName);
      UI.toast('已发射，推荐语进入待审轨道', 'ok');
      await refreshMine();
    } catch (err) {
      UI.toast((err && err.message) || '发射失败，请稍后再试', 'error');
    } finally {
      setBusy(false);
    }
  }

  function showSuccess(post, bookName) {
    const g = post && post.galaxy ? post.galaxy : RM.galaxyOf(state.galaxy);
    const seed = post && post.id ? post.id : 'post-' + Date.now();
    el.successOrb.innerHTML = UI.planet(seed, g.hue, 92, { ring: true });
    const name = (post && post.book && post.book.name) || bookName || '这本书';
    el.successBook.textContent = '《' + name + '》 · ' + g.name + '星系 · 等待审核';

    clearDraft();
    el.form.hidden = true;
    el.success.hidden = false;
    if (el.success.scrollIntoView) el.success.scrollIntoView({ block: 'start' });
    resetForm();
  }

  function resetForm() {
    el.form.reset();
    selectGalaxy('');
    paintCounters();
    setBusy(false);
  }

  function bindForm() {
    el.form.addEventListener('submit', onSubmit);
    [el.title, el.body].forEach(function (input) {
      input.addEventListener('input', paintCounters);
      input.addEventListener('change', paintCounters);
    });
    el.again.addEventListener('click', function () {
      el.success.hidden = true;
      el.form.hidden = false;
      resetForm();
      if (el.form.scrollIntoView) el.form.scrollIntoView({ block: 'start' });
      el.book.focus({ preventScroll: true });
    });
  }

  /* ======================================================================
   * 我的投稿
   * ==================================================================== */
  function rankOf(post) {
    const ranks = state.ranks;
    if (!ranks || !ranks.length || !post) return null;
    const me = RM.auth.user();
    let hit = ranks.find(function (p) { return String(p.id) === String(post.id); });
    if (!hit && me && me.name) {
      hit = ranks.find(function (p) { return p.author && p.author.name === me.name; });
    }
    if (!hit) return null;
    return { rank: hit.rank, total: ranks.length };
  }

  /* 状态章：审核中 / 已上线 / 未通过 —— 用印章而不是彩色药丸 */
  function statusStamp(post) {
    if (post && post.status === 'pending') return '<span class="stamp stamp--pending" data-stamp-in>审核中</span>';
    if (post && post.status === 'rejected') return '<span class="stamp stamp--bad" data-stamp-in>未通过</span>';
    return '<span class="stamp stamp--ok" data-stamp-in>已上线</span>';
  }

  /* 只取日期部分（索引卡卡头用） */
  function dayText(ts) {
    const full = UI.dateText(ts);
    return full ? full.slice(0, 10) : '';
  }

  function mineCard(post) {
    const g = post.galaxy || RM.galaxyOf(post.category);
    const book = post.book || {};
    const rank = post.status === 'approved' ? rankOf(post) : null;
    let note = '';
    const acts = [];

    if (post.status === 'pending') {
      note = '<p class="mine-card__note marginalia">审核中，通过后会出现在星图。处理完之后这里的状态会更新。</p>';
    } else if (post.status === 'rejected') {
      const reason = (post.reviewStatus && post.reviewStatus.reason) || '没有写明驳回原因，可以在线下找学习部查询。';
      note = '<div class="mine-card__reason marginalia" role="status">' +
          '<p class="mine-card__reason-label">' + UI.icon('alert') + '驳回原因</p>' +
          '<p class="mine-card__reason-text">' + UI.esc(reason) + '</p>' +
        '</div>' +
        '<p class="mine-card__note">照原因改一版就可以重新投稿，原文还留着，不用重打一遍。</p>';
      acts.push('<button type="button" class="btn btn--ghost btn--sm" data-refill="' + UI.esc(post.id) + '">照着改一版</button>');
    } else {
      note = rank
        ? '<p class="mine-card__rank">' + UI.icon('star') + '星榜第 <b>' + UI.esc(rank.rank) + '</b> / 共 <b>' + UI.esc(rank.total) + '</b> 位</p>'
        : '<p class="mine-card__rank">' + UI.icon('star') + '星榜还没收录这篇（星榜按共鸣数排序）</p>';
      acts.push('<a class="btn btn--ghost btn--sm" href="' + RM.PATHS.post + '?id=' + encodeURIComponent(post.id) + '">查看行星</a>');
    }

    return '<article class="index-card mine-card" style="--hue:' + g.hue + '" data-id="' + UI.esc(post.id) + '">' +
      statusStamp(post) +
      '<div class="mine-card__top">' +
        '<span class="mine-card__no">INDEX · NO.' + UI.esc(post.id) + '</span>' +
        '<span class="mine-card__date">' + UI.esc(dayText(post.time)) + '</span>' +
      '</div>' +
      '<p class="mine-card__book">《' + UI.esc(book.name || '未命名书籍') + '》' +
        (book.author ? ' · ' + UI.esc(book.author) : '') + '</p>' +
      '<h3 class="mine-card__title">' + UI.esc(post.title) + '</h3>' +
      '<div class="mine-card__meta">' + UI.galaxyChip(post.category, true) +
        '<span class="meta-item">' + UI.icon('clock') + UI.esc(UI.timeText(post.time)) + '</span>' +
        '<span class="meta-item">' + UI.icon('spark') + UI.num(post.likeCount) + ' 次共鸣</span>' +
        '<span class="meta-item">' + UI.icon('comment') + UI.num(post.commentCount) + ' 条观测记录</span>' +
      '</div>' +
      note +
      (acts.length ? '<div class="mine-card__acts">' + acts.join('') + '</div>' : '') +
      '</article>';
  }

  function renderTabs(counts) {
    el.tabs.innerHTML = TABS.map(function (t) {
      return '<button type="button" role="tab" data-filter="' + t.id + '"' +
        ' aria-selected="' + (state.filter === t.id ? 'true' : 'false') + '">' +
        t.label + '<span class="seg__count">' + (counts[t.id] || 0) + '</span></button>';
    }).join('');
  }

  function renderMine() {
    const list = state.mine || [];
    const counts = { all: list.length, pending: 0, approved: 0, rejected: 0 };
    list.forEach(function (p) { if (counts[p.status] != null) counts[p.status] += 1; });
    renderTabs(counts);

    if (!RM.auth.isLoggedIn()) {
      el.count.textContent = '未登录';
      el.list.innerHTML = UI.empty({
        title: '登录后能看到自己的投稿',
        desc: '审核状态、驳回原因和名次都跟着你的观测员身份走。',
        action: { href: '#authGate', label: '回到上面登录' },
      });
      paintMe(list);
      return;
    }
    if (!state.loadedOnce) return;

    const shown = state.filter === 'all' ? list : list.filter(function (p) { return p.status === state.filter; });
    el.count.textContent = '共 ' + list.length + ' 篇 · 已上线 ' + counts.approved + ' 篇';
    if (!shown.length) {
      el.list.innerHTML = UI.empty(list.length
        ? { title: '这个筛选下还没有稿子', desc: '换一个状态看看，或者去写一篇新的。', action: { href: '#top', label: '去写一篇' } }
        : { title: '还没有投稿', desc: '写好第一篇推荐语，它就会排进待审轨道。', action: { href: '#top', label: '去写一篇' } });
      paintMe(list);
      return;
    }
    el.list.innerHTML = shown.map(mineCard).join('');
    paintMe(list);
  }

  let mineSeq = 0;

  async function refreshMine() {
    const seq = ++mineSeq;
    if (!RM.auth.isLoggedIn()) {
      state.loadedOnce = false;
      state.mine = [];
      state.ranks = null;
      renderMine();
      return;
    }

    if (!state.loadedOnce) {
      el.count.textContent = '正在读取…';
      el.list.innerHTML = UI.skeleton(2);
    }

    try {
      const res = await Promise.all([
        API.myPosts(),
        API.rankAll().catch(function () { return null; }),
      ]);
      if (seq !== mineSeq) return; // 已经有更新的一次刷新
      state.mine = res[0] || [];
      state.ranks = res[1];
      state.loadedOnce = true;
    } catch (err) {
      if (seq !== mineSeq) return;
      state.loadedOnce = false;
      state.mine = [];
      el.count.textContent = '读取失败';
      renderTabs({});
      el.list.innerHTML = UI.empty({
        title: '投稿列表读不到',
        desc: (err && err.message) || '网络不太好，等一下再刷新试试。',
        action: { href: 'submit.html#mine', label: '重新读取' },
      });
      paintMe([]);
      UI.toast((err && err.message) || '投稿列表读不到', 'error');
      return;
    }
    renderMine();
  }

  /* ======================================================================
   * 个人位置
   * ==================================================================== */
  function bestRank(list) {
    const ranks = state.ranks;
    const me = RM.auth.user();
    if (!ranks || !ranks.length || !me) return null;
    const ids = {};
    (list || []).forEach(function (p) { ids[String(p.id)] = true; });
    const rows = ranks.filter(function (p) {
      return ids[String(p.id)] || (p.author && p.author.name === me.name);
    });
    if (!rows.length) return null;
    let best = rows[0];
    rows.forEach(function (p) { if (p.rank < best.rank) best = p; });
    return { rank: best.rank, total: ranks.length };
  }

  function paintMe(list) {
    const me = RM.auth.user();
    if (!me) {
      el.me.innerHTML = '<div class="sheet sheet--ruled pf-me-guest">' +
        '<p class="pf-me-guest__text marginalia">还没登录 · 登录后这里显示你的名字、投稿数、获赞和星榜最好名次。</p>' +
        '<a class="btn btn--ghost btn--sm" href="#authGate">去登录</a>' +
        '</div>';
      return;
    }

    const pending = list.filter(function (p) { return p.status === 'pending'; }).length;
    const approved = list.filter(function (p) { return p.status === 'approved'; }).length;
    const likes = list.reduce(function (n, p) { return n + (Number(p.likeCount) || 0); }, 0);
    const best = bestRank(list);

    el.me.innerHTML =
      '<div class="exlibris me-exlibris">' +
        '<span class="ribbon ribbon--long me-exlibris__ribbon" aria-hidden="true"></span>' +
        '<p class="exlibris__top">EX LIBRIS · 观测员藏书票</p>' +
        '<p class="exlibris__name">' + UI.esc(me.name) + '</p>' +
        '<p class="exlibris__line" aria-hidden="true"></p>' +
        '<p class="exlibris__meta">' + (me.role === 'reviewer' ? '审核人' : '投稿人 · 可投稿与点赞') +
          (pending ? ' · 审核中 ' + pending + ' 篇' : '') + '</p>' +
        '<div class="me-stats">' +
          '<div class="index-card mini-stat">' +
            '<span class="index-card__head mini-stat__label">BOOKS · 投稿</span>' +
            '<span class="mini-stat__num">' + list.length + '</span>' +
            '<span class="mini-stat__desc">已上线 ' + approved + ' 篇</span>' +
          '</div>' +
          '<div class="index-card mini-stat">' +
            '<span class="index-card__head mini-stat__label">LIKES · 获赞</span>' +
            '<span class="mini-stat__num">' + UI.num(likes) + '</span>' +
            '<span class="mini-stat__desc">读者点亮的共鸣</span>' +
          '</div>' +
          '<div class="index-card mini-stat">' +
            '<span class="index-card__head mini-stat__label">RANK · 排名</span>' +
            '<span class="mini-stat__num num-mono">' + (best ? 'NO.' + UI.esc(best.rank) : '—') + '</span>' +
            '<span class="mini-stat__desc">' + (best ? '星榜共 ' + UI.esc(best.total) + ' 位' : '还没入轨') + '</span>' +
          '</div>' +
        '</div>' +
        '<div class="me-acts">' +
          '<a class="btn btn--ghost btn--sm" href="#mine">看看我的投稿</a>' +
        '</div>' +
      '</div>';

    if (UI.paintAuth) UI.paintAuth();
  }

  /* ======================================================================
   * 交互绑定 / 启动
   * ==================================================================== */
  function bindTabs() {
    el.tabs.addEventListener('click', function (e) {
      const btn = e.target.closest('[data-filter]');
      if (!btn) return;
      const id = btn.getAttribute('data-filter');
      if (id === state.filter) return;
      state.filter = id;
      renderMine();
    });
  }

  /* ======================================================================
   * 草稿：登录跳转前保存，回跳后回填
   * ==================================================================== */
  function saveDraft() {
    try {
      const draft = {
        book: el.book.value,
        author: el.author.value,
        publisher: el.publisher.value,
        isbn: el.isbn.value,
        title: el.title.value,
        body: el.body.value,
        galaxy: state.galaxy,
      };
      if (!draft.book && !draft.author && !draft.publisher && !draft.isbn &&
          !draft.title && !draft.body && !draft.galaxy) {
        sessionStorage.removeItem(DRAFT_KEY);
        return;
      }
      sessionStorage.setItem(DRAFT_KEY, JSON.stringify(draft));
    } catch (e) { /* 隐私模式 / 存储满：忽略，不影响提交 */ }
  }

  function readDraft() {
    try {
      const raw = sessionStorage.getItem(DRAFT_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch (e) { return null; }
  }

  function clearDraft() {
    try { sessionStorage.removeItem(DRAFT_KEY); } catch (e) {}
  }

  function restoreDraft() {
    const draft = readDraft();
    if (!draft) return;
    clearDraft();
    el.book.value = draft.book || '';
    el.author.value = draft.author || '';
    el.publisher.value = draft.publisher || '';
    el.isbn.value = draft.isbn || '';
    el.title.value = draft.title || '';
    el.body.value = draft.body || '';
    selectGalaxy(draft.galaxy || '');
    paintCounters();
    el.success.hidden = true;
    el.form.hidden = false;
    UI.toast('登录回来了，刚才写的内容已经填回表单', 'info');
  }

  function refillFrom(post) {
    if (!post) return;
    const book = post.book || {};
    el.book.value = book.name || '';
    el.author.value = book.author || '';
    el.publisher.value = book.publisher || '';
    el.isbn.value = book.isbn || '';
    el.title.value = post.title || '';
    el.body.value = post.content || '';
    selectGalaxy(post.category || '');
    paintCounters();

    el.success.hidden = true;
    el.form.hidden = false;
    if (el.form.scrollIntoView) el.form.scrollIntoView({ block: 'start' });
    paintMe(state.mine);
    UI.toast('旧稿已填回表单，改完再发射一次', 'info');
  }

  function bindMine() {
    el.list.addEventListener('click', function (e) {
      const btn = e.target.closest('[data-refill]');
      if (!btn) return;
      const id = btn.getAttribute('data-refill');
      const post = state.mine.find(function (p) { return String(p.id) === String(id); });
      refillFrom(post);
    });
  }

  function paintGate() {
    el.gate.hidden = RM.auth.isLoggedIn();
  }

  function onAuthChange() {
    paintGate();
    refreshMine();
  }

  function boot() {
    el.gate = $('authGate');
    el.gateOrb = $('gateOrb');
    el.form = $('submitForm');
    el.success = $('successPanel');
    el.successOrb = $('successOrb');
    el.successBook = $('successBook');
    el.again = $('againBtn');
    el.picker = $('galaxyPicker');
    el.book = $('fBook');
    el.author = $('fAuthor');
    el.publisher = $('fPublisher');
    el.isbn = $('fIsbn');
    el.title = $('fTitle');
    el.body = $('fBody');
    el.titleCounter = $('titleCounter');
    el.bodyCounter = $('bodyCounter');
    el.bodyHint = $('bodyHint');
    el.submitBtn = $('submitBtn');
    el.submitLabel = $('submitLabel');
    el.tabs = $('mineTabs');
    el.count = $('mineCount');
    el.list = $('mineList');
    el.me = $('mePanel');

    UI.bindChrome();

    if (el.gateOrb) el.gateOrb.innerHTML = UI.planet('boarding', 190, 74, { ring: true });

    renderGalaxies();
    bindGalaxies();
    bindForm();
    bindTabs();
    bindMine();
    paintCounters();
    restoreDraft();
    paintGate();
    refreshMine();

    RM.auth.onChange(onAuthChange);
    RM.fx.reveal(document);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();