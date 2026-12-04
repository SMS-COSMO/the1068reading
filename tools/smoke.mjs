#!/usr/bin/env node
/* ==========================================================================
 * smoke.mjs —— 静态契约冒烟测试（零依赖、零网络）
 *
 * 用法（在 main/ 目录下）：
 *   node tools/smoke.mjs            只跑静态断言（A–F）
 *   node tools/smoke.mjs --runtime  加跑 G：起 tools/serve.mjs + playwright-core，
 *                                   对 6 个主页面做 360 / 390 宽度溢出与 pageerror 检查
 *
 * 目标态（2026-12）：
 *   - 站点只有一条数据通道：api_from_backend.md 记录的真实后端（js/config.js 的 API_BASE）
 *   - 没有 ask 页 / 本机 AI 网关 / functions/api/chat.js / mock 快照 / ?type=test 演示模式
 *   - 章节号 index 01 / explore 02 / submit 03 / quiz 04 / book 05 / report 06
 *   - 线上只剩 GitHub Pages：https://sms-cosmo.github.io/the1068reading/
 *
 * 断言分组：
 *   A 文件完整性：该有的 9 个 HTML 在；该删的 AI/mock 文件不在
 *   B 无 AI 残留：html / css / js / xml / md / functions 里 AI 词表命中数为 0
 *   C 无 Mock 残留：html / js / css / package.json 里演示模式词表命中数为 0
 *   D 契约一致：解析 api_from_backend.md；js/api.js 覆盖全部端点、方法、请求体、分页上限
 *   E 页面接线：本地链接存在、导航 星图/投稿、页脚、章节号、sitemap / robots / _headers
 *   F 前端约定：脚本顺序、无写死 feed 数据、无外链、无内联假数据、题库 / 音乐 / 署名
 *   G 运行时可选项：6 个主页面 × 360/390 无横向溢出、无 pageerror（后端不可用导致的网络错误忽略）
 *
 * 输出：逐项 `ok` / `FAIL`，末尾 `N 项：P 通过 · F 失败 · S 跳过`；有失败时 exit(1)。
 * 零依赖：只用 node 内置模块；D 组用 node:vm 把 js/api.js 放进无网络沙箱演练请求。
 * ========================================================================== */

import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MAIN = path.resolve(HERE, '..');
const ROOT = path.resolve(MAIN, '..');
const CONTRACT = path.join(ROOT, 'api_from_backend.md');
const RUNTIME = process.argv.includes('--runtime') || process.env.SMOKE_RUNTIME === '1';

