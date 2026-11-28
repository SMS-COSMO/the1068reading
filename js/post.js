/* ==========================================================================
 * post.js —— 行星详情页（一篇推荐语）
 *
 * 数据：RM.api.getPost(id) / feed({sort:'hot',page:1}) / likePost / likeComment / publishComment
 * 渲染：全部走 RM.ui 组件，插入 HTML 的文字一律 RM.ui.esc()
 * 页面：post.html?id=<pid>
 * ========================================================================== */
(function () {
  'use strict';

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

  function proseHtml(text) {
    const blocks = splitParagraphs(text);
    if (!blocks.length) return '<p>' + esc('作者只点亮了这颗行星，没有留下正文。') + '</p>';
    return blocks.map(function (t) { return '<p>' + esc(t) + '</p>'; }).join('');
  }

  /* ======================================================================
   * 骨架 / 异常态
   * ==================================================================== */
  function renderSkeleton() {
    root.setAttribute('aria-busy', 'true');
    let bars = '';
    for (let i = 0; i < 6; i++) bars += '<span class="skel"></span>';
    root.innerHTML =
      '<section class="page-head">' +
        '<div class="wrap page-head__bar">' +
          '<a class="post-back" href="' + esc(PATHS.explore) + '">← 返回星图</a>' +
          '<p class="hud-label">PLANET / …</p>' +
        '</div>' +
      '</section>' +
      '<div class="wrap post-skel" aria-hidden="true">' +
        '<div class="skel-card">' +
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
          '<a class="post-back" href="' + esc(backHref || PATHS.explore) + '">← 返回星图</a>' +
          '<p class="hud-label">' + esc(label) + '</p>' +
        '</div>' +
      '</section>';
  }

  function renderMissing() {
    document.title = '这颗行星不存在 | COSMO 读书月';
    setContent('meta[name="description"]', '这个链接指向的行星可能已被作者收回，或者链接不完整。回到星图重新找一颗。');
    root.setAttribute('aria-busy', 'false');
    root.innerHTML = pageHeadHtml('PLANET / 404') +
      '<div class="wrap post-empty">' +
        UI.empty({
          icon: 'orbit',
          title: '这颗行星不存在',
          desc: '可能已被作者收回或链接不完整',
          action: { href: PATHS.explore, label: '回到星图' },
        }) +
      '</div>';
    RM.fx.reveal(document);
  }

  function renderError(err) {
    document.title = '信号中断 | COSMO 读书月';
    root.setAttribute('aria-busy', 'false');
    root.innerHTML = pageHeadHtml('PLANET / SIGNAL LOST') +
      '<div class="wrap post-empty">' +
        UI.empty({
          icon: 'alert',
          title: '信号中断，这颗行星暂时读不到',
          desc: (err && err.message) ? err.message : '稍后重试，或者先回星图看看别的行星',
          action: { href: PATHS.explore, label: '回到星图' },
        }) +
      '</div>';
    RM.fx.reveal(document);
  }

  /* ======================================================================
   * 正文片段
   * ==================================================================== */
  function noticeHtml(p) {
    if (p.status === 'pending') {
      return '<div class="notice notice--warn post-notice" role="status">' + UI.icon('clock') +
          '<div>' +
            '<p class="notice__title">这颗行星正在审核中，只有你自己能看到</p>' +
            '<p class="post-notice__text">' +
              esc('审核通过后它会出现在星图里；在那之前，只有拿着这个链接的你（和审核人）能读到它。') +
            '</p>' +
          '</div>' +
        '</div>';
    }
    if (p.status === 'rejected') {
      const reason = (p.reviewStatus && p.reviewStatus.reason)
        ? p.reviewStatus.reason
        : '内容不符合推荐语要求';
      return '<div class="notice notice--error post-notice" role="status">' + UI.icon('x') +
          '<div>' +
            '<p class="notice__title">这颗行星没能入轨</p>' +
            '<p class="post-notice__text">' + esc(reason) + '</p>' +
            '<a class="post-notice__link" href="' + esc(PATHS.submit) + '#mine">回去修改 →</a>' +
          '</div>' +
        '</div>';
    }
    return '';
  }

  function actsHtml(p) {
    const liked = p.liked ? ' data-liked="1" aria-pressed="true"' : ' aria-pressed="false"';
    return '<div class="post-acts">' +
        '<button type="button" class="like js-like"' + liked + '>' +
          UI.icon('spark') +
          '<span class="like__num">' + esc(UI.num(p.likeCount)) + '</span>' +
          '<span class="like__label">共鸣</span>' +
        '</button>' +
        '<button type="button" class="btn btn--ghost js-share">' + UI.icon('send') + '分享</button>' +
        '<span class="post-acts__note">共 ' + esc(UI.num(comments.length)) + ' 条观测记录</span>' +
      '</div>';
  }

  function commentsListHtml() {
    if (!comments.length) {
      return UI.empty({ icon: 'comment', title: '还没有人留言', desc: '你可以做第一个' });
    }
    return '<ul class="post-comment-list">' +
      comments.map(function (c) { return UI.commentItem(c); }).join('') +
      '</ul>';
  }

  function commentsHtml() {
    return '<section class="post-comments" id="comments" aria-label="观测记录">' +
        '<header class="post-comments__head">' +
          '<div>' +
            '<p class="hud-label">OBSERVATION LOG</p>' +
            '<h2 class="post-section__title">观测记录 ' +
              '<span class="post-comments__count">/ <span id="cmtCount">' + esc(comments.length) + '</span> 条</span>' +
            '</h2>' +
          '</div>' +
          '<p class="post-comments__hint">留一句话，让写的人知道你读到了。</p>' +
        '</header>' +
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

  function sidebarHtml(p) {
    const g = p.galaxy || RM.galaxyOf(p.category);
    const book = p.book || {};
    return '<aside class="post-side" aria-label="关于这本书">' +
      '<div class="panel hud-corners panel--pad post-card" data-reveal>' +
        '<p class="hud-label">THE BOOK · 这本书</p>' +
        '<h2 class="post-card__title">《' + esc(bookName(p)) + '》</h2>' +
        '<div class="post-facts">' +
          fact('AUTHOR', esc(book.author || '—')) +
          fact('PRESS', esc(book.publisher || '—')) +
          fact('ISBN', esc(book.isbn || '—')) +
          fact('GALAXY',
            '<span class="chip chip--galaxy chip--sm" style="--hue:' + g.hue + '">' +
              '<span class="dot"></span>' + esc(g.name) + '星系</span>') +
        '</div>' +
        '<hr class="rule">' +
        '<div class="post-stats">' +
          miniStat('RESONANCE', '共鸣', p.likeCount, 'statLikes') +
          miniStat('LOGS', '观测记录', comments.length, 'statComments') +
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
    /* 只有预设星系才带 ?g= 参数，未知分类回纯星图，免得星图被筛成空 */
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

    root.innerHTML =
      pageHeadHtml('PLANET / NO.' + p.id, backHref) +
      '<div class="wrap post-layout">' +
        '<article class="post-main">' +
          '<header class="post-hero" data-reveal>' +
            '<span class="post-hero__orb">' +
              UI.planet(p.id, hueOf(p), null, { cls: 'planet--xl' }) +
            '</span>' +
            '<div class="post-book">' +
              '<div class="post-book__chips">' + UI.galaxyChip(p.category) + statusChip + '</div>' +
              '<p class="post-book__name">《' + esc(bookName(p)) + '》</p>' +
              '<p class="post-book__meta">' + bookMeta + '</p>' +
            '</div>' +
          '</header>' +
          '<hr class="rule">' +
          '<header class="post-head" data-reveal>' +
            '<p class="hud-label">RECOMMENDATION · 推荐语</p>' +
            '<h1 class="post-title">' + esc(p.title) + '</h1>' +
            '<div class="post-submeta">' +
              '<span class="meta-item">' + UI.icon('user') + '<b>' + esc(p.author.name) + '</b></span>' +
              '<span class="meta-item">' + UI.icon('clock') + timeHtml + '</span>' +
              '<span class="meta-item">' + UI.icon('eye') + esc(UI.num(p.viewCount)) + ' 次观测</span>' +
            '</div>' +
          '</header>' +
          noticeHtml(p) +
          '<div class="prose post-prose" data-reveal>' + proseHtml(p.content) + '</div>' +
          actsHtml(p) +
        '</article>' +
        sidebarHtml(p) +
        commentsHtml() +
      '</div>';

    RM.fx.reveal(root);
    requestAnimationFrame(scrollToComments);
    loadNearby(p).then(scrollToComments, scrollToComments);
  }

  /* ======================================================================
   * 同星系的其他行星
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
        '<hr class="rule">' +
        '<p class="hud-label">NEARBY · 同星系</p>' +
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
                '<span class="post-near__likes">' + UI.icon('spark') + esc(UI.num(x.likeCount)) + '</span>' +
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
   * 观测记录：刷新 / 提交
   * ==================================================================== */
  function paintComments() {
    const host = document.getElementById('cmtListHost');
    const countEl = document.getElementById('cmtCount');
    const noteEl = document.querySelector('.post-acts__note');
    const statEl = document.getElementById('statComments');
    if (host) host.innerHTML = commentsListHtml();
    if (countEl) countEl.textContent = String(comments.length);
    if (noteEl) noteEl.textContent = '共 ' + UI.num(comments.length) + ' 条观测记录';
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
      UI.toast((err && err.message) || '留言没发出去，稍后再试', 'error');
    } finally {
      btn.disabled = false;
      btn.innerHTML = prevLabel;
    }
  }

  /* ======================================================================
   * 点亮
   * ==================================================================== */
  async function onPostLike(btn) {
    if (!post) return;
    if (post.liked) { UI.toast('已经点亮过了', 'info'); return; }
    if (likeBusy) return;
    if (!RM.auth.isLoggedIn()) {
      const ok = await RM.auth.requireLogin({ reason: '登录后才能点亮行星' });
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
      toastOnce('已点亮，这颗行星亮了一点', 'ok');
    } catch (err) {
      UI.toast((err && err.message) || '点亮失败，稍后再试', 'error');
    } finally {
      likeBusy = false;
      btn.disabled = false;
    }
  }

  async function onCommentLike(btn) {
    const cid = btn.getAttribute('data-cid');
    const target = comments.filter(function (c) { return String(c.id) === String(cid); })[0];
    if (target && target.liked) { UI.toast('已经点亮过了', 'info'); return; }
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
      toastOnce('已点亮这条观测记录', 'ok');
    } catch (err) {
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
