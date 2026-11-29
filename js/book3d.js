/* ==========================================================================
 * book3d.js —— 首屏那本立体的书
 *
 * 造型全在 CSS（page-home.css 的 .book3d*）：一个六面的书立方。
 * 这个文件负责：
 *   1) 三种动态状态自动轮换：闭合立着 → 摊开变大 → 翻页往返 → 闭合 …
 *      （prefers-reduced-motion 下不自动轮换）
 *   2) pointer events 把上下左右拖动换算成 yaw / pitch
 *      （角度夹住、阻尼跟随、松手惯性、静止回弹）
 *   3) 轻点：闭合 ↔ 摊开；摊开后点左半页往回翻、点右半页往后翻
 *   4) 方向键旋转、Enter/Space 切换、PageUp/PageDown 翻页
 *   5) rAF 驱动，页面不可见或离开视口时全停；每帧只写 transform / class
 *
 * 书页（.book3d__sheet）由这里生成，index.html 不用改结构。
 * ========================================================================== */
(function () {
  'use strict';
  if (window.__RM_SHELL_TOP__) return;

  var root = document.querySelector('[data-book3d]');
  if (!root) return;
  var scene = root.querySelector('[data-book-scene]');
  var pivot = root.querySelector('[data-book-pivot]');
  if (!scene || !pivot) return;
  var book = pivot.querySelector('.book3d__book');
  if (!book) return;

  var mqReduce = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
  function reduce() { return !!(mqReduce && mqReduce.matches); }

  /* ---------------- 书页：在 .book3d__book 里生成，HTML 不动 ---------------- */
  var SHEETS = 4;
  var FLIPPED = -104;                 /* 翻到左边、落在翻开的封面上（和封面同角度，像真的压在封面上） */
  var sheets = [];
  for (var i = 0; i < SHEETS; i++) {
    var s = document.createElement('span');
    s.className = 'book3d__sheet';
    s.setAttribute('aria-hidden', 'true');
    s.style.setProperty('--i', String(i));
    s.style.setProperty('--sheet-z', 'calc(var(--bt-half) - ' + (2 + i * 0.7) + 'px)');
    book.appendChild(s);
    sheets.push(s);
  }
  function setSheet(i, angle, animate) {
    var sh = sheets[i];
    if (!sh) return;
    if (animate === false) sh.style.transition = 'none';
    sh.style.transform = 'translateZ(var(--sheet-z)) rotateY(' + angle + 'deg)';
    if (animate === false) {
      /* 强制读回一次 transform，确保下一步能恢复过渡（只在状态切换时发生） */
      void sh.offsetWidth;
      sh.style.transition = '';
    }
  }
  function setSheetBase() {
    var z = 'calc(var(--bt-half) - 2px)';
    for (var i = 0; i < SHEETS; i++) {
      void z;
    }
  }

  /* ---------------- 旋转参数 ---------------- */
  var REST = { yaw: 17, pitch: -7 };
  var OPEN_VIEW = { yaw: 5, pitch: -13 };     /* 摊开时更正面、更俯视 */
  var YAW_MIN = -48, YAW_MAX = 48;
  var PITCH_MIN = -34, PITCH_MAX = 22;
  var TAP_SLOP = 9;
  var TAP_MS = 700;

  var cur = { yaw: REST.yaw, pitch: REST.pitch, lift: 0 };
  var target = { yaw: REST.yaw, pitch: REST.pitch, lift: 0 };
  var vel = { yaw: 0, pitch: 0 };
  var drag = null;
  var inertia = false;
  var raf = 0;
  var lastTs = 0;
  var inView = true;
  var painted = { yaw: NaN, pitch: NaN, lift: NaN };
  var rect = null;

  /* ---------------- 三态 ---------------- */
  var PHASE_MS = { closed: 5200, open: 3400, flip: 6200 };
  var phase = 'closed';          /* closed | open | flip */
  var phaseT = 0;
  var pageIndex = 0;             /* 已经翻到左边的页数 0..SHEETS */
  var flipStepT = 0;             /* 翻页节拍 */
  var flipDir = 1;               /* 1 = 往左翻，-1 = 往右翻回 */
  var autoOn = !reduce();
  var userLock = false;          /* 用户点过 / 拖过以后不再自动轮换 */

  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
  function now() { return (window.performance && performance.now) ? performance.now() : Date.now(); }

  function apply() {
    var y = Math.round(cur.yaw * 100) / 100;
    var p = Math.round(cur.pitch * 100) / 100;
    var l = Math.round(cur.lift * 100) / 100;
    if (y === painted.yaw && p === painted.pitch && l === painted.lift) return;
    painted.yaw = y; painted.pitch = p; painted.lift = l;
    pivot.style.transform =
      'translateY(' + l + 'px) rotateX(' + p + 'deg) rotateY(' + y + 'deg)';
  }

  function paintPages() {
    /* 翻到左边的页一点点错开，形成能看见纸边的扇面 */
    for (var i = 0; i < SHEETS; i++) {
      setSheet(i, i < pageIndex ? FLIPPED - i * 2 : 0);
    }
  }

  function hint() {
    var text = phase === 'closed'
      ? '立体的书本模型：闭合立着。按住拖动或用方向键旋转，轻点或按回车摊开。'
      : '立体的书本模型：已摊开。拖动可旋转，点左右半页前后翻页，点书缝或按回车合上。';
    root.setAttribute('aria-label', text);
  }

  function setPhase(next) {
    if (next === phase && next !== 'flip') return;
    phase = next;
    phaseT = 0;
    flipStepT = 0;
    flipDir = 1;
    root.classList.toggle('is-open', next !== 'closed');
    root.classList.toggle('is-flipping', next === 'flip');
    root.classList.toggle('is-closed', next === 'closed');
    root.setAttribute('aria-pressed', next === 'closed' ? 'false' : 'true');
    if (next === 'closed') {
      pageIndex = 0;
      flipDir = 1;
      paintPages();
      target.yaw = REST.yaw; target.pitch = REST.pitch;
    } else {
      if (next === 'open') pageIndex = 0;
      paintPages();
      target.yaw = OPEN_VIEW.yaw; target.pitch = OPEN_VIEW.pitch;
    }
    hint();
    start();
  }

  function autoTick(dt) {
    if (!autoOn || userLock || reduce()) return;
    phaseT += dt;
    if (phase === 'flip') {
      /* 翻页往返：每 620ms 走一页，翻到头再往回翻 */
      flipStepT += dt;
      if (flipStepT >= 620) {
        flipStepT = 0;
        if (flipDir > 0 && pageIndex >= SHEETS) flipDir = -1;
        else if (flipDir < 0 && pageIndex <= 0) flipDir = 1;
        pageIndex += flipDir;
        paintPages();
      }
      if (phaseT < PHASE_MS.flip) return;
      setPhase('closed');
      return;
    }
    if (phaseT < PHASE_MS[phase]) return;
    if (phase === 'closed') setPhase('open');
    else setPhase('flip');
  }

  /* ---------------- 旋转循环 ---------------- */
  function start() {
    if (raf || !inView || document.hidden) return;
    lastTs = 0;
    raf = requestAnimationFrame(frame);
  }
  function stop() {
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
  }

  function frame(ts) {
    raf = 0;
    var dt = lastTs ? Math.min(48, ts - lastTs) : 16;
    lastTs = ts;
    var k = 1 - Math.pow(0.86, dt / 16);

    if (drag) {
      cur.yaw = target.yaw;
      cur.pitch = target.pitch;
      cur.lift = target.lift;
    } else {
      if (inertia) {
        target.yaw = clamp(target.yaw + vel.yaw * (dt / 16), YAW_MIN, YAW_MAX);
        target.pitch = clamp(target.pitch + vel.pitch * (dt / 16), PITCH_MIN, PITCH_MAX);
        var damp = Math.pow(0.93, dt / 16);
        vel.yaw *= damp;
        vel.pitch *= damp;
        if (Math.abs(vel.yaw) < 0.05 && Math.abs(vel.pitch) < 0.05) {
          vel.yaw = 0; vel.pitch = 0;
          inertia = false;
        }
      }
      cur.yaw += (target.yaw - cur.yaw) * k;
      cur.pitch += (target.pitch - cur.pitch) * k;
      cur.lift += (target.lift - cur.lift) * k;
    }

    autoTick(dt);
    apply();

    var settling =
      Math.abs(target.yaw - cur.yaw) > 0.03 ||
      Math.abs(target.pitch - cur.pitch) > 0.03 ||
      Math.abs(target.lift - cur.lift) > 0.03;
    var autoing = autoOn && !userLock && !reduce();
    if ((settling || inertia || drag || autoing) && inView && !document.hidden) {
      raf = requestAnimationFrame(frame);
    } else {
      lastTs = 0;
    }
  }

  function lockAuto() {
    if (!userLock) {
      userLock = true;
      root.classList.remove('is-flipping');
      if (phase === 'flip') phase = 'open';
    }
  }

  /* ---------------- 拖动 / 滑动 ---------------- */
  function onDown(e) {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (drag) return;
    rect = scene.getBoundingClientRect();
    drag = { id: e.pointerId, x: e.clientX, y: e.clientY, t: now(), moved: 0 };
    lockAuto();
    inertia = false;
    vel.yaw = 0; vel.pitch = 0;
    target.lift = -2;
    root.classList.add('is-dragging');
    try { scene.setPointerCapture(e.pointerId); } catch (err) { /* 老浏览器忽略 */ }
    start();
  }

  function onMove(e) {
    if (!drag || e.pointerId !== drag.id) return;
    var dx = e.clientX - drag.x;
    var dy = e.clientY - drag.y;
    if (!dx && !dy) return;
    drag.moved += Math.abs(dx) + Math.abs(dy);
    drag.x = e.clientX;
    drag.y = e.clientY;
    target.yaw = clamp(target.yaw + dx * 0.42, YAW_MIN, YAW_MAX);
    target.pitch = clamp(target.pitch - dy * 0.34, PITCH_MIN, PITCH_MAX);
    vel.yaw = dx * 0.42 * 0.55;
    vel.pitch = -dy * 0.34 * 0.55;
    if (reduce()) {
      cur.yaw = target.yaw;
      cur.pitch = target.pitch;
      apply();
    } else {
      start();
    }
    if (e.cancelable) e.preventDefault();
  }

  function onUp(e) {
    if (!drag || e.pointerId !== drag.id) return;
    var wasTap = drag.moved < TAP_SLOP && (now() - drag.t) < TAP_MS;
    var tapX = e.clientX;
    drag = null;
    root.classList.remove('is-dragging');
    target.lift = 0;
    try { scene.releasePointerCapture(e.pointerId); } catch (err) { /* 忽略 */ }

    if (wasTap) {
      handleTap(tapX);
      return;
    }
    if (reduce()) {
      cur.yaw = target.yaw;
      cur.pitch = target.pitch;
      cur.lift = 0;
      apply();
      return;
    }
    if (Math.abs(vel.yaw) > 0.12 || Math.abs(vel.pitch) > 0.12) inertia = true;
    else { vel.yaw = 0; vel.pitch = 0; }
    start();
  }

  function onCancel(e) {
    if (!drag || e.pointerId !== drag.id) return;
    drag = null;
    root.classList.remove('is-dragging');
    target.lift = 0;
    vel.yaw = 0; vel.pitch = 0;
    if (reduce()) { cur.lift = 0; apply(); } else start();
  }

  /* ---------------- 轻点：切换 / 翻页 ---------------- */
  function handleTap(x) {
    lockAuto();
    if (phase === 'closed') {
      setPhase('open');
      return;
    }
    var bb = rect || scene.getBoundingClientRect();
    var rel = bb.width > 0 ? (x - bb.left) / bb.width : 0.5;
    if (rel < 0.5) {
      if (pageIndex > 0) { pageIndex--; paintPages(); }
      else setPhase('closed');
    } else if (pageIndex < SHEETS) {
      pageIndex++;
      paintPages();
    }
    start();
  }

  /* ---------------- 键盘 ---------------- */
  function onKey(e) {
    var step = e.shiftKey ? 12 : 6;
    var handled = true;
    switch (e.key) {
      case 'ArrowLeft':
        if (phase !== 'closed') { lockAuto(); if (pageIndex > 0) { pageIndex--; paintPages(); } }
        else target.yaw = clamp(target.yaw - step, YAW_MIN, YAW_MAX);
        break;
      case 'ArrowRight':
        if (phase !== 'closed') { lockAuto(); if (pageIndex < SHEETS) { pageIndex++; paintPages(); } }
        else target.yaw = clamp(target.yaw + step, YAW_MIN, YAW_MAX);
        break;
      case 'ArrowUp':    target.pitch = clamp(target.pitch + step, PITCH_MIN, PITCH_MAX); break;
      case 'ArrowDown':  target.pitch = clamp(target.pitch - step, PITCH_MIN, PITCH_MAX); break;
      case 'PageUp':     lockAuto(); if (pageIndex > 0) { pageIndex--; paintPages(); } break;
      case 'PageDown':   lockAuto(); if (pageIndex < SHEETS) { pageIndex++; paintPages(); } break;
      case 'Enter':
      case ' ':
      case 'Spacebar':
        lockAuto();
        setPhase(phase === 'closed' ? 'open' : 'closed');
        break;
      case 'Home':
        lockAuto();
        pageIndex = 0;
        paintPages();
        setPhase('closed');
        target.yaw = REST.yaw;
        target.pitch = REST.pitch;
        break;
      default:
        handled = false;
    }
    if (!handled) return;
    e.preventDefault();
    if (reduce()) {
      cur.yaw = target.yaw;
      cur.pitch = target.pitch;
      cur.lift = 0;
      apply();
    } else {
      start();
    }
  }

  /* ---------------- 可见性 / 减动效 ---------------- */
  function sync() {
    if (!inView || document.hidden) stop();
    else start();
  }

  var io = 'IntersectionObserver' in window
    ? new IntersectionObserver(function (entries) {
        inView = entries[0].isIntersecting;
        sync();
      }, { threshold: 0.01 })
    : null;
  if (io) io.observe(root);

  document.addEventListener('visibilitychange', sync);

  var rt = 0;
  window.addEventListener('resize', function () {
    rect = null;
    clearTimeout(rt);
    rt = setTimeout(function () { rect = scene.getBoundingClientRect(); }, 180);
  }, { passive: true });

  if (mqReduce) {
    var onMq = function () {
      if (reduce()) {
        autoOn = false;
        stop();
        setPhase('closed');
        cur.yaw = REST.yaw; cur.pitch = REST.pitch; cur.lift = 0;
        target.yaw = REST.yaw; target.pitch = REST.pitch; target.lift = 0;
        apply();
      } else {
        autoOn = !userLock;
        sync();
      }
    };
    if (mqReduce.addEventListener) mqReduce.addEventListener('change', onMq);
    else if (mqReduce.addListener) mqReduce.addListener(onMq);
  }

  scene.addEventListener('pointerdown', onDown);
  scene.addEventListener('pointermove', onMove, { passive: false });
  scene.addEventListener('pointerup', onUp);
  scene.addEventListener('pointercancel', onCancel);
  scene.addEventListener('lostpointercapture', onCancel);
  root.addEventListener('keydown', onKey);
  /* 轻点已经由 pointerup 处理；挡掉浏览器补发的 click，避免翻两次 */
  root.addEventListener('click', function (e) { e.preventDefault(); });

  /* 初始：闭合立着 */
  root.classList.add('is-closed');
  paintPages();
  apply();
  hint();
  sync();
})();