/* ==========================================================================
 * home.js —— 首页交互
 * 星野 / 飞船 / 数据条 / 活动周期 / 奖品
 * ========================================================================== */
(function () {
  'use strict';
  const RM = window.RM;
  const UI = RM.ui;
  const API = RM.api;

  /* ---------------- 奖品数据 ---------------- */
  const PRIZES = [
    { name: '登船票根', en: 'BOARDING PASS', hue: 190, icon: 'ticket', desc: '副券撕下来就是你的观测员编号，背面印着本次航班。', cond: '投稿通过后领取' },
    { name: '观测护目镜', en: 'GOGGLES', hue: 266, icon: 'eye', desc: '夜里读纸质书用的滤光镜片，给长期熬夜的人。', cond: '推荐语获赞 50+ 兑换' },
    { name: '提词透卡', en: 'TELEPROMPTER', hue: 38, icon: 'star', desc: '把最喜欢的一句话印在透明卡上，夹在书里当签。', cond: '累计 3 篇通过审核' },
    { name: '乘客牌卡套', en: 'PASSENGER CARD', hue: 12, icon: 'user', desc: '学生证尺寸，印着你的星际航班号和座位。', cond: '参加一次线下观测夜' },
    { name: '标记书签', en: 'BEACON MARK', hue: 152, icon: 'book', desc: '登录标记形状的金属书签，夹在哪页哪页就是坐标。', cond: '在任意行星留言 3 条' },
    { name: '观测手册', en: 'FIELD NOTES', hue: 210, icon: 'grid', desc: '封皮印着你的专属二维码，内页可以登记读过的书。', cond: '集齐 8 个星系' },
  ];

  function renderPrizes() {
    const host = document.getElementById('prizeList');
    if (!host) return;
    host.innerHTML = PRIZES.map(function (p, i) {
      return '<li class="prize" style="--hue:' + p.hue + '" data-reveal data-reveal-delay="' + (i * 50) + '">' +
        '<span class="prize__no">NO.' + (i + 1) + ' ' + p.en + '</span>' +
        '<span class="prize__name">' + UI.esc(p.name) + '</span>' +
        '<span class="prize__desc">' + UI.esc(p.desc) + '</span>' +
        '<span class="prize__cond">' + UI.esc(p.cond) + '</span>' +
        '<span class="prize__ico">' + UI.icon(p.icon) + '</span>' +
        '</li>';
    }).join('');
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

  /* ---------------- 数据条 ---------------- */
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

    const path = document.getElementById('heroPath');
    const ship = document.getElementById('heroShip');
    if (path && ship) RM.fx.ship(path, { ship: ship, duration: 24000 });

    renderPrizes();
    paintPeriod();
    paintStats();

    RM.fx.reveal(document);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
