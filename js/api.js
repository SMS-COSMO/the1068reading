/* ==========================================================================
 * api.js —— 数据层（唯一出口）
 *
 * 页面里禁止直接写数据、禁止直接 fetch。所有读写都走这里，端点严格按
 * 仓库上级目录的 api_from_backend.md：
 *   GET  /api/post/latest?page=N           最新书评列表
 *   GET  /api/post/trending?page=N         最热书评列表
 *   GET  /api/post/{pid}                   书评详情
 *   GET  /api/user/{uid}                   用户详情
 *   GET  /api/user/{uid}/contents?page=N   用户发布的内容
 *   POST /api/post/publish                 发布书评
 *   POST /api/post/{pid}/comment           发布评论
 *   GET  /api/post/{pid}/like              书评点赞
 *   GET  /api/comment/{cid}/like           评论点赞
 *
 * 对外（window.RM.api）：
 *   API.feed({sort,page})          → {items: Post[], page, hasMore, total}
 *   API.getPost(pid)               → Post
 *   API.user(uid)                  → User
 *   API.userContents(uid, page)    → {items: (Post|Comment)[], page, hasMore, total}
 *   API.rankAll()                  → Post[]（按点赞数排，带 rank）
 *   API.stats()                    → 首页数字
 *   API.publishPost(payload)       → Post
 *   API.publishComment(pid, text)  → Comment
 *   API.likePost(pid) / likeComment(cid) → {liked:true}
 *   API.myPosts()                  → Post[]（本机记录过的投稿，含审核状态）
 *   API.review.queue/stats/decide  只有 review.html 注入 RM.REVIEW_API 后才可用
 *   API.onMessage(fn)              后端 message 统一通道（必须展示给用户）
 *   API.normalizePost / normalizeComment / normalizeUser / ApiError
 *
 * 后端响应的 message 一律走 emitMessage；失败一律抛 ApiError（带 status / code）。
 * ========================================================================== */
