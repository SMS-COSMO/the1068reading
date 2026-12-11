/* 投稿表单、登录草稿、审核回执和「我的投稿」。显示文案由 content.json 提供。 */
(function () {
  'use strict';
  const RM = window.RM;
  const UI = RM.ui;
  const API = RM.api;
  const MIN_TITLE = 4;
  const MAX_TITLE = 40;
  const MIN_BODY = 20;
  const MAX_BODY = 800;
  const MAX_TAGS = 3;
  const MAX_TAG_LENGTH = 12;
  const DRAFT_KEY = 'rm-submit-draft';
  const TABS = ['all', 'pending', 'approved', 'rejected'];
  const state = { galaxy: '', tags: [], filter: 'all', mine: [], ranks: [], loaded: false, submitting: false };
  const el = {};
  let mineSeq = 0;

  function copy(key, vars) { return RM.copy('submit.' + key, '', vars); }
  function text(key, vars) { return UI.esc(copy(key, vars)); }
  function $(id) { return document.getElementById(id); }

  function renderGalaxies() {
    el.picker.innerHTML = RM.GALAXIES.filter(function (g) { return g.name; }).map(function (g) {
      return '<button type="button" class="chip chip--galaxy" data-galaxy="' + UI.esc(g.name) + '"' +
        ' aria-pressed="false" title="' + UI.esc(g.blurb) + '">' + UI.esc(g.name) + '</button>';
    }).join('');
  }

  function selectGalaxy(name) {
    state.galaxy = RM.GALAXIES.some(function (g) { return g.name === name; }) ? name : '';
    el.picker.querySelectorAll('[data-galaxy]').forEach(function (btn) {
      btn.setAttribute('aria-pressed', String(btn.dataset.galaxy === state.galaxy));
    });
  }

  function normalizeTags(raw) {
    if (!Array.isArray(raw)) return [];
    const out = [];
    raw.forEach(function (value) {
      if (typeof value !== 'string' || out.length >= MAX_TAGS) return;
      const name = value.trim().slice(0, MAX_TAG_LENGTH);
      if (name && !out.includes(name)) out.push(name);
    });
    return out;
  }

  function setTags(raw) {
    const names = Array.from(el.tagPicker.querySelectorAll('[data-tag]'), function (btn) { return btn.dataset.tag; });
    state.tags = normalizeTags(Array.isArray(raw) ? raw.filter(function (v) {
      return typeof v === 'string' && names.includes(v.trim());
    }) : []);
    paintTags();
  }

  function renderTags() {
    el.tagPicker.innerHTML = (RM.TAGS || []).filter(function (t) { return t.name; }).map(function (t) {
      return '<button type="button" class="chip chip--tag" data-tag="' + UI.esc(t.name) + '"' +
        ' aria-pressed="false" title="' + UI.esc(t.desc) + '">' + UI.esc(t.name) + '</button>';
    }).join('');
  }

  function paintTags() {
    const full = state.tags.length >= MAX_TAGS;
    el.tagPicker.querySelectorAll('[data-tag]').forEach(function (btn) {
      const on = state.tags.includes(btn.dataset.tag);
      btn.setAttribute('aria-pressed', String(on));
      btn.setAttribute('aria-disabled', String(full && !on));
    });
    el.tagHint.textContent = copy(full ? 'tags.full' : 'tags.selected', { count: state.tags.length, max: MAX_TAGS });
  }

  function toggleTag(name) {
    const index = state.tags.indexOf(name);
    if (index >= 0) state.tags.splice(index, 1);
    else if (state.tags.length >= MAX_TAGS) {
      UI.toast(copy('tags.limit', { max: MAX_TAGS }), 'warn');
      return;
    } else state.tags.push(name);
    paintTags();
  }

  function tagChips(raw, className) {
    const tags = normalizeTags(raw);
    if (!tags.length) return '';
    return '<ul class="' + className + '" role="list" aria-label="' + text('fields.tags.label') + '">' + tags.map(function (name) {
      return '<li class="chip chip--sm tag-chip">' + UI.esc(name) + '</li>';
    }).join('') + '</ul>';
  }

  function paintCounters() {
    const title = el.title.value.trim().length;
    const body = el.body.value.trim().length;
    el.titleCounter.textContent = copy('form.counter', { count: title, max: MAX_TITLE });
    el.bodyCounter.textContent = copy('form.counter', { count: body, max: MAX_BODY });
    el.titleCounter.classList.toggle('is-low', title > 0 && title < MIN_TITLE);
    el.bodyCounter.classList.toggle('is-low', body > 0 && body < MIN_BODY);
    el.bodyHint.textContent = body === 0 ? copy('form.bodyMinimum', { min: MIN_BODY })
      : body < MIN_BODY ? copy('form.bodyRemaining', { count: MIN_BODY - body }) : copy('form.bodyReady');
    el.submitBtn.disabled = state.submitting || body < MIN_BODY;
  }

  function setBusy(busy) {
    state.submitting = busy;
    el.submitLabel.textContent = copy(busy ? 'form.sending' : 'form.submit');
    el.submitBtn.classList.toggle('is-busy', busy);
    el.form.setAttribute('aria-busy', String(busy));
    paintCounters();
  }

  function invalid(key, input, vars) {
    UI.toast(copy('validation.' + key, vars), 'error');
    if (!input) return;
    input.focus({ preventScroll: true });
    input.scrollIntoView({ block: 'center' });
  }

  async function onSubmit(event) {
    event.preventDefault();
    if (state.submitting) return;

    const book = {
      name: el.book.value.trim(),
      author: el.author.value.trim(),
      publisher: el.publisher.value.trim(),
      isbn: el.isbn.value.replace(/[\s-]/g, ''),
    };
    const title = el.title.value.trim();
    const content = el.body.value.trim();
    const category = state.galaxy;
    if (!book.name) return invalid('book', el.book);
    if (!book.author) return invalid('author', el.author);
    if (!book.publisher) return invalid('publisher', el.publisher);
    if (book.isbn && !/^(\d{10}|\d{13})$/.test(book.isbn)) return invalid('isbn', el.isbn);
    if (!category) return invalid('category', el.picker.querySelector('[data-galaxy]'));
    if (title.length < MIN_TITLE) return invalid('titleShort', el.title, { min: MIN_TITLE });
    if (title.length > MAX_TITLE) return invalid('titleLong', el.title, { max: MAX_TITLE });
    if (content.length < MIN_BODY) return invalid('bodyShort', el.body, { min: MIN_BODY });
    if (content.length > MAX_BODY) return invalid('bodyLong', el.body, { max: MAX_BODY });

    if (!RM.auth.isLoggedIn()) saveDraft();
    setBusy(true);
    try {
      if (!await RM.auth.requireLogin({ reason: copy('gate.required') })) return;
      const post = await API.publishPost({ title: title, category: category, book: book, content: content, tags: normalizeTags(state.tags) });
      showSuccess(post, book.name, category);
      UI.toast(copy('success.toast'), 'ok');
      await refreshMine();
    } catch (err) {
      UI.toast((err && err.message) || copy('validation.failed'), 'error');
    } finally {
      setBusy(false);
    }
  }

  function showSuccess(post, book, category) {
    el.successBook.textContent = copy('success.summary', {
      book: (post && post.book && post.book.name) || book,
      category: (post && post.category) || category,
    });
    // 老后端不返回 tags；只在接口确认有标签时显示，不声称旧后端存下了标签。
    el.successTags.innerHTML = tagChips(post && post.tags, 'success-panel__chips');
    clearDraft();
    el.form.hidden = true;
    el.success.hidden = false;
    el.successTitle.focus({ preventScroll: true });
    el.success.scrollIntoView({ block: 'start' });
    resetForm();
  }

  function resetForm() {
    el.form.reset();
    selectGalaxy('');
    setTags([]);
    paintCounters();
  }

  function mineCard(post) {
    const status = TABS.slice(1).includes(post.status) ? post.status : 'approved';
    const style = { pending: 'pending', rejected: 'bad', approved: 'ok' }[status];
    const book = post.book || {};
    const date = UI.dateText(post.time);
    const rank = state.ranks.find(function (entry) { return String(entry.id) === String(post.id); });
    let note = '';
    let action = '';
    if (status === 'pending') {
      note = '<p class="mine-card__note marginalia">' + text('mine.pendingNote') + '</p>';
    } else if (status === 'rejected') {
      note = '<div class="mine-card__reason marginalia"><p><strong>' + text('mine.reasonLabel') + '</strong></p>' +
        '<p>' + UI.esc((post.reviewStatus && post.reviewStatus.reason) || copy('mine.reasonMissing')) + '</p></div>' +
        '<p class="mine-card__note">' + text('mine.rejectedNote') + '</p>';
      action = '<button type="button" class="btn btn--ghost btn--sm" data-refill="' + UI.esc(post.id) + '">' + text('mine.refill') + '</button>';
    } else {
      note = '<p class="mine-card__rank">' + UI.icon('like') + (rank
        ? text('mine.rank', { rank: rank.rank, total: state.ranks.length }) : text('mine.unranked')) + '</p>';
      action = '<a class="btn btn--ghost btn--sm" href="' + RM.PATHS.post + '?id=' + encodeURIComponent(post.id) + '">' + text('mine.view') + '</a>';
    }
    const name = book.name || copy('mine.untitledBook');
    return '<article class="index-card mine-card">' +
      '<div class="index-card__head mine-card__top"><p>' + text('mine.index', { id: post.id }) +
      (date ? '<span class="mine-card__date">' + UI.esc(date.slice(0, 10)) + '</span>' : '') + '</p>' +
      '<span class="stamp stamp--' + style + '">' + text('mine.filters.' + status) + '</span></div>' +
      '<p class="mine-card__book">' + (book.author ? text('mine.bookWithAuthor', { book: name, author: book.author }) : text('mine.book', { book: name })) + '</p>' +
      '<h3 class="mine-card__title">' + UI.esc(post.title) + '</h3>' +
      '<div class="mine-card__meta">' + UI.galaxyChip(post.category, true) +
        '<span class="meta-item">' + UI.icon('like') + text('mine.likes', { count: UI.num(post.likeCount) }) + '</span>' +
        '<span class="meta-item">' + UI.icon('comment') + text('mine.comments', { count: UI.num(post.commentCount) }) + '</span></div>' +
      tagChips(post.tags, 'mine-card__tags') + note + (action ? '<div class="mine-card__acts">' + action + '</div>' : '') + '</article>';
  }

  function makeTabs() {
    el.tabs.innerHTML = TABS.map(function (id) {
      return '<button type="button" role="tab" id="mine-tab-' + id + '" data-filter="' + id +
        '" aria-controls="mineList"><span>' + text('mine.filters.' + id) + '</span> <span class="seg__count"></span></button>';
    }).join('');
  }

  function paintTabs(counts) {
    el.tabs.querySelectorAll('[data-filter]').forEach(function (btn) {
      const selected = btn.dataset.filter === state.filter;
      btn.setAttribute('aria-selected', String(selected));
      btn.tabIndex = selected ? 0 : -1;
      btn.querySelector('.seg__count').textContent = counts[btn.dataset.filter] || 0;
    });
    el.list.setAttribute('aria-labelledby', 'mine-tab-' + state.filter);
  }

  function mineEmpty(key, href, label, reason) {
    return UI.empty({ title: copy('mine.' + key + '.title'), desc: reason || copy('mine.' + key + '.description'), action: { href: href, label: copy(label) } });
  }

  function renderMine() {
    const list = state.mine;
    const counts = { all: list.length, pending: 0, approved: 0, rejected: 0 };
    list.forEach(function (post) { if (TABS.slice(1).includes(post.status)) counts[post.status] += 1; });
    paintTabs(counts);
    if (!RM.auth.isLoggedIn()) {
      el.count.textContent = copy('mine.loggedOut');
      el.list.innerHTML = mineEmpty('guest', '#authGate', 'links.login');
    } else if (state.loaded) {
      const shown = state.filter === 'all' ? list : list.filter(function (post) { return post.status === state.filter; });
      el.count.textContent = copy('mine.count', { total: list.length, approved: counts.approved });
      el.list.innerHTML = shown.length ? shown.map(mineCard).join('')
        : mineEmpty(list.length ? 'noMatch' : 'empty', '#submitForm', 'links.write');
    }
    paintMe(list, counts);
  }

  async function refreshMine() {
    const seq = ++mineSeq;
    if (!RM.auth.isLoggedIn()) {
      state.loaded = false;
      state.mine = [];
      state.ranks = [];
      el.list.removeAttribute('aria-busy');
      renderMine();
      return;
    }
    if (!state.loaded) {
      el.count.textContent = copy('mine.loading');
      el.list.innerHTML = UI.skeleton(2);
      paintTabs({});
    }
    el.list.setAttribute('aria-busy', 'true');
    try {
      const [mine, ranks] = await Promise.all([API.myPosts(), API.rankAll().catch(function () { return []; })]);
      if (seq !== mineSeq) return;
      state.mine = mine || [];
      state.ranks = ranks || [];
      state.loaded = true;
      renderMine();
    } catch (err) {
      if (seq !== mineSeq) return;
      state.loaded = false;
      state.mine = [];
      state.ranks = [];
      el.count.textContent = copy('mine.loadFailed');
      paintTabs({});
      el.list.innerHTML = mineEmpty('error', 'submit.html#mine', 'mine.retry', err && err.message);
      paintMe([], { pending: 0, approved: 0 });
    } finally {
      if (seq === mineSeq) el.list.removeAttribute('aria-busy');
    }
  }

  function paintMe(list, counts) {
    const reader = RM.auth.user();
    if (!reader) {
      el.me.innerHTML = '<div class="sheet pf-me-guest"><p class="marginalia">' + text('reader.guest') + '</p><a class="btn btn--ghost btn--sm" href="#authGate">' + text('links.login') + '</a></div>';
      return;
    }
    const ids = new Set(list.map(function (post) { return String(post.id); }));
    const best = state.ranks.find(function (entry) { return ids.has(String(entry.id)); });
    const likes = list.reduce(function (n, post) { return n + (Number(post.likeCount) || 0); }, 0);
    function stat(key, value, detail) {
      return '<div class="index-card mini-stat"><dt class="index-card__head">' + text('reader.' + key) + '</dt>' +
        '<dd class="mini-stat__num">' + UI.esc(value) + '</dd><dd class="mini-stat__desc">' + UI.esc(detail) + '</dd></div>';
    }
    el.me.innerHTML = '<div class="exlibris me-exlibris">' +
      '<span class="ribbon" aria-hidden="true"></span><p class="exlibris__top">' + text('reader.kicker') + '</p>' +
      '<h2 class="exlibris__name">' + UI.esc(reader.name) + '</h2><span class="exlibris__line" aria-hidden="true"></span>' +
      '<p class="exlibris__meta">' + (counts.pending ? text('reader.pending', { count: counts.pending }) : text('reader.role')) + '</p>' +
      '<dl class="me-stats">' + stat('posts', list.length, copy('reader.approved', { count: counts.approved })) +
        stat('likes', UI.num(likes), copy('reader.likesDetail')) +
        stat('rank', best ? copy('reader.rankValue', { rank: best.rank }) : RM.copy('shared.emptyValue'),
          best ? copy('reader.rankDetail', { total: state.ranks.length }) : copy('reader.unranked')) + '</dl>' +
      '<a class="btn btn--ghost btn--sm" href="#mine">' + text('links.mine') + '</a></div>';
  }

  function saveDraft() {
    try {
      const draft = { book: el.book.value, author: el.author.value, publisher: el.publisher.value, isbn: el.isbn.value,
        title: el.title.value, body: el.body.value, galaxy: state.galaxy, tags: state.tags.slice() };
      if (Object.values(draft).some(function (value) { return value.length > 0; })) localStorage.setItem(DRAFT_KEY, JSON.stringify(draft));
    } catch (err) { /* 存储被禁用时仍允许登录。 */ }
  }

  function clearDraft() {
    try { localStorage.removeItem(DRAFT_KEY); } catch (err) { /* 存储被禁用。 */ }
  }

  function fill(fields, galaxy, tags) {
    ['book', 'author', 'publisher', 'isbn', 'title', 'body'].forEach(function (key) { el[key].value = fields[key] || ''; });
    selectGalaxy(galaxy);
    setTags(tags);
    paintCounters();
    el.form.hidden = false;
    el.success.hidden = true;
  }

  function restoreDraft() {
    if (!RM.auth.isLoggedIn()) return;
    let draft;
    try { draft = JSON.parse(localStorage.getItem(DRAFT_KEY)); } catch (err) { return; }
    if (!draft || typeof draft !== 'object') return;
    clearDraft();
    fill(draft, draft.galaxy, draft.tags);
    UI.toast(copy('draft.restored'), 'info');
  }

  function bindForm() {
    el.picker.addEventListener('click', function (event) {
      const btn = event.target.closest('[data-galaxy]');
      if (btn) selectGalaxy(state.galaxy === btn.dataset.galaxy ? '' : btn.dataset.galaxy);
    });
    el.tagPicker.addEventListener('click', function (event) {
      const btn = event.target.closest('[data-tag]');
      if (btn) toggleTag(btn.dataset.tag);
    });
    document.addEventListener('click', function (event) {
      if (event.target.closest('.js-auth') && !RM.auth.isLoggedIn()) saveDraft();
    }, true);
    el.form.addEventListener('submit', onSubmit);
    [el.title, el.body].forEach(function (input) {
      input.addEventListener('input', paintCounters);
      input.addEventListener('change', paintCounters);
    });
    el.again.addEventListener('click', function () {
      resetForm();
      el.success.hidden = true;
      el.form.hidden = false;
      el.book.focus({ preventScroll: true });
      el.form.scrollIntoView({ block: 'start' });
    });
    el.list.addEventListener('click', function (event) {
      const btn = event.target.closest('[data-refill]');
      if (!btn) return;
      const post = state.mine.find(function (item) { return String(item.id) === btn.dataset.refill; });
      if (!post) return;
      const book = post.book || {};
      clearDraft();
      fill({ book: book.name, author: book.author, publisher: book.publisher, isbn: book.isbn, title: post.title, body: post.content }, post.category, post.tags);
      el.title.focus({ preventScroll: true });
      el.form.scrollIntoView({ block: 'start' });
      UI.toast(copy('draft.refilled'), 'info');
    });
  }

  function bindTabs() {
    el.tabs.addEventListener('click', function (event) {
      const btn = event.target.closest('[data-filter]');
      if (!btn || state.filter === btn.dataset.filter) return;
      state.filter = btn.dataset.filter;
      renderMine();
    });
    el.tabs.addEventListener('keydown', function (event) {
      const btn = event.target.closest('[data-filter]');
      if (!btn || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      const current = TABS.indexOf(btn.dataset.filter);
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? TABS.length - 1
        : (current + (event.key === 'ArrowLeft' ? -1 : 1) + TABS.length) % TABS.length;
      const target = $('mine-tab-' + TABS[next]);
      target.click();
      target.focus();
    });
  }

  function paintGate() { el.gate.hidden = RM.auth.isLoggedIn(); }

  function boot() {
    Object.entries({ gate: 'authGate', form: 'submitForm', success: 'successPanel', successTitle: 'successTitle',
      successBook: 'successBook', successTags: 'successTags', again: 'againBtn', picker: 'galaxyPicker', tagPicker: 'tagPicker',
      tagHint: 'tagPickerHint', book: 'fBook', author: 'fAuthor', publisher: 'fPublisher', isbn: 'fIsbn', title: 'fTitle',
      body: 'fBody', titleCounter: 'titleCounter', bodyCounter: 'bodyCounter', bodyHint: 'bodyHint', submitBtn: 'submitBtn',
      submitLabel: 'submitLabel', tabs: 'mineTabs', count: 'mineCount', list: 'mineList', me: 'mePanel' }).forEach(function ([key, id]) { el[key] = $(id); });
    UI.bindChrome();
    renderGalaxies();
    renderTags();
    paintTags();
    paintCounters();
    makeTabs();
    bindForm();
    bindTabs();
    restoreDraft();
    paintGate();
    refreshMine();
    RM.auth.onChange(function () { paintGate(); refreshMine(); });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