const GH = 'https://sms-cosmo.github.io/the1068reading/';
const PAGES = ['index', 'explore', 'submit', 'quiz', 'book', 'report', 'post', 'review', '404'];
const CHAPTERS = { index: 1, explore: 2, submit: 3, quiz: 4, book: 5, report: 6 };
const MAIN_PAGES = ['index', 'explore', 'submit', 'quiz', 'book', 'report'];
const PAGE_SCRIPT = {
  index: 'js/home.js',
  explore: 'js/explore.js',
  submit: 'js/submit.js',
  quiz: 'js/quiz.js',
  book: 'js/book.js',
  report: 'js/report.js',
  post: 'js/post.js',
  review: 'js/review.js',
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
ok(missingPages.length === 0, '9 个页面都存在', '缺：' + fmtList(missingPages));

const MUST_GONE = [
  ['ask.html', 'ask.html'],
  ['js/ask.js', 'js/ask.js'],
  ['js/ai-local.js', 'js/ai-local.js'],
  ['css/page-ask.css', 'css/page-ask.css'],
  ['functions/api/chat.js', 'functions/api/chat.js'],
  ['mock/', 'mock/（演示快照目录）'],
  ['tools/mock-server.mjs', 'tools/mock-server.mjs'],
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
  '/api/post/latest?page={v}',
  '/api/post/trending?page={v}',
  '/api/post/{pid}',
  '/api/user/{uid}',
  '/api/user/{uid}/contents?page={v}',
  '/api/post/publish',
  '/api/post/{pid}/comment',
  '/api/post/{pid}/like',
  '/api/comment/{cid}/like',
];
const parsedShapes = new Set(contract.map((e) => shapeOf(e.path) + ' ' + e.method));
const missingContract = EXPECTED_CONTRACT.filter((p) => {
  const shape = shapeOf(p);
  return ![...parsedShapes].some((s) => s.startsWith(shape + ' ')) &&
    !contract.some((e) => shapeOf(e.path) === shape);
});
const loginEntry = contract.find((e) => e.path.startsWith('/login'));
/* 契约 9 个核心端点 + 展示站扩展 5 个（/api/me、/api/book、审核 queue/stats/{pid}） */
const EXTRA_CONTRACT = ['/api/me', '/api/book', '/api/review/queue', '/api/review/stats', '/api/review/{}'];
const barePath = (p) => shapeOf(String(p).split('?')[0]);
const missingExtra = EXTRA_CONTRACT.filter((p) => !contract.some((e) => barePath(e.path) === barePath(p)));
ok(contractSrc.length > 0 && missingContract.length === 0 && missingExtra.length === 0 && !!loginEntry
  && contractApi.length === 9 + EXTRA_CONTRACT.length,
  '契约文档解析出 14 个 API 端点（9 核心 + 5 扩展）+ 登录跳转',
  '缺：' + fmtList([...missingContract, ...missingExtra]) + '；解析到 API ' + contractApi.length + ' 个；login=' + (loginEntry ? loginEntry.method : '无'));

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
const badCallPaths = vmRun.calls.filter((c) => !apiTemplates.some((t) => t.re.test(c.path)));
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
  const t = bestTemplate(c.path);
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
  const value = literal.trim();
  if (!value) continue;
  const exact = apiTemplates.some((t) => t.re.test(value));
  const prefix = contractApi.some((e) => e.path.startsWith(value) || shapeOf(e.path).startsWith(value));
  if (!exact && !prefix) badLiterals.push(value);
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

const pageHtml = {};
for (const p of PAGES) pageHtml[p] = safeRead(p + '.html');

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
  const re = /<a\b[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi;
  let lm;
  while ((lm = re.exec(m[1]))) {
    links.push({ href: lm[1].trim(), text: stripHtml(lm[2]) });
  }
  return links;
}

const navProblems = [];
for (const p of PAGES) {
  if (p === '404') continue;
  const links = navOf(pageHtml[p]);
  if (!links) { navProblems.push(p + '：没有 nav'); continue; }
  const hrefs = links.map((l) => l.href);
  const texts = links.map((l) => l.text);
  const expectedHrefs = ['explore.html', 'submit.html'];
  const expectedTexts = ['星图', '投稿'];
  const setOk = (actual, expected) => actual.length === expected.length &&
    expected.every((v) => actual.indexOf(v) >= 0);
  if (links.length !== 2 || !setOk(hrefs, expectedHrefs) || !setOk(texts, expectedTexts)) {
    navProblems.push(p + '：' + links.map((l) => l.text + '→' + l.href).join('、'));
  }
}
ok(navProblems.length === 0, '8 个页面 nav 恰好 星图 / 投稿 两个链接', navProblems.join('；'));
const fourOhFourNav = navOf(pageHtml['404']);
const fourOhFourLinks = fourOhFourNav || [];
ok(!fourOhFourNav || (fourOhFourLinks.length === 2 &&
  ['explore.html', 'submit.html'].every((h) => fourOhFourLinks.some((l) => l.href === h))),
  '404 页要么没有导航，要么也是 星图 / 投稿 两项',
  fourOhFourNav ? fourOhFourLinks.map((l) => l.text + '→' + l.href).join('、') : '');

function footerLinks(html) {
  const footer = /<footer\b[^>]*class="[^"]*site-foot[^"]*"[^>]*>([\s\S]*?)<\/footer>/i.exec(html);
  if (!footer) return null;
  const blocks = [...footer[1].matchAll(/<div\b[^>]*class="[^"]*site-foot__links[^"]*"[^>]*>([\s\S]*?)<\/div>/gi)]
    .map((m) => m[1]);
  const links = [];
  for (const block of blocks) {
    const re = /<a\b[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi;
    let m;
    while ((m = re.exec(block))) links.push({ href: m[1].trim(), text: stripHtml(m[2]) });
  }
  return links;
}

const footerProblems = [];
for (const p of PAGES) {
  if (p === '404') continue;
  const links = footerLinks(pageHtml[p]);
  if (!links) { footerProblems.push(p + '：没有页脚'); continue; }
  if (links.some((l) => /ask/i.test(l.href) || /问书/.test(l.text))) footerProblems.push(p + '：仍有问书链接');
  const bookLink = links.find((l) => /查书/.test(l.text));
  if (bookLink && /导读员/.test(bookLink.text)) footerProblems.push(p + '：查书标签仍写导读员');
  if (bookLink && !/百科/.test(bookLink.text)) footerProblems.push(p + '：查书标签没有百科字样');
  if (p !== 'review' && !bookLink) footerProblems.push(p + '：页脚没有查书链接');
}
ok(footerProblems.length === 0, '页脚 site-foot__links 无问书，查书标签为百科词条', footerProblems.join('；'));

const reviewLinkProblems = [];
for (const p of PAGES) {
  if (p === 'review') continue;
  if (/href="[^"]*review/i.test(pageHtml[p])) reviewLinkProblems.push(p);
}
ok(reviewLinkProblems.length === 0, '公开页面没有任何 review 链接（审核台零入口）',
  reviewLinkProblems.length ? '有入口：' + fmtList(reviewLinkProblems) : '');

const CN_NUM = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };
function numOf(raw) {
  const s = String(raw || '').trim();
  if (/^0\d$/.test(s)) return Number(s);
  if (/^\d+$/.test(s)) return Number(s);
  return CN_NUM[s] || null;
}
for (const p of Object.keys(CHAPTERS)) {
  const html = pageHtml[p];
  const re = /<span class="chap__no">([^<]*)<\/span>\s*第([一二三四五六七八九十]+)章\s*·/;
  const m = re.exec(html);
  const order = CHAPTERS[p];
  const num = m ? numOf(m[1]) : null;
  const headingNum = m ? numOf(m[2]) : null;
  ok(!!m && num === order && headingNum === order,
    p + '.html 章节号 = 第 ' + String(order).padStart(2, '0') + ' 章',
    m ? 'chap__no=「' + m[1].trim() + '」/ 第「' + m[2] + '」章，期望 ' + order : '没有匹配到「第X章 · 」的 .chap__no');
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

const cfResidue = [];
for (const p of PAGES) if (/reading-month\.pages\.dev/.test(pageHtml[p])) cfResidue.push(p + '.html');
if (/reading-month\.pages\.dev/.test(safeRead('sitemap.xml'))) cfResidue.push('sitemap.xml');
if (/reading-month\.pages\.dev/.test(safeRead('robots.txt'))) cfResidue.push('robots.txt');
if (/reading-month\.pages\.dev/.test(safeRead('_headers'))) cfResidue.push('_headers');
if (/reading-month\.pages\.dev/.test(safeRead('README.md'))) cfResidue.push('README.md');
ok(cfResidue.length === 0, '站点文件里没有 Cloudflare Pages 域名残留', fmtList(cfResidue));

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
  'robots.txt 不写 /review，也没有 pages.dev 残留', robots.replace(/\s+/g, ' ').slice(0, 120));

