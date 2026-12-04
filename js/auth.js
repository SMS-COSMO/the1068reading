/* ==========================================================================
 * auth.js —— 登录状态
 *
 * 只有一条通道（真实后端），流程严格按 api_from_backend.md 的「鉴权」：
 *   1) login() 跳 {API_BASE}/login?redirect=<当前页>
 *   2) 登录完成后后端回跳 <当前页>?token=<token>
 *   3) handleRedirect() 把 token 存进 localStorage、清掉地址栏里的 token、
 *      同源部署时顺手写一份 client_token Cookie
 *   4) 后续请求由 api.js 带着 token（按 config.AUTH.mode：cookie / bearer / query）
 *
 * 契约里没有「用户资料」端点，所以：
 *   - /api/me 只作为契约外扩展「尽力拿一次」：404 / 失败静默忽略；
 *   - 拿不到也不阻塞页面，user() 返回 { id:0, name:'已登录同学', role:'reader' }，
 *     页面只读 name 做展示（id 0 仅表示「本机不知道」，不代表后端编号）。
 *
 * 对外（window.RM.auth）：
 *   token() / user() / isLoggedIn() / isReviewer() / login(returnTo?) / loginUrl(returnTo?)
 *   / logout() / requireLogin({reason}) / onChange(fn) / handleRedirect()
 *   onChange 回调、document 上的 'rm:auth' 事件都会在登录状态变化时触发。
 * ========================================================================== */
