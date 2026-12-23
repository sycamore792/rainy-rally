// 赛段：中心线、路书、横断面高度。纯数学模块，物理、画面和测试共用。
import { clamp, lerp, smooth, rng, Noise, DEG } from './util.js';
import { t } from './i18n.js';

export const DS = 1; // 中心线采样间距（米）
export const START_S = 70; // 起点线
const RUNOFF = 260; // 终点线之后的缓冲

// 路书等级：数字越小弯越急
const GRADE = {
  1: { R: 14, ang: [125, 165] },
  2: { R: 23, ang: [60, 105] },
  3: { R: 37, ang: [45, 95] },
  4: { R: 58, ang: [35, 80] },
  5: { R: 92, ang: [25, 62] },
  6: { R: 155, ang: [16, 42] },
};

// ---- 赛段编排 ------------------------------------------------------------
// 开头几百米手工编排，后面按种子生成并反复检验，直到路线不自交
function layout(seed, target) {
  const r = rng(seed);
  const segs = [];
  let len = 0;
  let heading = 0; // 相对总方向的偏角（度）
  const straight = (L, o = {}) => {
    segs.push({ t: 'S', L, ...o });
    len += L;
  };
  const turn = (dir, g, ang, o = {}) => {
    const R = (o.R || GRADE[g].R) * (o.R ? 1 : r.range(0.92, 1.1));
    segs.push({ t: 'C', dir, g, ang, R, ...o });
    len += R * ang * DEG * 1.35;
    heading += dir * ang;
  };

  straight(START_S + 75);
  turn(1, 5, 46);
  straight(26);
  turn(-1, 4, 58);
  straight(48);
  turn(1, 3, 72);
  straight(95, { crest: 1.5 });
  turn(-1, 5, 38);
  turn(1, 4, 44, { link: true });
  straight(40);

  let sinceHairpin = 0;
  let lastDir = 1;
  while (len < target) {
    let dir = r() < 0.62 ? -lastDir : lastDir;
    if (heading > 55) dir = -1;
    if (heading < -55) dir = 1;
    const x = r();
    let g = x < 0.05 ? 1 : x < 0.17 ? 2 : x < 0.39 ? 3 : x < 0.65 ? 4 : x < 0.87 ? 5 : 6;
    sinceHairpin += 1;
    if (g === 1 && (sinceHairpin < 14 || Math.sign(heading) === dir || Math.abs(heading) < 25)) g = 3;
    if (g === 1) sinceHairpin = 0;
    let ang = r.range(...GRADE[g].ang);
    if (Math.abs(heading + dir * ang) > 105) ang = Math.max(18, 105 - Math.abs(heading));
    const o = {};
    if (g >= 3 && g <= 5 && ang > 50 && r() < 0.24) o.tight = true;
    else if (g >= 2 && g <= 4 && ang > 55 && r() < 0.2) o.open = true;
    if (segs[segs.length - 1].t === 'C') o.link = true;
    turn(dir, g, ang, o);
    lastDir = dir;
    if (r() < 0.27) continue; // 连续弯
    const L = r() < 0.15 ? r.range(130, 210) : r.range(24, 92);
    const so = {};
    if (L > 60 && r() < 0.36) so.crest = r.range(1.1, 2.1);
    else if (L > 60 && r() < 0.25) so.dip = r.range(0.9, 1.6);
    straight(L, so);
  }
  turn(-lastDir, 6, 24);
  straight(150);
  straight(RUNOFF);
  return segs;
}

