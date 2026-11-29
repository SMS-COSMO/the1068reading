/* ==========================================================================
 * review.js —— 审核区（指挥舱）
 *
 * 结构：身份门禁 → 统计（待审 / 已通过 / 已驳回 / 已处理）
 *       → 待审队列（全文 6 行折叠 + 通过 / 驳回）→ 接口未接入的兜底
 *
 * 数据只走 RM.api.review.*，文字一律 RM.ui.esc()，错误一律 toast，不 alert。
 * ========================================================================== */
(function () {
  'use strict';
  if (window.__RM_SHELL_TOP__) return;
  const RM = window.RM;
  const UI = RM.ui;
  const API = RM.api;

  const REJECT_MIN = 8;

  const state = { items: [], loadToken: 0 };

  const el = {};
  function $(id) { return document.getElementById(id); }

  function fmt(v) {
    return v == null ? '—' : UI.num(v);
  }

  function isUnsupported(err) {
    return !!err && (err.code === 'REVIEW_UNSUPPORTED' || err.status === 501);
  }
  function isForbidden(err) {
    return !!err && err.status === 403;
  }

  /* ======================================================================
   * 门禁
   * ==================================================================== */
  function showGate() {
    state.loadToken++; // 让还在飞的旧加载作废
    el.body.hidden = true;
    el.unsupported.hidden = true;
    el.gate.hidden = false;

    const user = RM.auth.user();
    const demo = RM.auth.isDemo();
    if (!user) {
      el.gateTitle.textContent = '先登录审核账号';
      el.gateText.textContent = '这一页是内部审核台，只有审核账号能进。登录入口只在这里，公开站点上没有任何指向它的链接。';
      el.gateTip.textContent = demo
        ? '演示模式：输入代号就能进，不联网、也不校验密码。'
        : '用审核账号登录后会自动回到这一页。';
    } else {
      el.gateTitle.textContent = '当前账号没有审核权限';
      el.gateText.textContent = '你现在是「' + user.name + '」（投稿人），看不到待审队列。' +
        (demo ? '输入审核代号，可以在这台设备上换成审核身份。' : '请换审核账号重新登录。');
      el.gateTip.textContent = demo
        ? '演示模式：换成审核身份会覆盖本机的投稿人身份，退出登录即可还原。'
        : '同一个账号不会同时是投稿人和审核人。';
    }
    el.gateLogin.textContent = user ? (demo ? '以审核身份进入' : '换审核账号登录') : '进入审核台';
    el.gateField.hidden = !demo;
  }

  /* ======================================================================
   * 兜底：后端审核接口未接入
   * ==================================================================== */
  function showUnsupported() {
    state.loadToken++;
    el.gate.hidden = true;
    el.body.hidden = true;
    el.unsupported.hidden = false;
  }

  /* ======================================================================
   * 统计
   * ==================================================================== */
  function setStats(s) {
    el.statPending.textContent = fmt(s && s.pending);
    el.statApproved.textContent = fmt(s && s.approved);
    el.statRejected.textContent = fmt(s && s.rejected);
    el.statReviewed.textContent = fmt(s && s.reviewed);
  }

  async function refreshStats() {
    try {
      const s = await API.review.stats();
      setStats(s);
    } catch (err) {
      if (isUnsupported(err)) { showUnsupported(); return; }
      if (isForbidden(err)) { showGate(); return; }
      /* 统计读不到就先留着上一次的数字，不打扰审核人 */
      el.statLoading.hidden = true;
    }
  }

  /* ======================================================================
   * 待审队列
   * ==================================================================== */
  function reviewCard(post) {
    const g = post.galaxy || RM.galaxyOf(post.category);
    const book = post.book || {};
    const uid = 'rv-text-' + String(post.id);
    const content = String(post.content || post.preview || '').trim();
    const paras = content.split(/\n+/).filter(Boolean).map(function (line) {
      return '<p>' + UI.esc(line) + '</p>';
    }).join('') || '<p>（这篇推荐语没有正文，建议驳回并说明原因）</p>';

    return '<article class="index-card review-card" style="--hue:' + g.hue + '" data-id="' + UI.esc(post.id) + '">' +
      '<header class="review-card__head">' +
        '<div class="review-card__top">' +
          '<span class="review-card__no">QUEUE · NO.' + UI.esc(post.id) + '</span>' +
          '<span class="review-card__date">' + UI.esc(UI.dateText(post.time).slice(0, 10)) + '</span>' +
          '<span class="stamp stamp--pending" data-stamp-in>待 审</span>' +
        '</div>' +
        '<h3 class="review-card__book">《' + UI.esc(book.name || '未命名书籍') + '》</h3>' +
        '<p class="review-card__title">' + UI.esc(post.title) + '</p>' +
        '<div class="review-card__meta">' +
          UI.galaxyChip(post.category, true) +
          '<span class="meta-item">' + UI.icon('user') + UI.esc(post.author ? post.author.name : '匿名观测员') + '</span>' +
          '<span class="meta-item">' + UI.icon('clock') + UI.esc(UI.timeText(post.time)) + '</span>' +
          (book.author ? '<span class="meta-item">' + UI.icon('book') + UI.esc(book.author) + '</span>' : '') +
          (book.publisher ? '<span class="meta-item">' + UI.icon('grid') + UI.esc(book.publisher) + '</span>' : '') +
        '</div>' +
      '</header>' +
      '<div class="prose review-card__text" id="' + UI.esc(uid) + '">' + paras + '</div>' +
      '<button type="button" class="review-card__more" data-more="' + UI.esc(uid) + '" hidden>展开全文</button>' +
      '<div class="review-card__acts">' +
        '<button type="button" class="btn btn--primary js-approve">' + UI.icon('check') + '通过</button>' +
        '<button type="button" class="btn btn--ghost js-reject">' + UI.icon('x') + '驳回</button>' +
      '</div>' +
      '</article>';
  }

  function measureClamps() {
    Array.prototype.forEach.call(el.queue.querySelectorAll('.review-card__text'), function (text) {
      const card = text.closest('.review-card');
      const more = card ? card.querySelector('[data-more]') : null;
      if (!more) return;
      if (text.classList.contains('is-open')) { more.hidden = false; return; }
      more.hidden = text.scrollHeight - text.clientHeight <= 2;
    });
  }

  function showEmptyQueue() {
    el.queue.innerHTML = UI.empty({ title: '指挥舱很安静', desc: '暂时没有待审的推荐语' });
  }

  function renderQueue(data) {
    if (!data) {
      state.items = [];
      el.queue.innerHTML = UI.empty({
        title: '待审队列读不到',
        desc: '刷新页面再试一次，或者稍后再来。',
      });
      return;
    }
    const items = data.items || [];
    state.items = items;
    if (!items.length) { showEmptyQueue(); return; }
    el.queue.innerHTML = items.map(reviewCard).join('');
    measureClamps();
    requestAnimationFrame(measureClamps);
    if (document.fonts && document.fonts.ready && document.fonts.ready.then) {
      document.fonts.ready.then(measureClamps).catch(function () {});
    }
  }

  function leave(card) {
    card.classList.add('is-leaving');
    setTimeout(function () {
      card.remove();
      if (!el.queue.querySelector('.review-card')) showEmptyQueue();
    }, 340);
  }

  /* ======================================================================
   * 通过 / 驳回
   * ==================================================================== */
  function openApprove(card) {
    const box = document.createElement('div');
    box.className = 'modal-form';
    box.innerHTML =
      '<p class="chap modal-chap"><span class="chap__no">允</span>确认即入轨 · 不可撤回</p>' +
      '<p class="modal-note">通过后 <b>立即出现在星图</b>，所有同学都能看到并点亮它。这次操作会记进审核统计，撤回需要投稿人重投。</p>' +
      '<div class="modal-acts">' +
        '<button type="button" class="btn btn--ghost btn--sm" data-close="1">再看看</button>' +
        '<button type="button" class="btn btn--primary btn--sm js-ok">' + UI.icon('check') + '通过并入轨</button>' +
      '</div>';
    const m = UI.modal({ title: '确认通过这条推荐语？', body: box });
    box.querySelector('.js-ok').addEventListener('click', function () {
      m.close();
      decide(card, true, '');
    });
  }

  function openReject(card) {
    const box = document.createElement('div');
    box.className = 'modal-form';
    box.innerHTML =
      '<p class="chap modal-chap"><span class="chap__no">驳</span>写明原因 · 投稿人会完整读到</p>' +
      '<label class="field__label" for="rejectReason">REASON · 驳回原因 <em>必填 · 至少 ' + REJECT_MIN + ' 字</em></label>' +
      '<textarea class="textarea" id="rejectReason" maxlength="200" placeholder="写清哪里不符合要求，投稿人会完整看到这段话。例：推荐语与这本书关系不大，且大段引用了他人的书评，请改用自己的阅读感受。"></textarea>' +
      '<div class="field__foot">' +
        '<p class="field__hint" id="rejectHint">写具体一点，别只写「不合适」。</p>' +
        '<p class="counter" id="rejectCounter">0 / 200</p>' +
      '</div>' +
      '<div class="modal-acts">' +
        '<button type="button" class="btn btn--ghost btn--sm" data-close="1">取消</button>' +
        '<button type="button" class="btn btn--primary btn--sm js-ok" disabled>' + UI.icon('x') + '确认驳回</button>' +
      '</div>';
    const m = UI.modal({ title: '驳回这条推荐语', body: box });

    const ta = box.querySelector('#rejectReason');
    const hint = box.querySelector('#rejectHint');
    const counter = box.querySelector('#rejectCounter');
    const ok = box.querySelector('.js-ok');

    function sync() {
      const len = ta.value.trim().length;
      counter.textContent = ta.value.length + ' / 200';
      ok.disabled = len < REJECT_MIN;
      hint.classList.toggle('is-low', len > 0 && len < REJECT_MIN);
      hint.textContent = len >= REJECT_MIN
        ? '原因会原样展示给投稿人。'
        : '至少 ' + REJECT_MIN + ' 个字，还差 ' + Math.max(0, REJECT_MIN - len) + ' 个。';
    }
    ta.addEventListener('input', sync);
    sync();
    setTimeout(function () { if (ta.isConnected) ta.focus(); }, 60);

    ok.addEventListener('click', function () {
      const reason = ta.value.trim();
      if (reason.length < REJECT_MIN) { hint.classList.add('is-low'); sync(); return; }
      m.close();
      decide(card, false, reason);
    });
  }

  async function decide(card, approve, reason) {
    const id = card.getAttribute('data-id');
    if (!id || card.dataset.busy === '1') return;
    card.dataset.busy = '1';
    const btns = card.querySelectorAll('button');
    Array.prototype.forEach.call(btns, function (b) { b.disabled = true; });

    try {
      await API.review.decide(id, approve, reason);
      UI.toast(approve ? '已通过，行星正式点亮' : '已驳回，原因会展示给投稿人', 'ok');
      leave(card);
      refreshStats();
    } catch (err) {
      card.dataset.busy = '';
      Array.prototype.forEach.call(btns, function (b) { b.disabled = false; });
      if (isUnsupported(err)) { showUnsupported(); return; }
      if (isForbidden(err)) { showGate(); return; }
      UI.toast((err && err.message) || '操作失败，请稍后再试', 'error');
    }
  }

  /* ======================================================================
   * 队列交互
   * ==================================================================== */
  function toggleMore(btn) {
    const text = document.getElementById(btn.getAttribute('data-more'));
    if (!text) return;
    const open = text.classList.toggle('is-open');
    btn.textContent = open ? '收起' : '展开全文';
    if (open) btn.hidden = false;
  }

  function bindQueue() {
    el.queue.addEventListener('click', function (e) {
      const more = e.target.closest('[data-more]');
      if (more) { toggleMore(more); return; }
      const card = e.target.closest('.review-card');
      if (!card) return;
      if (e.target.closest('.js-approve')) { openApprove(card); return; }
      if (e.target.closest('.js-reject')) { openReject(card); return; }
    });
    window.addEventListener('resize', measureClamps);
  }

  /* ======================================================================
   * 加载
   * ==================================================================== */
  async function loadConsole() {
    const token = ++state.loadToken;

    el.gate.hidden = true;
    el.unsupported.hidden = true;
    el.body.hidden = false;

    el.statLoading.hidden = false;
    setStats(null);
    el.queue.innerHTML = UI.skeleton(2);

    const rainy = function (e) { return { ok: false, e: e }; };
    const results = await Promise.all([
      API.review.stats().then(function (v) { return { ok: true, v: v }; }, rainy),
      API.review.queue().then(function (v) { return { ok: true, v: v }; }, rainy),
    ]);

    if (token !== state.loadToken) return; // 已经有一次更新的加载，丢弃这次结果

    const errs = results.filter(function (r) { return !r.ok; }).map(function (r) { return r.e; });
    if (errs.some(isUnsupported)) { showUnsupported(); return; }
    if (errs.some(isForbidden)) { showGate(); return; }
    if (errs.length) {
      UI.toast((errs[0] && errs[0].message) || '审核数据读不到', 'error');
    }

    setStats(results[0].ok ? results[0].v : null);
    el.statLoading.hidden = true;
    renderQueue(results[1].ok ? results[1].v : null);
    RM.fx.reveal(document);
  }

  function render() {
    if (!RM.auth.isReviewer()) { showGate(); return; }
    loadConsole();
  }

  /* ======================================================================
   * 启动
   * ==================================================================== */
  function boot() {
    el.gate = $('gate');
    el.gateOrb = $('gateOrb');
    el.gateTitle = $('gateTitle');
    el.gateText = $('gateText');
    el.gateTip = $('gateTip');
    el.gateField = $('gateField');
    el.gateUser = $('gateUser');
    el.gateLogin = $('gateLogin');
    el.body = $('consoleBody');
    el.unsupported = $('unsupported');
    el.statPending = $('statPending');
    el.statApproved = $('statApproved');
    el.statRejected = $('statRejected');
    el.statReviewed = $('statReviewed');
    el.statLoading = $('statLoading');
    el.queue = $('queueList');

    UI.bindChrome();

    if (el.gateOrb) el.gateOrb.innerHTML = UI.planet('console-gate', 38, 84, { ring: true });

    bindQueue();

    /* 审核账号登录只在这一页发生：演示模式写本机身份，线上模式走后端登录。 */
    function enterConsole() {
      if (!RM.auth.isDemo()) { location.href = RM.auth.loginUrl(); return; }
      const name = (el.gateUser && el.gateUser.value ? el.gateUser.value.trim() : '') || '值班审核员';
      RM.auth.demoLogin('reviewer', name, '审核人');
    }
    if (el.gateLogin) el.gateLogin.addEventListener('click', enterConsole);
    if (el.gateUser) {
      el.gateUser.addEventListener('keydown', function (e) {
        if (e.key === 'Enter') { e.preventDefault(); enterConsole(); }
      });
    }

    render();
    RM.auth.onChange(render);
    RM.fx.reveal(document);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();