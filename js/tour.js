/* ==========================================================================
 * tour.js —— 页面引导（零依赖，v-onboarding 式）
 *
 * 参考 btdz-map components/guide.vue 的交互，自己用原生 DOM 实现，不引任何
 * CDN / 库 / 构建步骤：
 *
 *   - 首次访问（首页）自动开始：localStorage 键 rm-guide-done，值存版本号；
 *     版本升级（VERSION 变化）会重新触发一次。
 *   - 全屏遮罩 + 目标元素镂空高亮：遮罩用 clip-path 挖出目标矩形（真实命中
 *     测试，挖掉的区域不挡点击），目标加一圈蓝色描边；目标自动滚动到视口内
 *     并居中，窗口缩放 / 滚动后重算。
 *   - 说明卡：序号、标题、描述、上一步 / 下一步（首页第一步是「我不想看」，
 *     最后一步是「完成）、右上角关闭键；Esc 关闭、← / → 切换、Tab 焦点在卡片
 *     内循环；role="dialog" aria-modal，aria-live 播报当前步骤。
 *   - 移动端（<640px）卡片贴底、不溢出、不挡顶栏登录按钮。
 *   - 目标元素不存在（首页正在改版，锚点陆续到位）时自动跳过该步，并在
 *     RM.tour.state().missing 里列出。
 *   - 每步可选 scrollTo（先滚到某个锚点再展示）与 highlight:false（只出卡不高亮）。
 *   - 右上角固定「?」按钮随时重看；引导结束 / 关闭后写 localStorage。
 *
 * 写作域：只改本文件与 css/page-tour.css。
 * ========================================================================== */
