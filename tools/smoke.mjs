#!/usr/bin/env node
/* ==========================================================================
 * smoke.mjs —— 契约冒烟测试（零依赖）
 *
 * 用法（在 main/ 目录下）：
 *   node tools/smoke.mjs
 *
 * 做什么：自己 spawn 一个 tools/mock-server.mjs（随机高位端口，从它的启动日志
 * 里读实际端口），然后逐项断言：
 *   [1] feed.json 的结构与数据质量（60 篇 / 状态分布 / 星系 / 时间 / preview / 长尾…）
 *   [2] /api/post/latest 分页与排序、page 越界
 *   [3] /api/post/trending 按赞数排序
 *   [4] 点赞：未登录 401、登录 ok、重复点赞带 message、liked 变 true
 *   [5] 发布书评：未登录 401、登录后 pending 并出现在 /api/user/<uid>/contents
 *   [6] 发布评论：ok 且 commentCount 增加
 *   [7] 不存在的书评 → 404 + message
 *   [8] 审核台：普通用户 403、审核员队列、approve/reject、驳回必须带原因、stats 变化
 *   [9] 所有响应都是 {ok:boolean}，失败一定带中文 message；顺手测 CORS 预检
 *
 * 输出：逐项 ✓ / ✗，末尾 `N passed, M failed`；有失败时 exit(1)，子进程一定会被 kill。
 * ======================================================================== */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MAIN = path.resolve(HERE, '..');
const FEED_PATH = path.join(MAIN, 'mock', 'api', 'feed.json');
const SERVER = path.join(HERE, 'mock-server.mjs');

/* ---------------- 断言计数 ---------------- */
let passed = 0;
let failed = 0;
const failures = [];
function group(title) {
  console.log('\n' + title);
}
function assert(name, cond, detail) {
  if (cond) {
    passed += 1;
    console.log('  ✓ ' + name);
  } else {
    failed += 1;
    failures.push(name + (detail ? ' — ' + detail : ''));
    console.log('  ✗ ' + name + (detail ? ' — ' + detail : ''));
  }
}

const CJK = /[\u4e00-\u9fa5]/;
const chars = (s) => Array.from(String(s)).length;

/* ---------------- 起 mock server ---------------- */
let BASE = '';
let child = null;
const responses = [];   // 收集所有响应，最后统一检查 {ok:boolean} 与 message

function startServer() {
  return new Promise((resolve, reject) => {
    const port = 20000 + Math.floor(Math.random() * 20000); // 随机高位端口
    child = spawn(process.execPath, [SERVER, '--port', String(port)], {
      cwd: MAIN,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) { settled = true; reject(new Error('mock-server 30 秒内没有启动：\n' + out + err)); }
    }, 30000);

    child.stdout.on('data', (d) => {
      out += String(d);
      /* 启动日志里读「实际端口」（端口被占用时服务器会自动 +1，所以不能直接用传进去的） */
      const m = /已启动 → http:\/\/[^:]+:(\d+)/.exec(out);
      if (m && !settled) {
        settled = true;
        clearTimeout(timer);
        BASE = 'http://127.0.0.1:' + m[1];
        resolve();
      }
    });
    child.stderr.on('data', (d) => { err += String(d); });
    child.on('exit', (code) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(new Error('mock-server 提前退出（code ' + code + '）：\n' + out + err));
      }
    });
  });
}

function stopServer() {
  if (!child) return;
  try { child.kill('SIGTERM'); } catch (e) {}
  child = null;
}

/* ---------------- HTTP 小工具 ---------------- */
async function call(method, pathname, opts) {
  opts = opts || {};
  const headers = Object.assign({ Accept: 'application/json' }, opts.headers || {});
  if (opts.cookie) headers.Cookie = 'client_token=' + opts.cookie;
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';

  const init = { method, headers, redirect: 'manual' };
  if (opts.body !== undefined) init.body = JSON.stringify(opts.body);
  const res = await fetch(BASE + pathname, init);
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch (e) { json = null; }

  const rec = {
    label: method + ' ' + pathname,
    status: res.status,
    json,
    text,
    location: res.headers.get('location') || '',
    setCookie: res.headers.get('set-cookie') || '',
    headers: res.headers,
  };
  responses.push(rec);
  return rec;
}

/* 登录：从 302 的 Location 里把 token 拿出来 */
async function login(role) {
  const r = await call('GET', '/login?redirect=' + encodeURIComponent('http://localhost:4173/index.html') +
    '&role=' + role);
  if (r.status !== 302 || !r.location) throw new Error('登录没有返回 302：' + r.status);
  const m = /[?&]token=([^&]+)/.exec(r.location);
  if (!m) throw new Error('登录回跳地址里没有 token：' + r.location);
  return { token: decodeURIComponent(m[1]), setCookie: r.setCookie, location: r.location };
}

/* ==========================================================================
 * 跑测试
 * ======================================================================== */
