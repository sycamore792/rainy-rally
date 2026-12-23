// 预计算衣袖与手套筒口的褶皱：把略长的布筒套在弯曲、扭转的手臂上做布料模拟（位置约束法），
// 再沿手臂中心线展开成高度图。用法：node tools/cloth.mjs，结果写入 src/cloth.js
// 调参：node tools/cloth.mjs --preview <目录> [--fast] [--only sheet] [--seeds 1,2,3]，只输出明暗预览图
import { writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';

const TAU = Math.PI * 2;
const lerp = (a, b, t) => a + (b - a) * t;
const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const smooth = (a, b, x) => {
  const t = clamp((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};
const rng = (s) => () => {
  s = (s + 0x6d2b79f5) | 0;
  let t = Math.imul(s ^ (s >>> 15), 1 | s);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

// 手臂中心线：在 s = joint 处以 flex 弧度弯折，内侧朝 +Y。与 driver.js 里 Arm.pose 的曲线一致
function centerline(len, joint, flex, bend) {
  const n = Math.round(len / 0.0005);
  const P = new Float64Array((n + 1) * 2);
  const T = new Float64Array((n + 1) * 2);
  const u2 = [Math.cos(flex), Math.sin(flex)];
  for (let i = 0; i <= n; i++) {
    const s = (i / n) * len;
    let x;
    let y = 0;
    let tx = 1;
    let ty = 0;
    if (s < joint - bend) x = s;
    else if (s < joint + bend) {
      const q = (s - joint + bend) / (2 * bend);
      const a = (1 - q) * (1 - q);
      const b = 2 * q * (1 - q);
      const c = q * q;
      x = a * (joint - bend) + b * joint + c * (joint + u2[0] * bend);
      y = c * u2[1] * bend;
      tx = 1 - q + u2[0] * q;
      ty = u2[1] * q;
      const l = Math.hypot(tx, ty);
      tx /= l;
      ty /= l;
    } else {
      x = joint + u2[0] * (s - joint);
      y = u2[1] * (s - joint);
      [tx, ty] = u2;
    }
    P.set([x, y], i * 2);
    T.set([tx, ty], i * 2);
  }
  return { n, len, P, T };
}

/*
 o.len 布筒占用的手臂长度；o.joint/o.flex/o.bend 弯折；o.r(s) 布筒半径；o.body(s) 手臂半径
 o.slack 轴向余量；o.twist 末端扭转；o.loose 周向余量；o.stiff 抗弯；o.g 重力（朝 -Y）
*/
function simulate(o) {
  const rand = rng(o.seed);
  let NU = o.nu;
  let NV = o.nv;
  let X = null;
  let Q = null; // 上一帧位置
  let near = null;
  const waves = Array.from({ length: 14 }, () => [rand() * 5 + 1, Math.floor(rand() * 5), rand() * TAU, rand() - 0.5]);
  const at = (i, j) => (i * NU + ((j % NU) + NU) % NU) * 3;
  const ring = (cl, i, tw, out) => {
    const s = (i / NV) * o.len;
    const k = Math.round((s / o.len) * cl.n);
    const r = o.r(s);
    for (let j = 0; j < NU; j++) {
      const a = (j / NU) * TAU + tw;
      const c = Math.cos(a) * r; // 沿弯折内侧
      const z = Math.sin(a) * r;
      const q = at(i, j);
      out[q] = cl.P[k * 2] - cl.T[k * 2 + 1] * c;
      out[q + 1] = cl.P[k * 2 + 1] + cl.T[k * 2] * c;
      out[q + 2] = z;
    }
  };
  for (let level = 0; level < o.levels.length; level++) {
    const L = o.levels[level];
    if (level === 0) {
      X = new Float64Array((NV + 1) * NU * 3);
      const cl = centerline(o.len, o.joint, o.flex0, o.bend);
      for (let i = 0; i <= NV; i++) ring(cl, i, 0, X);
      // 平滑随机扰动，打破对称
      for (let i = 1; i < NV; i++) {
        for (let j = 0; j < NU; j++) {
          const q = at(i, j);
          let h = 0;
          for (const [f, m, p, w] of waves) h += w * Math.sin(f * (i / NV) * o.len * 24 + m * (j / NU) * TAU + p);
          const a = (j / NU) * TAU;
          X[q + 1] += Math.cos(a) * h * 0.0016;
          X[q + 2] += Math.sin(a) * h * 0.0016;
        }
      }
    } else {
      // 网格加密一倍，延续上一级的褶子
      const nu = NU * 2;
      const nv = NV * 2;
      const Y = new Float64Array((nv + 1) * nu * 3);
      for (let i = 0; i <= nv; i++) {
        for (let j = 0; j < nu; j++) {
          const i0 = i >> 1;
          const i1 = Math.min(NV, i0 + (i & 1));
          const j0 = j >> 1;
          const j1 = j0 + (j & 1);
          for (let k = 0; k < 3; k++) Y[(i * nu + j) * 3 + k] = (X[at(i0, j0) + k] + X[at(i1, j0) + k] + X[at(i0, j1) + k] + X[at(i1, j1) + k]) / 4;
        }
      }
      NU = nu;
      NV = nv;
      X = Y;
    }
    Q = X.slice();
    near = new Int32Array((NV + 1) * NU);
    const cl0 = centerline(o.len, o.joint, o.flex, o.bend);
    for (let i = 0; i <= NV; i++) near.fill(Math.round((i / NV) * cl0.n), i * NU, (i + 1) * NU);
    const ds = o.len / NV;
    const sp = L.span;
    const solve = (a, b, len, k) => {
      const dx = X[b] - X[a];
      const dy = X[b + 1] - X[a + 1];
      const dz = X[b + 2] - X[a + 2];
      const d = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1e-9;
      const f = ((d - len) / d) * 0.5 * k;
      X[a] += dx * f;
      X[a + 1] += dy * f;
      X[a + 2] += dz * f;
      X[b] -= dx * f;
      X[b + 1] -= dy * f;
      X[b + 2] -= dz * f;
    };
    let cl = cl0;
    // 每处布料的余量略有不同，褶子才会有大有小
    const ease = new Float64Array((NV + 1) * NU);
    for (let i = 0; i <= NV; i++) {
      for (let j = 0; j < NU; j++) {
        let h = 0;
        for (const [f, m, p, w] of waves) h += w * Math.sin(f * (i / NV) * o.len * 19 + m * (j / NU) * TAU + p * 1.7);
        ease[i * NU + j] = o.slack * o.where((i / NV) * o.len) * clamp(1 + h * 0.42, 0.15, 2.1);
      }
    }
    for (let t = 0; t < L.steps; t++) {
      const k = level ? 1 : smooth(0, 0.62, t / L.steps);
      if (level === 0) cl = centerline(o.len, o.joint, lerp(o.flex0, o.flex, k), o.bend);
      const tw = o.twist * k;
      const damp = level ? 0.9 : t > L.steps * 0.75 ? 0.9 : 0.965;
      for (let q = 0; q < X.length; q += 3) {
        for (let c = 0; c < 3; c++) {
          const v = (X[q + c] - Q[q + c]) * damp;
          Q[q + c] = X[q + c];
          X[q + c] += v;
        }
        X[q + 1] -= o.g;
      }
      for (let it = 0; it < L.iters; it++) {
        const fwd = it & 1;
        for (let ii = 0; ii <= NV; ii++) {
          const i = fwd ? ii : NV - ii;
          const s = i * ds;
          const c0 = ((o.r(s) * TAU) / NU) * (1 + o.loose * k);
          for (let j = 0; j < NU; j++) {
            const a = at(i, j);
            solve(a, at(i, j + 1), c0, 0.9);
            solve(a, at(i, j + sp), Math.min(c0 * sp, 2 * o.r(s) * Math.sin((Math.PI * sp) / NU) * (1 + o.loose * k)), o.stiff);
            const slack = 1 + ease[i * NU + j] * k;
            if (i < NV) {
              const l = ds * slack;
              solve(a, at(i + 1, j), l, 0.9);
              const di = Math.hypot(l, c0);
              solve(a, at(i + 1, j + 1), di, 0.28);
              solve(a, at(i + 1, j - 1), di, 0.28);
            }
            if (i + sp <= NV) solve(a, at(i + sp, j), ds * slack * sp, o.stiff);
          }
        }
        ring(cl, 0, 0, X);
        ring(cl, NV, tw, X);
        // 手臂在里面顶着，外面留一点上限
        for (let i = 1; i < NV; i++) {
          for (let j = 0; j < NU; j++) {
            const v = i * NU + j;
            const q = v * 3;
            let m = near[v];
            const D = (n) => (X[q] - cl.P[n * 2]) ** 2 + (X[q + 1] - cl.P[n * 2 + 1]) ** 2;
            let d = D(m);
            for (const st of [8, 2, 1]) {
              for (;;) {
                const a = m + st <= cl.n ? D(m + st) : 1e9;
                const b = m - st >= 0 ? D(m - st) : 1e9;
                if (a < d && a <= b) {
                  m += st;
                  d = a;
                } else if (b < d) {
                  m -= st;
                  d = b;
                } else break;
              }
            }
            near[v] = m;
            const s = (m / cl.n) * o.len;
            const r = Math.sqrt(d + X[q + 2] ** 2);
            const lo = o.body(s);
            const hi = o.r(s) + o.puff;
            if (r < lo || r > hi) {
              const w = (r < lo ? lo : hi) / (r || 1e-9);
              const cx = cl.P[m * 2];
              const cy = cl.P[m * 2 + 1];
              X[q] = cx + (X[q] - cx) * w;
              X[q + 1] = cy + (X[q + 1] - cy) * w;
              X[q + 2] *= w;
              if (r < lo) for (let c = 0; c < 3; c++) Q[q + c] += (X[q + c] - Q[q + c]) * o.rub; // 摩擦
            }
          }
        }
      }
    }
    o.cl = cl;
  }
  // 沿中心线展开：每个三角形投到 (角度, 弧长) 平面，取最外层
  const W = o.mapW;
  const H = o.mapH;
  const map = new Float64Array(W * H).fill(-1);
  const cl = o.cl;
  const uvr = new Float64Array((NV + 1) * NU * 3);
  for (let v = 0; v < (NV + 1) * NU; v++) {
    const m = near[v];
    const dx = X[v * 3] - cl.P[m * 2];
    const dy = X[v * 3 + 1] - cl.P[m * 2 + 1];
    const c = -dx * cl.T[m * 2 + 1] + dy * cl.T[m * 2];
    uvr.set([Math.atan2(X[v * 3 + 2], c) / TAU, m / cl.n, Math.hypot(dx, dy, X[v * 3 + 2])], v * 3);
  }
  const tri = (a, b, c) => {
    const A = [a, b, c].map((v) => [uvr[v * 3], uvr[v * 3 + 1] * (H - 1), uvr[v * 3 + 2]]);
    for (let k = 1; k < 3; k++) A[k][0] += Math.round(A[0][0] - A[k][0]); // 跨接缝
    for (const p of A) p[0] *= W;
    const x0 = Math.floor(Math.min(A[0][0], A[1][0], A[2][0]));
    const x1 = Math.ceil(Math.max(A[0][0], A[1][0], A[2][0]));
    const y0 = Math.max(0, Math.floor(Math.min(A[0][1], A[1][1], A[2][1])));
    const y1 = Math.min(H - 1, Math.ceil(Math.max(A[0][1], A[1][1], A[2][1])));
    const den = (A[1][1] - A[2][1]) * (A[0][0] - A[2][0]) + (A[2][0] - A[1][0]) * (A[0][1] - A[2][1]);
    if (Math.abs(den) < 1e-12) return;
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const l0 = ((A[1][1] - A[2][1]) * (x - A[2][0]) + (A[2][0] - A[1][0]) * (y - A[2][1])) / den;
        const l1 = ((A[2][1] - A[0][1]) * (x - A[2][0]) + (A[0][0] - A[2][0]) * (y - A[2][1])) / den;
        const l2 = 1 - l0 - l1;
        if (l0 < -1e-6 || l1 < -1e-6 || l2 < -1e-6) continue;
        const q = y * W + (((x % W) + W) % W);
        map[q] = Math.max(map[q], l0 * A[0][2] + l1 * A[1][2] + l2 * A[2][2]);
      }
    }
  };
  for (let i = 0; i < NV; i++) {
    for (let j = 0; j < NU; j++) {
      const a = i * NU + j;
      const b = i * NU + ((j + 1) % NU);
      tri(a, b, a + NU);
      tri(b, b + NU, a + NU);
    }
  }
  // 补洞并按布厚轻微抹平
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (map[y * W + x] < 0) map[y * W + x] = o.r((y / (H - 1)) * o.len);
  let cur = map;
  for (let p = 0; p < o.blur; p++) {
    const nx = new Float64Array(W * H);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const g = (a, b) => cur[clamp(b, 0, H - 1) * W + (((a % W) + W) % W)];
        nx[y * W + x] = g(x, y) * 0.25 + (g(x - 1, y) + g(x + 1, y) + g(x, y - 1) + g(x, y + 1)) * 0.125 + (g(x - 1, y - 1) + g(x + 1, y - 1) + g(x - 1, y + 1) + g(x + 1, y + 1)) * 0.0625;
      }
    }
    cur = nx;
  }
  return { W, H, map: cur, len: o.len };
}

