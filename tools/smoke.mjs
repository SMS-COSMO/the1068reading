#!/usr/bin/env node
/* 静态冒烟：npm test（A–F，零网络、无需 Playwright）。
 * 浏览器冒烟：node tools/smoke.mjs --runtime（G，8 页 × 360/390/1440；明确标记的 Playwright route fixtures）。
 * 真实请求：POST_ID=<已公开书评ID> BOOK_QUERY=<词> node tools/smoke.mjs --production
 *           默认起本地 4173（CORS 白名单），可设 SMOKE_BASE_URL=https://站点/子目录 检查已部署站。
 * 两种浏览器模式均不屏蔽 console.error、pageerror、失败请求。
 */

import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { PAGES, POWERED, VIEWPORTS, FIXTURE_TITLE, FIXTURE_TAG, launchBrowser, pageUrl, preparePage, serveSite } from './browser.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MAIN = path.resolve(HERE, '..');
const CONTRACT = path.join(MAIN, 'docs/api_from_backend.md');
const PRODUCTION = process.argv.includes('--production');
const RUNTIME = PRODUCTION || process.argv.includes('--runtime') || process.env.SMOKE_RUNTIME === '1';

const GH = 'https://sms-cosmo.github.io/the1068reading/';
const CHAPTERS = { explore: 2, submit: 3, quiz: 4, book: 5, report: 6 };
const PAGE_SCRIPT = {
  index: 'js/home.js',
  explore: 'js/feed.js',
  submit: 'js/submit.js',
  quiz: 'js/quiz.js',
  book: 'js/book.js',
  report: 'js/report.js',
  post: 'js/post.js',
};

/* ---------------- 断言计数 ---------------- */
let passed = 0;
let failed = 0;
let skipped = 0;
let groupId = '';
let seq = 0;
const failures = [];

function group(id, title) {
  groupId = id;
  seq = 0;
  console.log('\n## ' + id + '. ' + title);
}

function ok(cond, name, detail) {
  seq += 1;
  const id = groupId + '.' + seq;
  if (cond) {
    passed += 1;
    console.log('  ok   ' + id + ' ' + name);
  } else {
    failed += 1;
    const line = id + ' ' + name + (detail ? ' — ' + detail : '');
    failures.push(line);
    console.log('  FAIL ' + id + ' ' + name + (detail ? ' — ' + detail : ''));
  }
}

function skip(name, reason) {
  skipped += 1;
  seq += 1;
  console.log('  SKIP ' + groupId + '.' + seq + ' ' + name + ' — ' + reason);
}

/* ---------------- 文件小工具 ---------------- */
const abs = (rel) => path.join(MAIN, rel);
const has = (rel) => fs.existsSync(abs(rel));
const safeRead = (rel) => {
  try { return fs.existsSync(abs(rel)) ? fs.readFileSync(abs(rel), 'utf8') : ''; } catch (e) { return ''; }
};
const sizeOf = (rel) => {
  try { return fs.statSync(abs(rel)).size; } catch (e) { return -1; }
};

const SKIP_WALK = new Set([
  'node_modules', '.git', '.render', '.render-ask', '.render-home',
  'preview', 'shots', 'assets', 'tools', 'mock',
]);

function walkFiles(exts, extraSkip) {
  const skip = new Set([...SKIP_WALK, ...(extraSkip || [])]);
  const out = [];
  const visit = (dir) => {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return; }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!skip.has(entry.name)) visit(full);
      } else if (exts.includes(path.extname(entry.name).toLowerCase())) {
        out.push(full);
      }
    }
  };
  visit(MAIN);
  return out;
}

function grep(files, re) {
  const hits = [];
  for (const file of files) {
    let text;
    try { text = fs.readFileSync(file, 'utf8'); } catch (e) { continue; }
    const lines = text.split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      if (re.test(lines[i])) {
        hits.push({ rel: path.relative(MAIN, file), line: i + 1, text: lines[i].trim().slice(0, 120) });
      }
    }
  }
  return hits;
}

function hitDetail(hits) {
  const head = hits.slice(0, 4).map((h) => h.rel + ':' + h.line + ' ' + h.text).join(' | ');
  return '命中 ' + hits.length + ' 处' + (head ? '：' + head : '');
}

function fmtList(arr) {
  return arr.length ? arr.join('、') : '无';
}

function stripHtml(s) {
  return String(s).replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
}

function escapeRe(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/* ==========================================================================
 * A. 文件完整性
 * ========================================================================== */
group('A', '文件完整性（目标态文件清单）');

const missingPages = PAGES.filter((p) => !has(p + '.html'));
ok(missingPages.length === 0, '8 个页面都存在', '缺：' + fmtList(missingPages));

const MUST_GONE = [
  ['ask.html', 'ask.html'],
  ['js/ask.js', 'js/ask.js'],
  ['js/ai-local.js', 'js/ai-local.js'],
  ['css/page-ask.css', 'css/page-ask.css'],
  ['functions/api/chat.js', 'functions/api/chat.js'],
  ['mock/', 'mock/（演示快照目录）'],
  ['tools/mock-server.mjs', 'tools/mock-server.mjs'],
  ['review.html', 'review.html（已下线的审核台页面）'],
  ['js/review.js', 'js/review.js（已下线的审核台脚本）'],
];
for (const [rel, label] of MUST_GONE) {
  ok(!has(rel), label + ' 已删除', rel + ' 仍然存在');
}

ok(!has('functions/api/book.js'),
  'functions/api/book.js 已删除（查书改走后端 /api/book，GitHub Pages 没有 Functions）',
  'functions/api/book.js 仍然存在');

/* ==========================================================================
 * B. 无 AI 残留
 * ========================================================================== */
group('B', '无 AI 残留（全站词表命中数为 0，注释也算）');

const TEXT_FILES = walkFiles(['.html', '.css', '.js', '.xml', '.md']);
for (const extra of ['assets/music/README.md']) {
  const full = abs(extra);
  if (fs.existsSync(full)) TEXT_FILES.push(full);
}
const AI_WORDS = [
  { label: '问书', re: /问书/ },
  { label: '导读员', re: /导读员/ },
  { label: 'AI 查询', re: /AI\s*查询/i },
  { label: 'page-ask', re: /page-ask/i },
  { label: 'ai-local', re: /ai-local/i },
  { label: '/api/chat', re: /\/api\/chat/i },
  { label: 'rm-ask', re: /rm-ask/i },
  { label: 'AI 导读', re: /AI\s*导读/i },
  { label: 'opencode', re: /opencode/i },
  { label: 'Workers AI', re: /Workers\s*AI/i },
];
for (const word of AI_WORDS) {
  const hits = grep(TEXT_FILES, word.re);
  ok(hits.length === 0, '没有「' + word.label + '」', hitDetail(hits));
}

/* ==========================================================================
 * C. 无 Mock 残留
 * ========================================================================== */
group('C', '无 Mock 残留（html / js / css / package.json 命中数为 0）');

const SITE_FILES = walkFiles(['.html', '.js', '.css'], ['functions']).concat([abs('package.json')]);
const MOCK_WORDS = [
  'type=test', 'dataMode', 'isDemo', 'demoLogin', 'DEMO',
  '示例数据', 'mock/api', 'mock-server', 'rm-demo-v1', '演示模式',
];
for (const word of MOCK_WORDS) {
  const hits = grep(SITE_FILES, new RegExp(escapeRe(word), 'i'));
  ok(hits.length === 0, '没有「' + word + '」', hitDetail(hits));
}
const pkg = safeRead('package.json');
ok(!/"mock"\s*:/.test(pkg), 'package.json 没有 mock 脚本', '仍存在 mock script');
ok(!/mock-server/i.test(pkg), 'package.json 不引用 mock-server', '仍引用 mock-server');

/* ==========================================================================
 * D. 契约一致（解析 api_from_backend.md + 无网络沙箱演练 js/api.js）
 * ========================================================================== */
group('D', '契约一致（api_from_backend.md ↔ js/api.js）');

function normMethod(raw) {
  const m = String(raw || '').trim();
  if (/跳转/i.test(m)) return 'NAV';
  const up = m.toUpperCase();
  if (up === 'GET' || up === 'POST' || up === 'PUT' || up === 'DELETE') return up;
  return up;
}

function normPath(raw) {
  let p = String(raw || '').trim().replace(/^`|`$/g, '');
  if (!p) return '';
  if (!p.startsWith('/')) p = '/' + p;
  p = p.replace(/<([A-Za-z]+):\s*[^>]*>/g, (m, name) => '{' + name + '}');
  p = p.replace(/\?([A-Za-z]+)=\{[A-Za-z]+\}/g, (m, key) => '?' + key + '={v}');
  return p;
}

function shapeOf(p) {
  return p.replace(/\{[^}]*\}/g, '{}');
}

