/* ==========================================================================
 * post.js —— 推荐详情页（一篇推荐语）
 *
 * 数据：RM.api.getPost(id) / feed({sort:'hot',page:1}) / likePost / likeComment / publishComment
 * 渲染：全部走 RM.ui 组件，插入 HTML 的文字一律 RM.ui.esc()
 * 页面：post.html?id=<pid>
 * ========================================================================== */
(function () {
  'use strict';
  if (window.__RM_SHELL_TOP__) return;

  const RM = window.RM;
  const UI = RM.ui;
  const API = RM.api;
  const PATHS = RM.PATHS;
  const COMMENT_MAX = 300;

  const root = document.getElementById('postRoot');
  const postId = new URLSearchParams(location.search).get('id');

  let post = null;
  let comments = [];
  let likeBusy = false;
  let hashScrolls = 0;

  /* ======================================================================
   * 小工具
   * ==================================================================== */
  const esc = UI.esc;

  function copy(path, vars) {
    return RM.copy('post.runtime.' + path, '', vars);
  }

  function htmlCopy(path, vars) {
    return esc(copy(path, vars));
  }

  function emptyValue() {
    return RM.copy('shared.emptyValue', '');
  }

  function hueOf(galaxy) {
    const hue = galaxy && galaxy.hue;
    return hue != null && Number.isFinite(Number(hue)) ? Number(hue) : 190;
  }

  function bookName(p) {
    return (p && p.book && p.book.name) || copy('book.untitled');
  }

  function bookTitleHtml(p) {
    return htmlCopy('book.formatTitle', { book: bookName(p) });
  }

  function shareTitle(p) {
    return copy('meta.shareTitle', { book: bookName(p), title: p.title || '' });
  }

  function applyHue(hue) {
    if (root) root.style.setProperty('--hue', hue);
    document.documentElement.style.setProperty('--hue', hue);
  }

  function setContent(selector, text) {
    const el = document.querySelector(selector);
    if (el) el.setAttribute('content', text);
  }

  /* 后端 message 通道目前不可靠（ui.js 在 api.js 之前加载，桥没注册成功），
     页面自己弹提示；万一以后桥修好了，同文案的提示不再重复弹。 */
  function toastOnce(text, kind) {
    const host = document.querySelector('.toasts');
    if (host) {
      for (let i = 0; i < host.children.length; i++) {
        if (host.children[i].textContent.indexOf(text) >= 0) return;
      }
    }
    UI.toast(text, kind);
  }

  /* 本地点赞/留言时如果 token 已失效，后端会回 401：这时直接引导重新登录。 */
  function handleAuthFailure(err) {
    if (err && Number(err.status) === 401) {
      UI.toast(copy('auth.expired'), 'warn');
      RM.auth.login();
      return true;
    }
    return false;
  }

  function setMeta(p) {
    const book = bookName(p);
    const desc = copy('meta.description', {
      book: book,
      title: p.title || '',
      preview: String(p.preview || '').slice(0, 80),
    });
    document.title = copy('meta.title', { book: book });
    setContent('meta[name="description"]', desc);
    setContent('meta[property="og:title"]', shareTitle(p));
    setContent('meta[property="og:description"]', desc);
    setContent('meta[property="og:url"]', location.href.split('#')[0]);
  }

  function splitParagraphs(text) {
    return String(text || '')
      .split(/\r?\n+/)
      .map(function (s) { return s.trim(); })
      .filter(Boolean);
  }

  /* 正文切成「卷首引文 + 正文」：
     多段正文 → 第一段抬成引文（.quote-lead），其余进书页；
     单段长文 → 在第一句处断开，引文在上、余下的字接着排（不重复、不丢字）。 */
  function splitLead(text) {
    const blocks = splitParagraphs(text);
    if (!blocks.length) return { lead: '', body: [] };
    if (blocks.length > 1) return { lead: blocks[0], body: blocks.slice(1) };

    const first = blocks[0];
    const m = first.match(/^[\s\S]{18,110}?[。！？!?]/);
    if (m && first.length - m[0].length >= 60) {
      return { lead: m[0].trim(), body: [first.slice(m[0].length).trim()] };
    }
    return { lead: '', body: blocks };
  }

  function proseHtml(blocks, dropcap) {
    if (!blocks.length) {
      return '<p class="post-prose__none">' + htmlCopy('article.noBody') + '</p>';
    }
    return blocks.map(function (t, i) {
      const cls = (dropcap && i === 0) ? ' class="dropcap"' : '';
      return '<p' + cls + '>' + esc(t) + '</p>';
    }).join('');
  }

  function quoteHtml(lead, authorName) {
    if (!lead) return '';
    return '<blockquote class="quote-lead post-quote">' + esc(lead) +
        '<span class="quote-lead__by">' + htmlCopy('article.quoteByline', { author: authorName }) + '</span>' +
      '</blockquote>';
  }

  /* ======================================================================
   * 骨架 / 异常态
   * ==================================================================== */
  function renderSkeleton() {
    root.setAttribute('aria-busy', 'true');
    let bars = '';
    for (let i = 0; i < 6; i++) bars += '<span class="skel"></span>';
    root.innerHTML =
      pageHeadHtml(copy('head.loading'), PATHS.explore) +
      '<div class="wrap post-skel" aria-hidden="true">' +
        '<div class="skel-card sheet">' +
          '<span class="skel skel--orb"></span>' +
          '<span class="skel skel--line"></span>' +
          '<span class="skel skel--line"></span>' +
          '<span class="skel skel--line skel--short"></span>' +
        '</div>' +
        '<div class="post-skel__body">' + bars + '</div>' +
      '</div>';
  }

  function pageHeadHtml(label, backHref) {
    return '<section class="page-head">' +
        '<div class="wrap page-head__bar">' +
          '<a class="post-back" href="' + esc(backHref || PATHS.explore) + '">' +
            '<span aria-hidden="true">←</span> ' + esc(RM.copy('post.back', '')) + '</a>' +
          '<p class="chap"><span class="chap__no">00</span>' + esc(label) + '</p>' +
        '</div>' +
      '</section>';
  }

  /* 一摞横放的书：空状态 / 404 的主视觉（结构同 404.html） */
  function bookStackHtml(compact) {
    const hues = compact ? [200, 340, 28] : [28, 200, 340, 150];
    const widths = compact ? [88, 104, 94] : [124, 148, 132, 152];
    const rots = compact ? [-5, 3, -2] : [-6, 4, -2, 2.5];
    const step = compact ? 14 : 18;
    return '<div class="book-stack' + (compact ? ' post-stack--sm' : '') + '" aria-hidden="true">' +
      hues.map(function (h, i) {
        return '<i class="book-stack__item" style="top:' + (i * step) + 'px;--rot:' + rots[i] +
          'deg;width:' + widths[i] + 'px;--hue:' + h + '"></i>';
      }).join('') +
    '</div>';
  }

  /* 空状态：一摞书 + 页码 + 说明（不再是一个空图标） */
  function emptyBookHtml(opts) {
    let action = '';
    if (opts.retry) {
      action = '<button type="button" class="btn btn--ghost post-empty__act js-retry">' + htmlCopy('actions.retry') + '</button>';
    } else if (opts.login) {
      action = '<button type="button" class="btn btn--ghost post-empty__act js-login">' + htmlCopy('actions.login') + '</button>';
    } else if (opts.href) {
      action = '<a class="btn btn--ghost post-empty__act" href="' + esc(opts.href) + '">' + esc(opts.label) + '</a>';
    }
    return '<div class="post-empty">' +
        '<div class="sheet post-empty__card">' +
          bookStackHtml() +
          '<p class="pagenum">' + htmlCopy('article.pageNumber', { page: opts.page }) + '</p>' +
          '<h1 class="post-empty__title">' + esc(opts.title) + '</h1>' +
          '<p class="post-empty__desc">' + esc(opts.desc) + '</p>' +
          action +
        '</div>' +
      '</div>';
  }

  function renderMissing() {
    document.title = copy('meta.missingTitle');
    setContent('meta[name="description"]', copy('meta.missingDescription'));
    root.setAttribute('aria-busy', 'false');
    root.innerHTML = pageHeadHtml(copy('head.missing')) +
      '<div class="wrap">' +
        emptyBookHtml({
          page: '404',
          title: copy('errors.missingTitle'),
          desc: copy('errors.missingDescription'),
          href: PATHS.explore,
          label: copy('actions.backToFeed'),
        }) +
      '</div>';
    RM.fx.reveal(document);
  }

  function renderError(err) {
    document.title = copy('meta.errorTitle');
    const needLogin = !!err && Number(err.status) === 401;
    const opts = needLogin
      ? {
          page: emptyValue(),
          title: copy('errors.loginTitle'),
          desc: copy('errors.loginDescription'),
          login: true,
        }
      : {
          page: emptyValue(),
          title: copy('errors.loadTitle'),
          desc: copy('errors.loadDescription', { reason: (err && err.message) || copy('errors.loadReason') }),
          retry: true,
        };
    root.setAttribute('aria-busy', 'false');
    root.innerHTML = pageHeadHtml(copy('head.error')) +
      '<div class="wrap">' +
        emptyBookHtml(opts) +
        '<p class="wrap muted tiny" style="margin-top:-8px">' +
          '<a href="' + esc(PATHS.explore) + '">' + htmlCopy('actions.backInstead') + '</a></p>' +
      '</div>';
    const retry = root.querySelector('.js-retry');
    if (retry) retry.addEventListener('click', function () { retryLoad(); });
    const login = root.querySelector('.js-login');
    if (login) login.addEventListener('click', function () { RM.auth.login(); });
    RM.fx.reveal(document);
  }

  function retryLoad() {
    renderSkeleton();
    load(postId);
  }

  /* ======================================================================
   * 正文片段
   * ==================================================================== */
  function noticeHtml(p) {
    if (p.status === 'pending') {
      return '<div class="post-notice post-notice--pending" role="status">' +
          '<span class="stamp stamp--pending">' + htmlCopy('review.pendingStamp') + '</span>' +
          '<div class="marginalia post-notice__body">' +
            '<p class="post-notice__title">' + htmlCopy('review.pendingTitle') + '</p>' +
            '<p class="post-notice__text">' + htmlCopy('review.pendingDescription') + '</p>' +
          '</div>' +
        '</div>';
    }
    if (p.status === 'rejected') {
      const reason = (p.reviewStatus && p.reviewStatus.reason) || copy('review.rejectedReason');
      return '<div class="post-notice post-notice--rejected" role="status">' +
          '<span class="stamp stamp--bad">' + htmlCopy('review.rejectedStamp') + '</span>' +
          '<div class="marginalia post-notice__body">' +
            '<p class="post-notice__title">' + htmlCopy('review.rejectedTitle') + '</p>' +
            '<p class="post-notice__text">' + esc(reason) + '</p>' +
            '<a class="post-notice__link" href="' + esc(PATHS.submit) + '#mine">' + htmlCopy('actions.edit') + '</a>' +
          '</div>' +
        '</div>';
    }
    return '';
  }

  /* 共鸣 / 分享：做成两枚夹在页脚的书签 */
  function actsHtml(p) {
    const liked = p.liked ? ' data-liked="1" aria-pressed="true"' : ' aria-pressed="false"';
    return '<div class="post-acts">' +
        '<p class="post-acts__caption marginalia">' + htmlCopy('article.bookmarkCaption') + '</p>' +
        '<button type="button" class="like js-like"' + liked + '>' +
          UI.icon('like') +
          '<span class="like__num">' + esc(UI.num(p.likeCount)) + '</span>' +
          '<span class="like__label">' + htmlCopy('actions.like') + '</span>' +
        '</button>' +
        '<button type="button" class="btn btn--ghost js-share">' + UI.icon('send') + htmlCopy('actions.share') + '</button>' +
        '<span class="post-acts__note">' + htmlCopy('comments.count', { count: UI.num(comments.length) }) + '</span>' +
      '</div>';
  }

  function commentsListHtml() {
    if (!comments.length) {
      return '<div class="post-log__empty">' +
          bookStackHtml(true) +
          '<p class="post-log__empty-title">' + htmlCopy('comments.emptyTitle') + '</p>' +
          '<p class="marginalia post-log__empty-desc">' + htmlCopy('comments.emptyDescription') + '</p>' +
        '</div>';
    }
    return '<ul class="post-comment-list">' +
      comments.map(function (c) { return UI.commentItem(c); }).join('') +
      '</ul>';
  }

  function commentsHtml(pageNo) {
    const title = htmlCopy('comments.title');
    return '<section class="post-comments" id="comments" aria-label="' + title + '">' +
        '<header class="post-comments__head">' +
          '<div>' +
            '<p class="chap"><span class="chap__no">03</span>' + htmlCopy('comments.chapter') + '</p>' +
            '<h2 class="post-section__title">' + title + ' ' +
              '<span class="post-comments__count" id="cmtCount">' +
                htmlCopy('comments.headingCount', { count: comments.length }) + '</span>' +
            '</h2>' +
          '</div>' +
          '<p class="post-comments__hint">' + htmlCopy('comments.hint') + '</p>' +
        '</header>' +
        '<div class="post-log sheet sheet--bound">' +
          '<div id="cmtListHost">' + commentsListHtml() + '</div>' +
          '<form class="post-comment-form" id="cmtForm" novalidate>' +
            '<label class="field">' +
              '<span class="field__label">' + htmlCopy('comments.formHeading') + ' <em>' + htmlCopy('comments.formLabel') + '</em></span>' +
              '<textarea class="textarea" id="cmtInput" name="content" rows="4" maxlength="' + COMMENT_MAX + '" ' +
                'placeholder="' + htmlCopy('comments.placeholder') + '"></textarea>' +
            '</label>' +
            '<div class="post-comment-form__foot">' +
              '<span class="post-comment-form__hint">' + htmlCopy('comments.formHint', { max: COMMENT_MAX }) + '</span>' +
              '<button type="submit" class="btn btn--primary" id="cmtSubmit">' +
                UI.icon('send') + htmlCopy('comments.submit') +
              '</button>' +
            '</div>' +
          '</form>' +
          '<p class="pagenum post-log__end">' + htmlCopy('article.pageNumber', { page: pageNo }) + '</p>' +
        '</div>' +
      '</section>';
  }

  function fact(label, valueHtml) {
    return '<div class="post-fact">' +
        '<span class="post-fact__k">' + esc(label) + '</span>' +
        '<span class="post-fact__v">' + valueHtml + '</span>' +
      '</div>';
  }

  function miniStat(label, desc, value, id) {
    return '<div class="mini-stat">' +
        '<span class="mini-stat__label">' + esc(label) + '</span>' +
        '<span class="mini-stat__num"' + (id ? ' id="' + id + '"' : '') + '>' + esc(UI.num(value)) + '</span>' +
        '<span class="mini-stat__desc">' + esc(desc) + '</span>' +
      '</div>';
  }

  function statusStamp(p) {
    if (p.status === 'pending') return '<span class="stamp stamp--pending post-index__stamp">' + htmlCopy('review.pendingStamp') + '</span>';
    if (p.status === 'rejected') return '<span class="stamp stamp--bad post-index__stamp">' + htmlCopy('review.rejectedStamp') + '</span>';
    return '<span class="stamp stamp--ok post-index__stamp">' + htmlCopy('review.approvedStamp') + '</span>';
  }

  /* 侧栏：小书脊立在书架上 + 图书馆索引卡 */
  function sidebarHtml(p) {
    const g = p.galaxy || RM.galaxyOf(p.category);
    const book = p.book || {};
    const empty = emptyValue();
    return '<aside class="post-side" aria-label="' + htmlCopy('sidebar.label') + '">' +
      '<div class="post-bookcard" data-reveal>' +
        '<div class="post-bookcard__spine" aria-hidden="true">' +
          '<span class="book-spine">' +
            '<span class="book-spine__title">' + esc(bookName(p)) + '</span>' +
            '<span class="book-spine__sub">' + esc(book.author || empty) + '</span>' +
          '</span>' +
          '<span class="bookshelf__plank"></span>' +
        '</div>' +
        '<div class="index-card post-index">' +
          statusStamp(p) +
          '<p class="index-card__head">' + htmlCopy('sidebar.catalog') + '</p>' +
          '<div class="index-card__body">' +
            '<div class="post-facts">' +
              fact(copy('sidebar.bookTitle'), bookTitleHtml(p)) +
              fact(copy('sidebar.author'), esc(book.author || empty)) +
              fact(copy('sidebar.publisher'), esc(book.publisher || empty)) +
              fact(copy('sidebar.isbn'), esc(book.isbn || empty)) +
              fact(copy('sidebar.category'),
                '<span class="chip chip--galaxy chip--sm" style="--hue:' + hueOf(g) + '">' +
                  '<span class="dot"></span>' + esc(g.name) + '</span>') +
              fact(copy('sidebar.recommender'), esc(p.author.name)) +
            '</div>' +
          '</div>' +
        '</div>' +
      '</div>' +
      '<div class="sheet post-card" data-reveal>' +
        '<p class="chap"><span class="chap__no">02</span>' + htmlCopy('sidebar.chapter') + '</p>' +
        '<div class="post-stats">' +
          miniStat(copy('sidebar.likesHeading'), copy('actions.like'), p.likeCount, 'statLikes') +
          miniStat(copy('sidebar.commentsHeading'), copy('comments.title'), comments.length, 'statComments') +
          miniStat(copy('sidebar.viewsHeading'), copy('sidebar.views'), p.viewCount, 'statViews') +
        '</div>' +
        '<div id="nearBlock"></div>' +
      '</div>' +
    '</aside>';
  }

  /* ======================================================================
   * 主渲染
   * ==================================================================== */
  function renderPost(p) {
    post = p;
    comments = (p.comments || []).slice();
    applyHue(hueOf(p.galaxy));
    setMeta(p);
    root.setAttribute('aria-busy', 'false');

    const g = p.galaxy || RM.galaxyOf(p.category);
    /* 只有预设分类才带 ?g= 参数，未知分类回纯推荐页，免得列表被筛成空 */
    const gKnown = RM.GALAXIES.some(function (x) { return x.id === g.id; });
    const backHref = PATHS.explore + (gKnown ? '?g=' + encodeURIComponent(g.id) : '');
    const book = p.book || {};
    const metaBits = [];
    if (book.author) metaBits.push('<span class="post-book__bit">' + htmlCopy('book.formatAuthor', { author: book.author }) + '</span>');
    if (book.publisher) metaBits.push('<span class="post-book__bit">' + esc(book.publisher) + '</span>');
    if (book.isbn) metaBits.push('<span class="post-book__bit">' + htmlCopy('book.formatIsbn', { isbn: book.isbn }) + '</span>');
    const bookMeta = metaBits.length
      ? metaBits.join('<span class="post-book__dot" aria-hidden="true"></span>')
      : htmlCopy('book.noDetails');

    const statusChip = p.status !== 'approved' ? UI.statusChip(p) : '';
    const date = p.time ? new Date(p.time) : null;
    const hasDate = date && Number.isFinite(date.getTime());
    const dateLabel = hasDate ? UI.dateText(p.time) : copy('article.unknownTime');
    const timeHtml = hasDate
      ? '<time datetime="' + esc(date.toISOString()) + '">' + esc(dateLabel) + '</time>'
      : '<span>' + esc(dateLabel) + '</span>';

    const lead = splitLead(p.content);
    const sign = htmlCopy('article.signature', { author: p.author.name, book: bookName(p), date: dateLabel });

    root.innerHTML =
      pageHeadHtml(copy('head.detail', { id: p.id }), backHref) +
      '<div class="wrap post-layout">' +
        '<article class="post-main">' +
          '<section class="sheet sheet--ruled post-sheet" data-reveal>' +
            '<header class="post-hero">' +
              '<span class="post-hero__orb">' +
                UI.planet(p.id, hueOf(g), null, { cls: 'planet--xl' }) +
              '</span>' +
              '<div class="post-book">' +
                '<div class="post-book__chips">' + UI.galaxyChip(p.category) + statusChip + '</div>' +
                '<p class="post-book__name">' + bookTitleHtml(p) + '</p>' +
                '<p class="post-book__meta">' + bookMeta + '</p>' +
              '</div>' +
            '</header>' +
            '<div class="rule-orn post-sheet__orn" aria-hidden="true">' +
              '<span class="rule-orn__mark">◆</span>' +
            '</div>' +
            '<header class="post-head">' +
              '<p class="chap"><span class="chap__no">01</span>' + htmlCopy('article.chapter') + '</p>' +
              '<h1 class="post-title">' + esc(p.title) + '</h1>' +
              '<div class="post-submeta">' +
                '<span class="meta-item">' + UI.icon('user') + '<b>' + esc(p.author.name) + '</b></span>' +
                '<span class="meta-item">' + UI.icon('clock') + timeHtml + '</span>' +
                '<span class="meta-item">' + UI.icon('eye') + htmlCopy('article.viewCount', { count: UI.num(p.viewCount) }) + '</span>' +
              '</div>' +
            '</header>' +
            noticeHtml(p) +
            quoteHtml(lead.lead, p.author.name) +
            '<div class="prose post-prose">' + proseHtml(lead.body, true) + '</div>' +
            '<p class="marginalia post-sheet__sign">' + sign + '</p>' +
          '</section>' +
          actsHtml(p) +
        '</article>' +
        sidebarHtml(p) +
        commentsHtml(p.id) +
      '</div>';

    RM.fx.reveal(root);
    requestAnimationFrame(scrollToComments);
    loadNearby(p).then(scrollToComments, scrollToComments);
  }

  /* ======================================================================
   * 同分类的其他推荐
   * ==================================================================== */
  async function loadNearby(p) {
    const host = document.getElementById('nearBlock');
    if (!host) return;
    try {
      const res = await API.feed({ sort: 'hot', page: 1 });
      const list = (res.items || []).filter(function (x) {
        return x.category === p.category && String(x.id) !== String(p.id);
      }).slice(0, 3);
      if (!list.length) { host.remove(); return; }
      host.innerHTML =
        '<div class="rule-orn post-near__orn" aria-hidden="true"><span class="rule-orn__mark">◆</span></div>' +
        '<p class="chap">' + htmlCopy('sidebar.nearby') + '</p>' +
        '<ul class="post-near-list">' +
          list.map(function (x) {
            return '<li>' +
              '<a class="post-near" href="' + esc(PATHS.post) + '?id=' + encodeURIComponent(x.id) + '">' +
                UI.planet(x.id, hueOf(x.galaxy || RM.galaxyOf(x.category)), 28) +
                '<span class="post-near__body">' +
                  '<span class="post-near__book">' + bookTitleHtml(x) + '</span>' +
                  '<span class="post-near__title">' + esc(x.title) + '</span>' +
                '</span>' +
                '<span class="post-near__likes">' + UI.icon('like') + esc(UI.num(x.likeCount)) + '</span>' +
              '</a>' +
            '</li>';
          }).join('') +
        '</ul>';
      RM.fx.reveal(host);
    } catch (e) {
      host.remove();
    }
  }

  /* ======================================================================
   * 评论：刷新 / 提交
   * ==================================================================== */
  function paintComments() {
    const host = document.getElementById('cmtListHost');
    const countEl = document.getElementById('cmtCount');
    const noteEl = document.querySelector('.post-acts__note');
    const statEl = document.getElementById('statComments');
    if (host) host.innerHTML = commentsListHtml();
    if (countEl) countEl.textContent = copy('comments.headingCount', { count: comments.length });
    if (noteEl) noteEl.textContent = copy('comments.count', { count: UI.num(comments.length) });
    if (statEl) statEl.textContent = UI.num(comments.length);
    if (post) post.commentCount = comments.length;
  }

  async function submitComment() {
    if (!post) return;
    const input = document.getElementById('cmtInput');
    const btn = document.getElementById('cmtSubmit');
    if (!input || !btn) return;

    const text = input.value.trim();
    if (!text) {
      UI.toast(copy('comments.emptyInput'), 'warn');
      input.focus();
      return;
    }
    if (!RM.auth.isLoggedIn()) {
      const ok = await RM.auth.requireLogin({ reason: copy('auth.comment') });
      if (!ok) return;
    }

    const prevLabel = Array.from(btn.childNodes);
    btn.disabled = true;
    btn.textContent = copy('comments.sending');
    try {
      const created = await API.publishComment(post.id, text);
      comments.unshift(created);
      input.value = '';
      paintComments();
      toastOnce(copy('comments.sent'), 'ok');
      const host = document.getElementById('cmtListHost');
      if (host) RM.fx.reveal(host);
    } catch (err) {
      if (handleAuthFailure(err)) return;
      UI.toast((err && err.message) || copy('comments.sendFailed'), 'error');
    } finally {
      btn.disabled = false;
      btn.replaceChildren.apply(btn, prevLabel);
    }
  }

  /* ======================================================================
   * 共鸣
   * ==================================================================== */
  async function onPostLike(btn) {
    if (!post) return;
    if (post.liked) { UI.toast(copy('like.duplicate'), 'info'); return; }
    if (likeBusy) return;
    if (!RM.auth.isLoggedIn()) {
      const ok = await RM.auth.requireLogin({ reason: copy('auth.like') });
      if (!ok) return;
    }
    likeBusy = true;
    btn.disabled = true;
    try {
      await API.likePost(post.id);
      post.liked = true;
      post.likeCount = (post.likeCount || 0) + 1;
      btn.setAttribute('data-liked', '1');
      btn.setAttribute('aria-pressed', 'true');
      const numEl = btn.querySelector('.like__num');
      if (numEl) numEl.textContent = UI.num(post.likeCount);
      const statEl = document.getElementById('statLikes');
      if (statEl) statEl.textContent = UI.num(post.likeCount);
      toastOnce(copy('like.sent'), 'ok');
    } catch (err) {
      if (handleAuthFailure(err)) return;
      UI.toast((err && err.message) || copy('like.failed'), 'error');
    } finally {
      likeBusy = false;
      btn.disabled = false;
    }
  }

  async function onCommentLike(btn) {
    const cid = btn.getAttribute('data-cid');
    const target = comments.filter(function (c) { return String(c.id) === String(cid); })[0];
    if (target && target.liked) { UI.toast(copy('like.duplicate'), 'info'); return; }
    if (!RM.auth.isLoggedIn()) {
      const ok = await RM.auth.requireLogin({ reason: copy('auth.commentLike') });
      if (!ok) return;
    }
    btn.disabled = true;
    try {
      await API.likeComment(target ? target.id : cid);
      if (target) {
        target.liked = true;
        target.likeCount = (target.likeCount || 0) + 1;
      }
      btn.setAttribute('data-liked', '1');
      btn.setAttribute('aria-pressed', 'true');
      const numEl = btn.querySelector('span');
      if (numEl && target) numEl.textContent = UI.num(target.likeCount);
      toastOnce(copy('comments.liked'), 'ok');
    } catch (err) {
      if (handleAuthFailure(err)) return;
      UI.toast((err && err.message) || copy('comments.likeFailed'), 'error');
    } finally {
      btn.disabled = false;
    }
  }

  /* ======================================================================
   * 分享
   * ==================================================================== */
  function legacyCopy(text) {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.top = '-1000px';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      return ok;
    } catch (e) { return false; }
  }

  function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text)
        .then(function () { return true; })
        .catch(function () { return legacyCopy(text); });
    }
    return Promise.resolve(legacyCopy(text));
  }

  async function onShare() {
    if (!post) return;
    const url = location.href.split('#')[0];
    const title = shareTitle(post);
    const text = post.preview || '';
    if (navigator.share) {
      try {
        await navigator.share({ title: title, text: text, url: url });
        return;
      } catch (err) {
        if (err && err.name === 'AbortError') return;
      }
    }
    const ok = await copyText(url);
    UI.toast(copy(ok ? 'share.copied' : 'share.copyFailed'), ok ? 'ok' : 'warn');
  }

  /* ======================================================================
   * 锚点：异步渲染会错过 #comments
   * ==================================================================== */
  function scrollToComments() {
    if (location.hash !== '#comments' || hashScrolls >= 2) return;
    const el = document.getElementById('comments');
    if (!el) return;
    hashScrolls += 1;
    try { el.scrollIntoView({ block: 'start' }); } catch (e) { el.scrollIntoView(); }
  }

  /* ======================================================================
   * 事件（委托，root 内的内容会被整体重绘）
   * ==================================================================== */
  function bindEvents() {
    root.addEventListener('click', function (e) {
      const likeBtn = e.target.closest('.js-like');
      if (likeBtn) { e.preventDefault(); onPostLike(likeBtn); return; }
      const shareBtn = e.target.closest('.js-share');
      if (shareBtn) { e.preventDefault(); onShare(); return; }
      const cLike = e.target.closest('.js-clike');
      if (cLike) { e.preventDefault(); onCommentLike(cLike); }
    });

    root.addEventListener('submit', function (e) {
      if (!e.target.closest('#cmtForm')) return;
      e.preventDefault();
      submitComment();
    });

    /* 桌面顺手：⌘/Ctrl + Enter 直接发送留言 */
    root.addEventListener('keydown', function (e) {
      if (!(e.metaKey || e.ctrlKey) || e.key !== 'Enter') return;
      if (!e.target.closest('#cmtInput')) return;
      e.preventDefault();
      submitComment();
    });
  }

  /* ======================================================================
   * 启动
   * ==================================================================== */
  function boot() {
    UI.bindChrome();
    if (!root) return;
    bindEvents();
    if (!postId) { renderMissing(); return; }
    renderSkeleton();
    load(postId);
  }

  async function load(id) {
    try {
      const data = await API.getPost(id);
      renderPost(data);
    } catch (err) {
      if (err && err.status === 404) renderMissing();
      else renderError(err);
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
