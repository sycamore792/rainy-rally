// 转头、低头才看得到的内饰：地板与踏板、双腿、座垫、车门附件、后舱、线束，以及领航员手里的路书本
import * as THREE from 'three';
import { clamp, lerp, smooth, TAU, Noise } from './util.js';
import { V, M, Build, surf, rbox, tube, cyl, mt, dashPoint } from './parts.js';
import { sdfMesh, smin, capsule, ellipsoid, sphere } from './sdf.js';
import { sheetAt } from './driver.js';

export const SEAT_X = 0.393; // 两张座椅到车身中线的距离
const N = new Noise(77);
const MAT = {
  suit: { c: [0.021, 0.022, 0.026], m: [0.92, 0, 14, 1] },
  tube: { c: [0.135, 0.14, 0.148], m: [0.42, 0, 15, 1] },
  sheet: { c: [0.05, 0.052, 0.056], m: [0.5, 0, 15, 1] },
  plate: { c: [0.3, 0.305, 0.31], m: [0.52, 0.85, 5, 1] },
  carpet: { c: [0.016, 0.0165, 0.018], m: [0.96, 0, 1, 1] },
  loom: { c: [0.013, 0.013, 0.014], m: [0.62, 0, 0, 1] },
  tie: { c: [0.42, 0.42, 0.4], m: [0.5, 0, 0, 1] },
  bottle: { c: [0.36, 0.012, 0.012], m: [0.3, 0, 9, 1] },
  print: { c: [1, 1, 1], m: [0.62, 0, 6, 1] },
  boot: { c: [0.026, 0.026, 0.028], m: [0.72, 0, 2, 1] },
};

// 标签图集右侧一栏的分区（像素，图集 1024²）
export const ATLAS = { spark: [727, 10, 140, 140], fire: [877, 10, 140, 140], plate: [727, 160, 290, 90], left: [727, 270, 290, 366], right: [727, 648, 290, 366] };
const atlasUv = (g, [x, y, w, h]) => {
  const uv = g.attributes.uv;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, (x + uv.getX(i) * w) / 1024, 1 - (y + (1 - uv.getY(i)) * h) / 1024);
  return g;
};

// ---------------------------------------------------------------- 双腿（车手一侧，领航员平移复用）
const LEGS = [
  { hip: [-0.088, 0.425, 0.15], knee: [-0.128, 0.588, -0.262], ankle: [-0.196, 0.37, -0.64], toe: [-0.222, 0.44, -0.79] },
  { hip: [0.088, 0.425, 0.15], knee: [0.112, 0.592, -0.268], ankle: [0.07, 0.365, -0.635], toe: [0.082, 0.42, -0.798] },
];
function legsSdf(x0, y, z) {
  const x = x0 + SEAT_X;
  let d = ellipsoid(x, y, z, 0, 0.48, 0.16, 0.178, 0.125, 0.15);
  for (const L of LEGS) {
    d = smin(d, capsule(x, y, z, L.hip, L.knee, 0.087, 0.063), 0.05);
    const q = smin(capsule(x, y, z, L.knee, L.ankle, 0.06, 0.046), sphere(x, y, z, L.knee[0], L.knee[1] + 0.004, L.knee[2] - 0.006, 0.0655), 0.03);
    d = smin(d, q, 0.025);
  }
  return d + 0.004 * N.n3(x * 9, y * 9, z * 9);
}
const legsCloth = (x, y, z) => legsSdf(x, y, z) - sheetAt(x * 4.4 + 0.37, z * 4.4 + 0.37) * 0.9;
export function buildLegs() {
  const lo = [-0.66, 0.3, -0.7];
  const hi = [-0.14, 0.7, 0.32];
  const suit = sdfMesh(legsCloth, lo, hi, 0.0095, (x, y, z, nx, ny, nz) => {
    const o = clamp(legsSdf(x + nx * 0.03, y + ny * 0.03, z + nz * 0.03) / 0.03);
    const s = lerp(0.35, 1, o * o);
    return { c: MAT.suit.c.map((v) => v * s), m: MAT.suit.m };
  }, legsSdf);
  // 赛车靴：高帮，薄底
  const bootSdf = (x0, y, z) => {
    const x = x0 + SEAT_X;
    let d = 1e3;
    for (const { ankle: a, toe: t } of LEGS) {
      const h = [a[0], a[1] - 0.038, a[2] - 0.012];
      let q = capsule(x, y, z, h, t, 0.041, 0.032);
      q = smin(q, capsule(x, y, z, a, h, 0.047, 0.043), 0.03);
      d = Math.min(d, q);
    }
    return d;
  };
  const boots = sdfMesh(bootSdf, [-0.68, 0.26, -0.86], [-0.24, 0.45, -0.56], 0.0085, (x, y, z, nx, ny) => {
    const sole = smooth(-0.55, -0.75, ny);
    return { c: MAT.boot.c.map((v) => lerp(v, 0.09, sole)), m: MAT.boot.m };
  });
  return new Build().add(suit).add(boots).merge();
}

