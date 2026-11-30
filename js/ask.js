/* ==========================================================================
 * ask.js —— AI 图书问答（ask.html）「问书」
 *
 * 两种模式：
 *   live —— 启动时 GET /api/chat 探活；可用就走 POST /api/chat，
 *            用 fetch + res.body.getReader() 自己解 SSE
 *            （meta / think / decide / search / status / delta / done / error，
 *              meta 与 done 里带 usage）。
 *   demo —— 探活 404 / 网络失败 / 非 ok：顶部提示条 + 本地匹配 mock/api/feed.json，
 *            完全不发请求；问答内容逐字打出来，和线上手感一致。
 *
 * v4（本轮）：
 *   - 思考链：每条回答上方一张可折叠纸卡（左侧墨线时间轴），按事件顺序追加
 *     读懂问题 → 决定要不要查资料（写 reason / query）→ 检索「关键词」（可展开
 *     看 3–6 条标题与域名）→ 拿到资料再想 → 开始回答。运行中的节点有脉冲点，
 *     正文一开始就自动折叠成一行小字（「查了 1 轮资料 · 用时 3.2 秒」），
 *     用户手动展开过就不自动收；done / error / 手动停止都会收尾，不留转圈。
 *     字段名照抄 worker-ai 的 SSE 契约，不在前端发明字段：
 *       meta{modelKey, model, effort, search, usage, agent{maxRounds}}
 *       think{id, label, detail?, status, ms?, round?}
 *       decide{search, query, reason, round}
 *       search{query, backend, status, run|done, count?, ms?, results?[{title,domain,summary}]}
 *       delta{text} / done{steps?, toolRounds?, refs?, suggest?, search?, usage?, modelKey?}
 *     后端如果还是 v2/v3（没有 think/decide/search），思考链不会出现，
 *     自动退化成原来的一行 status 小字 —— 不白屏。
 *     演示模式（?type=test / 接口不通 / GitHub Pages）用本地假事件跑出同样的
 *     思考链与打字动画；思考链随会话（sessionStorage rm-ask-1）恢复成折叠态。
 *   - 访客额度（需求 7）：localStorage['rm-ask-quota'] = {date, count}，
 *     不登录每浏览器每天 5 次提问（每发起一次 +1，跨天归零），登录用户不限。
 *     用 window.RM.auth.isLoggedIn() 判断；登录成功立刻解锁。
 *     与服务端额度行 #askUsage（「今日导读额度剩余 N 次」）分开：那条是后端闸门，
 *     这条是「你的问答次数」，文案不同、数字不同。
 *   - 数据模式：优先 window.RM.dataMode()（Lead 统一实现，'demo'|'remote'）；
 *     没有该函数时退回 location.search 的 ?type=test；都不是再走探活失败的旧逻辑。
 *     demo 模式绝不发网络请求。
 *   - 取流入口收敛成 runStream()：若 Lead 之后接入本地网关 RM.aiLocal.stream
 *     （事件同构，参数 {messages, model, effort, onEvent, signal}），优先用它；
 *     它返回 {ok:false, code:'rate'|'offline'} 就静默回落 Worker，不弹错。
 *
 * v2（见 worker-ai/API-V2.md）：
 *   - 探活同时取 models / effort / usage；#askTools（模型 + 思考强度）只在 live 可配置时出现；
 *   - 选择存 localStorage['rm-ask-prefs']（{model, effort}），下次进页面恢复，POST 时带上；
 *   - #askUsage 显示「今日导读额度剩余 N 次 · 本分钟还可问 M 次」，
 *     meta / done 里的 usage 立即刷新，每次回答结束再 GET /api/chat?usage=1 对一次；
 *     usage 缺失或演示模式 → 额度行与工具条一起隐藏。
 *   - meta 可能发两次（检索前后）：两次都只更新模型名与 usage，不新增消息。
 *   - status 事件在该条回答下方显示一行小字（复用 .ask-note），正文到来后自动收掉。
 *
 * 约定：
 *   - 插进 DOM 的用户内容一律 textContent / createElement，不拼 innerHTML；
 *   - 接口地址只用同源相对路径 /api/chat，不写死域名；
 *   - 会话存 sessionStorage（rm-ask-1），最多 20 条，刷新能接着聊；
 *   - 不发 alert：网络中断、手动停止都静默收尾。
 * ========================================================================== */
