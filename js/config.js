/* ==========================================================================
 * config.js —— COSMO 读书月 · 全局配置
 *
 * 只改这一个文件就能：切数据源、换后端地址、改登录取值方式、改星系预设、改活动周期。
 * 其它 js 文件不要写死这些值，统一从这里读（window.RM）。
 * ========================================================================== */
window.RM = {
  SITE: {
    name: 'COSMO 读书月',
    tagline: '把书读成一片星空',
    edition: '2026',
    host: '校图书馆 · 学生会学习部',
  },

  /* 数据源（2026-11-30 用户口径：由 URL 决定）
   *   URL 带 ?type=test          → demo：读随站点发布的静态快照 mock/api/feed.json，
   *                                 写操作存 localStorage，可离线完整演示
   *   URL 不带 type / 带其他值    → remote：请求 API_BASE 上的真实后端
   *                                 （契约见 api_from_backend.md）
   * SOURCE 只留作本地开发强覆盖：'auto'（默认按 URL 判断）| 'demo' | 'remote'。
   * 页面一律用 RM.dataMode() 取当前通道，不要直接读 SOURCE。 */
  SOURCE: 'auto',

  /* 后端根地址（SOURCE='remote' 时生效；末尾不要带 /） */
  API_BASE: 'https://reader.the1068.pictures',

  /* ---------------- 登录 ---------------- */
  AUTH: {
    /* 后端统一登录入口，跳转方式：{API_BASE}/login?redirect=<当前页> */
    loginPath: '/login',
    /* 登录完成后回跳带的参数名，形如 <当前页>?token=xxx */
    tokenParam: 'token',
    /* 契约要求的会话 Cookie 名 */
    cookieName: 'client_token',
    /* 本地存 token 的 key */
    storageKey: 'rm-token',
    /* demo 模式下模拟的角色 */
    demoRoleKey: 'rm-demo-user',
    /* 令牌怎么随请求发出：
     *   'cookie' → fetch 带 credentials:'include'，依赖后端 Set-Cookie（契约默认）
     *   'bearer' → Authorization: Bearer <token>
     *   'query'  → 每个请求追加 ?token=<token>
     * 线上跨域部署时到底哪种可行，由后端决定；见 agent.md「登录与令牌」。 */
    mode: 'cookie',
    /* 公开页面只提供「投稿人」一种身份。
     * 审核人身份不在任何公开页面出现：审核台是另一个地址，登录表单只写在
     * review.html 自己的脚本里，公开站看不到任何入口或身份选项。 */
  },

  /* ---------------- 演示数据 ---------------- */
  DEMO: {
    feed: 'mock/api/feed.json',
    storage: 'rm-demo-v1',
    /* 模拟网络延迟，便于观察骨架屏；0 = 立即返回 */
    delay: 160,
  },

  /* ---------------- 远程通道 ---------------- */
  REMOTE: { timeout: 9000, retries: 1 },

  /* ---------------- AI 导读员（问书页） ----------------
   * 取流优先级（用户 2026-11-30 要求）：
   *   1) 本机反代网关（浏览器直连）：OpenCode Zen free → kiro free
   *      —— 本地跑 magpie（`magpie provider add opencode-zen`）或 kiro2api 时，
   *         它们暴露 OpenAI 兼容的 {base}/v1/models 与 {base}/v1/chat/completions；
   *         本机地址只在用户自己的浏览器里可达，所以这一段由 js/ai-local.js 在前端跑。
   *   2) 本机没额度 / 没开网关 → 同源 /api/chat（Pages Function → 私有 Worker → Workers AI）
   * 用户在问书页设置里手填的地址存在 localStorage['rm-ai-local']，优先级高于下面的默认列表。 */
  AI: {
    /* 默认探测顺序（只探本机回环地址，不探任何公网域名） */
    localGateways: [
      'http://127.0.0.1:8090/v1',
      'http://localhost:8090/v1',
      'http://127.0.0.1:8787/v1',
      'http://127.0.0.1:3000/v1',
    ],
    /* 单次探测超时 / 本地网关冷却时长（毫秒） */
    probeTimeout: 1500,
    coolMs: 60000,
    /* 访客（未登录）每个浏览器每天可发起的问书次数 */
    guestDaily: 5,
  },

  /* 审核接口配置不在这里：它只写在 review.html 里（window.RM.REVIEW_API），
   * 公开页面加载的配置里不出现任何审核相关内容。
   * 后端补上审核端点之后，改 review.html 里那一段的 enabled 和路径即可。 */

  /* ---------------- 活动周期（本地时间，YYYY-MM-DD） ----------------
   * 首页倒计时/进度按这个算；不在区间内显示「休舱期 · 下一届启航」。 */
  ACTIVITY: {
    start: '2026-11-15',
    end: '2026-12-15',
    prizes: '登船票根 · 护目镜 · 提词透卡 · 乘客卡套 · 标记书签 · 观测手册',
  },

  /* ---------------- 分页 ---------------- */
  PAGE_SIZE: 10,
  /* 后端契约：page 最大 5（也就是列表最多 50 条） */
  MAX_PAGE: 5,

  /* ---------------- 星系预设 ----------------
   * 书籍分类 = 星系，name 必须与后端预设分类一致（后端只允许从预设里选一个）。
   * hue 决定这个星系在整站的配色；改这里等于改主题色。 */
  GALAXIES: [
    { id: 'scifi',    name: '科幻', en: 'SCI-FI',      hue: 188, blurb: '光年之外，人类还在问同一个问题。' },
    { id: 'humanity', name: '人文', en: 'HUMANITIES',  hue: 38,  blurb: '所有关于人的证据，都在这里沉积。' },
    { id: 'fiction',  name: '小说', en: 'FICTION',     hue: 334, blurb: '借别人的一生，活一遍自己没走过的路。' },
    { id: 'biology',  name: '生化', en: 'BIO·CHEM',    hue: 152, blurb: '生命是一段被写进碳里的代码。' },
    { id: 'history',  name: '历史', en: 'HISTORY',     hue: 26,  blurb: '时间把一切压成薄薄的地层。' },
    { id: 'social',   name: '社科', en: 'SOCIAL SCI',  hue: 264, blurb: '看见那只推着所有人走的手。' },
    { id: 'growth',   name: '成长', en: 'GROWTH',      hue: 12,  blurb: '成为自己，是一件需要练习的事。' },
    { id: 'poetry',   name: '诗歌', en: 'POETRY',      hue: 206, blurb: '语言最亮的那一小块。' },
  ],

  /* 排序方式（展示区） */
  SORTS: [
    { id: 'hot', name: '共鸣最高', hint: '按点赞数' },
    { id: 'new', name: '最新入轨', hint: '按投稿时间' },
  ],

  /* 页面路径（相对站点根目录）
   * 审核台地址不写在这里：它不进公开配置，只由内部人员直接访问。 */
  PATHS: {
    home: 'index.html',
    explore: 'explore.html',
    post: 'post.html',
    submit: 'submit.html',
  },
};

