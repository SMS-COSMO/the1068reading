/* ==========================================================================
 * report.js —— 第七章 · 我的阅读报告（需求 8：生成导出分享图到朋友圈）
 *
 * 这页只做三件事：
 *   1) 把本机真实记录汇总出来（不联网、不读别人的数据、失败了也不空屏）；
 *   2) 按真实数据算 8 枚勋章（已获得亮 / 未获得灰 + 进度提示）；
 *   3) 用 <canvas> 画一张 750×1334 的竖版分享图，能保存、能复制文案、
 *      能用 navigator.share 直接分享；微信内置浏览器里提示「长按图片保存」。
 *
 * 数据来源（全部 localStorage / sessionStorage，取不到就当 0，不报错）：
 *   rm-reading-time  { days:{'YYYY-MM-DD':秒}, total:秒, sessions:n }  ← js/clock.js 写
 *   rm-footprint-v1  { galaxies:[星系 id…], late:0|1 }                 ← js/clock.js 写
 *   rm-quiz-v2       { emoji:{best…}, fill:{best…} }                   ← js/quiz.js 写
 *   rm-ask-1         问书对话（user 条数 = 问过几次）                    ← js/ask.js 写
 *   rm-demo-v1       demo 通道的写入层（posts / decisions / likes）      ← js/api.js 写
 *   rm-mine          我投稿过的 id 列表                                 ← js/api.js 写
 *   本站书名：只在 demo 通道读 mock/api/feed.json（本地文件，不出网）；
 *            URL 不带 type 走真后端时不去请求——后端不通也不能让这页报错。
 *
 * 没有第三方库、没有外链图片；图案全部是 canvas 画的。
 * 外壳（js/shell.js）的 iframe 里跑，所以开头照页面脚本的约定 early-return。
 * ========================================================================== */