// ---------------------------------------------------------------- 静态部分
function seatBase(b, x) {
  b.add(surf(30, 18, (u, v) => {
    const a = u * 2 - 1;
    const f = smooth(0.62, 1, v);
    return V(x + a * lerp(0.222, 0.205, v), 0.345 + 0.135 * Math.pow(Math.abs(a), 3) * lerp(1, 0.8, v) + 0.035 * f - 0.05 * smooth(0.93, 1, v), lerp(0.33, -0.17, v));
  }), M.seat);
}

function pedals(b) {
  const plate = (x, y, z, w, h, r) => {
    const at = (a, c, d, rx = 0) => mt(x, y, z, r).multiply(mt(a, c, d, rx));
    b.add(rbox(w, h, 0.007, 0.003, 3), M.alu, at(0, 0, 0));
    const nx = Math.max(2, Math.round(w / 0.021));
    const ny = Math.max(2, Math.round(h / 0.024));
    for (let i = 0; i < nx; i++) for (let j = 0; j < ny; j++) b.add(cyl(0.0034, 0.0042, 0.003, 8), (i + j) % 2 ? M.rubber : M.steel, at(((i + 0.5) / nx - 0.5) * w * 0.86, ((j + 0.5) / ny - 0.5) * h * 0.88, 0.0045, Math.PI / 2));
    b.add(tube([V(x, y + h * 0.2, z - 0.01), V(x, y + 0.1, z - 0.07), V(x, y + 0.2, z - 0.1)], 0.0075, 14, 8), M.black);
  };
  plate(-SEAT_X + 0.082, 0.425, -0.842, 0.055, 0.15, -0.5);
  plate(-SEAT_X - 0.03, 0.452, -0.818, 0.074, 0.074, -0.5);
  plate(-SEAT_X - 0.128, 0.452, -0.818, 0.068, 0.074, -0.5);
  // 左脚搁板、领航员脚踏板、脚跟处的花纹铝板
  b.add(rbox(0.082, 0.19, 0.008, 0.003, 3), MAT.plate, mt(-SEAT_X - 0.226, 0.41, -0.828, -0.5));
  b.add(rbox(0.44, 0.24, 0.01, 0.004, 4), MAT.plate, mt(SEAT_X, 0.4, -0.86, -0.72));
  for (const x of [-SEAT_X - 0.05, SEAT_X]) {
    b.add(surf(2, 2, (u, v) => V(x + (u - 0.5) * 0.46, 0.2865, lerp(-0.9, -0.42, v))), MAT.plate);
    // 花纹板的凸棱
    for (let i = 0; i < 12; i++) for (let j = 0; j < 12; j++) b.add(rbox(0.016, 0.0022, 0.0042, 0.001, 1), MAT.plate, mt(x + (i - 5.5) * 0.037, 0.2868, -0.88 + j * 0.04, 0, (i + j) % 2 ? 0.7 : -0.7));
  }
}