const headersTxt = safeRead('_headers');
const headerLines = headersTxt.split(/\r?\n/);
const reviewIdx = headerLines.findIndex((l) => /^\/review\s*$/.test(l.trim()));
const reviewNoindex = reviewIdx >= 0 &&
  headerLines.slice(reviewIdx + 1, reviewIdx + 4).some((l) => /X-Robots-Tag:.*noindex/i.test(l));
ok(headersTxt.length > 0 && reviewNoindex, '_headers 存在，且 /review 带 X-Robots-Tag: noindex',
  headersTxt ? (reviewIdx < 0 ? '没有 /review 段' : '下一行没有 noindex') : '_headers 不存在');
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
ok(dataFiles.length === 1 && dataFiles[0] === 'quiz.json',
  'data/ 只有 quiz.json（没有 feed 快照）', '实际：' + fmtList(dataFiles));

const musicFiles = fs.existsSync(abs('assets/music'))
  ? fs.readdirSync(abs('assets/music')).filter((f) => /\.mp3$/i.test(f)).sort()
  : [];
const musicShort = musicFiles.filter((f) => sizeOf('assets/music/' + f) <= 0);
ok(musicFiles.length === 12 && musicShort.length === 0,
  'assets/music 下 12 首 mp3 都在',
  '实际 ' + musicFiles.length + ' 首；异常：' + fmtList(musicShort));

const powered = safeRead('js/powered.js');
ok(powered.includes('Powered by yykkxx/DeepSeek v4.1 flash 1017'),
  'js/powered.js 署名文案一字不差', powered ? '找不到完整署名文案' : 'js/powered.js 不存在');
const poweredMissing = PAGES.filter((p) => !pageHtml[p].includes('js/powered.js'));
ok(poweredMissing.length === 0, '9 个页面都挂了 js/powered.js', fmtList(poweredMissing));