function parseContract(md) {
  const lines = md.split(/\r?\n/);
  const endpoints = [];
  let pending = null;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const pathMatch = /^\s*Path:\s*(.*)$/.exec(line);
    if (pathMatch) {
      const inline = pathMatch[1].trim();
      pending = [];
      if (inline) {
        const codes = [...inline.matchAll(/`([^`]+)`/g)].map((m) => m[1]);
        pending.push(...(codes.length ? codes : [inline.replace(/^`|`$/g, '')]));
      } else {
        let j = i + 1;
        while (j < lines.length) {
          const t = lines[j].trim();
          if (t.startsWith('- ')) {
            const c = /`([^`]+)`/.exec(t);
            if (c) pending.push(c[1]);
            j += 1;
            continue;
          }
          if (t === '') { j += 1; continue; }
          break;
        }
        i = j - 1;
      }
      continue;
    }
    const methodMatch = /^\s*Method:\s*(.+)$/.exec(line);
    if (methodMatch && pending && pending.length) {
      const method = normMethod(methodMatch[1]);
      for (const p of pending) endpoints.push({ path: normPath(p), method });
      pending = null;
    }
  }
  return endpoints;
}

function endpointRe(pattern) {
  let out = '';
  let last = 0;
  const re = /\{([A-Za-z]+)\}/g;
  let m;
  while ((m = re.exec(pattern))) {
    out += escapeRe(pattern.slice(last, m.index));
    out += '[^/?#&]+';
    last = re.lastIndex;
  }
  out += escapeRe(pattern.slice(last));
  return new RegExp('^' + out + '$');
}

const contractSrc = fs.existsSync(CONTRACT) ? fs.readFileSync(CONTRACT, 'utf8') : '';
const contract = parseContract(contractSrc);
const contractApi = contract.filter((e) => e.path.startsWith('/api/'));

const EXPECTED_CONTRACT = [
  'GET /api/post/latest', 'GET /api/post/trending', 'GET /api/post/{pid}',
  'GET /api/user/{uid}', 'GET /api/user/{uid}/contents',
  'POST /api/post/publish', 'POST /api/post/{pid}/comment',
  'GET /api/post/{pid}/like', 'GET /api/comment/{cid}/like',
  'GET /api/me', 'GET /api/book', 'NAV /login',
];
const parsedEndpoints = contract.map(({ method, path }) => method + ' ' + path);
ok([...parsedEndpoints].sort().join('\n') === [...EXPECTED_CONTRACT].sort().join('\n'),
  '站点自带契约：11 个 REST 端点的方法与路径 + 登录跳转均精确匹配',
  '解析：' + fmtList(parsedEndpoints));

/* --- 用 node:vm 把 config.js + api.js 放进无网络沙箱，演练请求并记录 URL/方法/请求体 --- */
function makeStorage() {
  const data = {};
  return {
    getItem(k) { return Object.prototype.hasOwnProperty.call(data, k) ? data[k] : null; },
    setItem(k, v) { data[k] = String(v); },
    removeItem(k) { delete data[k]; },
    clear() { for (const k of Object.keys(data)) delete data[k]; },
  };
}

function makeRequestStub(calls) {
  const basicPost = (id) => ({
    type: 'post', id: id, reviewStatus: { pending: false, approved: true },
    title: '契约测试书评', author: { id: 7, name: '测试用户' }, time: Date.now(),
    category: ['科幻'], book: [{ name: '三体', isbn: '9787536692930', author: '刘慈欣', publisher: '重庆出版社' }],
    preview: '预览', viewCount: 0, commentCount: 0, likeCount: 0, liked: false, comments: [],
  });
  const postDetail = (id) => Object.assign(basicPost(id), { preview: undefined, content: '书评正文' });
  return async function stubFetch(url, init) {
    init = init || {};
    let pathname = String(url);
    try {
      const u = new URL(String(url));
      pathname = u.pathname + u.search;
    } catch (e) { /* 保持原样 */ }
    calls.push({
      url: String(url),
      path: pathname,
      method: String(init.method || 'GET').toUpperCase(),
      body: init.body === undefined ? null : String(init.body),
    });
    const bare = pathname.split('?')[0];
    let data = {};
    if (/\/api\/post\/(latest|trending)$/.test(bare)) data = [];
    else if (/\/api\/user\/\d+\/contents$/.test(bare)) data = [];
    else if (/\/api\/user\/\d+$/.test(bare)) data = { id: 7, name: '测试用户', postCount: 0, commentCount: 0, likeCount: 0, posts: [] };
    else if (/\/api\/post\/publish$/.test(bare)) data = basicPost(99);
    else if (/\/api\/post\/\d+\/comment$/.test(bare)) {
      data = { type: 'comment', id: 1, reviewStatus: { pending: false, approved: true }, author: { id: 7, name: '测试用户' }, time: Date.now(), content: '测试评论', likeCount: 0, liked: false };
    } else if (/\/api\/(post|comment)\/\d+\/like$/.test(bare)) data = {};
    else if (/\/api\/post\/\d+$/.test(bare)) data = postDetail(5);
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ ok: true, data: data }),
      json: async () => ({ ok: true, data: data }),
    };
  };
}