function tunnel(b) {
  b.add(surf(26, 40, (u, v) => {
    const a = u * Math.PI;
    const k = Math.pow(Math.max(0, Math.sin(a)), 0.42);
    return V(-0.02 - Math.cos(a) * 0.158, 0.281 + k * 0.15, lerp(-1.0, 1.12, v));
  }), MAT.carpet);
  b.add(rbox(0.155, 0.007, 0.27, 0.003, 3), MAT.plate, mt(-0.062, 0.4355, -0.27));
  for (const [x, z] of [[-0.092, -0.262], [-0.032, -0.315]]) {
    // 防尘套：三圈褶
    b.add(surf(20, 16, (u, v) => {
      const r = lerp(0.032, 0.0105, v) + 0.0028 * Math.sin(v * 19);
      return V(x + Math.cos(u * TAU) * r, 0.438 + v * 0.075, z + 0.012 + Math.sin(u * TAU) * r);
    }), { c: [0.017, 0.017, 0.018], m: [0.7, 0, 2, 1] });
  }
  for (const [x, z] of [[-0.128, -0.39], [0.004, -0.39], [-0.128, -0.15], [0.004, -0.15]]) b.add(cyl(0.0052, 0.0052, 0.005, 6), M.steel, mt(x, 0.4405, z));
  // 灭火器：横躺在两张座椅之间
  const F = (x, y, z, rx = 0) => mt(-0.012, 0.498, 0.3).multiply(mt(x, y, z, rx));
  b.add(cyl(0.05, 0.05, 0.3, 30), MAT.bottle, F(0, 0, 0, Math.PI / 2));
  for (const s of [-1, 1]) {
    const cap = new THREE.SphereGeometry(0.05, 26, 10, 0, TAU, 0, Math.PI / 2);
    cap.scale(1, 0.62, 1);
    b.add(cap, MAT.bottle, F(0, 0, s * 0.15, (s * Math.PI) / 2));
  }
  for (const z of [-0.085, 0.085]) b.add(cyl(0.0513, 0.0513, 0.018, 30, true), M.alu, F(0, 0, z, Math.PI / 2));
  b.add(cyl(0.015, 0.018, 0.034, 16), M.black, F(0, 0, -0.195, Math.PI / 2));
  b.add(rbox(0.012, 0.03, 0.075, 0.003, 2), M.red, F(0, 0.024, -0.205, 0.2));
  b.add(cyl(0.0105, 0.0105, 0.008, 18), M.white, F(0.018, 0.004, -0.196, 0));
}

function doors(b) {
  for (const s of [-1, 1]) {
    const x = s * 0.752;
    // 红色拉带
    b.add(surf(4, 24, (u, v) => {
      const a = (v - 0.5) * 2;
      return V(x - s * (0.012 + 0.03 * (1 - a * a)), 0.815 - 0.055 * (1 - a * a) + (u - 0.5) * 0.026, -0.12 + a * 0.115);
    }), M.belt);
    for (const z of [-0.232, -0.008]) b.add(cyl(0.008, 0.008, 0.008, 12), M.steel, mt(x - s * 0.012, 0.815, z, 0, 0, Math.PI / 2));
    // 内拉手与插销
    b.add(rbox(0.01, 0.05, 0.1, 0.004, 3), M.black, mt(x - s * 0.006, 0.77, -0.42));
    b.add(rbox(0.009, 0.014, 0.082, 0.004, 3), M.alu, mt(x - s * 0.02, 0.774, -0.415, 0.12));
    // 门上储物袋
    b.add(rbox(0.05, 0.17, 0.46, 0.012, 4), M.carbon, mt(x - s * 0.02, 0.45, -0.3));
    // 门杠上包的软垫
    const p = (z) => V(s * 0.7, lerp(0.62, 0.84, (z + 0.05) / 0.65), z);
    b.add(tube([p(-0.02), p(0.16), p(0.34)], 0.031, 16, 14), M.foam);
    for (const z of [0.0, 0.16, 0.32]) b.add(tube([p(z - 0.007), p(z + 0.007)], 0.0322, 2, 14), M.rubber);
    // 门板铆钉
    for (let k = 0; k < 13; k++) b.add(new THREE.SphereGeometry(0.0046, 8, 5), M.black, mt(s * 0.766, 0.885 - 0.012 * Math.sin(k), lerp(-0.78, 0.7, k / 12)));
  }
}

