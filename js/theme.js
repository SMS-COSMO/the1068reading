/* ==========================================================================
 * theme.js —— 浅色 / 深色切换（对齐后端 DarkModeToggle）
 *
 * 后端用 @nuxtjs/color-mode：html.dark 覆盖同一组 CSS 变量。
 * 展示站是纯静态，这里用 localStorage['rm-theme']（'light' | 'dark'）：
 *   - 页面 head 里内联的一小段脚本会先把 class 加上，避免刷新闪白；
 *   - 本文件负责注入顶栏按钮并处理切换。
 * ========================================================================== */
(function () {
  'use strict';
  const KEY = 'rm-theme';
  const root = document.documentElement;
  const RM = window.RM = window.RM || {};
  const copy = function (path) { return typeof RM.copy === 'function' ? RM.copy(path, '') : ''; };

  const SUN = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>';
  const MOON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5Z"/></svg>';

  function stored() {
    try {
      const v = localStorage.getItem(KEY);
      return v === 'dark' || v === 'light' ? v : '';
    } catch (e) { return ''; }
  }

  function apply(mode) {
    const dark = mode === 'dark';
    root.classList.toggle('dark', dark);
    try { localStorage.setItem(KEY, dark ? 'dark' : 'light'); } catch (e) { /* 隐私模式忽略 */ }
    const meta = document.querySelector('meta[name="theme-color"]');
    const paper = getComputedStyle(root).getPropertyValue('--paper').trim();
    if (meta && paper) meta.content = paper;
    document.querySelectorAll('.theme-btn').forEach(function (btn) {
      btn.setAttribute('aria-pressed', dark ? 'true' : 'false');
      const label = copy(dark ? 'theme.switchToLight' : 'theme.switchToDark');
      btn.setAttribute('aria-label', label);
      btn.title = label;
      btn.innerHTML = dark ? SUN : MOON;
    });
  }

  function current() {
    return root.classList.contains('dark') ? 'dark' : 'light';
  }

  function injectButton() {
    const bar = document.querySelector('.hud-bar');
    if (!bar || bar.querySelector('.theme-btn')) return;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'theme-btn';
    btn.addEventListener('click', function () {
      apply(current() === 'dark' ? 'light' : 'dark');
    });
    const auth = bar.querySelector('.js-auth, .auth-btn');
    if (auth && auth.parentNode === bar) bar.insertBefore(btn, auth);
    else bar.appendChild(btn);
    // 插入后再同步一次图标 / aria（apply() 在注入之前跑过）
    apply(current());
  }

  function boot() {
    apply(stored() || 'light');
    injectButton();
  }

  if (RM.contentReady) {
    RM.contentReady.then(function (ready) { if (ready) boot(); });
  } else if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot, { once: true });
  } else {
    boot();
  }

  RM.theme = { current: current, set: apply, toggle: function () { apply(current() === 'dark' ? 'light' : 'dark'); } };
})();