/* --------------------------------------------------------------------------
 * 当前数据通道：'demo' | 'remote'
 *
 * 口径（用户 2026-11-30 明确要求）：
 *   ?type=test  → demo（用站内自带的 mock 快照）
 *   不带 type，或带其它任何值 → remote（走 api_from_backend.md 记录的真实后端）
 *
 * 站内跳转不应该丢模式：所以第一次按 URL 判定的结果会记进 sessionStorage
 * （同一个标签页内有效，关掉标签页就回到按 URL 判断）。
 * 直接访问不带 type 的链接 = 真实后端；想强制演示就在地址后加 ?type=test。
 * ------------------------------------------------------------------------ */
window.RM.dataMode = function () {
  var forced = window.RM.SOURCE;
  if (forced === 'demo' || forced === 'remote') return forced;

  var KEY = 'rm-datamode';
  var flag = '';
  var params = null;
  try { params = new URLSearchParams(location.search); } catch (e) { params = null; }
  try {
    var raw = params ? (params.get('type') || '') : '';
    if (raw) flag = raw === 'test' ? 'demo' : 'remote';
    if (flag) {
      try { sessionStorage.setItem(KEY, flag); } catch (e) { /* 隐私模式忽略 */ }
    } else {
      try { flag = sessionStorage.getItem(KEY) || ''; } catch (e) { flag = ''; }
    }
  } catch (e) { /* 老 WebView 没有 URLSearchParams 就按 remote 处理 */ }
  if (flag === 'demo' || flag === 'remote') return flag;

  /* 没带 type 也没记过：本机开发/验收默认示例数据（否则本地一开就是空页面）；
   * 线上（reading-month.pages.dev / github.io）一律按用户口径走真实后端。
   * 想在本机联调真接口：?type=api 或 ?api=http://127.0.0.1:4180 */
  var host = '';
  try { host = String(location.hostname || ''); } catch (e) { host = ''; }
  if (location.protocol === 'file:' || host === 'localhost' || host === '127.0.0.1' ||
      host === '0.0.0.0' || host === '[::1]' || /\.local$/.test(host)) {
    return 'demo';
  }
  return 'remote';
};

/* --------------------------------------------------------------------------
 * 当前后端根地址（末尾不带 /）
 *
 * 默认用 API_BASE（上面的真实后端）。本地联调后端契约时可以不改文件：
 *   在地址后面加 ?api=http://127.0.0.1:4180 （tools/mock-server.mjs 的端口）
 * 这个覆盖会记进 sessionStorage（同一个标签页有效），方便点几下页面都不丢。
 * ------------------------------------------------------------------------ */
window.RM.apiBase = function () {
  var KEY = 'rm-apibase';
  var pick = '';
  try {
    var raw = '';
    try { raw = new URLSearchParams(location.search).get('api') || ''; } catch (e) { raw = ''; }
    if (raw && /^https?:\/\//i.test(raw)) {
      pick = raw;
      try { sessionStorage.setItem(KEY, pick); } catch (e) { /* 隐私模式忽略 */ }
    } else {
      try { pick = sessionStorage.getItem(KEY) || ''; } catch (e) { pick = ''; }
    }
  } catch (e) { /* 老 WebView 忽略 */ }
  return String(pick || window.RM.API_BASE).replace(/\/$/, '');
};

/* 对外可读的人话标记：页面顶部提示条 / 排障用 */
window.RM.dataModeLabel = function () {
  return window.RM.dataMode() === 'demo' ? '示例数据' : '校园接口';
};

/* 便捷函数：按分类名找星系配置；未知分类兜底成一个中性星系 */
window.RM.galaxyOf = function (name) {
  const list = window.RM.GALAXIES;
  for (let i = 0; i < list.length; i++) {
    if (list[i].name === name) return list[i];
  }
  return { id: 'unknown', name: name || '未分类', en: 'UNKNOWN', hue: 220, blurb: '尚未归入已知星系。' };
};