function rear(b) {
  const T = MAT.tube;
  b.add(tube([V(-0.7, 0.29, 0.56), V(-0.686, 0.92, 0.545), V(-0.6, 1.3, 0.51), V(-0.5, 1.416, 0.495), V(0, 1.44, 0.49), V(0.5, 1.416, 0.495), V(0.6, 1.3, 0.51), V(0.686, 0.92, 0.545), V(0.7, 0.29, 0.56)], 0.0215, 90, 14), T);
  b.add(tube([V(-0.68, 0.36, 0.56), V(0.53, 1.39, 0.5)], 0.0195, 30, 12), T);
  b.add(tube([V(0.68, 0.36, 0.562), V(-0.53, 1.39, 0.502)], 0.0195, 30, 12), T);
  b.add(tube([V(-0.68, 0.965, 0.548), V(0.68, 0.965, 0.548)], 0.0195, 20, 12), T);
  for (const s of [-1, 1]) {
    b.add(tube([V(s * 0.52, 1.405, 0.5), V(s * 0.6, 1.0, 1.1)], 0.0195, 20, 12), T);
    // C 柱
    b.add(surf(10, 14, (u, v) => V(s * lerp(0.752, 0.6, v), lerp(0.93, 1.42, v), lerp(lerp(0.78, 0.66, v), 1.14, u))), M.pillar);
  }
  // 后隔板：带压筋的铝板，上方是后窗
  b.add(surf(60, 20, (u, v) => {
    const x = lerp(-0.76, 0.76, u);
    const w = Math.abs(((u * 7) % 1) - 0.5);
    return V(x, lerp(0.29, 1.03, v), 1.12 - 0.012 * smooth(0.34, 0.24, w) * smooth(0.04, 0.12, v) * smooth(0.96, 0.88, v));
  }), MAT.sheet);
  b.add(tube([V(-0.62, 1.035, 1.12), V(0.62, 1.035, 1.12)], 0.014, 12, 10), M.pillar);
  b.add(tube([V(-0.6, 1.425, 0.99), V(0.6, 1.425, 0.99)], 0.016, 12, 10), M.pillar);
  // 备胎
  const S = mt(0.05, 0.6, 0.92, -1.25);
  const tyre = new THREE.TorusGeometry(0.222, 0.092, 18, 56);
  tyre.scale(1, 1, 1.08);
  b.add(tyre, M.rubber, S);
  b.add(cyl(0.165, 0.165, 0.12, 40, true), M.white, S.clone().multiply(mt(0, 0, 0, Math.PI / 2)));
  b.add(cyl(0.16, 0.16, 0.01, 40), M.white, S.clone().multiply(mt(0, 0, 0.03, Math.PI / 2)));
  for (let k = 0; k < 8; k++) b.add(cyl(0.028, 0.028, 0.012, 16), M.rubber, S.clone().multiply(mt(Math.cos((k / 8) * TAU) * 0.108, Math.sin((k / 8) * TAU) * 0.108, 0.032, Math.PI / 2)));
  b.add(rbox(0.42, 0.03, 0.012, 0.004, 2), M.belt, S.clone().multiply(mt(0, 0, 0.1, 0, 0, 0.5)));
}

function roof(b) {
  // 顶部进气盒与可调叶片
  b.add(rbox(0.3, 0.05, 0.2, 0.012, 4), M.plastic, mt(0, 1.438, 0.02));
  for (let k = 0; k < 5; k++) b.add(rbox(0.25, 0.004, 0.034, 0.0018, 2), M.black, mt(0, 1.411, -0.046 + k * 0.032, 0.55));
  b.add(cyl(0.011, 0.011, 0.016, 18), M.alu, mt(0.128, 1.408, 0.02));
  // 对讲机与两根螺旋线
  b.add(rbox(0.12, 0.034, 0.066, 0.006, 4), M.black, mt(0, 1.402, 0.235));
  for (const x of [-0.034, 0, 0.034]) b.add(cyl(0.0085, 0.0095, 0.014, 18), x ? M.black : M.red, mt(x, 1.402, 0.197, Math.PI / 2));
  for (const s of [-1, 1]) {
    const c = new THREE.CatmullRomCurve3([V(s * 0.055, 1.392, 0.25), V(s * 0.16, 1.315, 0.285), V(s * 0.25, 1.3, 0.24), V(s * 0.3, 1.27, 0.175)]);
    const pts = [];
    const f = c.computeFrenetFrames(260);
    for (let i = 0; i <= 260; i++) {
      const a = (i / 260) * TAU * 30;
      const r = 0.0062 * smooth(0, 0.08, i / 260) * smooth(1, 0.92, i / 260);
      pts.push(c.getPointAt(i / 260).addScaledVector(f.normals[i], Math.cos(a) * r).addScaledVector(f.binormals[i], Math.sin(a) * r));
    }
    b.add(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 520, 0.0019, 5), M.rubber);
  }
}