function integrate(segs) {
  const K = [];
  const marks = [];
  for (const g of segs) {
    const s0 = K.length;
    if (g.t === 'S') {
      for (let i = 0; i < g.L; i++) K.push(0);
      marks.push({ ...g, s0, s1: K.length });
      continue;
    }
    const k = (g.dir / g.R) * 1;
    const A = g.ang * DEG;
    const Lt = clamp(g.R * 0.55, 10, 34);
    const Lc = Math.max(4, A * g.R - Lt);
    const prof = [];
    for (let i = 0; i < Lt; i++) prof.push(smooth(0, 1, (i + 0.5) / Lt));
    for (let i = 0; i < Lc; i++) {
      const u = i / Lc;
      let m = 1;
      if (g.tight) m = lerp(0.72, 1.3, smooth(0.25, 0.8, u));
      if (g.open) m = lerp(1.18, 0.7, smooth(0.3, 0.85, u));
      prof.push(m);
    }
    const last = prof[prof.length - 1];
    for (let i = 0; i < Lt; i++) prof.push(last * (1 - smooth(0, 1, (i + 0.5) / Lt)));
    let sum = 0;
    for (const p of prof) sum += p;
    const fix = A / (sum * Math.abs(k));
    for (const p of prof) K.push(k * p * fix);
    marks.push({ ...g, s0, s1: K.length, apex: s0 + Lt + Lc * 0.5 });
  }
  const n = K.length;
  const px = new Float64Array(n);
  const pz = new Float64Array(n);
  const th = new Float64Array(n);
  let x = 0;
  let z = 0;
  let a = -Math.PI / 2;
  for (let i = 0; i < n; i++) {
    px[i] = x;
    pz[i] = z;
    th[i] = a;
    const am = a + K[i] * 0.5;
    x += Math.cos(am);
    z += Math.sin(am);
    a += K[i];
  }
  return { n, K: Float32Array.from(K), px, pz, th, marks };
}

function selfClearance(c, gap, step = 8) {
  let best = 1e9;
  for (let i = 0; i < c.n; i += step) {
    for (let j = i + gap; j < c.n; j += step) {
      const d = Math.hypot(c.px[i] - c.px[j], c.pz[i] - c.pz[j]);
      if (d < best) best = d;
      if (d > 400) j += Math.floor((d - 300) / step) * step;
    }
  }
  return best;
}

function blur(a, r, pass = 2) {
  const n = a.length;
  let src = Float64Array.from(a);
  for (let p = 0; p < pass; p++) {
    const dst = new Float64Array(n);
    let sum = 0;
    let cnt = 0;
    for (let i = -r; i <= r; i++) {
      if (i >= 0 && i < n) {
        sum += src[i];
        cnt++;
      }
    }
    for (let i = 0; i < n; i++) {
      dst[i] = sum / cnt;
      const add = i + r + 1;
      const rem = i - r;
      if (add < n) {
        sum += src[add];
        cnt++;
      }
      if (rem >= 0) {
        sum -= src[rem];
        cnt--;
      }
    }
    src = dst;
  }
  return src;
}

// ---- 赛段对象 ------------------------------------------------------------
export class Stage {
  constructor(seed = 7, targetLength = 4300) {
    let c = null;
    let used = seed;
    for (let k = 0; k < 400; k++) {
      used = seed + k * 1013;
      c = integrate(layout(used, targetLength));
      if (selfClearance(c, 170) > 92) break;
    }
    this.seed = used;
    const n = (this.n = c.n);
    this.K = c.K;
    this.px = c.px;
    this.pz = c.pz;
    this.th = c.th;
    this.marks = c.marks;
    this.startS = START_S;
    this.finishS = n - RUNOFF;
    this.length = this.finishS - this.startS;

    const N = (this.noise = new Noise(used + 11));
    const M = (this.noiseB = new Noise(used + 77));

    // 纵断面：大起伏 + 坡顶/洼地
    const y = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      y[i] = 17 * N.n1(i / 520 + 3.1) + 5.5 * N.n1(i / 210 + 9.7) + 1.1 * N.n1(i / 74 + 1.3);
    }
    for (const m of c.marks) {
      const amp = m.crest || (m.dip ? -m.dip : 0);
      if (!amp) continue;
      const mid = lerp(m.s0, m.s1, 0.5);
      m.featureS = mid;
      const w = 15;
      for (let i = Math.max(0, Math.floor(mid - 60)); i < Math.min(n, mid + 60); i++) {
        const u = (i - mid) / w;
        y[i] += amp * Math.exp(-u * u);
      }
    }
    this.py = blur(y, 4, 2);

    // 路宽、超高、路面类型、泥、周边植被特征
    this.half = new Float32Array(n);
    this.bank = new Float32Array(n);
    this.gravel = new Float32Array(n);
    this.mud = new Float32Array(n);
    this.biome = new Float32Array(n); // 0 针叶密林 → 1 阔叶灌木
    this.mist = new Float32Array(n);
    this.clear = [new Float32Array(n), new Float32Array(n)]; // 路边到林缘的距离 [左,右]
    this.hill = [new Float32Array(n), new Float32Array(n)]; // 路边坡高
    this.ditch = [new Float32Array(n), new Float32Array(n)];
    this.verge = [new Float32Array(n), new Float32Array(n)];