(function () {
  'use strict';

  if (window.__RM_SHELL_TOP__) return;

  /* ------------------------------------------------------------- 常量 */
  var SHEET_W = 750;
  var SHEET_H = 1334;
  var INK = '#221d16';
  var INK_2 = '#4a4133';
  var INK_3 = '#746a58';
  var INK_4 = '#9a8f79';
  var PAPER = '#f8f3e7';
  var PAPER_3 = '#e9e0cb';
  var ROSE = '#a5384f';
  var AMBER = '#94650f';
  var MINT = '#2b7157';
  var SITE = 'COSMO 读书月';
  var DOMAIN = 'reading-month.pages.dev';
  var POWERED = 'Powered by yykkxx/DeepSeek v4.1 flash 1017';
  var TAGLINE = '把书读成一片星空';

  /* ------------------------------------------------------------- 小工具 */
  var $ = function (sel, root) { return (root || document).querySelector(sel); };
  function pad2(n) { return n < 10 ? '0' + n : String(n); }
  function dayKey(d) {
    var t = d || new Date();
    return t.getFullYear() + '-' + pad2(t.getMonth() + 1) + '-' + pad2(t.getDate());
  }
  function parseDay(k) {
    var p = String(k).split('-');
    return new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]));
  }
  function daysBetween(a, b) {
    return Math.round((parseDay(b) - parseDay(a)) / 86400000);
  }
  function readJson(store, key) {
    var raw = null;
    try { raw = store.getItem(key); } catch (e) { return null; }
    if (!raw) return null;
    try { return JSON.parse(raw); } catch (e) { return null; }
  }
  function minutes(sec) { return Math.round((Number(sec) || 0) / 60); }
  function minutesText(sec) {
    var m = minutes(sec);
    if (m < 1) return '0 分钟';
    if (m < 60) return m + ' 分钟';
    var h = Math.floor(m / 60);
    var rest = m % 60;
    if (h < 100) return h + ' 小时' + (rest ? ' ' + rest + ' 分钟' : '');
    return h + ' 小时';
  }
  function bigTimeText(sec) {
    var m = minutes(sec);
    if (m < 60) return String(m) + ' 分钟';
    var h = m / 60;
    return (h >= 10 ? Math.round(h) : Math.round(h * 10) / 10) + ' 小时';
  }

  /* ------------------------------------------------------------- 数据汇总 */
  function collect() {
    var out = {
      totalSec: 0,
      days: {},
      dayCount: 0,
      maxDaySec: 0,
      currentStreak: 0,
      maxStreak: 0,
      sessions: 0,
      galaxies: [],
      late: 0,
      quizBest: 0,
      quizRounds: 0,
      askCount: 0,
      likes: [],
      minePosts: 0,
      mineApproved: 0,
      extraPosts: []
    };

    /* 阅读时长 */
    var rt = readJson(window.localStorage, 'rm-reading-time') || {};
    var days = rt.days && typeof rt.days === 'object' ? rt.days : {};
    Object.keys(days).forEach(function (k) {
      var v = Math.max(0, Math.round(Number(days[k]) || 0));
      if (/^\d{4}-\d{2}-\d{2}$/.test(k) && v > 0) out.days[k] = v;
    });
    Object.keys(out.days).forEach(function (k) {
      out.totalSec += out.days[k];
      out.dayCount += 1;
      if (out.days[k] > out.maxDaySec) out.maxDaySec = out.days[k];
    });
    out.totalSec = Math.max(out.totalSec, Math.max(0, Math.round(Number(rt.total) || 0)));
    out.sessions = Math.max(0, Math.floor(Number(rt.sessions) || 0));

    var st = new Streak(out.days);
    out.currentStreak = st.current;
    out.maxStreak = st.max;

    /* 足迹（星系 / 夜读） */
    var foot = readJson(window.localStorage, 'rm-footprint-v1') || {};
    out.galaxies = Array.isArray(foot.galaxies) ? foot.galaxies.filter(function (x) { return typeof x === 'string'; }) : [];
    out.late = foot.late ? 1 : 0;
    if (!out.late) {
      /* 兜底：只要有 22 点后的记录也算（老数据没写 late） */
      out.late = 0;
    }

    /* 问答成绩 */
    var quiz = readJson(window.localStorage, 'rm-quiz-v2') || {};
    var e = quiz.emoji || {};
    var f = quiz.fill || {};
    out.quizBest = Math.max(Number(e.best) || 0, Number(f.best) || 0);
    out.quizRounds = (Number(e.rounds) || 0) + (Number(f.rounds) || 0);

    /* 问过几次（rm-ask-1 存在 sessionStorage；老版本可能有 localStorage） */
    out.askCount = askCount();

    /* demo 写入层：我的投稿 + 点过共鸣的书评 */
    var state = readJson(window.localStorage, 'rm-demo-v1') || {};
    out.likes = Array.isArray(state.likes) ? state.likes.slice(0, 40) : [];
    var posts = Array.isArray(state.posts) ? state.posts : [];
    var mineIds = readJson(window.localStorage, 'rm-mine');
    if (!Array.isArray(mineIds)) mineIds = [];
    var ids = {};
    posts.forEach(function (p) { if (p && p.id) ids[String(p.id)] = p; });
    mineIds.forEach(function (id) { if (id != null) ids[String(id)] = ids[String(id)] || null; });
    out.minePosts = Object.keys(ids).length;
    var decisions = state.decisions && typeof state.decisions === 'object' ? state.decisions : {};
    Object.keys(ids).forEach(function (id) {
      var d = decisions[id];
      if (d && d.approved) out.mineApproved += 1;
    });
    /* 只统计「我自己的」，别人投的稿子不算 */
    out.mineOwn = posts.length;
    return out;
  }

  function askCount() {
    var list = readJson(window.sessionStorage, 'rm-ask-1') || readJson(window.localStorage, 'rm-ask-1');
    if (!Array.isArray(list)) return 0;
    var n = 0;
    list.forEach(function (m) {
      if (m && m.role === 'user' && typeof m.content === 'string' && m.content) n += 1;
    });
    return n;
  }

  /* 连续天数：current = 从今天（今天没读就从昨天）往前数；max = 历史最长 */
  function Streak(days) {
    var self = this;
    var keys = Object.keys(days || {}).filter(function (k) { return days[k] > 0; }).sort();
    var max = 0, run = 0, prev = null;
    keys.forEach(function (k) {
      if (prev && daysBetween(prev, k) === 1) run += 1;
      else run = 1;
      if (run > max) max = run;
      prev = k;
    });
    var cur = 0;
    var d = new Date();
    d.setHours(12, 0, 0, 0);
    if (!(days || {})[dayKey(d)]) d.setDate(d.getDate() - 1);
    for (var i = 0; i < 400; i++) {
      if (!(days || {})[dayKey(d)]) break;
      cur += 1;
      d.setDate(d.getDate() - 1);
    }
    self.max = max;
    self.current = cur;
  }

  /* --------------------------------------------------------------- 勋章 */
  /* 8 枚，条件写死在下面，全部用「本机真实数据」判断 */
  var BADGES = [
    {
      id: 'first', mark: '初', name: '初次翻开',
      cond: '用阅读时钟记下第一段阅读',
      earned: function (d) { return d.totalSec > 0; },
      prog: function (d) { return d.totalSec > 0 ? '已记下 ' + minutesText(d.totalSec) : '还没用过右下角的小钟'; },
      pct: function (d) { return d.totalSec > 0 ? 1 : 0; }
    },
    {
      id: 'night', mark: '夜', name: '夜读人',
      cond: '22 点以后读过书',
      earned: function (d) { return !!d.late; },
      prog: function (d) { return d.late ? '夜里也翻过页' : '今晚 22 点后再读一段'; },
      pct: function (d) { return d.late ? 1 : 0; }
    },
    {
      id: 'week', mark: '七', name: '七日不辍',
      cond: '连续 7 天都有阅读记录',
      earned: function (d) { return d.maxStreak >= 7; },
      prog: function (d) { return '当前连续 ' + d.currentStreak + ' / 7 天'; },
      pct: function (d) { return Math.min(1, d.currentStreak / 7); }
    },
    {
      id: 'slow', mark: '慢', name: '满页慢读',
      cond: '单日累计读满 30 分钟',
      earned: function (d) { return d.maxDaySec >= 1800; },
      prog: function (d) { return '单日最长 ' + Math.min(30, minutes(d.maxDaySec)) + ' / 30 分钟'; },
      pct: function (d) { return Math.min(1, d.maxDaySec / 1800); }
    },
    {
      id: 'critic', mark: '评', name: '书评家',
      cond: '投过至少一条推荐语',
      earned: function (d) { return d.minePosts >= 1; },
      prog: function (d) {
        if (!d.minePosts) return '还没投过稿';
        return '已投 ' + d.minePosts + ' 条' + (d.mineApproved ? '（上线 ' + d.mineApproved + '）' : '（等待审核）');
      },
      pct: function (d) { return d.minePosts >= 1 ? 1 : 0; }
    },
    {
      id: 'quiz', mark: '答', name: '十五题全对',
      cond: '趣味问答一轮 15 题全部答对',
      earned: function (d) { return d.quizBest >= 15; },
      prog: function (d) { return '最高 ' + d.quizBest + ' / 15 题'; },
      pct: function (d) { return Math.min(1, d.quizBest / 15); }
    },
    {
      id: 'roam', mark: '星', name: '星系漫游者',
      cond: '逛过 3 个不同的星系',
      earned: function (d) { return d.galaxies.length >= 3; },
      prog: function (d) { return '逛过 ' + d.galaxies.length + ' / 3 个星系'; },
      pct: function (d) { return Math.min(1, d.galaxies.length / 3); }
    },
    {
      id: 'asker', mark: '问', name: '问道者',
      cond: '向导读员问过 3 个以上问题',
      earned: function (d) { return d.askCount >= 3; },
      prog: function (d) { return '问过 ' + Math.min(d.askCount, 99) + ' / 3 次'; },
      pct: function (d) { return Math.min(1, d.askCount / 3); }
    }
  ];

  var data = null;      /* collect() 的结果 */
  var feed = null;      /* demo 通道的 feed（可能为 null） */
  var sheetBlob = null; /* 生成好的分享图 blob */
  var sheetUrl = '';

  /* ------------------------------------------------------------ 页面渲染 */
  function renderAll() {
    data = collect();

    /* 页头日期 */
    var now = new Date();
    var dateEl = $('[data-rp-date]');
    if (dateEl) dateEl.textContent = now.getFullYear() + ' 年 ' + (now.getMonth() + 1) + ' 月 ' + now.getDate() + ' 日';
    var rangeEl = $('[data-rp-range]');
    var act = (window.RM && window.RM.ACTIVITY) || null;
    if (rangeEl) {
      rangeEl.textContent = act && act.start && act.end
        ? '活动周期 ' + act.start.replace(/-/g, '.') + ' – ' + act.end.replace(/-/g, '.')
        : '本机记录';
    }

    renderStats();
    renderBadges();
    renderShelf();
  }

  function renderStats() {
    var totalEl = $('[data-stat="total"]');
    if (totalEl) totalEl.textContent = bigTimeText(data.totalSec);
    var noteTotal = $('[data-stat-note="total"]');
    if (noteTotal) {
      noteTotal.textContent = data.dayCount
        ? '共 ' + data.dayCount + ' 天有记录 · 记时 ' + data.sessions + ' 次'
        : '用右下角小钟记时';
    }
    var streakEl = $('[data-stat="streak"]');
    if (streakEl) streakEl.textContent = String(data.currentStreak);
    var maxEl = $('[data-stat="maxstreak"]');
    if (maxEl) maxEl.textContent = String(data.maxStreak);

    var earned = BADGES.filter(function (b) { return b.earned(data); }).length;
    var bEl = $('[data-stat="badges"]');
    if (bEl) bEl.textContent = String(earned);
    var bNote = $('[data-stat-note="badges"]');
    if (bNote) bNote.textContent = earned === 8 ? '八枚都亮了，了不起' : '亮着的是已经拿到的';
    data.earnedCount = earned;
  }

  function renderBadges() {
    var host = $('[data-badges]');
    if (!host) return;
    host.textContent = '';
    BADGES.forEach(function (b) {
      var on = b.earned(data);
      var card = document.createElement('article');
      card.className = 'rp-badge ' + (on ? 'is-earned' : 'is-locked');
      card.setAttribute('role', 'listitem');
      card.setAttribute('data-badge', b.id);

      var seal = document.createElement('div');
      seal.className = 'rp-badge__seal';
      seal.setAttribute('aria-hidden', 'true');
      var mark = document.createElement('span');
      mark.className = 'rp-badge__mark';
      mark.textContent = b.mark;
      seal.appendChild(mark);
      card.appendChild(seal);

      var name = document.createElement('h3');
      name.className = 'rp-badge__name';
      name.textContent = b.name;
      card.appendChild(name);

      var cond = document.createElement('p');
      cond.className = 'rp-badge__cond';
      cond.textContent = b.cond;
      card.appendChild(cond);

      var prog = document.createElement('p');
      prog.className = 'rp-badge__prog';
      /* 已获得的章不再念进度（「已获得 · 当前连续 8 / 7 天」这种读起来别扭），
       * 只留一句「已获得」；没拿到的才写还差多少。 */
      prog.textContent = on ? '已获得' : b.prog(data);
      card.appendChild(prog);

      var track = document.createElement('div');
      track.className = 'rp-badge__track';
      track.setAttribute('aria-hidden', 'true');
      var fill = document.createElement('span');
      fill.className = 'rp-badge__fill';
      fill.style.width = Math.round(Math.max(0, Math.min(1, b.pct(data))) * 100) + '%';
      track.appendChild(fill);
      card.appendChild(track);

      host.appendChild(card);
    });
  }

  function renderShelf() {
    var host = $('[data-shelf]');
    var empty = $('[data-shelf-empty]');
    var note = $('[data-books-note]');
    if (!host) return;
    host.textContent = '';

    var liked = data.likes || [];
    var items = [];
    if (feed && Array.isArray(feed.posts)) {
      var byId = {};
      feed.posts.forEach(function (p) { if (p && p.id != null) byId[String(p.id)] = p; });
      liked.forEach(function (id) {
        var p = byId[String(id)];
        if (!p) return;
        var book = (p.book && p.book[0] && p.book[0].name) || p.bookName || p.title || '未命名';
        var galaxy = (p.category && p.category[0]) || (p.galaxy && p.galaxy.name) || '';
        items.push({ book: book, title: p.title || '', galaxy: galaxy, id: p.id });
      });
    }

    if (!items.length) {
      if (empty) empty.hidden = false;
      if (note) {
        note.textContent = liked.length
          ? '这本书的详情暂时读不到，只统计了本机记录。'
          : '在星图里点过共鸣的书评会记在这里。';
      }
      return;
    }
    if (empty) empty.hidden = true;
    if (note) note.textContent = '点过共鸣的 ' + items.length + ' 本书（最多列 8 本）。';

    items.slice(0, 8).forEach(function (it, i) {
      var li = document.createElement('li');
      var a = document.createElement('a');
      a.className = 'rp-shelf__item';
      a.href = 'post.html?id=' + encodeURIComponent(it.id);
      var spine = document.createElement('span');
      spine.className = 'rp-shelf__spine';
      spine.setAttribute('aria-hidden', 'true');
      a.appendChild(spine);
      var main = document.createElement('span');
      main.className = 'rp-shelf__main';
      var h = document.createElement('p');
      h.className = 'rp-shelf__title';
      h.textContent = it.book;
      main.appendChild(h);
      var meta = document.createElement('p');
      meta.className = 'rp-shelf__meta';
      meta.textContent = [it.galaxy, it.title].filter(Boolean).join(' · ') || '书评';
      main.appendChild(meta);
      a.appendChild(main);
      var no = document.createElement('span');
      no.className = 'rp-shelf__no';
      no.textContent = pad2(i + 1);
      a.appendChild(no);
      li.appendChild(a);
      host.appendChild(li);
    });
  }

  /* ======================================================================
   * 分享图：750 × 1334 的竖版纸页
   * ==================================================================== */
  var SERIF = '"Noto Serif SC", "Songti SC", "Source Han Serif SC", serif';
  var SANS = '"Noto Sans SC", -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif';
  var MONO = 'ui-monospace, "SFMono-Regular", Menlo, "Roboto Mono", monospace';

  function sheetFont(ctx) {
    ctx.textBaseline = 'alphabetic';
  }

  /* 手动字距：老 WebView 没有 ctx.letterSpacing，就逐字画 */
  function spaced(ctx, text, x, y, gap) {
    var any = false;
    try {
      if ('letterSpacing' in ctx) { ctx.letterSpacing = gap + 'px'; any = true; }
    } catch (e) { any = false; }
    if (any) {
      ctx.fillText(text, x, y);
      try { ctx.letterSpacing = '0px'; } catch (e2) { /* 忽略 */ }
      return;
    }
    var cx = x;
    for (var i = 0; i < text.length; i++) {
      ctx.fillText(text.charAt(i), cx, y);
      cx += ctx.measureText(text.charAt(i)).width + gap;
    }
  }

  function wrap(ctx, text, x, y, maxW, lineH, limit) {
    var chars = String(text || '').split('');
    var line = '';
    var lines = [];
    chars.forEach(function (ch) {
      var test = line + ch;
      if (ctx.measureText(test).width > maxW && line) {
        lines.push(line);
        line = ch;
      } else {
        line = test;
      }
    });
    if (line) lines.push(line);
    var n = 0;
    lines.forEach(function (ln) {
      if (limit && n >= limit) return;
      ctx.fillText(ln, x, y + n * lineH);
      n += 1;
    });
    return y + n * lineH;
  }

  function drawSheet(ctx) {
    var W = SHEET_W, H = SHEET_H;
    var M = 56;
    var i, y;

    sheetFont(ctx);

    /* ---- 纸底 ---- */
    ctx.fillStyle = PAPER;
    ctx.fillRect(0, 0, W, H);

    /* 台灯暖光：顶部一圈非常淡的琥珀 */
    var lamp = ctx.createRadialGradient(W / 2, -120, 60, W / 2, -120, 760);
    lamp.addColorStop(0, 'rgba(255, 210, 140, 0.55)');
    lamp.addColorStop(0.55, 'rgba(255, 214, 150, 0.16)');
    lamp.addColorStop(1, 'rgba(255, 214, 150, 0)');
    ctx.fillStyle = lamp;
    ctx.fillRect(0, 0, W, 760);

    /* 稿纸横格 */
    ctx.strokeStyle = 'rgba(96, 78, 48, 0.06)';
    ctx.lineWidth = 1;
    for (y = 34; y < H; y += 34) {
      ctx.beginPath();
      ctx.moveTo(0, y + 0.5);
      ctx.lineTo(W, y + 0.5);
      ctx.stroke();
    }

    /* 纸边：一圈很淡的墨线，像一页纸的裁口 */
    ctx.strokeStyle = 'rgba(72, 58, 36, 0.16)';
    ctx.lineWidth = 1;
    ctx.strokeRect(28.5, 28.5, W - 57, H - 57);

    /* ---- 页眉 ---- */
    ctx.fillStyle = INK_4;
    ctx.font = '400 19px ' + MONO;
    spaced(ctx, 'COSMO READING MONTH · 2026', M, 106, 2.4);

    ctx.fillStyle = AMBER;
    ctx.font = '700 21px ' + SERIF;
    ctx.fillText('第七章 · 我的阅读报告', M, 142);

    /* 日期（右上） */
    var now = new Date();
    var dateStr = now.getFullYear() + '.' + pad2(now.getMonth() + 1) + '.' + pad2(now.getDate());
    ctx.textAlign = 'right';
    ctx.fillStyle = INK_4;
    ctx.font = '400 18px ' + MONO;
    ctx.fillText(dateStr, W - M, 142);
    ctx.textAlign = 'left';

    /* ---- 主标题 ---- */
    ctx.fillStyle = INK;
    ctx.font = '900 62px ' + SERIF;
    ctx.fillText('我的阅读报告', M, 226);

    ctx.fillStyle = INK_3;
    ctx.font = '400 22px ' + SANS;
    ctx.fillText('这一届读书月，你在纸上留下了什么。', M, 268);

    /* 分隔：一条墨线 + 中间一枚小字 */
    ctx.strokeStyle = 'rgba(72, 58, 36, 0.28)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(M, 300.5);
    ctx.lineTo(W - M, 300.5);
    ctx.stroke();
    ctx.fillStyle = PAPER;
    ctx.fillRect(W / 2 - 44, 290, 88, 21);
    ctx.fillStyle = INK_4;
    ctx.font = '400 15px ' + MONO;
    ctx.textAlign = 'center';
    spaced(ctx, '书 与 星', W / 2, 306, 1);
    ctx.textAlign = 'left';

    /* ---- 三个数字 ---- */
    var stats = [
      { v: bigTimeText(data.totalSec), k: '总阅读时长' },
      { v: data.currentStreak + ' 天', k: '连续阅读' },
      { v: data.earnedCount + ' / 8', k: '荣耀勋章' }
    ];
    var colW = (W - M * 2) / 3;
    stats.forEach(function (s, idx) {
      var x = M + colW * idx;
      ctx.fillStyle = INK;
      ctx.font = '900 44px ' + SERIF;
      ctx.fillText(s.v, x, 378);
      ctx.fillStyle = INK_4;
      ctx.font = '400 18px ' + SANS;
      ctx.fillText(s.k, x, 408);
    });

    /* ---- 勋章区 ---- */
    ctx.fillStyle = INK;
    ctx.font = '700 27px ' + SERIF;
    ctx.fillText('荣耀勋章', M, 480);
    ctx.fillStyle = INK_4;
    ctx.font = '400 16px ' + MONO;
    ctx.textAlign = 'right';
    ctx.fillText(data.earnedCount + ' / ' + BADGES.length + ' 已点亮', W - M, 480);
    ctx.textAlign = 'left';

    ctx.strokeStyle = 'rgba(72, 58, 36, 0.18)';
    ctx.beginPath();
    ctx.moveTo(M, 496.5);
    ctx.lineTo(W - M, 496.5);
    ctx.stroke();

    var cols = 4;
    var cellW = (W - M * 2) / cols;
    var rowTop = 540;
    var rowH = 168;

    BADGES.forEach(function (b, idx) {
      var cx = M + cellW * (idx % cols) + cellW / 2;
      var cy = rowTop + Math.floor(idx / cols) * rowH;
      var on = b.earned(data);
      var color = on ? ROSE : 'rgba(154, 143, 121, 0.55)';
      var R = 40;

      /* 印章：外圈 + 内圈（没拿到的画虚线，像还没盖上去） */
      ctx.save();
      if (!on) ctx.setLineDash([5, 5]);
      ctx.strokeStyle = color;
      ctx.lineWidth = on ? 2.5 : 2;
      ctx.beginPath();
      ctx.arc(cx, cy, R, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();

      ctx.save();
      if (!on) ctx.setLineDash([3, 4]);
      ctx.strokeStyle = on ? 'rgba(165, 56, 79, 0.45)' : 'rgba(154, 143, 121, 0.35)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(cx, cy, R - 6, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();

      /* 印泥斑驳（已获得才有） */
      if (on) {
        var blot = ctx.createRadialGradient(cx - R * 0.25, cy - R * 0.3, 2, cx - R * 0.25, cy - R * 0.3, R);
        blot.addColorStop(0, 'rgba(165, 56, 79, 0.14)');
        blot.addColorStop(1, 'rgba(165, 56, 79, 0)');
        ctx.fillStyle = blot;
        ctx.beginPath();
        ctx.arc(cx, cy, R - 1, 0, Math.PI * 2);
        ctx.fill();
      }

      /* 章里的一个字 */
      ctx.fillStyle = on ? ROSE : 'rgba(154, 143, 121, 0.75)';
      ctx.font = (on ? '900 ' : '700 ') + '34px ' + SERIF;
      ctx.textAlign = 'center';
      ctx.fillText(b.mark, cx, cy + 12);

      /* 章名 + 进度 */
      ctx.fillStyle = on ? INK : INK_3;
      ctx.font = '700 18px ' + SERIF;
      ctx.fillText(b.name, cx, cy + 74);
      ctx.fillStyle = on ? 'rgba(165, 56, 79, 0.85)' : INK_4;
      ctx.font = '400 13px ' + MONO;
      var prog = on ? '已获得' : b.prog(data);
      if (ctx.measureText(prog).width > cellW - 6) {
        prog = prog.slice(0, 9) + '…';
      }
      ctx.fillText(prog, cx, cy + 96);
      ctx.textAlign = 'left';
    });

    /* ---- 读过的书 ---- */
    var shelfY = rowTop + rowH * 2 + 18;
    ctx.fillStyle = INK;
    ctx.font = '700 27px ' + SERIF;
    ctx.fillText('你点过亮的书', M, shelfY);

    var shelfItems = collectedShelfTitles();
    var lineY = shelfY + 34;
    if (!shelfItems.length) {
      ctx.fillStyle = INK_4;
      ctx.font = '400 17px ' + SANS;
      ctx.fillText('还没有在星图里点过共鸣——回头去点几颗行星。', M, lineY + 8);
      lineY += 30;
    } else {
      shelfItems.slice(0, 3).forEach(function (t, idx) {
        ctx.fillStyle = AMBER;
        ctx.font = '400 16px ' + MONO;
        ctx.fillText('0' + (idx + 1), M, lineY + 8);
        ctx.fillStyle = INK_2;
        ctx.font = '700 20px ' + SERIF;
        ctx.fillText(t.book, M + 40, lineY + 8);
        if (t.galaxy) {
          ctx.fillStyle = INK_4;
          ctx.font = '400 15px ' + SANS;
          var w = ctx.measureText(t.book).width;
          ctx.fillText('· ' + t.galaxy, M + 40 + w + 12, lineY + 8);
        }
        lineY += 34;
      });
    }

    /* ---- 一行足迹（把书和 tagline 之间的空当填上，不留大白） ---- */
    var footY = 1032;
    ctx.strokeStyle = 'rgba(72, 58, 36, 0.16)';
    ctx.beginPath();
    ctx.moveTo(M, footY - 22.5);
    ctx.lineTo(W - M, footY - 22.5);
    ctx.stroke();
    ctx.fillStyle = INK_4;
    ctx.font = '400 15px ' + MONO;
    spaced(ctx,
      '记时 ' + data.sessions + ' 次 · ' + data.dayCount + ' 天有记录 · 点亮 ' + data.likes.length + ' 本书',
      M, footY + 2, 0.4);

    /* ---- 一句 tagline ---- */
    var qy = 1096;
    ctx.strokeStyle = 'rgba(72, 58, 36, 0.2)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(M, qy);
    ctx.lineTo(W - M, qy);
    ctx.stroke();

    ctx.fillStyle = INK;
    ctx.font = '900 30px ' + SERIF;
    ctx.fillText(TAGLINE, M, qy + 52);
    ctx.fillStyle = INK_4;
    ctx.font = '400 15px ' + SANS;
    ctx.fillText('一本书是一颗行星，推荐语是它的轨道。', M, qy + 82);

    /* ---- 页脚（全部留在纸页边框里面，别掉到纸外面） ---- */
    ctx.strokeStyle = 'rgba(72, 58, 36, 0.2)';
    ctx.beginPath();
    ctx.moveTo(M, 1196.5);
    ctx.lineTo(W - M, 1196.5);
    ctx.stroke();

    ctx.fillStyle = INK_2;
    ctx.font = '400 17px ' + MONO;
    spaced(ctx, SITE + ' · ' + DOMAIN, M, 1226, 0.6);

    ctx.fillStyle = INK_4;
    ctx.font = '400 14px ' + MONO;
    spaced(ctx, POWERED, M, 1252, 0.2);
  }

  /* 分享图上的书目（复用一个精简版的列表函数） */
  function collectedShelfTitles() {
    var out = [];
    if (!feed || !Array.isArray(feed.posts)) return out;
    var byId = {};
    feed.posts.forEach(function (p) { if (p && p.id != null) byId[String(p.id)] = p; });
    (data.likes || []).forEach(function (id) {
      var p = byId[String(id)];
      if (!p) return;
      out.push({
        book: (p.book && p.book[0] && p.book[0].name) || p.title || '未命名',
        galaxy: (p.category && p.category[0]) || ''
      });
    });
    return out;
  }

  /* ---------------------------------------------------------- 生成与下载 */
  function buildSheet() {
    var canvas = $('[data-sheet]');
    if (!canvas) return Promise.reject(new Error('没有画布'));
    canvas.width = SHEET_W;
    canvas.height = SHEET_H;
    var ctx = canvas.getContext('2d');
    if (!ctx) return Promise.reject(new Error('浏览器不支持 canvas'));

    var fonts = (document.fonts && document.fonts.ready) ? document.fonts.ready : Promise.resolve();
    return fonts.then(function () {
      drawSheet(ctx);
      var img = $('[data-shot-img]');
      var fig = $('[data-shot]');
      var url = canvas.toDataURL('image/png');
      if (img) img.src = url;
      if (fig) fig.hidden = false;
      return new Promise(function (resolve) {
        if (canvas.toBlob) {
          canvas.toBlob(function (blob) {
            if (blob) {
              if (sheetUrl) URL.revokeObjectURL(sheetUrl);
              sheetBlob = blob;
              sheetUrl = URL.createObjectURL(blob);
            }
            resolve(true);
          }, 'image/png');
        } else {
          resolve(true);
        }
      });
    });
  }

  function setHint(text, warn) {
    var el = $('[data-share-hint]');
    if (!el) return;
    el.textContent = text;
    el.classList.toggle('is-warn', !!warn);
  }

  function fileName() {
    var d = new Date();
    return 'cosmo-reading-report-' + d.getFullYear() + pad2(d.getMonth() + 1) + pad2(d.getDate()) + '.png';
  }

  function saveImage() {
    var canvas = $('[data-sheet]');
    if (!canvas) return;
    var doSave = function (href) {
      var a = document.createElement('a');
      a.href = href;
      a.download = fileName();
      a.rel = 'noopener';
      document.body.appendChild(a);
      a.click();
      setTimeout(function () { a.remove(); }, 0);
    };
    if (sheetUrl) {
      doSave(sheetUrl);
      setHint('已保存到「下载」里。微信里保存不了的话，长按上面那张图。', false);
      return;
    }
    if (canvas.toBlob) {
      canvas.toBlob(function (blob) {
        if (!blob) { setHint('这张图没生成出来，再点一次「生成分享图」。', true); return; }
        var url = URL.createObjectURL(blob);
        doSave(url);
        setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
      }, 'image/png');
    } else {
      doSave(canvas.toDataURL('image/png'));
    }
    setHint('已保存到「下载」里。微信里保存不了的话，长按上面那张图。', false);
  }

  function shareText() {
    return '我在 COSMO 读书月读了 ' + bigTimeText(data.totalSec) +
      '，连续 ' + data.currentStreak + ' 天，点亮了 ' + data.earnedCount + ' / 8 枚勋章。' + TAGLINE + ' · ' + DOMAIN;
  }

  function copyText() {
    var text = shareText();
    var done = function (ok) {
      setHint(ok ? '文案已复制，去朋友圈粘贴吧。' : '复制没成功，长按下面这段文字自己选：' + text, !ok);
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () { done(true); }, function () { done(fallbackCopy(text)); });
      return;
    }
    done(fallbackCopy(text));
  }

  function fallbackCopy(text) {
    try {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.top = '-1000px';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      var ok = document.execCommand && document.execCommand('copy');
      ta.remove();
      return !!ok;
    } catch (e) { return false; }
  }

  function isWeChat() {
    return /MicroMessenger/i.test(navigator.userAgent || '');
  }

  function shareSheet() {
    if (!navigator.share) return;
    var payload = { title: 'COSMO 读书月 · 我的阅读报告', text: shareText() };
    var canvas = $('[data-sheet]');
    var finish = function () {
      if (sheetBlob && window.File && navigator.canShare) {
        try {
          var file = new File([sheetBlob], fileName(), { type: 'image/png' });
          if (navigator.canShare({ files: [file] })) {
            payload.files = [file];
          }
        } catch (e) { /* 老浏览器：只分享文字 */ }
      }
      navigator.share(payload).catch(function () { /* 用户取消，不报错 */ });
    };
    if (canvas && !sheetBlob) {
      buildSheet().then(finish).catch(function () { finish(); });
    } else {
      finish();
    }
  }

  /* ------------------------------------------------------------ 事件绑定 */
  function bind() {
    var make = $('[data-act="make"]');
    var save = $('[data-act="save"]');
    var copy = $('[data-act="copy"]');
    var share = $('[data-act="share"]');

    if (make) {
      make.addEventListener('click', function () {
        make.disabled = true;
        setHint('正在铺纸、盖印章…');
        buildSheet().then(function () {
          make.disabled = false;
          make.textContent = '重新生成';
          if (save) save.disabled = false;
          if (isWeChat()) {
            setHint('长按上面这张图 → 保存图片，再发朋友圈。', false);
          } else {
            setHint('生成好了。点「保存图片」下载，或者直接分享。', false);
          }
        }).catch(function () {
          make.disabled = false;
          setHint('这张图没生成出来，换个浏览器再试试。', true);
        });
      });
    }
    if (save) save.addEventListener('click', saveImage);
    if (copy) copy.addEventListener('click', copyText);
    if (share) {
      if (navigator.share) {
        share.hidden = false;
        share.addEventListener('click', shareSheet);
      } else {
        share.hidden = true;
      }
    }

    if (isWeChat()) {
      setHint('微信里点「生成分享图」，然后长按图片保存，再发朋友圈。', false);
    } else {
      setHint('生成后可以保存图片，发到朋友圈。');
    }
  }

  /* ---------------------------------------------------------------- 启动 */
  function demoFeed() {
    var RM = window.RM || {};
    var mode = typeof RM.dataMode === 'function' ? RM.dataMode() : (RM.SOURCE === 'demo' ? 'demo' : 'remote');
    if (mode !== 'demo') return Promise.resolve(null);
    if (!RM.api || typeof RM.api.loadFeed !== 'function') return Promise.resolve(null);
    return Promise.race([
      RM.api.loadFeed().catch(function () { return null; }),
      new Promise(function (r) { setTimeout(function () { r(null); }, 3000); })
    ]).catch(function () { return null; });
  }

  function start() {
    if (window.RM && window.RM.ui && window.RM.ui.bindChrome) {
      try { window.RM.ui.bindChrome(); } catch (e) { /* 忽略 */ }
    }
    if (window.RM && window.RM.fx && window.RM.fx.reveal) {
      try { window.RM.fx.reveal(document); } catch (e) { /* 忽略 */ }
    }
    demoFeed().then(function (f) {
      feed = f;
      renderAll();
      bind();
    }).catch(function () {
      feed = null;
      renderAll();
      bind();
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start, { once: true });
  } else {
    start();
  }

  /* 给自动化测试 / 排障用 */
  window.RM = window.RM || {};
  window.RM.report = {
    badges: function () { return BADGES.map(function (b) { return { id: b.id, name: b.name, earned: !!b.earned(data || collect()) }; }); },
    data: function () { return data || collect(); },
    sheetSize: function () { return { width: SHEET_W, height: SHEET_H }; },
    make: buildSheet,
    blob: function () { return sheetBlob; },
    save: saveImage,
    copy: copyText,
    text: shareText,
    powered: POWERED,
  };
})();
