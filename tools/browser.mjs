/* 浏览器验收与截图的共用矩阵。这个文件中的 fixture 仅用于 Playwright，不进入站点。 */
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const MAIN = fileURLToPath(new URL('../', import.meta.url));
const API_ORIGIN = 'https://readers.the1068.pictures';
export const POWERED = 'Powered by deepseek flash 1017&GPT 6.1 Sol';
export const FIXTURE_POST_ID = '1001';
export const FIXTURE_TITLE = '【QA ROUTE FIXTURE】纸上山河';
export const FIXTURE_TAG = '经典';
export const PAGES = ['index', 'explore', 'submit', 'quiz', 'book', 'report', 'post', '404'];
export const VIEWPORTS = [
  { width: 360, height: 780, dpr: 2 },
  { width: 390, height: 844, dpr: 2 },
  { width: 1440, height: 900, dpr: 1 },
];

export async function launchBrowser() {
  const { chromium } = await import('playwright-core');
  try {
    return await chromium.launch({
      executablePath: process.env.CHROME_PATH || undefined,
      args: ['--no-sandbox', '--disable-dev-shm-usage'],
      timeout: 15000,
    });
  } catch (error) {
    throw new Error('Chromium 启动失败。安装 `npx playwright-core install chromium --only-shell`，或设 CHROME_PATH 指向本机架构的 chrome-headless-shell。\n' + error.message);
  }
}