// 可无缝平铺的皱布：平面布料沿一个方向多出余量，夹在身体与上限之间起皱。用于躯干与肩背
function sheet(o) {
  const rand = rng(o.seed);
  let N = o.n;
  const S = o.len;
  let X = new Float64Array(N * N * 3);
  const waves = Array.from({ length: 12 }, () => [Math.round((rand() - 0.5) * 5), Math.round((rand() - 0.5) * 5), rand() * TAU, rand()]);
  const noise = (u, v, q) => waves.reduce((h, [a, b, p, w]) => h + w * Math.sin(TAU * (a * u + b * v) + p + q), 0) / 5;
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) X.set([(i / N) * S, (j / N) * S, o.top * (0.4 + 0.3 * noise(i / N, j / N, 0))], (j * N + i) * 3);
  const c = Math.cos(o.dir);
  const s = Math.sin(o.dir);
  for (let level = 0; level < o.levels.length; level++) {
    const L = o.levels[level];
    if (level) {
      const M = N * 2;
      const Y = new Float64Array(M * M * 3);
      const g = (i, j, k) => X[((j % N) * N + (i % N)) * 3 + k] + (k === 0 && i >= N ? S : 0) + (k === 1 && j >= N ? S : 0);
      for (let j = 0; j < M; j++) {
        for (let i = 0; i < M; i++) {
          const a = i >> 1;
          const b = j >> 1;
          for (let k = 0; k < 3; k++) Y[(j * M + i) * 3 + k] = (g(a, b, k) + g(a + (i & 1), b, k) + g(a, b + (j & 1), k) + g(a + (i & 1), b + (j & 1), k)) / 4;
        }
      }
      N = M;
      X = Y;
    }
    const Q = X.slice();
    const h = S / N;
    const sp = L.span;
    const E = [[1, 0, 0.9], [0, 1, 0.9], [1, 1, 0.3], [1, -1, 0.3], [sp, 0, o.stiff], [0, sp, o.stiff], [sp, sp, o.stiff * 0.6], [sp, -sp, o.stiff * 0.6]];
    const rest = E.map(([a, b]) => {
      const p = (a * c + b * s) * h;
      const q = (-a * s + b * c) * h;
      return [p, q];
    });
    const ease = new Float64Array(N * N);
    for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) ease[j * N + i] = clamp(0.35 + o.patch * noise(i / N, j / N, 2), 0, 2.4);
    for (let t = 0; t < L.steps; t++) {
      const k = level ? 1 : smooth(0, 0.6, t / L.steps);
      const damp = level ? 0.88 : 0.95;
      for (let q = 0; q < X.length; q += 3) {
        for (let d = 0; d < 3; d++) {
          const v = (X[q + d] - Q[q + d]) * damp;
          Q[q + d] = X[q + d];
          X[q + d] += v;
        }
        X[q + 2] -= o.g;
      }
      for (let it = 0; it < L.iters; it++) {
        for (let n = 0; n < N * N; n++) {
          const v = it & 1 ? n : N * N - 1 - n;
          const i = v % N;
          const j = (v / N) | 0;
          const e = 1 + o.slack * ease[v] * k;
          const f = 1 + o.slack2 * ease[v] * k;
          for (let m = 0; m < E.length; m++) {
            const i1 = i + E[m][0];
            let j1 = j + E[m][1];
            let oy = 0;
            if (j1 >= N) {
              j1 -= N;
              oy = S;
            } else if (j1 < 0) {
              j1 += N;
              oy = -S;
            }
            const ox = i1 >= N ? S : 0;
            const a = v * 3;
            const b = (j1 * N + (i1 % N)) * 3;
            const dx = X[b] + ox - X[a];
            const dy = X[b + 1] + oy - X[a + 1];
            const dz = X[b + 2] - X[a + 2];
            const d = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1e-9;
            const w = ((d - Math.hypot(rest[m][0] * e, rest[m][1] * f)) / d) * 0.5 * E[m][2];
            X[a] += dx * w;
            X[a + 1] += dy * w;
            X[a + 2] += dz * w;
            X[b] -= dx * w;
            X[b + 1] -= dy * w;
            X[b + 2] -= dz * w;
          }
          const z = v * 3 + 2;
          if (X[z] < 0) {
            X[z] = 0;
            Q[z - 2] += (X[z - 2] - Q[z - 2]) * 0.9;
            Q[z - 1] += (X[z - 1] - Q[z - 1]) * 0.9;
          } else if (X[z] > o.top) X[z] = o.top;
        }
      }
    }
  }
  const W = o.mapW;
  const map = new Float64Array(W * W).fill(-1);
  const tri = (A) => {
    const x0 = Math.floor(Math.min(A[0][0], A[1][0], A[2][0]));
    const x1 = Math.ceil(Math.max(A[0][0], A[1][0], A[2][0]));
    const y0 = Math.floor(Math.min(A[0][1], A[1][1], A[2][1]));
    const y1 = Math.ceil(Math.max(A[0][1], A[1][1], A[2][1]));
    const den = (A[1][1] - A[2][1]) * (A[0][0] - A[2][0]) + (A[2][0] - A[1][0]) * (A[0][1] - A[2][1]);
    if (Math.abs(den) < 1e-12) return;
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const l0 = ((A[1][1] - A[2][1]) * (x - A[2][0]) + (A[2][0] - A[1][0]) * (y - A[2][1])) / den;
        const l1 = ((A[2][1] - A[0][1]) * (x - A[2][0]) + (A[0][0] - A[2][0]) * (y - A[2][1])) / den;
        const l2 = 1 - l0 - l1;
        if (l0 < -1e-6 || l1 < -1e-6 || l2 < -1e-6) continue;
        const q = (((y % W) + W) % W) * W + (((x % W) + W) % W);
        map[q] = Math.max(map[q], l0 * A[0][2] + l1 * A[1][2] + l2 * A[2][2]);
      }
    }
  };
  const P = (i, j) => {
    const q = ((j % N) * N + (i % N)) * 3;
    return [((X[q] + (i >= N ? S : 0)) / S) * W, ((X[q + 1] + (j >= N ? S : 0)) / S) * W, X[q + 2]];
  };
  for (let j = 0; j < N; j++) {
    for (let i = 0; i < N; i++) {
      tri([P(i, j), P(i + 1, j), P(i, j + 1)]);
      tri([P(i + 1, j), P(i + 1, j + 1), P(i, j + 1)]);
    }
  }
  let cur = map.map((v) => Math.max(v, 0));
  for (let p = 0; p < o.blur; p++) {
    const g = (a, b) => cur[(((b % W) + W) % W) * W + (((a % W) + W) % W)];
    cur = cur.map((_, q) => {
      const x = q % W;
      const y = (q / W) | 0;
      return g(x, y) * 0.25 + (g(x - 1, y) + g(x + 1, y) + g(x, y - 1) + g(x, y + 1)) * 0.125 + (g(x - 1, y - 1) + g(x + 1, y - 1) + g(x - 1, y + 1) + g(x + 1, y + 1)) * 0.0625;
    });
  }
  return { W, H: W, map: cur, len: S, wrap: true };
}

