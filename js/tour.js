/* ==========================================================================
 * tour.js —— 游客导览（需求 3：优化导览，现在游客进去很迷惑）
 *
 * 要解决的问题：第一次进来的人不知道「这是哪一章、能做什么、下一步去哪」。
 *
 * 行为（只打扰第一次来的游客，且不挡内容）：
 *   1) 首次进站（localStorage['rm-tour-v1'] 不是 'done'）且没登录：
 *      等页面稳定 0.7s，在音乐条上方浮出一条纸签：
 *      「第一次来？30 秒看懂这里」+ 「开始」+ 关闭键。它只有一行高，不盖正文。
 *   2) 点「开始」才展开导览：4 步纸卡（当前这一页是哪一章 → 三条主路 →
 *      音乐在下面 → 阅读时钟和我的阅读报告），每步都有「下一步 / 上一步」，
 *      底部固定「跳过 / 不再显示」。
 *   3) 走完 4 步 = 完成，写 rm-tour-v1='done'，从此不再自动弹；
 *      「跳过」也写 done（不再自动弹，但保留右下角很小的「?」按钮）；
 *      「不再显示」= done + rm-tour-help='hide'，连「?」一起收掉；
 *      关闭键 / Esc / 点遮罩 = 这一趟先不看（不写 done，下次进站还会出现）。
 *   4) 已登录用户（RM.auth 有用户 / 本地有 token）完全不打扰，也不写任何键。
 *
 * 无障碍与移动端：
 *   - role="dialog" aria-modal="true" + aria-labelledby，打开时焦点进卡片，
 *     Tab 在卡片内循环，Esc 关，关掉后焦点还给触发它的那个按钮；
 *   - 关闭键 44px；所有按钮触屏 ≥40px；
 *   - 只定位在 fixed 层：底边用 --rm-dock-off（音乐条顶部离视口的距离）
 *     让开音乐条，360px 也不会横向溢出（宽度 min(420px, 100vw - 24px)）；
 *   - 不锁 body 滚动，不往页面里插占位块。
 *
 * 运行位置：只在「最外层」跑一次——装了 js/shell.js 时页面跑在同源 iframe 里，
 * 顶层的这篇才是用户看见的那一层（和 js/music.js 同一条约定）。
 * 引导内容按 location.pathname 取（外壳会把地址栏同步成当前页），
 * 所以每一步讲的都是「你现在这一页」。
 *
 * 自注入：DOM 全部由本脚本创建；CSS 若页面没引，会自己补一个
 * <link rel="stylesheet" href="css/page-tour.css">（以及 css/fx-extra.css）。
 * ========================================================================== */
