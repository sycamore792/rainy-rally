// 声音：全部在加载时由代码合成（发动机、变速箱啸叫、湿路、碎石、雨、碰撞）
import { clamp, lerp, rng, smooth, TAU } from './util.js';
import { t as tr, lang } from './i18n.js';

const SR = 44100;
const NODES = [1400, 2000, 2700, 3500, 4400, 5400, 6500, 7600];

// ---------------------------------------------------------------- 离线合成
function onePole(x, fc, hp = false) {
  const a = 1 - Math.exp((-TAU * fc) / SR);
  let y = 0;
  const o = new Float32Array(x.length);
  // 循环播放的素材：先空跑一遍让滤波器状态首尾相接
  for (let p = 0; p < 2; p++) {
    for (let i = 0; i < x.length; i++) {
      y += a * (x[i] - y);
      o[i] = hp ? x[i] - y : y;
    }
  }
  return o;
}

function resonator(x, f, q, gain) {
  const w = (TAU * f) / SR;
  const al = Math.sin(w) / (2 * q);
  const a0 = 1 + al;
  const b0 = al / a0;
  const a1 = (-2 * Math.cos(w)) / a0;
  const a2 = (1 - al) / a0;
  let x1 = 0;
  let x2 = 0;
  let y1 = 0;
  let y2 = 0;
  const o = new Float32Array(x.length);
  for (let p = 0; p < 2; p++) {
    for (let i = 0; i < x.length; i++) {
      const y = b0 * x[i] - b0 * x2 - a1 * y1 - a2 * y2;
      x2 = x1;
      x1 = x[i];
      y2 = y1;
      y1 = y;
      o[i] = y * gain;
    }
  }
  return o;
}

const mix = (...a) => {
  const o = new Float32Array(a[0].length);
  for (const x of a) for (let i = 0; i < o.length; i++) o[i] += x[i];
  return o;
};

function normalize(x, peak = 0.9) {
  let m = 1e-6;
  for (const v of x) m = Math.max(m, Math.abs(v));
  for (let i = 0; i < x.length; i++) x[i] *= peak / m;
  return x;
}

// 一段四缸发动机循环：逐个做功脉冲 → 排气管回声 → 车身共鸣
export function engineLoop(rpm, load, seed) {
  const r = rng(seed);
  const cyc = 120 / rpm; // 四冲程一个循环两转
  const nC = Math.max(8, Math.round(1.25 / cyc));
  const N = Math.round(nC * cyc * SR);
  const ex = new Float32Array(N);
  const nz = new Float32Array(N);
  const cylA = [1, 0.84, 0.95, 0.78];
  const cylT = [0, 0.004, -0.003, 0.005];
  const tau = lerp(0.00042, 0.0002, clamp((rpm - 1500) / 6000));
  for (let c = 0; c < nC; c++) {
    for (let k = 0; k < 4; k++) {
      const jit = (r() - 0.5) * (load ? 0.006 : 0.016);
      const t0 = (c + k / 4 + cylT[k] + jit) * cyc * SR;
      const a = cylA[k] * (1 + (r() - 0.5) * (load ? 0.12 : 0.45)) * (load ? 1 : 0.42);
      const L = Math.floor(tau * 16 * SR);
      for (let i = 0; i < L; i++) {
        const t = i / SR / tau;
        // 正压脉冲后跟一段负压
        const v = a * (t * Math.exp(1 - t) - 0.42 * Math.exp(-((t - 4.2) ** 2) / 3.2));
        const j = Math.floor(t0 + i + N) % N;
        ex[j] += v;
        nz[j] += v > 0 ? v * (r() * 2 - 1) : 0;
      }
    }
  }
  // 排气管：两根不同长度的反馈延迟线
  const pipe = (x, ms, fb, lp) => {
    const d = Math.round((ms / 1000) * SR);
    const y = Float32Array.from(x);
    let s = 0;
    for (let p = 0; p < 3; p++) for (let i = 0; i < N; i++) {
      s += lp * (y[(i - d + N) % N] - s);
      y[i] = x[i] - fb * s;
    }
    return y;
  };
  let y = pipe(ex, 5.9, 0.55, 0.5);
  y = mix(y, pipe(ex, 2.7, 0.5, 0.62).map((v) => v * 0.7));
  // 共鸣峰决定音色：低频厚度、中频粗粝、高频金属感
  const body = mix(
    resonator(y, 118, 1.5, 0.5), resonator(y, 245, 1.7, 0.95), resonator(y, 470, 1.9, 1.25), resonator(y, 860, 1.7, load ? 1.7 : 0.95),
    resonator(y, 1520, 1.5, load ? 1.9 : 0.75), resonator(y, 2650, 1.3, load ? 1.5 : 0.4), resonator(y, 4300, 1.1, load ? 0.8 : 0.16),
  );
  const rasp = resonator(nz, 1900, 0.8, load ? 1.5 : 0.6);
  let o = mix(body, rasp, onePole(nz, 3600, true).map((v) => v * (load ? 0.4 : 0.14)));
  o = onePole(o, 48, true);
  normalize(o, 1);
  const dr = load ? 3.4 : 1.8;
  for (let i = 0; i < N; i++) o[i] = Math.tanh(o[i] * dr) / Math.tanh(dr);
  // 响度统一
  let e = 0;
  for (const v of o) e += v * v;
  const g = 0.24 / Math.sqrt(e / N);
  for (let i = 0; i < N; i++) o[i] = clamp(o[i] * g, -0.98, 0.98);
  return o;
}

