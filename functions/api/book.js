/* ==========================================================================
 * Pages Function —— /api/book?q=关键词
 *
 * 干什么：浏览器直连百度百科会被 CORS 与反爬（人机验证）挡住，所以这里做一个
 * 「只读公开百科检索」的代理：服务器（Cloudflare 出口）去百科取词条检索结果，
 * 归一化成站内统一的 JSON 给页面用。
 *
 * 只做这一件事：
 *   - 不碰任何 AI 密钥、不调用 Worker、不新增其它路由（/api/chat 是另一条链路）。
 *   - 不代理登录态、不需要任何私有凭据：都是公开页面。
 *   - 只允许 GET；CORS 不开（站点与 Function 同源，前端用相对路径请求）。
 *
 * 三级兜底（实测 2026-11-30：旧的 /api/search 已下线为 302→404，
 * 桌面 UA 直取 /item/ 会被人机验证挡成 403，所以中间加一级能用的开放 JSON 接口，
 * 最后再退到 HTML 解析）：
 *   1) https://baike.baidu.com/api/search?word=<q>          —— 老的 JSON 检索接口
 *   2) https://baike.baidu.com/api/openapi/BaikeLemmaCardApi —— 词条名片（JSON，稳定）
 *   3) https://baike.baidu.com/item/<q> 的 HTML              —— <meta description> / og:title
 *
 * 返回（成功）：
 *   { ok:true, q, items:[{title, summary, url, hasEntry:true}], source:'baike', via, cache? }
 * 返回（失败，HTTP 200，前端按 reason 给不同引导）：
 *   { ok:false, reason:'blocked'|'timeout'|'empty', message:'…', q }
 *
 * 缓存：同一 isolate 内 Map，键 = 关键词，10 分钟。
 * 超时：整个请求（含所有兜底层）共 6 秒，AbortController。
 * ========================================================================== */

const TIMEOUT_MS = 6000;
const CACHE_TTL = 10 * 60 * 1000;
const CACHE_MAX = 200;      // 单 isolate 最多记 200 个关键词，防止内存无限涨
const MAX_ITEMS = 6;
const SUMMARY_MAX = 180;
const Q_MAX = 60;

const UA_DESKTOP =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
const UA_MOBILE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';

/* 同一 isolate 内的热缓存（Pages Functions 实例会被复用，命中率还不错） */
const CACHE = new Map();

/* ------------------------------------------------------------------ 小工具 */

function reply(obj, status) {
  return new Response(JSON.stringify(obj), {
    status: status || 200,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      // 词条检索结果按秒变，浏览器/边缘都不要缓存，缓存交给下面那张 Map
      'cache-control': 'no-store',
    },
  });
}

function fail(reason, message, q) {
  return { ok: false, reason: reason, message: message, q: q || '' };
}

/* 参数清洗：去控制字符、合并空白、按码点限 60 字 */
function cleanQ(raw) {
  let s = String(raw == null ? '' : raw);
  s = s.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028\u2029]/g, ' ');
  s = s.replace(/\s+/g, ' ').trim();
  const chars = Array.from(s);
  if (chars.length > Q_MAX) s = chars.slice(0, Q_MAX).join('').trim();
  return s;
}

function clip(text, max) {
  const t = String(text == null ? '' : text)
    .replace(/<[^>]*>/g, ' ')        // 去掉百科摘要里可能带的标签
    .replace(/\s+/g, ' ')
    .trim();
  if (!t) return '';
  const chars = Array.from(t);
  return chars.length > max ? chars.slice(0, max).join('') + '…' : t;
}

function decodeEntities(s) {
  return String(s == null ? '' : s)
    .replace(/&#x([0-9a-f]+);/gi, function (_, hex) {
      try { return String.fromCodePoint(parseInt(hex, 16)); } catch (e) { return ''; }
    })
    .replace(/&#(\d+);/g, function (_, dec) {
      try { return String.fromCodePoint(parseInt(dec, 10)); } catch (e) { return ''; }
    })
    .replace(/&nbsp;/g, ' ')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