export async function serveSite(port = 0) {
  const server = spawn(process.execPath, [path.join(MAIN, 'tools/serve.mjs'), String(port)], {
    cwd: MAIN,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const stop = () => { if (server.exitCode === null && server.signalCode === null) server.kill('SIGTERM'); };
  try {
    const base = await new Promise((resolve, reject) => {
      let out = '';
      const timer = setTimeout(() => reject(new Error('静态服务启动超时：' + out.trim())), 8000);
      server.stdout.on('data', (chunk) => {
        out += chunk;
        const match = /http:\/\/127\.0\.0\.1:[1-9]\d*\//.exec(out);
        if (match) { clearTimeout(timer); resolve(match[0]); }
      });
      server.stderr.on('data', (chunk) => { out += chunk; });
      server.on('error', (error) => { clearTimeout(timer); reject(error); });
      server.on('exit', (code, signal) => { clearTimeout(timer); reject(new Error(`静态服务退出 (${code ?? signal})：${out.trim()}`)); });
    });
    return { base, stop };
  } catch (error) {
    stop();
    throw error;
  }
}

export function pageUrl(base, p, options = {}) {
  const root = new URL(base);
  root.pathname = root.pathname.replace(/\/?$/, '/');
  const url = new URL(p + '.html', root);
  const extra = new URLSearchParams(options.query);
  // 不允许本地 fixture 偷换请求目标；指向真实的自定义后端只能显式使用 --production。
  if (options.fixtures && extra.has('api')) throw new Error('fixture 模式不接受 ?api=；改用 --production。');
  if (extra.has('token')) throw new Error('请勿把登录令牌传给浏览器验收工具。');
  for (const [key, value] of extra) url.searchParams.append(key, value);
  if (p === 'post' && !url.searchParams.has('id')) {
    const id = options.postId || (options.fixtures ? FIXTURE_POST_ID : '');
    if (!/^[1-9]\d*$/.test(id)) throw new Error('验收真实详情需设置 POST_ID=<已公开的书评数字编号>。');
    url.searchParams.set('id', id);
  }
  if (p === 'post' && (!/^[1-9]\d*$/.test(url.searchParams.get('id')) ||
      (options.fixtures && url.searchParams.get('id') !== FIXTURE_POST_ID))) {
    throw new Error('详情 ID 必须是正整数；fixture 样本的固定 ID 为 ' + FIXTURE_POST_ID + '。');
  }
  const query = options.bookQuery || (options.fixtures ? '纸上山河' : '');
  if (p === 'book' && query && !url.searchParams.has('q')) url.searchParams.set('q', query);
  return url.toString();
}

const COMMENT = {
  id: 2001, type: 'comment', author: { id: 7, name: 'QA ROUTE FIXTURE' },
  reviewStatus: { pending: false, approved: true }, time: 1796947200000, content: 'QA route fixture comment.',
  likeCount: 2, liked: false,
};
const POST = {
  id: Number(FIXTURE_POST_ID), type: 'post', title: FIXTURE_TITLE, author: { id: 7, name: 'QA ROUTE FIXTURE' },
  reviewStatus: { pending: false, approved: true }, time: 1796947200000, category: ['散文'],
  book: [{ name: '纸上山河', isbn: '', author: 'QA ROUTE FIXTURE', publisher: 'QA ROUTE FIXTURE' }],
  tags: [FIXTURE_TAG], preview: 'QA route fixture preview.', likeCount: 3, viewCount: 8,
  commentCount: 1, liked: false, comments: [COMMENT],
};
const { preview: _preview, ...postFields } = POST;

function browserFixture(url) {
  const { pathname, searchParams } = url;
  const page = searchParams.get('page');
  if (/^\/api\/post\/(latest|trending)$/.test(pathname) && /^[1-5]$/.test(page || '')) {
    return { ok: true, data: page === '1' ? [POST] : [] };
  }
  if (pathname === `/api/post/${FIXTURE_POST_ID}`) {
    return { ok: true, data: { ...postFields, content: 'QA route fixture detail.' } };
  }
  if (pathname === '/api/book' && searchParams.get('q')) {
    return {
      ok: true, source: 'baike', via: 'qa-route-fixture', q: searchParams.get('q'),
      items: [{ title: '纸上山河 · QA ROUTE FIXTURE', summary: 'QA route fixture summary.', url: 'https://baike.baidu.com/', hasEntry: true }],
    };
  }
  // 此矩阵是匿名页面访问，不伪造登录、投稿或点赞。未知 API 失败而非返空成功。
  return null;
}

export async function preparePage(browser, vp, base, fixtures) {
  const context = await browser.newContext({
    viewport: { width: vp.width, height: vp.height }, deviceScaleFactor: vp.dpr,
    isMobile: vp.width < 500, hasTouch: vp.width < 500,
    serviceWorkers: 'block',
  });
  const page = await context.newPage();
  const errors = [];
  const failed = [];
  const httpErrors = [];
  const fixtureCalls = [];
  const pending = new Set();
  let lastActivity = Date.now();
  const requestDone = (req) => {
    if (pending.delete(req)) lastActivity = Date.now();
  };
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push('console.error: ' + message.text());
  });
  page.on('pageerror', (error) => errors.push('pageerror: ' + error.message));
  page.on('request', (req) => {
    if (['xhr', 'fetch', 'script', 'stylesheet', 'font'].includes(req.resourceType())) {
      pending.add(req);
      lastActivity = Date.now();
    }
  });
  page.on('requestfinished', requestDone);
  page.on('requestfailed', (req) => {
    requestDone(req);
    failed.push(`${req.method()} ${req.url()} :: ${req.failure()?.errorText || 'failed'}`);
  });
  page.on('response', (response) => {
    if (response.status() >= 400 && !response.request().isNavigationRequest()) {
      httpErrors.push(`${response.status()} ${response.url()}`);
    }
  });
  if (fixtures) {
    const origin = new URL(base).origin;
    await context.route('**/*', async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin === origin) return route.continue();
      const method = request.method();
      const body = url.origin === API_ORIGIN ? browserFixture(url) : null;
      if (body && (method === 'GET' || method === 'OPTIONS')) {
        const headers = {
          'access-control-allow-origin': origin,
          'access-control-allow-credentials': 'true',
          'access-control-allow-methods': 'GET, OPTIONS',
          'access-control-allow-headers': 'authorization, content-type',
          'x-rm-qa-fixture': '1',
        };
        if (method === 'OPTIONS') return route.fulfill({ status: 204, headers });
        fixtureCalls.push(url.pathname + url.search);
        return route.fulfill({ status: 200, headers, json: body });
      }
      errors.push(`未登记的 fixture 请求：${method} ${request.url()}`);
      return route.abort('blockedbyclient');
    });
  }
  return {
    page, context, errors, failed, httpErrors, fixtureCalls,
    async open(url, p) {
      const response = await page.goto(url, { waitUntil: 'load', timeout: 20000 });
      if (!response || (!response.ok() && !(p === '404' && response.status() === 404))) {
        throw new Error('页面导航 HTTP ' + (response?.status() ?? '无响应'));
      }
      await page.evaluate(async () => {
        const rm = window.RM;
        if (typeof rm?.copy !== 'function' || !rm.contentReady?.then || !rm.siteReady?.then) {
          throw new Error('缺少 RM.copy、RM.contentReady 或 RM.siteReady');
        }
        let timer;
        try {
          const flags = await Promise.race([
            Promise.all([rm.contentReady, rm.siteReady, document.fonts.ready]),
            new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('文案、脚本或字体等待超时')), 12000); }),
          ]);
          if (flags[0] !== true || flags[1] !== true) throw new Error('RM.contentReady / RM.siteReady 未成功：' + flags.slice(0, 2));
        } finally { clearTimeout(timer); }
      });
      // load 可能早于动态脚本发出的请求。等本页相关请求真正结束，不按错误文本过滤。
      const deadline = Date.now() + 25000;
      while (pending.size || Date.now() - lastActivity < 200) {
        if (Date.now() > deadline) throw new Error('页面请求未完成：' + [...pending].map((req) => req.url()).join(', '));
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    },
  };
}