export function noiseLoop(sec, seed, color = 0) {
  const r = rng(seed);
  const N = Math.floor(sec * SR);
  const F = 4000;
  const x = new Float32Array(N + F);
  let b = 0;
  for (let i = 0; i < x.length; i++) {
    const w = r() * 2 - 1;
    if (color === 2) {
      b = b * 0.985 + w * 0.12;
      x[i] = b;
    } else if (color === 1) {
      b = b * 0.86 + w * 0.3;
      x[i] = b * 0.8 + w * 0.14;
    } else x[i] = w * 0.6;
  }
  for (let i = 0; i < F; i++) {
    const t = i / F;
    x[i] = x[i] * Math.sqrt(t) + x[N + i] * Math.sqrt(1 - t);
  }
  return x.slice(0, N);
}

// 颗粒：随机短促衰减正弦/噪声（碎石打底盘、雨点敲车顶）
export function grains(sec, rate, { f0, f1, d0, d1, noise = 0.3, pow = 3 }, seed) {
  const r = rng(seed);
  const N = Math.floor(sec * SR);
  const o = new Float32Array(N);
  const n = Math.floor(sec * rate);
  for (let k = 0; k < n; k++) {
    const p = Math.floor(r() * N);
    const a = Math.pow(r(), pow);
    const f = f0 * Math.pow(f1 / f0, r());
    const d = lerp(d0, d1, r());
    const L = Math.floor(d * 5 * SR);
    const ph = r() * TAU;
    for (let i = 0; i < L; i++) {
      const t = i / SR;
      o[(p + i) % N] += a * Math.exp(-t / d) * Math.min(1, i / 12) * ((1 - noise) * Math.sin(TAU * f * t + ph) + noise * (r() * 2 - 1));
    }
  }
  return normalize(o, 0.9);
}

export function thud({ f = 60, f2 = 34, d = 0.14, noise = 0.35, nd = 0.05, ring = [], sec = 0.5 }, seed) {
  const r = rng(seed);
  const N = Math.floor(sec * SR);
  const o = new Float32Array(N);
  let ph = 0;
  let lp = 0;
  for (let i = 0; i < N; i++) {
    const t = i / SR;
    ph += (TAU * lerp(f2, f, Math.exp(-t / 0.05))) / SR;
    lp += 0.22 * (r() * 2 - 1 - lp);
    let v = Math.sin(ph) * Math.exp(-t / d) + lp * noise * 3 * Math.exp(-t / nd);
    for (const [rf, ra, rd] of ring) v += Math.sin(TAU * rf * t) * ra * Math.exp(-t / rd);
    o[i] = Math.tanh(v * 1.3) * Math.min(1, i / 40) * Math.min(1, (N - i) / 600);
  }
  return normalize(o, 0.92);
}

// ---------------------------------------------------------------- 运行时
export class Sound {
  constructor() {
    this.ok = false;
    this.volume = 0.8;
    this.muted = false;
    this.rand = rng(4);
    this.duck = 1;
    this.voiceOn = true;
    this.wipeSide = 0;
    this.speakT = 0;
  }

