/* 滚动只驱动这一个舞台：书脊为轴翻封面、两页舒展，再交还正常文档流。 */
(function () {
  'use strict';

  const hero = document.querySelector('[data-hero]');
  const track = document.getElementById('heroScroll');
  if (!hero || !track) return;
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)');
  const hint = hero.querySelector('.hero__hint');
  const feed = document.getElementById('feed');
  if (hint && feed) {
    hint.addEventListener('click', event => {
      if (reduce.matches || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      feed.focus({ preventScroll: true });
      feed.scrollIntoView({ block: 'start', behavior: 'smooth' });
    });
  }
  const smooth = (a, b, p) => {
    const t = Math.min(1, Math.max(0, (p - a) / (b - a)));
    return t * t * (3 - 2 * t);
  };
  const set = (name, val, unit = '') => hero.style.setProperty(name, val.toFixed(3) + unit);
  let raf = 0;
  let distance = 1;
  let travel = 1;
  let rise = 1;
  let peak = 1;

  function measure() {
    const view = document.documentElement;
    const narrow = view.clientWidth <= 700;
    distance = track.offsetHeight || 1;
    travel = narrow ? 0.08 : 0.12;
    rise = narrow ? 0.07 : 0.05;
    peak = narrow ? 1.5 : 1.35;
  }

  function paint() {
    raf = 0;
    if (reduce.matches) return;
    const p = Math.min(1, Math.max(0, window.scrollY / distance));
    const type = smooth(0.05, 0.3, p);
    const move = smooth(0.14, 0.62, p);
    const open = smooth(0.22, 0.58, p);
    const paper = smooth(0.62, 0.86, p);
    set('--type-o', 1 - type);
    set('--type-y', -27 * type, 'px');
    set('--sheet-back', -30 * move, 'px');
    set('--sheet-front', -16 * move, 'px');
    set('--sheet-o', 1 - smooth(0.16, 0.64, p));
    set('--cover-r', -165 * open, 'deg');
    set('--book-turn', 17 - 12 * move, 'deg');
    set('--book-lean', 3 - 3 * move, 'deg');
    set('--book-skew', 5 - 5 * move, 'deg');
    set('--book-s', 1 + peak * move);
    set('--book-x', -100 * travel * move, 'vw');
    set('--book-y', -100 * rise * move, 'svh');
    set('--book-o', 1 - paper);
    set('--spread-o', Math.min(1, paper * 1.8));
    set('--spread-push', 7 * paper, 'vw');
    set('--spread-lift', -46 * smooth(0.8, 0.99, p), 'svh');
    set('--crease-o', 1);
    const gone = p >= 1;
    /* 到末段时不再接收交互，但不隐藏舞台：页面随后自然把信息流推上来盖住它。 */
    hero.classList.toggle('is-gone', gone);
    hero.classList.toggle('is-open', p > .24);
    hero.inert = gone;
  }

  function schedule() {
    if (!raf && !reduce.matches) raf = requestAnimationFrame(paint);
  }

  function sync() {
    hero.classList.toggle('hero--scrolling', !reduce.matches);
    if (reduce.matches) {
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
      hero.removeAttribute('style');
      hero.classList.remove('is-gone');
      hero.inert = false;
      return;
    }
    measure();
    paint();
  }

  sync();
  window.addEventListener('scroll', schedule, { passive: true });
  window.addEventListener('resize', () => { measure(); schedule(); }, { passive: true });
  reduce.addEventListener('change', sync);
})();