    const kS = blur(c.K, 9, 2);
    this.kSmooth = Float32Array.from(kS);
    const total = this.length;
    const gravelSpans = [
      [0.335, 0.455],
      [0.7, 0.79],
    ];
    this.gravelSpans = gravelSpans.map(([a, b]) => [START_S + a * total, START_S + b * total]);
    for (let i = 0; i < n; i++) {
      const k = kS[i];
      let g = 0;
      for (const [a, b] of this.gravelSpans) g = Math.max(g, smooth(a - 8, a + 8, i) * (1 - smooth(b - 8, b + 8, i)));
      this.gravel[i] = g;
      this.half[i] = 2.75 + 0.28 * N.n1(i / 60 + 21) + 0.5 * smooth(0.012, 0.05, Math.abs(k)) + 0.1 * g;
      this.bank[i] = clamp(-k * 1.5, -0.055, 0.055) + 0.012 * N.n1(i / 80 + 40);
      this.mud[i] = clamp(0.36 + 0.55 * N.n1(i / 85 + 60) + 0.5 * smooth(0.012, 0.04, Math.abs(k)), 0, 1);
      this.biome[i] = clamp(0.5 + 0.75 * N.n1(i / 230 + 5.5) + 0.2 * N.n1(i / 60 + 90), 0, 1);
      this.mist[i] = clamp(0.42 + 0.8 * M.n1(i / 330 + 2.2), 0, 1);
      for (let sd = 0; sd < 2; sd++) {
        const o = sd * 200;
        const inner = k * (sd ? 1 : -1) > 0 ? smooth(0.006, 0.03, Math.abs(k)) : 0;
        let cl = 3.1 + 1.6 * M.n1(i / 48 + o) + 1.1 * M.n1(i / 17 + o + 50) - 0.9 * inner;
        const meadow = smooth(0.42, 0.62, M.n1(i / 210 + o + 120));
        cl += meadow * 20;
        this.clear[sd][i] = Math.max(1.5, cl);
        const h = 1.9 * M.n1(i / 95 + o + 13) + 1.3 * M.n1(i / 38 + o + 31);
        this.hill[sd][i] = clamp(h * 1.5 + 0.35, -2.6, 3.8) * (1 - 0.6 * meadow);
        this.ditch[sd][i] = 0.36 * smooth(-0.2, 0.5, M.n1(i / 70 + o + 70));
        this.verge[sd][i] = 0.75 + 0.5 * M.n1(i / 33 + o + 95);
      }
    }
    // 起点附近保持笔直、平整
    for (let i = 0; i < 110; i++) {
      const w = 1 - smooth(70, 110, i);
      this.bank[i] *= 1 - w;
      this.half[i] = lerp(this.half[i], 3.0, w);
      this.ditch[0][i] *= 1 - w;
      this.ditch[1][i] *= 1 - w;
    }

