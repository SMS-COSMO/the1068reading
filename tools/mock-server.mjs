#!/usr/bin/env node
/* ==========================================================================
 * mock-server.mjs —— 本地模拟后端（读 mock/api/feed.json，写操作只存内存）
 *
 * 用法（在 main/ 目录下）：
 *   node tools/mock-server.mjs                 # 默认 4180 端口
 *   node tools/mock-server.mjs --port 4190     # 指定端口
 *   node tools/mock-server.mjs --host 0.0.0.0  # 想让同局域网手机访问时
 * 端口被占用会自动往后试（4180 → 4181 → …），启动日志打印实际端口。
 *
 * 零依赖：只用 node:http / node:fs / node:path / node:crypto。
 *
 * ---------------------------------------------------------------------------
 * 一、与后端契约一致的部分（见 api_from_backend.md）
 *   GET  /login?redirect=<url>[&role=reviewer|reader]
 *        302 跳回 <redirect>?token=<token>，并 Set-Cookie: client_token=<token>; Path=/; SameSite=Lax
 *   GET  /api/post/latest?page=1..5      每页 10 条，按 time 倒序（仅 approved）
 *   GET  /api/post/trending?page=1..5    按 likeCount 倒序（同分按 time 倒序，仅 approved）
 *   GET  /api/post/<pid>                书评详情（含 content；未通过审核的只有作者/审核员能看）
 *   GET  /api/user/<uid>                用户详情 + 最新 5 条
 *   GET  /api/user/<uid>/contents?page  用户发布的内容（书评 + 评论），按时间倒序
 *   POST /api/post/publish              body: {title, category:[], book:[], content}
 *   POST /api/post/<pid>/comment        body: {content}
 *   GET  /api/post/<pid>/like           点赞（幂等）
 *   GET  /api/comment/<cid>/like        评论点赞（幂等）
 *   鉴权顺序：Cookie client_token → Authorization: Bearer → query ?token=（跨域演示用）
 *   响应包：成功 {ok:true, data?, message?}；失败 {ok:false, message}（message 均为给人看的中文）
 *
 * 二、后端契约外的扩展端点（仅用于本地/演示，线上后端没有，接真后端时前端应关掉）
 *   GET  /api/me                        当前登录者 {id, name, role: 'reviewer'|'reader'}
 *   GET  /api/review/queue?page=1..5    待审队列（仅审核员，否则 403），{items, total}
 *   POST /api/review/<pid>              body: {approve:boolean, reason?}（仅审核员；
 *                                       approve=false 必须带 reason，否则 400）
 *   GET  /api/review/stats              仅审核员：{pending, approved, rejected, todayReviewed}
 *   GET  /api/health                    探活 {ok:true, data:{posts, users, uptime}}
 *
 * 三、演示约定（契约没说死、这里选一个合理实现）
 *   - page 必须是 1~5 的整数，越界/非整数返回 400 + message；缺省为 1
 *   - 未登录：只读接口照常返回（liked 恒为 false）；写操作和 /api/me 返回 401
 *   - 已登录但角色不够：返回 403（不是 404）
 *   - 公开列表只返回 approved；pending / rejected 只在详情、我的投稿、审核台里可见
 *   - BasicPost.comments 取赞数最高的 5 条；详情返回全部评论（按赞数倒序），方便
 *     发出评论后立刻在自己的详情页里看到它
 *   - 发布的书评进入 pending（待审）；演示里评论直接通过（reviewStatus.approved=true）
 *   - 审核员 = feed.json users 里的第一个用户（uid 1「值班观测员」）；
 *     ?role=reader 登录的是 uid 2「第七排靠窗」（该账号有 approved/pending/rejected 三种稿件）
 * ======================================================================== */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MAIN = path.resolve(HERE, '..');
const FEED_PATH = path.join(MAIN, 'mock', 'api', 'feed.json');

const PAGE_SIZE = 10;
const MAX_PAGE = 5;
const REVIEWER_UID = 1;
const DEFAULT_READER_UID = 2;
const BODY_LIMIT = 512 * 1024;

/* ---------------- 参数 ---------------- */
function argValue(flag, fallback) {
  const i = process.argv.indexOf(flag);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}
const START_PORT = Number(argValue('--port', '4180')) || 4180;
const HOST = argValue('--host', '127.0.0.1');

