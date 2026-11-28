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

  /* 数据源
   *   'demo'   → 读随站点发布的静态快照 mock/api/feed.json，写入存 localStorage
   *              （GitHub Pages 演示、断网演示、本地开发都用这个）
   *   'remote' → 请求 API_BASE 上的真实后端（契约见 api_from_backend.md） */
  SOURCE: 'demo',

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
    /* 演示模式下可选的两种身份（需求：审核人 / 投稿人） */
    demoRoles: [
      { role: 'reader', name: '投稿人', desc: '发推荐语、点赞、留言' },
      { role: 'reviewer', name: '审核人', desc: '进入指挥舱审核推荐语' },
    ],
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

  /* ---------------- 审核接口（后端契约里没有，属扩展） ----------------
   * api_from_backend.md 只定义了投稿/点赞/评论，没有审核端点。
   * 后端补上之后把 enabled 改成 true 并在下面填路径；
   * 在那之前 remote 模式的审核台会显示「接口待接入」。 */
  REVIEW_API: {
    enabled: false,
    queue: '/api/review/queue?page={page}',
    decide: '/api/review/{id}',
    stats: '/api/review/stats',
  },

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

  /* 页面路径（相对站点根目录） */
  PATHS: {
    home: 'index.html',
    explore: 'explore.html',
    post: 'post.html',
    submit: 'submit.html',
    review: 'review.html',
  },
};

/* 便捷函数：按分类名找星系配置；未知分类兜底成一个中性星系 */
window.RM.galaxyOf = function (name) {
  const list = window.RM.GALAXIES;
  for (let i = 0; i < list.length; i++) {
    if (list[i].name === name) return list[i];
  }
  return { id: 'unknown', name: name || '未分类', en: 'UNKNOWN', hue: 220, blurb: '尚未归入已知星系。' };
};
