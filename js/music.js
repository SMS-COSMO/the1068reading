/* ==========================================================================
 * music.js —— 灯下音乐：一页轻音乐
 *
 * 栏目里的八支曲子全部在浏览器里用 Web Audio 现场合成：
 *   不加载任何音频文件、不联网、没有版权素材，切歌不留文件。
 * 默认不播放——浏览器要求用户手势才能出声，所以 AudioContext 只在点「播放」时创建。
 *
 * 声音结构（节点图）：
 *   钢琴/低音/弦乐垫/铃   → bus ─┬─→ master → 压缩器 → 扬声器
 *                                └─→ 混响支路（低通 3kHz → 卷积 2.2s）→ master
 *
 * 对外接口：window.RM.music = { init, play, pause, toggle, next, prev, setVolume, getState, tracks }
 * ========================================================================== */
(function () {
  'use strict';

  var RM = window.RM = window.RM || {};

  /* ====================================================================
   * 曲目单：八支曲子，参数决定调式、和弦进行、速度与点缀密度
   *   root  主音 MIDI（60 = 中央 C）
   *   mode  调式（见 MODES）
   *   prog  每小节一个和弦，值是调式音阶上的级数（0 起）
   *   bpm   56–78，慢一点才像轻音乐
   *   bars  总小节数（24 小节 ≈ 74–99 秒，取决于 bpm）
   *   seed  随机种子：同一支曲子每次播放的旋律都一样，不会"跑调"
   *   bell  高音铃的点缀密度（0–1）
   * ==================================================================== */
  var TRACKS = [
    { id: 'first-page', name: '台灯下的第一页', en: 'FIRST PAGE', root: 60, mode: 'major', prog: [0, 4, 5, 3], bpm: 72, bars: 24, seed: 1201, bell: 0.30 },
    { id: 'rain-spine', name: '雨落书脊', en: 'RAIN ON SPINE', root: 57, mode: 'minor', prog: [0, 5, 2, 6], bpm: 64, bars: 24, seed: 2307, bell: 0.22 },
    { id: 'old-letter', name: '旧信纸', en: 'OLD LETTER', root: 65, mode: 'major', prog: [0, 2, 3, 4], bpm: 68, bars: 24, seed: 3319, bell: 0.34 },
    { id: 'night-chart', name: '夜航星图', en: 'NIGHT CHART', root: 62, mode: 'dorian', prog: [0, 3, 0, 6], bpm: 60, bars: 24, seed: 4421, bell: 0.26 },
    { id: 'wood-tea', name: '木桌与茶', en: 'WOOD AND TEA', root: 67, mode: 'major', prog: [0, 5, 1, 4], bpm: 76, bars: 24, seed: 5531, bell: 0.18 },
    { id: 'page-wind', name: '翻页的风', en: 'PAGE WIND', root: 64, mode: 'penta', prog: [0, 3, 4, 2], bpm: 78, bars: 24, seed: 6643, bell: 0.24 },
    { id: 'moon-card', name: '月光落在索引卡上', en: 'MOON ON CARD', root: 70, mode: 'major', prog: [0, 3, 5, 4], bpm: 62, bars: 24, seed: 7759, bell: 0.36 },
    { id: 'before-closing', name: '闭馆前十分钟', en: 'BEFORE CLOSING', root: 62, mode: 'minor', prog: [0, 2, 5, 4], bpm: 58, bars: 24, seed: 8867, bell: 0.20 }
  ];

  var MODES = {
    major: { name: '大调', steps: [0, 2, 4, 5, 7, 9, 11] },
    minor: { name: '小调', steps: [0, 2, 3, 5, 7, 8, 10] },
    dorian: { name: '多利亚', steps: [0, 2, 3, 5, 7, 9, 10] },
    penta: { name: '五声', steps: [0, 2, 4, 7, 9] }
  };

  var LS_VOL = 'rm-music-vol';
  var LS_SHUFFLE = 'rm-music-shuffle';
  var LOOKAHEAD = 0.8;      /* 提前排多少秒的音符 */
  var TICK_MS = 180;        /* 调度器与界面刷新的间隔 */
  var TAIL_MS = 900;        /* 一支曲子放完到下一支的呼吸 */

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
    sec = Math.max(0, Math.floor(sec));
    var m = Math.floor(sec / 60);
    var s = sec % 60;
    return m + ':' + (s < 10 ? '0' : '') + s;
  }

  function pick(rng, arr) { return arr[Math.floor(rng() * arr.length) % arr.length]; }

  /* 调式音阶：级数 → 半音数（允许超过一个八度） */
  function degreeToSemitone(mode, degree) {
    var st = MODES[mode].steps;
    var oct = Math.floor(degree / st.length);
    return st[((degree % st.length) + st.length) % st.length] + oct * 12;
  }

  /* 一个三和弦（按调式三度叠置），返回相对主音的半音偏移 */
  function chordOf(mode, degree) {
    return [0, 2, 4].map(function (k) { return degreeToSemitone(mode, degree + k); });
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

  var state = {
    playing: false,          /* 是否正在出声 */
    index: -1,               /* 当前曲目下标 */
    history: [],             /* 播放历史（上一首用） */
    volume: 0.55,
    shuffle: true,
    ctxCreated: false,
    bag: []                  /* 随机袋：抽完一轮再洗牌 */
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
        /* 噪声 + 指数衰减 = 一间小屋子的混响尾巴 */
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
      /* 分析器只用来读电平（自动化测试用它证明"真的在响"），不参与听感 */
      analyser = ctx.createAnalyser();
      analyser.fftSize = 1024;
      levelBuf = new Float32Array(analyser.fftSize);
      master.connect(analyser);
      analyser.connect(comp);

      bus = ctx.createGain();
      bus.gain.value = 1;
      bus.connect(master);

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
    /* 听感线性：0.55 ≈ 日常音量；上限 0.92 给压缩器留余量 */
    return Math.pow(clamp(state.volume, 0, 1), 1.1) * 1.25;
  }

  function applyVolume(now) {
    if (!master) return;
    var v = effVolume();
    master.gain.cancelScheduledValues(now);
    master.gain.setTargetAtTime(v < 0.001 ? 0.0001 : v, now, 0.06);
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
    out.gain.linearRampToValueAtTime(peak, t + 0.012);           /* 起音 12ms，不咔哒 */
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
    if (!tr) return;
    var mode = tr.mode;
    var prog = tr.prog;
    var stepsPerBar = 8;                      /* 4 拍，每拍两个半拍 */
    var beatInBar = i % stepsPerBar;
    var bar = Math.floor(i / stepsPerBar);
    var degree = prog[bar % prog.length];
    var chord = chordOf(mode, degree);
    var barStart = beatInBar === 0;
    var rng = run.rng;

    /* 每小节：弦乐垫 + 两次低音 */
    if (barStart) {
      for (var k = 0; k < chord.length; k++) {
        tonePad(t + k * 0.02, tr.root - 12 + chord[k] + 12, run.spb * 3.9);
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
      var melMidi = tr.root + 12 + degreeToSemitone(mode, run.melStep);
      tonePiano(t, melMidi, run.spb * 2.3, 0.10);
    }

    /* 铃：小节后半段偶尔落一颗星 */
    if (beatInBar === 5 && rng() < tr.bell * 0.55) {
      toneBell(t, tr.root + 24 + degreeToSemitone(mode, run.melStep + 2));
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
   * 播放控制
   * ==================================================================== */
  function startTrack(index, silentRestart) {
    var tr = TRACKS[index];
    if (!tr || !ctx) return;
    stopScheduler();
    if (finishTimer) { clearTimeout(finishTimer); finishTimer = null; }
    if (!silentRestart) {
      killVoices(ctx.currentTime + 0.03);
      applyVolume(ctx.currentTime);
    }
    state.index = index;
    run.rng = mulberry32(tr.seed);
    run.spb = 60 / tr.bpm;
    run.totalSteps = tr.bars * 8;
    run.duration = run.totalSteps * run.spb * 0.5;
    run.step = 0;
    run.melStep = 2 + Math.floor(run.rng() * 3);
    run.startedAt = ctx.currentTime + 0.12;
    run.nextTime = run.startedAt;
    run.finishing = false;
    startScheduler();
    schedule();
    paint();
  }

  function finishTrack() {
    if (run.finishing) return;
    run.finishing = true;
    stopScheduler();
    finishTimer = setTimeout(function () {
      finishTimer = null;
      if (state.playing) goto(nextIndex());
    }, TAIL_MS);
  }

  function nextIndex() {
    if (!state.shuffle) {
      return (state.index + 1) % TRACKS.length;
    }
    /* 随机袋：一轮之内不重复，听完再洗 */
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
    /* 一开头就别放刚才那支 */
    if (next === state.index && state.bag.length) {
      state.bag.push(next);
      next = state.bag.shift();
    }
    return next;
  }

  function goto(index) {
    if (!ensureCtx()) { showUnsupported(); return; }
    if (ctx.state === 'suspended') ctx.resume();
    if (state.index >= 0 && index !== state.index) {
      state.history.push(state.index);
      if (state.history.length > 24) state.history.shift();
    }
    state.playing = true;
    startTrack(index, false);
    paint();
  }

  function play() {
    if (!ensureCtx()) { showUnsupported(); return; }
    if (ctx.state === 'suspended') ctx.resume();
    if (state.index < 0) {
      state.index = state.shuffle ? nextIndex() : 0;
      if (state.index < 0) state.index = 0;
    }
    state.playing = true;
    applyVolume(ctx.currentTime);
    if (run.finishing || !timer || run.step >= run.totalSteps) {
      /* 第一次播放，或者上一支刚放完：从这支的头开始 */
      startTrack(state.index, false);
    } else {
      schedule();
      paint();
    }
  }

  function pause() {
    state.playing = false;
    run.finishing = false;
    if (finishTimer) { clearTimeout(finishTimer); finishTimer = null; }
    if (ctx && ctx.state === 'running') ctx.suspend();
    paint();
  }

  function toggle() {
    if (state.playing) pause();
    else play();
  }

  function next() { goto(nextIndex()); }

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

  function setShuffle(on) {
    state.shuffle = !!on;
    state.bag = [];
    try { localStorage.setItem(LS_SHUFFLE, state.shuffle ? '1' : '0'); } catch (e) { /* 隐私模式 */ }
    paint();
  }

  /* ====================================================================
   * 界面
   * ==================================================================== */
  function renderList() {
    if (!el.list) return;
    var html = '';
    for (var i = 0; i < TRACKS.length; i++) {
      var tr = TRACKS[i];
      var secs = tr.bars * 8 * (60 / tr.bpm) * 0.5;
      html += '<li class="music-list__item">' +
        '<button type="button" class="music-track" data-track="' + i + '" aria-pressed="false">' +
          '<span class="music-track__no">' + (i < 9 ? '0' : '') + (i + 1) + '</span>' +
          '<span class="music-track__name">' + tr.name + '</span>' +
          '<span class="music-track__len">' + fmtTime(secs) + '</span>' +
        '</button>' +
      '</li>';
    }
    el.list.innerHTML = html;
    el.tracks = el.list.querySelectorAll('.music-track');
  }

  function paintVolume() {
    if (el.volume) el.volume.value = String(Math.round(state.volume * 100));
  }

  function paint() {
    if (!root) return;
    var tr = state.index >= 0 ? TRACKS[state.index] : null;
    var elapsed = (ctx && tr && run.duration) ? clamp(ctx.currentTime - run.startedAt, 0, run.duration) : 0;

    root.classList.toggle('is-playing', !!state.playing);

    if (el.track) {
      el.track.textContent = tr ? tr.name : '这一页，还很安静';
    }
    if (el.meta) {
      el.meta.textContent = tr
        ? tr.en + ' · ' + tr.bpm + ' bpm · ' + MODES[tr.mode].name
        : '轻音乐 · ' + TRACKS.length + ' 支曲子 · ' + (state.shuffle ? '随机播放' : '顺序播放');
    }
    if (el.state) {
      if (!state.playing) {
        el.state.textContent = tr ? '已暂停 · 点播放接着听' : '点「播放」开始，音量可以随时调';
      } else {
        el.state.textContent = '正在放第 ' + (state.index + 1) + ' 支 · ' + (state.shuffle ? '随机挑的' : '按顺序放的');
      }
    }
    if (el.time) {
      el.time.textContent = fmtTime(elapsed) + ' / ' + fmtTime(tr ? run.duration : 0);
    }
    if (el.progress) {
      var pct = tr && run.duration ? clamp(elapsed / run.duration, 0, 1) * 100 : 0;
      el.progress.style.width = pct.toFixed(2) + '%';
    }
    if (el.play) {
      el.play.setAttribute('aria-pressed', state.playing ? 'true' : 'false');
      if (el.playText) el.playText.textContent = state.playing ? '暂停' : (tr ? '继续播放' : '播放');
    }
    if (el.shuffle) {
      el.shuffle.setAttribute('aria-pressed', state.shuffle ? 'true' : 'false');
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
    if (el.shuffle) {
      el.shuffle.addEventListener('click', function (e) { e.preventDefault(); setShuffle(!state.shuffle); });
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
    var elapsed = clamp(ctx.currentTime - run.startedAt, 0, run.duration);
    if (el.time) el.time.textContent = fmtTime(elapsed) + ' / ' + fmtTime(run.duration);
    if (el.progress) {
      var pct = run.duration ? clamp(elapsed / run.duration, 0, 1) * 100 : 0;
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
      var s = localStorage.getItem(LS_SHUFFLE);
      if (s !== null) state.shuffle = s === '1';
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
      shuffle: root.querySelector('[data-music-shuffle]'),
      volume: root.querySelector('[data-music-volume]'),
      list: root.querySelector('[data-music-list]'),
      tracks: null
    };

    readPrefs();
    paintVolume();
    renderList();
    bind();
    paint();
    setInterval(tickUi, 250);
  }

  window.RM.music = {
    init: init,
    play: play,
    pause: pause,
    toggle: toggle,
    next: next,
    prev: prev,
    setVolume: setVolume,
    setShuffle: setShuffle,
    tracks: TRACKS,
    getState: function () {
      var tr = state.index >= 0 ? TRACKS[state.index] : null;
      return {
        playing: state.playing,
        index: state.index,
        trackName: tr ? tr.name : '',
        volume: state.volume,
        shuffle: state.shuffle,
        ctxCreated: state.ctxCreated,
        duration: run.duration,
        elapsed: ctx && tr ? clamp(ctx.currentTime - run.startedAt, 0, run.duration) : 0,
        ctxState: ctx ? ctx.state : 'none',
        /* 给自动化测试用：正在发声的振荡器数量与总线音量 */
        voices: voices.length,
        masterGain: master ? master.gain.value : 0,
        level: readLevel()
      };
    }
  };

  RM.music = window.RM.music;

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
