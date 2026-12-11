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
 * /api/me 暂不可用时不阻塞页面：user() 返回带默认昵称的占位身份，id 0 不是后端编号。
 *
 * 对外（window.RM.auth）：
 *   token() / user() / isLoggedIn() / login(returnTo?) / loginUrl(returnTo?)
 *   / logout() / requireLogin({reason}) / onChange(fn) / handleRedirect()
 *   onChange 回调、document 上的 'rm:auth' 事件都会在登录状态变化时触发。
 * ========================================================================== */
(function () {
  'use strict';
  const CFG = window.RM;
  const A = CFG.AUTH;
  const copy = function (path) { return typeof CFG.copy === 'function' ? CFG.copy(path, '') : ''; };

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

  /* 还没有拿到真实身份时返回一个只读占位对象，**不要写进 user**：
   * 写进去会让 refreshMe() 的 `if (user && !force)` 把占位当成真实身份，
   * 一次 /api/me 抖动就会把昵称永久锁死成默认值。 */
  const GUEST = { id: 0, get name() { return copy('auth.reader'); }, role: 'reader' };

  function current() {
    if (!isLoggedIn()) return null;
    return user || GUEST;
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

    /* 登录回跳成功：进度条走满后隐藏，并给一句友好提示（身份卡随后由 paintAuth 刷新） */
    if (window.RM.ui) {
      if (window.RM.ui.progress) { try { window.RM.ui.progress.finish(); } catch (e) {} }
      if (!hadToken && window.RM.ui.toast) {
        try { window.RM.ui.toast(copy('auth.signedIn'), 'ok'); } catch (e) {}
      }
    }
    return true;
  }

  /* ---------- 契约外扩展：尽力拿一次「我是谁」，拿不到就静默忽略 ---------- */
  /* 后端 /api/me 返回 { id, uid, name, permissions, role }；展示站只用 id / name
   * 来显示昵称、读「我的投稿」。审核在后端后台做（/admin/review-post、
   * /admin/review-comment），前端不判定审核身份，role 一律按「投稿人」处理。 */
  let mePromise = null;
  let meFailedAt = 0;

  async function refreshMe(force) {
    if (!token()) return null;
    if (user && !force) return user;
    /* 失败后 15 秒内不重复打 /api/me（页面里多处会调 me()），
     * 但过了 TTL 允许重试，不会像旧实现那样一次失败就永久锁死。 */
    if (!force && meFailedAt && Date.now() - meFailedAt < 15000) return null;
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
        user = {
          id: id > 0 ? id : 0,
          get name() { return typeof payload.name === 'string' && payload.name ? payload.name : copy('auth.reader'); },
          /* 展示站只有「投稿人」一种身份，role 恒为 reader（供账号卡展示用） */
          role: 'reader',
        };
        meFailedAt = 0;
        emit();
        return user;
      } catch (e) {
        meFailedAt = Date.now();
        return null;
      }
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
    /* 进度条：跳转前显示并持续，回跳成功后由 handleRedirect() 收尾 */
    if (window.RM.ui && window.RM.ui.progress) {
      try { window.RM.ui.progress.start(); } catch (e) {}
    }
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
    const reason = o.reason || copy('auth.needLogin');
    if (window.RM.ui && window.RM.ui.toast) {
      window.RM.ui.toast(reason, 'warn');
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
    login: login,
    loginUrl: loginUrl,
    logout: logout,
    requireLogin: requireLogin,
    onChange: onChange,
    handleRedirect: handleRedirect,
  };
})();