function loadApiInSandbox() {
  const calls = [];
  const noop = () => {};
  const sandbox = {
    console: { log: noop, warn: noop, error: noop, info: noop },
    setTimeout, clearTimeout, setInterval, clearInterval,
    URL, URLSearchParams, AbortController, TextEncoder, TextDecoder,
    CustomEvent: class CustomEvent { constructor(type, opts) { this.type = type; this.detail = opts && opts.detail; } },
    location: {
      href: 'http://127.0.0.1:4173/index.html',
      origin: 'http://127.0.0.1:4173',
      search: '', pathname: '/index.html', hostname: '127.0.0.1', hash: '',
    },
    history: { replaceState: noop, pushState: noop },
    localStorage: makeStorage(),
    sessionStorage: makeStorage(),
    navigator: { userAgent: 'node-smoke' },
    document: {
      cookie: '',
      addEventListener: noop,
      removeEventListener: noop,
      dispatchEvent: noop,
      querySelector: () => null,
      querySelectorAll: () => [],
      createElement: () => ({ style: {}, setAttribute: noop, appendChild: noop, classList: { add: noop, remove: noop } }),
      documentElement: { appendChild: noop },
      head: { appendChild: noop },
      body: { appendChild: noop },
    },
    fetch: makeRequestStub(calls),
  };
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;
  const context = vm.createContext(sandbox);
  try {
    vm.runInContext(safeRead('js/config.js'), context, { filename: 'js/config.js' });
    vm.runInContext(safeRead('js/api.js'), context, { filename: 'js/api.js' });
  } catch (err) {
    return { error: '沙箱加载失败：' + String(err && err.message), calls, RM: sandbox.window.RM || null, API: null };
  }
  return { error: '', calls, RM: sandbox.window.RM || null, API: (sandbox.window.RM || {}).api || null };
}

const vmRun = loadApiInSandbox();
const API = vmRun.API;
const vmError = vmRun.error;

const API_METHODS = ['feed', 'getPost', 'user', 'userContents', 'publishPost', 'publishComment', 'likePost', 'likeComment', 'bookSearch'];
const missingMethods = API ? API_METHODS.filter((m) => typeof API[m] !== 'function') : API_METHODS;
ok(!vmError && missingMethods.length === 0 && !!API,
  'js/api.js 在沙箱里可加载，导出 9 个客户端方法（含 bookSearch）',
  vmError || ('缺方法：' + fmtList(missingMethods)));
ok(!API || typeof API.review === 'undefined',
  'js/api.js 不再导出审核客户端 api.review（审核在后端后台）',
  '仍然导出了 api.review');

async function callQuiet(fn, label) {
  try { await fn(); return ''; } catch (e) { return label + ' → ' + String(e && e.message).slice(0, 120); }
}

const callErrors = [];
if (API) {
  callErrors.push(await callQuiet(() => API.feed({ sort: 'new', page: 1 }), 'feed(new)'));
  callErrors.push(await callQuiet(() => API.feed({ sort: 'hot', page: 1 }), 'feed(hot)'));
  callErrors.push(await callQuiet(() => API.getPost(5), 'getPost'));
  callErrors.push(await callQuiet(() => API.user(7), 'user'));
  callErrors.push(await callQuiet(() => API.userContents(7, 2), 'userContents'));
  callErrors.push(await callQuiet(() => API.publishPost({
    title: '契约测试书评',
    category: '科幻',
    book: { name: '三体', isbn: '9787536692930', author: '刘慈欣', publisher: '重庆出版社' },
    content: '这是一段用于契约冒烟测试的推荐语正文，长度足够通过前端校验，不会被当成空内容拦下。',
  }), 'publishPost'));
  callErrors.push(await callQuiet(() => API.publishComment(5, '一段契约测试评论'), 'publishComment'));
  callErrors.push(await callQuiet(() => API.likePost(5), 'likePost'));
  callErrors.push(await callQuiet(() => API.likeComment(6), 'likeComment'));
}
const nonEmptyCallErrors = callErrors.filter(Boolean);
ok(nonEmptyCallErrors.length === 0, '9 组契约客户端调用全部成功', nonEmptyCallErrors.join(' | '));

function callsMatching(re) {
  return vmRun.calls.filter((c) => re.test(c.path));
}

const latestCalls = callsMatching(/^\/api\/post\/latest\?page=\d+$/);
const trendingCalls = callsMatching(/^\/api\/post\/trending\?page=\d+$/);
const latest1 = latestCalls.find((c) => c.path === '/api/post/latest?page=1');
const trending1 = trendingCalls.find((c) => c.path === '/api/post/trending?page=1');
ok(!!latest1 && latest1.method === 'GET' && !!trending1 && trending1.method === 'GET',
  'GET latest / trending 带 page 参数', JSON.stringify(vmRun.calls.map((c) => c.method + ' ' + c.path).slice(0, 6)));

const detailCall = vmRun.calls.find((c) => /^\/api\/post\/5$/.test(c.path));
ok(!!detailCall && detailCall.method === 'GET', 'GET /api/post/{pid} 详情', detailCall ? detailCall.method + ' ' + detailCall.path : '没有记录到请求');

const userCall = vmRun.calls.find((c) => /^\/api\/user\/7$/.test(c.path));
const userContentsCall = vmRun.calls.find((c) => /^\/api\/user\/7\/contents\?page=2$/.test(c.path));
ok(!!userCall && userCall.method === 'GET' && !!userContentsCall && userContentsCall.method === 'GET',
  'GET /api/user/{uid} 与 /api/user/{uid}/contents', '没有记录到用户请求');

const publishCall = vmRun.calls.find((c) => /^\/api\/post\/publish$/.test(c.path));
let publishBody = null;
try { publishBody = publishCall && publishCall.body ? JSON.parse(publishCall.body) : null; } catch (e) { publishBody = null; }
const publishKeys = publishBody && typeof publishBody === 'object' ? Object.keys(publishBody) : [];
const publishBodyOk = !!publishCall && publishCall.method === 'POST' && !!publishBody &&
  publishKeys.includes('title') && publishKeys.includes('category') && publishKeys.includes('book') &&
  publishKeys.includes('content') && Array.isArray(publishBody.category) && Array.isArray(publishBody.book) &&
  typeof publishBody.title === 'string' && typeof publishBody.content === 'string';
ok(publishBodyOk, 'POST /api/post/publish 请求体含 title / category / book / content',
  publishCall ? publishCall.method + ' body=' + publishCall.body : '没有记录到请求');

const commentCall = vmRun.calls.find((c) => /^\/api\/post\/5\/comment$/.test(c.path));
let commentBody = null;
try { commentBody = commentCall && commentCall.body ? JSON.parse(commentCall.body) : null; } catch (e) { commentBody = null; }
ok(!!commentCall && commentCall.method === 'POST' && !!commentBody && typeof commentBody.content === 'string' &&
  commentBody.content.length > 0, 'POST /api/post/{pid}/comment 请求体含 content',
  commentCall ? commentCall.method + ' body=' + commentCall.body : '没有记录到请求');

const likePostCall = vmRun.calls.find((c) => /^\/api\/post\/5\/like$/.test(c.path));
const likeCommentCall = vmRun.calls.find((c) => /^\/api\/comment\/6\/like$/.test(c.path));
const likeCalls = vmRun.calls.filter((c) => /\/like$/.test(c.path));
ok(!!likePostCall && !!likeCommentCall && likeCalls.every((c) => c.method === 'GET'),
  '点赞两类端点都存在，且请求方法是 GET（不是 POST）',
  likeCalls.length ? likeCalls.map((c) => c.method + ' ' + c.path).join('、') : '没有记录到点赞请求');

const apiTemplates = contractApi.map((e) => ({ path: e.path, method: e.method, re: endpointRe(e.path) }));
/* 路径与查询串分开比对：契约只写路径，query 由端点自身定义。 */
function pathOf(full) {
  const q = String(full || '').indexOf('?');
  return q === -1 ? String(full || '') : String(full).slice(0, q);
}
const badCallPaths = vmRun.calls.filter((c) => !apiTemplates.some((t) => t.re.test(pathOf(c.path))));
ok(badCallPaths.length === 0, 'api.js 发出的请求路径全部在契约内',
  badCallPaths.length ? badCallPaths.map((c) => c.path).join('、') : '');

