/* ==========================================================================
 * auth.js —— 登录状态
 *
 * 两条通道：
 *  - remote：跳后端 /login?redirect=<当前页>，回跳带 ?token=xxx；token 存 localStorage，
 *            按 config.AUTH.mode 决定随请求以 cookie / bearer / query 方式带上。
 *  - demo  ：不出网。本地选一个身份（投稿人 / 审核人），存 localStorage，
 *            用来演示「登录后才能投稿、点赞、进审核台」。
 *
 * 对外：RM.auth.token() / user() / isLoggedIn() / isReviewer() / login() / logout()
 *       / handleRedirect() / requireLogin({reason}) → Promise<boolean>
 *       / onChange(fn)
 * ========================================================================== */
(function () {
  'use strict';
  const CFG = window.RM;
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
      if (location.origin === new URL(CFG.API_BASE).origin) {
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
      const res = await fetch(CFG.API_BASE.replace(/\/$/, '') + '/api/me', {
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
    return CFG.API_BASE.replace(/\/$/, '') + A.loginPath + '?redirect=' + encodeURIComponent(redirect);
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
    const roles = A.demoRoles;
    const body = document.createElement('div');
    body.className = 'login-roles';
    body.innerHTML = roles.map(function (r) {
      return '<button type="button" class="login-role" data-role="' + r.role + '">' +
        '<span class="login-role__name">' + r.name + '</span>' +
        '<span class="login-role__desc">' + r.desc + '</span>' +
        '</button>';
    }).join('') +
      '<label class="login-name"><span>观测员代号</span>' +
      '<input type="text" maxlength="16" placeholder="留空用默认名字" autocomplete="nickname"></label>' +
      '<p class="login-tip">演示模式：不会真的登录希悦校园，也不会发出任何请求。</p>';

    const modal = window.RM.ui.modal({ title: '选择身份', body: body, tone: 'cyan' });
    body.addEventListener('click', function (e) {
      const btn = e.target.closest('[data-role]');
      if (!btn) return;
      const role = btn.getAttribute('data-role');
      const input = body.querySelector('.login-name input');
      const name = (input && input.value.trim()) || (role === 'reviewer' ? '值班观测员' : '匿名观测员');
      demoLogin(role, name);
      modal.close();
    });
  }

  function demoLogin(role, name) {
    user = {
      id: role === 'reviewer' ? 1 : 0,
      name: name || (role === 'reviewer' ? '值班观测员' : '匿名观测员'),
      role: role === 'reviewer' ? 'reviewer' : 'reader',
    };
    store.set(A.demoRoleKey, JSON.stringify(user));
    emit();
    if (window.RM.ui && window.RM.ui.toast) {
      window.RM.ui.toast(user.name + '，已进入观测站 · ' + (user.role === 'reviewer' ? '审核人' : '投稿人'), 'ok');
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
