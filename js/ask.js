/* ==========================================================================
 * ask.js —— AI 图书问答（ask.html）「问书」
 *
 * 两种模式：
 *   live —— 启动时 GET /api/chat 探活；可用就走 POST /api/chat，
 *            用 fetch + res.body.getReader() 自己解 SSE
 *            （meta / status / delta / done / error，meta 与 done 里带 usage）。
 *   demo —— 探活 404 / 网络失败 / 非 ok：顶部提示条 + 本地匹配 mock/api/feed.json，
 *            完全不发请求；问答内容逐字打出来，和线上手感一致。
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

  const el = {};
  const state = {
    demo: false,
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
    if (!msg.note) {
      msg.note = document.createElement('p');
      msg.note.className = 'ask-note';
      msg.el.appendChild(msg.note);
    }
    msg.note.textContent = text;
    msg.noteKind = kind || '';
  }

  function clearNote(msg, kind) {
    if (!msg || !msg.note) return;
    if (kind && msg.noteKind !== kind) return;
    if (msg.note.parentNode) msg.note.parentNode.removeChild(msg.note);
    msg.note = null;
    msg.noteKind = '';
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
    btn.disabled = cooling;
    btn.classList.toggle('is-stop', state.busy && !cooling);
    if (cooling) {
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
    Array.prototype.forEach.call(suggestions, function (b) { b.disabled = state.busy; });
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

  async function runDemo(question, msg, ctrl) {
    const answer = await demoAnswer(question);
    if (ctrl.signal.aborted) return;
    await demoStream(answer, msg, ctrl);
    if (ctrl.signal.aborted) return;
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
      if (ev.usage) paintUsage(ev.usage);
      if (ev.search && typeof ev.search === 'object') state.lastSearch = ev.search;
      const queued = Number(ev.queued);
      if (queued > 200) setNote(msg, '排队中，稍等', 'status');
      return false;
    }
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
      if (ev.usage) paintUsage(ev.usage);
      if (ev.search && typeof ev.search === 'object') state.lastSearch = ev.search;
      clearNote(msg, 'status');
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
      msg.content = message || '问得有点快，歇一会儿再问。';
      msg.body.textContent = msg.content;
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

  async function runLive(question, msg, ctrl) {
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
    if (state.abortByUser) {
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
        else await runLive(question, msg, ctrl);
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
    const clipped = question.length > INPUT_MAX ? question.slice(0, INPUT_MAX) : question;
    addMessage('user', clipped);
    setInput('');
    persist();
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
    const last = lastUserMessage();
    if (!last) return;
    while (state.messages.length) {
      const tail = state.messages[state.messages.length - 1];
      if (tail.role === 'assistant' && tail.failed) removeMessage(tail);
      else break;
    }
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
    syncEmpty();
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
    if (el.demo) el.demo.hidden = false;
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
      ask(el.input.value);
    });

    el.send.addEventListener('click', function () {
      if (state.busy) stop();
      else ask(el.input.value);
    });

    el.reset.addEventListener('click', reset);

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

    if (!el.log || !el.input || !el.send) return;

    if (window.RM && window.RM.ui && window.RM.ui.bindChrome) window.RM.ui.bindChrome();

    loadPrefs();
    bind();
    restore();
    autosize();
    paintCount();
    paintSend();
    syncEmpty();
    checkBackend();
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
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