function bestTemplate(value) {
  const matching = apiTemplates.filter((x) => x.re.test(value));
  if (!matching.length) return null;
  matching.sort((a, b) => {
    const pa = (a.path.match(/\{/g) || []).length;
    const pb = (b.path.match(/\{/g) || []).length;
    if (pa !== pb) return pa - pb;
    return b.path.length - a.path.length;
  });
  return matching[0];
}

const badCallMethods = [];
for (const c of vmRun.calls) {
  const t = bestTemplate(pathOf(c.path));
  if (t && t.method !== c.method) badCallMethods.push(c.method + ' ' + c.path + '（契约 ' + t.method + '）');
}
ok(badCallMethods.length === 0, 'api.js 发出的请求方法全部与契约一致', badCallMethods.join('、'));

/* --- 分页上限：config.MAX_PAGE / PAGE_SIZE + 越界页码被夹紧 --- */
const rmMaxPage = vmRun.RM && vmRun.RM.MAX_PAGE;
const rmPageSize = vmRun.RM && vmRun.RM.PAGE_SIZE;
ok(rmMaxPage === 5 && rmPageSize === 10,
  'config.js MAX_PAGE=5、PAGE_SIZE=10（契约 page 上限 5、每页 10）',
  'MAX_PAGE=' + rmMaxPage + ' PAGE_SIZE=' + rmPageSize);

const clampHighStart = vmRun.calls.length;
if (API) await callQuiet(() => API.feed({ sort: 'new', page: 99 }), 'feed(page=99)');
const clampHighCalls = vmRun.calls.slice(clampHighStart);
const clampLowStart = vmRun.calls.length;
if (API) await callQuiet(() => API.feed({ sort: 'new', page: 0 }), 'feed(page=0)');
const clampLowCalls = vmRun.calls.slice(clampLowStart);
ok(clampHighCalls.length === 1 && clampHighCalls[0].path === '/api/post/latest?page=5' &&
  clampLowCalls.length === 1 && clampLowCalls[0].path === '/api/post/latest?page=1',
  '分页页码被夹紧到 1..MAX_PAGE（99→5、0→1）',
  '99→' + (clampHighCalls[0] ? clampHighCalls[0].path : '无请求') + '；0→' + (clampLowCalls[0] ? clampLowCalls[0].path : '无请求'));

/* --- 反向静态检查：api.js 里出现的 /api/ 字面量必须都在契约里 --- */
function stripComments(src) {
  return String(src)
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/[^\n]*/g, '$1');
}

function stringLiterals(src) {
  const re = /'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`/g;
  const out = [];
  let m;
  while ((m = re.exec(src))) {
    out.push(m[0].slice(1, -1));
  }
  return out;
}

const apiCode = stripComments(safeRead('js/api.js'));
const apiLiterals = stringLiterals(apiCode).filter((s) => s.includes('/api/'));
const badLiterals = [];
for (const literal of apiLiterals) {
  /* 字面量可能带查询串或拼接前缀，只取路径部分比对。 */
  const value = pathOf(literal.trim());
  if (!value) continue;
  const exact = apiTemplates.some((t) => t.re.test(value));
  const prefix = contractApi.some((e) => e.path.startsWith(value) || shapeOf(e.path).startsWith(value));
  if (!exact && !prefix) badLiterals.push(literal.trim());
}
ok(badLiterals.length === 0, 'api.js 里出现的 /api/ 路径字面量都在契约里',
  badLiterals.length ? badLiterals.join('、') : '');
ok(/\/api\/book/.test(apiCode) && typeof API.bookSearch === 'function',
  'api.js 提供 bookSearch（查书走后端 /api/book）',
  'api.js 没有 /api/book 或没有 bookSearch');

/* --- 登录跳转：契约的 /login?redirect= + token —— 配置与 auth.js 都要对上 --- */
const authCfg = vmRun.RM && vmRun.RM.AUTH;
const authJs = stripComments(safeRead('js/auth.js'));
const authOk = !!authCfg && authCfg.loginPath === '/login' && authCfg.tokenParam === 'token' &&
  authCfg.cookieName === 'client_token' && /loginPath/.test(authJs) &&
  /redirect=/.test(authJs) && /encodeURIComponent/.test(authJs) &&
  /tokenParam/.test(authJs) && /storageKey/.test(authJs);
ok(authOk, '登录按契约走 {API_BASE}/login?redirect=…，token 存本机并回写 client_token',
  authCfg ? JSON.stringify({ loginPath: authCfg.loginPath, tokenParam: authCfg.tokenParam, cookieName: authCfg.cookieName }) : '没有 RM.AUTH');

/* ==========================================================================
 * E. 页面接线
 * ========================================================================== */
group('E', '页面接线（本地链接 / 导航 / 页脚 / 章节号 / sitemap / robots / _headers）');

const pageHtml = Object.fromEntries(PAGES.map(p => [p, safeRead(p + '.html')]));
const copySrc = safeRead('data/content.json');
let copyData;
let copyError = '';
try { copyData = JSON.parse(copySrc); } catch (err) { copyError = err.message; }
function copyAt(key) {
  if (!key) return undefined;
  return key.split('.').reduce((obj, part) => obj && typeof obj === 'object' && Object.hasOwn(obj, part) ? obj[part] : undefined, copyData);
}
function attributes(tag) {
  const attrs = new Map();
  const body = tag.replace(/^<\/?[^\s/>]+/, '').replace(/\/?>$/, '');
  for (const [, name, quoted, single, bare] of body.matchAll(/([^\s/=<>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) {
    attrs.set(name.toLowerCase(), quoted ?? single ?? bare ?? '');
  }
  return attrs;
}
const hasClass = (attrs, name) => (attrs.get('class') || '').split(/\s+/).includes(name);
const tagAttrs = (html) => [...html.matchAll(/<[a-z][\w:-]*\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi)].map(([tag]) => attributes(tag));
const pageAttrs = Object.fromEntries(PAGES.map(p => [p, tagAttrs(pageHtml[p])]));
const displayText = (tag, html) => {
  const a = attributes(tag);
  return stripHtml(copyAt(a.get('data-copy') || a.get('data-copy-html')) ?? html);
};

function localRefs(html) {
  const refs = [];
  const re = /\b(?:href|src)="([^"]*)"/g;
  let m;
  while ((m = re.exec(html))) {
    const raw = m[1].trim();
    if (!raw) continue;
    if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(raw)) continue; /* http(s) / data: / mailto: / javascript: */
    if (raw.startsWith('#')) continue;
    const clean = raw.split(/[?#]/)[0];
    if (!clean || clean.startsWith('/')) continue;
    refs.push(clean);
  }
  return [...new Set(refs)];
}

function refExists(rel) {
  const full = path.join(MAIN, rel);
  if (!fs.existsSync(full)) return false;
  try {
    if (fs.statSync(full).isDirectory()) return fs.existsSync(path.join(full, 'index.html'));
  } catch (e) { return false; }
  return true;
}

for (const p of PAGES) {
  const refs = localRefs(pageHtml[p]);
  const broken = refs.filter((r) => !refExists(r));
  ok(pageHtml[p].length > 0 && broken.length === 0,
    p + '.html 的本地 href/src 都能找到文件',
    pageHtml[p].length ? '缺：' + fmtList(broken) : '页面不存在');
}

function navOf(html) {
  const m = /<nav\b[^>]*class="[^"]*\bnav\b[^"]*"[^>]*>([\s\S]*?)<\/nav>/i.exec(html);
  if (!m) return null;
  const links = [];
  for (const [, tag, inner] of m[1].matchAll(/(<a\b[^>]*>)([\s\S]*?)<\/a>/gi)) {
    links.push({ href: attributes(tag).get('href'), text: displayText(tag, inner) });
  }
  return links;
}

const navProblems = [];
for (const p of PAGES) {
  const links = navOf(pageHtml[p]);
  if (p === '404' && !links) continue;
  if (!links) { navProblems.push(p + '：没有 nav'); continue; }
  const required = p === 'index'
    ? [['index.html', copyAt('chrome.nav.home')], ['#feed', copyAt('home.nav.feed')], ['submit.html', copyAt('chrome.nav.submit')]]
    : [['explore.html', copyAt('chrome.nav.explore')], ['submit.html', copyAt('chrome.nav.submit')]];
  if (p !== 'index' && links.some((link) => link.href === 'index.html')) required.push(['index.html', '首页']);
  if (links.length !== required.length || !required.every(([href, text]) => links.some((l) => l.href === href && l.text === text))) {
    navProblems.push(p + '：' + links.map((l) => l.text + '→' + l.href).join('、'));
  }
}
ok(navProblems.length === 0, '主导航：首页同页 #feed；内页推荐 / 投稿（允许加首页，404 可无导航）', navProblems.join('；'));

const footerProblems = PAGES.filter(p => {
  const footers = [...pageHtml[p].matchAll(/(<footer\b[^>]*>)([\s\S]*?)<\/footer\s*>/gi)];
  if (footers.length !== 1) return true;
  const attrs = attributes(footers[0][1]);
  return !attrs.has('data-site-footer') || !hasClass(attrs, 'site-foot') || footers[0][2].trim() !== '';
});
ok(footerProblems.length === 0, '8 页都只放一个空 footer.site-foot[data-site-footer]，内容交给 JS', fmtList(footerProblems));
const dir = ['index', 'explore', 'submit', 'quiz', 'book', 'report'].map(p => p + '.html');
const chromeJs = safeRead('js/site-chrome.js');
const sitemapLinks = [...chromeJs.matchAll(/\bhref:\s*['"]([^'"]+)['"]\s*,\s*key:\s*['"]([^'"]+)['"]/g)]
  .map(([, href, key]) => [href, copyAt(key)]);
ok(sitemapLinks.length === dir.length && dir.every(href => sitemapLinks.some(([link, label]) => link === href && typeof label === 'string' && label.trim())) &&
   /查书/.test(sitemapLinks.find(([href]) => href === 'book.html')?.[1] || ''),
  'site-chrome 的 sitemap 包含六个有文案的公开链接（含查书，无问书/审核）', JSON.stringify(sitemapLinks));

const reviewLinkProblems = [];
for (const p of PAGES) {
  if (/href="[^"]*review/i.test(pageHtml[p])) reviewLinkProblems.push(p);
}
ok(reviewLinkProblems.length === 0, '8 个公开页面没有任何指向 review.html 的链接（审核台已下线）',
  reviewLinkProblems.length ? '仍有入口：' + fmtList(reviewLinkProblems) : '');

/* --- 所有 data-copy 绑定都能在 content.json 里查到 --- */
const copyBound = [];
const copyMissing = [];
for (const p of PAGES) {
  for (const m of pageHtml[p].matchAll(/data-copy(?:-html|-attr|-meta|-jsonld)?="([^"]+)"/g)) {
    const spec = m[1];
    const keys = spec.split(';').map((part) => part.split(':').map((x) => x.trim())).filter((pair) => pair.length === 2).map((pair) => pair[1]);
    const list = keys.length ? keys : [spec];
    for (const key of list) {
      if (!/^[a-z][\w]*(\.[\w-]+)+$/i.test(key)) continue;
      copyBound.push(key);
      if (copyAt(key) === undefined) copyMissing.push(p + '.html → ' + key);
    }
  }
}
ok(copyMissing.length === 0,
  '页面里绑定的 ' + new Set(copyBound).size + ' 个文案键在 content.json 中都存在',
  copyMissing.slice(0, 6).join('；'));

/* --- 引导：讲登录、不讲页脚 --- */
const tourSrc = safeRead('js/tour.js');
const tourFooterSteps = (tourSrc.match(/id:\s*'footer'/g) || []).length;
ok(tourFooterSteps === 0 && !/tour\.(?:home|generic)\.footer\./.test(tourSrc) &&
   !/tour\.(?:home|generic)\.hud\./.test(tourSrc),
  '引导里没有页脚步骤，也没有「顶栏与登录」这类混说步骤',
  'footer 步骤=' + tourFooterSteps);
ok((tourSrc.match(/id:\s*'login'/g) || []).length === 2 &&
   /tour\.home\.login\./.test(tourSrc) && /tour\.generic\.login\./.test(tourSrc),
  '引导在首页与通用页都只讲「登录」一件事');
ok(String(copyAt('tour.home.login.title') || '') === '登录' &&
   String(copyAt('tour.generic.login.title') || '') === '登录',
  '登录步骤的标题就是「登录」',
  JSON.stringify([copyAt('tour.home.login.title'), copyAt('tour.generic.login.title')]));

/* --- 首页书页：摊开即有字，没有目录 --- */
const heroHtml = pageHtml['index'];
ok(!/hero__toc|hero__page--left|hero__page--right|hero__crease/.test(heroHtml) &&
   !/hero__toc|hero__page--left|hero__page--right|hero__crease/.test(safeRead('css/page-home.css')),
  '首页摊开的是一页纸，没有左右两页与目录',
  'index.html / page-home.css 里还有旧结构');
ok(/hero__page-title/.test(heroHtml) && /home\.hero\.spread\.title/.test(heroHtml) &&
   /home\.hero\.spread\.nextHint/.test(heroHtml),
  '书页里带标题与「接着读」的引导语');
ok(String(copyAt('home.hero.spread.contents') || '') === '' &&
   String(copyAt('home.hero.spread.item1') || '') === '',
  'content.json 里没有留下目录文案');

/* --- 首页「读后三事」栏目：趣味问答 / 查书 / 阅读报告 --- */
const toolsSection = /<section[^>]*id="tools"[\s\S]*?<\/section>/.exec(heroHtml);
ok(!!toolsSection, '首页有「读后三事」栏目（id="tools"）', 'index.html 里找不到 id="tools"');
if (toolsSection) {
  const block = toolsSection[0];
  const wantHref = ['quiz.html', 'book.html', 'report.html'];
  const hrefs = [...block.matchAll(/href="([^"]+)"/g)].map((m) => m[1]);
  ok(wantHref.every((h) => hrefs.includes(h)),
    '「读后三事」分别链到趣味问答、查书、阅读报告',
    '实际链接：' + hrefs.join('、'));
  /* 顺序上要在「一本书怎样被推荐」之后、「哪一页让你停了下来」之前 */
  const atTools = heroHtml.indexOf('id="tools"');
  const atFlow = heroHtml.indexOf('id="flow"');
  const atCta = heroHtml.indexOf('id="cta"');
  ok(atFlow >= 0 && atTools > atFlow && atCta > atTools,
    '「读后三事」放在「一本书怎样被推荐」之后、「哪一页让你停了下来」之前',
    'flow=' + atFlow + ' tools=' + atTools + ' cta=' + atCta);
  const toolNames = ['home.tools.items.quiz.name', 'home.tools.items.book.name', 'home.tools.items.report.name'];
  const toolTitles = toolNames.map((k) => String(copyAt(k) || ''));
  ok(toolTitles.every(Boolean) &&
     toolTitles[0] === '趣味问答' && toolTitles[1] === '查书' && toolTitles[2] === '阅读报告',
    '「读后三事」三张卡写对了：趣味问答 / 查书 / 阅读报告',
    JSON.stringify(toolTitles));
  /* 每个工具页自己都有编号，栏目里的章号必须对得上 */
  const chapterOk = toolNames.every((k, i) => {
    const declared = String(copyAt(k.replace('.name', '.chapter')) || '');
    const actual = String(copyAt(['quiz.head', 'book.head', 'report.head'][i] + '.number') || '');
    return declared === '第' + '一二三四五六七八九十'.charAt(actual - 1) + '章';
  });
  ok(chapterOk, '「读后三事」的章号与各页页面上的章号一致',
    toolNames.map((k) => copyAt(k.replace('.name', '.chapter'))).join('、'));
}

/* 章节号与章节名都由 content.json 提供：数字与「第 N 章」必须一致。 */
const CHAPTER_KEY = {
  explore: 'explore.chapter',
  submit: 'submit.chapter',
  quiz: 'quiz.head',
  book: 'book.head',
  report: 'report.head',
};
for (const p of Object.keys(CHAPTERS)) {
  const order = CHAPTERS[p];
  const key = CHAPTER_KEY[p];
  const num = copyAt(key + '.number');
  const label = copyAt(key + '.label') || copyAt(key + '.chapter') || '';
  const numOk = String(num || '').trim() === String(order).padStart(2, '0');
  const labelOk = new RegExp('第\\s*' + '一二三四五六七八九十'.charAt(order - 1) + '\\s*章').test(String(label)) ||
    /^[一-龥]{2,6}$/.test(String(label).trim());
  const html = pageHtml[p];
  /* 章节号可以由 chap__no 或专用的印章（explore 用 explore-head__seal）承载。 */
  const marks = html.match(/data-copy="([^"]*(?:\.number|chapter)[^"]*)"/g) || [];
  const bound = marks.some((m) => m.includes(key));
  ok(numOk && labelOk && bound,
    p + '.html 章节号 = 第 ' + String(order).padStart(2, '0') + ' 章（由 content.json 绑定）',
    'number=' + num + ' label=' + label + ' 绑定=' + bound);
}
const staleChapter = [];
for (const p of PAGES) {
  if (/第七章|第 07 章|第八章|第 08 章/.test(pageHtml[p])) staleChapter.push(p + '.html');
}
const tourJs = safeRead('js/tour.js');
if (/第七章|第 07 章|七章/.test(tourJs)) staleChapter.push('js/tour.js');
ok(staleChapter.length === 0, '没有旧的第七章 / 八章残留（页面与 tour.js）', staleChapter.join('、'));

/* --- canonical / og --- */
const canonicalProblems = [];
for (const p of PAGES) {
  if (p === '404') continue;
  const m = /<link\b[^>]*rel="canonical"[^>]*href="([^"]*)"/i.exec(pageHtml[p]);
  if (!m || !m[1].startsWith(GH)) canonicalProblems.push(p + '：' + (m ? m[1] : '没有 canonical'));
}
ok(canonicalProblems.length === 0, '每个公开页面 canonical 指向 GitHub Pages', canonicalProblems.join('；'));

