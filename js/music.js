/* ==========================================================================
 * music.js —— 灯下音乐：全站底部的播放条 + 播放详情
 *
 * 每一页底部都有一条固定的迷你播放条（点唱片/曲名展开播放详情），所以这个脚本
 * 会在任意页面自行注入 DOM，不依赖页面里预先写好的标记。默认不播放：
 * AudioContext 与 <audio> 都只在用户点「播放」时创建，刷新页面不会自己响。
 *
 * 曲目单里有两类曲子：
 *   1) 八支「现场合成」的轻音乐：浏览器用 Web Audio 振荡器实时合出来，
 *      不加载任何音频文件；
 *   2) 两首「收录」的曲子：站内 assets/music/ 下的 mp3（生命流 / 织于雾中的吟咏），
 *      用 <audio> 播放，接进同一条音量与电平链路。
 *
 * 声音结构（节点图）：
 *   合成声部 → bus ─┬→ master → analyser → 压缩器 → 扬声器
 *                   └→ 混响支路（低通 3kHz → 卷积 2.2s）→ master
 *   <audio> ────────→ master（收录曲不进混响，保持原声）
 *
 * 播放模式：列表循环 / 随机播放 / 单曲循环 / 自定义歌单
 *   自定义歌单只放勾选过的曲子（默认是全部 12 首收录曲），内部再分「顺序 / 随机」。
 *
 * 对外接口：window.RM.music = { init, play, pause, toggle, next, prev, seekTo,
 *            setVolume, setMode, setCustomPicks, setCustomOrder, open, close,
 *            getState, tracks, modes }
 * ========================================================================== */
