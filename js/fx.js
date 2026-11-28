/* ==========================================================================
 * fx.js —— 视效层
 *
 * 星野画布 / 进场揭示 / 飞船沿轨迹航行 / 数字滚动
 * 规则：所有动效都要尊重 prefers-reduced-motion；页面隐藏或画布离开视口时暂停。
 * ========================================================================== */
(function () {
  'use strict';
  const mqReduce = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
  function reduce() { return !!(mqReduce && mqReduce.matches); }

  /* ======================================================================
   * 星野：分层视差 + 闪烁 + 偶发流星
   * ==================================================================== */
  function starfield(canvas, opts) {
    if (!canvas) return { destroy: function () {} };
    opts = opts || {};
    const ctx = canvas.getContext('2d');
    const small = window.innerWidth < 640;
    const density = (opts.density || 0.00022) * (small ? 0.55 : 1); // 每平方像素的星数
    const maxStars = Math.round((opts.max || 260) * (small ? 0.6 : 1));
    const parallax = opts.parallax == null ? 0.35 : opts.parallax;
    const hueBias = opts.hue || 210;

    let dpr = 1, w = 0, h = 0, stars = [], shoots = [], raf = 0, visible = true, last = 0, scrollY = 0;

    function resize() {
      const rect = canvas.getBoundingClientRect();
      dpr = Math.min(2, window.devicePixelRatio || 1);
      w = Math.max(1, Math.round(rect.width));
      h = Math.max(1, Math.round(rect.height));
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      build();
    }

    function build() {
      const n = Math.min(maxStars, Math.max(40, Math.round(w * h * density)));
      stars = [];
      for (let i = 0; i < n; i++) {
        const depth = Math.random();
        stars.push({
          x: Math.random() * w,
          y: Math.random() * h,
          r: 0.4 + depth * 1.5,
          a: 0.25 + Math.random() * 0.65,
          depth: depth,
          phase: Math.random() * Math.PI * 2,
          speed: 0.15 + Math.random() * 0.55,
          hue: hueBias + (Math.random() < 0.22 ? 40 : 0) - (Math.random() < 0.15 ? 60 : 0),
        });
      }
    }

    function spawnShoot() {
      const fromLeft = Math.random() < 0.5;
      shoots.push({
        x: fromLeft ? -40 : w + 40,
        y: Math.random() * h * 0.6,
        vx: (fromLeft ? 1 : -1) * (2.4 + Math.random() * 2.2),
        vy: 1.1 + Math.random() * 1.4,
        life: 1,
        len: 50 + Math.random() * 90,
      });
    }

    function draw(t) {
      const dt = last ? Math.min(48, t - last) : 16;
      last = t;
      ctx.clearRect(0, 0, w, h);

      const shift = (window.scrollY || 0) * parallax;
      for (let i = 0; i < stars.length; i++) {
        const s = stars[i];
        const twinkle = 0.55 + 0.45 * Math.sin(t * 0.0011 * s.speed * 3 + s.phase);
        const y = (s.y - shift * s.depth) % h;
        const yy = y < 0 ? y + h : y;
        ctx.globalAlpha = s.a * twinkle;
        ctx.fillStyle = 'hsl(' + s.hue + ' 90% ' + (78 + s.depth * 14) + '%)';
        ctx.beginPath();
        ctx.arc(s.x, yy, s.r, 0, Math.PI * 2);
        ctx.fill();
        if (s.r > 1.35) {
          ctx.globalAlpha = s.a * twinkle * 0.25;
          ctx.beginPath();
          ctx.arc(s.x, yy, s.r * 3.4, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      for (let i = shoots.length - 1; i >= 0; i--) {
        const sh = shoots[i];
        sh.x += sh.vx * (dt / 16);
        sh.y += sh.vy * (dt / 16);
        sh.life -= dt / 1100;
        if (sh.life <= 0) { shoots.splice(i, 1); continue; }
        const grad = ctx.createLinearGradient(sh.x, sh.y, sh.x - sh.vx * sh.len * 0.5, sh.y - sh.vy * sh.len * 0.5);
        grad.addColorStop(0, 'rgba(190,230,255,' + (0.9 * sh.life) + ')');
        grad.addColorStop(1, 'rgba(140,190,255,0)');
        ctx.strokeStyle = grad;
        ctx.lineWidth = 1.6;
        ctx.globalAlpha = 1;
        ctx.beginPath();
        ctx.moveTo(sh.x, sh.y);
        ctx.lineTo(sh.x - sh.vx * sh.len * 0.5, sh.y - sh.vy * sh.len * 0.5);
        ctx.stroke();
      }

      ctx.globalAlpha = 1;
      raf = requestAnimationFrame(draw);
      if (!shoots.length && Math.random() < 0.0016) spawnShoot();
    }

    function start() {
      if (raf) return;
      last = 0;
      raf = requestAnimationFrame(draw);
    }
    function stop() {
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
    }
    function sync() {
      if (!visible || document.hidden || reduce()) { stop(); return; }
      start();
    }

    resize();
    if (reduce()) {
      // 静态星野：画一次就停
      draw(performance.now());
      stop();
      ctx.clearRect(0, 0, w, h);
      const shift = (window.scrollY || 0) * parallax;
      stars.forEach(function (s) {
        const y = ((s.y - shift * s.depth) % h + h) % h;
        ctx.globalAlpha = s.a;
        ctx.fillStyle = 'hsl(' + s.hue + ' 90% 82%)';
        ctx.beginPath();
        ctx.arc(s.x, y, s.r, 0, Math.PI * 2);
        ctx.fill();
      });
      ctx.globalAlpha = 1;
    } else {
      sync();
    }

    const io = 'IntersectionObserver' in window ? new IntersectionObserver(function (entries) {
      visible = entries[0].isIntersecting;
      sync();
    }, { threshold: 0.01 }) : null;
    if (io) io.observe(canvas);

    document.addEventListener('visibilitychange', sync);
    let rt = 0;
    window.addEventListener('resize', function () {
      clearTimeout(rt);
      rt = setTimeout(function () { resize(); sync(); }, 180);
    });

    return {
      destroy: function () {
        stop();
        if (io) io.disconnect();
        document.removeEventListener('visibilitychange', sync);
        window.removeEventListener('resize', resize);
      },
      restart: function () { resize(); sync(); },
    };
  }

  /* ======================================================================
   * 进场揭示：给带 [data-reveal] 的元素加 .is-in
   * ==================================================================== */
  function reveal(root) {
    const scope = root || document;
    const items = Array.prototype.slice.call(scope.querySelectorAll('[data-reveal]'));
    if (!items.length) return;
    if (reduce() || !('IntersectionObserver' in window)) {
      items.forEach(function (el) { el.classList.add('is-in'); });
      return;
    }
    const io = new IntersectionObserver(function (entries) {
      entries.forEach(function (en) {
        if (!en.isIntersecting) return;
        const el = en.target;
        const delay = Number(el.getAttribute('data-reveal-delay') || 0);
        setTimeout(function () { el.classList.add('is-in'); }, delay);
        io.unobserve(el);
      });
    }, { threshold: 0.12, rootMargin: '0px 0px -8% 0px' });
    items.forEach(function (el) { io.observe(el); });
  }

  /* ======================================================================
   * 飞船沿 SVG 路径航行
   * ==================================================================== */
  function ship(pathEl, opts) {
    if (!pathEl) return { stop: function () {} };
    opts = opts || {};
    const node = opts.ship || null;
    const duration = opts.duration || 16000;
    const total = pathEl.getTotalLength();
    let raf = 0, t0 = 0, stopped = false;

    function place(p) {
      const at = pathEl.getPointAtLength(total * p);
      const ahead = pathEl.getPointAtLength(Math.min(total, total * p + 3));
      const angle = Math.atan2(ahead.y - at.y, ahead.x - at.x) * 180 / Math.PI;
      if (node) node.setAttribute('transform', 'translate(' + at.x.toFixed(2) + ' ' + at.y.toFixed(2) + ') rotate(' + angle.toFixed(2) + ')');
      return at;
    }

    if (reduce()) { place(0.12); return { stop: function () {} }; }

    place(0);
    function frame(ts) {
      if (stopped) return;
      if (!t0) t0 = ts;
      const p = ((ts - t0) / duration) % 1;
      place(p);
      raf = requestAnimationFrame(frame);
    }
    raf = requestAnimationFrame(frame);
    document.addEventListener('visibilitychange', function () {
      if (document.hidden) { cancelAnimationFrame(raf); raf = 0; }
      else if (!raf && !stopped) { t0 = 0; raf = requestAnimationFrame(frame); }
    });
    return { stop: function () { stopped = true; cancelAnimationFrame(raf); } };
  }

  /* ======================================================================
   * 数字滚动
   * ==================================================================== */
  function countUp(el, to, dur) {
    if (!el) return;
    const target = Number(to) || 0;
    if (reduce()) { el.textContent = String(target); return; }
    const start = performance.now();
    const from = 0;
    function frame(ts) {
      const p = Math.min(1, (ts - start) / (dur || 1200));
      const eased = 1 - Math.pow(1 - p, 3);
      el.textContent = String(Math.round(from + (target - from) * eased));
      if (p < 1) requestAnimationFrame(frame);
    }
    requestAnimationFrame(frame);
  }

  window.RM.fx = {
    reduce: reduce,
    starfield: starfield,
    reveal: reveal,
    ship: ship,
    countUp: countUp,
  };
})();
