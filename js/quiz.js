/* ==========================================================================
 * quiz.js —— 趣味问答（quiz.html）
 *
 * 两个玩法：
 *   emoji —— 看一串表情猜书名：输入答案 → 提交；答对 700ms 后自动下一题，
 *            答错显示正确答案，等用户点「继续」。
 *   fill  —— 诗词金句四选一：答对 700ms 自动下一题，答错高亮正确选项，
 *            1.4s 后自动跳转。每轮固定 15 题（题库 84 题随机抽），结束显示得分与用时。
 *
 * 成绩存在 localStorage 的 rm-quiz-v1（最高分 / 最长连胜 / 最快一轮），
 * 分享文本按 navigator.share → clipboard → execCommand 三级降级，最后兜底弹窗手抄。
 *
 * 不依赖 api.js：题库是随站点发布的静态 data/quiz.json。
 * ========================================================================== */
(function () {
  'use strict';
  if (window.__RM_SHELL_TOP__) return;

  /* ---------------- 常量 ---------------- */
  const DATA_URL = 'data/quiz.json';
  const STORE_KEY = 'rm-quiz-v2';
  const LEGACY_KEY = 'rm-quiz-v1';
  const LEGACY_ROUND = 10;   // v1 每轮 10 题；升级时按比例折算最高分
  const ROUND = 15;          // 每轮题数（题库不足时用全部）
  const AUTO_NEXT_MS = 700;  // 答对后自动翻题
  const WRONG_NEXT_MS = 1400; // 填空答错后高亮正确答案再翻题

  const MODE_META = {
    emoji: { get label() { return copy('modes.emoji'); }, total: ROUND },
    fill: { get label() { return copy('modes.fill'); }, total: ROUND },
  };

  /* ---------------- 小工具 ---------------- */
  const $ = function (sel, root) { return (root || document).querySelector(sel); };
  const $$ = function (sel, root) {
    return Array.prototype.slice.call((root || document).querySelectorAll(sel));
  };
  const ESC_MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  function esc(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) { return ESC_MAP[c]; });
  }
  function copy(path, vars) {
    return window.RM.copy('quiz.runtime.' + path, '', vars);
  }
  function emptyValue() { return window.RM.copy('shared.emptyValue', ''); }
  function pad2(n) { return n < 10 ? '0' + n : String(n); }
  function toast(text, kind) {
    const ui = window.RM && window.RM.ui;
    if (ui && ui.toast) ui.toast(text, kind || 'info');
  }
  function reduceMotion() {
    return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  }

  /* 用时：60 秒内显示「12.3 秒」，超过显示「1:08」 */
  function fmtTime(ms) {
    ms = Math.max(0, Number(ms) || 0);
    if (ms < 60000) return copy('time.seconds', { seconds: (ms / 1000).toFixed(1) });
    const total = Math.round(ms / 1000);
    return copy('time.clock', { minutes: Math.floor(total / 60), seconds: pad2(total % 60) });
  }
  function fmtTimeLong(ms) {
    const total = Math.round(Math.max(0, Number(ms) || 0) / 1000);
    if (total < 60) return copy('time.seconds', { seconds: total });
    return copy('time.long', { minutes: Math.floor(total / 60), seconds: pad2(total % 60) });
  }

  function shuffle(list) {
    const arr = list.slice();
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const t = arr[i];
      arr[i] = arr[j];
      arr[j] = t;
    }
    return arr;
  }
  /* 随机抽 n 题，同一轮内不重复 */
  function pick(list, n) {
    return shuffle(list).slice(0, Math.min(n, list.length));
  }

  /* ---------------- 答案比对 ---------------- */
  /* 忽略大小写、忽略所有空格；顺手放过书名号 / 引号 / 标点，
   * 这样「《三体》」「三体」「SAN TI」都不会被判错。 */
  function normalize(text) {
    return String(text == null ? '' : text)
      .toLowerCase()
      .replace(/[\s\u3000]/g, '')
      .replace(/[《》〈〉「」『』“”‘’"'：:·・、，。！？!?～~…—-]/g, '');
  }
  /* 一个答案可以写多种可接受写法，用 / 或 、 分隔 */
  function acceptList(answer) {
    return String(answer || '').split(/\s*[\/、]\s*/).filter(function (s) { return s; });
  }
  function isAnswerRight(input, answer) {
    const guess = normalize(input);
    if (!guess) return false;
    return acceptList(answer).some(function (item) { return normalize(item) === guess; });
  }

  /* ---------------- 本机纪录 ---------------- */
  function blankRecords() {
    return {
      v: 2,
      emoji: { best: 0, bestStreak: 0, bestMs: 0, rounds: 0 },
      fill: { best: 0, bestStreak: 0, bestMs: 0, rounds: 0 },
      updatedAt: 0,
    };
  }
  /* v1（每轮 10 题）→ v2（每轮 15 题）：最高分按比例折算，连胜封顶 15。
     迁移一次后删掉旧键，之后只认 v2。 */
  function migrateLegacy(parsed, base) {
    ['emoji', 'fill'].forEach(function (mode) {
      const src = parsed[mode];
      if (!src || typeof src !== 'object') return;
      const dst = base[mode];
      dst.best = Math.min(ROUND, Math.round((Math.max(0, Number(src.best) || 0) / LEGACY_ROUND) * ROUND));
      dst.bestStreak = Math.min(ROUND, Math.max(0, Number(src.bestStreak) || 0));
      dst.bestMs = Math.max(0, Number(src.bestMs) || 0);
      dst.rounds = Math.max(0, Number(src.rounds) || 0);
    });
    base.updatedAt = Number(parsed.updatedAt) || 0;
    return base;
  }

  function readRecords() {
    const base = blankRecords();
    let raw = null;
    let legacy = false;
    try {
      raw = window.localStorage.getItem(STORE_KEY);
      if (!raw) {
        raw = window.localStorage.getItem(LEGACY_KEY);
        legacy = !!raw;
      }
    } catch (e) { return base; }
    if (!raw) return base;
    let parsed = null;
    try { parsed = JSON.parse(raw); } catch (e) { return base; }
    if (!parsed || typeof parsed !== 'object') return base;
    if (legacy) {
      migrateLegacy(parsed, base);
      writeRecords(base);
      try { window.localStorage.removeItem(LEGACY_KEY); } catch (e) { /* 忽略 */ }
      return base;
    }
    ['emoji', 'fill'].forEach(function (mode) {
      const src = parsed[mode];
      if (!src || typeof src !== 'object') return;
      const dst = base[mode];
      dst.best = Math.min(ROUND, Math.max(0, Number(src.best) || 0));
      dst.bestStreak = Math.min(ROUND, Math.max(0, Number(src.bestStreak) || 0));
      dst.bestMs = Math.max(0, Number(src.bestMs) || 0);
      dst.rounds = Math.max(0, Number(src.rounds) || 0);
    });
    base.updatedAt = Number(parsed.updatedAt) || 0;
    return base;
  }
  function writeRecords(records) {
    records.updatedAt = Date.now();
    try {
      window.localStorage.setItem(STORE_KEY, JSON.stringify(records));
      return true;
    } catch (e) {
      return false; // 隐私模式 / 满盘：不影响玩，只是不记
    }
  }
  /* 把一轮成绩并进纪录，返回 {isRecord, records} */
  function commitRound(mode, round) {
    const records = readRecords();
    const rec = records[mode];
    const ms = Math.max(0, round.endAt - round.startAt);
    const isRecord = round.score > rec.best;
    if (isRecord) {
      rec.best = round.score;
      rec.bestMs = ms;
    } else if (round.score === rec.best && round.score > 0 && (!rec.bestMs || ms < rec.bestMs)) {
      rec.bestMs = ms; // 同分取更快的一轮
    }
    if (round.maxStreak > rec.bestStreak) rec.bestStreak = round.maxStreak;
    rec.rounds += 1;
    const saved = writeRecords(records);
    return { isRecord: isRecord, records: records, saved: saved };
  }

  /* ---------------- DOM ---------------- */
  const el = {
    tabs: $$('.qz-tab'),
    panels: {},
    resultHosts: {},
    rail: {
      score: null,
      liveHead: null,
      live: null,
      liveDesc: null,
      best: null,
      recordHead: null,
      record: null,
      recordDesc: null,
    },
  };
  $$('.qz-panel').forEach(function (panel) {
    const mode = panel.getAttribute('data-panel');
    el.panels[mode] = {
      root: panel,
      card: $('.qz-card', panel),
      result: $('[data-result]', panel),
      no: $('[data-no]', panel),
      counter: $('[data-counter]', panel),
      dots: $('[data-dots]', panel),
      feedback: $('[data-feedback]', panel),
      // emoji
      clue: $('[data-clue]', panel),
      hint: $('[data-hint]', panel),
      form: $('[data-form]', panel),
      input: $('.qz-input', panel),
      submit: $('.qz-submit', panel),
      continueBtn: $('[data-continue]', panel),
      // fill
      verse: $('[data-verse]', panel),
      source: $('[data-source]', panel),
      options: $('[data-options]', panel),
      // result
      stamp: $('[data-stamp]', panel),
      score: $('[data-score]', panel),
      meta: $('[data-meta]', panel),
      flag: $('[data-record]', panel),
      share: $('[data-share]', panel),
      again: $('[data-again]', panel),
    };
  });
  el.rail.score = $('[data-stat="score"]');
  el.rail.live = $('[data-stat="live"]');
  el.rail.best = $('[data-stat="best"]');
  el.rail.record = $('[data-stat="record"]');
  el.rail.liveHead = $('[data-stat-head="live"]');
  el.rail.recordHead = $('[data-stat-head="record"]');
  el.rail.liveDesc = $('[data-stat-desc="live"]');
  el.rail.recordDesc = $('[data-stat-desc="record"]');

  /* ---------------- 状态 ---------------- */
  const bank = { emoji: [], fill: [] };
  let activeMode = 'emoji';
  let clockTimer = 0;
  let loaded = false;

  const rounds = {
    emoji: null,
    fill: null,
  };

  function newRound(mode) {
    return {
      mode: mode,
      queue: [],
      index: 0,
      score: 0,
      streak: 0,
      maxStreak: 0,
      marks: [],      // 'ok' / 'bad'
      startAt: 0,
      endAt: 0,
      locked: false,
      done: false,
      timer: 0,
      autoFocus: false,
    };
  }

  function current(mode) {
    const r = rounds[mode];
    if (!r) return null;
    return r.queue[r.index] || null;
  }

  /* ---------------- 进度点 ---------------- */
  function buildDots(mode) {
    const r = rounds[mode];
    const host = el.panels[mode].dots;
    if (!host || !r) return;
    host.innerHTML = r.queue.map(function () { return '<i></i>'; }).join('');
    paintDots(mode);
  }
  function paintDots(mode) {
    const r = rounds[mode];
    const host = el.panels[mode].dots;
    if (!host || !r) return;
    const cells = host.children;
    for (let i = 0; i < cells.length; i++) {
      const state = r.marks[i];
      cells[i].className = state === 'ok' ? 'is-ok' : state === 'bad' ? 'is-bad' : (i === r.index && !r.done ? 'is-now' : '');
    }
  }

  /* ---------------- 记录卡（索引卡） ---------------- */
  function scoreText(score, total) {
    return copy('score.fraction', { score: score, total: total });
  }

  function paintRail() {
    const r = rounds[activeMode];
    const rec = readRecords()[activeMode];
    const prefix = 'rail.' + activeMode + '.';
    const empty = emptyValue();
    if (el.rail.liveHead) el.rail.liveHead.textContent = copy(prefix + 'liveHeading');
    if (el.rail.liveDesc) el.rail.liveDesc.textContent = copy(prefix + 'liveDescription');
    if (el.rail.recordHead) el.rail.recordHead.textContent = copy(prefix + 'recordHeading');
    if (el.rail.recordDesc) el.rail.recordDesc.textContent = copy(prefix + 'recordDescription');
    if (el.rail.score) el.rail.score.textContent = r ? String(r.score) : '0';
    if (el.rail.best) el.rail.best.textContent = rec.best ? scoreText(rec.best, ROUND) : empty;
    if (activeMode === 'emoji') {
      if (el.rail.live) el.rail.live.textContent = r ? String(r.streak) : empty;
      if (el.rail.record) el.rail.record.textContent = rec.bestStreak ? String(rec.bestStreak) : empty;
    } else {
      if (el.rail.live) el.rail.live.textContent = r && r.startAt
        ? fmtTime((r.done ? r.endAt : Date.now()) - r.startAt) : empty;
      if (el.rail.record) el.rail.record.textContent = rec.bestMs ? fmtTime(rec.bestMs) : empty;
    }
  }

  function startClock() {
    stopClock();
    clockTimer = window.setInterval(function () {
      if (activeMode === 'fill' && rounds.fill && !rounds.fill.done && rounds.fill.startAt) paintRail();
    }, 500);
  }
  function stopClock() {
    if (clockTimer) {
      window.clearInterval(clockTimer);
      clockTimer = 0;
    }
  }

  /* ---------------- 模式切换 ---------------- */
  function setMode(mode) {
    if (!loaded || !Object.prototype.hasOwnProperty.call(MODE_META, mode)) return;
    const changed = mode !== activeMode;
    activeMode = mode;
    el.tabs.forEach(function (tab) {
      const on = tab.getAttribute('data-mode') === mode;
      tab.classList.toggle('is-on', on);
      tab.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    Object.keys(el.panels).forEach(function (key) {
      el.panels[key].root.hidden = key !== mode;
    });
    if (!rounds[mode]) startRound(mode);
    // 切回来时「本轮用时」要继续走，别停在切走的那一刻
    if (mode === 'fill' && rounds.fill && !rounds.fill.done) startClock();
    else stopClock();
    paintRail();
    if (changed) {
      const panel = el.panels[mode];
      const focusTarget = rounds[mode].done ? panel.result : (mode === 'fill' ? $('.qz-opt', panel.options) : panel.input);
      if (focusTarget && !document.hidden) {
        try { focusTarget.focus({ preventScroll: true }); } catch (e) {}
      }
    }
  }

  /* ---------------- 一轮开始 ---------------- */
  function startRound(mode) {
    const round = newRound(mode);
    round.queue = pick(bank[mode], ROUND);
    round.marks = round.queue.map(function () { return ''; });
    round.startAt = Date.now();
    rounds[mode] = round;
    const panel = el.panels[mode];
    panel.card.hidden = false;
    panel.result.hidden = true;
    buildDots(mode);
    if (mode === 'emoji') renderEmoji(mode); else renderFill(mode);
    paintRail();
    if (mode === 'fill') startClock();
    else stopClock();
  }

  function nextInRound(mode) {
    const r = rounds[mode];
    if (!r) return;
    if (r.index + 1 >= r.queue.length) {
      finishRound(mode);
      return;
    }
    r.index += 1;
    r.locked = false;
    if (mode === 'emoji') renderEmoji(mode); else renderFill(mode);
    paintDots(mode);
    paintRail();
  }

  /* ---------------- 模式一：Emoji ---------------- */
  function renderEmoji(mode) {
    const panel = el.panels[mode];
    const r = rounds[mode];
    const q = current(mode);
    if (!q) return;
    panel.no.textContent = pad2(r.index + 1);
    panel.counter.textContent = copy('question.counter', { index: r.index + 1, total: r.queue.length });
    panel.clue.textContent = q.emoji || '';
    panel.hint.textContent = copy('question.hint', { hint: q.hint || copy('question.defaultHint') });
    panel.input.value = '';
    panel.input.disabled = false;
    panel.input.classList.remove('is-ok', 'is-bad');
    panel.submit.disabled = false;
    panel.continueBtn.hidden = true;
    panel.feedback.textContent = '';
    panel.feedback.className = 'qz-feedback';
    paintDots(mode);
    if (r.autoFocus) {
      try { panel.input.focus({ preventScroll: true }); } catch (e) {}
    }
  }

  function submitEmoji(event) {
    if (event) event.preventDefault();
    const mode = 'emoji';
    const r = rounds[mode];
    const q = current(mode);
    if (!r || !q || r.locked || r.done) return;
    const panel = el.panels[mode];
    const raw = panel.input.value.trim();
    if (!raw) {
      toast(copy('question.answerRequired'), 'warn');
      try { panel.input.focus({ preventScroll: true }); } catch (e) {}
      return;
    }
    const right = isAnswerRight(raw, q.answer);
    const answer = acceptList(q.answer)[0] || '';
    r.locked = true;
    r.autoFocus = true;
    panel.input.disabled = true;
    panel.submit.disabled = true;

    if (right) {
      r.score += 1;
      r.streak += 1;
      if (r.streak > r.maxStreak) r.maxStreak = r.streak;
      r.marks[r.index] = 'ok';
      panel.feedback.className = 'qz-feedback is-ok';
      panel.feedback.textContent = copy('feedback.emojiCorrect', { answer: answer });
      paintDots(mode);
      paintRail();
      r.timer = window.setTimeout(function () { nextInRound(mode); }, AUTO_NEXT_MS);
    } else {
      r.streak = 0;
      r.marks[r.index] = 'bad';
      panel.feedback.className = 'qz-feedback is-bad';
      panel.feedback.textContent = copy('feedback.emojiWrong', { answer: answer, guess: raw });
      panel.continueBtn.hidden = false;
      paintDots(mode);
      paintRail();
      try { panel.continueBtn.focus({ preventScroll: true }); } catch (e) {}
    }
  }

  function continueEmoji() {
    const mode = 'emoji';
    const r = rounds[mode];
    if (!r || !r.locked || r.done) return;
    if (r.timer) { window.clearTimeout(r.timer); r.timer = 0; }
    r.locked = false;
    nextInRound(mode);
  }

  /* ---------------- 模式二：金句填空 ---------------- */
  /* 诗句按标点切成「小句」，每个小句是 inline-block + nowrap：
   * 这样换行只发生在逗号/句号后面，不会出现「____。」单独掉一行、
   * 或者一个句号孤零零占一行的排版事故。小句最长 7 个字，360px 安全。 */
  const CLAUSE_END = /^[，。；！？、]$/;
  const OPTION_KEYS = ['a', 'b', 'c', 'd'];
  function verseHtml(sentence) {
    const tokens = String(sentence || '').split(/([，。；！？、])/);
    const clauses = [];
    let buf = '';
    tokens.forEach(function (token) {
      if (!token) return;
      buf += token;
      if (CLAUSE_END.test(token)) {
        clauses.push(buf);
        buf = '';
      }
    });
    if (buf) clauses.push(buf);
    const blank = '<span class="qz-blank"><span class="sr-only">' + esc(copy('question.blankLabel')) + '</span></span>';
    return clauses.map(function (clause) {
      return '<span class="qz-clause">' + clause.split(/_{2,}/).map(esc).join(blank) + '</span>';
    }).join('');
  }

  function renderFill(mode) {
    const panel = el.panels[mode];
    const r = rounds[mode];
    const q = current(mode);
    if (!q) return;
    panel.no.textContent = pad2(r.index + 1);
    panel.counter.textContent = copy('question.counter', { index: r.index + 1, total: r.queue.length });
    panel.verse.innerHTML = verseHtml(q.sentence);
    panel.source.hidden = true;
    panel.source.textContent = '';
    panel.feedback.textContent = '';
    panel.feedback.className = 'qz-feedback';
    panel.options.innerHTML = q.options.map(function (text, i) {
      const label = OPTION_KEYS[i] ? copy('options.' + OPTION_KEYS[i]) : String(i + 1);
      return '<button class="qz-opt" type="button" data-index="' + i + '">' +
        '<span class="qz-opt__key" aria-hidden="true">' + esc(label) + '</span>' +
        '<span class="qz-opt__text">' + esc(text) + '</span>' +
        '<span class="qz-opt__mark" aria-hidden="true"></span>' +
        '</button>';
    }).join('');
    paintDots(mode);
  }

  function answerFill(index) {
    const mode = 'fill';
    const r = rounds[mode];
    const q = current(mode);
    if (!r || !q || r.locked || r.done) return;
    const panel = el.panels[mode];
    const buttons = $$('.qz-opt', panel.options);
    const correctIndex = Number(q.correctIndex);
    const right = index === correctIndex;
    r.locked = true;
    buttons.forEach(function (btn) { btn.disabled = true; });

    const correctText = q.options[correctIndex];
    const chosen = buttons[index];

    if (right) {
      r.score += 1;
      r.streak += 1;
      if (r.streak > r.maxStreak) r.maxStreak = r.streak;
      r.marks[r.index] = 'ok';
      chosen.classList.add('is-ok');
      const mark = $('.qz-opt__mark', chosen);
      if (mark) mark.textContent = '✓';
      panel.feedback.className = 'qz-feedback is-ok';
      panel.feedback.textContent = copy('feedback.fillCorrect', { answer: correctText });
      paintDots(mode);
      paintRail();
      r.timer = window.setTimeout(function () { nextInRound(mode); }, AUTO_NEXT_MS);
    } else {
      r.streak = 0;
      r.marks[r.index] = 'bad';
      chosen.classList.add('is-bad');
      const mark = $('.qz-opt__mark', chosen);
      if (mark) mark.textContent = '✕';
      const rightBtn = buttons[correctIndex];
      if (rightBtn) {
        rightBtn.classList.add('is-ok');
        const rightMark = $('.qz-opt__mark', rightBtn);
        if (rightMark) rightMark.textContent = '✓';
      }
      panel.feedback.className = 'qz-feedback is-bad';
      panel.feedback.textContent = copy('feedback.fillWrong', { answer: correctText });
      if (q.from) {
        panel.source.hidden = false;
        panel.source.textContent = copy('question.source', { source: q.from });
      }
      paintDots(mode);
      paintRail();
      r.timer = window.setTimeout(function () { nextInRound(mode); }, WRONG_NEXT_MS);
    }
  }

  /* ---------------- 一轮结束：成绩卡 ---------------- */
  function stampFor(score, total) {
    const ratio = total ? score / total : 0;
    if (ratio >= 0.9) return { text: copy('score.fullStamp'), cls: 'stamp--ok' };
    if (ratio >= 0.6) return { text: copy('score.passStamp'), cls: 'stamp--pending' };
    return { text: copy('score.tryAgainStamp'), cls: 'stamp--bad' };
  }

  function finishRound(mode) {
    const r = rounds[mode];
    const panel = el.panels[mode];
    if (!r || r.done) return;
    r.done = true;
    r.endAt = Date.now();
    r.locked = true;
    if (r.timer) { window.clearTimeout(r.timer); r.timer = 0; }
    stopClock();

    const total = r.queue.length;
    const ms = r.endAt - r.startAt;
    const commit = commitRound(mode, r);
    const rec = commit.records[mode];
    const stamp = stampFor(r.score, total);

    panel.card.hidden = true;
    panel.result.hidden = false;
    panel.stamp.textContent = stamp.text;
    panel.stamp.className = 'stamp stamp--lg qz-result__stamp ' + stamp.cls;
    panel.score.textContent = scoreText(r.score, total);
    panel.meta.textContent = copy('score.summary', {
      score: r.score,
      total: total,
      streak: r.maxStreak,
      time: fmtTime(ms),
      best: rec.best,
      bestStreak: rec.bestStreak,
    });

    panel.flag.hidden = !(commit.isRecord && r.score > 0);
    panel.flag.textContent = commit.isRecord ? window.RM.copy('quiz.result.record', '') : '';

    paintDots(mode);
    paintRail();

    if (!commit.saved) toast(copy('score.saveFailed'), 'warn');

    try { panel.result.focus({ preventScroll: true }); } catch (e) {}
    try {
      panel.result.scrollIntoView({ block: 'center', behavior: reduceMotion() ? 'auto' : 'smooth' });
    } catch (e) {}
  }

  /* ---------------- 分享 / 导出 ---------------- */
  function shareText(mode) {
    const r = rounds[mode];
    const meta = MODE_META[mode];
    if (!r) return '';
    const ms = (r.endAt || Date.now()) - r.startAt;
    return copy('share.summary', {
      mode: meta.label,
      score: r.score,
      total: r.queue.length,
      streak: r.maxStreak,
      time: fmtTimeLong(ms),
      url: location.href,
    });
  }

  function copyFallback(text) {
    try {
      const area = document.createElement('textarea');
      area.value = text;
      area.setAttribute('readonly', '');
      area.style.position = 'fixed';
      area.style.top = '-1000px';
      area.style.opacity = '0';
      document.body.appendChild(area);
      area.select();
      if (area.setSelectionRange) area.setSelectionRange(0, area.value.length);
      const ok = document.execCommand('copy');
      document.body.removeChild(area);
      return ok;
    } catch (e) {
      return false;
    }
  }

  function manualCopyBox(text) {
    const ui = window.RM && window.RM.ui;
    if (!ui || !ui.modal) {
      toast(copy('share.copyFailed'), 'warn');
      return;
    }
    const box = document.createElement('div');
    box.className = 'qz-sharebox';
    const tip = document.createElement('p');
    tip.className = 'qz-sharebox__tip';
    tip.textContent = copy('share.manualTip');
    const area = document.createElement('textarea');
    area.className = 'qz-sharebox__area';
    area.rows = 4;
    area.readOnly = true;
    area.setAttribute('aria-label', copy('share.manualLabel'));
    area.value = text;
    box.append(tip, area);
    ui.modal({ title: copy('share.manualTitle'), body: box, tone: 'cyan' });
    area.focus();
    area.select();
  }

  function doShare(mode) {
    const text = shareText(mode);
    if (!text) return;

    if (navigator.share) {
      navigator.share({ title: copy('share.title'), text: text }).then(function () {
        toast(copy('share.shared'), 'ok');
      }).catch(function (err) {
        // 用户自己取消了分享：什么都不做，也不要偷偷复制
        if (err && err.name === 'AbortError') return;
        copyOrManual(text);
      });
      return;
    }
    copyOrManual(text);
  }

  function copyOrManual(text) {
    function onCopied() { toast(copy('share.copied'), 'ok'); }
    function onCopyFailed() {
      if (copyFallback(text)) onCopied();
      else manualCopyBox(text);
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(onCopied, onCopyFailed);
    } else {
      onCopyFailed();
    }
  }

  /* ---------------- 题库加载 ---------------- */
  function showLoadError(err) {
    const panel = el.panels.emoji;
    if (panel.hint) panel.hint.textContent = copy('load.failureDetail', { reason: (err && err.message) || copy('load.unknownError') });
    if (panel.feedback) {
      panel.feedback.className = 'qz-feedback is-bad';
      panel.feedback.textContent = copy('load.retry');
    }
    if (panel.input) panel.input.disabled = true;
    if (panel.submit) panel.submit.disabled = true;
    const fill = el.panels.fill;
    if (fill.verse) fill.verse.textContent = copy('load.unavailable');
    toast(copy('load.failureToast'), 'error');
    if (window.console && console.warn) console.warn('[quiz] Could not load the question bank:', err);
  }

  function validBank(data) {
    if (!data || typeof data !== 'object') return false;
    const emojiOk = Array.isArray(data.emoji) && data.emoji.length > 0 &&
      data.emoji.every(function (q) { return q && q.emoji && q.answer; });
    const fillOk = Array.isArray(data.fill) && data.fill.length > 0 &&
      data.fill.every(function (q) {
        return q && typeof q.sentence === 'string' && /_{2,}/.test(q.sentence) &&
          Array.isArray(q.options) && q.options.length >= 2 &&
          Number.isInteger(q.correctIndex) && q.correctIndex >= 0 && q.correctIndex < q.options.length;
      });
    return emojiOk && fillOk;
  }

  async function loadBank() {
    const res = await fetch(DATA_URL, { cache: 'no-store' });
    if (!res.ok) throw new Error(copy('load.httpError', { status: res.status }));
    const data = await res.json();
    if (!validBank(data)) throw new Error(copy('load.invalidBank'));
    bank.emoji = data.emoji.slice();
    bank.fill = data.fill.slice();
    loaded = true;
  }

  /* ---------------- 事件 ---------------- */
  function bindEvents() {
    el.tabs.forEach(function (tab) {
      tab.addEventListener('click', function () { setMode(tab.getAttribute('data-mode')); });
    });

    const emoji = el.panels.emoji;
    if (emoji.form) emoji.form.addEventListener('submit', submitEmoji);
    if (emoji.continueBtn) emoji.continueBtn.addEventListener('click', continueEmoji);

    const fill = el.panels.fill;
    if (fill.options) {
      fill.options.addEventListener('click', function (event) {
        const btn = event.target.closest('.qz-opt');
        if (!btn) return;
        answerFill(Number(btn.getAttribute('data-index')));
      });
    }

    Object.keys(el.panels).forEach(function (mode) {
      const panel = el.panels[mode];
      if (panel.share) {
        panel.share.addEventListener('click', function () { doShare(mode); });
      }
      if (panel.again) {
        panel.again.addEventListener('click', function () {
          startRound(mode);
          const target = mode === 'fill' ? $('.qz-opt', el.panels[mode].options) : el.panels[mode].input;
          if (target) { try { target.focus({ preventScroll: true }); } catch (e) {} }
          try { el.panels[mode].card.scrollIntoView({ block: 'center', behavior: reduceMotion() ? 'auto' : 'smooth' }); } catch (e) {}
        });
      }
    });

    // 切到后台时别让计时器白跑
    document.addEventListener('visibilitychange', function () {
      if (document.hidden) stopClock();
      else if (activeMode === 'fill') startClock();
    });
  }

  /* ---------------- 启动 ---------------- */
  async function boot() {
    const ui = window.RM && window.RM.ui;
    if (ui && ui.bindChrome) ui.bindChrome();

    const resultLabel = window.RM.copy('quiz.result.title', '');
    Object.keys(el.panels).forEach(function (mode) {
      const result = el.panels[mode].result;
      if (!result) return;
      result.setAttribute('tabindex', '-1');
      result.setAttribute('role', 'region');
      result.setAttribute('aria-label', resultLabel);
    });

    bindEvents();
    paintRail();

    try {
      await loadBank();
    } catch (err) {
      showLoadError(err);
      return;
    }

    MODE_META.emoji.total = Math.min(ROUND, bank.emoji.length);
    MODE_META.fill.total = Math.min(ROUND, bank.fill.length);
    const bankQty = document.querySelectorAll('[data-bank]');
    for (let i = 0; i < bankQty.length; i++) bankQty[i].textContent = String(bank.emoji.length);
    setMode('emoji');
  }

  /* 给 .render/quiz-check.mjs 这样的一次性自测脚本留一个小接口，
   * 不影响页面行为；线上也没有别的地方调用它。 */
  window.RM = window.RM || {};
  window.RM.quiz = {
    storageKey: STORE_KEY,
    rounds: rounds,
    bank: bank,
    meta: MODE_META,
    normalizeAnswer: normalize,
    acceptList: acceptList,
    isAnswerRight: isAnswerRight,
    readRecords: readRecords,
    shareText: shareText,
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