  // 预先离线合成（不需要用户手势）
  prepare() {
    if (this.raw) return;
    this.raw = {
      on: NODES.map((n, i) => engineLoop(n, 1, 100 + i)),
      off: NODES.map((n, i) => engineLoop(n, 0, 200 + i)),
      white: noiseLoop(2.7, 1),
      pink: noiseLoop(3.1, 2, 1),
      brown: noiseLoop(3.7, 3, 2),
      gravel: grains(2.9, 420, { f0: 900, f1: 5200, d0: 0.0008, d1: 0.004, noise: 0.6, pow: 4 }, 4),
      stones: grains(4.3, 13, { f0: 380, f1: 2400, d0: 0.004, d1: 0.02, noise: 0.25, pow: 2.4 }, 5),
      roof: grains(3.3, 620, { f0: 700, f1: 3800, d0: 0.001, d1: 0.0045, noise: 0.45, pow: 4 }, 6),
      shift: thud({ f: 150, f2: 70, d: 0.05, noise: 0.5, nd: 0.018, ring: [[420, 0.3, 0.03], [1130, 0.22, 0.02], [2650, 0.12, 0.012]], sec: 0.3 }, 7),
      bump: thud({ f: 72, f2: 38, d: 0.1, noise: 0.3, nd: 0.03, sec: 0.4 }, 8),
      crash: thud({ f: 95, f2: 30, d: 0.22, noise: 1.3, nd: 0.16, ring: [[310, 0.25, 0.09], [870, 0.2, 0.07], [1900, 0.14, 0.05]], sec: 0.9 }, 9),
      snap: thud({ f: 210, f2: 120, d: 0.03, noise: 1.1, nd: 0.045, ring: [[640, 0.2, 0.03]], sec: 0.35 }, 10),
      pop: thud({ f: 120, f2: 60, d: 0.045, noise: 1.1, nd: 0.028, sec: 0.25 }, 11),
      wipe: thud({ f: 88, f2: 60, d: 0.035, noise: 0.55, nd: 0.03, sec: 0.25 }, 12),
      beep: (() => {
        const o = new Float32Array(SR * 0.22);
        for (let i = 0; i < o.length; i++) o[i] = Math.sin((TAU * 980 * i) / SR) * 0.5 * Math.min(1, i / 200, (o.length - i) / 900);
        return o;
      })(),
    };
  }

  async start() {
    if (this.ok) {
      this.ctx.resume?.();
      return;
    }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    try {
      this.prepare();
      const c = (this.ctx = new AC({ latencyHint: 'interactive' }));
      await c.resume?.();
      const buf = (x) => {
        const b = c.createBuffer(1, x.length, SR);
        b.copyToChannel(x, 0);
        return b;
      };
      this.buf = {};
      for (const k in this.raw) this.buf[k] = Array.isArray(this.raw[k]) ? this.raw[k].map(buf) : buf(this.raw[k]);
      const gain = (v, to) => {
        const g = c.createGain();
        g.gain.value = v;
        if (to) g.connect(to);
        return g;
      };
      const filt = (type, f, q, to, db = 0) => {
        const b = c.createBiquadFilter();
        b.type = type;
        b.frequency.value = f;
        b.Q.value = q;
        b.gain.value = db;
        if (to) b.connect(to);
        return b;
      };
      const loop = (b, to, rate = 1) => {
        const s = c.createBufferSource();
        s.buffer = b;
        s.loop = true;
        s.playbackRate.value = rate;
        s.connect(to);
        s.start(0, Math.random() * b.duration);
        return s;
      };
      this.gain = gain;
      this.filt = filt;
      const comp = c.createDynamicsCompressor();
      comp.threshold.value = -16;
      comp.ratio.value = 3.4;
      comp.attack.value = 0.004;
      comp.release.value = 0.16;
      this.master = gain(0, c.destination);
      comp.connect(this.master);
      // 车载话筒：低切 + 轻微中频突出
      const mic = filt('highpass', 58, 0.6, filt('peaking', 1900, 0.8, comp, 2.5));
      this.bus = gain(1, mic);
      this.fx = gain(1, mic);

      // 发动机
      this.eLP = filt('lowpass', 3000, 0.5, gain(0.92, this.bus));
      this.eng = { on: [], off: [] };
      for (const k of ['on', 'off']) NODES.forEach((n, i) => {
        const g = gain(0, this.eLP);
        this.eng[k].push({ g, s: loop(this.buf[k][i], g), n });
      });
      // 变速箱啸叫
      const wave = c.createPeriodicWave(new Float32Array([0, 0, 0, 0, 0, 0]), new Float32Array([0, 1, 0.46, 0.3, 0.14, 0.08]));
      this.whine = [0, 1].map((i) => {
        const g = gain(0, filt('lowpass', 3800, 0.4, this.bus));
        const o = c.createOscillator();
        o.setPeriodicWave(wave);
        o.connect(g);
        o.start();
        return { g, o, i };
      });
      this.turbo = { g: gain(0, this.bus), o: c.createOscillator() };
      this.turbo.o.connect(this.turbo.g);
      this.turbo.o.start();
      const layer = (b, type, f, q) => {
        const g = gain(0, this.bus);
        const ff = filt(type, f, q, g);
        return { g, f: ff, s: loop(b, ff) };
      };
      this.L = {
        rumble: layer(this.buf.brown, 'lowpass', 160, 0.7),
        wet: layer(this.buf.white, 'bandpass', 2600, 0.45),
        gravel: layer(this.buf.gravel, 'highpass', 500, 0.5),
        stones: layer(this.buf.stones, 'bandpass', 1300, 0.4),
        skid: layer(this.buf.pink, 'bandpass', 760, 2.4),
        wind: layer(this.buf.pink, 'lowpass', 520, 0.5),
        rain: layer(this.buf.roof, 'lowpass', 3600, 0.4),
        rainH: layer(this.buf.white, 'bandpass', 5200, 0.4),
        wiper: layer(this.buf.pink, 'bandpass', 940, 1.6),
      };
      this.ok = true;
    } catch (e) {
      console.warn('audio unavailable', e);
      this.ok = false;
    }
  }