const reportJs = safeRead('js/report.js');
const badgeCount = (reportJs.match(/\bid:\s*'[a-z0-9_-]+',\s*mark:/g) || []).length;
const reportHtml = pageHtml['report'];
ok(!/问道者/.test(reportJs) && !/问道者/.test(reportHtml) && /七枚/.test(reportHtml) && badgeCount === 7,
  '阅读报告是 7 枚勋章（已去掉「问道者」）',
  '勋章条目=' + badgeCount + '；问道者=' + (/问道者/.test(reportJs + reportHtml) ? '仍在' : '已删'));

/* ==========================================================================
 * G. 运行时检查（可选 --runtime）
 * ========================================================================== */
group('G', '运行时检查（6 个主页面 × 360/390 溢出与 pageerror）');

const NETWORK_ERROR_RE = /Failed to load resource|net::ERR|ERR_|Failed to fetch|NetworkError|CORS|reader\.the1068|Access to fetch|status of 4\d\d|status of 5\d\d|Load failed|fetch failed/i;

async function runRuntime() {
  let chromium;
  try {
    const pw = await import('playwright-core');
    chromium = pw.chromium || (pw.default && pw.default.chromium);
  } catch (err) {
    skip('G 运行时检查', 'playwright-core 未安装（SKIP）');
    return;
  }
  if (!chromium) {
    skip('G 运行时检查', 'playwright-core 没有 chromium 导出（SKIP）');
    return;
  }

  const port = 4300 + Math.floor(Math.random() * 3000);
  const base = 'http://127.0.0.1:' + port;
  const server = spawn(process.execPath, [path.join(HERE, 'serve.mjs'), String(port)], {
    cwd: MAIN,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let serverOut = '';
  server.stdout.on('data', (d) => { serverOut += String(d); });
  server.stderr.on('data', (d) => { serverOut += String(d); });
  const serverReady = await new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), 8000);
    const check = () => {
      if (serverOut.includes('http://127.0.0.1:' + port)) { clearTimeout(timer); resolve(true); }
    };
    server.stdout.on('data', check);
    server.on('exit', () => { clearTimeout(timer); resolve(false); });
  });
  if (!serverReady) {
    skip('G tools/serve.mjs 启动', '8 秒内没有就绪（SKIP）：' + serverOut.replace(/\s+/g, ' ').slice(0, 160));
    try { server.kill('SIGTERM'); } catch (e) { /* ignore */ }
    return;
  }
  ok(true, 'tools/serve.mjs 启动成功（' + base + '）');

  let browser = null;
  try {
    browser = await chromium.launch({
      executablePath: process.env.CHROME_PATH || undefined,
      args: ['--no-sandbox', '--disable-dev-shm-usage'],
    });
  } catch (err) {
    skip('G Chromium 启动', '浏览器不可用（SKIP）：' + String(err && err.message).slice(0, 160));
    try { server.kill('SIGTERM'); } catch (e) { /* ignore */ }
    return;
  }

  try {
    for (const width of [360, 390]) {
      const context = await browser.newContext({
        viewport: { width: width, height: 800 },
        deviceScaleFactor: 2,
        isMobile: true,
        hasTouch: true,
      });
      for (const p of MAIN_PAGES) {
        const page = await context.newPage();
        const errors = [];
        page.on('pageerror', (e) => errors.push('pageerror: ' + String(e && e.message).slice(0, 160)));
        page.on('console', (m) => {
          if (m.type() !== 'error') return;
          const text = m.text();
          if (!NETWORK_ERROR_RE.test(text)) errors.push('console: ' + text.slice(0, 160));
        });
        let overflow = null;
        try {
          await page.goto(base + '/' + p + '.html', { waitUntil: 'load', timeout: 15000 });
          await page.waitForTimeout(700);
          overflow = await page.evaluate(() => {
            const doc = document.documentElement;
            return doc.scrollWidth - doc.clientWidth;
          });
        } catch (err) {
          errors.push('goto: ' + String(err && err.message).slice(0, 160));
        }
        await page.close();
        ok(overflow === 0 && errors.length === 0,
          p + '.html @' + width + 'px 无横向溢出、无 pageerror',
          (overflow !== 0 ? 'overflow=' + overflow + 'px ' : '') + errors.slice(0, 3).join(' | '));
      }
      await context.close();
    }
  } finally {
    try { await browser.close(); } catch (e) { /* ignore */ }
    try { server.kill('SIGTERM'); } catch (e) { /* ignore */ }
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