/* 站内词条链接统一成 https 的 /item/ 形态（百科返回的 subview/view 链接是 http 且易失效） */
function itemUrl(title, fallback) {
  const t = String(title || '').trim();
  if (t) return 'https://baike.baidu.com/item/' + encodeURIComponent(t);
  const f = String(fallback || '').trim();
  if (!f) return 'https://baike.baidu.com/';
  return f.replace(/^http:\/\//i, 'https://');
}

/* 人机验证 / 反爬特征 */
function looksBlocked(status, body) {
  if (status === 403 || status === 412 || status === 429) return true;
  if (!body) return false;
  const head = String(body).slice(0, 4000);
  return /百度安全验证|安全验证|人机验证|wappass|captcha|请输入验证码/i.test(head);
}

/* 带剩余预算的 fetch：整条链共用一个 deadline */
function fetchWithin(url, headers, deadline) {
  const left = deadline - Date.now();
  if (left <= 0) return Promise.reject(Object.assign(new Error('timeout'), { code: 'timeout' }));
  const ctrl = new AbortController();
  const timer = setTimeout(function () { ctrl.abort(); }, left);
  return fetch(url, {
    method: 'GET',
    headers: headers,
    redirect: 'follow',
    signal: ctrl.signal,
  }).then(function (res) {
    clearTimeout(timer);
    return res;
  }, function (err) {
    clearTimeout(timer);
    const code = err && err.name === 'AbortError' ? 'timeout' : 'network';
    throw Object.assign(new Error(code), { code: code });
  });
}

async function readBody(res) {
  try { return await res.text(); } catch (e) { return ''; }
}

/* ------------------------------------------------------- 三级：百科检索实现 */

/* 1) 老 JSON 检索接口：可能是数组，也可能包在 result/data/list 里 */
function parseSearchJson(body) {
  let data = null;
  try { data = JSON.parse(body); } catch (e) { return []; }
  let list = [];
  if (Array.isArray(data)) list = data;
  else if (data && typeof data === 'object') {
    ['result', 'data', 'list', 'items', 'lemmaList'].some(function (key) {
      if (Array.isArray(data[key])) { list = data[key]; return true; }
      if (data[key] && Array.isArray(data[key].list)) { list = data[key].list; return true; }
      return false;
    });
  }
  const out = [];
  list.forEach(function (it) {
    if (!it || typeof it !== 'object') return;
    const title = it.lemmaTitle || it.title || it.key || it.name || it.word || '';
    if (!title) return;
    const summary = it.lemmaDesc || it.desc || it.abstract || it.summary || it.content || '';
    const url = it.lemmaUrl || it.url || it.link || '';
    out.push({ title: String(title), summary: String(summary), url: String(url) });
  });
  return out;
}

/* 2) 词条名片：单条、带 abstract，是目前最稳的一层 */
function parseLemmaCard(body, q) {
  let data = null;
  try { data = JSON.parse(body); } catch (e) { return []; }
  if (!data || typeof data !== 'object') return [];
  const title = data.key || data.title || '';
  if (!title) return [];
  const summary = data.abstract || data.desc || '';
  return [{ title: String(title), summary: String(summary), url: String(data.url || ''), q: q }];
}

/* 3) 词条页 HTML：取 og:title / <title> / meta description / og:description */
function parseItemHtml(body, q) {
  const html = String(body || '');
  if (!html) return [];
  const pick = function (re) {
    const m = html.match(re);
    return m ? decodeEntities(m[1] || '') : '';
  };
  const meta = function (name) {
    // 属性顺序两种都可能有：name/content 或 content/name
    const a = pick(new RegExp('<meta[^>]+name=["\']' + name + '["\'][^>]*content=["\']([^"\']*)["\']', 'i'));
    if (a) return a;
    return pick(new RegExp('<meta[^>]+content=["\']([^"\']*)["\'][^>]*name=["\']' + name + '["\']', 'i'));
  };
  const og = function (prop) {
    const a = pick(new RegExp('<meta[^>]+property=["\']' + prop + '["\'][^>]*content=["\']([^"\']*)["\']', 'i'));
    if (a) return a;
    return pick(new RegExp('<meta[^>]+content=["\']([^"\']*)["\'][^>]*property=["\']' + prop + '["\']', 'i'));
  };
  let title = og('og:title');
  if (!title) {
    title = pick(/<title>([^<]*)<\/title>/i).replace(/[_-]\s*百度百科\s*$/i, '').trim();
  }
  // 百科站点自己的标题（说明这是通用错误页/首页，不是词条）
  if (/^百度百科/.test(title)) title = '';
  const summary = meta('description') || og('og:description') || '';
  if (!title && !summary) return [];
  return [{ title: title || q, summary: summary, url: '' }];
}

function normalizeItems(raw, q) {
  const seen = Object.create(null);
  const out = [];
  raw.forEach(function (it) {
    const title = clip(decodeEntities(it.title), 80);
    if (!title) return;
    const key = title.toLowerCase();
    if (seen[key]) return;
    seen[key] = true;
    out.push({
      title: title,
      summary: clip(decodeEntities(it.summary), SUMMARY_MAX),
      url: itemUrl(title, it.url),
      hasEntry: true,
    });
  });
  return out.slice(0, MAX_ITEMS);
}

/* ------------------------------------------------------------ 本地假数据 */
/* type=test（或本地没有 Functions 时前端自带的 mock 用同一套口径） */

const MOCK_BOOKS = [
  {
    title: '沙丘',
    summary: '《沙丘》（Dune）是美国作家弗兰克·赫伯特创作的系列长篇科幻小说，1965 年起陆续出版。故事发生在荒漠星球厄拉科斯，围绕香料资源、家族复仇与救世主预言展开，是科幻史上影响最广的作品之一。',
  },
  {
    title: '三体',
    summary: '《三体》是刘慈欣创作的系列长篇科幻小说，由《三体》《黑暗森林》《死神永生》三部组成。作品以文革为起点，讲述人类文明与三体文明的接触与博弈，2015 年获雨果奖最佳长篇。',
  },
  {
    title: '活着',
    summary: '《活着》是余华的长篇小说，讲述农民福贵一生的苦难与坚韧。小说以极简的叙述写尽普通人在时代里的挣扎，是当代中文小说中被阅读最广的作品之一。',
  },
  {
    title: '百年孤独',
    summary: '《百年孤独》是哥伦比亚作家加西亚·马尔克斯的代表作，魔幻现实主义的巅峰之作。小说讲述布恩迪亚家族七代人在马孔多镇的兴衰，1982 年作者因此获诺贝尔文学奖。',
  },
  {
    title: '小王子',
    summary: '《小王子》是法国作家安托万·德·圣埃克苏佩里的童话小说，1943 年出版。以飞行员与小王子在沙漠中的相遇为线索，写孤独、驯养与责任，被译成数百种语言。',
  },
  {
    title: '人类简史',
    summary: '《人类简史》是以色列历史学家尤瓦尔·赫拉利的著作，从认知革命、农业革命讲到科学革命，用大尺度视角解释智人如何成为地球主宰。',
  },
];

function mockLookup(q) {
  const key = String(q || '').trim().toLowerCase();
  const hit = MOCK_BOOKS.filter(function (b) {
    return b.title.toLowerCase() === key;
  });
  if (hit.length) {
    return hit.map(function (b) {
      return { title: b.title, summary: b.summary, url: itemUrl(b.title), hasEntry: true };
    });
  }
  const like = MOCK_BOOKS.filter(function (b) {
    return key && (b.title.toLowerCase().indexOf(key) >= 0 || key.indexOf(b.title.toLowerCase()) >= 0 || b.summary.indexOf(key) >= 0);
  });
  if (like.length) {
    return like.map(function (b) {
      return { title: b.title, summary: b.summary, url: itemUrl(b.title), hasEntry: true };
    });
  }
  // 示例模式下任何关键词都给一条，让页面在断网/本地也能演示完整链路
  return [{
    title: String(q).trim(),
    summary: '示例模式：这里本应是百度百科对该词条的摘要。线上由 /api/book 代理百科检索；本地静态服务没有 Functions，所以用这条假数据演示。',
    url: itemUrl(q),
    hasEntry: true,
  }];
}

/* ------------------------------------------------------------- 主流程 */

async function lookup(q, deadline) {
  const attempts = [];
  const blocked = { hit: false };
  const timeouts = { hit: false };
  /* 有没有「服务端明确回了 200 但没有这个词条」——有的话最终 reason 用 empty 更准，
   * 不要因为最后一级 HTML 撞上人机验证就报 blocked。 */
  const confirmed = { empty: false };

  /* 1) 老 JSON 检索接口 */
  attempts.push(async function () {
    const url = 'https://baike.baidu.com/api/search?word=' + encodeURIComponent(q);
    const res = await fetchWithin(url, { 'user-agent': UA_DESKTOP, accept: 'application/json,text/plain,*/*' }, deadline);
    const body = await readBody(res);
    if (looksBlocked(res.status, body)) { blocked.hit = true; return []; }
    if (!res.ok) return [];
    // 这一级 302 到错误页时也会是 200 的 HTML，解析不出条目就不算「确认没有」
    const items = parseSearchJson(body);
    if (items.length) return items;
    if (/^\s*[\[{]/.test(body)) confirmed.empty = true;
    return [];
  });

  /* 2) 词条名片（JSON，最稳的一层） */
  attempts.push(async function () {
    const url = 'https://baike.baidu.com/api/openapi/BaikeLemmaCardApi' +
      '?scope=103&format=json&appid=379020&bk_length=600&bk_key=' + encodeURIComponent(q);
    const res = await fetchWithin(url, { 'user-agent': UA_DESKTOP, accept: 'application/json' }, deadline);
    const body = await readBody(res);
    if (looksBlocked(res.status, body)) { blocked.hit = true; return []; }
    if (!res.ok) return [];
    const items = parseLemmaCard(body, q);
    // 200 + 合法 JSON 但没词条（比如 ISBN 查不到）＝ 百科确实没有，不是被拦
    if (!items.length && /^\s*\{/.test(body)) confirmed.empty = true;
    return items;
  });

  /* 3) 词条页 HTML（桌面 UA 可能被拦，再退移动端域） */
  attempts.push(async function () {
    const targets = [
      { url: 'https://baike.baidu.com/item/' + encodeURIComponent(q), ua: UA_DESKTOP },
      { url: 'https://wapbaike.baidu.com/item/' + encodeURIComponent(q), ua: UA_MOBILE },
    ];
    for (const t of targets) {
      if (Date.now() >= deadline) { timeouts.hit = true; break; }
      let res;
      try {
        res = await fetchWithin(t.url, { 'user-agent': t.ua, accept: 'text/html,application/xhtml+xml' }, deadline);
      } catch (err) {
        if (err && err.code === 'timeout') { timeouts.hit = true; break; }
        continue;
      }
      const body = await readBody(res);
      if (looksBlocked(res.status, body)) { blocked.hit = true; continue; }
      if (!res.ok) continue;
      // 404 页 / 错误页都是 200 的 HTML：拿到的是「没有这个词条」而不是被拦
      if (/error\.html|status=404/i.test(body)) { confirmed.empty = true; continue; }
      const items = parseItemHtml(body, q);
      if (items.length) return items;
      confirmed.empty = true;
    }
    return [];
  });

  let collected = [];
  let via = '';
  const names = ['search', 'card', 'html'];
  for (let i = 0; i < attempts.length; i++) {
    if (Date.now() >= deadline) { timeouts.hit = true; break; }
    let items = [];
    try {
      items = await attempts[i]();
    } catch (err) {
      if (err && err.code === 'timeout') timeouts.hit = true;
      items = [];
    }
    if (items && items.length) {
      collected = items;
      via = names[i];
      break;
    }
  }

  if (collected.length) {
    const items = normalizeItems(collected, q);
    if (items.length) return { ok: true, q: q, items: items, source: 'baike', via: via };
  }

  if (timeouts.hit) {
    return fail('timeout', '百科那边一直没回应，可能是网络慢。再试一次，或者直接用 AI 查询。', q);
  }
  if (confirmed.empty) {
    return fail('empty', '百科里没找到这个词条。换个书名、作者或 ISBN 试试，也可以直接让 AI 查。', q);
  }
  if (blocked.hit) {
    return fail('blocked', '百科暂时查不了（对方要求人机验证）。先用 AI 查询试试，它会自己去网上找资料。', q);
  }
  return fail('empty', '百科里没找到这个词条。换个书名、作者或 ISBN 试试，也可以直接让 AI 查。', q);
}

/* ------------------------------------------------------------------ 入口 */

export async function onRequestGet(context) {
  const request = context.request;
  const url = new URL(request.url);

  const q = cleanQ(url.searchParams.get('q'));
  const type = String(url.searchParams.get('type') || '').toLowerCase();

  /* 参数为空：直接告诉前端「先输入点什么」，不算错误 */
  if (!q) {
    return reply(fail('empty', '先输入书名、作者或 ISBN 再查。', ''), 400);
  }

  /* type=test：本地假数据，让页面在断网 / 本地静态服务下也能演示 */
  if (type === 'test') {
    return reply({ ok: true, q: q, items: mockLookup(q), source: 'baike', via: 'mock', test: true });
  }

  const cacheKey = q.toLowerCase();
  const hit = CACHE.get(cacheKey);
  if (hit && (Date.now() - hit.at) < CACHE_TTL) {
    const body = JSON.parse(JSON.stringify(hit.body));
    body.cache = true;
    return reply(body);
  }

  const deadline = Date.now() + TIMEOUT_MS;
  let result;
  try {
    result = await lookup(q, deadline);
  } catch (err) {
    result = fail(String(err && err.code) === 'timeout' ? 'timeout' : 'blocked',
      '百科暂时查不了。先用 AI 查询试试，它会自己去网上找资料。', q);
  }

  /* 只缓存成功结果；失败（尤其 blocked）不缓存，免得一次被拦 10 分钟都查不了 */
  if (result.ok) {
    if (CACHE.size >= CACHE_MAX) {
      const oldest = CACHE.keys().next();
      if (!oldest.done) CACHE.delete(oldest.value);
    }
    CACHE.set(cacheKey, { at: Date.now(), body: result });
  }

  return reply(result);
}

/* 其它方法一律不允许（Pages 只导出 onRequestGet 时，非 GET 会得到 405） */