  set(p, v, t = 0.03) {
    p.setTargetAtTime(v, this.ctx.currentTime, t);
  }

  shot(name, vol = 1, rate = 1, lp = 0) {
    if (!this.ok) return;
    const s = this.ctx.createBufferSource();
    s.buffer = this.buf[name];
    s.playbackRate.value = rate;
    const g = this.gain(vol, this.fx);
    if (lp) s.connect(this.filt('lowpass', lp, 0.6, g));
    else s.connect(g);
    s.start();
  }

  splash(k = 1) {
    if (!this.ok) return;
    const c = this.ctx;
    const s = c.createBufferSource();
    s.buffer = this.buf.white;
    const g = this.gain(0, this.fx);
    const f = this.filt('lowpass', 5200, 0.6, g);
    s.connect(f);
    const t = c.currentTime;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.55 * k + 0.02, t + 0.025);
    g.gain.exponentialRampToValueAtTime(0.0008, t + 0.6);
    f.frequency.setValueAtTime(5200, t);
    f.frequency.exponentialRampToValueAtTime(620, t + 0.55);
    s.start(t, Math.random() * 2);
    s.stop(t + 0.7);
    this.shot('bump', 0.4 * k, 0.8);
  }

  // 每帧更新
  update(d, dt) {
    if (!this.ok) return;
    const { set } = this;
    const S = (p, v, t) => set.call(this, p, v, t);
    this.speakT = Math.max(0, this.speakT - dt);
    this.duck += ((this.speakT > 0 ? 0.62 : 1) - this.duck) * Math.min(1, dt * 6);
    const live = d.live ? 1 : 0.0;
    S(this.master.gain, this.muted ? 0 : this.volume * live * 0.8, 0.05);
    S(this.bus.gain, this.duck, 0.05);
    const rpm = clamp(d.rpm, 900, 7900);
    const thr = clamp(d.throttle);
    // 相邻两个转速节点交叉淡化
    for (const k of ['on', 'off']) {
      const w = k === 'on' ? 0.25 + 0.75 * thr : 1 - thr * 0.85;
      this.eng[k].forEach((e, i) => {
        const lo = i ? NODES[i - 1] : 0;
        const hi = NODES[i + 1] || 1e5;
        let g = rpm < e.n ? clamp((rpm - lo) / (e.n - lo)) : clamp((hi - rpm) / (hi - e.n));
        if (i === 0 && rpm < e.n) g = 1;
        if (i === NODES.length - 1 && rpm > e.n) g = 1;
        S(e.g.gain, Math.sqrt(g) * w * (k === 'on' ? 0.62 : 0.4) * lerp(0.72, 1.05, smooth(1500, 6500, rpm)) * (d.cut ? 0.25 : 1), 0.016);
        S(e.s.playbackRate, rpm / e.n, 0.012);
      });
    }
    S(this.eLP.frequency, lerp(900, 5200, thr * 0.65 + 0.35 * smooth(2000, 7000, rpm)), 0.04);
    const v = Math.abs(d.speed);
    const gr = [13, 13, 16, 19, 22, 24, 26][Math.max(0, d.gear)] || 13;
    S(this.whine[0].o.frequency, clamp((rpm / 60) * gr, 60, 5200), 0.012);
    S(this.whine[0].g.gain, 0.022 * smooth(3, 18, v) * (0.35 + 0.65 * thr), 0.05);
    S(this.whine[1].o.frequency, clamp(v * 29.5, 40, 3200), 0.012);
    S(this.whine[1].g.gain, 0.034 * smooth(5, 26, v) * (0.55 + 0.45 * Math.abs(thr - 0.3)), 0.05);
    S(this.turbo.o.frequency, 2600 + 6200 * d.boost, 0.08);
    S(this.turbo.g.gain, 0.0075 * d.boost * d.boost, 0.06);

    const L = this.L;
    const ct = d.ground;
    S(L.rumble.g.gain, ct * clamp(v / 32) * lerp(0.55, 1.05, d.rough), 0.06);
    S(L.rumble.f.frequency, 95 + v * 5.5, 0.1);
    S(L.wet.g.gain, ct * 0.17 * Math.pow(clamp(v / 38), 1.35) * lerp(1, 0.55, d.gravel) * d.wet, 0.06);
    S(L.wet.f.frequency, 1500 + v * 62, 0.1);
    S(L.gravel.g.gain, ct * 0.62 * clamp(v / 26) * Math.max(d.gravel, d.off * 0.7), 0.05);
    S(L.gravel.s.playbackRate, 0.7 + v * 0.016, 0.1);
    S(L.stones.g.gain, ct * 0.75 * clamp(v / 20) * Math.max(d.gravel * 0.9, d.off * 0.6, 0.06), 0.05);
    S(L.stones.s.playbackRate, 0.6 + v * 0.03, 0.1);
    S(L.skid.g.gain, ct * 0.42 * smooth(1.2, 7, d.slip) * lerp(1, 0.6, d.gravel), 0.04);
    S(L.skid.f.frequency, 560 + 40 * Math.min(d.slip, 12), 0.05);
    S(L.wind.g.gain, 0.34 * Math.pow(clamp(v / 44), 2), 0.1);
    S(L.rain.g.gain, 0.26 * d.rain, 0.2);
    S(L.rainH.g.gain, 0.035 * d.rain * (0.6 + v / 40), 0.2);
    S(L.wiper.g.gain, d.wiper * 0.085, 0.02);

    // 收油放炮
    if (this._thr > 0.7 && thr < 0.15 && rpm > 4200) this.pops = 3 + Math.floor(this.rand() * 4);
    this._thr = lerp(this._thr || 0, thr, Math.min(1, dt * 12));
    if (this.pops > 0 && this.rand() < dt * 17) {
      this.pops--;
      this.shot('pop', 0.22 + this.rand() * 0.3, 0.8 + this.rand() * 0.6, 2600);
    }
  }

  wipeEnd() {
    this.shot('wipe', 0.2, 0.92 + this.rand() * 0.16, 900);
  }

  // ---------------------------------------------------------------- 领航员语音
  say(text, { rate = 1.45, urgent = false } = {}) {
    if (!this.voiceOn || this.muted) return;
    const syn = window.speechSynthesis;
    if (!syn || !window.SpeechSynthesisUtterance) return;
    try {
      if (urgent) syn.cancel();
      else if (syn.speaking && syn.pending) syn.cancel();
      const u = new SpeechSynthesisUtterance(text);
      const L = lang();
      const V = (this.voices ||= {});
      // 每种语言各挑一次嗓音：优先本机语音，中文取普通话，英文取英式
      if (!V[L]) {
        const vs = syn.getVoices().filter((v) => v.lang.toLowerCase().startsWith(L));
        const best = (v) => (L === 'zh' ? /CN|Hans/i : /GB|UK/i).test(v.lang);
        V[L] = vs.find((v) => best(v) && v.localService) || vs.find(best) || vs.find((v) => v.localService) || vs[0] || null;
      }
      if (V[L]) u.voice = V[L];
      u.lang = tr('speech');
      u.rate = rate;
      u.pitch = 0.92;
      u.volume = clamp(this.volume * 1.15);
      this.speakT = 0.45 + text.length * tr('perChar') * 1.2;
      syn.speak(u);
    } catch {
      /* 浏览器不提供语音时静默，屏幕路书仍然可用 */
    }
  }

  hush() {
    try {
      window.speechSynthesis?.cancel();
    } catch {
      /* 忽略 */
    }
  }
}