(function () {
  'use strict';
  if (window.top !== window.self) return; /* 播放器只在常驻外壳里 */

  var RM = window.RM = window.RM || {};

  /* ====================================================================
   * 曲目单
   *   kind   'file' 收录曲（mp3） / 'synth' 现场合成
   *   ---- 收录曲 ----
   *   src    站内相对路径，dur 是秒（列表先显示它，拿到真实时长后会覆盖）
   *   ---- 合成曲 ----
   *   root   主音 MIDI（60 = 中央 C）
   *   mode   调式（见 SCALES）
   *   prog   每小节一个和弦，值是调式音阶上的级数（0 起）
   *   bpm    56–78，慢一点才像轻音乐
   *   bars   总小节数（24 小节 ≈ 74–99 秒）
   *   seed   随机种子：同一支曲子每次播放的旋律都一样
   *   bell   高音铃的点缀密度（0–1）
   *   ---- 展示 ----
   *   hue    这一支的纸面色相（唱片、进度、选中行都跟着它）
   *   note   播放详情里的一行手记
   * ==================================================================== */
  var TRACKS = [
    { id: 'life-stream', kind: 'file', name: '生命流', en: 'LIFE STREAM', src: 'assets/music/life-stream.mp3', dur: 196, note: '收录曲 · 明日方舟 OST', hue: 38 },
    { id: 'whispers', kind: 'file', name: '织于雾中的吟咏', en: 'WHISPERS IN MIST', src: 'assets/music/whispers-in-mist.mp3', dur: 135, note: '收录曲 · 原神 HOYO-MiX', hue: 200 },
    { id: 'guxiang', kind: 'file', name: '故乡', en: 'HOMELAND', src: 'assets/music/guxiang.mp3', dur: 120, note: '收录曲 · HOYO-MiX', hue: 30 },
    { id: 'xilian', kind: 'file', name: '昔涟', en: 'RIPPLES OF PAST', src: 'assets/music/xilian.mp3', dur: 187, note: '收录曲 · HOYO-MiX · 张韶涵', hue: 286 },
    { id: 'yuanhang', kind: 'file', name: '远航星的告别', en: 'FAREWELL OF THE VOYAGER', src: 'assets/music/yuanhang.mp3', dur: 225, note: '收录曲 · 鸣潮 先约电台', hue: 214 },
    { id: 'tianqiu', kind: 'file', name: '天球', en: 'CELESTIAL SPHERE', src: 'assets/music/tianqiu.mp3', dur: 275, note: '收录曲 · Ave Mujica', hue: 254 },
    { id: 'huaguduo', kind: 'file', name: '花骨朵', en: 'FLOWER BUD', src: 'assets/music/huaguduo.mp3', dur: 167, note: '收录曲 · 洛天依 / 亞細亞曠世奇才', hue: 340 },
    { id: 'fuzhou', kind: 'file', name: '浮舟', en: 'FLOATING BOAT', src: 'assets/music/fuzhou.mp3', dur: 255, note: '收录曲 · 明日方舟：终末地', hue: 196 },
    { id: 'bianzhi', kind: 'file', name: '编织光流', en: 'FOR YOUR NAME', src: 'assets/music/bianzhi.mp3', dur: 275, note: '收录曲 · 明日方舟：终末地', hue: 168 },
    { id: 'yuanye', kind: 'file', name: '原野追逐', en: 'CORNFIELD CHASE', src: 'assets/music/yuanye.mp3', dur: 272, note: '收录曲 · 星际穿越', hue: 44 },
    { id: 'qinxian', kind: 'file', name: '琴弦啊，琴弦', en: 'O STRINGS, MY STRINGS', src: 'assets/music/qinxian.mp3', dur: 180, note: '收录曲 · HOYO-MiX', hue: 12 },
    { id: 'fannao', kind: 'file', name: '连烦恼也融入天空', en: 'EVEN SORROWS MELT INTO SKY', src: 'assets/music/fannao.mp3', dur: 169, note: '收录曲 · 塞壬唱片 MSR', hue: 226 },
    { id: 'first-page', kind: 'synth', name: '台灯下的第一页', en: 'FIRST PAGE', root: 60, mode: 'major', prog: [0, 4, 5, 3], bpm: 72, bars: 24, seed: 1201, bell: 0.30, hue: 32, note: '台灯亮着，第一行还没读完。' },
    { id: 'rain-spine', kind: 'synth', name: '雨落书脊', en: 'RAIN ON SPINE', root: 57, mode: 'minor', prog: [0, 5, 2, 6], bpm: 64, bars: 24, seed: 2307, bell: 0.22, hue: 190, note: '雨落在书脊上，像有人替你翻页。' },
    { id: 'old-letter', kind: 'synth', name: '旧信纸', en: 'OLD LETTER', root: 65, mode: 'major', prog: [0, 2, 3, 4], bpm: 68, bars: 24, seed: 3319, bell: 0.34, hue: 20, note: '一封没寄出的信，折成了书签。' },
    { id: 'night-chart', kind: 'synth', name: '夜航星图', en: 'NIGHT CHART', root: 62, mode: 'dorian', prog: [0, 3, 0, 6], bpm: 60, bars: 24, seed: 4421, bell: 0.26, hue: 232, note: '夜里看星图，书页就是海图。' },
    { id: 'wood-tea', kind: 'synth', name: '木桌与茶', en: 'WOOD AND TEA', root: 67, mode: 'major', prog: [0, 5, 1, 4], bpm: 76, bars: 24, seed: 5531, bell: 0.18, hue: 15, note: '木桌、热茶，一段不着急的旋律。' },
    { id: 'page-wind', kind: 'synth', name: '翻页的风', en: 'PAGE WIND', root: 64, mode: 'penta', prog: [0, 3, 4, 2], bpm: 78, bars: 24, seed: 6643, bell: 0.24, hue: 160, note: '风翻过一页，停在逗号上。' },
    { id: 'moon-card', kind: 'synth', name: '月光落在索引卡上', en: 'MOON ON CARD', root: 70, mode: 'major', prog: [0, 3, 5, 4], bpm: 62, bars: 24, seed: 7759, bell: 0.36, hue: 250, note: '月光落在索引卡上，字迹发亮。' },
    { id: 'before-closing', kind: 'synth', name: '闭馆前十分钟', en: 'BEFORE CLOSING', root: 62, mode: 'minor', prog: [0, 2, 5, 4], bpm: 58, bars: 24, seed: 8867, bell: 0.20, hue: 12, note: '闭馆前十分钟，灯一盏盏关掉。' }
  ];

  var SCALES = {
    major: { name: '大调', steps: [0, 2, 4, 5, 7, 9, 11] },
    minor: { name: '小调', steps: [0, 2, 3, 5, 7, 8, 10] },
    dorian: { name: '多利亚', steps: [0, 2, 3, 5, 7, 9, 10] },
    penta: { name: '五声', steps: [0, 2, 4, 7, 9] }
  };

  /* 播放模式：列表循环 / 随机播放 / 单曲循环 / 自定义歌单 */
  var PLAY_MODES = {
    'repeat-all': '列表循环',
    'shuffle': '随机播放',
    'repeat-one': '单曲循环',
    'custom': '自定义歌单'
  };
  var MODE_ORDER = ['repeat-all', 'shuffle', 'repeat-one', 'custom'];

  /* 自定义歌单内部的顺序 */
  var ORDER_MODES = { 'in-order': '顺序播放', 'shuffle': '随机播放' };

  var LS_VOL = 'rm-music-vol';
  var LS_MODE = 'rm-music-mode';
  var LS_ORDER = 'rm-music-order';
  var LS_PICKS = 'rm-music-picks';
  var LS_SHUFFLE_LEGACY = 'rm-music-shuffle';

  /* 自定义歌单默认放全部「收录曲」（用户给的 mp3），合成曲不进默认歌单 */
  var DEFAULT_PICKS = TRACKS.filter(function (t) { return t.kind === 'file'; }).map(function (t) { return t.id; });

  var LOOKAHEAD = 0.8;      /* 提前排多少秒的音符 */
  var TICK_MS = 180;        /* 调度器间隔 */
  var UI_MS = 250;          /* 界面刷新间隔 */
  var TAIL_MS = 900;        /* 合成曲放完到下一支的呼吸 */
  var FILE_TAIL_MS = 350;   /* 收录曲放完到下一支的呼吸 */

  /* ====================================================================
   * 小工具
   * ==================================================================== */
  function clamp(n, a, b) { return n < a ? a : (n > b ? b : n); }

  function mulberry32(a) {
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function freqOf(midi) { return 440 * Math.pow(2, (midi - 69) / 12); }

  function fmtTime(sec) {
    if (!isFinite(sec) || sec < 0) sec = 0;
    sec = Math.floor(sec);
    var m = Math.floor(sec / 60);
    var s = sec % 60;
    return m + ':' + (s < 10 ? '0' : '') + s;
  }

  /* 调式音阶：级数 → 半音数（允许超过一个八度） */
  function degreeToSemitone(scale, degree) {
    var st = SCALES[scale].steps;
    var oct = Math.floor(degree / st.length);
    return st[((degree % st.length) + st.length) % st.length] + oct * 12;
  }

  /* 一个三和弦（按调式三度叠置），返回相对主音的半音偏移 */
  function chordOf(scale, degree) {
    return [0, 2, 4].map(function (k) { return degreeToSemitone(scale, degree + k); });
  }

  /* ====================================================================
   * 状态
   * ==================================================================== */
  var dock = null;           /* 底部播放条 [data-music-dock] */
  var panel = null;          /* 播放详情 [data-music-panel] */
  var el = {};               /* 需要改写的 DOM 节点 */
  var ctx = null;
  var master = null;
  var analyser = null;
  var levelBuf = null;
  var comp = null;
  var bus = null;
  var wetIn = null;
  var voices = [];
  var timer = null;
  var finishTimer = null;
  var fileGain = null;       /* 收录曲的衰减：商业母带比合成曲响得多，压到同一档 */
  var audioEl = null;        /* 收录曲的 <audio> */
  var audioNode = null;      /* 收录曲接进 Web Audio 的节点 */
  var audioRouted = false;
  var fileToken = 0;         /* 切歌计数：晚到的下载结果对不上号就丢掉 */
  var pendingSeek = -1;      /* 等整首下完后要跳到的比例（0–1） */
  var uiTimer = null;
  var notice = '';           /* 播放条上的临时提示 */
  var noticeTimer = null;
  var lastFocus = null;      /* 打开详情前的焦点，关掉时还回去 */

  var state = {
    playing: false,
    index: -1,
    history: [],
    volume: 0.55,
    mode: 'shuffle',
    order: 'in-order',
    picks: DEFAULT_PICKS.slice(),
    bag: [],
    bagSig: '',
    panelOpen: false,
    scrubbing: false,
    ctxCreated: false,
    blob: null             /* 整首下载后的 blob 缓存：{ id, url }，只留当前一首 */
  };

  var run = {
    rng: null,
    spb: 0.833,
    totalSteps: 0,
    step: 0,
    nextTime: 0,
    startedAt: 0,
    duration: 0,
    melStep: 3,
    finishing: false
  };

  /* ====================================================================
   * 音频图
   * ==================================================================== */
  function supported() {
    return !!(window.AudioContext || window.webkitAudioContext);
  }

  function buildImpulse(seconds, decay) {
    var rate = ctx.sampleRate;
    var len = Math.max(1, Math.floor(rate * seconds));
    var buf = ctx.createBuffer(2, len, rate);
    for (var ch = 0; ch < 2; ch++) {
      var d = buf.getChannelData(ch);
      for (var i = 0; i < len; i++) {
        d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, decay);
      }
    }
    return buf;
  }

  function ensureCtx() {
    if (!supported()) return false;
    if (ctx) return true;
    try {
      var Ctor = window.AudioContext || window.webkitAudioContext;
      ctx = new Ctor();

      comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -18;
      comp.knee.value = 24;
      comp.ratio.value = 3;
      comp.attack.value = 0.006;
      comp.release.value = 0.28;
      comp.connect(ctx.destination);

      master = ctx.createGain();
      master.gain.value = 0.0001;

      /* 分析器只用来读电平（自动化测试证明"真的在响"），不参与听感 */
      analyser = ctx.createAnalyser();
      analyser.fftSize = 1024;
      levelBuf = new Float32Array(analyser.fftSize);
      master.connect(analyser);
      analyser.connect(comp);

      bus = ctx.createGain();
      bus.gain.value = 1;
      bus.connect(master);

      /* 收录曲走自己的增益：320kbps 母带的平均电平比现场合成高一个数量级，
         不压一下的话切歌会突然变响（0.26 ≈ 让两者听感接近） */
      fileGain = ctx.createGain();
      fileGain.gain.value = 0.26;
      fileGain.connect(master);

      /* 混响支路：噪声卷积会让高频发"沙"，先低通再进卷积 */
      wetIn = ctx.createGain();
      wetIn.gain.value = 0.30;
      var lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 3000;
      var conv = ctx.createConvolver();
      conv.buffer = buildImpulse(2.2, 2.6);
      wetIn.connect(lp);
      lp.connect(conv);
      conv.connect(master);
      bus.connect(wetIn);

      state.ctxCreated = true;
      return true;
    } catch (e) {
      ctx = null;
      return false;
    }
  }

  /* 实时电平（RMS）：只给测试与调试看 */
  function readLevel() {
    if (!analyser || !levelBuf) return 0;
    analyser.getFloatTimeDomainData(levelBuf);
    var sum = 0;
    for (var i = 0; i < levelBuf.length; i++) sum += levelBuf[i] * levelBuf[i];
    return Math.sqrt(sum / levelBuf.length);
  }

  function effVolume() {
    /* 听感线性：0.55 ≈ 日常音量；上限给压缩器留余量 */
    return Math.pow(clamp(state.volume, 0, 1), 1.1) * 1.25;
  }

  function applyVolume(now) {
    if (master && now !== undefined) {
      var v = effVolume();
      master.gain.cancelScheduledValues(now);
      master.gain.setTargetAtTime(v < 0.001 ? 0.0001 : v, now, 0.06);
    }
    /* 没接进 Web Audio 图的 <audio>（老浏览器兜底）直接调元素音量 */
    if (audioEl && !audioRouted) {
      try { audioEl.volume = clamp(state.volume, 0, 1); } catch (e) { /* 忽略 */ }
    }
  }

  function trackVoice(osc) {
    voices.push(osc);
    osc.onended = function () {
      var i = voices.indexOf(osc);
      if (i >= 0) voices.splice(i, 1);
    };
  }

  function killVoices(when) {
    var list = voices.slice();
    voices.length = 0;
    for (var i = 0; i < list.length; i++) {
      try { list[i].stop(when); } catch (e) { /* 已经停了 */ }
    }
  }

  /* ---------------- 音色 ---------------- */
  /* 钢琴/钢片琴：三角波 + 高八度正弦泛音，快起音、指数衰减 */
  function tonePiano(t, midi, dur, peak) {
    if (!ctx) return;
    var f = freqOf(midi);
    var out = ctx.createGain();
    var lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(clamp(f * 7, 900, 5200), t);
    lp.frequency.exponentialRampToValueAtTime(clamp(f * 2.2, 600, 2400), t + Math.min(0.9, dur));

    var o1 = ctx.createOscillator();
    o1.type = 'triangle';
    o1.frequency.setValueAtTime(f, t);

    var o2 = ctx.createOscillator();
    o2.type = 'sine';
    o2.frequency.setValueAtTime(f * 2, t);
    var g2 = ctx.createGain();
    g2.gain.value = 0.26;

    o1.connect(lp);
    o2.connect(g2);
    g2.connect(lp);
    lp.connect(out);
    out.connect(bus);

    peak = Math.min(peak, 0.22);
    out.gain.setValueAtTime(0.0001, t);
    out.gain.linearRampToValueAtTime(peak, t + 0.012);
    out.gain.exponentialRampToValueAtTime(peak * 0.34, t + Math.min(dur * 0.4, 0.5));
    out.gain.exponentialRampToValueAtTime(0.0006, t + dur);

    o1.start(t);
    o2.start(t);
    o1.stop(t + dur + 0.08);
    o2.stop(t + dur + 0.08);
    trackVoice(o1);
    trackVoice(o2);
  }

  /* 弦乐垫：两个微失谐锯齿，慢起音慢收 */
  function tonePad(t, midi, dur) {
    if (!ctx) return;
    var f = freqOf(midi);
    var out = ctx.createGain();
    var lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(760, t);
    lp.Q.value = 0.5;

    var a = ctx.createOscillator();
    a.type = 'sawtooth';
    a.frequency.setValueAtTime(f, t);
    a.detune.setValueAtTime(-7, t);

    var b = ctx.createOscillator();
    b.type = 'sawtooth';
    b.frequency.setValueAtTime(f, t);
    b.detune.setValueAtTime(7, t);

    var lvl = ctx.createGain();
    lvl.gain.value = 0.5;
    a.connect(lvl);
    b.connect(lvl);
    lvl.connect(lp);
    lp.connect(out);
    out.connect(bus);

    var peak = 0.040;
    var attack = Math.min(1.5, dur * 0.4);
    out.gain.setValueAtTime(0.0001, t);
    out.gain.linearRampToValueAtTime(peak, t + attack);
    out.gain.setTargetAtTime(0.0001, t + Math.max(attack, dur - 1.1), 0.55);

    a.start(t);
    b.start(t);
    a.stop(t + dur + 1.8);
    b.stop(t + dur + 1.8);
    trackVoice(a);
    trackVoice(b);
  }

  /* 低音：正弦，温和起音 */
  function toneBass(t, midi, dur) {
    if (!ctx) return;
    var f = freqOf(midi);
    var out = ctx.createGain();
    var lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 320;

    var o = ctx.createOscillator();
    o.type = 'sine';
    o.frequency.setValueAtTime(f, t);
    o.connect(lp);
    lp.connect(out);
    out.connect(bus);

    out.gain.setValueAtTime(0.0001, t);
    out.gain.linearRampToValueAtTime(0.11, t + 0.035);
    out.gain.exponentialRampToValueAtTime(0.058, t + Math.min(dur * 0.5, 0.6));
    out.gain.exponentialRampToValueAtTime(0.0006, t + dur);

    o.start(t);
    o.stop(t + dur + 0.06);
    trackVoice(o);
  }

  /* 铃：高音稀疏点缀 */
  function toneBell(t, midi) {
    if (!ctx) return;
    var f = freqOf(midi);
    var out = ctx.createGain();
    var o1 = ctx.createOscillator();
    o1.type = 'sine';
    o1.frequency.setValueAtTime(f, t);
    var o2 = ctx.createOscillator();
    o2.type = 'sine';
    o2.frequency.setValueAtTime(f * 2.76, t);
    var g2 = ctx.createGain();
    g2.gain.value = 0.18;
    o1.connect(out);
    o2.connect(g2);
    g2.connect(out);
    out.connect(bus);

    out.gain.setValueAtTime(0.0001, t);
    out.gain.linearRampToValueAtTime(0.058, t + 0.008);
    out.gain.exponentialRampToValueAtTime(0.0004, t + 1.9);

    o1.start(t);
    o2.start(t);
    o1.stop(t + 2);
    o2.stop(t + 2);
    trackVoice(o1);
    trackVoice(o2);
  }
  /* ====================================================================
   * 谱曲：把半拍网格上的每一格变成声音
   *
   * 旋律用 rng 随机游走，同一支曲子每次播放都一样。stepRand() 只推进随机状态、
   * 不发声——所以拖动进度条时，可以从头空跑一遍把旋律状态追到同一格。
   * ==================================================================== */
  function stepRand(i) {
    var tr = TRACKS[state.index];
    var out = { mel: -1, bell: -1 };
    if (!tr || tr.kind !== 'synth' || !run.rng) return out;
    var rng = run.rng;

    /* 旋律：随机游走，音程不超过两度，避免跳来跳去 */
    if (rng() < 0.42) {
      var move = rng() < 0.74 ? (rng() < 0.5 ? -1 : 1) : (rng() < 0.5 ? -2 : 2);
      run.melStep = clamp(run.melStep + move, 0, 11);
      out.mel = tr.root + 12 + degreeToSemitone(tr.mode, run.melStep);
    }
    /* 铃：小节后半段偶尔落一颗星（注意 rng 的短路，fast-forward 才追得准） */
    if (i % 8 === 5 && rng() < tr.bell * 0.55) {
      out.bell = tr.root + 24 + degreeToSemitone(tr.mode, run.melStep + 2);
    }
    return out;
  }

  function playStep(i, t) {
    var tr = TRACKS[state.index];
    if (!tr || tr.kind !== 'synth') return;
    var stepsPerBar = 8;                      /* 4 拍，每拍两个半拍 */
    var beatInBar = i % stepsPerBar;
    var bar = Math.floor(i / stepsPerBar);
    var degree = tr.prog[bar % tr.prog.length];
    var chord = chordOf(tr.mode, degree);
    var barStart = beatInBar === 0;

    /* 每小节：弦乐垫 + 两次低音 */
    if (barStart) {
      for (var k = 0; k < chord.length; k++) {
        tonePad(t + k * 0.02, tr.root + chord[k], run.spb * 3.9);
      }
      toneBass(t, tr.root - 12 + chord[0], run.spb * 1.9);
    }
    if (beatInBar === 4) {
      toneBass(t, tr.root - 12 + chord[0], run.spb * 1.8);
    }

    /* 琶音：每半拍一个和弦音，高八度，弱拍轻一点 */
    var arpIdx = (i + bar) % chord.length;
    var arpOct = (beatInBar >= 4) ? 12 : 0;
    tonePiano(t, tr.root + chord[arpIdx] + arpOct, run.spb * 1.5, barStart ? 0.075 : 0.05);

    var plan = stepRand(i);
    if (plan.mel >= 0) tonePiano(t, plan.mel, run.spb * 2.3, 0.10);
    if (plan.bell >= 0) toneBell(t, plan.bell);
  }

  function schedule() {
    if (!ctx || !state.playing) return;
    var now = ctx.currentTime;
    var guard = 0;
    while (run.nextTime < now + LOOKAHEAD && guard++ < 64) {
      if (run.step >= run.totalSteps) {
        finishTrack();
        return;
      }
      playStep(run.step, run.nextTime);
      run.step += 1;
      run.nextTime += run.spb * 0.5;
    }
  }

  function startScheduler() {
    if (timer) return;
    timer = setInterval(schedule, TICK_MS);
  }

  function stopScheduler() {
    if (timer) { clearInterval(timer); timer = null; }
  }

  /* ====================================================================
   * 收录曲：<audio> → Web Audio（音量与电平走同一条链路）
   * ==================================================================== */
  function stopFile() {
    fileToken += 1;
    pendingSeek = -1;
    if (!audioEl) return;
    try { audioEl.pause(); } catch (e) { /* 忽略 */ }
    audioEl.removeEventListener('ended', onFileEnded);
    audioEl.removeEventListener('error', onFileError);
    try { audioEl.removeAttribute('src'); audioEl.load(); } catch (e) { /* 忽略 */ }
    if (audioNode) {
      try { audioNode.disconnect(); } catch (e) { /* 忽略 */ }
      audioNode = null;
    }
    audioEl = null;
    audioRouted = false;
  }

  function onFileEnded() {
    finishTrack();
  }

  function onFileError() {
    noticeText('这首曲子暂时读不到，先换下一支');
    /* 自动跳过坏掉的文件，别把播放卡死 */
    setTimeout(function () {
      if (state.playing) {
        var i = nextIndex(false);
        if (i >= 0) goto(i);
      }
    }, 900);
  }

  function startFile(tr) {
    if (!ctx) return;
    var node = new Audio();
    node.preload = 'auto';
    node.loop = false;
    /* 之前拖过进度、整首已经下完的曲子直接用 blob（可随意 seek），
       否则先用站内地址流式播放 */
    var cached = state.blob && state.blob.id === tr.id ? state.blob.url : '';
    node.src = cached || tr.src;
    audioEl = node;
    try {
      audioNode = ctx.createMediaElementSource(node);
      audioNode.connect(fileGain);
      audioRouted = true;
    } catch (e) {
      audioRouted = false;
    }
    applyVolume(ctx.currentTime);
    node.addEventListener('ended', onFileEnded);
    node.addEventListener('error', onFileError);
    node.addEventListener('loadedmetadata', function () {
      if (node.duration && isFinite(node.duration)) {
        run.duration = node.duration;
        paint();
      }
    });
    run.duration = tr.dur || 0;
    run.startedAt = ctx.currentTime;
    run.step = 0;
    run.totalSteps = 0;
    var p = node.play();
    if (p && p.catch) {
      p.catch(function () {
        noticeText('浏览器拦住了播放，再点一下「播放」');
      });
    }
  }

  /* --------------------------------------------------------------------
   * Cloudflare Pages 的静态资源不支持 HTTP Range，<audio>.seekable 是空的，
   * 直接改 currentTime 会退回开头。这里的兜底：把整首 fetch 下来换成 blob URL
   * （本地 Blob 没有分段限制），换源时保留播放位置，之后再拖就是即时的。
   * GitHub Pages / 本地 Range 服务器支持 206，就完全不会走这条路。
   * -------------------------------------------------------------------- */
  function upgradeFile(tr, ratio) {
    if (state.blob && state.blob.id === tr.id) {
      if (audioEl) {
        try { audioEl.currentTime = clamp(ratio, 0, 0.999) * (audioEl.duration || run.duration || 1); } catch (e) { /* 忽略 */ }
        paint();
      }
      return;
    }
    if (pendingSeek >= 0) { pendingSeek = ratio; return; }

    var token = ++fileToken;
    pendingSeek = ratio;
    noticeText('这首要整首下完才能拖，稍等一下');
    paint();

    if (!window.fetch) { pendingSeek = -1; noticeText('这个浏览器不能预下曲子，先不能拖'); return; }

    /* no-store：媒体元素正在以流式下载同一地址，fetch 若走 HTTP 缓存会排队等它下完
       （Chrome 的媒体缓存条目写完才可读），no-store 直接另开一条请求。 */
    fetch(tr.src, { cache: 'no-store' })
      .then(function (res) {
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.blob();
      })
      .then(function (blob) {
        if (token !== fileToken) return;           /* 已经切歌了 */
        if (state.blob) { try { URL.revokeObjectURL(state.blob.url); } catch (e) { /* 忽略 */ } }
        state.blob = { id: tr.id, url: URL.createObjectURL(blob) };
        var node = audioEl;
        var stillThis = node && state.index >= 0 && TRACKS[state.index].id === tr.id;
        if (!stillThis) { pendingSeek = -1; return; }

        var at = node.currentTime || 0;
        var wasPlaying = state.playing && !node.paused;
        var wanted = pendingSeek;
        pendingSeek = -1;

        var onMeta = function () {
          node.removeEventListener('loadedmetadata', onMeta);
          try { node.currentTime = at; } catch (e) { /* 忽略 */ }
          if (wanted >= 0 && node.duration && isFinite(node.duration)) {
            try { node.currentTime = clamp(wanted, 0, 0.999) * node.duration; } catch (e) { /* 忽略 */ }
          }
          if (wasPlaying) {
            var p = node.play();
            if (p && p.catch) p.catch(function () { /* 手势已被记过，忽略 */ });
          }
          noticeText('这首已经下完，现在可以拖进度了');
          paint();
        };
        node.addEventListener('loadedmetadata', onMeta);
        node.src = state.blob.url;
        node.load();
      })
      .catch(function () {
        if (token !== fileToken) return;
        pendingSeek = -1;
        noticeText('这首曲子下载不下来，先拖不了进度');
        paint();
      });
  }

  /* ====================================================================
   * 播放控制
   * ==================================================================== */
  function clearFinish() {
    if (finishTimer) { clearTimeout(finishTimer); finishTimer = null; }
  }

  function resetRun(tr) {
    run.rng = mulberry32(tr.seed);
    run.spb = 60 / tr.bpm;
    run.totalSteps = tr.bars * 8;
    run.duration = run.totalSteps * run.spb * 0.5;
    run.step = 0;
    run.melStep = 2 + Math.floor(run.rng() * 3);
    run.startedAt = ctx.currentTime + 0.12;
    run.nextTime = run.startedAt;
    run.finishing = false;
  }

  function startTrack(index) {
    var tr = TRACKS[index];
    if (!tr || !ctx) return;
    stopScheduler();
    clearFinish();
    stopFile();
    killVoices(ctx.currentTime + 0.03);
    state.index = index;
    applyVolume(ctx.currentTime);
    if (tr.kind === 'file') {
      startFile(tr);
    } else {
      resetRun(tr);
      startScheduler();
      schedule();
    }
    paint();
  }

  function finishTrack() {
    if (run.finishing) return;
    run.finishing = true;
    stopScheduler();
    var tr = TRACKS[state.index];
    var tail = tr && tr.kind === 'file' ? FILE_TAIL_MS : TAIL_MS;
    finishTimer = setTimeout(function () {
      finishTimer = null;
      if (!state.playing) return;
      var i = autoNextIndex();
      if (i >= 0) goto(i);
      else { pause(); noticeText('自定义歌单还没选歌'); }
    }, tail);
  }

  /* ---------------- 队列：列表 / 随机 / 自定义 ---------------- */
  function allIndices() {
    var out = [];
    for (var i = 0; i < TRACKS.length; i++) out.push(i);
    return out;
  }

  function pickIndices() {
    var out = [];
    for (var i = 0; i < TRACKS.length; i++) {
      if (state.picks.indexOf(TRACKS[i].id) >= 0) out.push(i);
    }
    return out;
  }

  function currentPool() {
    return state.mode === 'custom' ? pickIndices() : allIndices();
  }

  function shufflePool(pool) {
    var arr = pool.slice();
    for (var i = arr.length - 1; i > 0; i--) {
      var j = Math.floor(Math.random() * (i + 1));
      var t = arr[i]; arr[i] = arr[j]; arr[j] = t;
    }
    return arr;
  }

  function isShuffling() {
    return state.mode === 'shuffle' || (state.mode === 'custom' && state.order === 'shuffle');
  }

  /* 自动接下一支：单曲循环就重放本支 */
  function autoNextIndex() {
    if (state.mode === 'repeat-one' && state.index >= 0) return state.index;
    return nextIndex(false);
  }

  /* 切下一支：manual = 用户按的「下一首」（自定义/随机里同样换一支） */
  function nextIndex(manual) {
    var pool = currentPool();
    if (!pool.length) return -1;

    if (isShuffling()) {
      var sig = state.mode + '|' + pool.join(',');
      if (state.bagSig !== sig) { state.bag = []; state.bagSig = sig; }
      if (!state.bag.length) {
        var arr = shufflePool(pool);
        var at = arr.indexOf(state.index);
        if (at >= 0 && arr.length > 1) { arr.splice(at, 1); arr.push(state.index); }
        state.bag = arr;
      }
      var next = state.bag.shift();
      if ((next === undefined || (next === state.index && state.bag.length))) {
        if (next === state.index) state.bag.push(next);
        next = state.bag.shift();
      }
      return next === undefined ? pool[0] : next;
    }

    if (state.index < 0) return pool[0];
    var pos = pool.indexOf(state.index);
    if (pos < 0) return pool[0];
    return pool[(pos + 1) % pool.length];
  }

  function goto(index) {
    if (index < 0) return;
    if (!ensureCtx()) { showUnsupported(); return; }
    if (ctx.state === 'suspended') ctx.resume();
    if (state.index >= 0 && index !== state.index) {
      state.history.push(state.index);
      if (state.history.length > 24) state.history.shift();
    }
    state.playing = true;
    startTrack(index);
    paint();
  }

  function play() {
    if (!supported()) { showUnsupported(); return; }
    if (state.mode === 'custom' && !pickIndices().length) {
      noticeText('自定义歌单还没选歌，先勾一首');
      return;
    }
    if (!ensureCtx()) { showUnsupported(); return; }
    if (ctx.state === 'suspended') ctx.resume();
    if (state.index < 0) {
      var first = nextIndex(true);
      state.index = first < 0 ? 0 : first;
    }
    state.playing = true;
    applyVolume(ctx.currentTime);

    var tr = TRACKS[state.index];
    if (tr && tr.kind === 'file') {
      if (audioEl) {
        var p = audioEl.play();
        if (p && p.catch) p.catch(function () { noticeText('浏览器拦住了播放，再点一下「播放」'); });
        paint();
      } else {
        startTrack(state.index);
      }
    } else if (run.finishing || !run.startedAt || run.step >= run.totalSteps) {
      startTrack(state.index);
    } else {
      /* 暂停后接着放：从当前 run 的位置继续，不重头来 */
      if (run.nextTime < ctx.currentTime) run.nextTime = ctx.currentTime + 0.02;
      startScheduler();
      schedule();
      paint();
    }
  }

  function pause() {
    state.playing = false;
    run.finishing = false;
    clearFinish();
    stopScheduler();
    if (audioEl) { try { audioEl.pause(); } catch (e) { /* 忽略 */ } }
    if (ctx && ctx.state === 'running') ctx.suspend();
    paint();
  }

  function toggle() {
    if (state.playing) pause();
    else play();
  }

  function next() {
    var i = nextIndex(true);
    if (i < 0) { noticeText('自定义歌单还没选歌'); return; }
    goto(i);
  }

  function prev() {
    var i;
    if (state.history.length) {
      i = state.history.pop();
    } else {
      var pool = currentPool();
      if (!pool.length) pool = allIndices();
      var pos = pool.indexOf(state.index);
      i = pos <= 0 ? pool[pool.length - 1] : pool[pos - 1];
    }
    goto(i);
  }

  /* 拖进度条：收录曲改 currentTime；合成曲重排到那一格（旋律状态一起追过去） */
  function seekTo(ratio) {
    ratio = clamp(Number(ratio) || 0, 0, 1);
    var tr = TRACKS[state.index];
    if (!tr) return;

    if (tr.kind === 'file') {
      if (!audioEl) { if (state.index >= 0) startTrack(state.index); return; }
      /* 注意：不支持 Range 的服务器也可能给一个 end=0 的空 seekable 区间，
         必须看 end 而不是只看 length，否则会把 currentTime 设回 0。 */
      var seekEnd = audioEl.seekable && audioEl.seekable.length
        ? audioEl.seekable.end(audioEl.seekable.length - 1) : 0;
      if (seekEnd > 0 && isFinite(audioEl.duration) && audioEl.duration > 0) {
        try { audioEl.currentTime = ratio * audioEl.duration; } catch (e) { /* 忽略 */ }
        paint();
        return;
      }
      /* 服务器不支持 206 分段读取：先整首下完再拖 */
      upgradeFile(tr, ratio);
      return;
    }

    if (!ctx || !run.totalSteps) return;
    var target = clamp(Math.floor(ratio * run.totalSteps), 0, run.totalSteps - 1);
    stopScheduler();
    clearFinish();
    killVoices(ctx.currentTime + 0.02);
    run.rng = mulberry32(tr.seed);
    run.melStep = 2 + Math.floor(run.rng() * 3);
    for (var i = 0; i < target; i++) stepRand(i);
    run.step = target;
    run.startedAt = ctx.currentTime - target * run.spb * 0.5;
    run.nextTime = ctx.currentTime + 0.05;
    run.finishing = false;
    if (state.playing) { startScheduler(); schedule(); }
    paint();
  }

  function setVolume(v01) {
    state.volume = clamp(Number(v01) || 0, 0, 1);
    try { localStorage.setItem(LS_VOL, String(state.volume)); } catch (e) { /* 隐私模式 */ }
    if (ctx) applyVolume(ctx.currentTime);
    paintVolume();
  }

  function setMode(mode) {
    if (!PLAY_MODES[mode]) mode = 'shuffle';
    state.mode = mode;
    state.bag = [];
    state.bagSig = '';
    try { localStorage.setItem(LS_MODE, mode); } catch (e) { /* 隐私模式 */ }
    paint();
  }

  /* 自定义歌单：勾选哪些曲子（至少留一首） */
  function setCustomPicks(ids) {
    var next = [];
    for (var i = 0; i < TRACKS.length; i++) {
      if (ids.indexOf(TRACKS[i].id) >= 0 && next.indexOf(TRACKS[i].id) < 0) next.push(TRACKS[i].id);
    }
    if (!next.length) return false;
    state.picks = next;
    state.bag = [];
    state.bagSig = '';
    savePicks();
    paint();
    return true;
  }

  function togglePick(id, on) {
    var ids = state.picks.slice();
    var at = ids.indexOf(id);
    if (on && at < 0) ids.push(id);
    if (!on && at >= 0) ids.splice(at, 1);
    if (!ids.length) {
      noticeText('至少留一首曲子');
      paint();
      return false;
    }
    return setCustomPicks(ids);
  }

  function setCustomOrder(order) {
    state.order = ORDER_MODES[order] ? order : 'in-order';
    state.bag = [];
    state.bagSig = '';
    try { localStorage.setItem(LS_ORDER, state.order); } catch (e) { /* 隐私模式 */ }
    paint();
  }

  /* 兼容老接口：true = 随机播放，false = 列表循环 */
  function setShuffle(on) {
    setMode(on ? 'shuffle' : 'repeat-all');
  }

  function noticeText(msg) {
    notice = msg;
    if (noticeTimer) clearTimeout(noticeTimer);
    noticeTimer = setTimeout(function () {
      noticeTimer = null;
      notice = '';
      paint();
    }, 2600);
    paint();
  }

  /* ====================================================================
   * 界面：注入播放条与播放详情
   * ==================================================================== */
  var SVG = {
    play: '<svg class="music-ico music-ico--play" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M8.5 5.6 18 12l-9.5 6.4V5.6Z" stroke-linejoin="round"/></svg>',
    pause: '<svg class="music-ico music-ico--pause" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M9 5.5v13M15 5.5v13" stroke-linecap="round"/></svg>',
    prev: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M18 6v12L9 12l9-6Z" stroke-linejoin="round"/><path d="M6 6v12" stroke-linecap="round"/></svg>',
    next: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M6 6v12l9-6-9-6Z" stroke-linejoin="round"/><path d="M18 6v12" stroke-linecap="round"/></svg>',
    chev: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path d="m6 15 6-6 6 6" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    close: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" stroke-linecap="round"/></svg>',
    tick: '<svg class="music-pick__tick" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" aria-hidden="true"><path d="m5 12 4.5 4.5L19 7" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    caret: '<svg class="ico music-mode__caret" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="m7 10 5 5 5-5" stroke-linecap="round" stroke-linejoin="round"/></svg>'
  };

  function pad2(n) { return (n < 10 ? '0' : '') + n; }

  function dockHtml() {
    return '<aside class="music-dock" data-music-dock aria-label="灯下音乐">' +
      '<div class="music-dock__bar">' +
        '<button type="button" class="music-dock__main" data-music-open aria-haspopup="dialog" aria-expanded="false" aria-controls="musicPlayer">' +
          '<span class="music-dock__disc" aria-hidden="true">' +
            '<span class="music-dock__groove"></span>' +
            '<span class="music-dock__label"></span>' +
          '</span>' +
          '<span class="music-dock__text">' +
            '<span class="music-dock__track" data-music-track>这一页，还很安静</span>' +
            '<span class="music-dock__meta" data-music-meta>' + TRACKS.length + ' 支曲子 · 默认静音</span>' +
          '</span>' +
          '<span class="music-dock__chev" aria-hidden="true">' + SVG.chev + '</span>' +
        '</button>' +
        '<div class="music-dock__acts">' +
          '<button type="button" class="music-dock__btn" data-music-prev aria-label="上一首">' + SVG.prev + '</button>' +
          '<button type="button" class="music-dock__btn music-dock__btn--play" data-music-play aria-pressed="false" aria-label="播放">' + SVG.play + SVG.pause + '</button>' +
          '<button type="button" class="music-dock__btn" data-music-next aria-label="下一首">' + SVG.next + '</button>' +
        '</div>' +
      '</div>' +
      '<span class="music-dock__progress" aria-hidden="true"><i class="music-dock__fill" data-music-progress></i></span>' +
      '<span class="sr-only" data-music-live aria-live="polite"></span>' +
    '</aside>';
  }

  function panelHtml() {
    var opts = '';
    for (var i = 0; i < MODE_ORDER.length; i++) {
      var m = MODE_ORDER[i];
      opts += '<option value="' + m + '"' + (m === 'shuffle' ? ' selected' : '') + '>' + PLAY_MODES[m] + '</option>';
    }
    return '<div class="music-player" id="musicPlayer" data-music-panel role="dialog" aria-modal="true" aria-labelledby="musicPlayerTitle" hidden>' +
      '<div class="music-player__scrim" data-music-close></div>' +
      '<div class="music-player__sheet" role="document">' +
        '<header class="music-player__head">' +
          '<p class="music-player__kicker" id="musicPlayerTitle">LAMPLIGHT RADIO · 灯下音乐</p>' +
          '<button type="button" class="music-player__close" data-music-close aria-label="收起播放器">' + SVG.close + '</button>' +
        '</header>' +
        '<div class="music-player__body">' +
          '<section class="music-player__stage">' +
            '<div class="music-player__cover" aria-hidden="true">' +
              '<span class="music-player__cover-groove"></span>' +
              '<span class="music-player__cover-label" data-music-cover-no>—</span>' +
            '</div>' +
            '<div class="music-player__info">' +
              '<p class="music-player__now">NOW PLAYING · 正在播放</p>' +
              '<h2 class="music-player__title" data-music-track>这一页，还很安静</h2>' +
              '<p class="music-player__meta" data-music-meta>轻音乐 · ' + TRACKS.length + ' 支曲子 · 默认静音</p>' +
              '<p class="music-player__note" data-music-note>默认不播放：点播放才会出声，音量可以随时调。</p>' +
            '</div>' +
            '<div class="music-player__seek">' +
              '<input type="range" class="music-player__range" data-music-seek min="0" max="1000" step="1" value="0" aria-label="播放进度" disabled>' +
              '<p class="music-player__times"><span data-music-elapsed>0:00</span><span data-music-duration>0:00</span></p>' +
            '</div>' +
            '<div class="music-player__controls">' +
              '<button type="button" class="music-player__btn" data-music-prev aria-label="上一首">' + SVG.prev + '</button>' +
              '<button type="button" class="music-player__btn music-player__btn--play" data-music-play aria-pressed="false" aria-label="播放">' + SVG.play + SVG.pause + '</button>' +
              '<button type="button" class="music-player__btn" data-music-next aria-label="下一首">' + SVG.next + '</button>' +
            '</div>' +
            '<div class="music-player__settings">' +
              '<label class="music-mode">' +
                '<span class="music-mode__text">模式</span>' +
                '<span class="music-mode__box">' +
                  '<select class="music-mode__select" data-music-mode aria-label="播放模式">' + opts + '</select>' +
                  SVG.caret +
                '</span>' +
              '</label>' +
              '<label class="music-vol">' +
                '<span class="music-vol__text">音量</span>' +
                '<input type="range" class="music-vol__range" data-music-volume min="0" max="100" step="1" value="55" aria-label="音量">' +
              '</label>' +
            '</div>' +
            '<div class="music-player__custom" data-music-custom hidden>' +
              '<p class="music-player__custom-title">自定义歌单 · 已选 <b data-music-custom-count>2</b> 首</p>' +
              '<div class="music-order" role="group" aria-label="自定义歌单播放顺序">' +
                '<button type="button" class="music-order__btn is-on" data-music-order="in-order" aria-pressed="true">顺序播放</button>' +
                '<button type="button" class="music-order__btn" data-music-order="shuffle" aria-pressed="false">随机播放</button>' +
              '</div>' +
              '<p class="music-player__custom-tip">在曲目单里勾选想放的歌；默认是全部收录曲。</p>' +
            '</div>' +
          '</section>' +
          '<section class="music-player__queue">' +
            '<header class="music-player__queue-head">' +
              '<p class="music-player__queue-title">曲目单 <span class="music-player__queue-count" data-music-count>' + TRACKS.length + '</span></p>' +
              '<p class="music-player__queue-hint" data-music-hint>默认静音 · 点一首开始</p>' +
            '</header>' +
            '<ol class="music-list" data-music-list aria-label="曲目单"></ol>' +
          '</section>' +
        '</div>' +
      '</div>' +
    '</div>';
  }

  function qsa(sel) { return document.querySelectorAll(sel); }

  function renderList() {
    if (!el.list) return;
    var html = '';
    for (var i = 0; i < TRACKS.length; i++) {
      var tr = TRACKS[i];
      html += '<li class="music-list__item" data-track-item="' + i + '">' +
        '<label class="music-pick" hidden>' +
          '<input type="checkbox" class="music-pick__input" data-music-pick="' + tr.id + '">' +
          '<span class="music-pick__box" aria-hidden="true">' + SVG.tick + '</span>' +
          '<span class="sr-only">把《' + tr.name + '》放进自定义歌单</span>' +
        '</label>' +
        '<button type="button" class="music-track" data-track="' + i + '" aria-pressed="false">' +
          '<span class="music-track__no">' + pad2(i + 1) + '</span>' +
          '<span class="music-track__eq" aria-hidden="true"><i></i><i></i><i></i></span>' +
          '<span class="music-track__name">' + tr.name + '</span>' +
          '<span class="music-track__tag">' + (tr.kind === 'file' ? '收录' : '合成') + '</span>' +
          '<span class="music-track__len">' + fmtTime(trackSeconds(tr)) + '</span>' +
        '</button>' +
      '</li>';
    }
    el.list.innerHTML = html;
    el.listTracks = el.list.querySelectorAll('.music-track');
    el.picks = el.list.querySelectorAll('[data-music-pick]');
    el.pickWraps = el.list.querySelectorAll('.music-pick');
  }

  function trackSeconds(tr) {
    if (!tr) return 0;
    if (tr.kind === 'file') return tr.dur || 0;
    return tr.bars * 8 * (60 / tr.bpm) * 0.5;
  }

  function currentElapsed() {
    var tr = TRACKS[state.index];
    if (!tr) return 0;
    if (tr.kind === 'file') {
      var d = run.duration || tr.dur || 0;
      return audioEl ? clamp(audioEl.currentTime || 0, 0, d) : 0;
    }
    if (!ctx) return 0;
    return clamp(ctx.currentTime - run.startedAt, 0, run.duration);
  }

  function paintVolume() {
    if (!el.volume) return;
    el.volume.value = String(Math.round(state.volume * 100));
    el.volume.style.setProperty('--vol', (state.volume * 100).toFixed(2) + '%');
  }

  function paint() {
    if (!dock) return;
    var tr = state.index >= 0 ? TRACKS[state.index] : null;
    var total = tr ? (run.duration || trackSeconds(tr)) : 0;
    var elapsed = currentElapsed();
    var pct = total ? clamp(elapsed / total, 0, 1) : 0;
    /* 整首还在下载时（不支持 Range 的服务器），进度条先停在用户拖到的位置，
       别在下载完成的几秒里自己弹回去 */
    var shown = pendingSeek >= 0 ? clamp(pendingSeek, 0, 1) : pct;
    var modeLabel = PLAY_MODES[state.mode] || PLAY_MODES.shuffle;
    var hue = tr ? tr.hue : 38;
    var i;

    dock.style.setProperty('--track-hue', String(hue));
    if (panel) panel.style.setProperty('--track-hue', String(hue));
    dock.classList.toggle('is-playing', !!state.playing);
    if (panel) panel.classList.toggle('is-playing', !!state.playing);

    var name = tr ? tr.name : '这一页，还很安静';
    if (el.dockTrack) el.dockTrack.textContent = name;
    if (el.panelTrack) el.panelTrack.textContent = name;
    if (el.dockMeta) {
      el.dockMeta.textContent = notice ||
        (tr ? ('第 ' + (state.index + 1) + ' / ' + TRACKS.length + ' 支 · ' + modeLabel)
            : (TRACKS.length + ' 支曲子 · 默认静音'));
    }
    if (el.panelMeta) {
      el.panelMeta.textContent = tr
        ? (tr.en + ' · ' + (tr.kind === 'file' ? tr.note : (tr.bpm + ' bpm · ' + SCALES[tr.mode].name)) + ' · ' + fmtTime(total))
        : ('轻音乐 · ' + TRACKS.length + ' 支曲子 · 默认静音');
    }
    if (el.panelNote) {
      el.panelNote.textContent = tr ? tr.note : '默认不播放：点播放才会出声，音量可以随时调。';
    }
    if (el.coverNo) el.coverNo.textContent = tr ? pad2(state.index + 1) : '—';

    var hint;
    if (notice) hint = notice;
    else if (state.mode === 'custom') hint = '自定义 · 已选 ' + pickIndices().length + ' 首 · ' + ORDER_MODES[state.order];
    else hint = state.playing ? ('正在播放 · ' + modeLabel) : '默认静音 · 点一首开始';
    if (el.hint) el.hint.textContent = hint;

    for (i = 0; i < el.playBtns.length; i++) {
      el.playBtns[i].setAttribute('aria-pressed', state.playing ? 'true' : 'false');
      el.playBtns[i].setAttribute('aria-label', state.playing ? '暂停' : '播放');
    }

    if (el.dockFill) el.dockFill.style.width = (shown * 100).toFixed(2) + '%';
    if (el.elapsed) el.elapsed.textContent = fmtTime(shown * total);
    if (el.duration) el.duration.textContent = fmtTime(total);
    if (el.seek) {
      if (!state.scrubbing) {
        el.seek.value = String(Math.round(shown * 1000));
        el.seek.style.setProperty('--seek', (shown * 100).toFixed(2) + '%');
      }
      el.seek.disabled = !tr;
    }

    if (el.mode && el.mode.value !== state.mode) el.mode.value = state.mode;
    if (el.custom) el.custom.hidden = state.mode !== 'custom';
    if (el.customCount) el.customCount.textContent = String(pickIndices().length);
    for (i = 0; i < el.orderBtns.length; i++) {
      var on = el.orderBtns[i].getAttribute('data-music-order') === state.order;
      el.orderBtns[i].setAttribute('aria-pressed', on ? 'true' : 'false');
      el.orderBtns[i].classList.toggle('is-on', on);
    }

    var customMode = state.mode === 'custom';
    for (i = 0; i < el.pickWraps.length; i++) el.pickWraps[i].hidden = !customMode;
    for (i = 0; i < el.listTracks.length; i++) {
      el.listTracks[i].setAttribute('aria-pressed', i === state.index ? 'true' : 'false');
    }
    for (i = 0; i < el.picks.length; i++) {
      el.picks[i].checked = state.picks.indexOf(el.picks[i].getAttribute('data-music-pick')) >= 0;
    }
    if (el.open) el.open.setAttribute('aria-expanded', state.panelOpen ? 'true' : 'false');
    if (el.live) {
      el.live.textContent = tr
        ? (state.playing ? ('正在播放 ' + tr.name) : ('已暂停 ' + tr.name))
        : '灯下音乐，默认静音';
    }
  }

  function tickUi() {
    if (!state.playing || !ctx || !dock) return;
    var tr = TRACKS[state.index];
    if (!tr) return;
    var total = run.duration || trackSeconds(tr);
    var elapsed = currentElapsed();
    var pct = total ? clamp(elapsed / total, 0, 1) : 0;
    var shown = pendingSeek >= 0 ? clamp(pendingSeek, 0, 1) : pct;
    if (el.dockFill) el.dockFill.style.width = (shown * 100).toFixed(2) + '%';
    if (!state.scrubbing) {
      if (el.seek) {
        el.seek.value = String(Math.round(shown * 1000));
        el.seek.style.setProperty('--seek', (shown * 100).toFixed(2) + '%');
      }
      if (el.elapsed) el.elapsed.textContent = fmtTime(shown * total);
      if (el.duration) el.duration.textContent = fmtTime(total);
    }
  }

  function showUnsupported() {
    for (var i = 0; i < el.playBtns.length; i++) {
      el.playBtns[i].disabled = true;
      el.playBtns[i].setAttribute('aria-disabled', 'true');
    }
    noticeText('这个浏览器放不出声音，换一个试试');
  }

  /* ---------------- 打开 / 收起详情 ---------------- */
  var prevOverflow = null;

  function syncScrollLock(on) {
    if (on) {
      if (prevOverflow === null) {
        prevOverflow = {
          html: document.documentElement.style.overflow,
          body: document.body.style.overflow
        };
      }
      document.documentElement.style.overflow = 'hidden';
      document.body.style.overflow = 'hidden';
      if (dock) dock.setAttribute('aria-hidden', 'true');
    } else if (prevOverflow !== null) {
      document.documentElement.style.overflow = prevOverflow.html;
      document.body.style.overflow = prevOverflow.body;
      prevOverflow = null;
      if (dock) dock.removeAttribute('aria-hidden');
    }
  }

  function focusables() {
    var nodes = panel.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])');
    var out = [];
    for (var i = 0; i < nodes.length; i++) {
      if (!nodes[i].disabled && nodes[i].offsetParent !== null) out.push(nodes[i]);
    }
    return out;
  }

  function onKeydown(e) {
    if (e.key === 'Escape' || e.key === 'Esc') {
      e.preventDefault();
      closePanel();
      return;
    }
    if (e.key !== 'Tab') return;
    var f = focusables();
    if (!f.length) return;
    var first = f[0];
    var last = f[f.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  }

  function openPanel() {
    if (!panel || state.panelOpen) return;
    state.panelOpen = true;
    lastFocus = document.activeElement;
    panel.hidden = false;
    /* 先让浏览器算一帧，再上 is-open，过渡才会真的播 */
    void panel.offsetWidth;
    panel.classList.add('is-open');
    document.documentElement.classList.add('is-music-open');
    syncScrollLock(true);
    paint();
    var close = panel.querySelector('.music-player__close');
    if (close) setTimeout(function () { try { close.focus(); } catch (e) { /* 忽略 */ } }, 60);
    document.addEventListener('keydown', onKeydown, true);
  }

  function closePanel() {
    if (!panel || !state.panelOpen) return;
    state.panelOpen = false;
    panel.classList.remove('is-open');
    document.documentElement.classList.remove('is-music-open');
    syncScrollLock(false);
    document.removeEventListener('keydown', onKeydown, true);
    if (lastFocus && lastFocus.focus) { try { lastFocus.focus(); } catch (e) { /* 忽略 */ } }
    paint();
    setTimeout(function () {
      if (!state.panelOpen && panel) panel.hidden = true;
    }, 340);
  }

  function measureDock() {
    if (!dock) return;
    var h = Math.round(dock.getBoundingClientRect().height);
    if (h > 0) document.documentElement.style.setProperty('--music-dock-h', h + 'px');
    document.documentElement.classList.add('has-music-dock');
    measureComposer();
  }

  /* 问书页的输入条是 fixed 贴底的，高度随内容/宽度变化（思考链卡片、
   * 字数提示、安全区都会改它）。以前在 css/music.css 里写死三档 148/165/192，
   * 输入条一改就压住悬浮球。这里改成实测：把输入条高度写进
   * --ask-composer-h，css 用 calc() 跟着走，两边永远不会再对不上。 */
  function measureComposer() {
    var composer = document.querySelector('.ask-composer');
    var root = document.documentElement;
    if (!composer || !document.body.classList.contains('ask-has-chat')) {
      root.style.removeProperty('--ask-composer-h');
      return;
    }
    var cs = window.getComputedStyle(composer);
    if (cs.position !== 'fixed') {
      root.style.removeProperty('--ask-composer-h');
      return;
    }
    var h = Math.round(composer.getBoundingClientRect().height);
    if (h > 0) root.style.setProperty('--ask-composer-h', h + 'px');
  }

  /* ---------------- 绑定 ---------------- */
  function bind() {
    var i;

    if (el.open) {
      el.open.addEventListener('click', function () { openPanel(); });
    }
    for (i = 0; i < el.closeBtns.length; i++) {
      el.closeBtns[i].addEventListener('click', function () { closePanel(); });
    }
    for (i = 0; i < el.playBtns.length; i++) {
      el.playBtns[i].addEventListener('click', function (e) { e.preventDefault(); toggle(); });
    }
    for (i = 0; i < el.prevBtns.length; i++) {
      el.prevBtns[i].addEventListener('click', function (e) { e.preventDefault(); prev(); });
    }
    for (i = 0; i < el.nextBtns.length; i++) {
      el.nextBtns[i].addEventListener('click', function (e) { e.preventDefault(); next(); });
    }

    if (el.mode) el.mode.addEventListener('change', function () { setMode(el.mode.value); });
    if (el.volume) {
      el.volume.addEventListener('input', function () { setVolume(Number(el.volume.value) / 100); });
      el.volume.addEventListener('change', function () { setVolume(Number(el.volume.value) / 100); });
    }
    if (el.seek) {
      el.seek.addEventListener('input', function () {
        state.scrubbing = true;
        var ratio = clamp(Number(el.seek.value) / 1000, 0, 1);
        var tr = TRACKS[state.index];
        var total = tr ? (run.duration || trackSeconds(tr)) : 0;
        el.seek.style.setProperty('--seek', (ratio * 100).toFixed(2) + '%');
        if (el.elapsed) el.elapsed.textContent = fmtTime(ratio * total);
      });
      el.seek.addEventListener('change', function () {
        state.scrubbing = false;
        seekTo(Number(el.seek.value) / 1000);
      });
    }
    for (i = 0; i < el.orderBtns.length; i++) {
      el.orderBtns[i].addEventListener('click', function () {
        setCustomOrder(this.getAttribute('data-music-order'));
      });
    }
    if (el.list) {
      el.list.addEventListener('click', function (e) {
        var btn = e.target && e.target.closest ? e.target.closest('.music-track') : null;
        if (!btn) return;
        var idx = Number(btn.getAttribute('data-track'));
        if (isNaN(idx) || !TRACKS[idx]) return;
        if (state.mode === 'custom' && state.picks.indexOf(TRACKS[idx].id) < 0) {
          setCustomPicks(state.picks.concat([TRACKS[idx].id]));
        }
        goto(idx);
      });
      el.list.addEventListener('change', function (e) {
        var cb = e.target;
        if (!cb || !cb.getAttribute || !cb.getAttribute('data-music-pick')) return;
        var id = cb.getAttribute('data-music-pick');
        if (!togglePick(id, cb.checked)) cb.checked = state.picks.indexOf(id) >= 0;
      });
    }

    /* 页面切走时先停下：不要在人不在的时候响 */
    document.addEventListener('visibilitychange', function () {
      if (document.hidden && state.playing) {
        pause();
        noticeText('页面切走了，先停下 · 回来点播放');
      }
    });

    window.addEventListener('resize', measureDock);
    /* 输入条高度会随思考链/字数/安全区变化：观察它，别只在 resize 时算 */
    if (window.ResizeObserver) {
      try {
        var composerEl = document.querySelector('.ask-composer');
        if (composerEl) {
          var ro = new ResizeObserver(function () { measureComposer(); });
          ro.observe(composerEl);
        }
      } catch (e) { /* 老 WebView 没有 ResizeObserver：resize 兜底 */ }
    }
    if (window.ResizeObserver && dock) {
      try { new ResizeObserver(measureDock).observe(dock); } catch (e) { /* 老浏览器 */ }
    }
  }

  /* ====================================================================
   * 启动
   * ==================================================================== */
  function readPrefs() {
    try {
      var v = localStorage.getItem(LS_VOL);
      if (v !== null && v !== '' && !isNaN(Number(v))) state.volume = clamp(Number(v), 0, 1);
      var m = localStorage.getItem(LS_MODE);
      if (m && PLAY_MODES[m]) {
        state.mode = m;
      } else {
        /* 老版本只存了随机开关，迁移一次 */
        var old = localStorage.getItem(LS_SHUFFLE_LEGACY);
        state.mode = old === '0' ? 'repeat-all' : 'shuffle';
      }
      var o = localStorage.getItem(LS_ORDER);
      if (o && ORDER_MODES[o]) state.order = o;
      var p = localStorage.getItem(LS_PICKS);
      if (p) {
        var arr = JSON.parse(p);
        if (Object.prototype.toString.call(arr) === '[object Array]' && arr.length) {
          var ids = [];
          for (var i = 0; i < TRACKS.length; i++) {
            if (arr.indexOf(TRACKS[i].id) >= 0) ids.push(TRACKS[i].id);
          }
          if (ids.length) state.picks = ids;
        }
      }
    } catch (e) { /* 本地存储不可用时用默认值 */ }
  }

  function savePicks() {
    try { localStorage.setItem(LS_PICKS, JSON.stringify(state.picks)); } catch (e) { /* 隐私模式 */ }
  }

  function init() {
    if (!document.querySelector('[data-music-dock]')) {
      document.body.insertAdjacentHTML('beforeend', dockHtml() + panelHtml());
    }
    dock = document.querySelector('[data-music-dock]');
    panel = document.querySelector('[data-music-panel]');
    if (!dock || !panel) return;

    el = {
      open: dock.querySelector('[data-music-open]'),
      dockTrack: dock.querySelector('[data-music-track]'),
      dockMeta: dock.querySelector('[data-music-meta]'),
      dockFill: dock.querySelector('[data-music-progress]'),
      live: dock.querySelector('[data-music-live]'),
      panelTrack: panel.querySelector('[data-music-track]'),
      panelMeta: panel.querySelector('[data-music-meta]'),
      panelNote: panel.querySelector('[data-music-note]'),
      coverNo: panel.querySelector('[data-music-cover-no]'),
      seek: panel.querySelector('[data-music-seek]'),
      elapsed: panel.querySelector('[data-music-elapsed]'),
      duration: panel.querySelector('[data-music-duration]'),
      mode: panel.querySelector('[data-music-mode]'),
      volume: panel.querySelector('[data-music-volume]'),
      list: panel.querySelector('[data-music-list]'),
      hint: panel.querySelector('[data-music-hint]'),
      custom: panel.querySelector('[data-music-custom]'),
      customCount: panel.querySelector('[data-music-custom-count]'),
      count: panel.querySelector('[data-music-count]'),
      playBtns: qsa('[data-music-play]'),
      prevBtns: qsa('[data-music-prev]'),
      nextBtns: qsa('[data-music-next]'),
      closeBtns: qsa('[data-music-close]'),
      orderBtns: panel.querySelectorAll('[data-music-order]'),
      listTracks: null,
      picks: null,
      pickWraps: null
    };

    readPrefs();
    paintVolume();
    renderList();
    bind();
    paint();
    measureDock();
    if (uiTimer) clearInterval(uiTimer);
    uiTimer = setInterval(tickUi, UI_MS);

    /* 深链：别的页面可以 #music 直接打开播放详情（仍然不会自己播） */
    if (location.hash === '#music') setTimeout(openPanel, 80);
  }

  RM.music = {
    init: init,
    measureComposer: measureComposer,
    play: play,
    pause: pause,
    toggle: toggle,
    next: next,
    prev: prev,
    seekTo: seekTo,
    setVolume: setVolume,
    setMode: setMode,
    setShuffle: setShuffle,
    setCustomPicks: setCustomPicks,
    togglePick: togglePick,
    setCustomOrder: setCustomOrder,
    open: openPanel,
    close: closePanel,
    tracks: TRACKS,
    modes: MODE_ORDER,
    getState: function () {
      var tr = state.index >= 0 ? TRACKS[state.index] : null;
      return {
        playing: state.playing,
        index: state.index,
        trackId: tr ? tr.id : '',
        trackName: tr ? tr.name : '',
        kind: tr ? tr.kind : '',
        volume: state.volume,
        mode: state.mode,
        order: state.order,
        picks: state.picks.slice(),
        pickCount: pickIndices().length,
        shuffle: isShuffling(),
        panelOpen: state.panelOpen,
        ctxCreated: state.ctxCreated,
        duration: run.duration || (tr ? trackSeconds(tr) : 0),
        elapsed: currentElapsed(),
        ctxState: ctx ? ctx.state : 'none',
        voices: voices.length,
        masterGain: master ? master.gain.value : 0,
        level: readLevel(),
        fileReady: audioEl ? audioEl.readyState : -1,
        fileDuration: audioEl && isFinite(audioEl.duration) ? audioEl.duration : -1,
        fileSeekable: audioEl && audioEl.seekable && audioEl.seekable.length ? audioEl.seekable.end(audioEl.seekable.length - 1) : 0,
        fileTime: audioEl ? audioEl.currentTime : 0,
        filePaused: audioEl ? audioEl.paused : true,
        fileBuffered: audioEl && audioEl.buffered && audioEl.buffered.length
          ? audioEl.buffered.end(audioEl.buffered.length - 1) : 0,
        fileBlob: !!(state.blob && tr && state.blob.id === tr.id),
        fileSeekPending: pendingSeek >= 0,
        dockHeight: dock ? Math.round(dock.getBoundingClientRect().height) : 0,
        seekable: !!tr,
        rendered: !!dock
      };
    }
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
