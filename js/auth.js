/* ==========================================================================
 * auth.js —— 登录状态
 *
 * 两条通道：
 *  - remote：跳后端 /login?redirect=<当前页>，回跳带 ?token=xxx；token 存 localStorage，
 *            按 config.AUTH.mode 决定随请求以 cookie / bearer / query 方式带上。
 *  - demo  ：不出网。公开页面只提供「投稿人」一种身份（填个代号就进），
 *            用来演示「登录后才能投稿、点赞」。审核人身份不在这一层：
 *            审核台在另一个地址，由 review.html 自己的脚本调用 demoLogin() 写进去。
 *
 * 对外：RM.auth.token() / user() / isLoggedIn() / isReviewer() / login() / logout()
 *       / demoLogin(role, name, label) / handleRedirect() / requireLogin({reason})
 *       / onChange(fn)
 * ========================================================================== */
(function () {
  'use strict';
  const CFG = window.RM;
  /* 后端根地址：支持 ?api= 本地联调覆盖（config.js 的 RM.apiBase） */
  const apiBase = function () {
    return typeof CFG.apiBase === 'function' ? CFG.apiBase() : String(CFG.API_BASE).replace(/\/$/, '');
  };
  const A = CFG.AUTH;

  const store = {
    get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch (e) {} },
    del(k) { try { localStorage.removeItem(k); } catch (e) {} },
  };

  let user = null;            // { id, name, role }
  const listeners = [];

  function emit() {
    listeners.forEach(function (fn) { try { fn(current()); } catch (e) {} });
    document.dispatchEvent(new CustomEvent('rm:auth', { detail: current() }));
  }

  function isDemo() { return CFG.SOURCE === 'demo'; }

  function readDemoUser() {
    const raw = store.get(A.demoRoleKey);
    if (!raw) return null;
    try {
      const u = JSON.parse(raw);
      if (u && u.role) return { id: u.id || 0, name: u.name || '观测员', role: u.role };
    } catch (e) {}
    return null;
  }

  function token() {
    return store.get(A.storageKey) || '';
  }

  function current() {
    if (isDemo()) return user;
    return user || (token() ? { id: 0, name: '已登录同学', role: 'reader', pending: true } : null);
  }

  /* ---------- 从回跳 URL 里取 token ---------- */
  function handleRedirect() {
    let url;
    try { url = new URL(location.href); } catch (e) { return false; }
    const t = url.searchParams.get(A.tokenParam);
    if (!t) return false;
    store.set(A.storageKey, t);
    // 同源部署时顺手写一份 cookie；跨域时浏览器会静默拒绝，不影响流程
    try {
      if (location.origin === new URL(apiBase()).origin) {
        document.cookie = A.cookieName + '=' + encodeURIComponent(t) +
          '; path=/; max-age=2592000; samesite=lax';
      }
    } catch (e) {}
    url.searchParams.delete(A.tokenParam);
    const clean = url.pathname + (url.search ? url.search : '') + (url.hash || '');
    try { history.replaceState(null, '', clean); } catch (e) {}
    return true;
  }

  /* ---------- remote：尽力拿一次「我是谁」（后端契约外，失败就忽略） ---------- */
  async function refreshRemote() {
    if (isDemo() || !token()) return null;
    try {
      const res = await fetch(apiBase() + '/api/me', {
        credentials: 'include',
        headers: { Accept: 'application/json' },
      });
      if (!res.ok) return null;
      const json = await res.json();
      if (json && json.ok && json.data) {
        user = {
          id: json.data.id || 0,
          name: json.data.name || '已登录同学',
          role: json.data.role === 'reviewer' ? 'reviewer' : 'reader',
        };
        emit();
      }
    } catch (e) { /* 后端没这个接口就跳过 */ }
    return user;
  }

  /* ---------- 登录 ---------- */
  function loginUrl(returnTo) {
    const redirect = returnTo || (location.href.split('#')[0]);
    return apiBase() + A.loginPath + '?redirect=' + encodeURIComponent(redirect);
  }

  function login(returnTo) {
    if (!isDemo()) {
      location.href = loginUrl(returnTo);
      return;
    }
    openDemoLogin();
  }

  function openDemoLogin() {
    if (!window.RM.ui || !window.RM.ui.modal) return;
    const body = document.createElement('div');
    body.className = 'login-form';
    body.innerHTML =
      '<label class="login-name"><span>观测员代号</span>' +
      '<input type="text" maxlength="16" placeholder="留空用「匿名观测员」" autocomplete="nickname"></label>' +
      '<button type="button" class="btn btn--primary btn--block" data-act="enter">进入观测站</button>' +
      '<p class="login-tip">演示模式：不会真的登录学校账号，也不会发出任何请求。登录后可以投稿、点赞、留言。</p>';

    const modal = window.RM.ui.modal({ title: '登录', body: body, tone: 'cyan' });
    const input = body.querySelector('.login-name input');
    function enter() {
      const name = (input && input.value.trim()) || '匿名观测员';
      demoLogin('reader', name, '投稿人');
      modal.close();
    }
    body.addEventListener('click', function (e) {
      if (e.target.closest('[data-act="enter"]')) enter();
    });
    if (input) {
      input.addEventListener('keydown', function (e) {
        if (e.key === 'Enter') { e.preventDefault(); enter(); }
      });
    }
  }

  /* role 由调用方决定：公开页面只传 'reader'；审核台（review.html）自己传 'reviewer'。
   * label 只用于提示文案，避免这里出现任何审核相关的字眼。 */
  function demoLogin(role, name, label) {
    user = {
      id: role === 'reviewer' ? 1 : 0,
      name: name || '匿名观测员',
      role: role === 'reviewer' ? 'reviewer' : 'reader',
    };
    store.set(A.demoRoleKey, JSON.stringify(user));
    emit();
    if (window.RM.ui && window.RM.ui.toast) {
      window.RM.ui.toast(user.name + '，已进入观测站 · ' + (label || '投稿人'), 'ok');
    }
    return user;
  }

  function logout() {
    store.del(A.storageKey);
    store.del(A.demoRoleKey);
    user = null;
    emit();
  }

  /* ---------- 需要登录的动作 ---------- */
  function requireLogin(opts) {
    const o = opts || {};
    return new Promise(function (resolve) {
      if (isLoggedIn()) return resolve(true);
      if (window.RM.ui && window.RM.ui.toast && o.reason) {
        window.RM.ui.toast(o.reason, 'warn');
      }
      if (!isDemo()) {
        login();
        return resolve(false);
      }
      if (!window.RM.ui || !window.RM.ui.modal) return resolve(false);
      const once = function (u) {
        if (u) {
          listeners.splice(listeners.indexOf(once), 1);
          resolve(true);
        }
      };
      listeners.push(once);
      openDemoLogin();
    });
  }

  function isLoggedIn() {
    return isDemo() ? !!user : !!token();
  }
  function isReviewer() {
    const u = current();
    return !!(u && u.role === 'reviewer');
  }
  function onChange(fn) {
    listeners.push(fn);
    return function () { const i = listeners.indexOf(fn); if (i >= 0) listeners.splice(i, 1); };
  }

  /* ---------- 初始化 ---------- */
  if (isDemo()) {
    user = readDemoUser();
  } else {
    handleRedirect();
    refreshRemote();
  }

  window.RM.auth = {
    token: token,
    user: current,
    isLoggedIn: isLoggedIn,
    isReviewer: isReviewer,
    isDemo: isDemo,
    login: login,
    loginUrl: loginUrl,
    logout: logout,
    demoLogin: demoLogin,
    requireLogin: requireLogin,
    onChange: onChange,
    handleRedirect: handleRedirect,
  };

})();