const ogProblems = [];
for (const p of PAGES) {
  if (p === '404') continue;
  const m = /<meta\b[^>]*property="og:url"[^>]*content="([^"]*)"/i.exec(pageHtml[p]);
  if (!m || !m[1].startsWith(GH)) ogProblems.push(p + '：' + (m ? m[1] : '没有 og:url'));
}
ok(ogProblems.length === 0, '每个公开页面 og:url 指向 GitHub Pages', ogProblems.join('；'));

/* Cloudflare Pages 现在是正式入口，但 canonical / sitemap / robots 仍以 GitHub Pages 为准：
   页面、sitemap、robots、_headers 里不允许出现 pages.dev；README 写部署地址不算残留。 */
const cfResidue = [];
for (const p of PAGES) if (/reading-month\.pages\.dev/.test(pageHtml[p])) cfResidue.push(p + '.html');
if (/reading-month\.pages\.dev/.test(safeRead('sitemap.xml'))) cfResidue.push('sitemap.xml');
if (/reading-month\.pages\.dev/.test(safeRead('robots.txt'))) cfResidue.push('robots.txt');
if (/reading-month\.pages\.dev/.test(safeRead('_headers'))) cfResidue.push('_headers');
ok(cfResidue.length === 0, '页面 / sitemap / robots / _headers 里没有 Cloudflare Pages 域名残留', fmtList(cfResidue));

