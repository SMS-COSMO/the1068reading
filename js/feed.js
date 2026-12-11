/* ===========================================================================
 * 信息流：独立推荐目录与首页共用。RM.feed.mount(root, { embedded, limit })；
 * 首次请求落定后派发 rm:feed:ready。数据读写只走 RM.api，用户内容一律转义。
 * =========================================================================== */
(function () {
  'use strict';
  const RM = window.RM;
  if (!RM || RM.feed) return;

  const UI = RM.ui;
  const API = RM.api;
  const STATS = ['posts', 'likes', 'authors', 'galaxies'];
  let feedCount = 0;

  function copy(path, fallback, vars) {
    return typeof RM.copy === 'function' ? RM.copy(path, fallback, vars) : fallback;
  }
  function esc(v) { return UI.esc(v); }

  /* 保留排序配置对外的形状，首次读取名称时才取文案。 */
  const SORTS = ['all', 'new', 'hot'].map(function (id) {
    return {
      id: id,
      get name() { return copy('feed.sort.' + id + '.label', id); },
      get title() { return copy('feed.sort.' + id + '.title', ''); },
    };
  });

  function feedCard(post, heading, liked, likeCount, countId) {
    const g = post.galaxy || RM.galaxyOf(post.category);
    const href = esc(RM.PATHS.post + '?id=' + encodeURIComponent(post.id));
    const book = post.book ? post.book.name : '';
    const bookAuthor = post.book && post.book.author;
    const label = book
      ? copy('feed.card.open', post.title, { book: book, title: post.title })
      : copy('feed.card.openWithoutBook', post.title, { title: post.title });
    const date = new Date(post.time);
    const posted = post.time && Number.isFinite(date.getTime()) ? UI.timeText(post.time) : '';
    const tags = Array.isArray(post.tags) ? post.tags.filter(Boolean).slice(0, 3) : [];
    const tagHtml = tags.length
      ? '<ul class="feed-card__tags" role="list" aria-label="' + esc(copy('feed.card.tags', '')) + '">' +
        tags.map(function (tag) { return '<li class="feed-tag">' + esc(tag) + '</li>'; }).join('') + '</ul>'
      : '';

    return '' +
      '<article class="feed-card" data-id="' + esc(post.id) + '">' +
        '<a class="feed-card__hit" href="' + href + '" aria-label="' + esc(label) + '">' +
          '<div class="feed-card__top">' +
            '<span class="feed-card__category">' + esc(g.name) + '</span>' +
            (post.rank ? '<span class="feed-card__rank">' +
              esc(copy('feed.card.rank', String(post.rank), { rank: post.rank })) + '</span>' : '') +
          '</div>' +
          '<' + heading + ' class="feed-card__title">' + esc(post.title) + '</' + heading + '>' +
          (book ? '<p class="feed-card__book">' + esc(copy('feed.card.book', book, { book: book })) +
            (bookAuthor ? '<span class="feed-card__book-author">' + esc(bookAuthor) + '</span>' : '') + '</p>' : '') +
          (post.preview ? '<p class="feed-card__excerpt">' + esc(post.preview) + '</p>' : '') +
          tagHtml +
          '<div class="feed-card__meta">' +
            '<span>' + esc(post.author.name) + '</span>' +
            (posted ? '<time datetime="' + date.toISOString() + '">' + esc(posted) + '</time>' : '') +
          '</div>' +
        '</a>' +
        '<div class="feed-card__foot">' +
          '<button type="button" class="like js-like" data-pid="' + esc(post.id) + '"' +
            ' aria-label="' + esc(copy('feed.card.likeLabel', post.title, { title: post.title })) + '"' +
            ' aria-describedby="' + countId + '" aria-pressed="' + liked + '"' + (liked ? ' data-liked="1"' : '') + '>' +
            UI.icon('like') + '<span class="like__label">' + esc(copy('feed.card.like', '')) + '</span>' +
            '<span class="like__num">' + esc(UI.num(likeCount)) + '</span></button>' +
          '<span class="feed__sr-only" id="' + countId + '">' + likeCountText(likeCount) + '</span>' +
          '<a class="foot-link" href="' + href + '#comments">' +
            esc(copy('feed.card.comments', UI.num(post.commentCount), { count: UI.num(post.commentCount) })) + '</a>' +
          '<span class="foot-item">' + esc(copy('feed.card.views', UI.num(post.viewCount), { count: UI.num(post.viewCount) })) + '</span>' +
        '</div>' +
      '</article>';
  }

  function likeCountText(count) {
    return esc(copy('feed.card.likeCount', String(count), { count: count }));
  }

  function errorBlock(err) {
    const needLogin = !!err && Number(err.status) === 401;
    const title = needLogin ? copy('feed.error.loginTitle', '') : copy('feed.error.loadTitle', '');
    const desc = (err && err.message) || copy('feed.error.description', '');
    const retry = needLogin ? copy('feed.error.login', '') : copy('feed.error.retry', '');
    return '<div class="feed__note feed__error" role="alert">' +
      '<p class="feed__note-title">' + esc(title) + '</p>' +
      '<p class="feed__note-desc">' + esc(desc) + '</p>' +
      '<button type="button" class="feed__button feed__retry">' + esc(retry) + '</button></div>';
  }

  function emptyBlock() {
    return '<div class="feed__note feed__empty">' +
      '<p class="feed__note-title">' + esc(copy('feed.empty.title', '')) + '</p>' +
      '<p class="feed__note-desc">' + esc(copy('feed.empty.description', '')) + '</p>' +
      '<a class="feed__button" href="' + esc(RM.PATHS.submit) + '">' + esc(copy('feed.empty.submit', '')) + '</a></div>';
  }

  function createFeed(root, opts) {
    opts = opts || {};
    if (!API || typeof API.feed !== 'function') return null;

    const embedded = opts.embedded === true || root.hasAttribute('data-feed-embed');
    const heading = embedded ? 'h3' : 'h2';
    const suffix = feedCount++ ? '-' + feedCount : '';
    const panelId = 'feedPanel' + suffix;
    const pendingLikes = new Set();
    const st = {
      sort: 'all',
      page: 1,
      items: [],
      hasMore: false,
      loading: false,
      error: null,
      liked: Object.create(null),
      ready: false,
    };

    root.classList.add('feed');
    let host = root.querySelector(':scope > .feed__inner');
    if (!host) {
      host = document.createElement('div');
      host.className = 'feed__inner';
      root.appendChild(host);
    }
    host.textContent = '';

    const tabsEl = document.createElement('div');
    tabsEl.className = 'feed__tabs';
    tabsEl.id = 'feedTabs' + suffix;
    tabsEl.setAttribute('data-guide', 'feed-tabs');
    tabsEl.setAttribute('role', 'tablist');
    tabsEl.setAttribute('aria-label', copy('feed.sort.label', ''));
    const tabs = SORTS.map(function (sort) {
      const tab = document.createElement('button');
      tab.type = 'button';
      tab.className = 'feed__tab';
      tab.id = tabsEl.id + '-' + sort.id;
      tab.setAttribute('data-sort', sort.id);
      tab.textContent = sort.name;
      tab.title = sort.title;
      tab.setAttribute('role', 'tab');
      tab.setAttribute('aria-controls', panelId);
      tabsEl.appendChild(tab);
      return tab;
    });
    host.appendChild(tabsEl);

    const statusEl = document.createElement('p');
    statusEl.className = 'feed__sr-only';
    statusEl.setAttribute('role', 'status');
    host.appendChild(statusEl);

    const panel = document.createElement('div');
    panel.className = 'feed__panel';
    panel.id = panelId;
    panel.tabIndex = 0;
    panel.setAttribute('role', 'tabpanel');
    const listEl = document.createElement('div');
    listEl.className = 'feed__list';
    listEl.id = 'feedList' + suffix;
    panel.appendChild(listEl);

    const moreWrap = document.createElement('div');
    moreWrap.className = 'feed__more';
    moreWrap.hidden = true;
    const moreBtn = document.createElement('button');
    moreBtn.type = 'button';
    moreBtn.className = 'feed__button feed__more-btn';
    const moreLabel = document.createElement('span');
    moreLabel.textContent = copy('feed.more.label', '');
    const morePage = document.createElement('span');
    morePage.className = 'feed__more-page';
    moreBtn.appendChild(moreLabel);
    moreBtn.appendChild(morePage);
    moreWrap.appendChild(moreBtn);
    panel.appendChild(moreWrap);
    host.appendChild(panel);

    function likeCountOf(post) {
      return (Number(post.likeCount) || 0) + (!post.liked && st.liked[post.id] ? 1 : 0);
    }
    function likedOf(post) { return !!post.liked || !!st.liked[post.id]; }
    function findItem(pid) {
      return st.items.find(function (post) { return String(post.id) === String(pid); });
    }
    function activeSortIndex() {
      return SORTS.findIndex(function (sort) { return sort.id === st.sort; });
    }
    function makeTabStop(index) {
      tabs.forEach(function (tab, i) { tab.tabIndex = index === i ? 0 : -1; });
    }
    function renderTabs() {
      const index = activeSortIndex();
      tabs.forEach(function (tab, i) { tab.setAttribute('aria-selected', String(index === i)); });
      makeTabStop(index);
      panel.setAttribute('aria-labelledby', tabs[index].id);
    }
    function renderList(start) {
      if (!st.items.length) {
        listEl.innerHTML = st.error ? errorBlock(st.error) : emptyBlock();
        return;
      }
      const cards = st.items.slice(start).map(function (post, i) {
        const countId = 'feedLikeCount' + suffix + '-' + (start + i);
        return feedCard(post, heading, likedOf(post), likeCountOf(post), countId);
      }).join('');
      if (start) {
        listEl.insertAdjacentHTML('beforeend', cards);
        if (document.activeElement === moreBtn) {
          const firstNewCard = listEl.children[start];
          if (firstNewCard) firstNewCard.querySelector('.feed-card__hit').focus();
        }
      } else listEl.innerHTML = cards;
    }
    function renderMore() {
      const show = st.hasMore && !st.error && st.items.length > 0;
      if (!show && document.activeElement === moreBtn) panel.focus({ preventScroll: true });
      moreWrap.hidden = !show;
      moreBtn.setAttribute('aria-disabled', String(st.loading));
      if (show) morePage.textContent = copy('feed.more.page', String(st.page + 1), { page: st.page + 1 });
    }

    /* 切换页签时以请求序号丢弃过期响应。翻页成功后才推进页码；失败保留旧条目。 */
    let reqSeq = 0;
    async function load(reset) {
      const seq = ++reqSeq;
      const page = reset ? 1 : st.page + 1;
      const start = reset ? 0 : st.items.length;
      const sort = st.sort;
      if (reset) {
        st.page = 1;
        st.items = [];
        st.error = null;
      }
      st.loading = true;
      listEl.setAttribute('aria-busy', 'true');
      if (reset) {
        const restoreFocus = listEl.contains(document.activeElement);
        const skel = '<div class="feed__skeleton" aria-hidden="true"><span></span><span></span><span></span></div>';
        listEl.innerHTML = skel.repeat(4);
        if (restoreFocus) panel.focus({ preventScroll: true });
      }
      statusEl.textContent = reset ? copy('feed.status.loading', '') : copy('feed.more.loading', '');
      renderMore();
      try {
        const res = await API.feed({ sort: sort, page: page });
        if (seq !== reqSeq) return;
        const items = res && Array.isArray(res.items) ? res.items : [];
        st.items = reset ? items : st.items.concat(items);
        st.page = (res && res.page) || page;
        st.hasMore = !!(res && res.hasMore);
        st.error = null;
        renderList(start);
        statusEl.textContent = items.length
          ? copy('feed.status.results', '', { sort: SORTS[activeSortIndex()].name, count: st.items.length })
          : reset ? copy('feed.empty.title', '') : '';
      } catch (err) {
        if (seq !== reqSeq) return;
        statusEl.textContent = '';
        if (!reset && st.items.length) {
          UI.toast((err && err.message) || copy('feed.more.error', ''), 'error');
        } else {
          st.error = err;
          renderList(0);
        }
      } finally {
        if (seq === reqSeq) {
          st.loading = false;
          listEl.setAttribute('aria-busy', 'false');
          renderMore();
          if (!st.ready) {
            st.ready = true;
            document.dispatchEvent(new CustomEvent('rm:feed:ready', {
              detail: { embedded: embedded, count: st.items.length, sort: st.sort },
            }));
          }
        }
      }
    }

    async function handleLike(pid, btn) {
      if (btn.getAttribute('data-liked') === '1' || st.liked[pid]) {
        UI.toast(copy('feed.like.alreadySent', ''), 'info');
        return;
      }
      if (pendingLikes.has(pid)) return;
      const auth = RM.auth;
      if (!auth || !auth.isLoggedIn()) {
        UI.toast(copy('feed.like.needLogin', ''), 'warn');
        if (auth) auth.login();
        return;
      }
      pendingLikes.add(pid);
      btn.setAttribute('aria-disabled', 'true');
      try {
        await API.likePost(pid);
        st.liked[pid] = true;
        paintLike(pid);
      } catch (err) {
        if (err && Number(err.status) === 401) {
          UI.toast(copy('feed.like.expired', ''), 'warn');
          auth.login();
        } else {
          UI.toast((err && err.message) || copy('feed.like.error', ''), 'error');
        }
      } finally {
        pendingLikes.delete(pid);
        btn.removeAttribute('aria-disabled');
      }
    }

    function paintLike(pid) {
      const item = findItem(pid);
      if (!item) return;
      const count = likeCountOf(item);
      root.querySelectorAll('.js-like').forEach(function (btn) {
        if (btn.getAttribute('data-pid') !== pid) return;
        btn.setAttribute('data-liked', '1');
        btn.setAttribute('aria-pressed', 'true');
        btn.querySelector('.like__num').textContent = UI.num(count);
        const desc = document.getElementById(btn.getAttribute('aria-describedby'));
        if (desc) desc.textContent = copy('feed.card.likeCount', String(count), { count: count });
      });
    }

    function paintStats() {
      if (embedded) return;
      const statsEl = document.querySelector('[data-feed-stats]');
      if (!statsEl) return;
      if (typeof API.stats !== 'function') { statsEl.hidden = true; return; }
      API.stats().then(function (stats) {
        statsEl.innerHTML = '<dl class="feed-stats" aria-label="' + esc(copy('feed.stats.label', '')) + '">' +
          STATS.map(function (key) {
            return '<div class="feed-stat"><dt>' + esc(copy('feed.stats.' + key, '')) + '</dt><dd>' +
              esc(stats[key] == null ? copy('shared.emptyValue', '—') : stats[key]) + '</dd></div>';
          }).join('') + '</dl>';
      }).catch(function () { statsEl.hidden = true; });
    }

    function setSort(sort) {
      if (sort === st.sort || !SORTS.some(function (s) { return s.id === sort; })) return;
      st.sort = sort;
      renderTabs();
      return load(true);
    }
    function loadMore() {
      if (!st.loading && st.hasMore) return load(false);
    }

    tabsEl.addEventListener('click', function (e) {
      const i = tabs.indexOf(e.target.closest('.feed__tab'));
      if (i !== -1) setSort(SORTS[i].id);
    });
    /* 方向键只移动焦点；确认选择才发请求。Tab 离开后，下次回到当前页签。 */
    tabsEl.addEventListener('keydown', function (e) {
      const i = tabs.indexOf(e.target);
      if (i === -1) return;
      let next;
      switch (e.key) {
        case 'ArrowLeft': next = (i + tabs.length - 1) % tabs.length; break;
        case 'ArrowRight': next = (i + 1) % tabs.length; break;
        case 'Home': next = 0; break;
        case 'End': next = tabs.length - 1; break;
        default: return;
      }
      e.preventDefault();
      makeTabStop(next);
      tabs[next].focus();
    });
    tabsEl.addEventListener('focusout', function (e) {
      if (!tabsEl.contains(e.relatedTarget)) makeTabStop(activeSortIndex());
    });

    listEl.addEventListener('click', function (e) {
      const like = e.target.closest('.js-like');
      if (like) handleLike(like.getAttribute('data-pid'), like);
      const retry = e.target.closest('.feed__retry');
      if (!retry) return;
      if (st.error && Number(st.error.status) === 401 && RM.auth) RM.auth.login();
      else load(true);
    });
    moreBtn.addEventListener('click', loadMore);

    /* 首页自行绑定顶栏，独立推荐页无需另设页面脚本。 */
    if (!embedded && UI.bindChrome) UI.bindChrome();
    paintStats();
    renderTabs();
    load(true);

    return {
      root: root,
      embedded: embedded,
      state: st,
      setSort: setSort,
      reload: function () { return load(true); },
      loadMore: loadMore,
    };
  }

  function mount(root, opts) {
    if (!root) return null;
    if (root.__rmFeed) return root.__rmFeed;
    const control = createFeed(root, opts);
    root.__rmFeed = control;
    return control;
  }

  function mountAll() {
    document.querySelectorAll('[data-feed]').forEach(function (el) {
      mount(el, { embedded: el.hasAttribute('data-feed-embed') });
    });
  }

  RM.feed = { mount: mount, mountAll: mountAll, SORTS: SORTS };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mountAll);
  else mountAll();
})();
