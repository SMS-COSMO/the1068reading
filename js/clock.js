/* ==========================================================================
 * clock.js —— 阅读时钟（需求 10：增设阅读时钟功能）
 *
 * 右下角一枚纸面小钟（46px，和音乐悬浮球错开），点开是一张纸面板：
 *   - 当前时间（大字，24 小时制 + 秒 + 今天几号周几）；
 *   - 阅读计时：开始 / 暂停 / 继续 / 结束，可选「自由 / 25 / 45 / 60 分钟」番茄；
 *   - 今天累计 · 累计总时长 · 记过几次；
 *   - 最近 7 天的小柱状图（纯 CSS，宽度用百分比，无第三方库）。
 *
 * 数据（零后端，全部本机）：
 *   localStorage['rm-reading-time'] = {
 *     days:   { 'YYYY-MM-DD': 秒 },   // 按天累计
 *     total:  秒,                      // 累计总时长
 *     sessions: n                      // 记过几次（点一次「开始」算一次）
 *   }
 *   localStorage['rm-footprint-v1'] = { galaxies: [星系 id…], late: 0|1 }
 *     —— 顺带记「逛过哪几个星系 / 有没有夜读」，只给第七章阅读报告算勋章用。
 *
 * 计时口径（很关键，别改错）：
 *   - 用时间戳差值累计，不靠「每秒 +1」的计数器，页面卡一下也不会少算；
 *   - 页面隐藏（visibilitychange → hidden）时**自动暂停并立刻结算**，
 *     回到前台**不会**自己接着走（否则切出去刷手机的时间会被算成阅读）；
 *   - 关页面 / 切后台 / 暂停 / 结束 都会把已读秒数写进 storage；
 *   - 只有面板打开、计时进行中才有 1s 的刷新定时器（只为更新数字），
 *     面板一关就停，不做任何 JS 动画。
 *
 * 位置：只在「最外层」跑一次（和 js/music.js 同一条约定），
 * 底边用 --rm-dock-off（音乐条顶部离视口底边的高度，本文件实测写入），
 * 所以问书页把音乐条收成右下角 52px 悬浮小球时，小钟会自动让到小球上方。
 *
 * 自注入：DOM 全由本脚本创建；页面没引 css/page-clock.css 时自己补一个 <link>。
 * ========================================================================== */
