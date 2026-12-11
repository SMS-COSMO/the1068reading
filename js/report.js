/* ==========================================================================
 * report.js —— 第六章 · 我的阅读报告（精简版）
 *
 * 这一版不再有阅读时钟，也不再统计「阅读时长 / 连续天数」——那些数据随
 * clock.js 一起删掉了。现在只做三件事：
 *   1) 基于「本机已登录身份」的投稿记录，汇总投稿数 / 获得共鸣 / 收到评论；
 *   2) 用这些真实数据算 7 枚「入选勋章」（已获得亮 / 未获得灰 + 进度）；
 *   3) 用 <canvas> 画一张 750×1334 的竖版分享图，只放摘要数据，不编造时长。
 *
 * 数据来源（不新增任何接口）：
 *   RM.api.myPosts()  →  Post[]（本机登录身份下的投稿，含 likeCount / commentCount）
 *   拿不到（未登录 / 后端不可达）就显示空态，绝不编造数字。
 *
 * 「读过的书」需要本机打卡记录，clock.js 删除后已没有这份数据，因此整块省略。
 * 没有第三方库、没有外链图片；图案全部是 canvas 画的。
 * ========================================================================== */
(function () {
  'use strict';

  /* ------------------------------------------------------------- 常量 */
  var SHEET_W = 750;
  var SHEET_H = 1334;
  var INK = '#221d16';
  var INK_2 = '#4a4133';
  var INK_3 = '#746a58';
  var INK_4 = '#9a8f79';
  var PAPER = '#f8f3e7';
  var ROSE = '#a5384f';
  var AMBER = '#94650f';

  /* ------------------------------------------------------------- 小工具 */
  var RM = window.RM = window.RM || {};
  var $ = function (sel, root) { return (root || document).querySelector(sel); };
  function copy(path, vars) { return typeof RM.copy === 'function' ? RM.copy(path, '', vars) : ''; }
  function text(path, vars) { return copy('report.' + path, vars); }
  function emptyValue() { return copy('shared.emptyValue'); }
  function pad2(n) { return n < 10 ? '0' + n : String(n); }
  function n0(v) { var x = Number(v); return isFinite(x) && x > 0 ? Math.floor(x) : 0; }

  /* 勋章规则是业务数据；名称、条件与进度文案来自同一个来源。 */
  var BADGES = [
    { id: 'first', stat: 'posts', target: 1 },
    { id: 'three', stat: 'posts', target: 3 },
    { id: 'echo', stat: 'likes', target: 10 },
    { id: 'resonate', stat: 'maxLikes', target: 5 },
    { id: 'talk', stat: 'comments', target: 1 },
    { id: 'hot', stat: 'maxLikes', target: 10 },
    { id: 'shelf', stat: 'bookCount', target: 3 }
  ];

  function badgeText(badge, key) {
    return text('badges.items.' + badge.id + '.' + key, { total: badge.target });
  }

  function badgeEarned(badge, stats) {
    return !!(stats && stats[badge.stat] >= badge.target);
  }

  function badgeProgress(badge, stats) {
    if (badgeEarned(badge, stats)) return text('badges.progress.earned');
    if (!stats || !stats.loggedIn || stats.failed) return emptyValue();
    var stat = badge.stat === 'bookCount' ? 'books' : badge.stat;
    return text('badges.progress.' + stat, { current: stats[badge.stat], total: badge.target });
  }

  var data = null;       /* collect() 的结果 */
  var sheetBlob = null;  /* 生成好的分享图 blob */
  var sheetUrl = '';

  /* ------------------------------------------------------------ 数据汇总 */
  async function collect() {
    var out = {
      loggedIn: false,
      failed: false,
      posts: 0,
      likes: 0,
      comments: 0,
      maxLikes: 0,
      maxComments: 0,
      bookCount: 0,
      books: [],
      earnedCount: 0
    };

    var auth = window.RM && window.RM.auth;
    out.loggedIn = !!(auth && typeof auth.isLoggedIn === 'function' && auth.isLoggedIn());

    if (out.loggedIn && window.RM.api && typeof window.RM.api.myPosts === 'function') {
      try {
        var list = await window.RM.api.myPosts();
        list = Array.isArray(list) ? list : [];
        var bookSet = {};
        out.posts = list.length;
        list.forEach(function (p) {
          var lk = n0(p && p.likeCount);
          var cm = n0(p && p.commentCount);
          out.likes += lk;
          out.comments += cm;
          if (lk > out.maxLikes) out.maxLikes = lk;
          if (cm > out.maxComments) out.maxComments = cm;
          var bn = p && p.book && p.book.name;
          if (bn) bookSet[bn] = 1;
        });
        out.books = Object.keys(bookSet);
        out.bookCount = out.books.length;
      } catch (e) {
        /* 后端不可达 / 401：显示空态，不报错、不编造 */
        out.failed = true;
      }
    }

    if (out.loggedIn && (!RM.api || typeof RM.api.myPosts !== 'function')) out.failed = true;
    out.earnedCount = BADGES.filter(function (b) { return badgeEarned(b, out); }).length;
    return out;
  }

  /* ------------------------------------------------------------ 页面渲染 */
  function renderHeading() {
    var now = new Date();
    var dateEl = $('[data-rp-date]');
    if (dateEl) dateEl.textContent = text('head.date', {
      year: now.getFullYear(), month: now.getMonth() + 1, day: now.getDate()
    });
    var rangeEl = $('[data-rp-range]');
    var act = RM.ACTIVITY;
    if (rangeEl) {
      rangeEl.textContent = act && act.start && act.end ? text('head.activity', {
        start: act.start.replace(/-/g, '.'), end: act.end.replace(/-/g, '.')
      }) : '';
      rangeEl.hidden = !rangeEl.textContent;
    }
    var unit = $('[data-stat-unit="badges"]');
    if (unit) unit.textContent = text('stats.unit', { total: BADGES.length });
  }

  var request = 0;
  function loadStats() {
    var current = ++request;
    data = null;
    clearSheet();
    renderStats();
    renderBadges(null);
    updateShareHint();
    collect().then(function (result) {
      if (current !== request) return;
      data = result;
      renderStats();
      renderBadges(data);
      updateShareHint();
    });
  }

  function hasStats() {
    return !!(data && data.loggedIn && !data.failed);
  }

  function renderStats() {
    var ready = hasStats();
    ['posts', 'likes', 'comments', 'badges'].forEach(function (key) {
      var value = $('[data-stat="' + key + '"]');
      var note = $('[data-stat-note="' + key + '"]');
      if (value) value.textContent = ready ? String(key === 'badges' ? data.earnedCount : data[key]) : emptyValue();
      if (!note) return;
      if (!data) note.textContent = '';
      else if (!data.loggedIn) note.textContent = text('stats.notes.login');
      else if (data.failed) note.textContent = text('stats.notes.unavailable');
      else if (key === 'badges' && data.earnedCount === BADGES.length) note.textContent = text('stats.notes.complete');
      else note.textContent = text('stats.notes.' + key);
    });
  }

  function renderBadges(d) {
    var host = $('[data-badges]');
    if (!host) return;
    host.textContent = '';
    BADGES.forEach(function (b) {
      var on = badgeEarned(b, d);
      var card = document.createElement('article');
      card.className = 'rp-badge ' + (on ? 'is-earned' : 'is-locked');
      card.setAttribute('role', 'listitem');
      card.setAttribute('data-badge', b.id);

      var seal = document.createElement('div');
      seal.className = 'rp-badge__seal';
      seal.setAttribute('aria-hidden', 'true');
      var mark = document.createElement('span');
      mark.className = 'rp-badge__mark';
      mark.textContent = badgeText(b, 'mark');
      seal.appendChild(mark);
      card.appendChild(seal);

      var name = document.createElement('h3');
      name.className = 'rp-badge__name';
      name.textContent = badgeText(b, 'name');
      card.appendChild(name);

      var cond = document.createElement('p');
      cond.className = 'rp-badge__cond';
      cond.textContent = badgeText(b, 'condition');
      card.appendChild(cond);

      var prog = document.createElement('p');
      prog.className = 'rp-badge__prog';
      prog.textContent = badgeProgress(b, d);
      card.appendChild(prog);

      var track = document.createElement('div');
      track.className = 'rp-badge__track';
      track.setAttribute('aria-hidden', 'true');
      var fill = document.createElement('span');
      var progress = d && !d.failed ? n0(d[b.stat]) / b.target : 0;
      fill.className = 'rp-badge__fill';
      fill.style.width = Math.round(Math.min(1, progress) * 100) + '%';
      track.appendChild(fill);
      card.appendChild(track);

      host.appendChild(card);
    });
  }

  function updateShareHint() {
    var blocked = !data || data.failed;
    ['make', 'copy', 'share'].forEach(function (action) {
      var button = $('[data-act="' + action + '"]');
      if (button) button.disabled = blocked;
    });
    if (!data) setHint(text('share.loading'));
    else if (data.failed) setHint(text('share.unavailable'), true);
    else setHint(text(data.loggedIn ? 'share.hint' : 'share.login'));
  }

  /* ======================================================================
   * 分享图：750 × 1334 的竖版纸页，只放摘要数据
   * ==================================================================== */
  var SERIF = '"RM Serif", "Songti SC", "Source Han Serif SC", serif';
  var SANS = '"RM Sans", -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif';
  var MONO = 'ui-monospace, "SFMono-Regular", Menlo, "Roboto Mono", monospace';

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

  function drawSheet(ctx, d) {
    var W = SHEET_W, H = SHEET_H;
    var M = 56;
    var y;

    ctx.textBaseline = 'alphabetic';

    /* ---- 纸底 ---- */
    ctx.fillStyle = PAPER;
    ctx.fillRect(0, 0, W, H);

    /* 台灯暖光 */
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

    /* 纸边 */
    ctx.strokeStyle = 'rgba(72, 58, 36, 0.16)';
    ctx.lineWidth = 1;
    ctx.strokeRect(28.5, 28.5, W - 57, H - 57);

    /* ---- 页眉 ---- */
    ctx.fillStyle = INK_4;
    ctx.font = '400 19px ' + MONO;
    spaced(ctx, text('canvas.brand'), M, 106, 2.4);

    ctx.fillStyle = AMBER;
    ctx.font = '700 21px ' + SERIF;
    ctx.fillText(text('head.chapter'), M, 142, 430);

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
    ctx.fillText(text('head.title'), M, 226, W - 2 * M);

    ctx.fillStyle = INK_3;
    ctx.font = '400 22px ' + SANS;
    ctx.fillText(text('canvas.caption'), M, 268, W - 2 * M);

    /* 分隔 */
    ctx.strokeStyle = 'rgba(72, 58, 36, 0.28)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(M, 300.5);
    ctx.lineTo(W - M, 300.5);
    ctx.stroke();
    ctx.font = '400 15px ' + SANS;
    var label = text('canvas.label');
    var labelW = ctx.measureText(label).width + 24;
    ctx.fillStyle = PAPER;
    ctx.fillRect((W - labelW) / 2, 290, labelW, 21);
    ctx.fillStyle = INK_4;
    ctx.textAlign = 'center';
    ctx.fillText(label, W / 2, 306);
    ctx.textAlign = 'left';

    /* ---- 四个摘要数字 ---- */
    var stats = ['posts', 'likes', 'comments', 'badges'].map(function (key) {
      return {
        k: text('stats.' + key),
        v: key === 'badges' ? text('stats.count', { current: d.earnedCount, total: BADGES.length }) : String(d[key])
      };
    });
    var colW = (W - M * 2) / 4;
    stats.forEach(function (s, idx) {
      var x = M + colW * idx;
      ctx.fillStyle = INK;
      ctx.font = '700 40px ' + SERIF;
      ctx.fillText(s.v, x, 378, colW - 8);
      ctx.fillStyle = INK_4;
      ctx.font = '400 17px ' + SANS;
      ctx.fillText(s.k, x, 408, colW - 8);
    });

    /* ---- 勋章区 ---- */
    ctx.fillStyle = INK;
    ctx.font = '700 27px ' + SERIF;
    ctx.fillText(text('stats.badges'), M, 480);
    ctx.fillStyle = INK_4;
    ctx.font = '400 16px ' + SANS;
    ctx.textAlign = 'right';
    ctx.fillText(text('badges.earnedCount', { current: d.earnedCount, total: BADGES.length }), W - M, 480);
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
      var on = badgeEarned(b, d);
      var color = on ? ROSE : 'rgba(154, 143, 121, 0.55)';
      var R = 40;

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

      if (on) {
        var blot = ctx.createRadialGradient(cx - R * 0.25, cy - R * 0.3, 2, cx - R * 0.25, cy - R * 0.3, R);
        blot.addColorStop(0, 'rgba(165, 56, 79, 0.14)');
        blot.addColorStop(1, 'rgba(165, 56, 79, 0)');
        ctx.fillStyle = blot;
        ctx.beginPath();
        ctx.arc(cx, cy, R - 1, 0, Math.PI * 2);
        ctx.fill();
      }

      ctx.fillStyle = on ? ROSE : INK_4;
      ctx.font = '700 34px ' + SERIF;
      ctx.textAlign = 'center';
      ctx.fillText(badgeText(b, 'mark'), cx, cy + 12, cellW - 6);

      ctx.fillStyle = on ? INK : INK_3;
      ctx.font = '700 18px ' + SERIF;
      ctx.fillText(badgeText(b, 'name'), cx, cy + 74, cellW - 6);
      ctx.fillStyle = on ? ROSE : INK_4;
      ctx.font = '400 14px ' + SANS;
      ctx.fillText(badgeProgress(b, d), cx, cy + 96, cellW - 6);
      ctx.textAlign = 'left';
    });

    /* ---- 推荐书目小结 ---- */
    var sumY = rowTop + rowH * 2 + 18;
    ctx.fillStyle = INK;
    ctx.font = '700 27px ' + SERIF;
    ctx.fillText(text('canvas.summary'), M, sumY);

    ctx.fillStyle = INK_3;
    ctx.font = '400 17px ' + SANS;
    ctx.fillText(text('canvas.bookCount', { count: d.bookCount }), M, sumY + 34);

    /* ---- 页脚 ---- */
    ctx.strokeStyle = 'rgba(72, 58, 36, 0.2)';
    ctx.beginPath();
    ctx.moveTo(M, 1138.5);
    ctx.lineTo(W - M, 1138.5);
    ctx.stroke();

    ctx.fillStyle = INK_2;
    ctx.font = '700 20px ' + SERIF;
    ctx.fillText(copy('chrome.brand.name'), M, 1176);

    ctx.font = '400 17px ' + MONO;
    spaced(ctx, text('canvas.site'), M, 1207, 0.6);

    ctx.fillStyle = INK_3;
    ctx.font = '400 14px ' + MONO;
    spaced(ctx, copy('chrome.footer.powered'), M, 1241, 0.2);
  }

  /* ---------------------------------------------------------- 生成与下载 */
  function releaseSheetUrl() {
    if (sheetUrl) URL.revokeObjectURL(sheetUrl);
    sheetUrl = '';
    sheetBlob = null;
  }

  function clearSheet() {
    releaseSheetUrl();
    var fig = $('[data-shot]');
    var img = $('[data-shot-img]');
    var canvas = $('[data-sheet]');
    var save = $('[data-act="save"]');
    var make = $('[data-act="make"]');
    if (fig) fig.hidden = true;
    if (img) img.removeAttribute('src');
    if (canvas) canvas.width = SHEET_W;
    if (save) save.disabled = true;
    if (make) make.textContent = text('share.make');
  }

  function buildSheet() {
    if (!hasStats()) return Promise.resolve(false);
    var snapshot = data;
    var canvas = $('[data-sheet]');
    var ctx = canvas && canvas.getContext('2d');
    if (!ctx) return Promise.reject(new Error('Canvas unavailable'));

    var fonts = document.fonts ? document.fonts.ready : Promise.resolve();
    return fonts.then(function () {
      if (data !== snapshot) return false;
      canvas.width = SHEET_W;
      canvas.height = SHEET_H;
      drawSheet(ctx, snapshot);
      return canvas.toBlob ? new Promise(function (resolve) {
        canvas.toBlob(resolve, 'image/png');
      }) : null;
    }).then(function (blob) {
      if (data !== snapshot) return false;
      releaseSheetUrl();
      if (blob && window.URL && URL.createObjectURL) {
        sheetBlob = blob;
        sheetUrl = URL.createObjectURL(blob);
      }
      var img = $('[data-shot-img]');
      var fig = $('[data-shot]');
      if (img) img.src = sheetUrl || canvas.toDataURL('image/png');
      if (fig) fig.hidden = false;
      return true;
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
    if (!hasStats()) return;
    var fig = $('[data-shot]');
    var img = $('[data-shot-img]');
    if (!fig || fig.hidden || !img || !img.src) return;
    var a = document.createElement('a');
    a.href = img.src;
    a.download = fileName();
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setHint(text('share.saveRequested'));
  }

  function shareText() {
    if (!hasStats()) return '';
    return text('share.message', {
      posts: data.posts, likes: data.likes, comments: data.comments, earned: data.earnedCount,
      total: BADGES.length, site: text('canvas.site')
    });
  }

  function mayShare() {
    if (hasStats()) return true;
    if (data && !data.loggedIn && RM.auth && typeof RM.auth.requireLogin === 'function') {
      RM.auth.requireLogin({ reason: text('share.login') });
    }
    return false;
  }

  function copyText() {
    if (!mayShare()) return;
    var message = shareText();
    var snapshot = data;
    var done = function (ok) {
      if (data !== snapshot) return;
      setHint(ok ? text('share.copied') : text('share.copyFailed', { text: message }), !ok);
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(message).then(function () { done(true); }, function () {
        if (data === snapshot) done(fallbackCopy(message));
      });
      return;
    }
    done(fallbackCopy(message));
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
          if (navigator.canShare({ files: [file] })) payload.files = [file];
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
        if (!data || !data.loggedIn) {
          if (window.RM.auth && typeof window.RM.auth.requireLogin === 'function') {
            window.RM.auth.requireLogin({ reason: '登录后才能生成你的专属分享图' });
          }
          return;
        }
        make.disabled = true;
        setHint('正在铺纸、盖印章…');
        buildSheet().then(function () {
          make.disabled = false;
          make.textContent = '重新生成';
          if (save) save.disabled = false;
          if (isWeChat()) setHint('长按上面这张图 → 保存图片，再发朋友圈。', false);
          else setHint('生成好了。点「保存图片」下载，或者直接分享。', false);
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

    updateShareHint();
  }

  /* ---------------------------------------------------------------- 启动 */
  function start() {
    if (window.RM && window.RM.ui && window.RM.ui.bindChrome) {
      try { window.RM.ui.bindChrome(); } catch (e) { /* 忽略 */ }
    }
    if (window.RM && window.RM.fx && window.RM.fx.reveal) {
      try { window.RM.fx.reveal(document); } catch (e) { /* 忽略 */ }
    }
    /* 登录状态变化后重新汇总 */
    if (window.RM && window.RM.auth && typeof window.RM.auth.onChange === 'function') {
      window.RM.auth.onChange(function () {
        if (!data) return;
        renderLoading();
        collect().then(function (d) { data = d; renderStats(); renderBadges(d); updateShareHint(); });
      });
    }
    renderHeading();
    loadStats();
    bind();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start, { once: true });
  } else {
    start();
  }

  /* 给自动化测试 / 排障用 */
  window.RM = window.RM || {};
  window.RM.report = {
    badges: function () { return BADGES.map(function (b) { return { id: b.id, name: b.name, earned: !!(data && b.earned(data)) }; }); },
    data: function () { return data || {}; },
    sheetSize: function () { return { width: SHEET_W, height: SHEET_H }; },
    make: buildSheet,
    blob: function () { return sheetBlob; },
    save: saveImage,
    copy: copyText,
    text: shareText,
    powered: function () { return copy('chrome.footer.powered'); },
  };
})();
