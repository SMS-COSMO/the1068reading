/* ==========================================================================
 * home.js —— 首页交互
 * 首屏 / 书架（六本书脊，选中显示说明） / 数据卡 / 活动周期
 * ========================================================================== */
(function () {
  'use strict';
  if (window.__RM_SHELL_TOP__) return;
  const RM = window.RM;
  const UI = RM.ui;
  const API = RM.api;

  /* ---------------- 奖品数据（书架上的六本书） ---------------- */
  const PRIZES = [
    { name: '登船票根', en: 'BOARDING PASS', hue: 190, icon: 'ticket', desc: '副券撕下来就是你的观测员编号，背面印着本次航班。', cond: '投稿通过后领取' },
    { name: '观测护目镜', en: 'GOGGLES', hue: 266, icon: 'eye', desc: '夜里读纸质书用的滤光镜片，给长期熬夜的人。', cond: '推荐语获赞 50+ 兑换' },
    { name: '提词透卡', en: 'TELEPROMPTER', hue: 38, icon: 'star', desc: '把最喜欢的一句话印在透明卡上，夹在书里当签。', cond: '累计 3 篇通过审核' },
    { name: '乘客牌卡套', en: 'PASSENGER CARD', hue: 12, icon: 'user', desc: '学生证尺寸，印着你的星际航班号和座位。', cond: '参加一次线下观测夜' },
    { name: '标记书签', en: 'BEACON MARK', hue: 152, icon: 'book', desc: '登录标记形状的金属书签，夹在哪页哪页就是坐标。', cond: '在任意行星留言 3 条' },
    { name: '观测手册', en: 'FIELD NOTES', hue: 210, icon: 'grid', desc: '封皮印着你的专属二维码，内页可以登记读过的书。', cond: '集齐 8 个星系' },
  ];

  /* 书脊的胖瘦高矮：错开一点才像真的书架 */
  const SPINE_SHAPE = ['', 'book-spine--w2', 'book-spine--w3', 'book-spine--h2', '', 'book-spine--w2'];

  let activePrize = 0;

  function pad2(n) { return (n < 10 ? '0' : '') + n; }

  /* ---------------- 书架：渲染书脊 + 说明书 ---------------- */
  function renderPrizes() {
    const host = document.getElementById('prizeList');
    if (!host) return;

    host.innerHTML = PRIZES.map(function (p, i) {
      const shape = SPINE_SHAPE[i] ? ' ' + SPINE_SHAPE[i] : '';
      return '<li class="prize-item" style="--hue:' + p.hue + '">' +
        '<button type="button" class="book-spine' + shape + '" data-prize="' + i + '"' +
        ' aria-pressed="' + (i === activePrize ? 'true' : 'false') + '"' +
        ' aria-controls="prizeDetail"' +
        ' aria-label="第 ' + (i + 1) + ' 件奖品：' + UI.esc(p.name) + '">' +
          '<span class="book-spine__title">' + UI.esc(p.name) + '</span>' +
          '<span class="book-spine__sub">NO.' + pad2(i + 1) + '</span>' +
        '</button>' +
        '<span class="prize-item__pick" aria-hidden="true"></span>' +
      '</li>';
    }).join('');

    host.addEventListener('click', function (e) {
      const btn = e.target.closest('.book-spine');
      if (!btn || !host.contains(btn)) return;
      selectPrize(Number(btn.getAttribute('data-prize')), { scroll: false });
    });
    host.addEventListener('keydown', function (e) {
      const keys = ['ArrowRight', 'ArrowLeft', 'ArrowUp', 'ArrowDown', 'Home', 'End'];
      if (keys.indexOf(e.key) === -1) return;
      const btns = Array.prototype.slice.call(host.querySelectorAll('.book-spine'));
      if (!btns.length) return;
      const cur = btns.indexOf(document.activeElement);
      if (cur < 0) return;
      e.preventDefault();
      let next = cur;
      if (e.key === 'Home') next = 0;
      else if (e.key === 'End') next = btns.length - 1;
      else if (e.key === 'ArrowRight' || e.key === 'ArrowDown') next = (cur + 1) % btns.length;
      else next = (cur - 1 + btns.length) % btns.length;
      btns[next].focus();
      selectPrize(next, { scroll: true });
    });

    selectPrize(activePrize, { scroll: false });
  }

  function selectPrize(index, opts) {
    if (!PRIZES[index]) return;
    activePrize = index;
    const host = document.getElementById('prizeList');
    const detail = document.getElementById('prizeDetail');
    const p = PRIZES[index];

    if (host) {
      Array.prototype.forEach.call(host.querySelectorAll('.book-spine'), function (btn, i) {
        const on = i === index;
        btn.setAttribute('aria-pressed', on ? 'true' : 'false');
        btn.classList.toggle('is-active', on);
        if (on && opts && opts.scroll) {
          try { btn.scrollIntoView({ block: 'nearest', inline: 'center' }); } catch (err) { /* 老浏览器忽略 */ }
        }
      });
    }
    if (!detail) return;

    detail.style.setProperty('--hue', p.hue);
    detail.classList.remove('is-empty');
    detail.innerHTML =
      '<span class="ribbon" aria-hidden="true"></span>' +
      '<p class="prize-detail__eyebrow"><span class="chap">' +
        '<span class="chap__no">' + pad2(index + 1) + '</span>' +
        UI.esc(p.en) +
      '</span></p>' +
      '<h3 class="prize-detail__name">' + UI.esc(p.name) + '</h3>' +
      '<p class="prize-detail__desc">' + UI.esc(p.desc) + '</p>' +
      '<p class="prize-detail__cond">' +
        '<span class="prize-detail__cond-label">获取方式</span>' +
        '<span>' + UI.esc(p.cond) + '</span>' +
      '</p>' +
      '<span class="prize-detail__ico" aria-hidden="true">' + UI.icon(p.icon) + '</span>';
  }

  /* ---------------- 活动周期与倒计时 ---------------- */
  function parseDate(str) {
    const parts = String(str || '').split('-').map(Number);
    if (parts.length !== 3) return null;
    const d = new Date(parts[0], parts[1] - 1, parts[2], 0, 0, 0);
    return isNaN(d.getTime()) ? null : d;
  }

  function paintPeriod() {
    const act = RM.ACTIVITY || {};
    const start = parseDate(act.start);
    const end = parseDate(act.end);
    const now = new Date();
    const periodEl = document.getElementById('periodText');
    const clockEl = document.getElementById('heroClock');
    if (start && end && periodEl) {
      periodEl.textContent = (start.getMonth() + 1) + '.' + start.getDate() + ' — ' +
        (end.getMonth() + 1) + '.' + end.getDate();
    }
    if (!start || !end || !clockEl) return;
    const dayMs = 86400000;
    if (now < start) {
      const days = Math.ceil((start - now) / dayMs);
      clockEl.textContent = '距启航还有 ' + days + ' 天';
    } else if (now <= end) {
      const day = Math.floor((now - start) / dayMs) + 1;
      const total = Math.floor((end - start) / dayMs) + 1;
      clockEl.textContent = '观测站开放中 · 第 ' + day + '/' + total + ' 天';
    } else {
      clockEl.textContent = '本届已闭舱，明年再会';
    }
  }

  /* ---------------- 数据卡 ---------------- */
  async function paintStats() {
    const nodes = document.querySelectorAll('[data-stat]');
    const heroPosts = document.getElementById('heroPosts');
    try {
      const s = await API.stats();
      const map = { posts: s.posts, likes: s.likes, authors: s.authors, galaxies: s.galaxies };
      nodes.forEach(function (el) {
        const key = el.getAttribute('data-stat');
        const value = map[key];
        if (value == null) return;
        el.textContent = '0';
        RM.fx.countUp(el, value, 1400);
        if (s.capped) el.setAttribute('title', '线上只取到前 50 条，实际数量更多');
      });
      if (heroPosts) {
        heroPosts.textContent = s.capped ? s.posts + '+' : String(s.posts);
      }
    } catch (err) {
      nodes.forEach(function (el) { if (el.textContent === '—') el.textContent = '—'; });
      if (heroPosts) heroPosts.textContent = '—';
      UI.toast(err && err.message ? err.message : '星图数据暂时读不到', 'warn');
    }
  }

  /* ---------------- 启动 ---------------- */
  function boot() {
    UI.bindChrome();

    /* 首屏那条墨线：读者沿着书页走过的一条虚线 */
    const path = document.getElementById('heroPath');
    const ship = document.getElementById('heroShip');
    if (path && ship) RM.fx.ship(path, { ship: ship, duration: 26000 });

    renderPrizes();
    paintPeriod();
    paintStats();

    RM.fx.reveal(document);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();