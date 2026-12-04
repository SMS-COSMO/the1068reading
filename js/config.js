/* ==========================================================================
 * config.js —— COSMO 读书月 · 全局配置
 *
 * 站点只有一条数据通道：api_from_backend.md 描述的真实后端（readers.the1068.pictures）。
 * 只改这一个文件就能：换后端地址、改登录取值方式、改星系预设、改活动周期。
 * 其它 js 文件不要写死这些值，统一从这里读（window.RM）。
 * ========================================================================== */
window.RM = {
  SITE: {
    name: 'COSMO 读书月',
    tagline: '把书读成一片星空',
    edition: '2026',
    host: '校图书馆 · 学生会学习部',
  },

  /* 后端根地址（末尾不要带 /）。本地联调时不要改这里，用地址栏的 ?api= 覆盖，
   * 见下面 RM.apiBase()。 */
  API_BASE: 'https://readers.the1068.pictures',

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
    /* 令牌怎么随请求发出：
     *   'cookie' → fetch 带 credentials:'include'，依赖后端 Set-Cookie（契约默认）
     *   'bearer' → Authorization: Bearer <token>
     *   'query'  → 每个请求追加 ?token=<token>
     * 展示站部署在 GitHub Pages，后端在另一个域，跨站 Cookie 会被部分浏览器
     * 按第三方 Cookie 拦掉；后端 getApiViewer 明确支持 Authorization，所以
     * 这里用 bearer（登录回跳时拿到的 token 存本机，随后请求头带上）。 */
    mode: 'bearer',
    /* 公开页面只提供「投稿人」一种身份；审核台是另一个入口，不在公开配置里。 */
  },

  /* ---------------- 远程请求参数 ---------------- */
  REMOTE: { timeout: 9000, retries: 1 },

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
   * 后端 constants/index.ts 的 postCategories 是唯一来源：
   *   小说 / 散文 / 传记 / 历史 / 科普 / 哲学 / 社科 / 其他
   * hue 决定这个星系在整站的配色；改这里等于改主题色。 */
  GALAXIES: [
    { id: 'fiction',    name: '小说', en: 'FICTION',         hue: 334, blurb: '借别人的一生，活一遍自己没走过的路。' },
    { id: 'prose',      name: '散文', en: 'PROSE',           hue: 38,  blurb: '把日子摊平，让光落在字缝里。' },
    { id: 'biography',  name: '传记', en: 'BIOGRAPHY',       hue: 12,  blurb: '一个人的一生，也是一个时代的注脚。' },
    { id: 'history',    name: '历史', en: 'HISTORY',         hue: 26,  blurb: '时间把一切压成薄薄的地层。' },
    { id: 'science',    name: '科普', en: 'POPULAR SCIENCE', hue: 188, blurb: '把宇宙的说明书翻成人类语言。' },
    { id: 'philosophy', name: '哲学', en: 'PHILOSOPHY',      hue: 264, blurb: '在追问里，重新丈量自己。' },
    { id: 'social',     name: '社科', en: 'SOCIAL SCIENCE',  hue: 152, blurb: '看见那只推着所有人走的手。' },
    { id: 'other',      name: '其他', en: 'OTHERS',          hue: 220, blurb: '还没被归类的星尘，也有自己的光。' },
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
 * 后端根地址（末尾不带 /）
 *
 * 默认用 API_BASE（上面的真实后端）。本机联调参考后端时不必改文件：
 *   在地址后面加 ?api=http://127.0.0.1:4180
 * 这是「换后端地址」，不是另一套数据，页面请求的还是同一份契约。
 * 覆盖值会记进 sessionStorage（同一个标签页内有效），这样站内跳页不必每次都带 ?api=。
 * ------------------------------------------------------------------------ */
window.RM.apiBase = function () {
  var KEY = 'rm-apibase';
  var pick = '';
  try {
    var raw = '';
    try { raw = new URLSearchParams(location.search).get('api') || ''; } catch (e) { raw = ''; }
    /* 只接受 http(s) 地址；顺手去掉误拼进来的 query/hash
     * （登录回跳有时会把 ?token= 拼在地址后面，去掉才能拿到干净的根地址）。 */
    raw = String(raw).replace(/[?#].*$/, '').replace(/\/+$/, '');
    if (/^https?:\/\/[^\s]+$/i.test(raw)) {
      pick = raw;
      try { sessionStorage.setItem(KEY, pick); } catch (e) { /* 隐私模式忽略 */ }
    } else {
      try { pick = sessionStorage.getItem(KEY) || ''; } catch (e) { pick = ''; }
    }
  } catch (e) { /* 老 WebView 忽略 */ }
  return String(pick || window.RM.API_BASE).replace(/\/$/, '');
};

/* 便捷函数：按分类名找星系配置；未知分类兜底成一个中性星系 */
window.RM.galaxyOf = function (name) {
  const list = window.RM.GALAXIES;
  for (let i = 0; i < list.length; i++) {
    if (list[i].name === name) return list[i];
  }
  return { id: 'unknown', name: name || '未分类', en: 'UNKNOWN', hue: 220, blurb: '尚未归入已知星系。' };
};