// ---------------------------------------------------------------- 三块布料
const L1 = 0.292;
const arg = (k) => (process.argv.includes(k) ? process.argv[process.argv.indexOf(k) + 1] : undefined);
const FAST = process.argv.includes('--fast') || workerData?.fast; // 只跑前两级，调参时用
const lv = (a) => (FAST ? a.slice(0, 2) : a);
const GARMENT = {};
// 赛车服袖子：肩到腕。多层阻燃布偏厚，褶子宽而软
const sleeveR = (s) => lerp(lerp(0.071, 0.0615, smooth(0, 0.14, s)), lerp(0.0615, 0.0435, smooth(0.2, 0.43, s)), smooth(0.1, 0.25, s));
GARMENT.sleeve = {
  seed: 13, len: 0.432, joint: L1, flex0: 0.5, flex: 1.25, bend: 0.055,
  r: sleeveR, body: (s) => sleeveR(s) - 0.0065,
  where: (s) => 0.55 + 0.6 * Math.exp(-(((s - L1) / 0.08) ** 2)) + 0.7 * smooth(0.36, 0.42, s) + 0.85 * Math.exp(-(((s - 0.13) / 0.085) ** 2)),
  slack: 0.12, rub: 0.985, twist: -0.62, loose: 0.018, stiff: 0.22, g: 0.00003, puff: 0.0095,
  nu: 28, nv: 56, levels: lv([{ steps: 900, iters: 10, span: 2 }, { steps: 260, iters: 14, span: 3 }, { steps: 90, iters: 14, span: 5 }]),
  mapW: 96, mapH: 192, blur: 2,
};
// 长筒手套：腕到筒口（s 从筒口量起）。麂皮比布硬，折痕更利落
const gauntR = (s) => lerp(0.0485, 0.0318, smooth(0.0, 0.135, s));
GARMENT.gaunt = {
  seed: 4, len: 0.172, joint: 0.128, flex0: 0.05, flex: 0.4, bend: 0.03,
  r: gauntR, body: (s) => gauntR(s) - 0.0045,
  where: (s) => 0.35 + 0.95 * smooth(0.05, 0.12, s),
  slack: 0.082, rub: 0.92, twist: 0.3, loose: 0.006, stiff: 0.42, g: 0.00001, puff: 0.0055,
  nu: 24, nv: 24, levels: lv([{ steps: 800, iters: 10, span: 2 }, { steps: 240, iters: 14, span: 3 }, { steps: 80, iters: 14, span: 5 }]),
  mapW: 96, mapH: 96, blur: 2,
};

