/* ==========================================================================
 * api.js —— 数据层（唯一出口）
 *
 * 页面里禁止直接写数据、禁止直接 fetch。所有读写都走这里：
 *   API.feed({sort, page})        列表（approved 才进展示区）
 *   API.getPost(id)              详情
 *   API.rankAll()                总榜（含名次）
 *   API.publishPost(payload)     投稿
 *   API.publishComment(pid, txt) 评论
 *   API.likePost(pid) / likeComment(cid)
 *   API.stats()                  首页数字
 *   API.myPosts()                我的投稿（含审核状态）
 *   API.review.queue() / stats() / decide(id, approve, reason)
 *   API.onMessage(fn)            后端 message 统一通道（必须展示给用户）
 *
 * 两条通道：
 *   demo   —— 读 mock/api/feed.json，写操作存 localStorage，可离线演示
 *   remote —— 按 api_from_backend.md 请求真实后端
 * ========================================================================== */
(function () {
  'use strict';
  const CFG = window.RM;
  /* 数据通道只在 config.js 里判定：?type=test → demo，其它 → remote。
   * 页面/脚本一律用 RM.dataMode()，不要直接看 CFG.SOURCE。 */
  const dataMode = function () {
    if (typeof CFG.dataMode === 'function') return CFG.dataMode();
    return CFG.SOURCE === 'demo' ? 'demo' : 'remote';
  };
  const isDemo = function () { return dataMode() === 'demo'; };
  const messageHandlers = [];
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
    return '请求失败（HTTP ' + status + '）';
  }

  /* ======================================================================
   * remote 通道
   * ==================================================================== */
  async function request(path, opts) {
    opts = opts || {};
    /* RM.apiBase() 支持 ?api= 本地联调覆盖；默认就是 config.API_BASE */
    const base = typeof CFG.apiBase === 'function'
      ? CFG.apiBase()
      : String(CFG.API_BASE).replace(/\/$/, '');
    let url = /^https?:/.test(path) ? path : base + path;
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

    const retries = typeof opts.retries === 'number' ? opts.retries : CFG.REMOTE.retries;
    let lastError = null;

    for (let attempt = 0; attempt <= retries; attempt++) {
      const ctrl = new AbortController();
      const timer = setTimeout(function () { ctrl.abort(); }, CFG.REMOTE.timeout);
      init.signal = ctrl.signal;
      try {
        const res = await fetch(url, init);
        clearTimeout(timer);
        const text = await res.text();
        let json = null;
        try { json = text ? JSON.parse(text) : null; } catch (e) { json = null; }

        if (!json || typeof json.ok !== 'boolean') {
          throw new ApiError(res.ok ? '服务端返回了无法识别的数据' : httpMessage(res.status), res.status);
        }
        if (json.message) emitMessage(json.message, json.ok ? 'ok' : 'error');
        if (!json.ok) throw new ApiError(json.message || httpMessage(res.status), res.status, '', json);
        return json.data;
      } catch (err) {
        clearTimeout(timer);
        const aborted = err && err.name === 'AbortError';
        const network = aborted || (err instanceof TypeError);
        lastError = aborted ? new ApiError('请求超时，请检查网络', 0) : err;
        if ((network || (err.status >= 500)) && attempt < retries) continue;
        if (network) {
          /* 真实接口连不上时说清下一步怎么办，别只留一个空页面 */
          emitMessage('校园接口暂时连不上（' + (typeof CFG.apiBase === 'function' ? CFG.apiBase() : String(CFG.API_BASE)).replace(/^https?:\/\//, '') +
            '）。在地址后加 ?type=test 可以先用站内示例数据看完整效果。', 'error');
        }
        throw lastError;
      }
    }
    throw lastError || new ApiError('请求失败');
  }

  /* ======================================================================
   * demo 通道：数据 = feed.json + localStorage 覆盖层
   * ==================================================================== */
  function readState() {
    const base = { likes: [], clikes: [], posts: [], comments: {}, decisions: {}, seq: 3000 };
    let raw = null;
    try { raw = JSON.parse(localStorage.getItem(CFG.DEMO.storage) || 'null'); } catch (e) { raw = null; }
    if (!raw || typeof raw !== 'object') return base;
    return {
      likes: Array.isArray(raw.likes) ? raw.likes : [],
      clikes: Array.isArray(raw.clikes) ? raw.clikes : [],
      posts: Array.isArray(raw.posts) ? raw.posts : [],
      comments: raw.comments && typeof raw.comments === 'object' ? raw.comments : {},
      decisions: raw.decisions && typeof raw.decisions === 'object' ? raw.decisions : {},
      seq: typeof raw.seq === 'number' ? raw.seq : 3000,
    };
  }
  function writeState(state) {
    try { localStorage.setItem(CFG.DEMO.storage, JSON.stringify(state)); } catch (e) {}
  }
  function demoDelay() {
    const d = CFG.DEMO.delay || 0;
    return d ? new Promise(function (r) { setTimeout(r, d); }) : Promise.resolve();
  }

  /* feed.json 读不到时的兜底（比如 file:// 直接双击打开） */
  const FALLBACK_FEED = {
    schema: 1,
    activity: { name: 'COSMO 读书月', start: '2026-11-15', end: '2026-12-15' },
    users: [{ id: 1, name: '值班观测员' }],
    posts: [
      {
        type: 'post', id: 1001,
        reviewStatus: { pending: false, approved: true },
        title: '在《三体》里，我第一次对宇宙感到害怕',
        author: { id: 7, name: '第七排靠窗' },
        time: Date.now() - 3600 * 1000 * 5,
        category: ['科幻'],
        book: [{ name: '三体', isbn: '9787536692930', author: '刘慈欣', publisher: '重庆出版社' }],
        preview: '读到「不要回答」那段时是凌晨一点，我把手机扣在桌上，听见楼下空调外机的声音，忽然觉得头顶那片天空变得很薄。',
        content: '读到「不要回答」那段时是凌晨一点，我把手机扣在桌上，听见楼下空调外机的声音，忽然觉得头顶那片天空变得很薄。刘慈欣写的不是外星人，是人在绝对尺度面前的渺小与固执。合上书那晚我没敢关灯，倒不是因为怕，是因为我忽然意识到，我们所有的日常，其实都悬在一颗不大的行星上。',
        viewCount: 402, commentCount: 1, likeCount: 87, liked: false,
        comments: [{ type: 'comment', id: 90001, reviewStatus: { pending: false, approved: true }, author: { id: 3, name: '橘子汽水' }, time: Date.now() - 3600 * 1000 * 4, content: '同感，我读完那晚也失眠了。', likeCount: 6, liked: false }],
      },
      {
        type: 'post', id: 1002,
        reviewStatus: { pending: false, approved: true },
        title: '《活着》让我在早读课上哭了一小会儿',
        author: { id: 12, name: '借书卡' },
        time: Date.now() - 3600 * 1000 * 26,
        category: ['人文'],
        book: [{ name: '活着', isbn: '9787506365437', author: '余华', publisher: '作家出版社' }],
        preview: '本来只是随手翻翻，结果读到有庆输血那一段，我趴在桌上假装系鞋带，其实是在擦眼睛。',
        content: '本来只是随手翻翻，结果读到有庆输血那一段，我趴在桌上假装系鞋带，其实是在擦眼睛。余华几乎不用形容词，可越是这样，日子越疼。福贵最后牵着老牛说话，我忽然明白书名为什么叫「活着」而不是「活过」。',
        viewCount: 318, commentCount: 0, likeCount: 64, liked: false, comments: [],
      },
      {
        type: 'post', id: 1003,
        reviewStatus: { pending: false, approved: true },
        title: '曼彻斯特的雨下了一整本《百年孤独》',
        author: { id: 4, name: '晚自习的星图' },
        time: Date.now() - 3600 * 1000 * 50,
        category: ['小说'],
        book: [{ name: '百年孤独', isbn: '9787544253994', author: '加西亚·马尔克斯', publisher: '南海出版公司' }],
        preview: '第一次读是被那些人名劝退的，第二次读是在校车上，车窗外一直在下雨，忽然就进去了。',
        content: '第一次读是被那些人名劝退的，第二次读是在校车上，车窗外一直在下雨，忽然就进去了。马孔多被雨泡了四年多，我在校车上坐过了一站。故事的最后，家族的名字在风中重复，我想到自己家那些重复的名字、重复的脾气，忽然有点想笑。',
        viewCount: 276, commentCount: 0, likeCount: 51, liked: false, comments: [],
      },
      {
        type: 'post', id: 1004,
        reviewStatus: { pending: false, approved: true },
        title: '《自私的基因》把我对「我」的理解拆了',
        author: { id: 9, name: '银河系边缘' },
        time: Date.now() - 3600 * 1000 * 74,
        category: ['生化'],
        book: [{ name: '自私的基因', isbn: '9787508639573', author: '理查德·道金斯', publisher: '中信出版社' }],
        preview: '看到「我们只是DNA制造的一台生存机器」这句时，我坐在操场看台上，忽然不知道自己这半小时的烦恼算什么。',
        content: '看到「我们只是DNA制造的一台生存机器」这句时，我坐在操场看台上，忽然不知道自己这半小时的烦恼算什么。但它后半本又很温柔：人会反抗基因的独裁，这件事本身就是稀有的。那天我把奶茶喝完了才走，觉得做一台会心疼别人的机器，也挺好。',
        viewCount: 199, commentCount: 0, likeCount: 38, liked: false, comments: [],
      },
      {
        type: 'post', id: 1005,
        reviewStatus: { pending: false, approved: true },
        title: '《月亮与六便士》不是鼓励你辞职',
        author: { id: 6, name: '期末周战士' },
        time: Date.now() - 3600 * 1000 * 98,
        category: ['成长'],
        book: [{ name: '月亮与六便士', isbn: '9787532757824', author: '毛姆', publisher: '上海译文出版社' }],
        preview: '很多人拿这本书当励志故事，我读完只觉得害怕：他不是勇敢，他是没办法。',
        content: '很多人拿这本书当励志故事，我读完只觉得害怕：他不是勇敢，他是没办法。一个人被某种东西抓住之后，是会把身边的人都烫伤的。我不羡慕斯特里克兰，我只是记住了那句「满地都是六便士，他却抬头看见了月亮」，然后继续写我的作业。',
        viewCount: 154, commentCount: 0, likeCount: 29, liked: false, comments: [],
      },
      {
        type: 'post', id: 1006,
        reviewStatus: { pending: false, approved: true },
        title: '《万历十五年》像一份慢速的事故报告',
        author: { id: 15, name: '图书馆三层' },
        time: Date.now() - 3600 * 1000 * 122,
        category: ['历史'],
        book: [{ name: '万历十五年', isbn: '9787108009821', author: '黄仁宇', publisher: '生活·读书·新知三联书店' }],
        preview: '书里没有惊天动地的大事，全是琐碎的人事，可越看越冷。',
        content: '书里没有惊天动地的大事，全是琐碎的人事，可越看越冷。原来一个庞大的体系不是被一件事压垮的，是被无数件「本来可以」压垮的。黄仁宇写万历，写得像在写所有人上班的样子：制度不会忽然坏掉，只会一天天变钝。',
        viewCount: 132, commentCount: 0, likeCount: 21, liked: false, comments: [],
      },
    ],
  };

  let feedPromise = null;
  function loadFeed() {
    if (feedPromise) return feedPromise;
    feedPromise = fetch(CFG.DEMO.feed, { cache: 'no-cache' })
      .then(function (res) {
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.json();
      })
      .then(function (json) {
        if (!json || !Array.isArray(json.posts)) throw new Error('演示数据格式不正确');
        return json;
      })
      .catch(function () {
        emitMessage('演示数据没能加载，先用内置的几条示例顶上', 'warn');
        return FALLBACK_FEED;
      });
    return feedPromise;
  }

  function mergeDemo(feed) {
    const state = readState();
    const list = [];
    const byId = {};

    (feed.posts || []).forEach(function (p) {
      const copy = Object.assign({}, p, { comments: (p.comments || []).slice() });
      list.push(copy);
      byId[p.id] = copy;
    });
    (state.posts || []).forEach(function (p) {
      const copy = Object.assign({}, p, { comments: (p.comments || []).slice() });
      list.push(copy);
      byId[p.id] = copy;
    });

    Object.keys(state.decisions).forEach(function (pid) {
      const post = byId[pid];
      if (!post) return;
      const d = state.decisions[pid];
      post.reviewStatus = d.approved
        ? { pending: false, approved: true }
        : { pending: false, approved: false, reason: d.reason || '内容不符合推荐语要求' };
    });

    state.likes.forEach(function (pid) {
      const post = byId[pid];
      if (!post || post.liked) return;
      post.liked = true;
      post.likeCount = (post.likeCount || 0) + 1;
    });

    Object.keys(state.comments).forEach(function (pid) {
      const post = byId[pid];
      if (!post) return;
      (state.comments[pid] || []).forEach(function (c) {
        if (!post.comments.some(function (x) { return x.id === c.id; })) post.comments.push(c);
      });
      post.commentCount = post.comments.length;
    });

    state.clikes.forEach(function (cid) {
      list.forEach(function (post) {
        (post.comments || []).forEach(function (c) {
          if (c.id === cid && !c.liked) {
            c.liked = true;
            c.likeCount = (c.likeCount || 0) + 1;
          }
        });
      });
    });

    return list;
  }

  function demoAll() {
    return loadFeed().then(function (feed) {
      return mergeDemo(feed).map(normalizePost);
    });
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
    const rs = raw.reviewStatus || {};
    const status = rs.pending ? 'pending' : (rs.approved === false ? 'rejected' : 'approved');
    const books = (raw.book || []).map(normalizeBook);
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

  function sortPosts(list, sort) {
    const arr = list.slice();
    if (sort === 'new') {
      arr.sort(function (a, b) { return b.time - a.time || b.id - a.id; });
    } else {
      arr.sort(function (a, b) { return b.likeCount - a.likeCount || b.time - a.time; });
    }
    return arr;
  }

  /* ======================================================================
   * 读：列表 / 详情 / 榜单 / 统计
   * ==================================================================== */
  async function feed(opts) {
    opts = opts || {};
    const sort = opts.sort === 'new' ? 'new' : 'hot';
    const page = Math.max(1, Math.min(CFG.MAX_PAGE, Number(opts.page) || 1));
    const size = opts.pageSize || CFG.PAGE_SIZE;

    if (isDemo()) {
      await demoDelay();
      const all = await demoAll();
      const shown = all.filter(function (p) { return p.status === 'approved'; });
      const sorted = sortPosts(shown, sort);
      const items = sorted.slice((page - 1) * size, page * size);
      return { items: items, page: page, hasMore: page * size < sorted.length, total: sorted.length };
    }

    const path = '/api/post/' + (sort === 'new' ? 'latest' : 'trending') + '?page=' + page;
    const data = await request(path);
    const items = (Array.isArray(data) ? data : []).map(normalizePost);
    return {
      items: items,
      page: page,
      hasMore: page < CFG.MAX_PAGE && items.length >= size,
      total: null,
    };
  }

  async function getPost(id) {
    if (isDemo()) {
      await demoDelay();
      const all = await demoAll();
      const found = all.filter(function (p) { return String(p.id) === String(id); })[0];
      if (!found) throw new ApiError('这颗行星不存在，或已经被收回', 404);
      return found;
    }
    const data = await request('/api/post/' + encodeURIComponent(id));
    return normalizePost(data);
  }

  /* 总榜：展示区的「星榜」和「我的位置」共用 */
  let rankCache = null;
  let rankCacheAt = 0;
  async function rankAll(force) {
    const now = Date.now();
    if (!force && rankCache && now - rankCacheAt < 30000) return rankCache;
    let list = [];
    if (isDemo()) {
      const all = await demoAll();
      list = sortPosts(all.filter(function (p) { return p.status === 'approved'; }), 'hot');
    } else {
      const pages = await Promise.all([1, 2, 3, 4, 5].map(function (p) {
        return request('/api/post/trending?page=' + p).catch(function () { return []; });
      }));
      const seen = {};
      pages.forEach(function (data) {
        (Array.isArray(data) ? data : []).forEach(function (raw) {
          if (seen[raw.id]) return;
          seen[raw.id] = true;
          list.push(normalizePost(raw));
        });
      });
    }
    list = list.map(function (p, i) { p.rank = i + 1; return p; });
    rankCache = list;
    rankCacheAt = now;
    return list;
  }

  async function stats() {
    if (isDemo()) {
      const all = await demoAll();
      const approved = all.filter(function (p) { return p.status === 'approved'; });
      const authors = {};
      let likes = 0;
      approved.forEach(function (p) {
        likes += p.likeCount;
        authors[p.author.name] = true;
      });
      const byGalaxy = {};
      approved.forEach(function (p) { byGalaxy[p.category] = (byGalaxy[p.category] || 0) + 1; });
      return {
        posts: approved.length,
        likes: likes,
        authors: Object.keys(authors).length,
        galaxies: Object.keys(byGalaxy).length,
        byGalaxy: byGalaxy,
        capped: false,
      };
    }
    const pages = await Promise.all([1, 2, 3, 4, 5].map(function (p) {
      return request('/api/post/latest?page=' + p).catch(function () { return []; });
    }));
    const seen = {};
    let likes = 0;
    const authors = {};
    const byGalaxy = {};
    let count = 0;
    pages.forEach(function (data) {
      (Array.isArray(data) ? data : []).forEach(function (raw) {
        if (seen[raw.id]) return;
        seen[raw.id] = true;
        const p = normalizePost(raw);
        count++;
        likes += p.likeCount;
        authors[p.author.name] = true;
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
   * ==================================================================== */
  function requireDemoLogin(reason) {
    if (!isDemo()) return;
    if (!window.RM.auth || !window.RM.auth.isLoggedIn()) {
      throw new ApiError(reason || '需要先登录', 401);
    }
  }

  async function publishPost(payload) {
    const body = {
      title: String(payload.title || '').trim(),
      category: [String(payload.category || '').trim()].filter(Boolean),
      book: (payload.book ? [payload.book] : (payload.books || [])).map(normalizeBook),
      content: String(payload.content || '').trim(),
    };
    if (!body.title) throw new ApiError('请填写推荐语标题', 400);
    if (!body.category.length) throw new ApiError('请选择这颗行星所属的星系', 400);
    if (!body.book.length || !body.book[0].name) throw new ApiError('请填写书名', 400);
    if (body.content.length < 20) throw new ApiError('推荐语至少写 20 个字，不然行星点不亮', 400);

    if (isDemo()) {
      requireDemoLogin('登录后才能发布推荐语');
      await demoDelay();
      const state = readState();
      const user = window.RM.auth.user() || { id: 0, name: '匿名观测员' };
      const id = ++state.seq;
      const post = {
        type: 'post',
        id: id,
        reviewStatus: { pending: true },
        title: body.title,
        author: { id: user.id, name: user.name },
        time: Date.now(),
        category: body.category,
        book: body.book,
        preview: body.content.slice(0, 50),
        content: body.content,
        viewCount: 0,
        commentCount: 0,
        likeCount: 0,
        liked: false,
        comments: [],
      };
      state.posts.push(post);
      writeState(state);
      trackMine(id);
      emitMessage('推荐语已发射，正在等待审核', 'ok');
      return normalizePost(post);
    }

    const data = await request('/api/post/publish', { method: 'POST', body: body });
    const post = normalizePost(data || {});
    if (post.id) trackMine(post.id);
    return post;
  }

  async function publishComment(pid, content) {
    const text = String(content || '').trim();
    if (!text) throw new ApiError('评论不能为空', 400);

    if (isDemo()) {
      requireDemoLogin('登录后才能留言');
      await demoDelay();
      const state = readState();
      const user = window.RM.auth.user() || { id: 0, name: '匿名观测员' };
      const id = ++state.seq;
      const comment = {
        type: 'comment',
        id: id,
        reviewStatus: { pending: false, approved: true },
        author: { id: user.id, name: user.name },
        time: Date.now(),
        content: text,
        likeCount: 0,
        liked: false,
      };
      state.comments[pid] = state.comments[pid] || [];
      state.comments[pid].push(comment);
      writeState(state);
      return normalizeComment(comment);
    }

    const data = await request('/api/post/' + encodeURIComponent(pid) + '/comment', { method: 'POST', body: { content: text } });
    return normalizeComment(data || {});
  }

  async function likePost(pid) {
    if (isDemo()) {
      requireDemoLogin('登录后才能点亮行星');
      await demoDelay();
      const state = readState();
      if (state.likes.indexOf(pid) >= 0) {
        emitMessage('已经点亮过这颗行星了', 'info');
        return { liked: true };
      }
      state.likes.push(pid);
      writeState(state);
      emitMessage('已点亮，这颗行星亮了一点', 'ok');
      return { liked: true };
    }
    await request('/api/post/' + encodeURIComponent(pid) + '/like');
    return { liked: true };
  }

  async function likeComment(cid) {
    if (isDemo()) {
      requireDemoLogin('登录后才能给评论点赞');
      await demoDelay();
      const state = readState();
      if (state.clikes.indexOf(cid) >= 0) {
        emitMessage('已经点过赞了', 'info');
        return { liked: true };
      }
      state.clikes.push(cid);
      writeState(state);
      return { liked: true };
    }
    await request('/api/comment/' + encodeURIComponent(cid) + '/like');
    return { liked: true };
  }

  /* ======================================================================
   * 我的投稿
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

  /* 演示账号「我的投稿」用的种子作者：
   * 优先挑一个同时有「已通过 + 已驳回」稿件的作者，这样一进「我的投稿」就能看到三种审核状态。 */
  let personaCache = null;
  function demoPersona(feed) {
    if (personaCache) return personaCache;
    const posts = (feed && feed.posts) || [];
    const byAuthor = {};
    posts.forEach(function (p) {
      const name = p.author && p.author.name;
      if (!name) return;
      if (!byAuthor[name]) byAuthor[name] = { name: name, id: p.author.id, statuses: {} };
      const rs = p.reviewStatus || {};
      const s = rs.pending ? 'pending' : (rs.approved === false ? 'rejected' : 'approved');
      byAuthor[name].statuses[s] = true;
    });
    const names = Object.keys(byAuthor);
    let pick = names.filter(function (n) {
      return byAuthor[n].statuses.approved && byAuthor[n].statuses.rejected;
    })[0];
    if (!pick) pick = names[0];
    personaCache = pick ? byAuthor[pick] : { name: '', id: 0 };
    return personaCache;
  }

  async function myPosts() {
    if (isDemo()) {
      const feed = await loadFeed();
      const persona = demoPersona(feed);
      const state = readState();
      const all = await demoAll();
      const user = window.RM.auth && window.RM.auth.user();
      if (!user) return [];
      const mine = all.filter(function (p) {
        if (state.posts.some(function (x) { return x.id === p.id; })) return true;
        return persona.name && p.author.name === persona.name;
      });
      return mine.sort(function (a, b) { return b.time - a.time; });
    }
    const ids = mineIds();
    const list = await Promise.all(ids.map(function (id) {
      return getPost(id).catch(function () { return null; });
    }));
    return list.filter(Boolean).sort(function (a, b) { return b.time - a.time; });
  }

  /* ======================================================================
   * 审核
   *
   * 审核配置只由审核台页面注入（review.html 里的 window.RM.REVIEW_API）；
   * 公开页面加载的 config.js 不含这个键，所以这里必须容错。
   * ==================================================================== */
  function reviewApi() {
    return CFG.REVIEW_API || { enabled: false, queue: '', decide: '', stats: '' };
  }

  const review = {
    async queue(page) {
      if (isDemo()) {
        if (!window.RM.auth || !window.RM.auth.isReviewer()) throw new ApiError('没有审核权限', 403);
        await demoDelay();
        const all = await demoAll();
        const pending = all.filter(function (p) { return p.status === 'pending'; })
          .sort(function (a, b) { return a.time - b.time; });
        return { items: pending, total: pending.length };
      }
      if (!reviewApi().enabled) {
        throw new ApiError('后端还没有提供审核接口（见 api_from_backend.md），审核台暂时无法从线上拉取待审列表', 501, 'REVIEW_UNSUPPORTED');
      }
      const data = await request(reviewApi().queue.replace('{page}', page || 1));
      const list = Array.isArray(data) ? data : (data && data.items) || [];
      return { items: list.map(normalizePost), total: (data && data.total) || list.length };
    },

    async stats() {
      if (isDemo()) {
        if (!window.RM.auth || !window.RM.auth.isReviewer()) throw new ApiError('没有审核权限', 403);
        const all = await demoAll();
        const state = readState();
        return {
          pending: all.filter(function (p) { return p.status === 'pending'; }).length,
          approved: all.filter(function (p) { return p.status === 'approved'; }).length,
          rejected: all.filter(function (p) { return p.status === 'rejected'; }).length,
          reviewed: Object.keys(state.decisions).length,
          total: all.length,
        };
      }
      if (!reviewApi().enabled) {
        throw new ApiError('后端还没有提供审核统计接口', 501, 'REVIEW_UNSUPPORTED');
      }
      return request(reviewApi().stats);
    },

    async decide(id, approve, reason) {
      const ok = !!approve;
      if (!ok && !String(reason || '').trim()) throw new ApiError('驳回要写清原因，投稿人能看到', 400);

      if (isDemo()) {
        if (!window.RM.auth || !window.RM.auth.isReviewer()) throw new ApiError('没有审核权限', 403);
        await demoDelay();
        const state = readState();
        state.decisions[id] = ok ? { approved: true, at: Date.now() } : { approved: false, reason: String(reason).trim(), at: Date.now() };
        writeState(state);
        emitMessage(ok ? '已通过，这颗行星正式点亮' : '已驳回，原因会展示给投稿人', 'ok');
        return { approved: ok };
      }
      if (!reviewApi().enabled) {
        throw new ApiError('后端还没有提供审核接口，暂时无法提交审核结果', 501, 'REVIEW_UNSUPPORTED');
      }
      await request(reviewApi().decide.replace('{id}', encodeURIComponent(id)), {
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
    isDemo: isDemo,
    source: function () { return dataMode(); },
    mode: dataMode,
    feed: feed,
    getPost: getPost,
    rankAll: rankAll,
    stats: stats,
    publishPost: publishPost,
    publishComment: publishComment,
    likePost: likePost,
    likeComment: likeComment,
    myPosts: myPosts,
    review: review,
    onMessage: onMessage,
    normalizePost: normalizePost,
    normalizeComment: normalizeComment,
    ApiError: ApiError,
    loadFeed: loadFeed,
    demoPersona: demoPersona,
  };
  API.demoFeed = loadFeed;

  window.RM.api = API;
})();