(function () {
  'use strict';

  /* 只在最外层跑：外壳的 iframe 里不再来一份（否则会看到两套导览） */
  if (window.top !== window.self) return;

  var DONE_KEY = 'rm-tour-v1';
  var HELP_KEY = 'rm-tour-help';
  var SESSION_KEY = 'rm-tour-session';

  var root = null;        /* 整块的根（fixed 覆盖层） */
  var bar = null;         /* 纸签引导条 */
  var modal = null;       /* 导览弹层 */
  var helpBtn = null;     /* 右下角小「?」 */
  var scrim = null;
  var card = null;
  var titleEl = null, leadEl = null, listEl = null, eyebrowEl = null, chapEl = null;
  var dotsEl = null, prevBtn = null, nextBtn = null, goEl = null, skipBtn = null, neverBtn = null;
  var closeBtn = null;

  var autoTimer = 0;
  var stepIndex = 0;
  var steps = [];
  var lastFocus = null;
  var opened = false;

  /* ------------------------------------------------------------------ 工具 */
  function storeGet(k) {
    try { return window.localStorage.getItem(k); } catch (e) { return null; }
  }
  function storeSet(k, v) {
    try { window.localStorage.setItem(k, v); } catch (e) { /* 隐私模式：忽略 */ }
  }
  function sessionGet(k) {
    try { return window.sessionStorage.getItem(k); } catch (e) { return null; }
  }
  function sessionSet(k, v) {
    try { window.sessionStorage.setItem(k, v); } catch (e) { /* 忽略 */ }
  }
  function reduceMotion() {
    return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  }
  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  /* 页面没引 CSS 时自己补一份（页面正常引了就不会重复插） */
  function ensureCss(href) {
    var file = href.split('/').pop();
    var links = document.querySelectorAll('link[rel="stylesheet"]');
    for (var i = 0; i < links.length; i++) {
      var got = links[i].getAttribute('href') || '';
      if (got.split('?')[0].split('/').pop() === file) return;
    }
    var l = document.createElement('link');
    l.rel = 'stylesheet';
    l.href = href;
    (document.head || document.documentElement).appendChild(l);
  }

  /* ------------------------------------------------- 音乐条让位（底边预算） */
  function measureDock() {
    var off = 0;
    var dock = document.querySelector('[data-music-dock]');
    if (dock) {
      var r = dock.getBoundingClientRect();
      var h = window.innerHeight || document.documentElement.clientHeight;
      off = Math.round(h - r.top);
    }
    if (!(off > 0) || off > 420) {
      var v = parseInt(window.getComputedStyle(document.documentElement).getPropertyValue('--music-dock-h'), 10);
      off = isFinite(v) && v > 0 ? v : 64;
    }
    document.documentElement.style.setProperty('--rm-dock-off', off + 'px');
    return off;
  }

  function onViewport() { measureDock(); }

  /* ------------------------------------------------------------- 登录判断 */
  function loggedIn() {
    var RM = window.RM || {};
    try {
      if (RM.auth && typeof RM.auth.isLoggedIn === 'function' && RM.auth.isLoggedIn()) return true;
      if (RM.auth && typeof RM.auth.user === 'function' && RM.auth.user()) return true;
    } catch (e) { /* 忽略 */ }
    /* 兜底：直接看本机存的两个登录痕迹（有些页不加载 auth.js） */
    if (storeGet('rm-token')) return true;
    var demo = storeGet('rm-demo-user');
    if (demo) {
      try { if (JSON.parse(demo)) return true; } catch (e) { return true; }
    }
    return false;
  }

  /* --------------------------------------------------------- 这一页讲什么 */
  function pageKey() {
    var path = (location.pathname || '/').split('/').pop() || 'index';
    path = path.replace(/\.html$/i, '');
    if (!path) path = 'index';
    return path;
  }

  var CHAPTERS = {
    index: {
      no: '01',
      chapter: '第一章 · 台灯下的书桌',
      title: '你正站在书桌前',
      lead: '首屏那本书可以拖、可以翻开：按住左右拖动（或按方向键），轻点一下就打开封面。往下翻是目录、书架和四步流程。',
      bullets: [
        '「目录」有两个入口：星图（看别人的推荐语）和投稿（写自己的）',
        '书架上立着六本书，点每一本，右边的说明会跟着换',
        '找不到路就回页脚，SITEMAP 里有全部页面'
      ],
      go: { href: 'explore.html', text: '先去星图看看' }
    },
    explore: {
      no: '02',
      chapter: '第二章 · 星图',
      title: '这里是所有人的推荐语',
      lead: '左边一直在落下流星，每一颗都是一条推荐语。点一颗，右边就是观测窗。',
      bullets: [
        '流星 → 观测窗：书名、星系、推荐人、点赞都在这里',
        '星云八张卡 = 八个星系，点一下就只看这一类',
        '行星带能搜书名、按热度或时间排序',
        '星榜是总榜，你的名字在「我的坐标」里'
      ],
      go: { href: 'submit.html', text: '我也想写一条' }
    },
    submit: {
      no: '03',
      chapter: '第三章 · 发射台',
      title: '在这里写下你的推荐语',
      lead: '这是稿纸：选一个星系、写清书名和一段话，提交后进入审核，通过就会点亮一颗行星。',
      bullets: [
        '没登录先点右上角「登录」，填个代号就行',
        '表格下面是「我的投稿」，三种状态一眼看清',
        '被驳回会写原因，改完可以再交一次'
      ],
      go: { href: 'quiz.html', text: '先去热个身' }
    },
    quiz: {
      no: '04',
      chapter: '第四章 · 趣味问答',
      title: '十五题，试试手气',
      lead: 'Emoji 猜书名和金句填空两种玩法，一轮 15 题，答完出成绩。最高分只存在你这台手机上。',
      bullets: [
        '答对自动翻题，答错会显示正确答案',
        '成绩卡能一键复制，发给同学比一比',
        '刷新页面最高分还在'
      ],
      go: { href: 'ask.html', text: '去问书试试' }
    },
    ask: {
      no: '05',
      chapter: '第五章 · 问书',
      title: '把问题直接问导读员',
      lead: '这是 AI 导读员：它会先想一遍、需要时去查资料，再逐字回答，还会引用站内的书评。',
      bullets: [
        '下面的建议问题可以直接点，不用自己想',
        '输入条贴在底部，发完会自动长高',
        '演示模式下也能跑完整个流程'
      ],
      go: { href: 'report.html', text: '看看我的阅读报告' }
    },
    book: {
      no: '06',
      chapter: '第六章 · 查书',
      title: '没收录的书也能查',
      lead: '搜书名或关键词：站内收了的直接看书评，没收的可以交给导读员去查。',
      bullets: [
        '站内命中会显示「已有 N 篇书评」，点进去就是详情',
        '百科暂时查不了时，用下面的 AI 查询',
        '搜索框在页面最上面'
      ],
      go: { href: 'explore.html', text: '回星图看看' }
    },
    report: {
      no: '07',
      chapter: '第七章 · 我的阅读报告',
      title: '这是你这一届的成绩单',
      lead: '阅读时长、连续天数、勋章和读过的书都在这页，可以生成一张竖版分享图发朋友圈。',
      bullets: [
        '勋章按本机真实数据算：亮的是已获得，灰的是还差一点',
        '「生成分享图」出一张 750×1334 的竖图，可以直接保存',
        '微信里长按图片就能保存'
      ],
      go: { href: 'index.html', text: '回目录' }
    },
    post: {
      no: '·',
      chapter: '书评详情',
      title: '这是一整页书',
      lead: '首字下沉的正文、页边的批注、下面的留言，页脚还有这本书的坐标。',
      bullets: [
        '喜欢就点「共鸣」，未登录会先让你登录',
        '留言发出去立刻就能看到',
        '右上角可以直接分享这一页'
      ],
      go: { href: 'explore.html', text: '回星图继续逛' }
    }
  };

  function buildSteps() {
    var key = pageKey();
    var info = CHAPTERS[key] || {
      no: '·',
      chapter: '这一页',
      title: '先认一下路',
      lead: '这个站一共七章：首页是书桌，星图能逛，发射台能投稿，问答能玩，问书能问，查书能搜，最后是阅读报告。',
      bullets: ['顶栏三个入口：星图 / 问书 / 投稿', '底部的音乐条点开就是播放详情', '右下角的小钟能记阅读时长'],
      go: { href: 'index.html', text: '回目录' }
    };

    return [
      {
        eyebrow: '导览 · 第 1 步',
        title: info.title,
        lead: info.lead,
        bullets: info.bullets,
        chapter: info.chapter,
        go: info.go
      },
      {
        eyebrow: '导览 · 第 2 步',
        chapter: '三条主路',
        title: '想逛 / 想写 / 想问，各走一条',
        lead: '顶栏只有三个入口，其余都在页脚，不用记。',
        bullets: [
          '星图：看所有人的推荐语、点赞、看星榜',
          '投稿：写下你的推荐语，审核通过就点亮行星',
          '问书：不确定读什么，就直接问导读员'
        ],
        go: { href: 'explore.html', text: '从星图开始' }
      },
      {
        eyebrow: '导览 · 第 3 步',
        chapter: '音乐在下面',
        title: '底栏是「灯下音乐」',
        lead: '每一页底部都有一条播放条，默认不播放，不会自己响。',
        bullets: [
          '点唱片或曲名 → 展开播放详情（大唱片、进度、四种模式）',
          '歌曲列表里可以自己勾一个「自定义歌单」',
          '翻页时音乐不会断'
        ]
      },
      {
        eyebrow: '导览 · 第 4 步',
        chapter: '把读过的记下来',
        title: '阅读时钟 + 我的阅读报告',
        lead: '右下角那枚小钟可以给阅读记时；记录会累成你的第七章。',
        bullets: [
          '点小钟 → 开始 / 暂停 / 结束，可选 25 / 45 / 60 分钟番茄',
          '面板里能看到今天读了多久、最近 7 天的小柱子',
          '第七章把时长、连续天数和勋章摊成一张报告，能生成分享图'
        ],
        go: { href: 'report.html', text: '看看我的阅读报告' }
      }
    ];
  }

  /* ------------------------------------------------------------- DOM 搭建 */
  function buildDom() {
    root = el('div', 'tour rm-shell-ui');
    root.setAttribute('data-rm-tour', '');

    /* ---- 纸签引导条（不打断） ---- */
    bar = el('div', 'tour__bar');
    bar.setAttribute('role', 'region');
    bar.setAttribute('aria-label', '新手导览提示');
    bar.hidden = true;   /* 先收着，0.7s 后再浮出来（免得它挡着首屏） */

    var tag = el('span', 'tour__tag', '导');
    tag.setAttribute('aria-hidden', 'true');
    bar.appendChild(tag);
    bar.appendChild(el('p', 'tour__bar-text', '第一次来？30 秒看懂这里'));

    var barGo = el('button', 'tour__bar-go', '开始');
    barGo.type = 'button';
    bar.appendChild(barGo);

    var barX = el('button', 'tour__bar-x');
    barX.type = 'button';
    barX.setAttribute('aria-label', '关闭这条提示');
    barX.appendChild(el('span', 'tour__x-mark', '×'));
    bar.appendChild(barX);

    /* ---- 遮罩 ---- */
    scrim = el('div', 'tour__scrim');
    scrim.setAttribute('aria-hidden', 'true');

    /* ---- 弹层 ---- */
    modal = el('div', 'tour__modal');
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    modal.setAttribute('aria-labelledby', 'tourTitle');
    modal.hidden = true;

    card = el('div', 'tour__card');

    closeBtn = el('button', 'tour__close');
    closeBtn.type = 'button';
    closeBtn.setAttribute('aria-label', '关闭导览');
    closeBtn.appendChild(el('span', 'tour__x-mark', '×'));
    card.appendChild(closeBtn);

    eyebrowEl = el('p', 'tour__eyebrow');
    card.appendChild(eyebrowEl);

    /* 这一页是哪一章：小方框里的章节号 + 章节名，单独一行，不跟「第几步」挤在一起 */
    chapEl = el('p', 'tour__chap');
    card.appendChild(chapEl);

    titleEl = el('h2', 'tour__title');
    titleEl.id = 'tourTitle';
    titleEl.tabIndex = -1;   /* 换步时把焦点放这里，读屏会念出新标题 */
    card.appendChild(titleEl);

    leadEl = el('p', 'tour__lead');
    card.appendChild(leadEl);

    listEl = el('ul', 'tour__list');
    card.appendChild(listEl);

    dotsEl = el('div', 'tour__dots');
    dotsEl.setAttribute('aria-hidden', 'true');
    card.appendChild(dotsEl);

    var foot = el('div', 'tour__foot');
    prevBtn = el('button', 'tour__btn tour__btn--ghost', '上一步');
    prevBtn.type = 'button';
    nextBtn = el('button', 'tour__btn tour__btn--primary', '下一步');
    nextBtn.type = 'button';
    foot.appendChild(prevBtn);
    foot.appendChild(nextBtn);
    card.appendChild(foot);

    var extras = el('div', 'tour__extras');
    goEl = el('a', 'tour__go');
    goEl.setAttribute('href', '#');
    extras.appendChild(goEl);
    extras.appendChild(el('span', 'tour__sep', '·'));
    skipBtn = el('button', 'tour__link', '跳过');
    skipBtn.type = 'button';
    extras.appendChild(skipBtn);
    extras.appendChild(el('span', 'tour__sep', '·'));
    neverBtn = el('button', 'tour__link', '不再显示');
    neverBtn.type = 'button';
    extras.appendChild(neverBtn);
    card.appendChild(extras);

    modal.appendChild(card);

    /* ---- 右下角「?」：随时重看 ---- */
    helpBtn = el('button', 'tour__help');
    helpBtn.type = 'button';
    helpBtn.setAttribute('aria-label', '重看新手导览');
    helpBtn.appendChild(el('span', 'tour__help-mark', '?'));
    helpBtn.hidden = true;

    root.appendChild(scrim);
    root.appendChild(bar);
    root.appendChild(modal);
    root.appendChild(helpBtn);
    document.body.appendChild(root);

    /* ---- 事件 ---- */
    barGo.addEventListener('click', function () { open(0, barGo); });
    barX.addEventListener('click', function () { hideBar(); showHelp(); });
    helpBtn.addEventListener('click', function () { open(0, helpBtn); });
    closeBtn.addEventListener('click', function () { close('soft'); });
    scrim.addEventListener('click', function () { close('soft'); });
    prevBtn.addEventListener('click', function () { goto(stepIndex - 1); });
    nextBtn.addEventListener('click', function () {
      if (stepIndex >= steps.length - 1) close('finish');
      else goto(stepIndex + 1);
    });
    skipBtn.addEventListener('click', function () { close('skip'); });
    neverBtn.addEventListener('click', function () { close('never'); });
    goEl.addEventListener('click', onGoClick);
    document.addEventListener('keydown', onKeydown);

    window.addEventListener('resize', onViewport, { passive: true });
    window.addEventListener('orientationchange', onViewport, { passive: true });
    if (window.visualViewport) {
      window.visualViewport.addEventListener('resize', onViewport, { passive: true });
    }
    /* 音乐条高度会变（问书页贴底输入条会把它收成小圆球）：盯着 body 的类名与尺寸 */
    try {
      if (window.MutationObserver) {
        new MutationObserver(onViewport).observe(document.body, { attributes: true, attributeFilter: ['class'] });
      }
    } catch (e) { /* 忽略 */ }
  }

  /* --------------------------------------------------------------- 渲染步骤 */
  function render() {
    var s = steps[stepIndex] || steps[0];
    if (!s) return;
    eyebrowEl.textContent = '导览 · 第 ' + (stepIndex + 1) + ' / ' + steps.length + ' 步';
    chapEl.textContent = '';
    if (s.chapter) {
      chapEl.appendChild(el('span', 'tour__no', chapterNo(s.chapter)));
      chapEl.appendChild(el('span', 'tour__chap-text', s.chapter));
      chapEl.hidden = false;
    } else {
      chapEl.hidden = true;
    }

    titleEl.textContent = s.title || '';
    leadEl.textContent = s.lead || '';

    listEl.textContent = '';
    (s.bullets || []).forEach(function (t) {
      var li = el('li', 'tour__item');
      li.appendChild(el('span', 'tour__dot', '·'));
      li.appendChild(el('span', 'tour__item-text', t));
      listEl.appendChild(li);
    });

    dotsEl.textContent = '';
    for (var i = 0; i < steps.length; i++) {
      var d = el('span', 'tour__dot-mark' + (i === stepIndex ? ' is-on' : ''));
      d.textContent = String(i + 1);
      dotsEl.appendChild(d);
    }

    prevBtn.hidden = stepIndex === 0;
    nextBtn.textContent = stepIndex >= steps.length - 1 ? '看完了' : '下一步';

    if (s.go && s.go.href) {
      goEl.hidden = false;
      goEl.textContent = s.go.text + ' →';
      goEl.setAttribute('href', s.go.href);
    } else {
      goEl.hidden = true;
      goEl.setAttribute('href', '#');
    }
    /* 键盘用户：tab 顺序按视觉顺序重排（DOM 顺序里 go/skip/never 在按钮之后） */
  }

  function two(n) { return n < 10 ? '0' + n : String(n); }

  /* 「第一章 · 台灯下的书桌」→「01」；「书评详情」这种没有章号的 → 用步骤序号 */
  function chapterNo(text) {
    var map = { '一': '01', '二': '02', '三': '03', '四': '04', '五': '05', '六': '06', '七': '07', '八': '08' };
    var m = /^第([一二三四五六七八])章/.exec(String(text || ''));
    if (m && map[m[1]]) return map[m[1]];
    return two(stepIndex + 1);
  }

  /* ------------------------------------------------------------------ 开关 */
  /* 点「去某页看看」：外壳开着的时候不要整页重载（那样音乐就断了）。
   * 外壳的换页协议是：记一条 history 状态，然后让 iframe 自己 location.replace。
   * 这里照同样的形状做一次；任何一步不成立就退回普通跳转。 */
  function onGoClick(e) {
    var href = goEl.getAttribute('href') || '';
    if (!href || href.charAt(0) === '#') return;
    if (window.__RM_SHELL_TOP__ !== true) return;   /* 没有外壳：让浏览器正常跳 */
    var frame = document.querySelector('iframe.rm-shell-frame');
    var url;
    try { url = new URL(href, location.href).href; } catch (err) { return; }
    try {
      history.pushState({ __rm: 1, url: url, scrollY: 0 }, '', url);
      frame.contentWindow.location.replace(url);
      e.preventDefault();
      close('soft');
    } catch (err) {
      try { location.assign(url); } catch (e2) { /* 交给浏览器默认行为 */ }
    }
  }

  function open(index, opener) {
    if (opened) return;
    opened = true;
    lastFocus = opener || document.activeElement;
    steps = buildSteps();
    stepIndex = Math.max(0, Math.min(index || 0, steps.length - 1));
    hideBar();
    measureDock();
    render();
    modal.hidden = false;
    root.classList.add('is-open');
    document.documentElement.classList.add('rm-tour-open');
    /* 焦点先进卡片：关闭键是第一个能读到的按钮 */
    try { closeBtn.focus({ preventScroll: true }); } catch (e) { closeBtn.focus(); }
  }

  function goto(i) {
    if (!steps.length) return;
    stepIndex = Math.max(0, Math.min(i, steps.length - 1));
    render();
    try { titleEl.focus({ preventScroll: true }); } catch (e) { /* 忽略 */ }
  }

  function visible(node) {
    if (!node || !node.getClientRects) return false;
    if (!node.getClientRects().length) return false;
    var cs = window.getComputedStyle(node);
    return cs.visibility !== 'hidden' && cs.display !== 'none';
  }

  function closeHow(how) {
    /* how: 'finish' 走完 / 'skip' 跳过 / 'never' 不再显示 / 'soft' 暂时收起 */
    opened = false;
    modal.hidden = true;
    root.classList.remove('is-open');
    document.documentElement.classList.remove('rm-tour-open');
    if (how === 'finish' || how === 'skip') {
      storeSet(DONE_KEY, 'done');
      showHelp();
    } else if (how === 'never') {
      storeSet(DONE_KEY, 'done');
      storeSet(HELP_KEY, 'hide');
      helpBtn.hidden = true;
    } else {
      showHelp();
    }
    sessionSet(SESSION_KEY, 'closed');
    var back = lastFocus;
    lastFocus = null;
    /* 焦点归还：原来那个按钮还看得见就还给它是最好；看不见（比如引导条已经收起）就交给「?」 */
    var target = visible(back) && typeof back.focus === 'function' ? back : (visible(helpBtn) ? helpBtn : null);
    if (target) {
      try { target.focus({ preventScroll: true }); } catch (e) { /* 忽略 */ }
    }
  }
  function close(how) { closeHow(how); }

  function showBar() {
    if (!bar) return;
    bar.hidden = false;
    /* 15 秒没人理就自己收成右下角的「?」：纸签只出现一下，不长期占着页面下沿 */
    if (autoTimer) window.clearTimeout(autoTimer);
    autoTimer = window.setTimeout(function () {
      autoTimer = 0;
      if (opened) return;
      hideBar();
      showHelp();
    }, 15000);
    /* 引导条在的时候，右下角的小钟 / 「?」先让位（同一个角不叠两个浮层） */
    document.documentElement.classList.add('rm-tour-bar-on');
    if (!reduceMotion()) {
      /* 纯入场：400ms，只做透明度，不改其它样式 */
      bar.classList.remove('is-in');
      /* 强制一次样式计算，让动画从头播 */
      void bar.offsetWidth;
      bar.classList.add('is-in');
    } else {
      bar.classList.add('is-in');
    }
  }
  function hideBar() {
    if (autoTimer) { window.clearTimeout(autoTimer); autoTimer = 0; }
    if (bar) bar.hidden = true;
    document.documentElement.classList.remove('rm-tour-bar-on');
  }
  function showHelp() {
    if (!helpBtn) return;
    if (storeGet(HELP_KEY) === 'hide') { helpBtn.hidden = true; return; }
    helpBtn.hidden = false;
  }

  /* ------------------------------------------------------------- 焦点管理 */
  function focusables() {
    if (!card) return [];
    return Array.prototype.slice.call(
      card.querySelectorAll('a[href], button:not([disabled]):not([hidden])')
    ).filter(function (n) { return n.offsetParent !== null || n === document.activeElement; });
  }

  function onKeydown(e) {
    if (!opened) return;
    if (e.key === 'Escape' || e.key === 'Esc') {
      e.preventDefault();
      close('soft');
      return;
    }
    if (e.key !== 'Tab') return;
    var f = focusables();
    if (!f.length) return;
    var first = f[0];
    var last = f[f.length - 1];
    if (e.shiftKey) {
      if (document.activeElement === first || !card.contains(document.activeElement)) {
        e.preventDefault();
        last.focus();
      }
    } else if (document.activeElement === last || !card.contains(document.activeElement)) {
      e.preventDefault();
      first.focus();
    }
  }

  /* ---------------------------------------------------------------- 启动 */
  function start() {
    ensureCss('css/fx-extra.css');
    ensureCss('css/page-tour.css');

    var key = pageKey();
    /* 审核台 / 404 不弹导览 */
    if (key === 'review' || key === '404') return;

    var done = storeGet(DONE_KEY) === 'done';

    /* 已登录：不打扰，也不写任何键（他本来就不困惑） */
    if (loggedIn()) return;

    buildDom();

    if (done) {
      showHelp();
      return;
    }
    /* 这一趟已经收起来了就不再重新弹（但刷新会重新弹，让老访客仍有机会看） */
    if (sessionGet(SESSION_KEY) === 'closed') {
      showHelp();
      return;
    }

    measureDock();
    /* 等页面落稳再浮出来（避免和首屏动效抢注意力） */
    window.setTimeout(function () {
      if (opened) return;
      showBar();
    }, reduceMotion() ? 0 : 700);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start, { once: true });
  } else {
    start();
  }

  /* 给自动化测试 / 排障用（只读，界面不显示这些） */
  window.RM = window.RM || {};
  window.RM.tour = {
    version: 'v1',
    doneKey: DONE_KEY,
    helpKey: HELP_KEY,
    state: function () {
      return {
        opened: opened,
        step: stepIndex,
        total: steps.length,
        done: storeGet(DONE_KEY) === 'done',
        help: storeGet(HELP_KEY),
        barVisible: !!(bar && !bar.hidden),
        modalVisible: !!(modal && !modal.hidden),
        helpVisible: !!(helpBtn && !helpBtn.hidden),
        dockOffset: window.getComputedStyle(document.documentElement).getPropertyValue('--rm-dock-off').trim(),
      };
    },
    open: function () { open(0, helpBtn); },
    close: function () { close('soft'); },
    reset: function () {
      try {
        window.localStorage.removeItem(DONE_KEY);
        window.localStorage.removeItem(HELP_KEY);
      } catch (e) { /* 忽略 */ }
      try { window.sessionStorage.removeItem(SESSION_KEY); } catch (e) { /* 忽略 */ }
    },
  };
})();