// 一束线：黑色蛇皮管，外侧绕着几根细线，隔一段扎一根扎带
function loom(b, pts, r = 0.0095, tie = 0.085) {
  const c = new THREE.CatmullRomCurve3(pts, false, 'catmullrom', 0.4);
  const L = c.getLength();
  const n = Math.max(24, Math.round(L / 0.012));
  b.add(new THREE.TubeGeometry(c, n, r, 10), MAT.loom);
  const f = c.computeFrenetFrames(n);
  const wires = [[0.4, [0.2, 0.012, 0.012]], [2.2, [0.32, 0.2, 0.02]], [4.0, [0.05, 0.06, 0.16]]];
  for (const [a0, col] of wires) {
    const q = [];
    for (let i = 0; i <= n; i++) {
      const a = a0 + (i / n) * L * 9 + 0.5 * Math.sin(i * 0.5 + a0);
      q.push(c.getPointAt(i / n).addScaledVector(f.normals[i], Math.cos(a) * r * 1.12).addScaledVector(f.binormals[i], Math.sin(a) * r * 1.12));
    }
    b.add(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(q), n, r * 0.24, 5), { c: col, m: [0.45, 0, 0, 1] });
  }
  for (let d = tie * 0.5; d < L; d += tie) {
    const u = d / L;
    const p = c.getPointAt(u);
    const t = c.getTangentAt(u);
    const g = new THREE.TorusGeometry(r * 1.32, r * 0.13, 5, 18);
    const m = new THREE.Matrix4().compose(p, new THREE.Quaternion().setFromUnitVectors(V(0, 0, 1), t), V(1, 1, 2.4));
    b.add(g, MAT.tie, m);
    b.add(rbox(r * 0.42, r * 1.5, r * 0.5, 0.0006, 1), MAT.tie, m.clone().multiply(mt(0, r * 1.7, 0)));
  }
}

function wiring(b) {
  // 仪表台下沿：从中控背后到右侧 A 柱
  loom(b, [V(0.075, 0.655, -0.6), V(0.16, 0.632, -0.587), V(0.29, 0.642, -0.584), V(0.43, 0.622, -0.588), V(0.57, 0.64, -0.6), V(0.668, 0.7, -0.7)]);
  loom(b, [V(-0.115, 0.62, -0.6), V(-0.2, 0.585, -0.62), V(-0.36, 0.6, -0.625), V(-0.54, 0.585, -0.64), V(-0.665, 0.66, -0.71)], 0.0085, 0.1);
  // 沿右侧 A 柱上车顶
  loom(b, [V(0.668, 0.84, -0.835), V(0.654, 0.93, -0.815), V(0.6, 1.15, -0.58), V(0.552, 1.33, -0.36), V(0.52, 1.398, -0.24), V(0.505, 1.402, 0.1), V(0.4, 1.405, 0.22), V(0.06, 1.41, 0.235)], 0.0058, 0.16);
  // 中央通道旁
  loom(b, [V(0.118, 0.42, -0.7), V(0.146, 0.36, -0.45), V(0.15, 0.325, 0.0), V(0.148, 0.325, 0.5), V(0.15, 0.4, 1.05)], 0.0085, 0.13);
}

// 贴在仪表台曲面上的贴纸：u 为横向米数，t 为断面位置
function decal(b, x0, x1, t0, t1, rect) {
  const g = surf(10, 8, (u, v) => {
    const X = lerp(x0, x1, u) / 0.765;
    const T = lerp(t1, t0, v);
    const p = dashPoint(X, T);
    const a = dashPoint(X, T + 0.01).sub(dashPoint(X, T - 0.01)).normalize();
    return p.add(V(0, -a.z, a.y).multiplyScalar(-0.0011));
  });
  b.add(atlasUv(g, rect), MAT.print);
}