async function main() {
  const feed = JSON.parse(fs.readFileSync(FEED_PATH, 'utf8'));

  /* ===================== [1] feed.json ===================== */
  group('[1] feed.json 结构与数据质量');

  const posts = feed.posts || [];
  const byStatus = { approved: [], pending: [], rejected: [] };
  posts.forEach((p) => {
    const rs = p.reviewStatus || {};
    if (rs.pending) byStatus.pending.push(p);
    else if (rs.approved === false) byStatus.rejected.push(p);
    else byStatus.approved.push(p);
  });

  assert('schema === 1', feed.schema === 1);
  assert('generatedAt 是合法 ISO 时间', typeof feed.generatedAt === 'string' &&
    !Number.isNaN(Date.parse(feed.generatedAt)));
  assert('activity 名称/起止日期正确', feed.activity &&
    feed.activity.name === 'COSMO 读书月' && feed.activity.start === '2026-11-15' &&
    feed.activity.end === '2026-12-15');
  assert('用户 20 个且 id 唯一', Array.isArray(feed.users) && feed.users.length === 20 &&
    new Set(feed.users.map((u) => u.id)).size === 20);
  assert('第一个用户是审核员（名字体现「值班」）', feed.users[0] && feed.users[0].id === 1 &&
    /值班/.test(feed.users[0].name));
  assert('书评 60 篇', posts.length === 60, '实际 ' + posts.length);
  assert('状态分布 48 approved / 6 pending / 6 rejected',
    byStatus.approved.length === 48 && byStatus.pending.length === 6 && byStatus.rejected.length === 6,
    '实际 ' + byStatus.approved.length + '/' + byStatus.pending.length + '/' + byStatus.rejected.length);

  const GALAXIES = ['科幻', '人文', '小说', '生化', '历史', '社科', '成长', '诗歌'];
  const galaxyCount = {};
  assert('每篇 category 是数组且只有一个合法星系', posts.every((p) => {
    if (!Array.isArray(p.category) || p.category.length !== 1) return false;
    const ok = GALAXIES.indexOf(p.category[0]) >= 0;
    if (ok) galaxyCount[p.category[0]] = (galaxyCount[p.category[0]] || 0) + 1;
    return ok;
  }));
  const galaxyShort = GALAXIES.filter((g) => (galaxyCount[g] || 0) < 5);
  assert('8 个星系每个至少 5 篇', galaxyShort.length === 0, '不足的：' + galaxyShort.join('、'));
  assert('星系分布不均匀（不是每个都一样多）',
    new Set(GALAXIES.map((g) => galaxyCount[g])).size > 1,
    GALAXIES.map((g) => g + galaxyCount[g]).join(' '));
  assert('approved 的每个星系至少 5 篇', GALAXIES.every((g) =>
    byStatus.approved.filter((p) => p.category[0] === g).length >= 5));

  assert('approved 是 {pending:false, approved:true}',
    byStatus.approved.every((p) => p.reviewStatus.pending === false && p.reviewStatus.approved === true));
  assert('pending 只有 {pending:true}',
    byStatus.pending.every((p) => p.reviewStatus.pending === true && p.reviewStatus.approved === undefined));
  assert('rejected 是 {pending:false, approved:false} 且带 reason',
    byStatus.rejected.every((p) => p.reviewStatus.pending === false &&
      p.reviewStatus.approved === false && typeof p.reviewStatus.reason === 'string' &&
      chars(p.reviewStatus.reason) >= 10));

  let timeOk = true;
  for (let i = 1; i < posts.length; i++) {
    if (!(posts[i].time < posts[i - 1].time)) { timeOk = false; break; }
  }
  assert('time 毫秒时间戳全表严格递减（最新在前）', timeOk);
  const inRange = posts.every((p) => {
    const d = new Date(p.time).toISOString().slice(0, 10);
    return d >= '2026-11-15' && d <= '2026-11-28';
  });
  assert('时间落在活动期内 2026-11-15 ~ 2026-11-28', inRange);

  assert('commentCount === comments.length', posts.every((p) =>
    p.commentCount === (p.comments || []).length &&
    (p.reviewStatus.approved === false || p.reviewStatus.pending
      ? (p.comments || []).length === 0
      : (p.comments || []).length >= 2 && (p.comments || []).length <= 5)));
  assert('preview 是 content 前 50 个字符', posts.every((p) =>
    p.preview === p.content.slice(0, 50)));
  assert('正文 120~400 字', posts.every((p) => chars(p.content) >= 120 && chars(p.content) <= 400));
  assert('approved 的评论 8~40 字', byStatus.approved.every((p) =>
    p.comments.every((c) => chars(c.content) >= 8 && chars(c.content) <= 40)));

  const allText = JSON.stringify(feed);
  assert('数据里没有 HTML 标签 / script 片段',
    !/<[a-zA-Z!/]/.test(allText) && !/<script/i.test(allText));

  const likes = byStatus.approved.map((p) => p.likeCount);
  const likeMax = Math.max(...likes);
  const likeLow = likes.filter((n) => n <= 9).length;
  const likeHot = likes.filter((n) => n >= 200).length;
  assert('点赞有长尾：最高 ≥ 200', likeMax >= 200, '最高 ' + likeMax);
  assert('点赞有长尾：至少 3 篇 200+', likeHot >= 3, '实际 ' + likeHot);
  assert('点赞有长尾：至少 5 篇是一位数', likeLow >= 5, '实际 ' + likeLow);
  assert('浏览数普遍大于点赞数', byStatus.approved.filter((p) => p.viewCount > p.likeCount).length >= 40);

  assert('书籍字段齐全（书名/ISBN/作者/出版社）', posts.every((p) =>
    Array.isArray(p.book) && p.book.length >= 1 && p.book.every((b) =>
      typeof b.name === 'string' && b.name.length >= 2 &&
      /^\d{13}$/.test(b.isbn) && typeof b.author === 'string' && b.author &&
      typeof b.publisher === 'string' && b.publisher)));
  assert('作者是 feed.users 里的真实用户', posts.every((p) =>
    feed.users.some((u) => u.id === p.author.id && u.name === p.author.name)));
  assert('19 个学生作者都有稿件', feed.users.slice(1).every((u) =>
    posts.some((p) => p.author.id === u.id)));
  assert('有作者发了多篇（不是一人一篇凑数）',
    new Set(posts.map((p) => p.author.id)).size <= 19 &&
    Math.max(...Object.values(posts.reduce((m, p) => {
      m[p.author.id] = (m[p.author.id] || 0) + 1; return m;
    }, {}))) >= 3);
  assert('演示账号 uid 2 同时有 approved / pending / rejected',
    (() => {
      const mine = posts.filter((p) => p.author.id === 2);
      const st = mine.map((p) => (p.reviewStatus.pending ? 'pending'
        : p.reviewStatus.approved === false ? 'rejected' : 'approved'));
      return st.indexOf('approved') >= 0 && st.indexOf('pending') >= 0 && st.indexOf('rejected') >= 0;
    })());
  assert('feed.json 体积 < 220KB',
    Buffer.byteLength(JSON.stringify(feed)) < 220 * 1024,
    (Buffer.byteLength(JSON.stringify(feed)) / 1024).toFixed(1) + 'KB');

  /* ===================== 起服务 ===================== */
  group('[0] 启动 mock-server');
  await startServer();
  assert('mock-server 启动并给出端口', /^http:\/\/127\.0\.0\.1:\d+$/.test(BASE), BASE);

  /* ===================== [2] latest ===================== */
  group('[2] GET /api/post/latest 分页与排序');

  const latest1 = await call('GET', '/api/post/latest?page=1');
  assert('page=1 返回 ok:true + 10 条', latest1.status === 200 && latest1.json.ok === true &&
    latest1.json.data.length === 10, '实际 ' + (latest1.json.data || []).length + ' 条');
  assert('page=1 按 time 严格倒序', latest1.json.data.every((p, i, arr) =>
    i === 0 || p.time < arr[i - 1].time));
  assert('page=1 只返回 approved', latest1.json.data.every((p) =>
    p.reviewStatus.pending === false && p.reviewStatus.approved === true));
  assert('page=1 首条是 feed 里最新的 approved 稿件',
    latest1.json.data[0].id === byStatus.approved[0].id,
    latest1.json.data[0].id + ' vs ' + byStatus.approved[0].id);

  const latest5 = await call('GET', '/api/post/latest?page=5');
  const latestAll = [];
  for (let p = 1; p <= 5; p++) {
    const r = await call('GET', '/api/post/latest?page=' + p);
    latestAll.push(...r.json.data);
  }
  assert('page=5 是合法页（返回剩余 ' + latestAll.length + '-40 条）',
    latest5.status === 200 && latest5.json.ok === true &&
    latest5.json.data.length === Math.max(0, byStatus.approved.length - 40),
    '实际 ' + latest5.json.data.length);
  assert('翻完 1~5 页正好覆盖全部 approved 且不重复',
    latestAll.length === byStatus.approved.length &&
    new Set(latestAll.map((p) => p.id)).size === byStatus.approved.length);

  const page6 = await call('GET', '/api/post/latest?page=6');
  assert('page=6 → 400 + 中文 message', page6.status === 400 && page6.json.ok === false &&
    CJK.test(page6.json.message || ''));
  const page0 = await call('GET', '/api/post/latest?page=0');
  assert('page=0 → 400 + message', page0.status === 400 && page0.json.ok === false &&
    !!page0.json.message);
  const pageBad = await call('GET', '/api/post/latest?page=abc');
  assert('page=abc → 400 + message', pageBad.status === 400 && pageBad.json.ok === false);
  assert('list 返回的是 BasicPost（有 preview，不带 content）',
    latest1.json.data.every((p) => typeof p.preview === 'string' && p.content === undefined));

  /* ===================== [3] trending ===================== */
  group('[3] GET /api/post/trending 按赞数排序');

  const trend1 = await call('GET', '/api/post/trending?page=1');
  assert('trending page=1 返回 10 条', trend1.json.ok === true && trend1.json.data.length === 10);
  assert('trending 按 likeCount 倒序', trend1.json.data.every((p, i, arr) =>
    i === 0 || p.likeCount < arr[i - 1].likeCount ||
    (p.likeCount === arr[i - 1].likeCount && p.time < arr[i - 1].time)));
  assert('trending 第一条就是全站最高赞',
    trend1.json.data[0].likeCount === Math.max(...byStatus.approved.map((p) => p.likeCount)),
    trend1.json.data[0].likeCount + ' vs ' + Math.max(...byStatus.approved.map((p) => p.likeCount)));

  /* ===================== [4] 点赞 ===================== */
  group('[4] 点赞：401 / ok / 幂等 / liked');

  const likeTarget = latest1.json.data[0];
  const anonLike = await call('GET', '/api/post/' + likeTarget.id + '/like');
  assert('未登录点赞 → 401 + message', anonLike.status === 401 && anonLike.json.ok === false &&
    CJK.test(anonLike.json.message || ''));

  const reader = await login('reader');
  assert('GET /login 302 并回跳带 token', reader.location.indexOf('token=') > 0);
  assert('GET /login 下发 client_token Cookie',
    /client_token=/.test(reader.setCookie) && /SameSite=Lax/.test(reader.setCookie));

  const me = await call('GET', '/api/me', { cookie: reader.token });
  assert('/api/me 返回当前用户（id/name/role）', me.json.ok === true &&
    typeof me.json.data.id === 'number' && typeof me.json.data.name === 'string' &&
    me.json.data.role === 'reader');
  const myUid = me.json.data.id;

  const like1 = await call('GET', '/api/post/' + likeTarget.id + '/like', { cookie: reader.token });
  assert('登录后点赞 → ok:true', like1.status === 200 && like1.json.ok === true);
  const like2 = await call('GET', '/api/post/' + likeTarget.id + '/like', { cookie: reader.token });
  assert('重复点赞仍 ok，但带「已经点过赞了」 message',
    like2.json.ok === true && /已经点过赞/.test(like2.json.message || ''),
    like2.json.message);
  const detailAfterLike = await call('GET', '/api/post/' + likeTarget.id, { cookie: reader.token });
  assert('详情里 liked 变成 true', detailAfterLike.json.ok === true &&
    detailAfterLike.json.data.liked === true);
  assert('点赞数比 feed 基线 +1',
    detailAfterLike.json.data.likeCount === likeTarget.likeCount + 1,
    detailAfterLike.json.data.likeCount + ' vs ' + (likeTarget.likeCount + 1));
  const anonDetail = await call('GET', '/api/post/' + likeTarget.id);
  assert('未登录看详情 liked 恒为 false', anonDetail.json.data.liked === false);

  /* ===================== [5] 发布书评 ===================== */
  group('[5] 发布书评：401 / pending / 出现在用户内容里');

  const publishBody = {
    title: '测试用推荐语，请审核时略过',
    category: ['科幻'],
    book: [{ name: '三体', isbn: '9787536692930', author: '刘慈欣', publisher: '重庆出版社' }],
    content: '这是冒烟测试写的一段推荐语正文，用来验证发布接口、待审状态和我的投稿列表是否都能对得上。'
      + '如果这条出现在了公开列表里，说明审核状态的处理有问题。',
  };
  const anonPublish = await call('POST', '/api/post/publish', { body: publishBody });
  assert('未登录发布 → 401 + message', anonPublish.status === 401 && anonPublish.json.ok === false &&
    CJK.test(anonPublish.json.message || ''));
  const badPublish = await call('POST', '/api/post/publish', { cookie: reader.token, body: { title: 'x' } });
  assert('发布缺字段 → 400 + message', badPublish.status === 400 && badPublish.json.ok === false &&
    !!badPublish.json.message);

  const publish = await call('POST', '/api/post/publish', { cookie: reader.token, body: publishBody });
  assert('登录后发布 → ok:true', publish.status === 200 && publish.json.ok === true,
    JSON.stringify(publish.json).slice(0, 120));
  const newId = publish.json.data && publish.json.data.id;
  assert('发布结果 reviewStatus.pending === true', publish.json.data &&
    publish.json.data.reviewStatus.pending === true && publish.json.data.reviewStatus.approved === undefined);
  assert('发布结果 preview 是正文前 50 字', publish.json.data &&
    publish.json.data.preview === publishBody.content.slice(0, 50));

  const contents = await call('GET', '/api/user/' + myUid + '/contents?page=1', { cookie: reader.token });
  assert('发布的稿件出现在 /api/user/<uid>/contents',
    contents.json.ok === true && (contents.json.data || []).some((x) => x.id === newId && x.type === 'post'));

  const latestAfterPublish = await call('GET', '/api/post/latest?page=1');
  assert('待审稿件不出现在公开列表', !latestAfterPublish.json.data.some((p) => p.id === newId));

  const userDetail = await call('GET', '/api/user/' + myUid, { cookie: reader.token });
  assert('用户详情结构完整（postCount/likeCount/posts）', userDetail.json.ok === true &&
    typeof userDetail.json.data.postCount === 'number' &&
    typeof userDetail.json.data.likeCount === 'number' &&
    Array.isArray(userDetail.json.data.posts));

  /* ===================== [6] 发布评论 ===================== */
  group('[6] 发布评论：commentCount 增加');

  const commentTarget = latest1.json.data[1];
  const beforeDetail = await call('GET', '/api/post/' + commentTarget.id);
  const beforeCount = beforeDetail.json.data.commentCount;
  const anonComment = await call('POST', '/api/post/' + commentTarget.id + '/comment',
    { body: { content: '未登录不该能留言' } });
  assert('未登录评论 → 401 + message', anonComment.status === 401 && anonComment.json.ok === false);
  const comment = await call('POST', '/api/post/' + commentTarget.id + '/comment',
    { cookie: reader.token, body: { content: '冒烟测试留个言，顺便验证评论接口。' } });
  assert('登录后评论 → ok:true 且返回 comment', comment.status === 200 && comment.json.ok === true &&
    comment.json.data.type === 'comment' && typeof comment.json.data.id === 'number');
  const afterDetail = await call('GET', '/api/post/' + commentTarget.id, { cookie: reader.token });
  assert('评论后 commentCount +1', afterDetail.json.data.commentCount === beforeCount + 1,
    afterDetail.json.data.commentCount + ' vs ' + (beforeCount + 1));
  assert('新评论出现在详情里', afterDetail.json.data.comments.some((c) => c.id === comment.json.data.id));
  const emptyComment = await call('POST', '/api/post/' + commentTarget.id + '/comment',
    { cookie: reader.token, body: { content: '   ' } });
  assert('空评论 → 400 + message', emptyComment.status === 400 && emptyComment.json.ok === false);

  /* ===================== [7] 404 ===================== */
  group('[7] 不存在的内容 → 404 + message');

  const missingPost = await call('GET', '/api/post/999999');
  assert('GET /api/post/999999 → 404 + 中文 message', missingPost.status === 404 &&
    missingPost.json.ok === false && CJK.test(missingPost.json.message || ''));
  const missingUser = await call('GET', '/api/user/999999');
  assert('GET /api/user/999999 → 404 + message', missingUser.status === 404 &&
    missingUser.json.ok === false && !!missingUser.json.message);
  const missingRoute = await call('GET', '/api/does-not-exist');
  assert('不存在的 API → 404 + message', missingRoute.status === 404 &&
    missingRoute.json.ok === false && !!missingRoute.json.message);
  const pendingHidden = byStatus.pending[0];
  const hiddenDetail = await call('GET', '/api/post/' + pendingHidden.id);
  assert('未登录看不到待审稿件（404）', hiddenDetail.status === 404);
  const pendingVisibleToAuthor = await call('GET', '/api/post/' + pendingHidden.id,
    { cookie: reader.token });
  assert('作者本人能看到自己的待审稿件',
    pendingHidden.author.id === myUid ? pendingVisibleToAuthor.json.ok === true
      : pendingVisibleToAuthor.status === 404);

  /* ===================== [8] 审核 ===================== */
  group('[8] 审核台：403 / 队列 / approve / reject / stats');

  const reviewer = await login('reviewer');
  const reviewerMe = await call('GET', '/api/me', { cookie: reviewer.token });
  assert('审核员登录后 /api/me 的 role 是 reviewer', reviewerMe.json.data.role === 'reviewer');

  const queueAsReader = await call('GET', '/api/review/queue', { cookie: reader.token });
  assert('普通用户访问 /api/review/queue → 403 + message',
    queueAsReader.status === 403 && queueAsReader.json.ok === false &&
    CJK.test(queueAsReader.json.message || ''));
  const queueAsAnon = await call('GET', '/api/review/queue');
  assert('未登录访问审核台 → 401', queueAsAnon.status === 401 && queueAsAnon.json.ok === false);

  const stats0 = await call('GET', '/api/review/stats', { cookie: reviewer.token });
  assert('审核员拿到 stats（pending/approved/rejected/todayReviewed）',
    stats0.json.ok === true && typeof stats0.json.data.pending === 'number' &&
    typeof stats0.json.data.approved === 'number' &&
    typeof stats0.json.data.rejected === 'number' &&
    typeof stats0.json.data.todayReviewed === 'number');

  const queue = await call('GET', '/api/review/queue', { cookie: reviewer.token });
  assert('审核队列返回待审稿件', queue.json.ok === true && queue.json.data.items.length > 0 &&
    queue.json.data.items.every((p) => p.reviewStatus.pending === true));
  assert('队列 total 与 stats.pending 一致',
    queue.json.data.total === stats0.json.data.pending,
    queue.json.data.total + ' vs ' + stats0.json.data.pending);
  assert('刚发布的那条就在队列里', queue.json.data.items.some((p) => p.id === newId));

  const pendingPid = byStatus.pending[0].id;
  const approve = await call('POST', '/api/review/' + newId,
    { cookie: reviewer.token, body: { approve: true } });
  assert('approve → ok:true', approve.status === 200 && approve.json.ok === true);
  const approvedDetail = await call('GET', '/api/post/' + newId, { cookie: reviewer.token });
  assert('approve 后该稿 reviewStatus.approved === true',
    approvedDetail.json.data.reviewStatus.approved === true &&
    approvedDetail.json.data.reviewStatus.pending === false);
  const latestAfterApprove = await call('GET', '/api/post/latest?page=1');
  assert('通过后出现在公开列表第 1 页（时间最新）',
    latestAfterApprove.json.data[0].id === newId, '第 1 条是 ' + latestAfterApprove.json.data[0].id);

  const stats1 = await call('GET', '/api/review/stats', { cookie: reviewer.token });
  assert('approve 后 stats 变化（pending-1 / approved+1 / todayReviewed+1）',
    stats1.json.data.pending === stats0.json.data.pending - 1 &&
    stats1.json.data.approved === stats0.json.data.approved + 1 &&
    stats1.json.data.todayReviewed === stats0.json.data.todayReviewed + 1,
    JSON.stringify(stats0.json.data) + ' → ' + JSON.stringify(stats1.json.data));

  const rejectNoReason = await call('POST', '/api/review/' + pendingPid,
    { cookie: reviewer.token, body: { approve: false } });
  assert('驳回不带 reason → 400 + 中文 message', rejectNoReason.status === 400 &&
    rejectNoReason.json.ok === false && CJK.test(rejectNoReason.json.message || ''));
  const rejectNoReason2 = await call('POST', '/api/review/' + pendingPid,
    { cookie: reviewer.token, body: { approve: false, reason: '   ' } });
  assert('空白 reason 也算没写 → 400', rejectNoReason2.status === 400 && rejectNoReason2.json.ok === false);

  const reason = '写得太笼统，补上具体读到的段落再来一次';
  const reject = await call('POST', '/api/review/' + pendingPid,
    { cookie: reviewer.token, body: { approve: false, reason } });
  assert('驳回带 reason → ok:true', reject.status === 200 && reject.json.ok === true);
  const rejectedDetail = await call('GET', '/api/post/' + pendingPid, { cookie: reviewer.token });
  assert('驳回后 reviewStatus 带正确 reason',
    rejectedDetail.json.data.reviewStatus.approved === false &&
    rejectedDetail.json.data.reviewStatus.reason === reason,
    rejectedDetail.json.data.reviewStatus.reason);

  const badApprove = await call('POST', '/api/review/' + pendingPid,
    { cookie: reviewer.token, body: { approve: 'yes' } });
  assert('approve 不是布尔值 → 400', badApprove.status === 400 && badApprove.json.ok === false);

  const stats2 = await call('GET', '/api/review/stats', { cookie: reviewer.token });
  assert('reject 后 stats 继续变化（pending-1 / rejected+1）',
    stats2.json.data.pending === stats1.json.data.pending - 1 &&
    stats2.json.data.rejected === stats1.json.data.rejected + 1,
    JSON.stringify(stats1.json.data) + ' → ' + JSON.stringify(stats2.json.data));

  const queueAfter = await call('GET', '/api/review/queue', { cookie: reviewer.token });
  assert('审核后的稿件离开队列', !queueAfter.json.data.items.some((p) => p.id === newId || p.id === pendingPid));
  const latestAfterReject = await call('GET', '/api/post/latest?page=1');
  assert('被驳回的稿件不出现在公开列表', !latestAfterReject.json.data.some((p) => p.id === pendingPid));

  /* ===================== [9] 响应包 / CORS ===================== */
  group('[9] 响应包约定 + CORS');

  /* /login 是 302 跳转（没有 JSON 包），其余 API 响应都必须有布尔 ok */
  const jsonResponses = responses.filter((r) => r.status !== 302);
  assert('每个响应都有布尔 ok 字段', jsonResponses.length > 30 &&
    jsonResponses.every((r) => r.json && typeof r.json.ok === 'boolean'),
    'JSON 响应数 ' + jsonResponses.length + '，异常：' +
    jsonResponses.filter((r) => !r.json || typeof r.json.ok !== 'boolean')
      .map((r) => r.label).join('、'));
  assert('所有失败响应都带非空中文 message', responses.filter((r) => r.json && r.json.ok === false)
    .every((r) => typeof r.json.message === 'string' && r.json.message.length > 0 && CJK.test(r.json.message)));
  assert('成功响应（除点赞/审核）也允许带 message（提示语可展示）',
    responses.filter((r) => r.json && r.json.ok === true && r.json.message)
      .every((r) => typeof r.json.message === 'string' && r.json.message.length > 0));

  const preflight = await fetch(BASE + '/api/post/latest?page=1', {
    method: 'OPTIONS',
    headers: {
      Origin: 'http://localhost:4173',
      'Access-Control-Request-Method': 'GET',
      'Access-Control-Request-Headers': 'Content-Type',
    },
  });
  assert('OPTIONS 预检 → 204', preflight.status === 204);
  assert('预检回显 Origin 且允许 credentials',
    preflight.headers.get('access-control-allow-origin') === 'http://localhost:4173' &&
    preflight.headers.get('access-control-allow-credentials') === 'true');
  assert('预检允许 POST 与 Content-Type',
    /POST/.test(preflight.headers.get('access-control-allow-methods') || '') &&
    /Content-Type/i.test(preflight.headers.get('access-control-allow-headers') || ''));
  const corsGet = await fetch(BASE + '/api/post/latest?page=1', {
    headers: { Origin: 'http://localhost:4173' },
  });
  assert('普通请求也回显 Origin（跨域 fetch 可带 Cookie）',
    corsGet.headers.get('access-control-allow-origin') === 'http://localhost:4173' &&
    corsGet.headers.get('access-control-allow-credentials') === 'true');

  /* 顺序不能反：先看凭证，再停服务 */
  const health = await call('GET', '/api/health');
  assert('/api/health 探活 ok', health.json.ok === true && health.json.data.posts >= 60);

  /* ===================== [10] 全站底部「灯下音乐」播放条 ===================== */
  /* 音乐从首页中部的卡片改成每一页底部的播放条：静态契约要保证
     ① 每页都挂了样式与脚本；② 只引用站内两首 mp3；③ 播放模式含自定义歌单；
     ④ 没有任何自动播放。声音由 Web Audio 现场合成 + 站内 mp3 组成，没有第三方源。 */
  group('[10] 全站底部「灯下音乐」播放条（静态契约）');

  const PAGES = ['index.html', 'explore.html', 'ask.html', 'submit.html', 'quiz.html', 'review.html', 'post.html', '404.html', 'book.html', 'report.html'];
  const pageHtml = {};
  for (const name of PAGES) pageHtml[name] = fs.readFileSync(path.join(MAIN, name), 'utf8');

  const missing = PAGES.filter((name) =>
    pageHtml[name].indexOf('<link rel="stylesheet" href="css/music.css">') < 0 ||
    pageHtml[name].indexOf('<script src="js/music.js" defer></script>') < 0);
  assert('每一页都挂了 css/music.css 与 js/music.js（defer）', missing.length === 0, missing.join('、'));

  assert('首页不再保留旧的音乐卡片（栏目已挪到全站底栏）',
    !/class="music-sec"/.test(pageHtml['index.html']) && !/data-music-list/.test(pageHtml['index.html']));

  const musicJs = fs.readFileSync(path.join(MAIN, 'js', 'music.js'), 'utf8');
  const musicCss = fs.readFileSync(path.join(MAIN, 'css', 'music.css'), 'utf8');
  assert('js/music.js 存在且非空', musicJs.length > 2000, '字节 ' + musicJs.length);
  assert('css/music.css 存在且非空', musicCss.length > 2000, '字节 ' + musicCss.length);

  /* 脚本自己注入播放条与详情：契约断言这两个壳 + 展开按钮都在源码里 */
  assert('脚本里注入播放条、播放详情与展开按钮',
    /music-dock/.test(musicJs) && /data-music-panel/.test(musicJs) &&
    /data-music-open/.test(musicJs) && /role="dialog"/.test(musicJs));

  /* 音频只允许站内 assets/music/ 下的收录曲，不允许任何第三方音乐源 */
  const audioRefs = (musicJs.match(/["']([^"']+\.(?:mp3|m4a|ogg|oga|wav|flac))["']/gi) || [])
    .map((x) => x.replace(/["']/g, ''));
  assert('音频只引用站内 assets/music/ 下的收录曲（12 首 mp3，无第三方源）',
    audioRefs.length === 12 && audioRefs.every((u) => u.indexOf('assets/music/') === 0),
    audioRefs.length + ' 个：' + audioRefs.join('、'));
  assert('收录曲文件真实存在且是 mp3（>1MB）',
    audioRefs.every((u) => {
      const p = path.join(MAIN, u);
      return fs.existsSync(p) && fs.statSync(p).size > 1000000;
    }),
    audioRefs.map((u) => (fs.existsSync(path.join(MAIN, u)) ? fs.statSync(path.join(MAIN, u)).size : 'missing')).join('、'));
  assert('音乐脚本 / 样式里没有第三方域名或 CDN',
    !/https?:\/\//.test(musicJs) && !/https?:\/\//.test(musicCss),
    (musicJs + musicCss).match(/https?:\/\/[^"'\s]+/g)?.join('、') || '');

  assert('music.js 挂到 window.RM.music 并暴露 init',
    /RM\.music\s*=/.test(musicJs) && /init\s*:/.test(musicJs));
  assert('music.js 里有 20 支曲目（12 收录 + 8 合成）',
    (musicJs.match(/name:\s*'/g) || []).length >= 20,
    'name 字段 ' + (musicJs.match(/name:\s*'/g) || []).length);

  assert('四种播放模式齐全（列表循环 / 随机 / 单曲循环 / 自定义歌单）',
    /'repeat-all'/.test(musicJs) && /'shuffle'/.test(musicJs) &&
    /'repeat-one'/.test(musicJs) && /'custom'/.test(musicJs));

  assert('自定义歌单默认放全部收录曲（顺序/随机可选）',
    /DEFAULT_PICKS\s*=\s*TRACKS\.filter\(/.test(musicJs) &&
    /kind === 'file'/.test(musicJs) &&
    /'in-order'/.test(musicJs) && /ORDER_MODES/.test(musicJs));

  assert('默认不播放：没有 autoplay、AudioContext 只在播放时才创建',
    !/autoplay/i.test(musicJs) && !/<audio[\s>]/i.test(PAGES.map((n) => pageHtml[n]).join('\n')) &&
    !/window\.onload[\s\S]{0,80}\.play\(/.test(musicJs));
}

  /* ===================== [11] 跨页面音乐：常驻外壳 ===================== */
  group('[11] 跨页面音乐不中断（常驻外壳静态契约）');

  const PAGES11 = ['index.html', 'explore.html', 'ask.html', 'submit.html', 'quiz.html', 'review.html', 'post.html', '404.html', 'book.html', 'report.html'];
  const pageHtml11 = {};
  for (const name of PAGES11) pageHtml11[name] = fs.readFileSync(path.join(MAIN, name), 'utf8');

  const shellMissing = PAGES11.filter((name) => pageHtml11[name].indexOf('<script src="js/shell.js"></script>') < 0);
  assert('每一页都在 <head> 里挂了 js/shell.js', shellMissing.length === 0, shellMissing.join('、'));

  const shellJs = fs.readFileSync(path.join(MAIN, 'js', 'shell.js'), 'utf8');
  assert('shell.js 存在且不是占位文件', shellJs.length > 5000, '字节 ' + shellJs.length);
  assert('外壳用 iframe + postMessage + history 接管站内导航',
    /rm-shell-frame/.test(shellJs) && /postMessage/.test(shellJs) &&
    /history\.pushState/.test(shellJs) && /location\.replace/.test(shellJs));
  assert('外壳有 file:// / ?noshell=1 降级开关', /file:/.test(shellJs) && /noshell/.test(shellJs));
  assert('外壳会同步页面标题、body 类与播放条高度',
    /document\.title/.test(shellJs) && /className/.test(shellJs) && /--music-dock-h/.test(shellJs));

  const pageScripts = ['home.js', 'explore.js', 'submit.js', 'quiz.js', 'review.js', 'post.js', 'ask.js', 'book3d.js'];
  const guardMissing = pageScripts.filter((f) => {
    const src = fs.readFileSync(path.join(MAIN, 'js', f), 'utf8');
    return src.indexOf('window.__RM_SHELL_TOP__') < 0;
  });
  assert('7 个页面脚本 + book3d 在顶层外壳里会主动让位（不重复执行）', guardMissing.length === 0, guardMissing.join('、'));
  const musicJs11 = fs.readFileSync(path.join(MAIN, 'js', 'music.js'), 'utf8');
  assert('music.js 只在顶层窗口初始化播放器', /window\.top !== window\.self/.test(musicJs11));
  assert('页面 HTML 里没有硬编码 iframe（由外壳注入）',
    PAGES11.every((name) => !/<iframe[\s>]/i.test(pageHtml11[name])));

  /* ===================== [12] 趣味问答题库与轮次 ===================== */
  group('[12] 趣味问答题库扩容（80+80 / 每轮 15 题）');

  const quizData = JSON.parse(fs.readFileSync(path.join(MAIN, 'data', 'quiz.json'), 'utf8'));
  assert('题库 emoji / fill 各 ≥80 条', quizData.emoji.length >= 80 && quizData.fill.length >= 80,
    'emoji ' + quizData.emoji.length + ' / fill ' + quizData.fill.length);
  assert('emoji 答案不重复', new Set(quizData.emoji.map((q) => q.answer)).size === quizData.emoji.length);
  assert('fill 句子不重复', new Set(quizData.fill.map((q) => q.sentence)).size === quizData.fill.length);
  assert('fill 都是四选一且 correctIndex 合法',
    quizData.fill.every((q) => Array.isArray(q.options) && q.options.length === 4 &&
      new Set(q.options).size === 4 && Number.isInteger(q.correctIndex) && q.correctIndex >= 0 && q.correctIndex < 4));
  assert('fill 句子都带 ____', quizData.fill.every((q) => q.sentence.indexOf('____') >= 0));
  assert('fill 的 from / emoji 的 hint 都非空',
    quizData.fill.every((q) => q.from && q.hint !== undefined || q.from) && quizData.emoji.every((q) => q.hint));

  const quizJs = fs.readFileSync(path.join(MAIN, 'js', 'quiz.js'), 'utf8');
  assert('每轮 15 题', /const ROUND = 15/.test(quizJs));
  assert('成绩迁移到 rm-quiz-v2（旧 10 题记录按比例折算）',
    /rm-quiz-v2/.test(quizJs) && /rm-quiz-v1/.test(quizJs) && /LEGACY_ROUND = 10/.test(quizJs));
  assert('答题页文案已改成每轮十五题',
    /每轮十五题/.test(pageHtml11['quiz.html']) && /第 1 \/ 15 题/.test(pageHtml11['quiz.html']) &&
    /满分 15 分/.test(pageHtml11['quiz.html']) && /data-bank/.test(pageHtml11['quiz.html']));
  assert('首页提到十五道猜书题', /十五道猜书题/.test(pageHtml11['index.html']));

  /* ===================== [13] 导读员 v3 前端契约 ===================== */
  group('[13] 导读员 v3（站内书卡 / 追问 / 来源）');

  const askJs = fs.readFileSync(path.join(MAIN, 'js', 'ask.js'), 'utf8');
  const askCss = fs.readFileSync(path.join(MAIN, 'css', 'page-ask.css'), 'utf8');
  assert('ask.js 渲染 done.refs / done.suggest / 来源小字',
    /renderExtras/.test(askJs) && /ev\.refs/.test(askJs) && /ev\.suggest/.test(askJs) && /ask-msg__trace/.test(askJs));
  assert('ask.js 记住实际模型与联网条数',
    /modelKey/.test(askJs) && /lastSearch/.test(askJs));
  assert('演示模式也有书卡与追问', /demoExtras/.test(askJs) && /演示模式 · 站内书目匹配/.test(askJs));
  assert('问书页有空状态站内书数一行', /id="askSite"/.test(pageHtml11['ask.html']));
  assert('书卡 / 追问 / 来源样式齐全',
    /\.ask-ref\b/.test(askCss) && /\.ask-follow__chip/.test(askCss) && /\.ask-msg__trace/.test(askCss));
  assert('问书页文案说明「先翻站内书目」', /先翻站内/.test(pageHtml11['ask.html']));


/* ==========================================================================
 * [14] 本轮（2026-11-30 · 第九次）十一条需求的静态契约
 * ======================================================================== */
  group('[14] 本轮需求静态契约（思考链 / 数据通道 / 查书 / 时钟 / 报告 / 署名）');

  const read = (rel) => fs.readFileSync(path.join(MAIN, rel), 'utf8');
  const readJs = (rel) => fs.readFileSync(path.join(MAIN, 'js', rel), 'utf8');

  /* 需求 1：导读员思考链 + 多轮检索 */
  const askChain = readJs('ask.js');
  assert('问书页渲染思考链（think / decide / search 三类事件）',
    /'think'/.test(askChain) && /'decide'/.test(askChain) && /'search'/.test(askChain));
  assert('思考链可折叠（摘要行 + 展开）',
    /ask-chain/.test(askChain) && /chainSummary/.test(askChain));
  assert('演示模式也有思考链（不只有真实后端）', /demoChain|demoSteps|chainDemo/.test(askChain) || /demo.*chain/i.test(askChain));
  assert('思考链样式在 page-ask.css 里（纸面卡片，不用发光）',
    /\.ask-chain\b/.test(askCss || read('css/page-ask.css')));

  /* 需求 2：音乐播放器在下方 + 本轮新增 10 首 */
  const musicSrc = read('js/music.js');
  assert('音乐曲目从 10 支扩到 20 支（12 收录 + 8 合成）',
    (musicSrc.match(/id: '[a-z-]+', kind: 'file'/g) || []).length === 12 &&
    (musicSrc.match(/kind: 'synth'/g) || []).length === 8);
  assert('本轮新增的 10 首歌名都在曲目单里',
    ['故乡', '昔涟', '远航星的告别', '天球', '花骨朵', '浮舟', '编织光流', '原野追逐', '琴弦啊，琴弦', '连烦恼也融入天空']
      .every((n) => musicSrc.indexOf(n) >= 0));

  /* 需求 3 / 4：游客导览 + 动效 */
  assert('游客导览脚本与样式存在', readJs('tour.js').length > 4000 && read('css/page-tour.css').length > 4000);
  assert('导览只在最外层跑（外壳 iframe 里不重复）', /window\.top !== window\.self/.test(readJs('tour.js')));
  assert('动效补丁 css/fx-extra.css 存在且尊重 reduced-motion',
    /prefers-reduced-motion/.test(read('css/fx-extra.css')));
  assert('每页都挂了导览/时钟/动效资源',
    PAGES11.every((n) => pageHtml11[n].indexOf('css/page-tour.css') >= 0 &&
      pageHtml11[n].indexOf('js/tour.js') >= 0 && pageHtml11[n].indexOf('css/page-clock.css') >= 0 &&
      pageHtml11[n].indexOf('js/clock.js') >= 0 && pageHtml11[n].indexOf('css/fx-extra.css') >= 0),
    PAGES11.filter((n) => pageHtml11[n].indexOf('js/tour.js') < 0).join('、'));

  /* 需求 5：AI 上游三档（oczen → workers ai → 公共池） */
  const cfgRaw13 = read('js/config.js');
  const prov = fs.readFileSync(path.join(MAIN, '..', 'worker-ai', 'src', 'providers.js'), 'utf8');
  const agentSrc = fs.readFileSync(path.join(MAIN, '..', 'worker-ai', 'src', 'agent.js'), 'utf8');
  assert('Worker 上游含 免费车道 / opencode zen / kiro / Workers AI 四组',
    /OPENCODE_ZEN_BASE/.test(prov) && /KIRO_BASE/.test(prov) && /env\.AI\.run/.test(prov) && /provider: 'ocfree'/.test(prov));
  assert('免费车道在 Worker 里自己反代（Bearer public + ses_ 会话 + 官方 UA）',
    /Bearer public/.test(prov) && /opencode\/latest/.test(prov) && /x-opencode-session/.test(prov));
  assert('免费车道 429 长冷却（10 分钟–6 小时）+ 8s 超时',
    /provider === 'ocfree'/.test(prov) && /6 \* 3600/.test(prov) && /8000/.test(prov));
  assert('Worker 有 agent 循环（判定 → 检索 → 再思考）',
    /decide|shouldSearch/.test(agentSrc) && /maxRounds|roundsFor/.test(agentSrc));
  assert('Worker 侧没有写死任何密钥', !/sk-[A-Za-z0-9]{20,}/.test(prov) && !/cfut_/.test(prov));
  assert('浏览器侧本地网关引擎存在（可选、失败静默回落）',
    /RM\.aiLocal/.test(readJs('ai-local.js')) && /code: 'rate'|code:'rate'/.test(readJs('ai-local.js')));
  assert('本机网关默认关闭（config.AI.localGateways 是空数组）',
    /localGateways:\s*\[\s*\]/.test(cfgRaw13));
  assert('Pages Function 支持运维探针转发（?probe=1 + x-rm-probe）',
    /x-rm-probe/.test(read('functions/api/chat.js')) && /\/probe/.test(read('functions/api/chat.js')));

  /* 需求 6：URL 的 type=test 决定数据通道 */
  const cfgSrc = read('js/config.js');
  assert('config.js 的 SOURCE 是 auto（由 URL 决定通道）', /SOURCE: 'auto'/.test(cfgSrc));
  assert('RM.dataMode() 实现 ?type=test → demo / 其它 → remote',
    /RM\.dataMode\s*=/.test(cfgSrc) && /raw === 'test' \? 'demo' : 'remote'/.test(cfgSrc));
  assert('api.js 通过 RM.dataMode() 判通道（不再直接读 SOURCE）',
    /CFG\.dataMode\(\)/.test(read('js/api.js')));

  /* 需求 7：访客每浏览器每天 5 次 */
  assert('问书页有访客每日额度（rm-ask-quota / 默认 5 次）',
    /rm-ask-quota/.test(askChain) && /QUOTA_LIMIT\s*=\s*5/.test(askChain));
  assert('额度用完给出登录引导（登录后不限）', /登录后/.test(askChain));

  /* 需求 8：朋友圈分享图 */
  const reportJs = readJs('report.js');
  assert('阅读报告页存在（report.html + report.js + page-report.css）',
    pageHtml11['report.html'].indexOf('js/report.js') >= 0 && read('css/page-report.css').length > 3000);
  assert('分享图用 canvas 画 750×1334', /750/.test(reportJs) && /1334/.test(reportJs) && /canvas/i.test(reportJs));
  assert('分享图含勋章与总阅读时长口径', /rm-reading-time/.test(reportJs) && /勋章|medal|badge/i.test(reportJs));

  /* 需求 9：查书（百科 + AI 查询） */
  const bookJs = readJs('book.js');
  assert('查书页存在（book.html + book.js + page-book.css）',
    pageHtml11['book.html'].indexOf('js/book.js') >= 0 && read('css/page-book.css').length > 3000);
  assert('查书走同源 /api/book 代理（fetch 不直连百科、不带密钥）',
    /\/api\/book/.test(bookJs) && !/fetch\(\s*['"`]https?:\/\/baike/.test(bookJs) &&
    !/x-rm-key|INTERNAL_KEY/.test(bookJs));
  assert('查书页有「AI 查询」入口（跳到问书页并带 q）',
    /ask\.html\?q=/.test(bookJs) && /AI ?查询|用 AI 查/.test(bookJs));
  const bookFn = fs.readFileSync(path.join(MAIN, 'functions', 'api', 'book.js'), 'utf8');
  assert('/api/book 只导出 onRequestGet、无密钥、限长度',
    /onRequestGet/.test(bookFn) && !/INTERNAL_KEY|x-rm-key/.test(bookFn) && /60/.test(bookFn));

  /* 需求 10：阅读时钟 */
  assert('阅读时钟存在（js/clock.js + page-clock.css，本机存储 rm-reading-time）',
    /rm-reading-time/.test(readJs('clock.js')) && read('css/page-clock.css').length > 3000);

  /* 需求 11：底部署名 */
  assert('全站署名脚本与文案一字不差',
    /Powered by yykkxx\/DeepSeek v4\.1 flash 1017/.test(readJs('powered.js')) &&
    PAGES11.every((n) => pageHtml11[n].indexOf('js/powered.js') >= 0));

  /* 导航纪律：审核台依旧零入口；新页面已进页脚 sitemap */
  /* review.html 自己页面内部指向自己的链接不算「站内入口」 */
  assert('公开页仍无审核台入口',
    PAGES11.filter((n) => n !== 'review.html').every((n) => !/href="[^"]*review/i.test(pageHtml11[n])));
  /* 404 页没有页脚（一摞书 + 返回首页），review 是内部页不加入口 */
  assert('页脚 sitemap 已收录查书与阅读报告',
    PAGES11.filter((n) => n !== 'review.html' && n !== '404.html').every((n) =>
      pageHtml11[n].indexOf('book.html') >= 0 && pageHtml11[n].indexOf('report.html') >= 0),
    PAGES11.filter((n) => n !== 'review.html' && n !== '404.html' &&
      (pageHtml11[n].indexOf('book.html') < 0 || pageHtml11[n].indexOf('report.html') < 0)).join('、'));
  assert('sitemap.xml 收录 book.html / report.html',
    /book\.html/.test(read('sitemap.xml')) && /report\.html/.test(read('sitemap.xml')));

/* ==========================================================================
 * 入口
 * ======================================================================== */
main()
  .then(() => {
    stopServer();
    console.log('\n' + passed + ' passed, ' + failed + ' failed');
    if (failed) {
      console.log('\n失败项：\n - ' + failures.join('\n - '));
      process.exit(1);
    }
    console.log('全绿：mock-server 与 feed.json 都符合契约与本项目约定。');
    process.exit(0);
  })
  .catch((err) => {
    stopServer();
    console.error('\n测试跑崩了：' + (err && err.stack ? err.stack : err));
    console.log('\n' + passed + ' passed, ' + (failed + 1) + ' failed');
    process.exit(1);
  });

process.on('SIGINT', () => { stopServer(); process.exit(130); });
process.on('exit', () => stopServer());