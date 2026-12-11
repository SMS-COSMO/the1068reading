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
    /* 书盖翻开：滚动一点就开始翻，翻完就落到纸页上。 */
    const open = smooth(0.14, 0.4, p);
    /* 摊开的那一页：书盖翻开的同时，纸上就已经有字，不再留一段空白。 */
    const page = smooth(0.26, 0.44, p);
    /* 3D 书退场：纸上的字已经站住了，立体书随之淡出，两段动画交叉着交接。 */
    const fold = smooth(0.3, 0.5, p);
    /* 读完之后整页上移，把位置让给信息流。 */
    const lift = smooth(0.78, 0.99, p);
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
    set('--book-o', 1 - fold);
    set('--spread-o', page);
    set('--spread-lift', -46 * lift, 'svh');
    const gone = p >= 1;
    /* 到末段时不再接收交互，但不隐藏舞台：页面随后自然把信息流推上来盖住它。 */
    hero.classList.toggle('is-gone', gone);
    hero.classList.toggle('is-open', p > .2);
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