    this.#buildZones(rng(used + 9));
    this.#buildHash();
    this.#buildNotes();
  }

  // 观众区、原木堆、护栏：提前把林缘让开
  #buildZones(r) {
    const Z = (this.zones = []);
    const free = (s, gap) => Z.every((z) => Math.abs(z.s - s) > gap);
    const open = (z, len, depth) => {
      const c = this.clear[z.sd];
      const h = this.hill[z.sd];
      const dt = this.ditch[z.sd];
      for (let i = Math.max(0, Math.floor(z.s - len)); i < Math.min(this.n, z.s + len); i++) {
        const w = smooth(0, 1, 1.6 - (Math.abs(i - z.s) / len) * 1.6);
        c[i] = lerp(c[i], Math.max(c[i], depth), w);
        h[i] = lerp(h[i], clamp(h[i], 0.05, 0.9), w);
        dt[i] *= 1 - w;
      }
    };
    const turns = this.marks.filter((m) => m.t === 'C' && m.s0 > START_S + 90 && m.s1 < this.finishS - 60);
    const slow = turns.filter((m) => m.g <= 4).sort((a, b) => a.g - b.g || b.ang - a.ang);
    for (const m of slow) {
      if (Z.length >= 9) break;
      const s = Math.round(lerp(m.apex, m.s1, 0.3));
      if (!free(s, 260)) continue;
      const z = { kind: 'crowd', s, sd: m.dir > 0 ? 1 : 0, len: 15 };
      Z.push(z);
      open(z, 17, 9.5);
    }
    for (const sg of [[START_S + 6, 'start'], [this.finishS + 8, 'finish']]) for (const sd of [0, 1]) {
      const z = { kind: 'crowd', s: sg[0], sd, len: 16 };
      Z.push(z);
      open(z, 24, 10);
    }
    for (let k = 0; k < 60 && Z.filter((z) => z.kind === 'logs').length < 11; k++) {
      const s = Math.round(r.range(START_S + 140, this.finishS - 60));
      const sd = r.int(0, 1);
      const inner = this.kSmooth[s] * (sd ? 1 : -1);
      if (!free(s, 90) || inner < -0.012) continue;
      const z = { kind: 'logs', s, sd, len: 7 };
      Z.push(z);
      open(z, 9, 7.5);
    }
    // 护栏：外侧落差大的快弯
    for (const m of turns) {
      if (m.g < 3 || m.g > 5 || Z.filter((z) => z.kind === 'rail').length >= 6) continue;
      const sd = m.dir > 0 ? 0 : 1;
      if (!Z.every((z) => z.sd !== sd || Math.abs(z.s - m.apex) > 60) || r() < 0.35) continue;
      const a = Math.floor(m.s0 + 4);
      const b = Math.floor(Math.min(m.s1 + 6, a + 74));
      Z.push({ kind: 'rail', s: (a + b) / 2, a, b, sd });
      for (let i = a - 14; i < b + 14; i++) {
        const w = smooth(a - 14, a, i) * (1 - smooth(b, b + 14, i));
        this.clear[sd][i] = lerp(this.clear[sd][i], Math.max(this.clear[sd][i], 3.6), w);
        this.ditch[sd][i] *= 1 - w;
        this.hill[sd][i] = lerp(this.hill[sd][i], Math.min(this.hill[sd][i], -1.4), w);
      }
    }
  }

  #buildHash() {
    this.cell = 24;
    this.hash = new Map();
    this.hashStep = 4;
    for (let i = 0; i < this.n; i += this.hashStep) {
      const key = this.#key(Math.floor(this.px[i] / this.cell), Math.floor(this.pz[i] / this.cell));
      let a = this.hash.get(key);
      if (!a) this.hash.set(key, (a = []));
      a.push(i);
    }
  }

  #key(a, b) {
    return (a + 4096) * 8192 + (b + 4096);
  }

  // 半径 rad 内的粗采样点
  near(x, z, rad, out = []) {
    out.length = 0;
    const c = this.cell;
    const x0 = Math.floor((x - rad) / c);
    const x1 = Math.floor((x + rad) / c);
    const z0 = Math.floor((z - rad) / c);
    const z1 = Math.floor((z + rad) / c);
    for (let a = x0; a <= x1; a++) {
      for (let b = z0; b <= z1; b++) {
        const l = this.hash.get(this.#key(a, b));
        if (l) for (const i of l) out.push(i);
      }
    }
    return out;
  }

  // 全局投影：返回最近的 {s, d}，d 右正左负；太远则 null
  locate(x, z, rad = 120) {
    const c = this.near(x, z, rad, (this._tmp ||= []));
    let best = -1;
    let bd = rad * rad;
    for (const i of c) {
      const dx = x - this.px[i];
      const dz = z - this.pz[i];
      const d = dx * dx + dz * dz;
      if (d < bd) {
        bd = d;
        best = i;
      }
    }
    if (best < 0) return null;
    return this.project(x, z, best, this.hashStep + 1);
  }

  // 局部投影：从 hint 附近滑动寻找最近点
  project(x, z, hint, win = 40) {
    const n = this.n;
    let i = clamp(Math.round(hint), 0, n - 1);
    const f = (j) => (x - this.px[j]) ** 2 + (z - this.pz[j]) ** 2;
    let d = f(i);
    for (let k = 0; k < win; k++) {
      const a = i > 0 ? f(i - 1) : Infinity;
      const b = i < n - 1 ? f(i + 1) : Infinity;
      if (a < d && a <= b) {
        i--;
        d = a;
      } else if (b < d) {
        i++;
        d = b;
      } else break;
    }
    const c = Math.cos(this.th[i]);
    const s = Math.sin(this.th[i]);
    const dx = x - this.px[i];
    const dz = z - this.pz[i];
    const along = clamp(dx * c + dz * s, -1, 1);
    const R = this._proj || (this._proj = { s: 0, d: 0, i: 0 });
    R.s = clamp(i + along, 0, n - 1.001);
    R.d = -dx * s + dz * c;
    R.i = i;
    return R;
  }

  lerpArr(a, s) {
    const i = clamp(Math.floor(s), 0, this.n - 2);
    return lerp(a[i], a[i + 1], s - i);
  }

  frame(s, o = {}) {
    const i = clamp(Math.floor(s), 0, this.n - 2);
    const t = clamp(s - i, 0, 1);
    o.x = lerp(this.px[i], this.px[i + 1], t);
    o.y = lerp(this.py[i], this.py[i + 1], t);
    o.z = lerp(this.pz[i], this.pz[i + 1], t);
    const a = lerp(this.th[i], this.th[i + 1], t);
    o.th = a;
    o.tx = Math.cos(a);
    o.tz = Math.sin(a);
    o.rx = -o.tz;
    o.rz = o.tx;
    o.slope = this.py[i + 1] - this.py[i];
    return o;
  }

  // 横断面高度：s 为里程，d 为横向偏移，(x,z) 供世界空间噪声使用
  crossHeight(s, d, x, z) {
    const i = clamp(Math.floor(s), 0, this.n - 2);
    const t = clamp(s - i, 0, 1);
    const sd = d < 0 ? 0 : 1;
    const a = Math.abs(d);
    const half = lerp(this.half[i], this.half[i + 1], t);
    const yc = lerp(this.py[i], this.py[i + 1], t);
    const bank = lerp(this.bank[i], this.bank[i + 1], t);
    const crown = 0.05;
    if (a <= half) {
      const q = a / half;
      return yc + bank * d - crown * q * q;
    }
    const u = a - half;
    const sg = sd ? 1 : -1;
    const vw = lerp(this.verge[sd][i], this.verge[sd][i + 1], t);
    const dd = lerp(this.ditch[sd][i], this.ditch[sd][i + 1], t);
    const H = lerp(this.hill[sd][i], this.hill[sd][i + 1], t);
    let y = yc + bank * sg * (half + 2.5 * (1 - Math.exp(-u / 2.5))) - crown;
    y -= 0.03 * smooth(0, 0.12, u) + 0.055 * Math.min(u, vw);
    const q = clamp((u - vw * 0.8) / 1.7);
    y -= dd * 16 * q * q * (1 - q) * (1 - q);
    y += H * smooth(vw + 0.7, vw + 7.5, u);
    y += this.noise.n2(x * 0.62, z * 0.62) * 0.055 * smooth(0.1, 1.2, u);
    y += this.noise.n2(x * 0.17 + 5, z * 0.17) * 0.42 * smooth(1.5, 9, u);
    y += this.noiseB.n2(x * 0.035, z * 0.035 + 9) * 3.4 * smooth(6, 40, u);
    return y;
  }

  // 远处地形：对附近路段做距离反比加权，保证处处连续
  farHeight(x, z) {
    const c = this.near(x, z, 118, (this._tmp2 ||= []));
    return c.length ? this.farHeightFrom(c, x, z) : null;
  }

  farHeightFrom(c, x, z) {
    let W = 0;
    let Y = 0;
    let Yh = 0;
    let dm = 1e12;
    let im = 0;
    let cm = 0;
    for (let q = 0; q < c.length; q++) {
      const i = c[q];
      const dx = x - this.px[i];
      const dz = z - this.pz[i];
      const d2 = dx * dx + dz * dz;
      const cr = -dx * Math.sin(this.th[i]) + dz * Math.cos(this.th[i]);
      if (d2 < dm) {
        dm = d2;
        im = i;
        cm = cr;
      }
      const e = d2 + 6;
      const w = 1 / (e * e * e);
      W += w;
      Y += w * this.py[i];
      Yh += w * this.hill[cr < 0 ? 0 : 1][i];
    }
    const dist = Math.sqrt(dm);
    const u = Math.max(0, dist - this.half[im]);
    let y = Y / W + (Yh / W) * smooth(1.45, 8.2, u);
    y += this.noise.n2(x * 0.17 + 5, z * 0.17) * 0.42 * smooth(1.5, 9, u);
    y += this.noiseB.n2(x * 0.035, z * 0.035 + 9) * 3.4 * smooth(6, 40, u);
    this._farU = u;
    this._farI = im;
    this._farD = cm < 0 ? -dist : dist;
    return y;
  }

  // 每侧条带可以铺到多宽（内弯半径小时收窄，避免网格翻折）
  reach(i, sd) {
    if (!this._reach) {
      this._reach = [0, 1].map((side) => {
        const lim = new Float64Array(this.n);
        for (let j = 0; j < this.n; j++) {
          const k = this.kSmooth[j] * (side ? 1 : -1);
          lim[j] = k > 0.004 ? Math.min(15, 0.72 / k) : 15;
        }
        const mn = new Float64Array(this.n);
        for (let j = 0; j < this.n; j++) {
          let m = 15;
          for (let q = -10; q <= 10; q += 2) m = Math.min(m, lim[clamp(j + q, 0, this.n - 1)]);
          mn[j] = m;
        }
        return Float32Array.from(blur(mn, 5, 2));
      });
    }
    return this._reach[sd][i];
  }

  // 物理用：地面高度 + 表面类型；hint 为上次所在里程
  ground(x, z, hint, out) {
    const p = this.project(x, z, hint);
    const sd = p.d < 0 ? 0 : 1;
    const a = Math.abs(p.d);
    out.s = p.s;
    out.d = p.d;
    if (a < 13.5) {
      out.y = this.crossHeight(p.s, p.d, x, z);
    } else {
      const f = this.farHeight(x, z);
      out.y = f === null ? this.py[p.i] : f;
    }
    out.half = this.half[p.i];
    out.u = a - out.half;
    out.gravel = this.gravel[p.i];
    out.vw = this.verge[sd][p.i];
    return out;
  }

  // ---- 路书 ---------------------------------------------------------------
  #buildNotes() {
    const notes = [];
    const m = this.marks;
    for (let i = 0; i < m.length; i++) {
      const g = m[i];
      if (g.t === 'S') {
        if (g.crest && g.featureS > this.startS + 20 && g.featureS < this.finishS) {
          notes.push({ kind: 'crest', s: g.featureS, big: g.crest > 1.6 });
        }
        continue;
      }
      if (g.s0 < this.startS) continue;
      if (g.s0 > this.finishS) break;
      const n = { kind: 'turn', s: g.s0, end: g.s1, apex: g.apex, dir: g.dir, g: g.g, ang: g.ang, mods: [] };
      if (g.tight) n.mods.push('tight');
      if (g.open) n.mods.push('open');
      if (!g.tight && !g.open && g.g > 1 && g.ang > 72) n.mods.push('long');
      notes.push(n);
    }
    for (const [a] of this.gravelSpans) notes.push({ kind: 'gravel', s: a });
    for (const [, b] of this.gravelSpans) notes.push({ kind: 'tarmac', s: b });
    notes.push({ kind: 'finish', s: this.finishS });
    notes.sort((a, b) => a.s - b.s);
    for (let i = 0; i < notes.length; i++) {
      const a = notes[i];
      const nx = notes[i + 1];
      const end = a.kind === 'turn' ? a.end : a.s;
      a.gap = nx ? Math.max(0, nx.s - end) : 0; // 到下一条的直线距离
      a.link = a.gap < 22;
    }
    this.notes = notes;
  }
}

// 一条路书的文字（当前语言），屏幕与语音共用
export function noteText(n) {
  if (n.kind === 'turn') return t('turn', n);
  if (n.kind === 'crest') return t(n.big ? 'jump' : 'crest');
  return t(n.kind); // gravel / tarmac / finish
}

export function speakDistance(m) {
  const d = Math.round(m / 10) * 10;
  return d < 40 ? '' : t('distance', d);
}