/* ---------------- 读快照到内存（写操作只改内存，不落盘） ---------------- */
const feed = JSON.parse(fs.readFileSync(FEED_PATH, 'utf8'));
const users = feed.users;
const posts = structuredClone(feed.posts);

let nextPid = posts.reduce((m, p) => Math.max(m, p.id), 1000) + 1;
let nextCid = posts.reduce((m, p) => p.comments.reduce((n, c) => Math.max(n, c.id), m), 90000) + 1;

const sessions = new Map();          // token → { uid, role, createdAt }
const postLikes = new Set();         // `${uid}:${pid}`
const commentLikes = new Set();      // `${uid}:${cid}`
const reviewedByDay = new Map();     // 'YYYY-MM-DD' → 审核次数

const CATEGORIES = ['科幻', '人文', '小说', '生化', '历史', '社科', '成长', '诗歌'];

/* ==========================================================================
 * 小工具
 * ======================================================================== */
function dayKey(t) {
  const d = new Date(t);
  const p = (n) => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
}

function sendJson(res, status, body) {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(text),
    'Cache-Control': 'no-store',
  });
  res.end(text);
}
function ok(res, data, message) {
  const body = { ok: true };
  if (data !== undefined) body.data = data;
  if (message) body.message = message;
  sendJson(res, 200, body);
}
function fail(res, status, message) {
  sendJson(res, status, { ok: false, message });
}

function parseCookies(req) {
  const raw = req.headers.cookie || '';
  const out = {};
  raw.split(';').forEach((part) => {
    const i = part.indexOf('=');
    if (i < 0) return;
    const k = part.slice(0, i).trim();
    if (k) out[k] = decodeURIComponent(part.slice(i + 1).trim());
  });
  return out;
}

function bearerToken(req) {
  const h = req.headers.authorization || '';
  const m = /^Bearer\s+(.+)$/i.exec(h.trim());
  return m ? m[1] : '';
}

/* 鉴权顺序：Cookie → Authorization: Bearer → query ?token=（方便跨域演示） */
function resolveAuth(req, url) {
  const cookie = parseCookies(req)[ 'client_token' ];
  const bearer = bearerToken(req);
  const query = url.searchParams.get('token') || '';
  const candidates = [
    { token: cookie, from: 'cookie' },
    { token: bearer, from: 'bearer' },
    { token: query, from: 'query' },
  ];
  for (const c of candidates) {
    if (!c.token) continue;
    const session = sessions.get(c.token);
    if (session) return { session, token: c.token, from: c.from };
  }
  /* 给了 token 但查不到 -> 当作未登录（不 500，也不让页面白屏） */
  return { session: null, token: cookie || bearer || query || '', from: 'none' };
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > BODY_LIMIT) {
        reject({ status: 400, message: '提交的内容太大了，压缩一下再试' });
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) return resolve({});
      try {
        const parsed = JSON.parse(raw);
        resolve(parsed && typeof parsed === 'object' ? parsed : {});
      } catch (e) {
        reject({ status: 400, message: '请求体不是合法的 JSON' });
      }
    });
    req.on('error', () => reject({ status: 400, message: '请求体读取失败，请重试' }));
  });
}

/* ---------------- 分页 ---------------- */
function pageOf(url) {
  const raw = url.searchParams.get('page');
  if (raw === null || raw === '') return { page: 1 };
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > MAX_PAGE) {
    return { error: '页码只能是 1 到 ' + MAX_PAGE + ' 之间的整数，' + (raw || '(空)') + ' 不是一个合法页码' };
  }
  return { page: n };
}
function pageSlice(list, page) {
  return list.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
}

/* ==========================================================================
 * 视图
 * ======================================================================== */
function byTimeDesc(a, b) { return b.time - a.time || b.id - a.id; }
function byLikeDesc(a, b) { return b.likeCount - a.likeCount || b.time - a.time || b.id - a.id; }

function isApproved(p) {
  return p.reviewStatus.pending === false && p.reviewStatus.approved === true;
}
/* 自己发布的、与审核员，可以看到未通过审核的内容 */
function canSee(p, session) {
  if (isApproved(p)) return true;
  if (!session) return false;
  return session.role === 'reviewer' || session.uid === p.author.id;
}