(function () {
  'use strict';
  if (window.__RM_SHELL_TOP__) return;

  /* ---------------- 常量 ---------------- */
  const CHAT_URL = '/api/chat';
  const USAGE_URL = CHAT_URL + '?usage=1';
  const PREFS_KEY = 'rm-ask-prefs';
  const FEED_URL = (window.RM && window.RM.DEMO && window.RM.DEMO.feed) || 'mock/api/feed.json';
  const STORE_KEY = 'rm-ask-1';
  const STORE_MAX = 20;     // 本机最多留 20 条
  const CONTEXT_MAX = 8;    // 每次请求带最近 8 条
  const INPUT_MAX = 300;
  const MAX_LINES = 3;
  const DEMO_CHUNK = 2;     // 演示模式每次吐几个字
  const DEMO_TICK = 26;     // 演示模式打字间隔
  const QUOTA_KEY = 'rm-ask-quota';
  const QUOTA_LIMIT = 5;    // 访客每浏览器每天 5 次（需求 7）
  const CHAIN_MAX_STEPS = 16;  // 思考链最多留这么多步（sessionStorage 里同）

  const el = {};
  const state = {
    demo: false,
    demoForced: false,      // ?type=test / RM.dataMode() === 'demo'
    busy: false,
    abortByUser: false,
    ctrl: null,
    reqId: 0,
    messages: [],
    feed: null,
    cooldown: 0,
    cooldownTimer: null,
    lastUser: '',
    model: '',
    modelKey: '',
    lastSearch: null,
    site: null,
    config: null,                       // GET /api/chat 的原始配置
    prefs: { model: 'auto', effort: 'medium' },
    usageReq: 0,                        // 只认最后一次额度刷新
    maxRounds: 0,                       // meta.agent.maxRounds（后端最多检索几轮）
    quota: { date: '', count: 0 },
    chainSticky: false,                 // 用户手动展开过思考链 → 之后也不自动收
    engine: '',                         // 'local' = 本机网关（RM.aiLocal），'' = 后端
  };

  /* ---------------- 小工具 ---------------- */
  function $(id) { return document.getElementById(id); }
  function reduceMotion() {
    return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  }
  function iconEl(pathData) {
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('class', 'ico');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.6');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    const p = document.createElementNS(NS, 'path');
    p.setAttribute('d', pathData);
    svg.appendChild(p);
    return svg;
  }

  /* ---------------- 运行模式：demo / live ----------------
   * 优先级：RM.dataMode()（Lead 在 config.js 统一实现，返回 'demo' | 'remote'）
   *        → URL ?type=test
   * 都没有 → 返回 ''，交给探活逻辑（探活失败才进演示模式）。
   * GitHub Pages / 非 https 一定没有 Pages Functions，也算 demo 候选。 */
  function dataMode() {
    const RM = window.RM || {};
    if (typeof RM.dataMode === 'function') {
      try {
        const mode = String(RM.dataMode() || '').toLowerCase();
        if (mode === 'demo' || mode === 'test' || mode === 'mock') return 'demo';
        if (mode === 'remote' || mode === 'live' || mode === 'prod') return 'live';
      } catch (e) { /* 配置函数抛错：退回读 URL，不影响页面 */ }
    }
    let type = '';
    try { type = String(new URLSearchParams(location.search).get('type') || '').toLowerCase(); } catch (e) { type = ''; }
    if (type === 'test') return 'demo';
    return '';
  }

  /* ---------------- 深链：?q=问题&from=book（查书页的 AI 查询按钮） ----------------
   * 进页面后把 q 填进输入框并直接问一次，然后 history.replaceState 去掉 q/from，
   * 免得刷新重复提问。边界：
   *   - 访客额度用完 → 只填不提交（用户登录后自己点发送）；
   *   - 示例模式（?type=test）照样自动提问，走演示思考链；
   *   - 与 rm-ask-1 恢复的会话不冲突：恢复完再把 q 追加到末尾提问。 */
  function readDeepLink() {
    let raw = '';
    let from = '';
    try {
      const params = new URLSearchParams(location.search);
      raw = params.get('q') || '';
      from = params.get('from') || '';
    } catch (e) { return null; }
    if (!raw) return null;
    // 去控制字符、压空白、截断 120 字
    let text = String(raw)
      .replace(/[\u0000-\u001f\u007f]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 120);
    if (!text) return null;
    return { q: text, from: String(from).slice(0, 24) };
  }

  function stripDeepLink() {
    try {
      const url = new URL(location.href);
      if (!url.searchParams.has('q') && !url.searchParams.has('from')) return;
      url.searchParams.delete('q');
      url.searchParams.delete('from');
      history.replaceState(null, '', url.pathname + (url.search ? url.search : '') + (url.hash || ''));
    } catch (e) { /* file:// 或老内核：忽略 */ }
  }

  function applyDeepLink() {
    const link = readDeepLink();
    if (!link) return;
    if (link.from === 'book') {
      const hint = document.getElementById('askDeepHint');
      if (hint) {
        hint.textContent = '来自查书页 · 已经替你问了「' + link.q + '」，接着问也可以';
        hint.hidden = false;
      }
    }
    setInput(link.q);
    stripDeepLink();      // 先清 URL：即使下面被额度拦住，刷新也不会重复带 q
    if (quotaLocked()) {
      paintQuota();
      paintSend();
      try { el.input.focus({ preventScroll: true }); } catch (e) {}
      return;             // 额度用完：只填不发，等用户登录
    }
    ask(link.q);          // 走正常发送流程（计数 +1、思考链、演示模式同样生效）
  }

  /* ---------------- 访客额度（需求 7：不登录每天 5 次） ----------------
   * localStorage['rm-ask-quota'] = {date:'YYYY-MM-DD', count}
   * 每发起一次提问 +1（不是每段回答），跨天归零；登录用户不受限。
   * 与服务端 #askUsage（「今日导读额度剩余 N 次」）是两回事，文案要能区分。 */
  function localDay() {
    const d = new Date();
    const m = d.getMonth() + 1;
    const day = d.getDate();
    return d.getFullYear() + '-' + (m < 10 ? '0' + m : m) + '-' + (day < 10 ? '0' + day : day);
  }

  function readQuota() {
    const today = localDay();
    let count = 0;
    try {
      const raw = window.localStorage.getItem(QUOTA_KEY);
      if (raw) {
        const data = JSON.parse(raw);
        if (data && typeof data === 'object' && data.date === today) {
          const n = Number(data.count);
          if (Number.isFinite(n) && n > 0) count = Math.min(QUOTA_LIMIT, Math.round(n));
        }
      }
    } catch (e) { count = 0; }
    state.quota = { date: today, count: count };
    return state.quota;
  }

  function saveQuota() {
    try { window.localStorage.setItem(QUOTA_KEY, JSON.stringify(state.quota)); } catch (e) {}
  }

  function quotaLeft() {
    return Math.max(0, QUOTA_LIMIT - readQuota().count);
  }

  function isGuest() {
    const auth = window.RM && window.RM.auth;
    if (!auth) return true;
    try {
      // 先看有没有身份对象：demo 登录（RM.auth.demoLogin）只写 user，不改 token；
      // config.SOURCE 为 'auto' 时 isLoggedIn() 只认 token，单看它会漏判。
      if (typeof auth.user === 'function') {
        const u = auth.user();
        if (u && (u.name || u.role || u.id)) return false;
      }
      if (typeof auth.isLoggedIn === 'function') return !auth.isLoggedIn();
    } catch (e) { return true; }
    return true;
  }

  function quotaLocked() {
    return isGuest() && quotaLeft() <= 0;
  }

  function takeQuota() {          // 发起提问时 +1
    if (!isGuest()) return;
    readQuota();
    if (state.quota.count >= QUOTA_LIMIT) return;
    state.quota.count += 1;
    saveQuota();
    paintQuota();
  }

  function refundQuota() {        // 服务端 400（这句话没法接）时退回一次，不算提问
    if (!isGuest()) return;
    readQuota();
    if (state.quota.count <= 0) return;
    state.quota.count -= 1;
    saveQuota();
    paintQuota();
  }

  /* 访客额度行 + 输入条禁用状态。登录用户整行隐藏，输入条立即可用。 */
  function paintQuota() {
    if (!el.quota) return;
    const guest = isGuest();
    const left = guest ? quotaLeft() : QUOTA_LIMIT;
    const locked = guest && left <= 0;
    el.quota.hidden = !guest;
    document.body.classList.toggle('ask-quota-out', locked);
    /* 访客额度行会让贴底输入条高 ~22px：给 CSS（含 music.css 的悬浮球避让）一个钩子 */
    document.body.classList.toggle('ask-guest', guest);
    if (guest && el.quotaText) {
      el.quotaText.textContent = locked
        ? '今天的 ' + QUOTA_LIMIT + ' 次问书机会用完了 · 登录后可无限提问'
        : '你的问答次数：今天还剩 ' + left + ' / ' + QUOTA_LIMIT + ' 次 · 登录后不限';
    }
    if (el.quotaLogin) el.quotaLogin.hidden = !locked;
    el.quota.classList.toggle('is-locked', locked);
    paintComposerHeight();
    if (el.input) el.input.disabled = locked;
    if (el.send) el.send.setAttribute('aria-disabled', locked ? 'true' : 'false');
    paintSend();
  }

  /* 额度行显隐会改变输入条高度：给 music.css 的 --ask-composer-h 同步一次 */
  function paintComposerHeight() {
    if (!el.form) return;
    const h = Math.round(el.form.getBoundingClientRect().height);
    if (!h) return;
    document.documentElement.style.setProperty('--ask-composer-h', h + 'px');
    fitLogHeight(getComputedStyle(el.form).position === 'fixed', h);
  }

  /* 只把「登录状态」接到额度行：登录成功立刻解锁，不用刷新 */
  function watchAuth() {
    const auth = window.RM && window.RM.auth;
    if (auth && typeof auth.onChange === 'function') {
      auth.onChange(function () { paintQuota(); });
    }
    if (typeof document.addEventListener === 'function') {
      document.addEventListener('visibilitychange', function () {
        if (document.visibilityState === 'visible') paintQuota();  // 跨天重置
      });
    }
    paintQuota();
  }

  /* ---------------- 消息气泡 ---------------- */
  function roleClass(role) {
    if (role === 'assistant') return 'bot';
    if (role === 'user') return 'me';
    return 'sys';
  }
  function roleLabel(role) {
    if (role === 'assistant') return '导读员 · READING DESK';
    if (role === 'user') return '你';
    return '系统提示';
  }

  function addMessage(role, content) {
    const wrap = document.createElement('article');
    wrap.className = 'ask-msg ask-msg--' + roleClass(role);

    const who = document.createElement('p');
    who.className = 'ask-msg__who';
    who.textContent = roleLabel(role);

    const body = document.createElement('p');
    body.className = 'ask-msg__body';
    body.textContent = content || '';

    wrap.appendChild(who);
    wrap.appendChild(body);
    el.log.appendChild(wrap);

    const msg = {
      role: role,
      content: content || '',
      el: wrap,
      body: body,
      note: null,
      noteKind: '',
      failed: false,
      pending: false,
      removed: false,
      refs: [],
      suggest: [],
      trace: '',
      extras: null,
    };
    state.messages.push(msg);
    syncEmpty();
    scrollEnd();
    return msg;
  }

  function removeMessage(msg) {
    if (!msg) return;
    msg.removed = true;
    if (msg.el && msg.el.parentNode) msg.el.parentNode.removeChild(msg.el);
    const i = state.messages.indexOf(msg);
    if (i !== -1) state.messages.splice(i, 1);
    syncEmpty();
  }

  /* ---------------- 回答下方的「站内书目 / 继续追问 / 来源」 ---------------- */
  function extrasHost(msg) {
    if (!msg.extras) {
      msg.extras = document.createElement('div');
      msg.extras.className = 'ask-msg__extras';
      msg.el.appendChild(msg.extras);
    }
    return msg.extras;
  }

  function effortText() {
    var map = { low: '低', medium: '中', high: '高' };
    return map[state.prefs.effort] || '中';
  }

  function traceText() {
    if (state.demo) return '演示模式 · 站内书目匹配';
    var bits = [];
    if (state.model) bits.push(state.model);
    if (state.engine === 'local') bits.push('本机网关');
    bits.push('思考强度 ' + effortText());
    if (state.lastSearch && state.lastSearch.hits > 0) {
      bits.push('查了 ' + state.lastSearch.hits + ' 条资料');
    }
    return bits.join(' · ');
  }

  function refHref(book) {
    if (book.postId) return 'post.html?id=' + encodeURIComponent(book.postId);
    return 'explore.html?q=' + encodeURIComponent(book.name || '');
  }

  function refMeta(book) {
    var bits = [];
    if (book.author) bits.push(book.author);
    if (book.category) bits.push(book.category);
    if (book.n) bits.push('站内 ' + book.n + ' 篇');
    if (book.likes) bits.push(book.likes + ' 赞');
    return bits.join(' · ');
  }

  /* 只渲染服务端给的 refs / suggest；文字一律 textContent，不拼 innerHTML */
  function renderExtras(msg, data) {
    if (!msg || msg.removed) return;
    var refs = Array.isArray(data.refs) ? data.refs.filter(function (b) {
      return b && typeof b === 'object' && typeof b.name === 'string' && b.name;
    }).slice(0, 3) : [];
    var suggest = Array.isArray(data.suggest) ? data.suggest.filter(function (q) {
      return typeof q === 'string' && q.trim();
    }).slice(0, 3) : [];
    var trace = typeof data.trace === 'string' ? data.trace : '';

    msg.refs = refs;
    msg.suggest = suggest;
    msg.trace = trace;

    if (!refs.length && !suggest.length && !trace) {
      if (msg.extras) { msg.extras.textContent = ''; msg.extras.hidden = true; }
      return;
    }
    var host = extrasHost(msg);
    host.hidden = false;
    host.textContent = '';

    if (refs.length) {
      var list = document.createElement('div');
      list.className = 'ask-refs';
      list.setAttribute('aria-label', '站内相关书目');
      refs.forEach(function (book) {
        var a = document.createElement('a');
        a.className = 'ask-ref';
        a.href = refHref(book);
        var name = document.createElement('span');
        name.className = 'ask-ref__name';
        name.textContent = '《' + book.name + '》';
        var meta = document.createElement('span');
        meta.className = 'ask-ref__meta';
        meta.textContent = refMeta(book);
        var go = document.createElement('span');
        go.className = 'ask-ref__go';
        go.setAttribute('aria-hidden', 'true');
        go.textContent = '→';
        a.appendChild(name);
        a.appendChild(meta);
        a.appendChild(go);
        list.appendChild(a);
      });
      host.appendChild(list);
    }

    if (suggest.length) {
      var follow = document.createElement('div');
      follow.className = 'ask-follow';
      follow.setAttribute('aria-label', '继续追问');
      var label = document.createElement('span');
      label.className = 'ask-follow__label';
      label.textContent = '接着问';
      follow.appendChild(label);
      suggest.forEach(function (q) {
        var btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'ask-follow__chip';
        btn.textContent = q;
        btn.addEventListener('click', function () {
          if (!state.busy && state.cooldown <= 0) ask(q);
        });
        follow.appendChild(btn);
      });
      host.appendChild(follow);
    }

    if (trace) {
      var note = document.createElement('p');
      note.className = 'ask-msg__trace';
      note.textContent = trace;
      host.appendChild(note);
    }
    scrollEnd();
  }

  function clearExtras(msg) {
    if (!msg) return;
    msg.refs = [];
    msg.suggest = [];
    msg.trace = '';
    if (msg.extras) { msg.extras.textContent = ''; msg.extras.hidden = true; }
  }

  /* 回答下方的小字：排队、正在查资料、已停止、模型名。
     kind='status' 表示临时状态，正文一到就收掉。 */
  function setNote(msg, text, kind) {
    if (!msg || msg.removed) return;
    // 新后端（有思考链）的临时状态写在卡片摘要行，不再多一行小字
    if (kind === 'status' && msg.chain && !msg.chain.finished) {
      msg.chain.sum.textContent = String(text || '');
      return;
    }
    if (!msg.note) {
      msg.note = document.createElement('p');
      msg.note.className = 'ask-note';
      msg.el.appendChild(msg.note);
    }
    msg.note.textContent = text;
    msg.noteKind = kind || '';
  }

  function clearNote(msg, kind) {
    if (!msg || msg.removed) return;
    if (kind === 'status' && msg.chain && !msg.chain.finished) chainPaintRun(msg);
    if (!msg.note) return;
    if (kind && msg.noteKind !== kind) return;
    if (msg.note.parentNode) msg.note.parentNode.removeChild(msg.note);
    msg.note = null;
    msg.noteKind = '';
  }

  /* ==========================================================================
   * 思考链：think / decide / search 事件 → 回答上方一张可折叠纸卡
   *
   * DOM（全部 createElement，文字只用 textContent）：
   *   .ask-chain[data-state=run|done][data-reason=done|stop|error]
   *     button.ask-chain__head[aria-expanded]
   *       .ask-chain__led         脉冲点（运行中）
   *       .ask-chain__kicker      思考过程
   *       .ask-chain__sum         一行摘要：“正在读题…”→“查了 1 轮资料 · 用时 3.2 秒”
   *       .ask-chain__caret
   *     ol.ask-chain__list
   *       li.ask-chain__row[data-kind][data-status=run|done|fail]
   *         .ask-chain__node      时间轴上的墨点
   *         .ask-chain__body
   *           .ask-chain__label   读懂问题 / 决定查资料 / 检索「关键词」…
   *           .ask-chain__detail  reason 之类的一句话
   *           .ask-chain__query   检索词（只在这一行显示）
   *           ul.ask-chain__hits  资料标题 + 域名（小字、不是链接）
   *         .ask-chain__ms         0.8s
   *
   * 规则：
   *   - 后端没有 think/decide/search（v2/v3）时不建这张卡，状态仍走 .ask-note；
   *   - 正文一开始（第一个 delta）就自动折叠，用户手动展开过（chain.manual）就不收；
   *   - done / error / 手动停止 → finishChain()，所有 run 节点收尾，绝不留转圈的点；
   *   - 会话恢复时（sessionStorage）用同样 DOM 画出来，但默认折叠。
   * ====================================================================== */
  const CHAIN_KICKER = '思考过程';

  function num(v) {
    const n = Number(v);
    return Number.isFinite(n) ? n : 0;
  }

  function fmtSec(ms) {
    const n = Number(ms);
    if (!Number.isFinite(n) || n < 0) return '';
    return (n / 1000).toFixed(1) + 's';
  }

  function fmtElapsedMs(ms) {
    const n = Math.max(0, Math.round(Number(ms) || 0));
    return (n / 1000).toFixed(1) + ' 秒';
  }

  function chainEnsure(msg) {
    if (!msg || msg.removed) return null;
    if (msg.chain) return msg.chain;

    const card = document.createElement('div');
    card.className = 'ask-chain';
    card.setAttribute('data-state', 'run');
    card.setAttribute('role', 'group');
    card.setAttribute('aria-label', CHAIN_KICKER);

    const head = document.createElement('button');
    head.type = 'button';
    head.className = 'ask-chain__head';
    head.setAttribute('aria-expanded', 'true');

    const led = document.createElement('span');
    led.className = 'ask-chain__led';
    led.setAttribute('aria-hidden', 'true');

    const kicker = document.createElement('span');
    kicker.className = 'ask-chain__kicker';
    kicker.textContent = CHAIN_KICKER;

    const sum = document.createElement('span');
    sum.className = 'ask-chain__sum';
    sum.textContent = '正在读题…';

    const caret = document.createElement('span');
    caret.className = 'ask-chain__caret';
    caret.setAttribute('aria-hidden', 'true');

    head.appendChild(led);
    head.appendChild(kicker);
    head.appendChild(sum);
    head.appendChild(caret);

    const list = document.createElement('ol');
    list.className = 'ask-chain__list';

    card.appendChild(head);
    card.appendChild(list);

    const chain = {
      card: card,
      head: head,
      sum: sum,
      list: list,
      nodes: Object.create(null),
      order: [],
      steps: [],
      startedAt: Date.now(),
      finished: false,
      state: 'run',
      reason: '',
      manual: false,
      answerNode: null,
    };
    msg.chain = chain;

    if (msg.body && msg.body.parentNode === msg.el) msg.el.insertBefore(card, msg.body);
    else msg.el.appendChild(card);

    head.addEventListener('click', function () {
      const open = !card.classList.contains('is-open');
      chain.manual = true;
      state.chainSticky = open;      // 手动展开过 → 之后的新回答也不再自动收
      chainSetOpen(msg, open);
    });

    chainSetOpen(msg, true);
    return chain;
  }

  function chainSetOpen(msg, open) {
    const chain = msg && msg.chain;
    if (!chain) return;
    chain.card.classList.toggle('is-open', !!open);
    chain.head.setAttribute('aria-expanded', open ? 'true' : 'false');
  }

  function chainPaintRun(msg) {
    const chain = msg && msg.chain;
    if (!chain || chain.finished) return;
    if (chain.sum.textContent.indexOf('正在写回答') === 0) return;
    const n = chain.order.length;
    chain.sum.textContent = n > 1 ? '正在思考… 第 ' + n + ' 步' : '正在读题…';
  }

  /* 一个节点：第一次出现时建 DOM，之后同 key 的事件只更新状态/文案 */
  function chainNode(msg, key, opts) {
    const chain = chainEnsure(msg);
    if (!chain) return null;
    const o = opts || {};
    let node = chain.nodes[key];

    if (!node) {
      const row = document.createElement('li');
      row.className = 'ask-chain__row';
      row.setAttribute('data-kind', o.kind || 'think');
      row.setAttribute('data-status', o.status || 'run');

      const dot = document.createElement('span');
      dot.className = 'ask-chain__node';
      dot.setAttribute('aria-hidden', 'true');

      const body = document.createElement('div');
      body.className = 'ask-chain__body';

      const label = document.createElement('span');
      label.className = 'ask-chain__label';
      label.textContent = o.label || '';

      const detail = document.createElement('span');
      detail.className = 'ask-chain__detail';
      detail.hidden = !o.detail;
      if (o.detail) detail.textContent = o.detail;

      const query = document.createElement('span');
      query.className = 'ask-chain__query';
      // 检索节点的 label 里已经写了「关键词」，这里就不再重复一行
      const echo = o.query && o.echoQuery !== false;
      query.hidden = !echo;
      if (echo) query.textContent = '「' + o.query + '」';

      const ms = document.createElement('span');
      ms.className = 'ask-chain__ms';
      ms.hidden = true;

      body.appendChild(label);
      body.appendChild(detail);
      body.appendChild(query);
      row.appendChild(dot);
      row.appendChild(body);
      row.appendChild(ms);
      chain.list.appendChild(row);

      node = {
        row: row,
        body: body,
        label: label,
        detail: detail,
        query: query,
        ms: ms,
        results: null,
        status: o.status || 'run',
        step: {
          kind: o.kind || 'think',
          label: o.label || '',
          detail: o.detail || '',
          query: o.query || '',
          ms: 0,
          results: [],
        },
      };
      chain.nodes[key] = node;
      chain.order.push(key);
      chain.steps.push(node.step);
      if (chain.steps.length > CHAIN_MAX_STEPS) {
        chain.steps.shift();
      }
    }

    if (typeof o.label === 'string' && o.label) {
      node.label.textContent = o.label;
      node.step.label = o.label;
    }
    if (typeof o.detail === 'string' && o.detail) {
      node.detail.textContent = o.detail;
      node.detail.hidden = false;
      node.step.detail = o.detail;
    }
    if (typeof o.query === 'string' && o.query) {
      node.step.query = o.query;
      if (o.echoQuery !== false) {
        node.query.textContent = '「' + o.query + '」';
        node.query.hidden = false;
      }
    }
    if (o.status) {
      node.status = o.status;
      node.row.setAttribute('data-status', o.status);
    }
    return node;
  }

  function chainNodeMs(msg, key, ms) {
    const chain = msg && msg.chain;
    const node = chain && chain.nodes[key];
    if (!node) return;
    const n = num(ms);
    if (!n) return;
    node.ms.hidden = false;
    node.ms.textContent = fmtSec(n);
    node.step.ms = n;
  }

  /* 检索结果：3–6 条，标题 + 域名（域名用小字外显，不做成链接） */
  function chainResults(msg, key, results) {
    const chain = msg && msg.chain;
    const node = chain && chain.nodes[key];
    if (!node || !Array.isArray(results)) return;
    const list = results.filter(function (r) {
      return r && typeof r === 'object' && (typeof r.title === 'string' || typeof r.name === 'string');
    }).slice(0, 6);
    if (!list.length) return;
    if (!node.results) {
      node.results = document.createElement('ul');
      node.results.className = 'ask-chain__hits';
      node.results.setAttribute('aria-label', '查到的资料');
      node.body.appendChild(node.results);
    }
    node.results.textContent = '';
    const kept = [];
    list.forEach(function (r) {
      const item = document.createElement('li');
      item.className = 'ask-chain__hit';

      const title = document.createElement('span');
      title.className = 'ask-chain__hit-title';
      title.textContent = String(r.title || r.name || '资料').slice(0, 90);
      item.appendChild(title);

      if (r.domain) {
        const domain = document.createElement('span');
        domain.className = 'ask-chain__hit-domain';
        domain.textContent = String(r.domain).slice(0, 48);
        item.appendChild(domain);
      }
      if (r.summary) {
        const summary = document.createElement('span');
        summary.className = 'ask-chain__hit-sum';
        summary.textContent = String(r.summary).slice(0, 120);
        item.appendChild(summary);
      }
      node.results.appendChild(item);
      kept.push({
        title: String(r.title || r.name || '').slice(0, 90),
        domain: String(r.domain || '').slice(0, 48),
        summary: String(r.summary || '').slice(0, 120),
      });
    });
    node.step.results = kept;
  }

  /* ---- 事件 → 节点 ---- */
  function chainThink(msg, ev) {
    const id = typeof ev.id === 'string' && ev.id ? ev.id : '';
    const done = ev.status === 'done';
    const label = typeof ev.label === 'string' ? ev.label : '';
    let key = id;
    if (!key) {
      const chain = msg && msg.chain;
      key = label ? ('think:' + num(ev.round) + ':' + label) : ('think:' + (chain ? chain.order.length : 0));
    }
    const chain = msg && msg.chain;
    if (done && chain && chain.nodes[key] && !label && !ev.detail) {
      // 只有 id + status:'done' 的收尾事件：沿用已存在的节点，不新建
      chain.nodes[key].row.setAttribute('data-status', 'done');
      chain.nodes[key].status = 'done';
      if (ev.ms != null) chainNodeMs(msg, key, ev.ms);
      return;
    }
    if (!label && !(chain && chain.nodes[key])) return;   // 没有文案也没有旧节点：忽略
    chainNode(msg, key, {
      kind: 'think',
      label: label,
      detail: typeof ev.detail === 'string' ? ev.detail : '',
      status: done ? 'done' : 'run',
    });
    if (done && ev.ms != null) chainNodeMs(msg, key, ev.ms);
    chainPaintRun(msg);
  }

  function chainDecide(msg, ev) {
    const round = num(ev.round) || 1;
    const search = ev.search === true;
    const query = typeof ev.query === 'string' ? ev.query : '';
    const reason = typeof ev.reason === 'string' ? ev.reason : '';
    chainNode(msg, 'decide:' + round, {
      kind: 'decide',
      label: search ? '决定查资料' : '决定不查资料',
      detail: reason,
      query: search ? query : '',
      status: 'done',
    });
    chainPaintRun(msg);
  }

  function chainSearch(msg, ev) {
    const round = num(ev.round) || 1;
    const query = typeof ev.query === 'string' ? ev.query : '';
    const backend = typeof ev.backend === 'string' ? ev.backend : '';
    const done = ev.status === 'done';
    const count = num(ev.count);
    const key = 'search:' + round + (query ? ':' + query.slice(0, 24) : '');
    const bits = [];
    if (backend) bits.push(backend);
    if (done && count > 0) bits.push(count + ' 条资料');
    chainNode(msg, key, {
      kind: 'search',
      label: query ? '检索「' + query + '」' : '检索资料',
      detail: bits.join(' · '),
      query: query,
      echoQuery: false,        // label 里已经有「关键词」，别再单独占一行
      status: done ? 'done' : 'run',
    });
    if (Array.isArray(ev.results)) chainResults(msg, key, ev.results);
    if (done && ev.ms != null) chainNodeMs(msg, key, ev.ms);
    chainPaintRun(msg);
  }

  /* 正文第一个字：补一个「开始回答」节点、自动折叠（用户手动展开过就不收） */
  function chainAnswering(msg) {
    const chain = msg && msg.chain;
    if (!chain || chain.finished) return;
    if (!chain.answerNode) {
      let found = null;
      chain.order.some(function (k) {
        const n = chain.nodes[k];
        if (n && n.label.textContent.indexOf('回答') !== -1) { found = n; return true; }
        return false;
      });
      if (!found) {
        chainNode(msg, 'answer', { kind: 'answer', label: '开始回答', status: 'run' });
        found = chain.nodes.answer;
      }
      chain.answerNode = found;
    }
    chain.sum.textContent = '正在写回答…';
    if (!chain.manual && !state.chainSticky) {
      chain.head.setAttribute('aria-expanded', 'false');
      chainSetOpen(msg, false);
    }
  }

  function chainSummaryText(chain, reason) {
    const sec = fmtElapsedMs(chain.finishedMs);
    let head;
    if (reason === 'stop') head = '已停止';
    else if (reason === 'error') head = '中途停下来了';
    else {
      let rounds = 0;
      chain.order.forEach(function (k) {
        const n = chain.nodes[k];
        if (n && n.step.kind === 'search') rounds += 1;
      });
      head = rounds > 0 ? '查了 ' + rounds + ' 轮资料' : '没查资料';
    }
    return head + ' · 用时 ' + sec;
  }

  /* done / error / 手动停止 / 重置：一律收尾，不留永远转圈的节点 */
  function finishChain(msg, reason, extra) {
    const chain = msg && msg.chain;
    if (!chain || chain.finished) return;
    chain.finished = true;
    chain.reason = reason || 'done';
    chain.state = chain.reason === 'done' ? 'done' : chain.reason;
    chain.finishedMs = Math.max(0, Date.now() - chain.startedAt);
    const toolRounds = extra && extra.toolRounds != null ? num(extra.toolRounds) : null;
    const fail = chain.reason === 'error';
    chain.order.forEach(function (k) {
      const n = chain.nodes[k];
      if (!n || n.status !== 'run') return;
      n.status = fail ? 'fail' : 'done';
      n.row.setAttribute('data-status', n.status);
    });
    if (toolRounds != null && toolRounds > 0) {
      // 摘要行优先用 done.toolRounds（后端事实），没有就数检索节点
      chain.sum.textContent = (fail || chain.reason === 'stop'
        ? (fail ? '中途停下来了' : '已停止')
        : '查了 ' + toolRounds + ' 轮资料') + ' · 用时 ' + fmtElapsedMs(chain.finishedMs);
    } else {
      chain.sum.textContent = chainSummaryText(chain, chain.reason);
    }
    chain.card.setAttribute('data-state', 'done');
    chain.card.setAttribute('data-reason', chain.reason);
    if (!chain.manual && !state.chainSticky) chainSetOpen(msg, false);
    msg.steps = chain.steps.slice();
    msg.chainSummary = chain.sum.textContent;
  }

  /* 会话恢复：按存下来的 step 画同一张卡，但默认折叠 */
  function restoreChain(msg, data) {
    if (!msg || !data || !Array.isArray(data.steps) || !data.steps.length) return;
    const chain = chainEnsure(msg);
    if (!chain) return;
    data.steps.slice(0, CHAIN_MAX_STEPS).forEach(function (s) {
      if (!s || typeof s !== 'object') return;
      const key = 'restored:' + chain.order.length;
      chainNode(msg, key, {
        kind: typeof s.kind === 'string' ? s.kind : 'think',
        label: typeof s.label === 'string' ? s.label : '',
        detail: typeof s.detail === 'string' ? s.detail : '',
        query: typeof s.query === 'string' ? s.query : '',
        status: 'done',
      });
      if (num(s.ms)) chainNodeMs(msg, key, s.ms);
      if (Array.isArray(s.results) && s.results.length) chainResults(msg, key, s.results);
    });
    chain.finished = true;
    chain.state = 'done';
    chain.reason = 'done';
    chain.finishedMs = 0;
    chain.card.setAttribute('data-state', 'done');
    chain.card.setAttribute('data-reason', 'cached');
    chain.sum.textContent = typeof data.summary === 'string' && data.summary
      ? data.summary
      : chainSummaryText(chain, 'done');
    chain.manual = false;
    chainSetOpen(msg, false);
    msg.steps = chain.steps.slice();
    msg.chainSummary = chain.sum.textContent;
  }

  function addRetry(msg) {
    if (!msg || msg.removed || msg.retryEl) return;
    msg.failed = true;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'ask-retry';
    btn.appendChild(iconEl('M20 12a8 8 0 1 1-2.3-5.6M20 4v5h-5'));
    const span = document.createElement('span');
    span.textContent = '再问一次';
    btn.appendChild(span);
    btn.addEventListener('click', retry);
    msg.retryEl = btn;
    msg.el.appendChild(btn);
  }

  function appendDelta(msg, text) {
    if (!msg || msg.removed || !text) return;
    if (!msg.content) chainAnswering(msg);       // 正文开始：思考链自动折叠
    if (msg.noteKind === 'status') clearNote(msg, 'status');
    msg.content += text;
    msg.body.textContent = msg.content;
    scrollEnd();
  }

  /* 消息区滚动跟随到底部 */
  function scrollEnd() {
    if (!el.log) return;
    el.log.scrollTop = el.log.scrollHeight;
  }

  function syncEmpty() {
    const hasChat = state.messages.some(function (m) {
      return (m.role === 'user' || m.role === 'assistant') && (m.content || !m.removed);
    });
    el.empty.hidden = hasChat;
    el.log.hidden = !hasChat;
    document.body.classList.toggle('ask-has-chat', hasChat);
    // 对话区从 hidden 变可见 / 变高，重新量一次高度上限
    window.setTimeout(function () {
      if (el.form) fitLogHeight(getComputedStyle(el.form).position === 'fixed',
        Math.round(el.form.getBoundingClientRect().height));
    }, 0);
  }

  /* 贴底输入条的实时高度写进 --ask-composer-h：
   * 访客额度行 / 输入框长到 3 行 / 登录后收起，高度都会变，
   * css/music.css 的悬浮球用 bottom: calc(var(--ask-composer-h, 179px) + 8px) 跟着让位，
   * 就不用按 280/320/460 三档硬编码（那三档已经对不上了）。 */
  function trackComposerHeight() {
    const form = el.form;
    if (!form) return;
    const root = document.documentElement;
    const paint = function () {
      const h = Math.round(form.getBoundingClientRect().height);
      if (!h) return;
      root.style.setProperty('--ask-composer-h', h + 'px');
      const fixed = getComputedStyle(form).position === 'fixed';
      document.body.classList.toggle('ask-composer-fixed', fixed);
      fitLogHeight(fixed, h);
    };
    if (typeof ResizeObserver === 'function') {
      try {
        const ro = new ResizeObserver(paint);
        ro.observe(form);
      } catch (e) { /* 老内核：退回下面的一次性测量 */ }
    }
    paint();
    window.addEventListener('resize', paint, { passive: true });
    window.addEventListener('orientationchange', paint, { passive: true });
    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(paint).catch(function () {});
    }
    window.setTimeout(paint, 260);
  }

  /* 对话区高度上限（--ask-log-max）：
   * 输入条 fixed 时它占掉 vh 底部一段，而对话区在文档流里的位置是固定的
   * （ask.js 会把卡片顶滚到顶栏下面 62px），所以能给的最高值可以直接量出来，
   * 不必用「100svh - 常数」这种在 280px 小屏会算错的经验公式。
   * 量法：log 相对 card 的偏移不变 → 可用高度 = vh - 输入条高 - 62 - 偏移 - 余量 */
  function fitLogHeight(fixed, formH) {
    const log = el.log;
    if (!log) return;
    const root = document.documentElement;
    if (!fixed || !window.matchMedia || !window.matchMedia('(max-width: 820px)').matches) {
      root.style.removeProperty('--ask-log-max');
      return;
    }
    const card = log.closest('.ask-card');
    if (!card) return;
    const offset = log.getBoundingClientRect().top - card.getBoundingClientRect().top;
    if (!(offset > 0)) return;   // 对话区还没显示（空状态）→ 不下结论
    const avail = Math.round(window.innerHeight - formH - 62 - offset - 12);
    if (avail > 60) root.style.setProperty('--ask-log-max', avail + 'px');
  }

  /* 手机上一开始对话就把对话窗滚到顶栏下面：输入条贴底时不至于挡住回答 */
  function revealStage() {
    if (!window.matchMedia || !window.matchMedia('(max-width: 820px)').matches) return;
    const card = document.querySelector('.ask-card');
    if (!card) return;
    const y = window.pageYOffset || window.scrollY || 0;
    const top = card.getBoundingClientRect().top + y - 62;
    if (y >= top - 8) return;
    try {
      window.scrollTo({ top: top, behavior: reduceMotion() ? 'auto' : 'smooth' });
    } catch (e) {
      window.scrollTo(0, top);
    }
  }

  /* ---------------- 输入区 ---------------- */
  function autosize() {
    const t = el.input;
    t.style.height = 'auto';
    const cs = window.getComputedStyle(t);
    const lh = parseFloat(cs.lineHeight) || 26;
    const pad = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0);
    const max = lh * MAX_LINES + pad + 2;
    const h = Math.min(t.scrollHeight + 2, max);
    t.style.height = h + 'px';
    t.style.overflowY = t.scrollHeight + 2 > max + 1 ? 'auto' : 'hidden';
  }

  function paintCount() {
    const n = el.input.value.length;
    el.count.textContent = n + '/' + INPUT_MAX;
    el.count.classList.toggle('is-near', n >= INPUT_MAX - 20);
  }

  function setInput(text) {
    el.input.value = text || '';
    autosize();
    paintCount();
  }

  function paintSend() {
    const btn = el.send;
    const cooling = state.cooldown > 0;
    // 本地访客额度用完 → 发送键禁用（不清空草稿，也不弹错）
    const locked = quotaLocked();
    btn.disabled = cooling || locked;
    btn.classList.toggle('is-stop', state.busy && !cooling);
    btn.classList.toggle('is-locked', locked && !state.busy);
    if (locked) {
      btn.textContent = '发送';
      btn.setAttribute('aria-label', '今天的机会用完了，登录后可以继续提问');
    } else if (cooling) {
      btn.textContent = '稍后 ' + state.cooldown + 's';
      btn.setAttribute('aria-label', '冷却中，' + state.cooldown + ' 秒后可以再问');
    } else if (state.busy) {
      btn.textContent = '停止';
      btn.setAttribute('aria-label', '停止生成');
    } else {
      btn.textContent = '发送';
      btn.setAttribute('aria-label', '发送问题');
    }
    const suggestions = el.suggests ? el.suggests.querySelectorAll('[data-q]') : [];
    Array.prototype.forEach.call(suggestions, function (b) { b.disabled = state.busy || locked; });
  }

  function startCooldown(seconds) {
    let sec = Math.round(Number(seconds) || 0);
    if (!sec) return;
    sec = Math.max(1, Math.min(120, sec));
    state.cooldown = sec;
    if (state.cooldownTimer) window.clearInterval(state.cooldownTimer);
    paintSend();
    state.cooldownTimer = window.setInterval(function () {
      state.cooldown = Math.max(0, state.cooldown - 1);
      if (!state.cooldown) {
        window.clearInterval(state.cooldownTimer);
        state.cooldownTimer = null;
      }
      paintSend();
    }, 1000);
  }

  /* ---------------- 本机会话 ---------------- */
  function persist() {
    const list = state.messages
      .filter(function (m) {
        return (m.role === 'user' || m.role === 'assistant') && m.content && !m.pending;
      })
      .slice(-STORE_MAX)
      .map(function (m) {
        const item = { role: m.role, content: m.content };
        if (m.role === 'assistant') {
          if (m.refs && m.refs.length) item.refs = m.refs.slice(0, 3);
          if (m.suggest && m.suggest.length) item.suggest = m.suggest.slice(0, 3);
          if (m.trace) item.trace = m.trace;
          // 思考链也要能恢复（折叠态）：只存节点数据，不存 DOM
          if (m.steps && m.steps.length) {
            item.steps = m.steps.slice(-CHAIN_MAX_STEPS).map(function (s) {
              const one = {
                kind: String(s.kind || 'think'),
                label: String(s.label || '').slice(0, 80),
                detail: String(s.detail || '').slice(0, 240),
                query: String(s.query || '').slice(0, 80),
                ms: num(s.ms),
                results: Array.isArray(s.results)
                  ? s.results.slice(0, 6).map(function (r) {
                    return {
                      title: String(r.title || '').slice(0, 90),
                      domain: String(r.domain || '').slice(0, 48),
                      summary: String(r.summary || '').slice(0, 120),
                    };
                  })
                  : [],
              };
              return one;
            });
            if (m.chainSummary) item.chainSummary = String(m.chainSummary).slice(0, 120);
          }
        }
        return item;
      });
    try {
      if (list.length) window.sessionStorage.setItem(STORE_KEY, JSON.stringify(list));
      else window.sessionStorage.removeItem(STORE_KEY);
    } catch (e) { /* 隐私模式 / 满盘：不影响对话 */ }
  }

  function clearStore() {
    try { window.sessionStorage.removeItem(STORE_KEY); } catch (e) {}
  }

  function restore() {
    let raw = null;
    try { raw = window.sessionStorage.getItem(STORE_KEY); } catch (e) { return; }
    if (!raw) return;
    let list = null;
    try { list = JSON.parse(raw); } catch (e) { return; }
    if (!Array.isArray(list)) return;
    list.slice(-STORE_MAX).forEach(function (item) {
      if (!item || typeof item !== 'object') return;
      const role = item.role === 'user' ? 'user' : item.role === 'assistant' ? 'assistant' : null;
      const content = typeof item.content === 'string' ? item.content : '';
      if (!role || !content) return;
      const msg = addMessage(role, content.slice(0, 4000));
      msg.pending = false;
      if (role === 'assistant' && (Array.isArray(item.refs) || Array.isArray(item.suggest) || item.trace)) {
        renderExtras(msg, {
          refs: item.refs,
          suggest: item.suggest,
          trace: typeof item.trace === 'string' ? item.trace : '',
        });
      }
      // 恢复思考链：画出来就是折叠态（需求：会话恢复也要看得见思考过程）
      if (role === 'assistant' && Array.isArray(item.steps) && item.steps.length) {
        restoreChain(msg, { steps: item.steps, summary: typeof item.chainSummary === 'string' ? item.chainSummary : '' });
      }
    });
    syncEmpty();
    scrollEnd();
  }

  /* ---------------- 请求上下文 ---------------- */
  function contextMessages() {
    const list = state.messages.filter(function (m) {
      return (m.role === 'user' || m.role === 'assistant') && m.content && !m.pending && !m.removed;
    });
    return list.slice(-CONTEXT_MAX).map(function (m) {
      return { role: m.role === 'assistant' ? 'assistant' : 'user', content: m.content };
    });
  }

  function lastUserMessage() {
    for (let i = state.messages.length - 1; i >= 0; i--) {
      const m = state.messages[i];
      if (m.role === 'user' && m.content) return m;
    }
    return null;
  }

  /* ---------------- 演示模式：本地书目匹配 ---------------- */
  function normalizeText(v) {
    return String(v == null ? '' : v).toLowerCase().replace(/[《》〈〉\s\u3000「」『』“”"'、，。！？!?：:·]/g, '');
  }

  async function loadFeed() {
    if (state.feed) return state.feed;
    const res = await fetch(FEED_URL, { headers: { accept: 'application/json' }, cache: 'no-store' });
    if (!res.ok) throw new Error('feed ' + res.status);
    const data = await res.json();
    state.feed = data;
    return data;
  }

  function bookOf(post) {
    return post && post.book && post.book[0] ? post.book[0] : null;
  }

  async function demoAnswer(question) {
    let feed = null;
    try {
      feed = await loadFeed();
    } catch (e) {
      return '站内书目暂时读不到（演示数据没有加载成功），刷新一下再试试。';
    }
    const posts = (feed && feed.posts ? feed.posts : []).filter(function (p) { return bookOf(p); });
    if (!posts.length) return '站内书目还是空的，等第一批行星入轨之后再来问吧。';

    const nq = normalizeText(question);
    let hit = '';
    posts.forEach(function (p) {
      const name = bookOf(p).name || '';
      if (!hit && name && nq.indexOf(normalizeText(name)) !== -1) hit = name;
    });

    if (hit) {
      const same = posts.filter(function (p) { return bookOf(p).name === hit; });
      const best = same.slice().sort(function (a, b) { return (b.likeCount || 0) - (a.likeCount || 0); })[0];
      const book = bookOf(best);
      const author = book.author || '佚名';
      const category = (best.category || []).join(' / ') || '未分类';
      const preview = String(best.preview || '').slice(0, 60);
      let text = '《' + hit + '》 · ' + author + ' ｜ ' + category + ' ｜ 站内 ' + same.length + ' 篇书评';
      if (preview) text += '\n\n' + preview;
      return text;
    }

    const top = posts.slice().sort(function (a, b) {
      return (b.likeCount || 0) - (a.likeCount || 0);
    }).slice(0, 3);
    let out = '没有直接对上书名。先给你三本站里被点亮最多的：\n';
    top.forEach(function (p, i) {
      const book = bookOf(p);
      const category = (p.category || []).join('/') || '未分类';
      out += (i + 1) + '. 《' + (book.name || '') + '》 · ' + (book.author || '佚名') +
        ' ｜ ' + category + ' ｜ ' + (p.likeCount || 0) + ' 次共鸣\n';
    });
    return out;
  }

  /* 演示模式也逐字打出来，保留「停止生成」的手感 */
  function demoStream(fullText, msg, ctrl) {
    chainAnswering(msg);   // 正文开始：思考链自动折叠
    if (reduceMotion()) {
      msg.content = fullText;
      msg.body.textContent = fullText;
      scrollEnd();
      return Promise.resolve('done');
    }
    return new Promise(function (resolve) {
      let i = 0;
      let timer = null;
      let settled = false;
      function done(result) {
        if (settled) return;
        settled = true;
        if (timer) window.clearTimeout(timer);
        ctrl.signal.removeEventListener('abort', onAbort);
        resolve(result);
      }
      function onAbort() { done('abort'); }
      ctrl.signal.addEventListener('abort', onAbort);
      function step() {
        if (ctrl.signal.aborted) { done('abort'); return; }
        i = Math.min(fullText.length, i + DEMO_CHUNK);
        msg.content = fullText.slice(0, i);
        msg.body.textContent = msg.content;
        scrollEnd();
        if (i >= fullText.length) { done('done'); return; }
        timer = window.setTimeout(step, DEMO_TICK);
      }
      step();
    });
  }

  async function demoExtras(answer) {
    let feed = null;
    try { feed = await loadFeed(); } catch (e) { feed = null; }
    const posts = (feed && feed.posts ? feed.posts : []).filter(function (p) { return bookOf(p); });
    const found = [];
    posts.forEach(function (p) {
      const book = bookOf(p);
      if (!book || !book.name) return;
      const at = answer.indexOf(book.name);
      if (at === -1) return;
      if (found.some(function (b) { return b.name === book.name; })) return;
      found.push({
        at: at,
        name: book.name,
        author: book.author || '',
        category: (p.category || [])[0] || '',
        n: 1,
        likes: p.likeCount || 0,
        postId: p.id,
      });
    });
    found.sort(function (a, b) { return a.at - b.at; });
    const top = found.slice(0, 3);
    let suggest;
    if (top.length) {
      const name = top[0].name;
      suggest = [
        '《' + name + '》适合谁读？',
        '站里关于《' + name + '》的书评都在说什么？',
        '再推荐一本和《' + name + '》气质相近的',
      ];
    } else {
      suggest = ['站里最受欢迎的是哪几本书？', '推荐一本 200 页以内的小说', '书评怎么写才不像流水账？'];
    }
    return { refs: top, suggest: suggest, trace: '演示模式 · 站内书目匹配' };
  }

  /* ---------------- 演示模式：本地思考链（不联网，事件字段与后端同构） ---------------- */
  function nap(ms, ctrl) {
    if (!ms || reduceMotion()) return Promise.resolve();
    return new Promise(function (resolve) {
      if (!ctrl || ctrl.signal.aborted) { resolve(); return; }
      let settled = false;
      const timer = window.setTimeout(function () {
        if (settled) return;
        settled = true;
        ctrl.signal.removeEventListener('abort', onAbort);
        resolve();
      }, ms);
      function onAbort() {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        resolve();
      }
      ctrl.signal.addEventListener('abort', onAbort);
    });
  }

  async function demoTrace(question) {
    let feed = null;
    try { feed = await loadFeed(); } catch (e) { feed = null; }
    const posts = (feed && feed.posts ? feed.posts : []).filter(function (p) { return bookOf(p); });
    const nq = normalizeText(question);
    let hit = '';
    posts.forEach(function (p) {
      const name = bookOf(p).name || '';
      if (!hit && name && nq.indexOf(normalizeText(name)) !== -1) hit = name;
    });

    const picked = [];
    function pushPost(p) {
      const b = bookOf(p);
      if (!b || !b.name) return;
      if (picked.some(function (x) { return x.name === b.name; })) return;
      picked.push({ name: b.name, post: p });
    }
    if (hit) posts.forEach(function (p) { if (bookOf(p).name === hit) pushPost(p); });
    posts.slice().sort(function (a, b) {
      return (b.likeCount || 0) - (a.likeCount || 0);
    }).forEach(pushPost);

    const results = picked.slice(0, hit ? 4 : 5).map(function (x) {
      const b = bookOf(x.post);
      const category = (x.post.category || []).join(' / ') || '未分类';
      return {
        title: '《' + x.name + '》 · ' + (b.author || '佚名') + ' · ' + category,
        domain: '站内书目',
        summary: String(x.post.preview || '').replace(/\s+/g, ' ').slice(0, 90),
      };
    });

    const plain = String(question).replace(/[《》〈〉「」『』“”"'、，。！？!?：:；;·\s]/g, '');
    const casual = plain.length < 3 || /^(你好|您好|hi|hello|在吗|谢谢|早上好|晚上好|哈喽)/i.test(plain);
    const query = hit || plain.slice(0, 12) || '站内书目';
    let reason;
    if (casual) reason = '这句是打招呼，不用翻资料，直接回答就好。';
    else if (hit) reason = '你点名了《' + hit + '》，站内书目里有它的卡片和书评，先翻出来核对。';
    else reason = '问的是书或读书方法：先翻站内 60 本书的书目、分类和热门榜。';

    return {
      search: !casual,
      query: query,
      reason: reason,
      results: casual ? [] : results.slice(0, 6),
    };
  }

  /* 把同样的 think / decide / search 事件按顺序喂给渲染层，间隔就是「在思考」的节奏 */
  async function demoChain(plan, msg, ctrl) {
    state.model = '站内书目 · 演示';
    state.modelKey = 'demo-site';

    chainThink(msg, {
      id: 'read',
      label: '读懂问题',
      detail: '先看这句问的是找书、读法、写法，还是站内近况',
      status: 'run',
    });
    await nap(320, ctrl);
    if (ctrl.signal.aborted) return false;
    chainThink(msg, { id: 'read', status: 'done', ms: 300 });

    await nap(160, ctrl);
    if (ctrl.signal.aborted) return false;
    chainDecide(msg, { search: plan.search, query: plan.query, reason: plan.reason, round: 1 });

    if (plan.search) {
      await nap(200, ctrl);
      if (ctrl.signal.aborted) return false;
      chainSearch(msg, { query: plan.query, backend: '站内书目', status: 'run', round: 1 });
      await nap(520, ctrl);
      if (ctrl.signal.aborted) return false;
      chainSearch(msg, {
        query: plan.query, backend: '站内书目', status: 'done',
        count: plan.results.length, ms: 480, results: plan.results, round: 1,
      });
      await nap(240, ctrl);
      if (ctrl.signal.aborted) return false;
      chainThink(msg, {
        id: 'reflect',
        label: '拿到资料后再想想',
        detail: '比一比哪本书、哪一类更贴近这个问题',
        status: 'run',
      });
      await nap(340, ctrl);
      if (ctrl.signal.aborted) return false;
      chainThink(msg, { id: 'reflect', status: 'done', ms: 320 });
    }

    await nap(160, ctrl);
    if (ctrl.signal.aborted) return false;
    chainThink(msg, { id: 'answer', label: '开始回答', status: 'run' });
    await nap(140, ctrl);
    if (ctrl.signal.aborted) return false;
    chainThink(msg, { id: 'answer', status: 'done', ms: 120 });
    return true;
  }

  async function runDemo(question, msg, ctrl) {
    const plan = await demoTrace(question);
    if (ctrl.signal.aborted) return;
    await demoChain(plan, msg, ctrl);
    if (ctrl.signal.aborted) return;
    const answer = await demoAnswer(question);
    if (ctrl.signal.aborted) return;
    await demoStream(answer, msg, ctrl);
    if (ctrl.signal.aborted) return;
    finishChain(msg, 'done', { toolRounds: plan.search ? 1 : 0 });
    const extras = await demoExtras(answer);
    if (!ctrl.signal.aborted) renderExtras(msg, extras);
  }

  /* ---------------- 正常模式：SSE 解析 ---------------- */
  function textOf(ev) {
    if (!ev || typeof ev !== 'object') return '';
    if (typeof ev.text === 'string') return ev.text;
    if (typeof ev.delta === 'string') return ev.delta;
    if (typeof ev.content === 'string') return ev.content;
    if (typeof ev.message === 'string' && (ev.type || ev.event) === undefined) return ev.message;
    return '';
  }

  /* 返回 true 表示这条事件之后流可以结束了 */
  function applyEvent(ev, msg, ctrl) {
    const type = String(ev.type || ev.event || '').toLowerCase();
    if (type === 'meta') {
      // 线上可能发两次（检索前 / 检索后）：每次只更新模型名与 usage，不新增消息
      if (ev.model) state.model = String(ev.model);
      if (ev.modelKey) state.modelKey = String(ev.modelKey);
      // 本机网关的 usage 是 token 数（不是今日额度），绝不能拿来刷 #askUsage
      if (ev.source === 'local') state.engine = 'local';
      else if (ev.source) state.engine = String(ev.source);
      if (ev.usage && state.engine !== 'local') paintUsage(ev.usage);
      if (ev.search && typeof ev.search === 'object') state.lastSearch = ev.search;
      if (ev.agent && typeof ev.agent === 'object' && Number(ev.agent.maxRounds) > 0) {
        state.maxRounds = Math.round(Number(ev.agent.maxRounds));
      }
      const queued = Number(ev.queued);
      if (queued > 200) setNote(msg, '排队中，稍等', 'status');
      return false;
    }
    /* ---- 思考链（v4）：字段名照抄后端契约 ---- */
    if (type === 'think') { chainThink(msg, ev); return false; }
    if (type === 'decide') { chainDecide(msg, ev); return false; }
    if (type === 'search') { chainSearch(msg, ev); return false; }
    if (type === 'status') {
      const text = textOf(ev);
      if (text) setNote(msg, text, 'status');   // 出现 1–2 次：直接覆盖同一行
      return false;
    }
    if (type === 'delta') {
      appendDelta(msg, textOf(ev));
      return false;
    }
    if (type === 'done') {
      if (ev.usage && state.engine !== 'local') paintUsage(ev.usage);
      if (ev.search && typeof ev.search === 'object') state.lastSearch = ev.search;
      // 只在 done 里给 steps 的后端：没有 think 事件时也能补出一条（折叠）思考链
      if (!msg.chain && Array.isArray(ev.steps)) chainFromDoneSteps(msg, ev.steps);
      clearNote(msg, 'status');
      finishChain(msg, 'done', { toolRounds: ev.toolRounds });
      renderExtras(msg, {
        refs: ev.refs,
        suggest: ev.suggest,
        trace: traceText(),
      });
      if (ev.cut === true) return true;   // 被截断也静默收尾
      if (ev.message && typeof ev.message === 'string') setNote(msg, ev.message);
      return true;
    }
    if (type === 'error') {
      const text = textOf(ev) || ev.message || '导读员卡了一下，再问一次试试。';
      finishChain(msg, msg.content ? 'done' : 'error');
      if (msg.content) appendDelta(msg, '\n\n' + text);
      else { msg.content = text; msg.body.textContent = text; }
      addRetry(msg);
      return true;
    }
    /* 没有 type 的裸数据：能拿到文字就当增量 */
    const bare = textOf(ev);
    if (bare) { appendDelta(msg, bare); return false; }
    return false;
  }

  /* done.steps 兜底：后端没发 think 时（或前端漏收），用 done 里的步骤补一条折叠链。
     步骤结构不明确时只认「有 label 的对象 / 字符串」，其它跳过，绝不白屏。 */
  function chainFromDoneSteps(msg, steps) {
    const list = steps.filter(function (s) {
      if (typeof s === 'string') return !!s.trim();
      return s && typeof s === 'object' && typeof s.label === 'string' && s.label;
    }).slice(0, CHAIN_MAX_STEPS);
    if (!list.length) return;
    list.forEach(function (s, i) {
      const step = typeof s === 'string' ? { label: s } : s;
      chainNode(msg, 'done:' + i, {
        kind: typeof step.kind === 'string' ? step.kind : 'think',
        label: step.label,
        detail: typeof step.detail === 'string' ? step.detail : '',
        status: 'done',
      });
    });
  }

  /* 一个 SSE 事件块（空行之间）→ 处理里面的 data: 行 */
  function handleBlock(block, msg, ctrl) {
    if (!block || !block.trim()) return false;
    const lines = block.split('\n');
    let data = '';
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (line.indexOf('data:') !== 0) continue;
      let payload = line.slice(5);
      if (payload.charAt(0) === ' ') payload = payload.slice(1);
      data += (data ? '\n' : '') + payload;
    }
    if (!data) return false;
    if (data === '[DONE]') return true;
    let ev = null;
    try { ev = JSON.parse(data); } catch (e) { return false; }  // 半包/非 JSON：跳过
    if (!ev || typeof ev !== 'object') return false;
    return applyEvent(ev, msg, ctrl);
  }

  async function consumeStream(res, msg, ctrl) {
    if (!res.body || typeof res.body.getReader !== 'function') {
      const raw = await res.text();
      parseSseText(raw, msg, ctrl);
      return;
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buf = '';
    let finished = false;
    try {
      while (!finished) {
        const chunk = await reader.read();
        if (chunk.done) break;
        buf += decoder.decode(chunk.value, { stream: true });
        buf = buf.replace(/\r\n/g, '\n');
        let idx = buf.indexOf('\n\n');
        while (idx !== -1) {
          const block = buf.slice(0, idx);
          buf = buf.slice(idx + 2);
          if (handleBlock(block, msg, ctrl)) { finished = true; break; }
          idx = buf.indexOf('\n\n');
        }
      }
      if (!finished && buf.trim()) handleBlock(buf, msg, ctrl);
    } finally {
      if (finished) { try { await reader.cancel(); } catch (e) {} }
    }
  }

  function parseSseText(raw, msg, ctrl) {
    const text = String(raw || '').replace(/\r\n/g, '\n');
    const blocks = text.split('\n\n');
    for (let i = 0; i < blocks.length; i++) {
      if (handleBlock(blocks[i], msg, ctrl)) return;
    }
  }

  /* 非流式兜底：content-type 不是 event-stream（比如直接回 JSON） */
  function replyFromJson(data, raw) {
    if (data && typeof data === 'object') {
      if (typeof data.reply === 'string') return data.reply;
      if (typeof data.content === 'string') return data.content;
      if (typeof data.answer === 'string') return data.answer;
      if (typeof data.message === 'string') return data.message;
      if (data.data && typeof data.data.content === 'string') return data.data.content;
    }
    return '';
  }

  async function runNonStream(res, msg) {
    const raw = await res.text();
    let data = null;
    try { data = JSON.parse(raw); } catch (e) { data = null; }
    const reply = replyFromJson(data, raw);
    if (!reply) {
      msg.content = '导读员没说出话，再问一次试试。';
      msg.body.textContent = msg.content;
      addRetry(msg);
      return;
    }
    appendDelta(msg, reply);
  }

  function messageFromError(data) {
    if (!data || typeof data !== 'object') return '';
    if (typeof data.message === 'string' && data.message) return data.message;
    if (data.error && typeof data.error === 'object' && typeof data.error.message === 'string') return data.error.message;
    if (typeof data.error === 'string') return data.error;
    return '';
  }

  async function handleHttpError(res, msg, question) {
    let data = null;
    try { data = await res.clone().json(); } catch (e) { data = null; }
    const message = messageFromError(data);

    if (res.status === 429) {
      // 本地 5 次上限在 ask() 里已经先拦过；走到这里说明是服务端闸门
      msg.content = message || '问得有点快，歇一会儿再问。';
      msg.body.textContent = msg.content;
      finishChain(msg, 'error');
      // 429 体里带最新 usage：立即刷新这一行，倒计时照旧
      if (data && data.usage) paintUsage(data.usage);
      const retryAfter = data && (data.retryAfter != null ? data.retryAfter : data.retry_after);
      if (retryAfter != null) {
        const sec = Number(retryAfter) > 600 ? Math.round(Number(retryAfter) / 1000) : Number(retryAfter);
        startCooldown(sec);
      }
      return;
    }

    if (res.status === 400) {
      // 输入不清空：撤掉这条提问，把原话放回输入框，再给一条系统提示
      refundQuota();                 // 这句没接成，不算一次提问
      removeMessage(msg);
      const user = lastUserMessage();
      if (user) removeMessage(user);
      setInput(question);
      addMessage('system', message || '这句话导读员没法接，换个说法试试。');
      try { el.input.focus({ preventScroll: true }); } catch (e) { el.input.focus(); }
      return;
    }

    if (res.status === 503) {
      msg.content = '导读员这会儿被借走了，过一会儿再来问吧。';
      msg.body.textContent = msg.content;
      addRetry(msg);
      return;
    }

    msg.content = message || ('导读员没接上（HTTP ' + res.status + '），过一会儿再问。');
    msg.body.textContent = msg.content;
    addRetry(msg);
  }

  /* ---------------- 取流入口（可替换） ----------------
   * 所有引擎都从这里进，事件统一交给 applyEvent()，渲染层不关心来源。
   * 优先级：Lead 之后接入的本地网关 RM.aiLocal（接口同构，
   *   stream({messages, model, effort, onEvent, signal})）→ 同源 /api/chat。
   * 本地网关返回 {ok:false, code:'rate'|'offline'} 时静默回落 Worker，不弹错。 */
  async function runStream(question, msg, ctrl) {
    const local = window.RM && window.RM.aiLocal;
    if (!state.demo && local && typeof local.stream === 'function') {
      let ready = true;
      try {
        if (typeof local.enabled === 'function') ready = !!local.enabled();
      } catch (e) { ready = false; }
      if (ready) {
        let result = null;
        try {
          result = await local.stream({
            messages: contextMessages(),
            model: state.prefs.model || 'auto',
            effort: state.prefs.effort || 'medium',
            onEvent: function (ev) {
              if (ev && typeof ev === 'object') applyEvent(ev, msg, ctrl);
            },
            signal: ctrl.signal,
          });
        } catch (err) {
          if (err && err.name === 'AbortError') throw err;
          result = { ok: false, code: 'offline' };
        }
        if (ctrl.signal.aborted) return 'local';
        if (!result || result.ok !== false) return 'local';
        resetChainQuiet(msg);   // 本地网关没接上：静默回落 Worker，不弹错
      }
    }
    await remoteStream(question, msg, ctrl);
    return 'remote';
  }

  /* 本地网关中途失败（{ok:false}）→ 把已经画了一半的思考链撤掉，
     连同它写进 state 的模型名 / 引擎标记一起复位，避免回落后张冠李戴。 */
  function resetChainQuiet(msg) {
    state.engine = '';
    state.model = '';
    state.modelKey = '';
    if (!msg) return;
    if (msg.chain && msg.chain.card && msg.chain.card.parentNode) {
      msg.chain.card.parentNode.removeChild(msg.chain.card);
    }
    msg.chain = null;
    msg.steps = [];
    msg.chainSummary = '';
  }

  async function remoteStream(question, msg, ctrl) {
    const res = await fetch(CHAT_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'text/event-stream' },
      body: JSON.stringify({
        messages: contextMessages(),
        model: state.prefs.model || 'auto',
        effort: state.prefs.effort || 'medium',
      }),
      signal: ctrl.signal,
      credentials: 'same-origin',
    });

    if (!res.ok) {
      await handleHttpError(res, msg, question);
      return;
    }

    const type = (res.headers.get('content-type') || '').toLowerCase();
    if (type.indexOf('text/event-stream') === -1) {
      await runNonStream(res, msg);
      return;
    }
    await consumeStream(res, msg, ctrl);
  }

  /* ---------------- 发送 / 停止 / 重试 ---------------- */
  function onFailure(err, msg) {
    if (!msg || msg.removed) return;
    if (err && err.name === 'AbortError') return;  // 手动停止由 endRequest 收尾
    finishChain(msg, 'error');                     // 中断也要把思考链收尾，不留转圈节点
    // 网络中断：静默收尾，不弹 alert
    if (!msg.content) {
      msg.content = '网络断了，没接到回答。';
      msg.body.textContent = msg.content;
      addRetry(msg);
    } else {
      setNote(msg, '连接中断，已保留上面这些');
    }
  }

  function endRequest(req, msg) {
    if (req !== state.reqId) return;
    const aborted = state.abortByUser;
    if (aborted) {
      state.abortByUser = false;
      if (msg && !msg.removed && !msg.failed) {
        const already = msg.content.indexOf('（已停止）') !== -1;
        if (!already) {
          msg.content = msg.content ? msg.content + '（已停止）' : '（已停止）';
          msg.body.textContent = msg.content;
        }
      }
    }
    if (msg && !msg.removed) {
      msg.pending = false;
      msg.el.classList.remove('is-streaming');
      if (!msg.content && !msg.failed) msg.body.textContent = '（这次没接到回答）';
      // 思考链兜底收尾：done / error / 手动停止都走这里，卡片不会留在半路
      if (msg.chain && !msg.chain.finished) {
        finishChain(msg, aborted ? 'stop' : (msg.failed ? 'error' : 'done'));
      }
    }
    state.busy = false;
    state.ctrl = null;
    paintSend();
    persist();
    scrollEnd();
    // 每次回答结束（done / error / 429 / 手动停止）都对一次额度；失败静默
    if (!state.demo) refreshUsage();
  }

  function startRequest(question) {
    state.lastUser = question;
    state.model = '';
    state.modelKey = '';
    state.lastSearch = null;
    state.engine = '';
    const msg = addMessage('assistant', '');
    msg.pending = true;
    msg.el.classList.add('is-streaming');
    const req = ++state.reqId;
    state.busy = true;
    state.abortByUser = false;
    const ctrl = new AbortController();
    state.ctrl = ctrl;
    paintSend();

    (async function () {
      try {
        if (state.demo) await runDemo(question, msg, ctrl);
        else await runStream(question, msg, ctrl);
      } catch (err) {
        onFailure(err, msg);
      } finally {
        endRequest(req, msg);
      }
    })();
  }

  function ask(text) {
    const question = String(text == null ? '' : text).trim();
    if (!question || state.busy || state.cooldown > 0) return;
    // 本地额度先拦（需求 7）：不清空草稿，只把输入条锁上并给登录提示
    if (quotaLocked()) { paintQuota(); return; }
    const clipped = question.length > INPUT_MAX ? question.slice(0, INPUT_MAX) : question;
    addMessage('user', clipped);
    setInput('');
    persist();
    takeQuota();          // 每发起一次提问 +1（不是每段回答）
    startRequest(clipped);
    revealStage();
  }

  function stop() {
    if (!state.busy) return;
    state.abortByUser = true;
    if (state.ctrl) {
      try { state.ctrl.abort(); } catch (e) {}
    }
  }

  function retry() {
    if (state.busy) return;
    if (quotaLocked()) { paintQuota(); return; }
    const last = lastUserMessage();
    if (!last) return;
    while (state.messages.length) {
      const tail = state.messages[state.messages.length - 1];
      if (tail.role === 'assistant' && tail.failed) removeMessage(tail);
      else break;
    }
    takeQuota();
    startRequest(last.content);
  }

  function reset() {
    if (state.busy) {
      state.abortByUser = false;   // 主动换话题：不写「已停止」
      stop();
    }
    state.messages.slice().forEach(removeMessage);
    state.messages = [];
    if (el.log) el.log.textContent = '';
    state.lastUser = '';
    state.model = '';
    state.modelKey = '';
    state.lastSearch = null;
    clearStore();
    setInput('');
    state.chainSticky = false;
    syncEmpty();
    paintQuota();
    window.setTimeout(function () {
      if (el.form) fitLogHeight(getComputedStyle(el.form).position === 'fixed',
        Math.round(el.form.getBoundingClientRect().height));
    }, 0);
    try { el.input.focus({ preventScroll: true }); } catch (e) {}
  }

  /* ---------------- 导读设置：模型 / 思考强度 ----------------
   * 选项全部来自 GET /api/chat（models / effort.options），前端不写死；
   * 用户的选择存 localStorage['rm-ask-prefs']，下次进页面恢复。 */
  function optionValue(list, value) {
    for (let i = 0; i < list.length; i++) {
      if (list[i].value === value) return value;
    }
    return '';
  }

  function fillSelect(select, items) {
    if (!select) return;
    select.textContent = '';
    items.forEach(function (item) {
      const o = document.createElement('option');
      o.value = item.value;
      o.textContent = item.label;
      if (item.hint) o.title = item.hint;
      select.appendChild(o);
    });
  }

  function loadPrefs() {
    let raw = null;
    try { raw = window.localStorage.getItem(PREFS_KEY); } catch (e) { return; }
    if (!raw) return;
    let data = null;
    try { data = JSON.parse(raw); } catch (e) { return; }
    if (!data || typeof data !== 'object') return;
    if (typeof data.model === 'string' && data.model) state.prefs.model = data.model;
    if (typeof data.effort === 'string' && data.effort) state.prefs.effort = data.effort;
  }

  function savePrefs() {
    try {
      window.localStorage.setItem(PREFS_KEY, JSON.stringify({
        model: state.prefs.model,
        effort: state.prefs.effort,
      }));
    } catch (e) { /* 隐私模式 / 满盘：选择只在本次有效 */ }
  }

  /* 把 GET 的 models / effort / usage 套到页面上 */
  function applyConfig(data) {
    const cfg = data && typeof data === 'object' ? data : {};

    const models = [];
    (Array.isArray(cfg.models) ? cfg.models : []).forEach(function (m) {
      if (!m || typeof m !== 'object') return;
      const key = typeof m.key === 'string' ? m.key : '';
      if (!key) return;
      models.push({
        value: key,
        label: typeof m.label === 'string' && m.label ? m.label : key,
        hint: typeof m.note === 'string' ? m.note : '',
      });
    });

    const effortCfg = cfg.effort && typeof cfg.effort === 'object' ? cfg.effort : {};
    const efforts = [];
    (Array.isArray(effortCfg.options) ? effortCfg.options : []).forEach(function (o) {
      if (!o || typeof o !== 'object') return;
      const value = typeof o.value === 'string' ? o.value : '';
      if (!value) return;
      efforts.push({
        value: value,
        label: typeof o.label === 'string' && o.label ? o.label : value,
        hint: typeof o.hint === 'string' ? o.hint : '',
      });
    });
    const effortDefault = typeof effortCfg.default === 'string' ? effortCfg.default : 'medium';

    if (models.length) {
      fillSelect(el.model, models);
      const want = optionValue(models, state.prefs.model) ||
        optionValue(models, 'auto') || models[0].value;
      el.model.value = want;
      state.prefs.model = want;
    }
    if (efforts.length) {
      fillSelect(el.effort, efforts);
      const want = optionValue(efforts, state.prefs.effort) ||
        optionValue(efforts, effortDefault) ||
        optionValue(efforts, 'medium') || efforts[0].value;
      el.effort.value = want;
      state.prefs.effort = want;
    }
    if (el.modelTool) el.modelTool.hidden = !models.length;
    if (el.effortTool) el.effortTool.hidden = !efforts.length;
    if (el.tools) el.tools.hidden = !(models.length || efforts.length);

    paintUsage(cfg.usage);
    state.site = cfg.site && typeof cfg.site === 'object' ? cfg.site : null;
    paintSiteLine();
  }

  function paintSiteLine() {
    const node = el.site;
    if (!node) return;
    if (state.demo) {
      node.textContent = '演示模式 · 回答来自站内书目匹配，不联网';
      node.hidden = false;
      return;
    }
    const total = state.site && Number(state.site.total);
    if (!total) {
      node.hidden = true;
      return;
    }
    const cats = Array.isArray(state.site.categories) ? state.site.categories.length : 0;
    node.textContent = '站内 ' + total + ' 本书' + (cats ? ' · ' + cats + ' 个星系' : '') +
      ' · 导读员会先翻站内书目，再决定要不要查资料';
    node.hidden = false;
  }

  function enterDemo() {
    state.demo = true;
    if (el.demo) {
      el.demo.hidden = false;
      el.demo.textContent = state.demoForced
        ? '示例模式 · 按 ?type=test 使用站内假数据，回答来自本地书目匹配'
        : '演示模式 · AI 后端未连接，回答来自站内书目匹配';
    }
    if (el.tools) el.tools.hidden = true;   // 演示模式没有可选项，整条收起
    paintUsage(null);                       // 额度行一并隐藏（没有后端就没有额度）
    paintSiteLine();
  }

  /* ---------------- 今日额度 ---------------- */
  function usageNumber(value) {
    const n = Number(value);
    return Number.isFinite(n) && n >= 0 ? Math.round(n) : null;
  }

  function usageSeg(before, num, after) {
    const seg = document.createElement('span');
    seg.className = 'ask-usage__seg';
    seg.appendChild(document.createTextNode(before));
    const b = document.createElement('b');
    b.className = 'ask-usage__num';
    b.textContent = String(num);
    seg.appendChild(b);
    seg.appendChild(document.createTextNode(after));
    return seg;
  }

  /* usage 缺失 / 演示模式 → 整行隐藏；数字全部来自接口 */
  function paintUsage(usage) {
    if (!el.usage) return;
    el.usage.textContent = '';

    const day = usage && usageNumber(usage.dayLeft);
    const minute = usage && usageNumber(usage.minuteLeft);
    if (day == null && minute == null) {
      el.usage.hidden = true;
      return;
    }
    if (day != null) el.usage.appendChild(usageSeg('今日导读额度剩余 ', day, ' 次'));
    if (day != null && minute != null) {
      const dot = document.createElement('span');
      dot.className = 'ask-usage__dot';
      dot.setAttribute('aria-hidden', 'true');
      dot.textContent = ' · ';
      el.usage.appendChild(dot);
    }
    if (minute != null) el.usage.appendChild(usageSeg('本分钟还可问 ', minute, ' 次'));
    el.usage.hidden = false;
  }

  /* GET /api/chat?usage=1：只在 live 模式发；失败静默，保留上一次的数字 */
  function refreshUsage() {
    if (state.demo) return;
    const req = ++state.usageReq;
    let ctrl = null;
    let timer = null;
    try { ctrl = new AbortController(); } catch (e) { ctrl = null; }
    if (ctrl) {
      timer = window.setTimeout(function () { try { ctrl.abort(); } catch (e) {} }, 6000);
    }
    fetch(USAGE_URL, {
      method: 'GET',
      headers: { accept: 'application/json' },
      signal: ctrl ? ctrl.signal : undefined,
      cache: 'no-store',
      credentials: 'same-origin',
    })
      .then(function (res) {
        if (!res.ok) return null;
        return res.json().catch(function () { return null; });
      })
      .then(function (data) {
        if (timer) window.clearTimeout(timer);
        if (req !== state.usageReq) return;   // 有更新的请求了，丢弃旧结果
        if (data && data.usage) paintUsage(data.usage);
      })
      .catch(function () {
        if (timer) window.clearTimeout(timer);
      });
  }

  /* ---------------- 探活 ----------------
   * Pages Functions 只在 Cloudflare（https 自有域名 / *.pages.dev）上存在；
   * GitHub Pages、本地 http、file:// 一定没有，直接进演示模式，避免无意义的 404 噪声。 */
  function backendPossible() {
    var host = location.hostname;
    if (location.protocol !== 'https:') return false;
    if (/\.github\.io$/.test(host)) return false;
    return true;
  }

  async function checkBackend() {
    // ?type=test / RM.dataMode()==='demo'：一律走内置 mock，一个请求都不发
    const forced = dataMode();
    if (forced === 'demo') {
      state.demoForced = true;
      enterDemo();
      paintQuota();
      paintSend();
      return;
    }
    if (!backendPossible()) {
      enterDemo();
      paintSend();
      return;
    }
    let ok = false;
    let data = null;
    try {
      const ctrl = new AbortController();
      const timer = window.setTimeout(function () { try { ctrl.abort(); } catch (e) {} }, 5000);
      const res = await fetch(CHAT_URL, {
        method: 'GET',
        headers: { accept: 'application/json' },
        signal: ctrl.signal,
        cache: 'no-store',
        credentials: 'same-origin',
      });
      window.clearTimeout(timer);
      ok = !!res.ok;
      if (ok) {
        try { data = await res.json(); } catch (e) { data = null; }
      }
    } catch (e) {
      ok = false;
    }
    state.demo = !ok;
    state.config = data;
    if (el.demo) el.demo.hidden = ok;
    if (ok) applyConfig(data);
    else enterDemo();
    paintQuota();
    paintSend();
  }

  /* ---------------- 事件绑定 ---------------- */
  function bind() {
    el.input.addEventListener('input', function () {
      autosize();
      paintCount();
    });

    el.input.addEventListener('keydown', function (e) {
      if (e.key !== 'Enter' || e.shiftKey || e.isComposing || e.keyCode === 229) return;
      e.preventDefault();
      ask(el.input.value);
    });

    el.form.addEventListener('submit', function (e) {
      e.preventDefault();
      if (quotaLocked()) { paintQuota(); return; }
      ask(el.input.value);
    });

    el.send.addEventListener('click', function () {
      if (state.busy) stop();
      else ask(el.input.value);
    });

    el.reset.addEventListener('click', reset);

    /* 访客额度用完时的「登录」按钮：走 js/auth.js 的登录流程（demo 弹窗 / remote 跳转） */
    if (el.quotaLogin) {
      el.quotaLogin.addEventListener('click', function () {
        const auth = window.RM && window.RM.auth;
        if (auth && typeof auth.login === 'function') { auth.login(); return; }
        if (auth && typeof auth.openLogin === 'function') { auth.openLogin(); }
      });
    }

    if (el.model) {
      el.model.addEventListener('change', function () {
        state.prefs.model = el.model.value || 'auto';
        savePrefs();
      });
    }
    if (el.effort) {
      el.effort.addEventListener('change', function () {
        state.prefs.effort = el.effort.value || 'medium';
        savePrefs();
      });
    }

    if (el.suggests) {
      el.suggests.addEventListener('click', function (e) {
        const btn = e.target.closest('[data-q]');
        if (!btn || state.busy) return;
        ask(btn.getAttribute('data-q') || btn.textContent);
      });
    }

    /* 输入法收起来时把高度收回去 */
    el.input.addEventListener('blur', function () { window.setTimeout(autosize, 60); });
  }

  /* ---------------- 启动 ---------------- */
  function boot() {
    el.demo = $('askDemo');
    el.log = $('askLog');
    el.empty = $('askEmpty');
    el.suggests = $('askSuggests');
    el.form = $('askForm');
    el.input = $('askInput');
    el.count = $('askCount');
    el.send = $('askSend');
    el.reset = $('askReset');
    el.tools = $('askTools');
    el.model = $('askModel');
    el.effort = $('askEffort');
    el.modelTool = $('askModelTool');
    el.effortTool = $('askEffortTool');
    el.usage = $('askUsage');
    el.site = $('askSite');
    el.quota = $('askQuota');
    el.quotaText = $('askQuotaText');
    el.quotaLogin = $('askQuotaLogin');

    if (!el.log || !el.input || !el.send) return;

    if (window.RM && window.RM.ui && window.RM.ui.bindChrome) window.RM.ui.bindChrome();

    loadPrefs();
    bind();
    watchAuth();      // 访客额度：登录成功立刻解锁
    trackComposerHeight();
    restore();
    autosize();
    paintCount();
    paintSend();
    syncEmpty();
    checkBackend().then(function () {
      // 深链 ?q=：等模式（demo/live）定下来再自动提问
      window.setTimeout(applyDeepLink, 0);
    });
  }

  /* 给 .render/ask-check.mjs 这类一次性自测脚本留的小接口，不影响页面行为 */
  window.RM = window.RM || {};
  window.RM.ask = {
    storageKey: STORE_KEY,
    mode: function () { return state.demo ? 'demo' : 'live'; },
    messages: function () {
      return state.messages.map(function (m) { return { role: m.role, content: m.content }; });
    },
    demoAnswer: demoAnswer,
    demoExtras: demoExtras,
    feedUrl: FEED_URL,
    extrasOf: function () {
      const list = state.messages.filter(function (m) { return m.role === 'assistant'; });
      const last = list[list.length - 1];
      return last ? { refs: last.refs || [], suggest: last.suggest || [], trace: last.trace || '' } : null;
    },
    stop: stop,
    prefs: function () {
      return { model: state.prefs.model, effort: state.prefs.effort };
    },
    usageText: function () {
      return el.usage && !el.usage.hidden ? el.usage.textContent : '';
    },
    refreshUsage: refreshUsage,
    /* 思考链 / 访客额度：给 .render/ask-chain.mjs 用 */
    chainOf: function (index) {
      const list = state.messages.filter(function (m) { return m.role === 'assistant'; });
      const m = index == null ? list[list.length - 1] : list[index];
      if (!m || !m.chain) return null;
      return {
        open: m.chain.card.classList.contains('is-open'),
        finished: m.chain.finished,
        reason: m.chain.reason,
        state: m.chain.state,
        summary: m.chain.sum.textContent,
        steps: m.chain.order.map(function (k) {
          const n = m.chain.nodes[k];
          return {
            kind: n.step.kind,
            label: n.label.textContent,
            detail: n.detail.hidden ? '' : n.detail.textContent,
            query: n.step.query || '',
            status: n.row.getAttribute('data-status'),
            hits: n.results ? n.results.querySelectorAll('.ask-chain__hit').length : 0,
          };
        }),
      };
    },
    quota: function () {
      return {
        limit: QUOTA_LIMIT,
        count: readQuota().count,
        left: quotaLeft(),
        locked: quotaLocked(),
        guest: isGuest(),
        text: el.quota && !el.quota.hidden ? el.quotaText.textContent : '',
        inputDisabled: !!(el.input && el.input.disabled),
        sendDisabled: !!(el.send && el.send.disabled),
      };
    },
    dataMode: dataMode,
    resetQuota: function () {
      state.quota = { date: localDay(), count: 0 };
      saveQuota();
      paintQuota();
    },
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
