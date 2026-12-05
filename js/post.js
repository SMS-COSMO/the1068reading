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

  function hueOf(p) {
    return (p && p.galaxy && p.galaxy.hue != null) ? p.galaxy.hue : 190;
  }

  function bookName(p) {
    return (p && p.book && p.book.name) || '未命名书籍';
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
      UI.toast('登录已过期，请重新登录', 'warn');
      RM.auth.login();
      return true;
    }
    return false;
  }

  function setMeta(p) {
    const book = bookName(p);
    const desc = '《' + book + '》的推荐语：' + (p.title || '') +
      '。' + String(p.preview || '').slice(0, 80);
    document.title = '《' + book + '》· 推荐语 | COSMO 读书月';
    setContent('meta[name="description"]', desc);
    setContent('meta[property="og:title"]', '《' + book + '》· ' + (p.title || '') + ' | COSMO 读书月');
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
      return '<p class="post-prose__none">' + esc('作者只留下了推荐语，没有留下正文。') + '</p>';
    }
    return blocks.map(function (t, i) {
      const cls = (dropcap && i === 0) ? ' class="dropcap"' : '';
      return '<p' + cls + '>' + esc(t) + '</p>';
    }).join('');
  }

  function quoteHtml(lead, authorName) {
    if (!lead) return '';
    return '<blockquote class="quote-lead post-quote">' + esc(lead) +
        '<span class="quote-lead__by">— ' + esc(authorName) + ' 的推荐语</span>' +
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
      pageHeadHtml('RECOMMENDATION / …', PATHS.explore) +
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
          '<a class="post-back" href="' + esc(backHref || PATHS.explore) + '">← 返回推荐</a>' +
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
      action = '<button type="button" class="btn btn--ghost post-empty__act js-retry">' + esc(opts.label || '重试') + '</button>';
    } else if (opts.login) {
      action = '<button type="button" class="btn btn--ghost post-empty__act js-login">' + esc(opts.label || '去登录') + '</button>';
    } else if (opts.href) {
      action = '<a class="btn btn--ghost post-empty__act" href="' + esc(opts.href) + '">' + esc(opts.label) + '</a>';
    }
    return '<div class="post-empty">' +
        '<div class="sheet post-empty__card">' +
          bookStackHtml() +
          '<p class="pagenum">第 ' + esc(opts.page) + ' 页</p>' +
          '<h1 class="post-empty__title">' + esc(opts.title) + '</h1>' +
          '<p class="post-empty__desc">' + esc(opts.desc) + '</p>' +
          action +
        '</div>' +
      '</div>';
  }

  function renderMissing() {
    document.title = '这条推荐不存在 | COSMO 读书月';
    setContent('meta[name="description"]', '这个链接指向的推荐可能已被作者收回，或者链接不完整。回到推荐页重新找一条。');
    root.setAttribute('aria-busy', 'false');
    root.innerHTML = pageHeadHtml('RECOMMENDATION / 404') +
      '<div class="wrap">' +
        emptyBookHtml({
          page: '404',
          title: '这一页被撕掉了',
          desc: '这条推荐可能已被作者收回，或者链接少写了一截。去推荐页里重新找一本想读的书。',
          href: PATHS.explore,
          label: '回到推荐',
        }) +
      '</div>';
    RM.fx.reveal(document);
  }

  function renderError(err) {
    document.title = '推荐数据加载失败 | COSMO 读书月';
    const needLogin = !!err && Number(err.status) === 401;
    const opts = needLogin
      ? {
          page: '—',
          title: '先登录再翻开',
          desc: '这本册子要登录后才能读，登录完成后会自动回到这一页。',
          login: true,
          label: '去登录',
        }
      : {
          page: '—',
          title: '这本册子暂时翻不开',
          desc: ((err && err.message) ? err.message : '稍后重试') + '。检查网络后再试一次。',
          retry: true,
          label: '重试',
        };
    root.setAttribute('aria-busy', 'false');
    root.innerHTML = pageHeadHtml('RECOMMENDATION / LOAD FAILED') +
      '<div class="wrap">' +
        emptyBookHtml(opts) +
        '<p class="wrap muted tiny" style="margin-top:-8px">' +
          '<a href="' + PATHS.explore + '">或者先回推荐页</a></p>' +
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
          '<span class="stamp stamp--pending">待审</span>' +
          '<div class="marginalia post-notice__body">' +
            '<p class="post-notice__title">这条推荐正在审核中，只有你自己能看到</p>' +
            '<p class="post-notice__text">' +
              esc('审核通过后它会出现在推荐页；在那之前，只有拿着这个链接的你能读到它。') +
            '</p>' +
          '</div>' +
        '</div>';
    }
    if (p.status === 'rejected') {
      const reason = (p.reviewStatus && p.reviewStatus.reason)
        ? p.reviewStatus.reason
        : '内容不符合推荐语要求';
      return '<div class="post-notice post-notice--rejected" role="status">' +
          '<span class="stamp stamp--bad">退稿</span>' +
          '<div class="marginalia post-notice__body">' +
            '<p class="post-notice__title">这条推荐没通过审核</p>' +
            '<p class="post-notice__text">' + esc(reason) + '</p>' +
            '<a class="post-notice__link" href="' + esc(PATHS.submit) + '#mine">回去修改 →</a>' +
          '</div>' +
        '</div>';
    }
    return '';
  }

  /* 共鸣 / 分享：做成两枚夹在页脚的书签 */
  function actsHtml(p) {
    const liked = p.liked ? ' data-liked="1" aria-pressed="true"' : ' aria-pressed="false"';
    return '<div class="post-acts">' +
        '<p class="post-acts__caption marginalia">读到这儿，给这一页夹一枚书签</p>' +
        '<button type="button" class="like js-like"' + liked + '>' +
          UI.icon('like') +
          '<span class="like__num">' + esc(UI.num(p.likeCount)) + '</span>' +
          '<span class="like__label">共鸣</span>' +
        '</button>' +
        '<button type="button" class="btn btn--ghost js-share">' + UI.icon('send') + '分享</button>' +
        '<span class="post-acts__note">共 ' + esc(UI.num(comments.length)) + ' 条评论</span>' +
      '</div>';
  }

  function commentsListHtml() {
    if (!comments.length) {
      return '<div class="post-log__empty">' +
          bookStackHtml(true) +
          '<p class="post-log__empty-title">这一页还没有批注</p>' +
          '<p class="marginalia post-log__empty-desc">你可以做第一个 · 写下你读到这一段时的感觉。</p>' +
        '</div>';
    }
    return '<ul class="post-comment-list">' +
      comments.map(function (c) { return UI.commentItem(c); }).join('') +
      '</ul>';
  }

  function commentsHtml(pageNo) {
    return '<section class="post-comments" id="comments" aria-label="评论">' +
        '<header class="post-comments__head">' +
          '<div>' +
            '<p class="chap"><span class="chap__no">03</span>COMMENTS · 评论</p>' +
            '<h2 class="post-section__title">评论 ' +
              '<span class="post-comments__count">/ <span id="cmtCount">' + esc(comments.length) + '</span> 条</span>' +
            '</h2>' +
          '</div>' +
          '<p class="post-comments__hint">留一句话，让写的人知道你读到了。</p>' +
        '</header>' +
        '<div class="post-log sheet sheet--bound">' +
          '<div id="cmtListHost">' + commentsListHtml() + '</div>' +
          '<form class="post-comment-form" id="cmtForm" novalidate>' +
            '<label class="field">' +
              '<span class="field__label">YOUR LOG <em>留言</em></span>' +
              '<textarea class="textarea" id="cmtInput" name="content" rows="4" maxlength="300" ' +
                'placeholder="写下你读到这一段时的感觉…"></textarea>' +
            '</label>' +
            '<div class="post-comment-form__foot">' +
              '<span class="post-comment-form__hint">最多 300 字 · 留言会公开显示</span>' +
              '<button type="submit" class="btn btn--primary" id="cmtSubmit">' +
                UI.icon('send') + '发送留言' +
              '</button>' +
            '</div>' +
          '</form>' +
          '<p class="pagenum post-log__end">第 ' + esc(pageNo) + ' 页</p>' +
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
    if (p.status === 'pending') return '<span class="stamp stamp--pending post-index__stamp">待审</span>';
    if (p.status === 'rejected') return '<span class="stamp stamp--bad post-index__stamp">退稿</span>';
    return '<span class="stamp stamp--ok post-index__stamp">已入藏</span>';
  }

  /* 侧栏：小书脊立在书架上 + 图书馆索引卡 */
  function sidebarHtml(p) {
    const g = p.galaxy || RM.galaxyOf(p.category);
    const book = p.book || {};
    return '<aside class="post-side" aria-label="关于这本书">' +
      '<div class="post-bookcard" data-reveal>' +
        '<div class="post-bookcard__spine" aria-hidden="true">' +
          '<span class="book-spine">' +
            '<span class="book-spine__title">' + esc(bookName(p)) + '</span>' +
            '<span class="book-spine__sub">' + esc(book.author || '—') + '</span>' +
          '</span>' +
          '<span class="bookshelf__plank"></span>' +
        '</div>' +
        '<div class="index-card post-index">' +
          statusStamp(p) +
          '<p class="index-card__head">CATALOG CARD · 借阅卡</p>' +
          '<div class="index-card__body">' +
            '<div class="post-facts">' +
              fact('书名', '《' + esc(bookName(p)) + '》') +
              fact('作者', esc(book.author || '—')) +
              fact('出版', esc(book.publisher || '—')) +
              fact('ISBN', esc(book.isbn || '—')) +
              fact('分类',
                '<span class="chip chip--galaxy chip--sm" style="--hue:' + g.hue + '">' +
                  '<span class="dot"></span>' + esc(g.name) + '</span>') +
              fact('推荐人', esc(p.author.name)) +
            '</div>' +
          '</div>' +
        '</div>' +
      '</div>' +
      '<div class="sheet post-card" data-reveal>' +
        '<p class="chap"><span class="chap__no">02</span>EX LIBRIS · 借阅记录</p>' +
        '<div class="post-stats">' +
          miniStat('RESONANCE', '共鸣', p.likeCount, 'statLikes') +
          miniStat('LOGS', '评论', comments.length, 'statComments') +
          miniStat('VIEWS', '浏览', p.viewCount, 'statViews') +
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
    applyHue(hueOf(p));
    setMeta(p);
    root.setAttribute('aria-busy', 'false');

    const g = p.galaxy || RM.galaxyOf(p.category);
    /* 只有预设分类才带 ?g= 参数，未知分类回纯推荐页，免得列表被筛成空 */
    const gKnown = RM.GALAXIES.some(function (x) { return x.id === g.id; });
    const backHref = PATHS.explore + (gKnown ? '?g=' + encodeURIComponent(g.id) : '');
    const book = p.book || {};
    const metaBits = [];
    if (book.author) metaBits.push('<span class="post-book__bit">' + esc(book.author) + ' 著</span>');
    if (book.publisher) metaBits.push('<span class="post-book__bit">' + esc(book.publisher) + '</span>');
    if (book.isbn) metaBits.push('<span class="post-book__bit">ISBN ' + esc(book.isbn) + '</span>');
    const bookMeta = metaBits.length
      ? metaBits.join('<span class="post-book__dot" aria-hidden="true"></span>')
      : esc('书目信息待补全');

    const statusChip = p.status !== 'approved' ? UI.statusChip(p) : '';
    const timeHtml = p.time
      ? '<time datetime="' + esc(new Date(p.time).toISOString()) + '">' + esc(UI.dateText(p.time)) + '</time>'
      : '<span>时间未知</span>';

    const lead = splitLead(p.content);
    const sign = '— 这一页由 ' + p.author.name + ' 抄给《' + bookName(p) + '》· ' +
      (p.time ? UI.dateText(p.time) : '时间未知');

    root.innerHTML =
      pageHeadHtml('RECOMMENDATION / NO.' + p.id, backHref) +
      '<div class="wrap post-layout">' +
        '<article class="post-main">' +
          '<section class="sheet sheet--ruled post-sheet" data-reveal>' +
            '<header class="post-hero">' +
              '<span class="post-hero__orb">' +
                UI.planet(p.id, hueOf(p), null, { cls: 'planet--xl' }) +
              '</span>' +
              '<div class="post-book">' +
                '<div class="post-book__chips">' + UI.galaxyChip(p.category) + statusChip + '</div>' +
                '<p class="post-book__name">《' + esc(bookName(p)) + '》</p>' +
                '<p class="post-book__meta">' + bookMeta + '</p>' +
              '</div>' +
            '</header>' +
            '<div class="rule-orn post-sheet__orn" aria-hidden="true">' +
              '<span class="rule-orn__mark">✦</span>' +
            '</div>' +
            '<header class="post-head">' +
              '<p class="chap"><span class="chap__no">01</span>RECOMMENDATION · 推荐语</p>' +
              '<h1 class="post-title">' + esc(p.title) + '</h1>' +
              '<div class="post-submeta">' +
                '<span class="meta-item">' + UI.icon('user') + '<b>' + esc(p.author.name) + '</b></span>' +
                '<span class="meta-item">' + UI.icon('clock') + timeHtml + '</span>' +
                '<span class="meta-item">' + UI.icon('eye') + esc(UI.num(p.viewCount)) + ' 次浏览</span>' +
              '</div>' +
            '</header>' +
            noticeHtml(p) +
            quoteHtml(lead.lead, p.author.name) +
            '<div class="prose post-prose">' + proseHtml(lead.body, true) + '</div>' +
            '<p class="marginalia post-sheet__sign">' + esc(sign) + '</p>' +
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
        '<div class="rule-orn post-near__orn" aria-hidden="true"><span class="rule-orn__mark">✦</span></div>' +
        '<p class="chap">NEARBY · 同分类</p>' +
        '<ul class="post-near-list">' +
          list.map(function (x) {
            const gx = x.galaxy || RM.galaxyOf(x.category);
            return '<li>' +
              '<a class="post-near" href="' + esc(PATHS.post) + '?id=' + encodeURIComponent(x.id) + '">' +
                UI.planet(x.id, gx.hue, 28) +
                '<span class="post-near__body">' +
                  '<span class="post-near__book">《' + esc((x.book && x.book.name) || '未命名书籍') + '》</span>' +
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
    if (countEl) countEl.textContent = String(comments.length);
    if (noteEl) noteEl.textContent = '共 ' + UI.num(comments.length) + ' 条评论';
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
      UI.toast('先写点什么再发送', 'warn');
      input.focus();
      return;
    }
    if (!RM.auth.isLoggedIn()) {
      const ok = await RM.auth.requireLogin({ reason: '登录后才能留言' });
      if (!ok) return;
    }

    const prevLabel = btn.innerHTML;
    btn.disabled = true;
    btn.textContent = '发送中…';
    try {
      const created = await API.publishComment(post.id, text);
      comments.unshift(created);
      input.value = '';
      paintComments();
      toastOnce('留言已记录', 'ok');
      const host = document.getElementById('cmtListHost');
      if (host) RM.fx.reveal(host);
    } catch (err) {
      if (handleAuthFailure(err)) return;
      UI.toast((err && err.message) || '留言没发出去，稍后再试', 'error');
    } finally {
      btn.disabled = false;
      btn.innerHTML = prevLabel;
    }
  }

  /* ======================================================================
   * 共鸣
   * ==================================================================== */
  async function onPostLike(btn) {
    if (!post) return;
    if (post.liked) { UI.toast('已经送过共鸣了', 'info'); return; }
    if (likeBusy) return;
    if (!RM.auth.isLoggedIn()) {
      const ok = await RM.auth.requireLogin({ reason: '登录后才能送出共鸣' });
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
      toastOnce('已送出共鸣', 'ok');
    } catch (err) {
      if (handleAuthFailure(err)) return;
      UI.toast((err && err.message) || '共鸣没送出去，稍后再试', 'error');
    } finally {
      likeBusy = false;
      btn.disabled = false;
    }
  }

  async function onCommentLike(btn) {
    const cid = btn.getAttribute('data-cid');
    const target = comments.filter(function (c) { return String(c.id) === String(cid); })[0];
    if (target && target.liked) { UI.toast('已经送过共鸣了', 'info'); return; }
    if (!RM.auth.isLoggedIn()) {
      const ok = await RM.auth.requireLogin({ reason: '登录后才能给留言点赞' });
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
      toastOnce('已给这条评论送出共鸣', 'ok');
    } catch (err) {
      if (handleAuthFailure(err)) return;
      UI.toast((err && err.message) || '点赞没成功，稍后再试', 'error');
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
    const title = '《' + bookName(post) + '》· ' + post.title + ' | COSMO 读书月';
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
    UI.toast(ok ? '链接已复制' : '复制失败，请手动复制地址栏链接', ok ? 'ok' : 'warn');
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