function commentOut(c, session) {
  return {
    type: 'comment',
    id: c.id,
    reviewStatus: c.reviewStatus,
    author: c.author,
    time: c.time,
    content: c.content,
    likeCount: c.likeCount,
    liked: session ? commentLikes.has(session.uid + ':' + c.id) : false,
  };
}

function commentsOf(p, session, limit) {
  const sorted = p.comments.slice().sort(byLikeDesc);
  return (limit ? sorted.slice(0, limit) : sorted).map((c) => commentOut(c, session));
}

function basicPost(p, session) {
  return {
    type: 'post',
    id: p.id,
    reviewStatus: p.reviewStatus,
    title: p.title,
    author: p.author,
    time: p.time,
    category: p.category,
    book: p.book,
    preview: p.preview,
    viewCount: p.viewCount,
    commentCount: p.commentCount,
    likeCount: p.likeCount,
    liked: session ? postLikes.has(session.uid + ':' + p.id) : false,
    comments: commentsOf(p, session, 5),
  };
}

/* 详情：BasicPost + content（契约里 detail 的 preview 为 undefined，这里直接不给 preview），
 *       评论给全量，方便刚发完评论就能看到。 */
function detailPost(p, session) {
  const base = basicPost(p, session);
  delete base.preview;
  base.comments = commentsOf(p, session, 0);
  base.content = p.content;
  return base;
}

function findPost(pid) {
  return posts.find((p) => p.id === pid) || null;
}
function findComment(cid) {
  for (const p of posts) {
    const c = p.comments.find((x) => x.id === cid);
    if (c) return { post: p, comment: c };
  }
  return null;
}
function findUser(uid) {
  return users.find((u) => u.id === uid) || null;
}

function visiblePostsOf(uid, session) {
  return posts.filter((p) => p.author.id === uid && canSee(p, session)).sort(byTimeDesc);
}

function userOut(uid, session) {
  const user = findUser(uid);
  if (!user) return null;
  const mine = visiblePostsOf(uid, session);
  const authoredComments = [];
  posts.forEach((p) => p.comments.forEach((c) => {
    if (c.author.id === uid && c.reviewStatus.approved !== false) authoredComments.push(c);
  }));
  return {
    id: user.id,
    name: user.name,
    postCount: mine.length,
    commentCount: authoredComments.length,
    likeCount: mine.reduce((sum, p) => sum + p.likeCount, 0),
    posts: mine.slice(0, 5).map((p) => basicPost(p, session)),
  };
}

/* ==========================================================================
 * 路由
 * ======================================================================== */