/* --- sitemap / robots / _headers --- */
const sitemap = safeRead('sitemap.xml');
const locs = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1].trim());
const expectedLocs = [GH, GH + 'explore.html', GH + 'submit.html', GH + 'quiz.html', GH + 'book.html', GH + 'report.html'];
const sortedLocs = [...locs].sort();
const sortedExpected = [...expectedLocs].sort();
ok(locs.length === 6, 'sitemap.xml 收 6 个公开 URL', '实际 ' + locs.length + ' 个：' + fmtList(locs));
ok(sortedLocs.join('|') === sortedExpected.join('|'),
  'sitemap URL 集合 = GH Pages 的 6 个公开页面（home + 5 章）',
  '实际：' + fmtList(locs));
const sitemapBad = locs.filter((u) => !u.startsWith(GH) || /\/ask|\/review|\/404|\/post\.html/.test(u));
ok(sitemapBad.length === 0, 'sitemap 不指向 pages.dev，也不收 ask / review / 404 / post', fmtList(sitemapBad));

const robots = safeRead('robots.txt');
const sitemapLine = (/^Sitemap:\s*(\S+)\s*$/im.exec(robots) || [])[1] || '';
ok(sitemapLine === GH + 'sitemap.xml', 'robots.txt 的 Sitemap 指向 GitHub Pages', sitemapLine || '没有 Sitemap 行');
ok(robots.length > 0 && !/\/review/i.test(robots) && !/reading-month\.pages\.dev/i.test(robots),
  'robots.txt 没有 /review 残留，也没有 pages.dev 残留', robots.replace(/\s+/g, ' ').slice(0, 120));

const headersTxt = safeRead('_headers');
const headerLines = headersTxt.split(/\r?\n/);
const reviewSection = headerLines.some((l) => /^\/review(?:\.html)?\s*$/.test(l.trim()));
ok(headersTxt.length > 0 && !reviewSection, '_headers 存在，且已无 /review、/review.html 的 noindex 段',
  headersTxt ? (reviewSection ? '仍有 /review 段' : '') : '_headers 不存在');
ok(!/\/api\/chat/i.test(headersTxt), '_headers 没有 /api/chat 规则', '仍残留 /api/chat');

/* ==========================================================================
 * F. 前端约定
 * ========================================================================== */
group('F', '前端约定（脚本顺序 / 无写死数据 / 无外链 / 题库 / 音乐 / 署名）');

