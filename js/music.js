/* ==========================================================================
 * music.js —— 灯下音乐：一页轻音乐
 *
 * 曲目单里有两类曲子：
 *   1) 八支「现场合成」的轻音乐：浏览器用 Web Audio 振荡器实时合出来，
 *      不加载任何音频文件、没有版权素材；
 *   2) 两首「收录」的曲子：站内 assets/music/ 下的 mp3（生命流 / 织于雾中的吟咏），
 *      用 <audio> 播放，接进同一条音量与电平链路。
 * 默认不播放——浏览器要求用户手势才能出声，所以 AudioContext 与 <audio> 都只在点「播放」时创建。
 *
 * 声音结构（节点图）：
 *   合成声部 → bus ─┬→ master → analyser → 压缩器 → 扬声器
 *                   └→ 混响支路（低通 3kHz → 卷积 2.2s）→ master
 *   <audio> ────────→ master（收录曲不进混响，保持原声）
 *
 * 播放模式：列表循环 / 随机播放（shuffle bag，一轮不重复）/ 单曲循环
 * 对外接口：window.RM.music = { init, play, pause, toggle, next, prev, setVolume, setMode, getState, tracks }
 * ========================================================================== */
(function () {
  'use strict';

  var RM = window.RM = window.RM || {};

  /* ====================================================================
   * 曲目单
   *   kind   'file' 收录曲（mp3） / 'synth' 现场合成
   *   ---- 收录曲 ----
   *   src    站内相对路径，dur 是秒（列表先显示它，拿到真实时长后会覆盖）
   *   ---- 合成曲 ----
   *   root   主音 MIDI（60 = 中央 C）
   *   mode   调式（见 MODES）
   *   prog   每小节一个和弦，值是调式音阶上的级数（0 起）
   *   bpm    56–78，慢一点才像轻音乐
   *   bars   总小节数（24 小节 ≈ 74–99 秒）
   *   seed   随机种子：同一支曲子每次播放的旋律都一样
   *   bell   高音铃的点缀密度（0–1）
   * ==================================================================== */
  var TRACKS = [
    { id: 'life-stream', kind: 'file', name: '生命流', en: 'LIFE STREAM', src: 'assets/music/life-stream.mp3', dur: 196, note: '收录曲' },
    { id: 'whispers', kind: 'file', name: '织于雾中的吟咏', en: 'WHISPERS IN MIST', src: 'assets/music/whispers-in-mist.mp3', dur: 135, note: '收录曲' },
    { id: 'first-page', kind: 'synth', name: '台灯下的第一页', en: 'FIRST PAGE', root: 60, mode: 'major', prog: [0, 4, 5, 3], bpm: 72, bars: 24, seed: 1201, bell: 0.30 },
    { id: 'rain-spine', kind: 'synth', name: '雨落书脊', en: 'RAIN ON SPINE', root: 57, mode: 'minor', prog: [0, 5, 2, 6], bpm: 64, bars: 24, seed: 2307, bell: 0.22 },
    { id: 'old-letter', kind: 'synth', name: '旧信纸', en: 'OLD LETTER', root: 65, mode: 'major', prog: [0, 2, 3, 4], bpm: 68, bars: 24, seed: 3319, bell: 0.34 },
    { id: 'night-chart', kind: 'synth', name: '夜航星图', en: 'NIGHT CHART', root: 62, mode: 'dorian', prog: [0, 3, 0, 6], bpm: 60, bars: 24, seed: 4421, bell: 0.26 },
    { id: 'wood-tea', kind: 'synth', name: '木桌与茶', en: 'WOOD AND TEA', root: 67, mode: 'major', prog: [0, 5, 1, 4], bpm: 76, bars: 24, seed: 5531, bell: 0.18 },
    { id: 'page-wind', kind: 'synth', name: '翻页的风', en: 'PAGE WIND', root: 64, mode: 'penta', prog: [0, 3, 4, 2], bpm: 78, bars: 24, seed: 6643, bell: 0.24 },
    { id: 'moon-card', kind: 'synth', name: '月光落在索引卡上', en: 'MOON ON CARD', root: 70, mode: 'major', prog: [0, 3, 5, 4], bpm: 62, bars: 24, seed: 7759, bell: 0.36 },
    { id: 'before-closing', kind: 'synth', name: '闭馆前十分钟', en: 'BEFORE CLOSING', root: 62, mode: 'minor', prog: [0, 2, 5, 4], bpm: 58, bars: 24, seed: 8867, bell: 0.20 }
  ];

  var SCALES = {
    major: { name: '大调', steps: [0, 2, 4, 5, 7, 9, 11] },
    minor: { name: '小调', steps: [0, 2, 3, 5, 7, 8, 10] },
    dorian: { name: '多利亚', steps: [0, 2, 3, 5, 7, 9, 10] },
    penta: { name: '五声', steps: [0, 2, 4, 7, 9] }
  };

  /* 播放模式：列表循环 / 随机播放 / 单曲循环 */
  var PLAY_MODES = {
    'repeat-all': '列表循环',
    'shuffle': '随机播放',
    'repeat-one': '单曲循环'
  };
  var MODE_ORDER = ['repeat-all', 'shuffle', 'repeat-one'];

  var LS_VOL = 'rm-music-vol';
  var LS_MODE = 'rm-music-mode';
  var LS_SHUFFLE_LEGACY = 'rm-music-shuffle';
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
  var root = null;          /* 栏目根节点 [data-music] */
  var el = {};              /* 需要改写的 DOM 节点 */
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
  var fileGain = null;      /* 收录曲的衰减：商业母带比合成曲响得多，压到同一档 */
  var audioEl = null;       /* 收录曲的 <audio> */
  var audioNode = null;     /* 收录曲接进 Web Audio 的节点 */
  var audioRouted = false;

  var state = {
    playing: false,
    index: -1,
    history: [],
    volume: 0.55,
    mode: 'shuffle',
    ctxCreated: false,
    bag: []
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
   * ==================================================================== */
  function playStep(i, t) {
    var tr = TRACKS[state.index];
    if (!tr || tr.kind !== 'synth') return;
    var scale = tr.mode;
    var prog = tr.prog;
    var stepsPerBar = 8;                      /* 4 拍，每拍两个半拍 */
    var beatInBar = i % stepsPerBar;
    var bar = Math.floor(i / stepsPerBar);
    var degree = prog[bar % prog.length];
    var chord = chordOf(scale, degree);
    var barStart = beatInBar === 0;
    var rng = run.rng;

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
    var arpOct = (i % stepsPerBar >= 4) ? 12 : 0;
    tonePiano(t, tr.root + chord[arpIdx] + arpOct, run.spb * 1.5, barStart ? 0.075 : 0.05);

    /* 旋律：随机游走，音程不超过两度，避免跳来跳去 */
    if (rng() < 0.42) {
      var move = rng() < 0.74 ? (rng() < 0.5 ? -1 : 1) : (rng() < 0.5 ? -2 : 2);
      run.melStep = clamp(run.melStep + move, 0, 11);
      var melMidi = tr.root + 12 + degreeToSemitone(scale, run.melStep);
      tonePiano(t, melMidi, run.spb * 2.3, 0.10);
    }

    /* 铃：小节后半段偶尔落一颗星 */
    if (beatInBar === 5 && rng() < tr.bell * 0.55) {
      toneBell(t, tr.root + 24 + degreeToSemitone(scale, run.melStep + 2));
    }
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
    if (el.state) el.state.textContent = '这首曲子暂时读不到，先换下一支';
    /* 自动跳过坏掉的文件，别把播放卡死 */
    setTimeout(function () {
      if (state.playing) goto(autoNextIndex());
    }, 900);
  }

  function startFile(tr) {
    if (!ctx) return;
    var node = new Audio();
    node.preload = 'auto';
    node.src = tr.src;
    node.loop = false;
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
        if (el.state) el.state.textContent = '浏览器拦住了播放，再点一下「播放」';
      });
    }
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
      if (state.playing) goto(autoNextIndex());
    }, tail);
  }

  /* 自动接下一支：单曲循环就重放本支 */
  function autoNextIndex() {
    if (state.mode === 'repeat-one' && state.index >= 0) return state.index;
    return nextIndex(false);
  }

  /* 手动切歌：任何模式下都真的换一首 */
  function nextIndex(manual) {
    if (state.mode === 'shuffle') {
      if (!state.bag.length) {
        var pool = [];
        for (var i = 0; i < TRACKS.length; i++) pool.push(i);
        for (var j = pool.length - 1; j > 0; j--) {
          var k = Math.floor(Math.random() * (j + 1));
          var tmp = pool[j]; pool[j] = pool[k]; pool[k] = tmp;
        }
        state.bag = pool;
      }
      var next = state.bag.shift();
      if (next === state.index && state.bag.length) {
        state.bag.push(next);
        next = state.bag.shift();
      }
      return next;
    }
    if (state.index < 0) return 0;
    /* 列表循环：手动切和自动接都是下一支（到头绕回第一支） */
    return (state.index + 1) % TRACKS.length;
  }

  function goto(index) {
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
    if (!ensureCtx()) { showUnsupported(); return; }
    if (ctx.state === 'suspended') ctx.resume();
    if (state.index < 0) {
      state.index = state.mode === 'repeat-all' ? 0 : nextIndex(true);
      if (state.index < 0) state.index = 0;
    }
    state.playing = true;
    applyVolume(ctx.currentTime);

    var tr = TRACKS[state.index];
    if (tr && tr.kind === 'file') {
      if (audioEl) {
        var p = audioEl.play();
        if (p && p.catch) p.catch(function () { if (el.state) el.state.textContent = '浏览器拦住了播放，再点一下「播放」'; });
        paint();
      } else {
        startTrack(state.index);
      }
    } else if (run.finishing || !timer || run.step >= run.totalSteps) {
      startTrack(state.index);
    } else {
      schedule();
      paint();
    }
  }

  function pause() {
    state.playing = false;
    run.finishing = false;
    clearFinish();
    if (audioEl) { try { audioEl.pause(); } catch (e) { /* 忽略 */ } }
    if (ctx && ctx.state === 'running') ctx.suspend();
    paint();
  }

  function toggle() {
    if (state.playing) pause();
    else play();
  }

  function next() { goto(nextIndex(true)); }

  function prev() {
    if (!state.history.length) { goto(state.index >= 0 ? state.index : 0); return; }
    goto(state.history.pop());
  }

  function setVolume(v01) {
    state.volume = clamp(Number(v01) || 0, 0, 1);
    try { localStorage.setItem(LS_VOL, String(state.volume)); } catch (e) { /* 隐私模式 */ }
    if (el.volume && Math.abs(Number(el.volume.value) - state.volume * 100) > 0.5) {
      el.volume.value = String(Math.round(state.volume * 100));
    }
    if (ctx) applyVolume(ctx.currentTime);
    paintVolume();
  }

  function setMode(mode) {
    if (!PLAY_MODES[mode]) mode = 'shuffle';
    state.mode = mode;
    state.bag = [];
    try { localStorage.setItem(LS_MODE, mode); } catch (e) { /* 隐私模式 */ }
    paint();
  }

  /* 兼容老接口：true = 随机播放，false = 列表循环 */
  function setShuffle(on) {
    setMode(on ? 'shuffle' : 'repeat-all');
  }

  /* ====================================================================
   * 界面
   * ==================================================================== */
  function trackSeconds(tr) {
    if (!tr) return 0;
    if (tr.kind === 'file') return tr.dur || 0;
    return tr.bars * 8 * (60 / tr.bpm) * 0.5;
  }

  function renderList() {
    if (!el.list) return;
    var html = '';
    for (var i = 0; i < TRACKS.length; i++) {
      var tr = TRACKS[i];
      html += '<li class="music-list__item">' +
        '<button type="button" class="music-track" data-track="' + i + '" aria-pressed="false">' +
          '<span class="music-track__no">' + (i < 9 ? '0' : '') + (i + 1) + '</span>' +
          '<span class="music-track__name">' + tr.name + '</span>' +
          '<span class="music-track__len">' + fmtTime(trackSeconds(tr)) + '</span>' +
        '</button>' +
      '</li>';
    }
    el.list.innerHTML = html;
    el.tracks = el.list.querySelectorAll('.music-track');
  }

  function paintVolume() {
    if (el.volume) el.volume.value = String(Math.round(state.volume * 100));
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

  function paint() {
    if (!root) return;
    var tr = state.index >= 0 ? TRACKS[state.index] : null;
    var elapsed = currentElapsed();
    var total = tr ? (run.duration || trackSeconds(tr)) : 0;
    var modeLabel = PLAY_MODES[state.mode] || PLAY_MODES.shuffle;

    root.classList.toggle('is-playing', !!state.playing);

    if (el.track) {
      el.track.textContent = tr ? tr.name : '这一页，还很安静';
    }
    if (el.meta) {
      if (!tr) {
        el.meta.textContent = '轻音乐 · ' + TRACKS.length + ' 支曲子 · ' + modeLabel;
      } else if (tr.kind === 'file') {
        el.meta.textContent = tr.en + ' · ' + (tr.note || '收录曲') + ' · ' + fmtTime(total);
      } else {
        el.meta.textContent = tr.en + ' · ' + tr.bpm + ' bpm · ' + SCALES[tr.mode].name;
      }
    }
    if (el.state) {
      if (!state.playing) {
        el.state.textContent = tr ? '已暂停 · 点播放接着听' : '点「播放」开始，音量可以随时调';
      } else {
        el.state.textContent = '正在放第 ' + (state.index + 1) + ' 支 · ' + modeLabel;
      }
    }
    if (el.time) {
      el.time.textContent = fmtTime(elapsed) + ' / ' + fmtTime(total);
    }
    if (el.progress) {
      var pct = total ? clamp(elapsed / total, 0, 1) * 100 : 0;
      el.progress.style.width = pct.toFixed(2) + '%';
    }
    if (el.play) {
      el.play.setAttribute('aria-pressed', state.playing ? 'true' : 'false');
      if (el.playText) el.playText.textContent = state.playing ? '暂停' : (tr ? '继续播放' : '播放');
    }
    if (el.mode && el.mode.value !== state.mode) {
      el.mode.value = state.mode;
    }
    if (el.tracks) {
      for (var i = 0; i < el.tracks.length; i++) {
        el.tracks[i].setAttribute('aria-pressed', (i === state.index) ? 'true' : 'false');
      }
    }
  }

  function showUnsupported() {
    if (el.state) el.state.textContent = '这个浏览器放不出声音，换一个试试';
    if (el.play) { el.play.disabled = true; el.play.setAttribute('aria-disabled', 'true'); }
  }

  /* ---------------- 绑定 ---------------- */
  function bind() {
    if (el.play) {
      el.play.addEventListener('click', function (e) { e.preventDefault(); toggle(); });
    }
    if (el.prev) el.prev.addEventListener('click', function (e) { e.preventDefault(); prev(); });
    if (el.next) el.next.addEventListener('click', function (e) { e.preventDefault(); next(); });
    if (el.mode) {
      el.mode.addEventListener('change', function () { setMode(el.mode.value); });
    }
    if (el.volume) {
      el.volume.addEventListener('input', function () { setVolume(Number(el.volume.value) / 100); });
      el.volume.addEventListener('change', function () { setVolume(Number(el.volume.value) / 100); });
    }
    if (el.list) {
      el.list.addEventListener('click', function (e) {
        var btn = e.target && e.target.closest ? e.target.closest('.music-track') : null;
        if (!btn) return;
        e.preventDefault();
        var i = Number(btn.getAttribute('data-track'));
        if (!isNaN(i) && TRACKS[i]) goto(i);
      });
    }
    /* 页面切走时先停下：不要在人不在的时候响 */
    document.addEventListener('visibilitychange', function () {
      if (document.hidden && state.playing) {
        pause();
        if (el.state) el.state.textContent = '页面切走了，先停下 · 回来点播放';
      }
    });
  }

  /* 进度与时间每 250ms 刷一次（只在播放时） */
  function tickUi() {
    if (!state.playing || !ctx || !root) return;
    var tr = TRACKS[state.index];
    if (!tr) return;
    var total = run.duration || trackSeconds(tr);
    var elapsed = currentElapsed();
    if (el.time) el.time.textContent = fmtTime(elapsed) + ' / ' + fmtTime(total);
    if (el.progress) {
      var pct = total ? clamp(elapsed / total, 0, 1) * 100 : 0;
      el.progress.style.width = pct.toFixed(2) + '%';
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
    } catch (e) { /* 本地存储不可用时用默认值 */ }
  }

  function init() {
    root = document.querySelector('[data-music]');
    if (!root) return;

    el = {
      track: root.querySelector('[data-music-track]'),
      meta: root.querySelector('[data-music-meta]'),
      state: root.querySelector('[data-music-state]'),
      time: root.querySelector('[data-music-time]'),
      progress: root.querySelector('[data-music-progress]'),
      play: root.querySelector('[data-music-play]'),
      playText: root.querySelector('[data-music-play-text]'),
      prev: root.querySelector('[data-music-prev]'),
      next: root.querySelector('[data-music-next]'),
      mode: root.querySelector('[data-music-mode]'),
      volume: root.querySelector('[data-music-volume]'),
      list: root.querySelector('[data-music-list]'),
      tracks: null
    };

    readPrefs();
    paintVolume();
    renderList();
    bind();
    paint();
    setInterval(tickUi, UI_MS);
  }

  RM.music = {
    init: init,
    play: play,
    pause: pause,
    toggle: toggle,
    next: next,
    prev: prev,
    setVolume: setVolume,
    setMode: setMode,
    setShuffle: setShuffle,
    tracks: TRACKS,
    modes: MODE_ORDER,
    getState: function () {
      var tr = state.index >= 0 ? TRACKS[state.index] : null;
      return {
        playing: state.playing,
        index: state.index,
        trackName: tr ? tr.name : '',
        kind: tr ? tr.kind : '',
        volume: state.volume,
        mode: state.mode,
        shuffle: state.mode === 'shuffle',
        ctxCreated: state.ctxCreated,
        duration: run.duration || (tr ? trackSeconds(tr) : 0),
        elapsed: currentElapsed(),
        ctxState: ctx ? ctx.state : 'none',
        /* 给自动化测试用：正在发声的振荡器数量、总线音量、实时电平 */
        voices: voices.length,
        masterGain: master ? master.gain.value : 0,
        level: readLevel(),
        /* 收录曲的加载状态：0 未开始 / 1 有元数据 / 2 有当前帧 / 3 可播 / 4 够播完 */
        fileReady: audioEl ? audioEl.readyState : -1,
        fileTime: audioEl ? audioEl.currentTime : 0,
        filePaused: audioEl ? audioEl.paused : true,
        fileBuffered: audioEl && audioEl.buffered && audioEl.buffered.length
          ? audioEl.buffered.end(audioEl.buffered.length - 1) : 0
      };
    }
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