(function () {
  'use strict';
  const CFG = window.RM;
  const A = CFG.AUTH;

  const apiBase = function () {
    return typeof CFG.apiBase === 'function' ? CFG.apiBase() : String(CFG.API_BASE).replace(/\/$/, '');
  };

  const store = {
    get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch (e) {} },
    del(k) { try { localStorage.removeItem(k); } catch (e) {} },
  };

  /* 登录后的身份缓存：{ id, name, role }。没有 token 时 user() 一律返回 null。 */
  let user = null;
  const listeners = [];

  function token() {
    return store.get(A.storageKey) || '';
  }

  function isLoggedIn() {
    return !!token();
  }

  function current() {
    if (!isLoggedIn()) return null;
    if (!user) user = { id: 0, name: '已登录同学', role: 'reader' };
    return user;
  }

  function isReviewer() {
    const u = current();
    return !!(u && u.role === 'reviewer');
  }

  function emit() {
    listeners.forEach(function (fn) { try { fn(current()); } catch (e) {} });
    try {
      document.dispatchEvent(new CustomEvent('rm:auth', { detail: current() }));
    } catch (e) { /* 老 WebView 忽略 */ }
  }

  function escapeRe(s) {
    return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  /* ---------- 从回跳 URL 里取 token ----------
   * 正常形态是 <当前页>?token=xxx；也兼容后端把 token 拼在其它参数值后面
   * （例如重定向地址本来带 ?api=...，回跳变成 ?api=...?token=xxx）的情况。 */
  function readTokenFromSearch(search) {
    let t = '';
    try { t = new URL(location.href).searchParams.get(A.tokenParam) || ''; } catch (e) { t = ''; }
    if (!t) {
      const m = String(search || '').match(new RegExp('[?&]' + escapeRe(A.tokenParam) + '=([^&#]*)'));
      if (m) {
        try { t = decodeURIComponent(m[1]); } catch (e) { t = m[1]; }
      }
    }
    return t;
  }

  function handleRedirect() {
    let url;
    try { url = new URL(location.href); } catch (e) { return false; }
    const t = readTokenFromSearch(url.search);
    if (!t) return false;

    const hadToken = !!token();
    store.set(A.storageKey, t);
    user = null;

    /* 同源部署时顺手写一份 cookie；跨域时浏览器会静默拒绝，不影响流程 */
    try {
      if (location.origin === new URL(apiBase()).origin) {
        document.cookie = A.cookieName + '=' + encodeURIComponent(t) +
          '; path=/; max-age=2592000; samesite=lax';
      }
    } catch (e) {}

    /* 清掉地址栏里的 token（含被拼进其它参数值里的那种），避免刷新/分享时泄露 */
    let clean = url.search.replace(new RegExp('[?&]' + escapeRe(A.tokenParam) + '=[^&#]*', 'g'), '');
    clean = clean.replace(/\?&/g, '?').replace(/^&/, '?').replace(/&&/g, '&').replace(/[?&]$/, '');
    try { history.replaceState(null, '', url.pathname + clean + (url.hash || '')); } catch (e) {}

    if (!hadToken) setTimeout(emit, 0);
    return true;
  }

  /* ---------- 契约外扩展：尽力拿一次「我是谁」，拿不到就静默忽略 ---------- */
  /* 后端 /api/me 返回 { id, uid, name, permissions, role }；展示站用它显示昵称、
   * 读「我的投稿」，审核台再用 role / permissions 判断有没有 review 权限。 */
  let mePromise = null;

  async function refreshMe(force) {
    if (!token()) return null;
    if (user && !force) return user;
    if (mePromise) return mePromise;

    mePromise = (async function () {
      try {
        const headers = { Accept: 'application/json' };
        if (A.mode === 'bearer') headers.Authorization = 'Bearer ' + token();
        const res = await fetch(apiBase() + '/api/me', { credentials: 'include', headers: headers, cache: 'no-store' });
        if (!res.ok) return null;
        const json = await res.json();
        /* 兼容两种返回：{ ok:true, data:{...} } 或直接 {...} */
        const payload = json && json.data ? json.data : (json && json.ok === false ? null : json);
        if (!payload || typeof payload !== 'object') return null;
        const id = Number(payload.id != null ? payload.id : payload.uid);
        const permissions = Array.isArray(payload.permissions)
          ? payload.permissions.filter(function (x) { return typeof x === 'string'; })
          : [];
        user = {
          id: id > 0 ? id : 0,
          name: typeof payload.name === 'string' && payload.name ? payload.name : '已登录同学',
          role: (payload.role === 'reviewer' || permissions.indexOf('review') >= 0) ? 'reviewer' : 'reader',
          permissions: permissions,
        };
        emit();
        return user;
      } catch (e) { return null; }
    })();

    try {
      return await mePromise;
    } finally {
      mePromise = null;
    }
  }

  /* ---------- 登录 ---------- */
  function loginUrl(returnTo) {
    const redirect = returnTo || location.href;
    return apiBase() + A.loginPath + '?redirect=' + encodeURIComponent(redirect);
  }

  function login(returnTo) {
    location.href = loginUrl(returnTo);
  }

  function logout() {
    store.del(A.storageKey);
    user = null;
    /* 同源部署时把可读的会话 Cookie 也清掉；HttpOnly 的由后端会话决定，这里不影响流程 */
    try {
      if (location.origin === new URL(apiBase()).origin) {
        document.cookie = A.cookieName + '=; path=/; max-age=0; samesite=lax';
      }
    } catch (e) {}
    emit();
  }

  /* ---------- 需要登录的动作 ----------
   * 返回 Promise<boolean>：已登录 resolve(true)；未登录先 toast 原因、再跳后端登录，
   * resolve(false) 让调用页面直接 return（页面随后会被跳转）。 */
  async function requireLogin(opts) {
    const o = opts || {};
    if (isLoggedIn()) return true;
    if (window.RM.ui && window.RM.ui.toast && o.reason) {
      window.RM.ui.toast(o.reason, 'warn');
    }
    login();
    return false;
  }

  function onChange(fn) {
    listeners.push(fn);
    return function () { const i = listeners.indexOf(fn); if (i >= 0) listeners.splice(i, 1); };
  }

  /* ---------- 初始化 ---------- */
  handleRedirect();
  refreshMe();

  window.RM.auth = {
    token: token,
    user: current,
    me: refreshMe,
    isLoggedIn: isLoggedIn,
    isReviewer: isReviewer,
    login: login,
    loginUrl: loginUrl,
    logout: logout,
    requireLogin: requireLogin,
    onChange: onChange,
    handleRedirect: handleRedirect,
  };
})();