(function () {
  'use strict';

  /* 只在最外层跑：即便有人把页面塞进 iframe，也只有顶层这一份引导 */
  if (window.top !== window.self) return;

  var DONE_KEY = 'rm-guide-done';
  var VERSION = '3';
  var MOBILE_BP = 640;   /* 与 page-tour.css 的断点一致 */

  /* ------------------------------------------------------------------ 状态 */
  var els = {};
  var allSteps = [];       /* 当前页面的原始步骤定义 */
  var steps = [];          /* 过滤掉缺目标后、真正会走的步骤 */
  var stepIndex = 0;
  var opened = false;
  var lastFocus = null;
  var missing = [];        /* 找不到的目标选择器 */
  var layoutTimer = 0;
  var locked = false;
  var savedPadding = '';

  /* ------------------------------------------------------------------ 工具 */
  function storeGet(k) {
    try { return window.localStorage.getItem(k); } catch (e) { return null; }
  }
  function storeSet(k, v) {
    try { window.localStorage.setItem(k, v); } catch (e) { /* 隐私模式：忽略 */ }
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
  /* 显示 / 隐藏一律走属性，不碰 element.hidden。
     领线是 createElementNS 造出来的 SVGElement：SVG 没有 hidden 这个 IDL 属性，
     写 .hidden 只是在 JS 对象上挂了个没人读的属性，属性没落到 DOM 上，
     [hidden]{display:none} 也就永远不生效 —— 箭头就会一直留在屏幕上。 */
  function setHidden(node, hidden) {
    if (!node) return;
    if (hidden) node.setAttribute('hidden', '');
    else node.removeAttribute('hidden');
  }
  /* 文案统一走 RM.copy（copy owner 后期接入），没接上就用这里的兜底文案 */
  function copy(key, fallback, vars) {
    try {
      if (window.RM && typeof window.RM.copy === 'function') {
        var v = window.RM.copy(key, fallback, vars);
        if (v) return v;
      }
    } catch (e) { /* 忽略，走兜底 */ }
    return fallback;
  }
  function clamp(n, min, max) { return Math.max(min, Math.min(max, n)); }
  function isUsable(node) {
    if (!node || !node.getClientRects) return false;
    if (!node.getClientRects().length) return false;
    var cs = window.getComputedStyle(node);
    if (cs.display === 'none' || cs.visibility === 'hidden') return false;
    if (cs.opacity !== undefined && Number(cs.opacity) === 0) return false;
    var r = node.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  }
  function borderRadiusOf(node) {
    try {
      var cs = window.getComputedStyle(node);
      var v = parseFloat(cs.borderTopLeftRadius);
      return isFinite(v) && v > 0 ? v : 0;
    } catch (e) { return 0; }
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

  /* 当前页面是哪一个（index.html / / 都算首页） */
  function pageKey() {
    var path = (location.pathname || '/').split('/').pop() || '';
    path = path.replace(/\.html$/i, '');
    return path || 'index';
  }

  /* ------------------------------------------------------------ 步骤定义 */
  function homeSteps() {
    return [
      {
        id: 'welcome',
        selector: '#heroTitle',
        fallback: '#hero',
        tk: 'tour.home.welcome.title',
        dk: 'tour.home.welcome.desc',
        title: '',
        desc: ''
      },
      {
        id: 'book',
        selector: '#heroBook',
        scrollTo: '#hero',
        tk: 'tour.home.book.title',
        dk: 'tour.home.book.desc',
        title: '',
        desc: ''
      },
      {
        id: 'feed',
        selector: '#feedTabs',
        scrollTo: '#feed',
        delay: 500,
        tk: 'tour.home.feed.title',
        dk: 'tour.home.feed.desc',
        title: '',
        desc: ''
      },
      {
        id: 'cta',
        selector: '[data-guide="home-cta"]',
        tk: 'tour.home.cta.title',
        dk: 'tour.home.cta.desc',
        title: '',
        desc: ''
      },
      {
        id: 'login',
        selector: '.js-auth',
        scrollTop: true,
        tk: 'tour.home.login.title',
        dk: 'tour.home.login.desc',
        title: '',
        desc: ''
      },
      {
        id: 'done',
        highlight: false,
        tk: 'tour.home.done.title',
        dk: 'tour.home.done.desc',
        title: '',
        desc: ''
      }
    ];
  }

  function submitSteps() {
    return [
      {
        id: 'form',
        selector: '#submitForm',
        tk: 'tour.submit.form.title',
        dk: 'tour.submit.form.desc',
        title: '',
        desc: ''
      },
      {
        id: 'tags',
        selector: '#tagPicker',
        tk: 'tour.submit.tags.title',
        dk: 'tour.submit.tags.desc',
        title: '',
        desc: ''
      },
      {
        id: 'review',
        highlight: false,
        tk: 'tour.submit.review.title',
        dk: 'tour.submit.review.desc',
        title: '',
        desc: ''
      }
    ];
  }

  /* 其它页面没有专属步骤，给一套通用的：登录 → 结束（不介绍页脚） */
  function genericSteps() {
    return [
      {
        id: 'welcome',
        selector: '#hud',
        highlight: false,
        tk: 'tour.generic.welcome.title',
        dk: 'tour.generic.welcome.desc',
        title: '',
        desc: ''
      },
      {
        id: 'login',
        selector: '.js-auth',
        scrollTop: true,
        tk: 'tour.generic.login.title',
        dk: 'tour.generic.login.desc',
        title: '',
        desc: ''
      },
      {
        id: 'done',
        highlight: false,
        tk: 'tour.generic.done.title',
        dk: 'tour.generic.done.desc',
        title: '',
        desc: ''
      }
    ];
  }

  function buildSteps() {
    var key = pageKey();
    if (key === 'index') return homeSteps();
    if (key === 'submit') return submitSteps();
    return genericSteps();
  }

  /* ------------------------------------------------------------------ DOM */
  function build() {
    var root = el('div', 'tour');
    root.setAttribute('data-tour', '');

    /* 遮罩：四条带围出真实镂空（clip-path 打不出洞，只能靠四块遮住） */
    var scrim = el('div', 'tour__scrim');
    scrim.setAttribute('aria-hidden', 'true');
    var shades = ['top', 'right', 'bottom', 'left'].map(function (side) {
      var band = el('div', 'tour__shade tour__shade--' + side);
      scrim.appendChild(band);
      return band;
    });

    /* 目标描边 */
    var ring = el('div', 'tour__ring');
    ring.setAttribute('aria-hidden', 'true');
    setHidden(ring, true);

    /* 脉冲标记：贴在目标右上角的一枚朱印 */
    var pin = el('span', 'tour__pin');
    pin.setAttribute('aria-hidden', 'true');
    setHidden(pin, true);

    /* 方向标注：从说明卡指向目标的领线与箭头 */
    var leader = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    leader.setAttribute('class', 'tour__leader');
    leader.setAttribute('aria-hidden', 'true');
    setHidden(leader, true);
    leader.innerHTML = '<path class="tour__leader-line" fill="none" />' +
      '<path class="tour__leader-head" fill="none" />';

    /* 说明卡容器 */
    var panel = el('div', 'tour__panel');
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-modal', 'true');
    panel.setAttribute('aria-labelledby', 'tourTitle');

    var card = el('div', 'tour__card');

    var closeBtn = el('button', 'tour__close');
    closeBtn.type = 'button';
    closeBtn.setAttribute('aria-label', copy('tour.close', ''));
    closeBtn.appendChild(el('span', 'tour__x', '×'));
    card.appendChild(closeBtn);

    var stepNum = el('p', 'tour__step', copy('tour.step', '', { current: 1, total: 1 }));
    card.appendChild(stepNum);

    var title = el('h2', 'tour__title');
    title.id = 'tourTitle';
    title.tabIndex = -1;
    card.appendChild(title);

    var desc = el('p', 'tour__desc');
    desc.setAttribute('aria-live', 'polite');
    card.appendChild(desc);

    var foot = el('div', 'tour__foot');
    var prev = el('button', 'tour__btn tour__btn--ghost', copy('tour.prev', ''));
    prev.type = 'button';
    var next = el('button', 'tour__btn tour__btn--primary', copy('tour.next', ''));
    next.type = 'button';
    foot.appendChild(prev);
    foot.appendChild(next);
    card.appendChild(foot);

    panel.appendChild(card);

    /* 右上角「?」：随时重看 */
    var help = el('button', 'tour__help');
    help.type = 'button';
    help.setAttribute('aria-label', copy('tour.help', ''));
    help.appendChild(el('span', 'tour__help-mark', '?'));

    root.appendChild(scrim);
    root.appendChild(ring);
    root.appendChild(leader);
    root.appendChild(pin);
    root.appendChild(panel);
    root.appendChild(help);
    document.body.appendChild(root);

    /* 事件 */
    closeBtn.addEventListener('click', function () { close(); });
    prev.addEventListener('click', function () {
      if (stepIndex === 0) close();
      else goto(stepIndex - 1);
    });
    next.addEventListener('click', function () {
      if (stepIndex >= steps.length - 1) close();
      else goto(stepIndex + 1);
    });
    help.addEventListener('click', function () { if (opened) goto(0); else open(0); });
    document.addEventListener('keydown', onKeydown);
    window.addEventListener('resize', onResize, { passive: true });
    window.addEventListener('orientationchange', onResize, { passive: true });
    window.addEventListener('scroll', onScroll, { passive: true });
    /* 打开时锁住页面滚动（卡片内部仍可滚动） */
    document.addEventListener('wheel', onScrollGate, { passive: false });
    document.addEventListener('touchmove', onScrollGate, { passive: false });

    els = {
      root: root, scrim: scrim, ring: ring, panel: panel, card: card,
      close: closeBtn, stepNum: stepNum, title: title, desc: desc,
      prev: prev, next: next, help: help, pin: pin, leader: leader,
      shades: { top: shades[0], right: shades[1], bottom: shades[2], left: shades[3] }
    };
    layoutHelp();
  }

  /* ------------------------------------------------------------ 目标与几何 */
  /* 目标解析：先按 selector 找，找不到（或不可见）再用 fallback（如 #hero → body）。
     注意不能用 '#hero, body' 这种选择器列表：querySelector 按文档顺序返回，
     body 是祖先、永远排在最前，fallback 就永远不生效。 */
  function resolveTarget(step) {
    if (!step) return null;
    if (step.selector) {
      var node = document.querySelector(step.selector);
      if (isUsable(node)) return node;
    }
    if (step.fallback) {
      var fb = document.querySelector(step.fallback);
      if (isUsable(fb)) return fb;
    }
    return null;
  }

  function currentTarget() {
    var step = steps[stepIndex];
    if (!step || step.highlight === false || !step.selector) return null;
    return resolveTarget(step);
  }

  function scrollIntoView(node) {
    if (!node || node === document.body || node === document.documentElement) return false;
    var r = node.getBoundingClientRect();
    var vh = window.innerHeight || document.documentElement.clientHeight;
    if (r.top >= 8 && r.bottom <= vh - 8) return false;
    /* html 上有 scroll-behavior:smooth，平滑滚动是异步的，锁滚动后布局会拿到
       滚动前的矩形。这里临时改成 auto，同步滚到位，滚动锁仍然生效。 */
    var prevBehavior = document.documentElement.style.scrollBehavior;
    document.documentElement.style.scrollBehavior = 'auto';
    try {
      node.scrollIntoView({ block: 'center', inline: 'center' });
    } catch (e) {
      try { node.scrollIntoView(); } catch (e2) { /* 忽略 */ }
    }
    document.documentElement.style.scrollBehavior = prevBehavior;
    return true;
  }

  function scrollForStep(step) {
    var moved = false;
    /* 顶栏是固定件：讲登录时先回到页首，别让上一步的内容留在背景里。 */
    if (step && step.scrollTop) {
      var prevBehavior = document.documentElement.style.scrollBehavior;
      document.documentElement.style.scrollBehavior = 'auto';
      window.scrollTo(0, 0);
      document.documentElement.style.scrollBehavior = prevBehavior;
      moved = true;
    }
    if (step && step.scrollTo) {
      var anchor = document.querySelector(step.scrollTo);
      if (anchor) moved = scrollIntoView(anchor) || moved;
    }
    var target = currentTarget();
    if (target) moved = scrollIntoView(target) || moved;
    return moved;
  }

  /* 高亮落位的延迟：滚动是同步的，但页面可能还有收尾动画，
     默认滚动后 460ms、不滚动 60ms；步骤可自带 delay 覆盖。 */
  function highlightDelay(step, moved) {
    if (step && typeof step.delay === 'number' && step.delay >= 0) return step.delay;
    return moved ? 460 : 60;
  }

  function layout() {
    if (!opened || !els.panel) return;
    var step = steps[stepIndex];
    var node = currentTarget();
    var rect = null;
    var noHighlight = false;

    if (node && step && step.highlight !== false) {
      rect = node.getBoundingClientRect();
      if (node === document.body || node === document.documentElement) noHighlight = true;
      if (rect.width >= (window.innerWidth || 0) - 2 && rect.height >= (window.innerHeight || 0) - 2) noHighlight = true;
      if (rect.width <= 0 || rect.height <= 0) noHighlight = true;
    }

    var vw = window.innerWidth || document.documentElement.clientWidth;
    var vh = window.innerHeight || document.documentElement.clientHeight;

    if (!noHighlight && rect) {
      var radius = borderRadiusOf(node);
      /* 目标可能超出视口（整屏区块）：先裁到视口内。 */
      var top = Math.max(0, rect.top);
      var left = Math.max(0, rect.left);
      var right = Math.min(vw, rect.right);
      var bottom = Math.min(vh, rect.bottom);
      shadeAround(top, left, right, bottom, vw, vh);
      setHidden(els.ring, false);
      els.ring.style.left = left + 'px';
      els.ring.style.top = top + 'px';
      els.ring.style.width = Math.max(0, right - left) + 'px';
      els.ring.style.height = Math.max(0, bottom - top) + 'px';
      els.ring.style.borderRadius = radius + 'px';
      placePin({ left: left, top: top, right: right, bottom: bottom });
    } else {
      els.shades.top.style.height = vh + 'px';
      els.shades.left.style.width = vw + 'px';
      els.shades.left.style.height = vh + 'px';
      els.shades.right.style.width = '0px';
      els.shades.bottom.style.height = '0px';
      setHidden(els.ring, true);
      setHidden(els.pin, true);
      setHidden(els.leader, true);
    }

    positionCard(rect && !noHighlight ? rect : null);
  }

  /* 四条带围出镂空：上、右、下、左。带内吃掉点击，带外点击直接落到目标。 */
  function shadeAround(top, left, right, bottom, vw, vh) {
    var bands = els.shades;
    if (!bands) return;
    bands.top.style.left = '0px';
    bands.top.style.top = '0px';
    bands.top.style.width = vw + 'px';
    bands.top.style.height = top + 'px';

    bands.bottom.style.left = '0px';
    bands.bottom.style.top = bottom + 'px';
    bands.bottom.style.width = vw + 'px';
    bands.bottom.style.height = Math.max(0, vh - bottom) + 'px';

    bands.left.style.left = '0px';
    bands.left.style.top = top + 'px';
    bands.left.style.width = left + 'px';
    bands.left.style.height = Math.max(0, bottom - top) + 'px';

    bands.right.style.left = right + 'px';
    bands.right.style.top = top + 'px';
    bands.right.style.width = Math.max(0, vw - right) + 'px';
    bands.right.style.height = Math.max(0, bottom - top) + 'px';
  }

  /* 脉冲标记贴在目标右上角：朱印小方块加一圈呼吸的描边。 */
  function placePin(rect) {
    var pin = els.pin;
    if (!pin) return;
    setHidden(pin, false);
    var size = 14;
    var vw = window.innerWidth || document.documentElement.clientWidth;
    var vh = window.innerHeight || document.documentElement.clientHeight;
    var left = Math.min(Math.max(rect.right - size / 2, 8), Math.max(8, vw - size - 8));
    var top = Math.min(Math.max(rect.top - size / 2, 8), Math.max(8, vh - size - 8));
    pin.style.left = left + 'px';
    pin.style.top = top + 'px';
  }

  /* 领线：说明卡与目标之间的引线加箭头，写清「说的是哪个按钮」。 */
  function drawLeader(rect) {
    var leader = els.leader;
    if (!leader) return;
    if (!rect) { setHidden(leader, true); return; }
    var panel = els.panel;
    if (!panel) { setHidden(leader, true); return; }
    var pr = panel.getBoundingClientRect();
    var vw = window.innerWidth || document.documentElement.clientWidth;
    var vh = window.innerHeight || document.documentElement.clientHeight;

    /* 起点取卡片靠近目标的一侧，终点取目标中心。 */
    var l = Math.max(0, rect.left);
    var t = Math.max(0, rect.top);
    var r = Math.min(vw, rect.right);
    var b = Math.min(vh, rect.bottom);
    var cx = (l + r) / 2;
    var cy = (t + b) / 2;
    var sx = pr.left + pr.width / 2;
    var sy = pr.bottom > cy ? pr.top : pr.bottom;
    if (pr.left > r) sx = pr.left;
    else if (pr.right < l) sx = pr.right;
    else sx = cx;

    var dx = cx - sx;
    var dy = cy - sy;
    var len = Math.sqrt(dx * dx + dy * dy);
    if (len < 26) { setHidden(leader, true); return; }

    var pad = 10;
    leader.setAttribute('viewBox', '0 0 ' + vw + ' ' + vh);
    leader.setAttribute('width', vw);
    leader.setAttribute('height', vh);
    leader.style.left = '0px';
    leader.style.top = '0px';
    setHidden(leader, false);

    var line = leader.querySelector('.tour__leader-line');
    var head = leader.querySelector('.tour__leader-head');
    /* 线段在离目标 pad 距离处收笔，箭头指向目标。 */
    var ux = dx / len;
    var uy = dy / len;
    var ex = cx - ux * pad;
    var ey = cy - uy * pad;
    line.setAttribute('d', 'M ' + sx + ' ' + sy + ' L ' + ex + ' ' + ey);
    var hx = ux * 7;
    var hy = uy * 7;
    head.setAttribute('d',
      'M ' + (ex - hx + uy * 4) + ' ' + (ey - hy - ux * 4) +
      ' L ' + ex + ' ' + ey +
      ' L ' + (ex - hx - uy * 4) + ' ' + (ey - hy + ux * 4));
  }

  function positionCard(rect) {
    var panel = els.panel;
    var card = els.card;
    var vw = window.innerWidth || document.documentElement.clientWidth;
    var vh = window.innerHeight || document.documentElement.clientHeight;
    var pad = 16;
    var mobile = vw < MOBILE_BP;

    panel.classList.toggle('is-bottom', mobile);
    if (mobile) {
      panel.style.width = '';
      panel.style.left = '';
      panel.style.top = '';
      /* 贴底时领线从卡片上沿指向目标。 */
      drawLeader(rect);
      return;
    }

    var width = clamp(340, 280, vw - pad * 2);
    panel.style.width = width + 'px';
    var ch = card.offsetHeight || 120;
    var left, top;

    if (rect) {
      left = rect.left + rect.width / 2 - width / 2;
      var below = rect.bottom + 14;
      var above = rect.top - ch - 14;
      if (below + ch <= vh - pad) top = below;
      else if (above >= pad) top = above;
      else top = clamp(rect.bottom + 14, pad, Math.max(pad, vh - ch - pad));
    } else {
      left = (vw - width) / 2;
      top = clamp((vh - ch) / 2, pad, Math.max(pad, vh - ch - pad));
    }
    left = clamp(left, pad, Math.max(pad, vw - width - pad));
    top = clamp(top, pad, Math.max(pad, vh - ch - pad));

    panel.style.left = left + 'px';
    panel.style.top = top + 'px';
    drawLeader(rect);
  }

  function layoutHelp() {
    var top = 12;
    var hud = document.getElementById('hud');
    if (hud) {
      var r = hud.getBoundingClientRect();
      if (r.height > 0) top = Math.round(r.bottom) + 10;
    }
    document.documentElement.style.setProperty('--tour-help-top', top + 'px');
  }

  function onResize() {
    layoutHelp();
    if (opened) scheduleLayout(120);
  }
  function onScroll() {
    layoutHelp();
    if (opened) scheduleLayout(140);
  }
  function onScrollGate(e) {
    if (!opened) return;
    if (els.card && e.target && els.card.contains(e.target)) return;
    e.preventDefault();
  }

  function scheduleLayout(delay) {
    if (layoutTimer) window.clearTimeout(layoutTimer);
    layoutTimer = window.setTimeout(function () {
      layoutTimer = 0;
      layout();
    }, delay);
  }

  /* ------------------------------------------------------------------ 滚动锁 */
  function lockScroll() {
    if (locked || !document.body) return;
    var sb = window.innerWidth - document.documentElement.clientWidth;
    if (sb > 0) {
      savedPadding = document.body.style.paddingRight;
      document.body.style.paddingRight = sb + 'px';
    }
    document.documentElement.classList.add('rm-guide-locked');
    locked = true;
  }
  function unlockScroll() {
    if (!locked) return;
    document.documentElement.classList.remove('rm-guide-locked');
    if (savedPadding !== '') document.body.style.paddingRight = savedPadding;
    else document.body.style.paddingRight = '';
    savedPadding = '';
    locked = false;
  }

  /* ------------------------------------------------------------------ 渲染 */
  function renderStep() {
    var step = steps[stepIndex];
    if (!step) return;
    els.stepNum.textContent = copy('tour.step', '', { current: stepIndex + 1, total: steps.length });
    els.title.textContent = copy(step.tk, step.title);
    els.desc.textContent = copy(step.dk, step.desc);
    els.card.setAttribute('data-step', step.id || '');
    var isFirst = stepIndex === 0;
    var isLast = stepIndex === steps.length - 1;
    els.prev.textContent = isFirst ? copy('tour.skip', '') : copy('tour.prev', '');
    els.next.textContent = isLast ? copy('tour.done', '') : copy('tour.next', '');
  }

  function focusPrimary() {
    if (!els.next) return;
    try { els.next.focus({ preventScroll: true }); } catch (e) { try { els.next.focus(); } catch (e2) { /* 忽略 */ } }
  }

  /* ------------------------------------------------------------------ 开关 */
  function open(index) {
    if (opened || !els.panel) return;
    allSteps = buildSteps();
    steps = [];
    missing = [];
    allSteps.forEach(function (s) {
      if (s.selector && !resolveTarget(s)) { missing.push(s.selector); return; }
      steps.push(s);
    });
    if (!steps.length) {
      steps.push({
        id: 'empty', highlight: false,
        title: copy('tour.empty.title', ''),
        desc: copy('tour.empty.desc', '')
      });
    }

    opened = true;
    lastFocus = document.activeElement;
    stepIndex = clamp(index || 0, 0, steps.length - 1);
    renderStep();

    /* 先锁滚动，再把目标滚进视口，等滚动稳定后落高亮 */
    lockScroll();
    var moved = scrollForStep(steps[stepIndex]);
    if (layoutTimer) { window.clearTimeout(layoutTimer); layoutTimer = 0; }
    scheduleLayout(highlightDelay(steps[stepIndex], moved));

    els.root.classList.add('is-open');
    document.documentElement.classList.add('rm-guide-open');
    /* 等一帧让卡片尺寸稳定，再淡入并定位 */
    window.requestAnimationFrame(function () {
      layout();
      els.panel.classList.add('is-in');
      focusPrimary();
    });
  }

  function goto(i) {
    if (!opened || !steps.length) return;
    stepIndex = clamp(i, 0, steps.length - 1);
    renderStep();
    var moved = scrollForStep(steps[stepIndex]);
    scheduleLayout(highlightDelay(steps[stepIndex], moved));
    window.requestAnimationFrame(function () {
      layout();
      focusPrimary();
    });
  }

  function close() {
    if (!opened) return;
    opened = false;
    if (layoutTimer) { window.clearTimeout(layoutTimer); layoutTimer = 0; }
    els.root.classList.remove('is-open');
    els.panel.classList.remove('is-in');
    setHidden(els.ring, true);
    setHidden(els.pin, true);
    setHidden(els.leader, true);
    document.documentElement.classList.remove('rm-guide-open');
    unlockScroll();
    storeSet(DONE_KEY, VERSION);

    var back = lastFocus;
    lastFocus = null;
    if (back && typeof back.focus === 'function' && document.documentElement.contains(back)) {
      try { back.focus({ preventScroll: true }); } catch (e) { try { back.focus(); } catch (e2) { /* 忽略 */ } }
    } else if (els.help) {
      try { els.help.focus({ preventScroll: true }); } catch (e) { /* 忽略 */ }
    }
  }

  /* ------------------------------------------------------------------ 键盘 */
  function focusables() {
    if (!els.card) return [];
    return Array.prototype.slice.call(
      els.card.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')
    ).filter(function (n) { return n.offsetParent !== null || n === document.activeElement; });
  }

  function onKeydown(e) {
    if (!opened) return;
    if (e.key === 'Escape' || e.key === 'Esc') {
      e.preventDefault();
      close();
      return;
    }
    var t = e.target;
    var typing = t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
    if (typing) return;
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      if (stepIndex === 0) close(); else goto(stepIndex - 1);
      return;
    }
    if (e.key === 'ArrowRight') {
      e.preventDefault();
      if (stepIndex >= steps.length - 1) close(); else goto(stepIndex + 1);
      return;
    }
    if (e.key === 'Tab') {
      var f = focusables();
      if (!f.length) return;
      var first = f[0];
      var last = f[f.length - 1];
      if (e.shiftKey && (document.activeElement === first || !els.card.contains(document.activeElement))) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (document.activeElement === last || !els.card.contains(document.activeElement))) {
        e.preventDefault();
        first.focus();
      }
    }
  }

  /* ------------------------------------------------------------------ 启动 */
  function start() {
    ensureCss('css/page-tour.css');
    if (!document.body) return;
    build();
    setHidden(els.help, false);

    var key = pageKey();
    if (key === '404') return;

    /* 已经看过（版本号一致）：只留「?」 */
    if (storeGet(DONE_KEY) === VERSION) return;

    /* 只在首页自动开始 */
    if (key !== 'index') return;

    var delay = reduceMotion() ? 200 : 600;
    window.setTimeout(function () {
      if (opened) return;
      var feedReady = !!document.querySelector('#feedTabs') || !!document.querySelector('#feed');
      if (feedReady) { open(0); return; }
      /* 信息流可能还在异步渲染：等 rm:feed:ready，最多等一会儿再开 */
      var settled = false;
      var onReady = function () {
        if (settled) return;
        settled = true;
        document.removeEventListener('rm:feed:ready', onReady);
        open(0);
      };
      document.addEventListener('rm:feed:ready', onReady);
      window.setTimeout(function () {
        if (settled) return;
        settled = true;
        document.removeEventListener('rm:feed:ready', onReady);
        open(0);
      }, 1600);
    }, delay);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start, { once: true });
  } else {
    start();
  }

  /* 给自动化测试 / 排障用（只读，界面不显示这些） */
  window.RM = window.RM || {};
  window.RM.tour = {
    version: VERSION,
    doneKey: DONE_KEY,
    state: function () {
      return {
        opened: opened,
        step: stepIndex,
        total: steps.length,
        done: storeGet(DONE_KEY) === VERSION,
        helpVisible: !!(els.help && !els.help.hidden),
        missing: missing.slice()
      };
    },
    open: function () { open(0); },
    close: function () { close(); },
    next: function () {
      if (!opened) return;
      if (stepIndex >= steps.length - 1) close(); else goto(stepIndex + 1);
    },
    prev: function () {
      if (!opened) return;
      if (stepIndex === 0) close(); else goto(stepIndex - 1);
    },
    reset: function () {
      try { window.localStorage.removeItem(DONE_KEY); } catch (e) { /* 忽略 */ }
    }
  };
})();