// 肩背皱布：主要沿一个方向堆叠，边长 0.34 米
GARMENT.sheet = {
  flat: true, seed: 3, len: 0.34, n: 28, dir: 0.62, slack: 0.075, slack2: 0.004, patch: 1.3, stiff: 0.3, g: 0.00003, top: 0.013,
  levels: lv([{ steps: 700, iters: 10, span: 2 }, { steps: 260, iters: 14, span: 3 }, { steps: 80, iters: 14, span: 5 }]),
  mapW: 96, blur: 2,
};

// ---------------------------------------------------------------- 输出
function png(w, h, px) {
  const crcT = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (b) => {
    let c = 0xffffffff;
    for (const v of b) c = crcT[(c ^ v) & 255] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (t, d) => {
    const b = Buffer.alloc(12 + d.length);
    b.writeUInt32BE(d.length, 0);
    b.write(t, 4, 'latin1');
    d.copy(b, 8);
    b.writeUInt32BE(crc(b.subarray(4, 8 + d.length)), 8 + d.length);
    return b;
  };
  const ih = Buffer.alloc(13);
  ih.writeUInt32BE(w, 0);
  ih.writeUInt32BE(h, 4);
  ih.set([8, 0, 0, 0, 0], 8);
  const raw = Buffer.alloc((w + 1) * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) raw[y * (w + 1) + 1 + x] = px[y * w + x];
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ih), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

function preview({ W, H, map, len, wrap }, file) {
  const Z = 3;
  const px = new Uint8Array(W * Z * H * Z);
  const g = (x, y) => map[(wrap ? ((y % H) + H) % H : clamp(y, 0, H - 1)) * W + (((x % W) + W) % W)];
  const bi = (x, y) => {
    const i = Math.floor(x);
    const j = Math.floor(y);
    return lerp(lerp(g(i, j), g(i + 1, j), x - i), lerp(g(i, j + 1), g(i + 1, j + 1), x - i), y - j);
  };
  for (let y = 0; y < H * Z; y++) {
    for (let x = 0; x < W * Z; x++) {
      const r = bi(x / Z, y / Z);
      const dx = (bi(x / Z + 0.7, y / Z) - bi(x / Z - 0.7, y / Z)) / (1.4 * ((wrap ? len : TAU * r) / W));
      const dy = (bi(x / Z, y / Z + 0.7) - bi(x / Z, y / Z - 0.7)) / (1.4 * (len / H));
      px[y * W * Z + x] = clamp((0.72 - 0.5 * dx - 0.62 * dy) / Math.hypot(1, dx, dy)) * 235;
    }
  }
  writeFileSync(file, png(W * Z, H * Z, px));
}

const pack = ({ W, H, map }) => {
  let lo = 1e9;
  let hi = -1e9;
  for (const v of map) {
    lo = Math.min(lo, v);
    hi = Math.max(hi, v);
  }
  const b = Buffer.alloc(W * H * 2);
  map.forEach((v, i) => b.writeUInt16LE(Math.round(((v - lo) / (hi - lo)) * 65535), i * 2));
  return `{ w: ${W}, h: ${H}, lo: ${lo.toFixed(6)}, hi: ${hi.toFixed(6)}, d: '${b.toString('base64')}' }`;
};

if (!isMainThread) {
  const { name, seed } = workerData;
  const o = { ...GARMENT[name], ...(seed ? { seed } : {}) };
  parentPort.postMessage(o.flat ? sheet(o) : simulate(o));
} else {
  // 每件衣物、每个种子各占一个线程
  const run = (name, seed) => new Promise((ok, no) => {
    new Worker(new URL(import.meta.url), { workerData: { name, seed, fast: FAST } }).on('message', ok).on('error', no);
  });
  const dir = arg('--preview');
  if (dir) {
    const seeds = (arg('--seeds') || '0').split(',').map(Number);
    await Promise.all((arg('--only')?.split(',') || Object.keys(GARMENT)).flatMap((n) => seeds.map(async (q) => preview(await run(n, q), `${dir}/${n}-${q}.png`))));
  } else {
    const [sleeve, gaunt, crease] = await Promise.all(['sleeve', 'gaunt', 'sheet'].map((n) => run(n)));
    writeFileSync(new URL('../src/cloth.js', import.meta.url), `// 由 tools/cloth.mjs 的布料模拟生成，请勿手改。每个值是布面到手臂中心线的距离（米）
// 横向为绕臂角度（0 在肘弯内侧），纵向为沿手臂的弧长
export const SLEEVE = ${pack(sleeve)};
export const GAUNTLET = ${pack(gaunt)};
// 可平铺的皱布，边长 ${crease.len} 米，值为离身体的高度
export const SHEET = ${pack(crease)};
`);
    for (const [n, m] of [['袖子', sleeve], ['手套筒', gaunt], ['皱布', crease]]) {
      const v = [...m.map].sort((a, b) => a - b);
      console.log(n, `${(v[0] * 1000).toFixed(1)}–${(v[v.length - 1] * 1000).toFixed(1)} mm`);
    }
  }
}