(function () {
  'use strict';
  const CFG = window.RM;
  const messageHandlers = [];
  /* 本机记录「从这台设备发出去的 pid」，只存编号、不存任何内容，用于回读详情。 */
  const MINE_KEY = 'rm-mine';

  /* ======================================================================
   * 错误与消息
   * ==================================================================== */
  class ApiError extends Error {
    constructor(message, status, code, payload) {
      super(message || '请求失败');
      this.name = 'ApiError';
      this.status = status || 0;
      this.code = code || '';
      this.payload = payload || null;
    }
  }

  function emitMessage(text, kind) {
    if (!text) return;
    messageHandlers.forEach(function (fn) { try { fn(text, kind || 'info'); } catch (e) {} });
  }
  function onMessage(fn) {
    messageHandlers.push(fn);
    return function () { const i = messageHandlers.indexOf(fn); if (i >= 0) messageHandlers.splice(i, 1); };
  }

  function httpMessage(status) {
    if (status === 400) return '请求格式有问题，请检查后再试';
    if (status === 401) return '需要先登录';
    if (status === 403) return '当前身份没有权限做这件事';
    if (status === 404) return '内容不存在，或已经被删除';
    if (status === 429) return '操作太频繁了，稍等一下';
    if (status >= 500) return '服务端开小差了，请稍后重试';
    return status ? '请求失败（HTTP ' + status + '）' : '请求失败';
  }

  /* ======================================================================
   * 请求：只有一条通道 —— API_BASE（可用 ?api= 本地联调覆盖）
   * ==================================================================== */
  function baseUrl() {
    return typeof CFG.apiBase === 'function' ? CFG.apiBase() : String(CFG.API_BASE).replace(/\/$/, '');
  }
  function baseLabel() {
    return baseUrl().replace(/^https?:\/\//, '');
  }

  async function request(path, opts) {
    opts = opts || {};
    let url = /^https?:/i.test(path) ? path : baseUrl() + path;
    const headers = { Accept: 'application/json' };
    const token = window.RM.auth ? window.RM.auth.token() : '';

    if (token && CFG.AUTH.mode === 'bearer') headers.Authorization = 'Bearer ' + token;
    if (token && CFG.AUTH.mode === 'query') {
      url += (url.indexOf('?') >= 0 ? '&' : '?') + 'token=' + encodeURIComponent(token);
    }
    const init = {
      method: opts.method || 'GET',
      headers: headers,
      credentials: 'include',
      cache: 'no-store',
    };
    if (opts.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(opts.body);
    }

    const remote = CFG.REMOTE || {};
    const retries = typeof opts.retries === 'number' ? opts.retries : (remote.retries || 0);
    const timeout = remote.timeout || 9000;
    let lastError = null;

    for (let attempt = 0; attempt <= retries; attempt++) {
      const ctrl = new AbortController();
      const timer = setTimeout(function () { ctrl.abort(); }, timeout);
      init.signal = ctrl.signal;
      try {
        const res = await fetch(url, init);
        clearTimeout(timer);
        const text = await res.text();
        let json = null;
        try { json = text ? JSON.parse(text) : null; } catch (e) { json = null; }

        /* 401 统一成「需要先登录」，页面据此弹登录引导 */
        if (res.status === 401) {
          if (json && json.message) emitMessage(json.message, 'error');
          throw new ApiError('需要先登录', 401, 'UNAUTHORIZED', json);
        }
        if (!json || typeof json.ok !== 'boolean') {
          throw new ApiError(res.ok ? '服务端返回了无法识别的数据' : httpMessage(res.status), res.status);
        }
        /* 契约：响应里只要有 message 就完整展示给用户 */
        if (json.message) emitMessage(json.message, json.ok ? 'ok' : 'error');
        if (!json.ok) throw new ApiError(json.message || httpMessage(res.status), res.status, '', json);
        return json.data;
      } catch (err) {
        clearTimeout(timer);
        const aborted = !!err && err.name === 'AbortError';
        const network = aborted || (err instanceof TypeError);
        lastError = aborted ? new ApiError('请求超时', 0, 'TIMEOUT') : err;
        if ((network || (err && err.status >= 500)) && attempt < retries) continue;
        if (network) {
          /* 后端连不上要给明确错误 + 后端地址，不要静默空页 */
          const hint = '连不上后端（' + baseLabel() + '），请稍后重试';
          emitMessage(hint, 'error');
          throw new ApiError(hint, 0, aborted ? 'TIMEOUT' : 'NETWORK');
        }
        throw lastError;
      }
    }
    throw lastError || new ApiError('请求失败');
  }

  /* ======================================================================
   * 分页
   * ==================================================================== */
  function clampPage(page) {
    const n = Math.floor(Number(page));
    if (!n || n < 1) return 1;
    return Math.min(n, CFG.MAX_PAGE);
  }
  function pageResult(items, page) {
    return {
      items: items,
      page: page,
      hasMore: page < CFG.MAX_PAGE && items.length >= CFG.PAGE_SIZE,
      total: null,
    };
  }

  /* ======================================================================
   * 归一化：把契约里的原始结构整理成页面用的结构
   * ==================================================================== */
  function normalizeBook(b) {
    b = b || {};
    return {
      name: b.name || '未命名书籍',
      isbn: b.isbn || '',
      author: b.author || '',
      publisher: b.publisher || '',
    };
  }

  function normalizeComment(raw) {
    raw = raw || {};
    const rs = raw.reviewStatus || {};
    return {
      id: raw.id,
      type: 'comment',
      content: raw.content || '',
      author: { id: raw.author && raw.author.id, name: (raw.author && raw.author.name) || '匿名' },
      time: Number(raw.time) || 0,
      likeCount: Number(raw.likeCount) || 0,
      liked: !!raw.liked,
      status: rs.pending ? 'pending' : (rs.approved === false ? 'rejected' : 'approved'),
      reviewStatus: { pending: !!rs.pending, approved: rs.approved !== false, reason: rs.reason || '' },
    };
  }

  function normalizePost(raw) {
    raw = raw || {};
    const rs = raw.reviewStatus || {};
    const status = rs.pending ? 'pending' : (rs.approved === false ? 'rejected' : 'approved');
    const books = (Array.isArray(raw.book) ? raw.book : (raw.book ? [raw.book] : [])).map(normalizeBook);
    const category = Array.isArray(raw.category) ? (raw.category[0] || '') : (raw.category || '');
    const galaxy = CFG.galaxyOf(category);
    const content = raw.content || raw.preview || '';
    return {
      id: raw.id,
      type: 'post',
      title: raw.title || '未命名行星',
      content: content,
      preview: raw.preview || String(content).slice(0, 50),
      author: {
        id: raw.author && raw.author.id,
        name: (raw.author && raw.author.name) || '匿名观测员',
      },
      time: Number(raw.time) || 0,
      category: category,
      galaxy: galaxy,
      books: books,
      book: books[0] || null,
      likeCount: Number(raw.likeCount) || 0,
      commentCount: Number(raw.commentCount) || (raw.comments ? raw.comments.length : 0),
      viewCount: Number(raw.viewCount) || 0,
      liked: !!raw.liked,
      comments: (raw.comments || []).map(normalizeComment),
      status: status,
      reviewStatus: { pending: !!rs.pending, approved: rs.approved !== false, reason: rs.reason || '' },
    };
  }

  function normalizeUser(raw) {
    raw = raw || {};
    const posts = Array.isArray(raw.posts) ? raw.posts : [];
    return {
      id: raw.id,
      name: raw.name || '匿名观测员',
      postCount: Number(raw.postCount) || 0,
      commentCount: Number(raw.commentCount) || 0,
      likeCount: Number(raw.likeCount) || 0,
      posts: posts.map(normalizePost),
    };
  }

  /* 用户发布内容里的 Content = BasicPost | Comment，按 type 分派 */
  function normalizeContent(raw) {
    if (!raw || typeof raw !== 'object') return null;
    if (raw.type === 'comment') return normalizeComment(raw);
    if (raw.type === 'post') return normalizePost(raw);
    /* 契约缺 type 时按字段兜底：有标题/预览的是书评 */
    return raw.title != null || raw.preview != null ? normalizePost(raw) : normalizeComment(raw);
  }

  /* ======================================================================
   * 读：列表 / 详情 / 用户 / 榜单 / 统计
   * ==================================================================== */
  async function feed(opts) {
    opts = opts || {};
    const sort = opts.sort === 'new' ? 'latest' : 'trending';
    const page = clampPage(opts.page);
    const data = await request('/api/post/' + sort + '?page=' + page);
    const items = (Array.isArray(data) ? data : []).map(normalizePost);
    return pageResult(items, page);
  }

  async function getPost(id) {
    const data = await request('/api/post/' + encodeURIComponent(id));
    return normalizePost(data);
  }

  async function user(uid) {
    const data = await request('/api/user/' + encodeURIComponent(uid));
    return normalizeUser(data);
  }

  async function userContents(uid, page) {
    const p = clampPage(page);
    const data = await request('/api/user/' + encodeURIComponent(uid) + '/contents?page=' + p);
    const items = (Array.isArray(data) ? data : []).map(normalizeContent).filter(Boolean);
    return pageResult(items, p);
  }

  /* 逐页取：单页失败只丢这一页（返回空），至少一页成功就有数据；
   * 全部失败才抛错，抛第一个真实错误，避免某一页 500/超时让整块白屏。 */
  async function readPages(pathFor) {
    const nums = [];
    for (let p = 1; p <= CFG.MAX_PAGE; p++) nums.push(p);
    const results = await Promise.all(nums.map(function (p) {
      return request(pathFor(p)).then(
        function (data) { return { data: data }; },
        function (err) { return { error: err }; }
      );
    }));
    const ok = results.filter(function (r) { return !r.error; });
    if (!ok.length) throw results[0].error;
    return ok.map(function (r) { return r.data; });
  }

  /* 总榜：读 trending 的前 5 页，按点赞数排，给「星榜」和「我的位置」用 */
  let rankCache = null;
  let rankCacheAt = 0;
  async function rankAll(force) {
    const now = Date.now();
    if (!force && rankCache && now - rankCacheAt < 30000) return rankCache;
    const pages = await readPages(function (p) { return '/api/post/trending?page=' + p; });
    const seen = {};
    const list = [];
    pages.forEach(function (data) {
      (Array.isArray(data) ? data : []).forEach(function (raw) {
        if (seen[raw.id]) return;
        seen[raw.id] = true;
        list.push(normalizePost(raw));
      });
    });
    list.sort(function (a, b) { return b.likeCount - a.likeCount || b.time - a.time || b.id - a.id; });
    const ranked = list.map(function (p, i) { p.rank = i + 1; return p; });
    rankCache = ranked;
    rankCacheAt = now;
    return ranked;
  }

  /* 首页数字：把契约里能拿到的 5 页拼起来算（最多 50 条，capped 表示这只是下限） */
  async function stats() {
    const pages = await readPages(function (p) { return '/api/post/latest?page=' + p; });
    const seen = {};
    let likes = 0;
    const authors = {};
    const byGalaxy = {};
    let count = 0;
    pages.forEach(function (data) {
      (Array.isArray(data) ? data : []).forEach(function (raw) {
        if (!raw || seen[raw.id]) return;
        seen[raw.id] = true;
        const p = normalizePost(raw);
        count++;
        likes += p.likeCount;
        if (p.author && p.author.name) authors[p.author.name] = true;
        byGalaxy[p.category] = (byGalaxy[p.category] || 0) + 1;
      });
    });
    return {
      posts: count,
      likes: likes,
      authors: Object.keys(authors).length,
      galaxies: Object.keys(byGalaxy).length,
      byGalaxy: byGalaxy,
      capped: count >= CFG.PAGE_SIZE * CFG.MAX_PAGE,
    };
  }

  /* ======================================================================
   * 写：投稿 / 评论 / 点赞
   * 401 由 request 统一抛 ApiError('需要先登录', 401)，页面据此引导登录。
   * ==================================================================== */
  async function publishPost(payload) {
    payload = payload || {};
    const body = {
      title: String(payload.title || '').trim(),
      category: [String(payload.category || '').trim()].filter(Boolean),
      book: (payload.book ? [payload.book] : (payload.books || [])).map(normalizeBook),
      content: String(payload.content || '').trim(),
    };
    if (!body.title) throw new ApiError('请填写推荐语标题', 400, 'VALIDATION');
    if (!body.category.length) throw new ApiError('请选择这颗行星所属的星系', 400, 'VALIDATION');
    if (!body.book.length || !body.book[0].name) throw new ApiError('请填写书名', 400, 'VALIDATION');
    if (body.content.length < 20) throw new ApiError('推荐语至少写 20 个字，不然行星点不亮', 400, 'VALIDATION');

    const data = await request('/api/post/publish', { method: 'POST', body: body });
    const post = normalizePost(data || {});
    if (post.id) trackMine(post.id);
    return post;
  }

  async function publishComment(pid, content) {
    const text = String(content || '').trim();
    if (!text) throw new ApiError('评论不能为空', 400, 'VALIDATION');
    const data = await request('/api/post/' + encodeURIComponent(pid) + '/comment', {
      method: 'POST',
      body: { content: text },
    });
    return normalizeComment(data || {});
  }

  async function likePost(pid) {
    await request('/api/post/' + encodeURIComponent(pid) + '/like');
    return { liked: true };
  }

  async function likeComment(cid) {
    await request('/api/comment/' + encodeURIComponent(cid) + '/like');
    return { liked: true };
  }

  /* ======================================================================
   * 我的投稿
   *
   * 优先用 /api/me 拿到自己的数字 UID，再用 /api/user/{uid}/contents 读回
   * 自己的全部内容（本人可见 pending / rejected），这样换设备也能看到；
   * /api/me 或用户内容接口不可用时，退回本机记录过的 pid（只存编号、不含内容）。
   * ==================================================================== */
  function mineIds() {
    try {
      const raw = JSON.parse(localStorage.getItem(MINE_KEY) || '[]');
      return Array.isArray(raw) ? raw : [];
    } catch (e) { return []; }
  }
  function trackMine(id) {
    if (!id) return;
    const ids = mineIds();
    if (ids.indexOf(id) < 0) {
      ids.push(id);
      try { localStorage.setItem(MINE_KEY, JSON.stringify(ids)); } catch (e) {}
    }
  }

  async function localPosts() {
    const ids = mineIds();
    if (!ids.length) return [];
    const results = await Promise.all(ids.map(function (id) {
      return getPost(id).then(function (p) { return p; }, function (err) { return { error: err }; });
    }));
    const posts = [];
    let firstError = null;
    results.forEach(function (r) {
      if (r && r.error) {
        const status = r.error.status || 0;
        /* 404/403 当成「这篇已经不在」，网络/5xx/401 要报给页面 */
        if (!firstError && (status === 0 || status === 401 || status >= 500)) firstError = r.error;
        return;
      }
      if (r) posts.push(r);
    });
    if (!posts.length && firstError) throw firstError;
    return posts.sort(function (a, b) { return b.time - a.time; });
  }

  async function myPosts() {
    const me = window.RM.auth && typeof window.RM.auth.me === 'function'
      ? await window.RM.auth.me().catch(function () { return null; })
      : null;

    if (me && me.id) {
      try {
        /* 逐页读到不满一页为止（最多 MAX_PAGE 页），避免每次都固定打 5 个请求 */
        const seen = {};
        const list = [];
        for (let p = 1; p <= CFG.MAX_PAGE; p++) {
          const data = await request('/api/user/' + encodeURIComponent(me.id) + '/contents?page=' + p);
          const rows = Array.isArray(data) ? data : [];
          rows.forEach(function (raw) {
            const item = normalizeContent(raw);
            if (!item || item.type !== 'post' || seen[item.id]) return;
            seen[item.id] = true;
            list.push(item);
          });
          if (rows.length < CFG.PAGE_SIZE) break;
        }
        /* 本机记录里可能有没落在前 5 页里的旧 pid，逐条补读 */
        const missing = mineIds().filter(function (id) { return !seen[id]; });
        if (missing.length) {
          const extra = await Promise.all(missing.map(function (id) {
            return getPost(id).catch(function () { return null; });
          }));
          extra.forEach(function (post) { if (post) list.push(post); });
        }
        return list.sort(function (a, b) { return b.time - a.time; });
      } catch (e) {
        /* 用户内容接口暂时读不到，回退本机记录 */
      }
    }

    return localPosts();
  }

  /* ======================================================================
   * 查书：百度百科代理（后端 /api/book，只读公开页面）
   * 返回原样 payload：{ok:true, items} 或 {ok:false, reason, message}；
   * 代理不存在 / 网络失败时返回 null，由页面显示「百科代理没接上」。
   * ==================================================================== */
  async function bookSearch(q) {
    const text = String(q == null ? '' : q).trim();
    if (!text) throw new ApiError('先输入书名、作者或 ISBN', 400, 'VALIDATION');

    const url = baseUrl() + '/api/book?q=' + encodeURIComponent(text);
    const ctrl = new AbortController();
    const timer = setTimeout(function () { ctrl.abort(); }, 9000);
    try {
      const res = await fetch(url, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        cache: 'no-store',
        signal: ctrl.signal,
      });
      /* 404 / 405 / 5xx：后端没有这个代理，或代理挂了 */
      if (res.status === 404 || res.status === 405 || res.status >= 500) return null;
      const type = String(res.headers.get('content-type') || '');
      if (type && type.indexOf('json') < 0) return null;
      const raw = await res.text();
      let json = null;
      try { json = raw ? JSON.parse(raw) : null; } catch (e) { json = null; }
      if (!json || typeof json.ok !== 'boolean') return null;
      return json;
    } catch (err) {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  /* ======================================================================
   * 审核（端点由后端 server/api/review/* 提供；只认 review.html 注入的
   * RM.REVIEW_API，公开页面的配置里没有这些路径）
   * ==================================================================== */
  function reviewApi() {
    const cfg = CFG.REVIEW_API;
    return cfg && typeof cfg === 'object' ? cfg : { enabled: false, queue: '', decide: '', stats: '' };
  }
  function reviewPath(key, page) {
    const cfg = reviewApi();
    if (!cfg.enabled) {
      throw new ApiError('后端还没有提供审核接口（见 api_from_backend.md），审核台暂时无法从线上拉取待审列表', 501, 'REVIEW_UNSUPPORTED');
    }
    const path = cfg[key];
    if (!path) {
      throw new ApiError('审核接口配置不完整（缺 ' + key + '），暂时无法在线审核', 501, 'REVIEW_UNSUPPORTED');
    }
    return String(path).replace('{page}', String(page || 1));
  }

  const review = {
    async queue(page) {
      const data = await request(reviewPath('queue', page));
      const list = Array.isArray(data) ? data : ((data && data.items) || []);
      return { items: list.map(normalizePost), total: (data && data.total) || list.length };
    },

    async stats() {
      return request(reviewPath('stats'));
    },

    async decide(id, approve, reason) {
      const ok = !!approve;
      if (!ok && !String(reason || '').trim()) throw new ApiError('驳回要写清原因，投稿人能看到', 400, 'VALIDATION');
      const path = reviewPath('decide').replace('{id}', encodeURIComponent(id));
      await request(path, {
        method: 'POST',
        body: ok ? { approve: true } : { approve: false, reason: String(reason).trim() },
      });
      return { approved: ok };
    },
  };

  /* ======================================================================
   * 导出
   * ==================================================================== */
  const API = {
    feed: feed,
    getPost: getPost,
    user: user,
    userContents: userContents,
    rankAll: rankAll,
    stats: stats,
    publishPost: publishPost,
    publishComment: publishComment,
    likePost: likePost,
    likeComment: likeComment,
    myPosts: myPosts,
    bookSearch: bookSearch,
    review: review,
    onMessage: onMessage,
    normalizePost: normalizePost,
    normalizeComment: normalizeComment,
    normalizeUser: normalizeUser,
    ApiError: ApiError,
  };

  window.RM.api = API;
})();