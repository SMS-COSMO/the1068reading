/* 内容默认可见；观察器只在进入视口时加轻微的位移。 */
(function () {
  'use strict';
  const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
  function reduce() { return motion.matches; }
  function reveal(root) {
    const items = (root || document).querySelectorAll('[data-reveal]');
    if (reduce() || !('IntersectionObserver' in window)) {
      items.forEach(el => el.classList.add('is-in'));
      return;
    }
    const observer = new IntersectionObserver(entries => {
      entries.forEach(entry => {
        if (!entry.isIntersecting) return;
        entry.target.classList.add('is-in');
        observer.unobserve(entry.target);
      });
    }, { threshold: 0.08 });
    items.forEach(el => observer.observe(el));
  }
  window.RM.fx = { reduce: reduce, reveal: reveal };
})();