(function () {
  'use strict';

  if (window.top !== window.self) return;   /* 外壳的 iframe 里不再来一份 */

  var KEY = 'rm-reading-time';
  var FOOT_KEY = 'rm-footprint-v1';
  var CSS_HREF = 'css/page-clock.css';

  var MODES = [
    { id: 'free', label: '自由', min: 0 },
    { id: 'p25', label: '25 分钟', min: 25 },
    { id: 'p45', label: '45 分钟', min: 45 },
    { id: 'p60', label: '60 分钟', min: 60 }
  ];

  var root = null, btn = null, panel = null, closeBtn = null;
  var nowEl = null, dateEl = null, sessionEl = null, stateEl = null;
  var modeWrap = null, startBtn = null, endBtn = null;
  var todayEl = null, totalEl = null, timesEl = null;
  var chartEl = null, hintEl = null, goalEl = null;

  var open = false;
  var ticker = 0;
  var flusher = 0;
  var mode = 'free';
  var run = { active: false, since: 0, ms: 0, goalMs: 0 };
  var autoPaused = false;

  /* ------------------------------------------------------------------ 工具 */
  function pad2(n) { return n < 10 ? '0' + n : String(n); }
  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  function reduceMotion() {
    return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  }
  function toast(text, kind) {
    var ui = window.RM && window.RM.ui;
    if (ui && typeof ui.toast === 'function') { ui.toast(text, kind || 'info'); return; }
    /* 没有 toast 组件（例如 404 页）就写在面板里 */
    if (hintEl) hintEl.textContent = text;
  }
  function ensureCss(href) {
    var file = href.split('/').pop();
    var links = document.querySelectorAll('link[rel="stylesheet"]');
    for (var i = 0; i < links.length; i++) {
      var got = (links[i].getAttribute('href') || '').split('?')[0].split('/').pop();
      if (got === file) return;
    }
    var l = document.createElement('link');
    l.rel = 'stylesheet';
    l.href = href;
    (document.head || document.documentElement).appendChild(l);
  }

  /* ---------------------------------------------------------------- 存储 */
  function blank() { return { days: {}, total: 0, sessions: 0 }; }

  function readTime() {
    var data = blank();
    var raw = null;
    try { raw = window.localStorage.getItem(KEY); } catch (e) { return data; }
    if (!raw) return data;
    var parsed = null;
    try { parsed = JSON.parse(raw); } catch (e) { return data; }
    if (!parsed || typeof parsed !== 'object') return data;
    var days = parsed.days && typeof parsed.days === 'object' ? parsed.days : {};
    Object.keys(days).forEach(function (k) {
      var v = Math.max(0, Math.round(Number(days[k]) || 0));
      if (/^\d{4}-\d{2}-\d{2}$/.test(k) && v > 0) data.days[k] = v;
    });
    data.total = Math.max(0, Math.round(Number(parsed.total) || 0));
    data.sessions = Math.max(0, Math.floor(Number(parsed.sessions) || 0));
    return data;
  }

  function writeTime(data) {
    try { window.localStorage.setItem(KEY, JSON.stringify(data)); } catch (e) { /* 隐私模式：忽略 */ }
  }

  function readFoot() {
    var data = { galaxies: [], late: 0 };
    var raw = null;
    try { raw = window.localStorage.getItem(FOOT_KEY); } catch (e) { return data; }
    if (!raw) return data;
    var parsed = null;
    try { parsed = JSON.parse(raw); } catch (e) { return data; }
    if (!parsed || typeof parsed !== 'object') return data;
    if (Array.isArray(parsed.galaxies)) {
      data.galaxies = parsed.galaxies.filter(function (x) { return typeof x === 'string' && x; }).slice(0, 20);
    }
    data.late = parsed.late ? 1 : 0;
    return data;
  }

  function writeFoot(data) {
    try { window.localStorage.setItem(FOOT_KEY, JSON.stringify(data)); } catch (e) { /* 忽略 */ }
  }

  function todayKey(d) {
    var t = d || new Date();
    return t.getFullYear() + '-' + pad2(t.getMonth() + 1) + '-' + pad2(t.getDate());
  }

  /* 把秒数记到「今天」和「累计」上 */
  function addSeconds(sec) {
    var n = Math.round(sec);
    if (!(n > 0)) return;
    var data = readTime();
    var k = todayKey();
    data.days[k] = (data.days[k] || 0) + n;
    data.total = (data.total || 0) + n;
    writeTime(data);
    var h = new Date().getHours();
    if (h >= 22 || h < 5) {
      var f = readFoot();
      if (!f.late) { f.late = 1; writeFoot(f); }
    }
  }

  /* -------------------------------------------------------------- 计时引擎 */
  function flush() {
    if (!run.active) return 0;
    var now = Date.now();
    var ms = now - run.since;
    run.since = now;
    if (ms <= 0) return 0;
    run.ms += ms;
    addSeconds(ms / 1000);
    return ms;
  }

  function startSession() {
    if (run.active) return;
    autoPaused = false;
    var data = readTime();
    data.sessions = (data.sessions || 0) + 1;
    writeTime(data);
    run.active = true;
    run.since = Date.now();
    run.ms = 0;
    run.goalMs = goalMinutes() * 60000;
    setHint('');
    syncButtons();
    startTicker();
    startFlusher();
  }

  function pauseSession(silent) {
    if (!run.active) return;
    flush();
    if (!silent) autoPaused = false;
    run.active = false;
    stopTicker();
    stopFlusher();
    syncButtons();
    if (!silent) setHint('已暂停，点「继续」接着记');
  }

  function resumeSession() {
    if (run.active) return;
    autoPaused = false;
    run.active = true;
    run.since = Date.now();
    setHint('');
    syncButtons();
    startTicker();
    startFlusher();
  }

  function endSession() {
    if (run.active) flush();
    run.active = false;
    stopTicker();
    stopFlusher();
    var sec = Math.round(run.ms / 1000);
    var mins = Math.floor(sec / 60);
    run.ms = 0;
    run.goalMs = 0;
    setHint(sec <= 0
      ? '这一段还没开始，点「开始阅读」试试'
      : mins > 0
        ? '这一段记下了：' + mins + ' 分钟' + (sec % 60 ? ' ' + (sec % 60) + ' 秒' : '')
        : '记下了 ' + sec + ' 秒（满 1 分钟就是一次完整阅读）');
    syncButtons();
    renderSession();   /* 秒数要立刻归零，不能停在刚才那一段 */
    renderStats();
  }

  function goalMinutes() {
    for (var i = 0; i < MODES.length; i++) if (MODES[i].id === mode) return MODES[i].min;
    return 0;
  }

  function elapsedMs() {
    return run.ms + (run.active ? Date.now() - run.since : 0);
  }

  function checkGoal() {
    if (!run.goalMs || !run.active) return;
    if (elapsedMs() < run.goalMs) return;
    pauseSession(true);
    var mins = Math.round(run.goalMs / 60000);
    setHint('这一轮 ' + mins + ' 分钟到了 · 可以歇一会儿，也可以接着记');
    toast('这一轮 ' + mins + ' 分钟读完了');
    renderAll();
  }

  function startTicker() {
    stopTicker();
    if (!open) return;          /* 面板没开就不需要刷新数字 */
    ticker = window.setInterval(tick, 1000);
  }
  function stopTicker() {
    if (ticker) { window.clearInterval(ticker); ticker = 0; }
  }

  /* 计时中的「结算心跳」：每 15 秒把已经读过的秒数写进 storage。
   * 这样即使面板关着、用户直接刷新或浏览器被杀，最多只丢 15 秒；
   * 不是动画，也不影响读数（flush 只把 since 推到当下，run.ms 连续）。 */
  function startFlusher() {
    stopFlusher();
    flusher = window.setInterval(function () {
      if (!run.active) return;
      flush();
      if (open) renderStats();
    }, 15000);
  }
  function stopFlusher() {
    if (flusher) { window.clearInterval(flusher); flusher = 0; }
  }
  function tick() {
    renderNow();
    renderSession();
    if (run.active) checkGoal();
  }

  /* ---------------------------------------------------------------- 渲染 */
  function renderNow() {
    var d = new Date();
    if (nowEl) nowEl.textContent = pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds());
    if (dateEl) {
      var week = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][d.getDay()];
      dateEl.textContent = (d.getMonth() + 1) + ' 月 ' + d.getDate() + ' 日 · ' + week;
    }
  }

  function fmtClock(ms) {
    var s = Math.max(0, Math.floor(ms / 1000));
    var m = Math.floor(s / 60);
    var h = Math.floor(m / 60);
    s = s % 60;
    m = m % 60;
    return h > 0 ? h + ':' + pad2(m) + ':' + pad2(s) : pad2(m) + ':' + pad2(s);
  }

  function renderSession() {
    if (!sessionEl) return;
    sessionEl.textContent = fmtClock(elapsedMs());
    var label = '未开始';
    if (run.active) {
      label = mode === 'free' ? '正在记' : '正在记 · 还剩 ' + fmtClock(Math.max(0, run.goalMs - elapsedMs()));
    } else if (autoPaused) {
      label = '已自动暂停（切走了）';
    } else if (run.ms > 0) {
      label = '暂停中';
    }
    if (stateEl) stateEl.textContent = label;
    if (goalEl) {
      if (!run.goalMs) goalEl.textContent = '';
      else goalEl.textContent = '目标 ' + Math.round(run.goalMs / 60000) + ' 分钟';
    }
  }

  function syncButtons() {
    if (startBtn) {
      startBtn.textContent = run.active ? '暂停' : (run.ms > 0 ? '继续' : '开始阅读');
      startBtn.setAttribute('aria-pressed', run.active ? 'true' : 'false');
    }
    if (endBtn) {
      endBtn.disabled = !(run.ms > 0 || run.active);
    }
    if (btn) btn.classList.toggle('is-running', !!run.active);
    if (root) root.classList.toggle('is-running', !!run.active);
  }

  function minutesText(sec) {
    var n = Math.round(Number(sec) || 0);
    if (n <= 0) return '还没有';
    if (n < 60) return n + ' 秒';
    var m = Math.round(n / 60);
    if (m < 1) return '不到 1 分钟';
    if (m < 60) return m + ' 分钟';
    var h = Math.floor(m / 60);
    var rest = m % 60;
    return h + ' 小时' + (rest ? ' ' + rest + ' 分钟' : '');
  }

  function renderStats() {
    var data = readTime();
    var today = data.days[todayKey()] || 0;
    if (todayEl) todayEl.textContent = minutesText(today);
    if (totalEl) totalEl.textContent = minutesText(data.total);
    if (timesEl) timesEl.textContent = data.sessions ? data.sessions + ' 次' : '还没记过';
    renderChart(data);
  }

  /* 最近 7 天柱状图（纯 CSS：高度百分比 + transition） */
  function renderChart(data) {
    if (!chartEl) return;
    var days = [];
    var max = 1;
    var i, d, key;
    for (i = 6; i >= 0; i--) {
      d = new Date();
      d.setHours(12, 0, 0, 0);
      d.setDate(d.getDate() - i);
      key = todayKey(d);
      var sec = data.days[key] || 0;
      days.push({ key: key, sec: sec, label: i === 0 ? '今天' : ['日', '一', '二', '三', '四', '五', '六'][d.getDay()], today: i === 0 });
      if (sec > max) max = sec;
    }
    chartEl.textContent = '';
    days.forEach(function (item) {
      var col = el('div', 'rm-clock__col' + (item.today ? ' is-today' : ''));
      var barWrap = el('div', 'rm-clock__bar-wrap');
      var bar = el('div', 'rm-clock__bar');
      var pct = item.sec > 0 ? Math.max(6, Math.round((item.sec / max) * 100)) : 0;
      bar.style.height = pct + '%';
      bar.setAttribute('title', item.key + ' · ' + Math.round(item.sec / 60) + ' 分钟');
      barWrap.appendChild(bar);
      col.appendChild(barWrap);
      col.appendChild(el('span', 'rm-clock__col-label', item.label));
      chartEl.appendChild(col);
    });
    chartEl.setAttribute('aria-label', days.map(function (x) {
      return x.label + ' ' + Math.round(x.sec / 60) + ' 分钟';
    }).join('，'));
  }

  function renderAll() {
    renderNow();
    renderSession();
    renderStats();
    syncButtons();
  }

  function setHint(text) {
    if (hintEl) hintEl.textContent = text || '';
  }

  /* ------------------------------------------------------- 音乐条让位 */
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

  /* ---------------------------------------------------------------- DOM */
  function buildDom() {
    root = el('div', 'rm-clock rm-shell-ui');
    root.setAttribute('data-rm-clock', '');

    btn = el('button', 'rm-clock__btn');
    btn.type = 'button';
    btn.setAttribute('aria-expanded', 'false');
    btn.setAttribute('aria-controls', 'rmClockPanel');
    btn.setAttribute('aria-label', '阅读时钟：当前时间和阅读计时');
    btn.appendChild(clockFace());
    btn.appendChild(el('span', 'rm-clock__pulse', ''));
    root.appendChild(btn);

    panel = el('div', 'rm-clock__panel');
    panel.id = 'rmClockPanel';
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', '阅读时钟');
    panel.hidden = true;

    var head = el('div', 'rm-clock__head');
    head.appendChild(el('p', 'rm-clock__cap', '阅读时钟 · READING CLOCK'));
    closeBtn = el('button', 'rm-clock__close');
    closeBtn.type = 'button';
    closeBtn.setAttribute('aria-label', '关闭阅读时钟');
    closeBtn.appendChild(el('span', 'rm-clock__x', '×'));
    head.appendChild(closeBtn);
    panel.appendChild(head);

    var nowWrap = el('div', 'rm-clock__now-wrap');
    nowEl = el('p', 'rm-clock__now', '--:--:--');
    nowEl.setAttribute('aria-live', 'off');
    dateEl = el('p', 'rm-clock__date', '');
    nowWrap.appendChild(nowEl);
    nowWrap.appendChild(dateEl);
    panel.appendChild(nowWrap);

    var timer = el('div', 'rm-clock__timer');
    var timerTop = el('div', 'rm-clock__timer-top');
    sessionEl = el('p', 'rm-clock__session', '00:00');
    sessionEl.setAttribute('aria-live', 'off');
    var timerMeta = el('div', 'rm-clock__timer-meta');
    stateEl = el('p', 'rm-clock__state', '未开始');
    goalEl = el('p', 'rm-clock__goal', '');
    timerMeta.appendChild(stateEl);
    timerMeta.appendChild(goalEl);
    timerTop.appendChild(sessionEl);
    timerTop.appendChild(timerMeta);
    timer.appendChild(timerTop);

    modeWrap = el('div', 'rm-clock__modes');
    modeWrap.setAttribute('role', 'group');
    modeWrap.setAttribute('aria-label', '计时目标');
    MODES.forEach(function (m) {
      var b = el('button', 'rm-clock__mode' + (m.id === mode ? ' is-on' : ''), m.label);
      b.type = 'button';
      b.setAttribute('data-mode', m.id);
      b.setAttribute('aria-pressed', m.id === mode ? 'true' : 'false');
      b.addEventListener('click', function () { setMode(m.id); });
      modeWrap.appendChild(b);
    });
    timer.appendChild(modeWrap);

    var acts = el('div', 'rm-clock__acts');
    startBtn = el('button', 'rm-clock__start', '开始阅读');
    startBtn.type = 'button';
    startBtn.addEventListener('click', function () {
      if (run.active) pauseSession(false);
      else if (run.ms > 0) resumeSession();
      else startSession();
      renderSession();
      renderStats();
    });
    endBtn = el('button', 'rm-clock__end', '结束');
    endBtn.type = 'button';
    endBtn.disabled = true;
    endBtn.addEventListener('click', function () { endSession(); });
    acts.appendChild(startBtn);
    acts.appendChild(endBtn);
    timer.appendChild(acts);
    panel.appendChild(timer);

    var stats = el('dl', 'rm-clock__stats');
    todayEl = el('dd', 'rm-clock__stat-v', '—');
    totalEl = el('dd', 'rm-clock__stat-v', '—');
    timesEl = el('dd', 'rm-clock__stat-v', '—');
    stats.appendChild(statCard('今天读了', todayEl));
    stats.appendChild(statCard('累计', totalEl));
    stats.appendChild(statCard('记过', timesEl));
    panel.appendChild(stats);

    var chartBox = el('div', 'rm-clock__chart-box');
    chartBox.appendChild(el('p', 'rm-clock__chart-cap', '最近 7 天'));
    chartEl = el('div', 'rm-clock__chart');
    chartEl.setAttribute('role', 'img');
    chartBox.appendChild(chartEl);
    panel.appendChild(chartBox);

    hintEl = el('p', 'rm-clock__hint', '');
    hintEl.setAttribute('role', 'status');
    panel.appendChild(hintEl);

    var foot = el('p', 'rm-clock__foot', '离开这一页会自动暂停；记录只存在这台设备上。');
    panel.appendChild(foot);

    root.appendChild(panel);
    document.body.appendChild(root);

    btn.addEventListener('click', function () { open ? closePanel(true) : openPanel(); });
    closeBtn.addEventListener('click', function () { closePanel(true); });
    panel.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' || e.key === 'Esc') { e.preventDefault(); closePanel(true); }
    });
    document.addEventListener('click', function (e) {
      if (!open) return;
      if (root.contains(e.target)) return;
      closePanel(false);
    });
    document.addEventListener('keydown', function (e) {
      if (!open) return;
      if (e.key === 'Escape' || e.key === 'Esc') { e.preventDefault(); closePanel(true); }
    });

    window.addEventListener('resize', measureDock, { passive: true });
    window.addEventListener('orientationchange', measureDock, { passive: true });
    if (window.visualViewport) window.visualViewport.addEventListener('resize', measureDock, { passive: true });
    try {
      if (window.MutationObserver) {
        new MutationObserver(measureDock).observe(document.body, { attributes: true, attributeFilter: ['class'] });
      }
    } catch (e) { /* 忽略 */ }
  }

  function statCard(label, valueEl) {
    var wrap = el('div', 'rm-clock__stat');
    wrap.appendChild(el('dt', 'rm-clock__stat-k', label));
    wrap.appendChild(valueEl);
    return wrap;
  }

  /* 小钟图标：纸面 + 墨线指针，纯 SVG（不是外链图片） */
  function clockFace() {
    var NS = 'http://www.w3.org/2000/svg';
    var svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.5');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('aria-hidden', 'true');
    var c = document.createElementNS(NS, 'circle');
    c.setAttribute('cx', '12'); c.setAttribute('cy', '12'); c.setAttribute('r', '8.2');
    svg.appendChild(c);
    var h = document.createElementNS(NS, 'path');
    h.setAttribute('d', 'M12 7.6V12l3.1 2');
    svg.appendChild(h);
    var dot = document.createElementNS(NS, 'circle');
    dot.setAttribute('cx', '12'); dot.setAttribute('cy', '4.4'); dot.setAttribute('r', '0.9');
    dot.setAttribute('fill', 'currentColor');
    dot.setAttribute('stroke', 'none');
    svg.appendChild(dot);
    return svg;
  }

  function setMode(id) {
    if (run.active) {
      /* 正在计时就先停下再换目标，避免一半按旧目标、一半按新目标 */
      pauseSession(true);
    }
    mode = id;
    run.goalMs = id === 'free' ? 0 : goalMinutes() * 60000;
    if (modeWrap) {
      Array.prototype.forEach.call(modeWrap.children, function (b) {
        var on = b.getAttribute('data-mode') === id;
        b.classList.toggle('is-on', on);
        b.setAttribute('aria-pressed', on ? 'true' : 'false');
      });
    }
    setHint(id === 'free' ? '自由计时：想读多久读多久' : goalMinutes() + ' 分钟后提醒你歇一会儿');
    renderSession();
  }

  function openPanel() {
    if (!panel) return;
    measureDock();
    open = true;
    panel.hidden = false;
    root.classList.add('is-open');
    btn.setAttribute('aria-expanded', 'true');
    renderAll();
    startTicker();
    try { closeBtn.focus({ preventScroll: true }); } catch (e) { /* 忽略 */ }
  }

  function closePanel(back) {
    if (!panel) return;
    open = false;
    stopTicker();
    panel.hidden = true;
    root.classList.remove('is-open');
    btn.setAttribute('aria-expanded', 'false');
    if (back) {
      try { btn.focus({ preventScroll: true }); } catch (e) { /* 忽略 */ }
    }
  }

  /* -------------------------------------------------- 站内足迹（给报告用） */
  function markGalaxy(id) {
    if (!id || id === 'all') return;
    var f = readFoot();
    if (f.galaxies.indexOf(id) >= 0) return;
    f.galaxies.push(id);
    if (f.galaxies.length > 12) f.galaxies = f.galaxies.slice(-12);
    writeFoot(f);
  }

  function galleryFromUrl(search) {
    if (!search) return;
    var m = /[?&]g=([a-z0-9_-]+)/i.exec(search);
    if (m) markGalaxy(m[1]);
  }

  function hookGalaxyClicks() {
    var frame = document.querySelector('iframe.rm-shell-frame');
    if (frame) {
      /* 外壳模式：星系筛选发生在 iframe 里的星图页，只能从顶层偷听（同源） */
      var hooked = null;
      var hook = function () {
        var doc = null;
        try { doc = frame.contentDocument; } catch (e) { doc = null; }
        if (!doc || doc === hooked) return;
        hooked = doc;
        try { galleryFromUrl(frame.contentWindow.location.search); } catch (e) { /* 忽略 */ }
        doc.addEventListener('click', function (e) {
          var t = e.target;
          if (!t || !t.closest) return;
          var chip = t.closest('[data-galaxy]');
          if (chip) markGalaxy(chip.getAttribute('data-galaxy'));
        }, true);
      };
      frame.addEventListener('load', hook);
      hook();
      return;
    }
    /* 没有外壳：监听本页 */
    galleryFromUrl(location.search);
    document.addEventListener('click', function (e) {
      var t = e.target;
      if (!t || !t.closest) return;
      var chip = t.closest('[data-galaxy]');
      if (chip) markGalaxy(chip.getAttribute('data-galaxy'));
    }, true);
  }

  /* ---------------------------------------------------------------- 生命周期 */
  function onVisibility() {
    if (document.hidden) {
      if (run.active) {
        pauseSession(true);
        autoPaused = true;
        syncButtons();
        renderSession();
      }
      stopTicker();
      stopFlusher();
    } else {
      /* 回到前台：不自动续上（避免把切出去的时间算成阅读） */
      if (open) { renderAll(); startTicker(); }
      else renderAll();
      measureDock();
    }
  }

  function start() {
    ensureCss(CSS_HREF);
    buildDom();
    measureDock();
    renderAll();
    hookGalaxyClicks();
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', function () { flush(); stopTicker(); stopFlusher(); });
    window.addEventListener('beforeunload', function () { flush(); stopFlusher(); });
    /* 上次如果计到一半就关了页面，这时的 sessionMs 是 0，不需要恢复 */
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start, { once: true });
  } else {
    start();
  }

  /* 给自动化测试 / 排障用 */
  window.RM = window.RM || {};
  window.RM.clock = {
    KEY: KEY,
    FOOT_KEY: FOOT_KEY,
    open: function () { openPanel(); },
    close: function () { closePanel(false); },
    setMode: setMode,
    start: function () { startSession(); },
    pause: function () { pauseSession(false); },
    end: function () { endSession(); },
    read: readTime,
    state: function () {
      return {
        open: open,
        active: run.active,
        sessionMs: Math.round(elapsedMs()),
        mode: mode,
        goalMs: run.goalMs,
        autoPaused: autoPaused,
        today: readTime().days[todayKey()] || 0,
        total: readTime().total,
        sessions: readTime().sessions,
        dockOffset: window.getComputedStyle(document.documentElement).getPropertyValue('--rm-dock-off').trim(),
      };
    },
  };
})();