function trim(b) {
  decal(b, 0.128, 0.158, 0.668, 0.71, ATLAS.spark);
  decal(b, 0.168, 0.198, 0.668, 0.71, ATLAS.fire);
  decal(b, 0.4, 0.468, 0.7, 0.732, ATLAS.plate);
  // 仪表台下沿的内六角螺钉
  for (let k = 0; k < 9; k++) {
    const x = lerp(-0.7, 0.7, k / 8);
    if (Math.abs(x + 0.02) < 0.12) continue;
    const p = dashPoint(x / 0.765, 0.79);
    b.add(cyl(0.0062, 0.0062, 0.004, 14), M.steel, mt(p.x, p.y, p.z + 0.002, Math.PI / 2 - 0.3));
    b.add(cyl(0.0032, 0.0032, 0.0044, 6), M.rubber, mt(p.x, p.y, p.z + 0.0025, Math.PI / 2 - 0.3));
  }
}

// 任何车内机位都看得到的附件
export function buildTrim() {
  const b = new Build();
  wiring(b);
  trim(b);
  return b.merge();
}

// 只有第一人称会看到的部分
export function buildCell() {
  const b = new Build();
  seatBase(b, -SEAT_X);
  seatBase(b, SEAT_X);
  pedals(b);
  tunnel(b);
  doors(b);
  rear(b);
  roof(b);
  // 五点式安全带的中央搭扣与腰带
  for (const x of [-SEAT_X, SEAT_X]) {
    b.add(cyl(0.031, 0.033, 0.016, 30), M.black, mt(x, 0.602, 0.018, 1.0));
    b.add(cyl(0.021, 0.024, 0.009, 24), M.alu, mt(x, 0.611, 0.0115, 1.0));
    b.add(rbox(0.04, 0.007, 0.011, 0.003, 2), M.red, mt(x, 0.617, 0.0075, 1.0, 0, 0.5));
    for (const s of [-1, 1]) {
      const c = new THREE.CatmullRomCurve3([V(x + s * 0.026, 0.597, 0.014), V(x + s * 0.1, 0.588, 0.03), V(x + s * 0.17, 0.53, 0.1), V(x + s * 0.205, 0.42, 0.2)]);
      b.add(surf(4, 26, (u, v) => {
        const p = c.getPointAt(v);
        const t = c.getTangentAt(v);
        const o = V(s * 0.35, 0.75, -0.55).cross(t).normalize();
        return p.addScaledVector(o, (u - 0.5) * 0.05).add(V(0, 0.004, -0.006));
      }), M.belt);
    }
  }
  return b.merge();
}

// 路书本：局部坐标与方向盘一致，X 向右、Y 朝纸页上方、Z 朝向读的人
export const BOOK = { x: SEAT_X, y: 0.735, z: -0.12, w: 0.2, h: 0.27, tilt: 1.0 };
export function buildBook() {
  const b = new Build();
  const { w, h } = BOOK;
  b.add(rbox(w + 0.006, h + 0.006, 0.0085, 0.003, 4), M.plastic, mt(0, 0, -0.0035));
  // 上一页翻起后压在下面，露出一点边
  b.add(surf(6, 6, (u, v) => V((u - 0.5) * w + 0.002, (v - 0.5) * h - 0.003, 0.0014)), M.white);
  b.add(atlasUv(surf(14, 18, (u, v) => V((u - 0.5) * w, (v - 0.5) * h, 0.0024 + 0.0045 * Math.pow(1 - v, 3) * (0.4 + 0.6 * u))), ATLAS.left), MAT.print);
  for (let k = 0; k < 17; k++) {
    const g = new THREE.TorusGeometry(0.0062, 0.0008, 5, 16);
    b.add(g, M.steel, mt(((k + 0.5) / 17 - 0.5) * w * 0.94, h / 2 - 0.001, 0, 0, Math.PI / 2));
  }
  // 夹在本子上的铅笔
  b.add(cyl(0.0034, 0.0034, 0.14, 8), { c: [0.55, 0.3, 0.02], m: [0.5, 0, 0, 1] }, mt(w * 0.4, -h * 0.12, 0.0085, 0, 0, 0.18));
  b.add(cyl(0.0008, 0.0034, 0.012, 8), { c: [0.5, 0.36, 0.2], m: [0.7, 0, 0, 1] }, mt(w * 0.4 - Math.sin(0.18) * 0.076, -h * 0.12 + Math.cos(0.18) * 0.076, 0.0085, 0, 0, 0.18));
  return b.merge();
}