for (const p of Object.keys(PAGE_SCRIPT)) {
  const html = pageHtml[p];
  const configAt = html.search(/<script src="js\/config\.js(?:\?[^"]*)?"/);
  const uiAt = html.indexOf('<script src="js/ui.js"');
  const scriptAt = html.indexOf('<script src="' + PAGE_SCRIPT[p] + '"');
  const orderOk = configAt >= 0 && uiAt >= 0 && scriptAt >= 0 && configAt < uiAt && uiAt < scriptAt;
  ok(orderOk, p + '.html 按顺序引入 config → ui → ' + PAGE_SCRIPT[p],
    '位置 config=' + configAt + ' ui=' + uiAt + ' page=' + scriptAt);
}

const writeDataWords = ['likeCount', 'commentCount', 'viewCount', 'reviewStatus', 'FALLBACK_FEED', 'feed.json'];
const htmlDataProblems = [];
for (const p of PAGES) {
  for (const word of writeDataWords) {
    if (pageHtml[p].includes(word)) htmlDataProblems.push(p + '.html 含 ' + word);
  }
  if (/<script(?![^>]*\bsrc=)[^>]*>[\s\S]*?\bfetch\s*\(/i.test(pageHtml[p])) htmlDataProblems.push(p + '.html 内联脚本里有 fetch(');
}
ok(htmlDataProblems.length === 0, 'HTML 没有直接写死 feed 数据，也没有内联 fetch',
  htmlDataProblems.slice(0, 6).join('；'));

const externalProblems = [];
for (const p of PAGES) {
  const tags = pageHtml[p].match(/<(script|img|link)\b[^>]*>/gi) || [];
  for (const tag of tags) {
    let external = false;
    let kind = '';
    if (/^<script/i.test(tag)) {
      const src = (/src="([^"]*)"/i.exec(tag) || [])[1] || '';
      if (/^(?:https?:)?\/\//i.test(src)) { external = true; kind = 'script'; }
    } else if (/^<img/i.test(tag)) {
      const src = (/src="([^"]*)"/i.exec(tag) || [])[1] || '';
      if (/^(?:https?:)?\/\//i.test(src)) { external = true; kind = 'img'; }
    } else {
      const rel = (/rel="([^"]*)"/i.exec(tag) || [])[1] || '';
      if (/stylesheet|preload|icon|manifest/i.test(rel)) {
        const href = (/href="([^"]*)"/i.exec(tag) || [])[1] || '';
        if (/^(?:https?:)?\/\//i.test(href)) { external = true; kind = 'link'; }
      }
    }
    if (external) externalProblems.push(p + '.html 外链 ' + kind + '：' + tag.slice(0, 100));
  }
}
const cssExternal = grep(walkFiles(['.css']), /url\(\s*['"]?https?:\/\//i);
const htmlCssUrlExternal = grep(PAGES.map((p) => abs(p + '.html')), /url\(\s*['"]?https?:\/\//i);
ok(externalProblems.length === 0 && cssExternal.length === 0 && htmlCssUrlExternal.length === 0,
  '没有外链 http(s) 的 css / js / img',
  [...externalProblems, ...cssExternal.map((h) => h.rel + ':' + h.line), ...htmlCssUrlExternal.map((h) => h.rel + ':' + h.line)].slice(0, 6).join('；'));

const INLINE_MOCK_WORDS = [
  'MOCK', 'FALLBACK_FEED', '示例数据', '假数据', 'demoFeed', 'demoPersona',
  'rm-demo-v1', 'mock/api', 'mockLookup', 'samplePosts', 'DEMO_POSTS', '内置示例',
];
const inlineMockHits = grep(walkFiles(['.html', '.js', '.css'], ['functions']), new RegExp(INLINE_MOCK_WORDS.map(escapeRe).join('|')));
ok(inlineMockHits.length === 0, 'HTML / JS / CSS 里没有内联 mock 假数据', hitDetail(inlineMockHits));

let quizData = null;
try { quizData = JSON.parse(safeRead('data/quiz.json')); } catch (e) { quizData = null; }
const quizCounts = quizData ? [(quizData.emoji || []).length, (quizData.fill || []).length] : [null, null];
ok(quizCounts[0] === 84 && quizCounts[1] === 84,
  'quiz.json emoji / fill 各 84 条',
  'emoji=' + quizCounts[0] + ' fill=' + quizCounts[1]);

const dataFiles = fs.existsSync(abs('data'))
  ? fs.readdirSync(abs('data')).filter((f) => fs.statSync(path.join(abs('data'), f)).isFile()).sort()
  : [];
ok(dataFiles.includes('quiz.json') && dataFiles.includes('content.json') &&
  !dataFiles.some((f) => /feed|posts|snapshot/i.test(f)),
  'data/ 只有 quiz.json 与 content.json（没有 feed 快照）', '实际：' + fmtList(dataFiles));

ok(!has('js/music.js') && !has('css/music.css') && !has('js/shell.js') && !has('js/clock.js') && !has('css/page-clock.css'),
  '音乐播放器、跨页外壳与阅读时钟整站已删除',
  ['js/music.js', 'css/music.css', 'js/shell.js', 'js/clock.js', 'css/page-clock.css'].filter(has).join('、') || '仍有残留');

const musicRefs = grep(walkFiles(['.html', '.js', '.css'], ['functions']),
  /["'](?:js\/)?(?:music|shell|clock)\.js["']|["']css\/(?:music|page-clock)\.css["']|assets\/music\//);
ok(musicRefs.length === 0, '没有任何页面或脚本再引用音乐 / 外壳 / 时钟', hitDetail(musicRefs));

const poweredText = String(copyAt('chrome.footer.powered') || '');
ok(poweredText === POWERED,
  'content.json 里的署名一字不差：' + POWERED,
  '实际：' + poweredText);
const poweredMissing = PAGES.filter((p) => !pageHtml[p].includes('data-site-footer'));
ok(poweredMissing.length === 0, '8 个页面都由 site-chrome 渲染统一页脚（含署名）', fmtList(poweredMissing));

const reportJs = safeRead('js/report.js');
const badgeIds = Object.keys((copyAt('report.badges.items') || {}));
const badgeCount = badgeIds.length;
const reportHtml = pageHtml['report'];
const badgeRules = (reportJs.match(/\{ id: '[a-z0-9_-]+', stat: '/g) || []).length;
ok(!/问道者/.test(reportJs) && !/问道者/.test(reportHtml) &&
  badgeCount === 7 && badgeRules === 7 &&
  badgeIds.every((id) => reportJs.includes("id: '" + id + "'")),
  '阅读报告是 7 枚勋章：文案在 content.json，业务规则在 report.js',
  'JSON 徽章=' + badgeCount + ' 规则条目=' + badgeRules + '；问道者=' + (/问道者/.test(reportJs + reportHtml) ? '仍在' : '已删'));

/* 引导层（tour.js）的两个历史坑：
 *   1) 领线是 SVGElement，没有 hidden 这个 IDL 属性，写 .hidden 不落到 DOM，
 *      虚线箭头会永远留在屏幕上；
 *   2) 关闭引导后四条遮罩带仍留在 DOM 里，若还吃点击就是一层看不见的满屏
 *      遮罩，顶栏「登录 / 信息流 / 投稿」全部点不动。
 * 两条都在运行时有断言（group G），这里再加一道静态防线。 */
const tourLayerJs = safeRead('js/tour.js');
const tourCss = safeRead('css/page-tour.css');
ok(!/\b(?:els\.)?[A-Za-z_$][\w$]*\.hidden\s*=/.test(tourLayerJs),
  'tour.js 不再用 element.hidden 属性（SVG 领线隐藏会失效）',
  (tourLayerJs.match(/[^\n]*\.hidden\s*=[^\n]*/g) || []).slice(0, 3).join(' | '));
ok(/setHidden\s*\(/.test(tourLayerJs) && /setAttribute\('hidden'/.test(tourLayerJs),
  'tour.js 用 setHidden() 统一读写 hidden 属性',
  '没有 setHidden() 辅助函数');
const shadePointerNone = /\.tour__shade\s*\{[^}]*pointer-events:\s*none/.test(tourCss);
const shadePointerAuto = /\.tour\.is-open\s+\.tour__shade\s*\{[^}]*pointer-events:\s*auto/.test(tourCss);
ok(shadePointerNone && shadePointerAuto,
  '遮罩带默认不吃点击，只在引导打开时挡点击（关闭后不会吞掉全站点击）',
  '默认 none=' + shadePointerNone + '；is-open auto=' + shadePointerAuto);

/* ==========================================================================
 * G. 运行时检查（可选 --runtime）
 * 用 tools/browser.mjs 的共用矩阵：8 页 × 360/390/1440，路由 fixture 挡在前面，
 * 不屏蔽 console.error / pageerror / 失败请求；后端不可达只按路径判定，不靠文本过滤。
 * ========================================================================== */
group('G', '运行时检查（8 页 × 360/390/1440 溢出与 pageerror）');

/* 引导层运行时回归：
 *   - 走完导览后，虚线箭头必须消失（曾经因为 SVG 没有 hidden 属性而永远留在屏幕上）；
 *   - 关闭导览后，顶栏与导航必须重新可点（曾经被一层看不见的满屏遮罩吞掉点击）。
 * 这两条是用户实际报障的现象，必须在真浏览器里断言点击命中，不能只看样式。 */
async function runTourRuntime(browser, base) {
  const ctx = await preparePage(browser, { width: 390, height: 844, dpr: 2 }, base, false);
  const page = ctx.page;
  const errors = [...ctx.errors];
  let arrowHidden = false;
  let clickableAfter = false;
  let navWorks = false;
  try {
    await page.goto(pageUrl(base, 'index'), { waitUntil: 'load', timeout: 20000 });
    await page.waitForFunction(() => window.RM && window.RM.tour, null, { timeout: 10000 });
    await page.waitForTimeout(900);

    /* 走完最后一步（第 6 步是「引导到此结束」，再点一次完成） */
    for (let i = 0; i < 8; i += 1) {
      const state = await page.evaluate(() => (window.RM.tour ? window.RM.tour.state() : null));
      if (!state || !state.opened) break;
      await page.evaluate(() => window.RM.tour.next());
      await page.waitForTimeout(220);
    }
    await page.waitForTimeout(600);

    const after = await page.evaluate(() => {
      const leader = document.querySelector('.tour__leader');
      const leaderCs = leader ? getComputedStyle(leader) : null;
      const arrowGone = !!leader && (leader.hasAttribute('hidden') || leaderCs.display === 'none');
      /* 遮罩带是否还在吃点击 */
      const shades = Array.prototype.slice.call(document.querySelectorAll('.tour__shade'));
      const eating = shades.filter((s) => getComputedStyle(s).pointerEvents === 'auto');
      /* 命中测试：顶栏登录按钮与「信息流」链接必须是真正的页面元素 */
      const hit = (x, y) => {
        const e = document.elementFromPoint(x, y);
        return e ? (e.closest('.js-auth') ? 'auth' : e.closest('.nav') ? 'nav' : 'other') : 'none';
      };
      const auth = document.querySelector('.js-auth');
      const ar = auth ? auth.getBoundingClientRect() : null;
      const feed = document.querySelector('.nav a[href="#feed"]');
      const fr = feed ? feed.getBoundingClientRect() : null;
      return {
        arrowGone: arrowGone,
        eating: eating.length,
        authHit: ar ? hit(ar.left + ar.width / 2, ar.top + ar.height / 2) : 'none',
        feedHit: fr ? hit(fr.left + fr.width / 2, fr.top + fr.height / 2) : 'none',
        open: document.querySelector('.tour').classList.contains('is-open'),
      };
    });
    arrowHidden = after.arrowGone;
    clickableAfter = after.eating === 0 && after.authHit === 'auth' && after.feedHit === 'nav';

    /* 真点一次「信息流」：页面应当滚动到信息流，而不是毫无反应 */
    if (clickableAfter) {
      const before = await page.evaluate(() => window.scrollY);
      await page.click('.nav a[href="#feed"]');
      await page.waitForTimeout(700);
      const afterY = await page.evaluate(() => window.scrollY);
      navWorks = afterY > before + 50;
    }
  } catch (err) {
    errors.push('导览回归失败: ' + String(err && err.message).slice(0, 160));
  }
  await ctx.context.close();
  ok(arrowHidden, '导览结束后虚线箭头已消失（SVG 领线能真正隐藏）',
    errors.slice(0, 2).join(' | '));
  ok(clickableAfter, '导览结束后顶栏登录 / 信息流重新可点（没有隐形遮罩挡点击）',
    errors.slice(0, 2).join(' | '));
  ok(navWorks && errors.length === 0, '导览结束后点「信息流」真的滚动到信息流',
    errors.slice(0, 3).join(' | '));
}

async function runRuntime() {
  let browser;
  try {
    browser = await launchBrowser();
  } catch (err) {
    skip('G Chromium 启动', '浏览器不可用（SKIP）：' + String(err && err.message).slice(0, 160));
    return;
  }

  let site = null;
  try {
    site = await serveSite(0);
    const base = site.base;
    for (const vp of VIEWPORTS) {
      for (const p of PAGES) {
        const ctx = await preparePage(browser, vp, base, true);
        const errors = [...ctx.errors];
        let overflow = null;
        let title = '';
        try {
          const url = pageUrl(base, p, { fixtures: true });
          await ctx.open(url, p);
          const state = await ctx.page.evaluate(() => ({
            overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
            title: document.title,
          }));
          overflow = state.overflow;
          title = state.title;
        } catch (err) {
          errors.push('打开失败: ' + String(err && err.message).slice(0, 160));
        }
        await ctx.context.close();
        ok(overflow === 0 && errors.length === 0 && !!title,
          p + '.html @' + vp.width + 'px 无横向溢出、无 pageerror、标题已填',
          (overflow !== 0 && overflow !== null ? 'overflow=' + overflow + 'px ' : '') +
          (title ? '' : '标题为空 ') + errors.slice(0, 3).join(' | '));
      }
    }
    await runTourRuntime(browser, base);
  } finally {
    try { await browser.close(); } catch (e) { /* ignore */ }
    if (site) site.stop();
  }
}

if (RUNTIME) {
  await runRuntime();
} else {
  skip('G 运行时检查', '未启用（加 --runtime 可跑 6 页 × 360/390 溢出检查）');
}

/* ==========================================================================
 * 汇总
 * ========================================================================== */
const total = passed + failed;
console.log('\n' + total + ' 项：' + passed + ' 通过 · ' + failed + ' 失败' + (skipped ? ' · ' + skipped + ' 跳过' : ''));
if (failed) {
  console.log('\n失败项：\n - ' + failures.join('\n - '));
  process.exit(1);
}
console.log('全绿：文件 / 无 AI / 无 Mock / 契约 / 页面接线 / 前端约定' + (RUNTIME ? ' / 运行时' : '') + ' 都符合目标态。');
process.exit(0);