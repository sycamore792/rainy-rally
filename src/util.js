// 通用数学、随机数与噪声（无 DOM 依赖，可在 Node 里测试）

export const clamp = (x, a = 0, b = 1) => (x < a ? a : x > b ? b : x);
export const lerp = (a, b, t) => a + (b - a) * t;
export const smooth = (a, b, x) => {
  const t = clamp((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};
// 超过 knee 后逐渐变缓，趋近 max
export const soft = (u, knee, max) => {
  const a = Math.abs(u);
  if (a <= knee) return u;
  return Math.sign(u) * (knee + (max - knee) * (1 - Math.exp(-(a - knee) / (max - knee))));
};
export const TAU = Math.PI * 2;
export const DEG = Math.PI / 180;

export function rng(seed) {
  let a = seed >>> 0;
  const f = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  f.range = (lo, hi) => lo + (hi - lo) * f();
  f.int = (lo, hi) => Math.floor(lo + (hi - lo + 1) * f());
  f.pick = (arr) => arr[Math.floor(f() * arr.length)];
  f.sign = () => (f() < 0.5 ? -1 : 1);
  f.gauss = () => {
    let u = 0;
    while (u < 1e-6) u = f();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(TAU * f());
  };
  return f;
}

export function hash2(x, y, seed = 0) {
  let h = Math.imul(x | 0, 374761393) ^ Math.imul(y | 0, 668265263) ^ Math.imul(seed | 0, 1274126177);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

export class Noise {
  constructor(seed = 1) {
    const r = rng(seed);
    const p = new Uint8Array(256);
    for (let i = 0; i < 256; i++) p[i] = i;
    for (let i = 255; i > 0; i--) {
      const j = Math.floor(r() * (i + 1));
      const t = p[i];
      p[i] = p[j];
      p[j] = t;
    }
    this.p = new Uint8Array(512);
    for (let i = 0; i < 512; i++) this.p[i] = p[i & 255];
    this.g1 = new Float32Array(256);
    for (let i = 0; i < 256; i++) this.g1[i] = r() * 2 - 1;
  }

  // 1D 梯度噪声，约 [-1,1]
  n1(x) {
    const i = Math.floor(x);
    const f = x - i;
    const u = f * f * f * (f * (f * 6 - 15) + 10);
    const a = this.g1[this.p[i & 255]] * f;
    const b = this.g1[this.p[(i + 1) & 255]] * (f - 1);
    return 2.2 * (a + (b - a) * u);
  }

  // 2D 梯度噪声，约 [-1,1]；per 不为 0 时按整数周期重复
  n2(x, y, per = 0) {
    let xi = Math.floor(x);
    let yi = Math.floor(y);
    const xf = x - xi;
    const yf = y - yi;
    let x1 = xi + 1;
    let y1 = yi + 1;
    if (per) {
      xi = ((xi % per) + per) % per;
      yi = ((yi % per) + per) % per;
      x1 = ((x1 % per) + per) % per;
      y1 = ((y1 % per) + per) % per;
    }
    const p = this.p;
    const u = xf * xf * xf * (xf * (xf * 6 - 15) + 10);
    const v = yf * yf * yf * (yf * (yf * 6 - 15) + 10);
    const aa = p[p[xi & 255] + (yi & 255)];
    const ab = p[p[xi & 255] + (y1 & 255)];
    const ba = p[p[x1 & 255] + (yi & 255)];
    const bb = p[p[x1 & 255] + (y1 & 255)];
    const a = lerp(grad2(aa, xf, yf), grad2(ba, xf - 1, yf), u);
    const b = lerp(grad2(ab, xf, yf - 1), grad2(bb, xf - 1, yf - 1), u);
    return 1.5 * lerp(a, b, v);
  }

  fbm2(x, y, oct = 4, per = 0, gain = 0.5) {
    let s = 0;
    let a = 1;
    let n = 0;
    let f = 1;
    for (let i = 0; i < oct; i++) {
      s += a * this.n2(x * f + i * 17.3 * (per ? 0 : 1), y * f + i * 9.1 * (per ? 0 : 1), per ? per * f : 0);
      n += a;
      a *= gain;
      f *= 2;
    }
    return s / n;
  }

  n3(x, y, z) {
    const xi = Math.floor(x);
    const yi = Math.floor(y);
    const zi = Math.floor(z);
    const xf = x - xi;
    const yf = y - yi;
    const zf = z - zi;
    const u = xf * xf * (3 - 2 * xf);
    const v = yf * yf * (3 - 2 * yf);
    const w = zf * zf * (3 - 2 * zf);
    const p = this.p;
    const g = this.g1;
    const at = (i, j, k) => g[p[p[p[(xi + i) & 255] + ((yi + j) & 255)] + ((zi + k) & 255)]];
    const l = lerp;
    return l(
      l(l(at(0, 0, 0), at(1, 0, 0), u), l(at(0, 1, 0), at(1, 1, 0), u), v),
      l(l(at(0, 0, 1), at(1, 0, 1), u), l(at(0, 1, 1), at(1, 1, 1), u), v),
      w,
    );
  }
}

function grad2(h, x, y) {
  switch (h & 7) {
    case 0: return x + y;
    case 1: return x - y;
    case 2: return -x + y;
    case 3: return -x - y;
    case 4: return 1.414 * x;
    case 5: return -1.414 * x;
    case 6: return 1.414 * y;
    default: return -1.414 * y;
  }
}

export function fmtTime(t) {
  if (!Number.isFinite(t)) return '--:--.-';
  const m = Math.floor(t / 60);
  const s = t - m * 60;
  return `${m}:${s < 10 ? '0' : ''}${s.toFixed(2)}`;
}

export function fmtDelta(t) {
  return `${t < 0 ? '−' : '+'}${Math.abs(t).toFixed(2)}`;
}
