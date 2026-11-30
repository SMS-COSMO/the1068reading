/* Pages Function —— 只做转发，不处理任何 AI 逻辑。
 * 请求经服务绑定进入 reading-month-ai（该 Worker 没有公网路由），
 * 提示词、限流、审核、上游轮换全部在 Worker 里完成。 */

const OFF = {
  error: 'ai_off',
  message: '导读员还没上班，稍后再来。',
};

function reply(obj, status) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });
}

export async function onRequest(context) {
  const { request, env } = context;
  if (!env.AI_WORKER) return reply(OFF, 503);

  const u = new URL(request.url);
  let path = u.pathname.replace(/^\/api/, '') || '/chat';

  /* 运维探针：GET /api/chat?probe=1 转给 Worker 的 /probe（要带 x-rm-probe 密钥）。
   * 只用来在自己机器上核对「免费车道 / Workers AI / 公共池」谁在通，页面不会调用。 */
  let query = u.search;
  if (u.searchParams.get('probe') === '1') {
    const got = request.headers.get('x-rm-probe') || u.searchParams.get('k') || '';
    if (!env.INTERNAL_KEY || got !== env.INTERNAL_KEY) return reply({ error: 'forbidden' }, 403);
    path = '/probe';
    // Worker 的 /probe 要 ?probe=<INTERNAL_KEY>；把客户端的 k 换成服务端密钥
    const rest = new URLSearchParams(u.searchParams);
    rest.delete('k');
    rest.set('probe', env.INTERNAL_KEY);
    query = '?' + rest.toString();
  }

  const target = `https://ai.internal${path}${query}`;
  const headers = new Headers();
  headers.set('x-rm-key', env.INTERNAL_KEY || '');
  headers.set('x-rm-ip', request.headers.get('cf-connecting-ip') || '');
  headers.set('accept', request.headers.get('accept') || 'text/event-stream');
  if (request.method === 'POST') headers.set('content-type', 'application/json');

  let body = null;
  if (request.method === 'POST') {
    try {
      body = await request.text();
      if (body.length > 12000) return reply({ error: 'too_large', message: '问题太长啦。' }, 413);
    } catch {
      return reply({ error: 'bad_request', message: '请求读不出来。' }, 400);
    }
  }

  let res;
  try {
    res = await env.AI_WORKER.fetch(target, { method: request.method, headers, body });
  } catch {
    return reply(OFF, 503);
  }

  const out = new Headers();
  out.set('content-type', res.headers.get('content-type') || 'application/json; charset=utf-8');
  out.set('cache-control', 'no-store');
  out.set('x-accel-buffering', 'no');
  return new Response(res.body, { status: res.status, headers: out });
}

// deploy touch: 2026-11-29 19:15 · 保留 query string（/api/chat?usage=1）