const server = http.createServer(async (req, res) => {
  const origin = req.headers.origin;

  /* ---- CORS：回显 Origin + 允许带 Cookie ---- */
  if (origin) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  } else {
    res.setHeader('Access-Control-Allow-Origin', '*');
  }
  res.setHeader('Access-Control-Allow-Credentials', 'true');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, Accept');
  res.setHeader('Access-Control-Max-Age', '600');

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  let url;
  try {
    url = new URL(req.url, 'http://' + (req.headers.host || '127.0.0.1'));
  } catch (e) {
    return fail(res, 400, '请求地址不合法');
  }
  const pathname = url.pathname.replace(/\/+$/, '') || '/';
  const method = req.method || 'GET';
  const auth = resolveAuth(req, url);
  const session = auth.session;

  /* query token 生效时顺手补一次 Cookie，后续同源请求就不用再带 token 了 */
  if (auth.token && auth.from !== 'cookie' && session) {
    res.setHeader('Set-Cookie',
      'client_token=' + encodeURIComponent(auth.token) + '; Path=/; SameSite=Lax');
  }

  try {
    /* ======================= 登录（契约内） ======================= */
    if (pathname === '/login' && method === 'GET') {
      const role = url.searchParams.get('role') === 'reviewer' ? 'reviewer' : 'reader';
      const redirect = url.searchParams.get('redirect') || '/';
      const uid = role === 'reviewer' ? REVIEWER_UID : DEFAULT_READER_UID;
      const token = 'demo-' + crypto.randomUUID();
      sessions.set(token, { uid, role, createdAt: Date.now() });

      /* 用 URL 拼回跳地址，别弄坏 redirect 里已有的 query */
      let location;
      try {
        const isAbs = /^[a-z][a-z0-9+.-]*:\/\//i.test(redirect);
        const u = new URL(redirect, 'http://mock.local/');
        u.searchParams.set('token', token);
        location = isAbs ? u.toString() : (u.pathname + u.search + u.hash);
        /* 相对地址（如 explore.html）保持相对，避免跳到 mock.local */
        if (!isAbs && !redirect.startsWith('/')) location = location.replace(/^\//, '');
      } catch (e) {
        location = '/?token=' + encodeURIComponent(token);
      }

      res.writeHead(302, {
        Location: location,
        'Set-Cookie': 'client_token=' + token + '; Path=/; SameSite=Lax',
        'Cache-Control': 'no-store',
      });
      res.end();
      return;
    }

    /* ======================= 扩展：探活 / 当前用户 ======================= */
    if (pathname === '/api/health' && method === 'GET') {
      return ok(res, { posts: posts.length, users: users.length, uptime: Math.round(process.uptime()) });
    }
    if (pathname === '/api/me' && method === 'GET') {
      if (!session) return fail(res, 401, '还没有登录，请先走一次 /login');
      const user = findUser(session.uid);
      return ok(res, { id: session.uid, name: user ? user.name : '未知观测员', role: session.role });
    }

    /* ======================= 读取列表（契约内） ======================= */
    const listMatch = /^\/api\/post\/(latest|trending)$/.exec(pathname);
    if (listMatch && method === 'GET') {
      const pg = pageOf(url);
      if (pg.error) return fail(res, 400, pg.error);
      const approved = posts.filter(isApproved);
      const sorted = listMatch[1] === 'latest'
        ? approved.slice().sort(byTimeDesc)
        : approved.slice().sort(byLikeDesc);
      return ok(res, pageSlice(sorted, pg.page).map((p) => basicPost(p, session)));
    }

    /* ======================= 书评详情（契约内） ======================= */
    const postMatch = /^\/api\/post\/(\d+)$/.exec(pathname);
    if (postMatch && method === 'GET') {
      const p = findPost(Number(postMatch[1]));
      if (!p || !canSee(p, session)) return fail(res, 404, '这条推荐语不存在，或者还在审核中');
      p.viewCount += 1;
      return ok(res, detailPost(p, session));
    }

    /* ======================= 用户详情 / 用户内容（契约内） ======================= */
    const userMatch = /^\/api\/user\/(\d+)$/.exec(pathname);
    if (userMatch && method === 'GET') {
      const data = userOut(Number(userMatch[1]), session);
      if (!data) return fail(res, 404, '没有找到这位观测员');
      return ok(res, data);
    }
    const contentsMatch = /^\/api\/user\/(\d+)\/contents$/.exec(pathname);
    if (contentsMatch && method === 'GET') {
      const uid = Number(contentsMatch[1]);
      if (!findUser(uid)) return fail(res, 404, '没有找到这位观测员');
      const pg = pageOf(url);
      if (pg.error) return fail(res, 400, pg.error);
      const list = [];
      visiblePostsOf(uid, session).forEach((p) => list.push(basicPost(p, session)));
      posts.forEach((p) => p.comments.forEach((c) => {
        if (c.author.id !== uid) return;
        if (c.reviewStatus.approved === false && !(session && session.role === 'reviewer')) return;
        list.push(commentOut(c, session));
      }));
      list.sort(byTimeDesc);
      return ok(res, pageSlice(list, pg.page));
    }

    /* ======================= 发布书评（契约内） ======================= */
    if (pathname === '/api/post/publish' && method === 'POST') {
      if (!session) return fail(res, 401, '登录后才能发布推荐语');
      const body = await readBody(req);
      const title = String(body.title || '').trim();
      const content = String(body.content || '').trim();
      const category = Array.isArray(body.category)
        ? body.category.map((c) => String(c || '').trim()).filter(Boolean)
        : [];
      const books = Array.isArray(body.book) ? body.book : [];
      const book = books
        .map((b) => ({
          name: String((b && b.name) || '').trim(),
          isbn: String((b && b.isbn) || '').trim(),
          author: String((b && b.author) || '').trim(),
          publisher: String((b && b.publisher) || '').trim(),
        }))
        .filter((b) => b.name);

      if (title.length < 2 || title.length > 60) return fail(res, 400, '标题要写 2~60 个字');
      if (category.length !== 1) return fail(res, 400, '只能选一个星系投递');
      if (CATEGORIES.indexOf(category[0]) < 0) return fail(res, 400, '「' + category[0] + '」不是预设的星系，请从列表里选');
      if (!book.length) return fail(res, 400, '至少填一本书的书名');
      if (content.length < 20) return fail(res, 400, '推荐语至少写 20 个字，不然行星点不亮');
      if (content.length > 4000) return fail(res, 400, '推荐语太长了（最多 4000 字），分几篇发吧');

      const p = {
        type: 'post',
        id: nextPid++,
        reviewStatus: { pending: true },
        title,
        author: { id: session.uid, name: (findUser(session.uid) || {}).name || '匿名观测员' },
        time: Date.now(),
        category,
        book,
        preview: content.slice(0, 50),
        content,
        viewCount: 0,
        commentCount: 0,
        likeCount: 0,
        liked: false,
        comments: [],
      };
      posts.unshift(p);
      /* 返回 BasicPost + content（多给一个 content，前端发布后可以直接展示全文；
       * preview 仍然按契约给，方便「我的投稿」列表直接渲染） */
      const created = detailPost(p, session);
      created.preview = p.preview;
      return ok(res, created, '推荐语已发射，正在等待指挥舱审核');
    }

    /* ======================= 发布评论（契约内） ======================= */
    const commentMatch = /^\/api\/post\/(\d+)\/comment$/.exec(pathname);
    if (commentMatch && method === 'POST') {
      if (!session) return fail(res, 401, '登录后才能留言');
      const p = findPost(Number(commentMatch[1]));
      if (!p || !canSee(p, session)) return fail(res, 404, '这条推荐语不存在，或者还在审核中');
      const body = await readBody(req);
      const content = String(body.content || '').trim();
      if (!content) return fail(res, 400, '评论不能为空');
      if (content.length > 300) return fail(res, 400, '评论最多 300 字，说重点就行');
      const c = {
        type: 'comment',
        id: nextCid++,
        reviewStatus: { pending: false, approved: true },
        author: { id: session.uid, name: (findUser(session.uid) || {}).name || '匿名观测员' },
        time: Date.now(),
        content,
        likeCount: 0,
        liked: false,
      };
      p.comments.push(c);
      p.commentCount = p.comments.length;
      return ok(res, commentOut(c, session), '留言已经发出去啦');
    }

    /* ======================= 点赞（契约内，幂等） ======================= */
    const postLikeMatch = /^\/api\/post\/(\d+)\/like$/.exec(pathname);
    if (postLikeMatch && method === 'GET') {
      if (!session) return fail(res, 401, '登录后才能点亮行星');
      const p = findPost(Number(postLikeMatch[1]));
      if (!p || !canSee(p, session)) return fail(res, 404, '这条推荐语不存在，或者还在审核中');
      const key = session.uid + ':' + p.id;
      if (postLikes.has(key)) {
        return ok(res, { liked: true, likeCount: p.likeCount }, '已经点过赞了');
      }
      postLikes.add(key);
      p.likeCount += 1;
      return ok(res, { liked: true, likeCount: p.likeCount }, '已点亮，这颗行星亮了一点');
    }

    const commentLikeMatch = /^\/api\/comment\/(\d+)\/like$/.exec(pathname);
    if (commentLikeMatch && method === 'GET') {
      if (!session) return fail(res, 401, '登录后才能给留言点赞');
      const found = findComment(Number(commentLikeMatch[1]));
      if (!found) return fail(res, 404, '这条留言不存在');
      const key = session.uid + ':' + found.comment.id;
      if (commentLikes.has(key)) {
        return ok(res, { liked: true, likeCount: found.comment.likeCount }, '已经点过赞了');
      }
      commentLikes.add(key);
      found.comment.likeCount += 1;
      return ok(res, { liked: true, likeCount: found.comment.likeCount }, '留言被点亮了');
    }

    /* ======================= 扩展：审核 ======================= */
    const reviewQueueMatch = pathname === '/api/review/queue';
    if (reviewQueueMatch && method === 'GET') {
      if (!session) return fail(res, 401, '还没有登录，请先走一次 /login');
      if (session.role !== 'reviewer') return fail(res, 403, '只有值班观测员能进指挥舱');
      const pg = pageOf(url);
      if (pg.error) return fail(res, 400, pg.error);
      const pending = posts.filter((p) => p.reviewStatus.pending === true).sort(byTimeDesc);
      return ok(res, {
        items: pageSlice(pending, pg.page).map((p) => basicPost(p, session)),
        total: pending.length,
        page: pg.page,
      });
    }

    const reviewStatsMatch = pathname === '/api/review/stats';
    if (reviewStatsMatch && method === 'GET') {
      if (!session) return fail(res, 401, '还没有登录，请先走一次 /login');
      if (session.role !== 'reviewer') return fail(res, 403, '只有值班观测员能看审核统计');
      return ok(res, {
        pending: posts.filter((p) => p.reviewStatus.pending === true).length,
        approved: posts.filter((p) => isApproved(p)).length,
        rejected: posts.filter((p) => p.reviewStatus.approved === false).length,
        todayReviewed: reviewedByDay.get(dayKey(Date.now())) || 0,
      });
    }

    const reviewDecideMatch = /^\/api\/review\/(\d+)$/.exec(pathname);
    if (reviewDecideMatch && method === 'POST') {
      if (!session) return fail(res, 401, '还没有登录，请先走一次 /login');
      if (session.role !== 'reviewer') return fail(res, 403, '只有值班观测员能审核');
      const p = findPost(Number(reviewDecideMatch[1]));
      if (!p) return fail(res, 404, '要审的这条推荐语不存在');
      const body = await readBody(req);
      const approve = body.approve;
      const reason = String(body.reason || '').trim();
      if (typeof approve !== 'boolean') return fail(res, 400, 'approve 必须是 true 或 false');
      if (!approve && !reason) return fail(res, 400, '驳回要写清原因，投稿人能看到');
      if (!approve && reason.length > 200) return fail(res, 400, '驳回原因最多 200 字');
      p.reviewStatus = approve
        ? { pending: false, approved: true }
        : { pending: false, approved: false, reason };
      const key = dayKey(Date.now());
      reviewedByDay.set(key, (reviewedByDay.get(key) || 0) + 1);
      return ok(res, { id: p.id, reviewStatus: p.reviewStatus },
        approve ? '已通过，这颗行星正式点亮' : '已驳回，原因会展示给投稿人');
    }

    /* ======================= 兜底 ======================= */
    return fail(res, 404, '接口不存在：' + method + ' ' + pathname);
  } catch (err) {
    if (err && typeof err.status === 'number') return fail(res, err.status, err.message);
    console.error('[mock-server] 内部错误', err);
    return fail(res, 500, '服务端出了点问题，请稍后再试');
  }
});

/* ---------------- 启动：端口占用就往后试 ---------------- */
let port = START_PORT;
let tries = 0;
let started = false;   // 防止 listen 回调被重复触发时打两遍启动日志

function start() {
  if (started) return;
  const onError = (err) => {
    if (started) return;
    if (err && err.code === 'EADDRINUSE' && tries < 20) {
      console.warn('[mock-server] 端口 ' + port + ' 被占用，试 ' + (port + 1) + ' …');
      port += 1;
      tries += 1;
      setTimeout(attempt, 40);
      return;
    }
    console.error('[mock-server] 启动失败：' + (err && err.message ? err.message : err));
    process.exit(1);
  };
  server.once('error', onError);
  server.listen(port, HOST, () => {
    server.removeListener('error', onError);
    if (started) return;
    started = true;
    const approved = posts.filter(isApproved).length;
    console.log('[mock-server] 已启动 → http://' + HOST + ':' + port);
    console.log('[mock-server] 数据：' + FEED_PATH);
    console.log('[mock-server] ' + posts.length + ' 篇书评（approved ' + approved +
      ' / pending ' + posts.filter((p) => p.reviewStatus.pending).length +
      ' / rejected ' + posts.filter((p) => p.reviewStatus.approved === false).length +
      '），用户 ' + users.length + ' 个');
    console.log('[mock-server] 登录：http://' + HOST + ':' + port + '/login?redirect=http://localhost:4173/index.html&role=reader');
    console.log('[mock-server]      审核员把 role 换成 reviewer；写操作只存在内存里，重启即还原');
  });
}
function attempt() { start(); }
attempt();

process.on('SIGINT', () => {
  console.log('\n[mock-server] 收到 Ctrl+C，关闭');
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 300);
});