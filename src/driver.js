// 车手：手套、头盔、躯干（隐式曲面）与随方向盘联动的手臂
import * as THREE from 'three';
import { sdfMesh, smin, smax, capsule, ellipsoid, sphere, box } from './sdf.js';
import { clamp, lerp, smooth, Noise, TAU } from './util.js';
import { SLEEVE, GAUNTLET, SHEET } from './cloth.js';

export const WHEEL = { x: -0.36, y: 0.93, z: -0.38, R: 0.158, tilt: 0.384 }; // 方向盘中心、半径、倾角
const N = new Noise(808);

const GLOVE = [0.335, 0.33, 0.312];
const GLOVE_D = [0.05, 0.05, 0.05];
const SUIT = [0.021, 0.022, 0.026];

// ---------------------------------------------------------------- 布料模拟得到的褶皱（见 tools/cloth.mjs）
const unpack = ({ w, h, lo, hi, d }) => {
  const s = atob(d);
  const a = new Float32Array(w * h);
  for (let i = 0; i < a.length; i++) a[i] = lo + ((s.charCodeAt(i * 2) | (s.charCodeAt(i * 2 + 1) << 8)) / 65535) * (hi - lo);
  return { w, h, a };
};
// 三次 B 样条取样，坐标 0..1；横向循环，wrap 时纵向也循环
const bw = [0, 0, 0, 0];
const bv = [0, 0, 0, 0];
const spline = (t, o) => {
  const q = 1 - t;
  o[0] = (q * q * q) / 6;
  o[1] = (3 * t * t * t - 6 * t * t + 4) / 6;
  o[2] = (-3 * t * t * t + 3 * t * t + 3 * t + 1) / 6;
  o[3] = (t * t * t) / 6;
};
function pick(m, u, v, wrap) {
  const x = (u - Math.floor(u)) * m.w;
  const y = wrap ? (v - Math.floor(v)) * m.h : clamp(v) * (m.h - 1);
  const i = Math.floor(x);
  const j = Math.floor(y);
  spline(x - i, bw);
  spline(y - j, bv);
  let s = 0;
  for (let b = 0; b < 4; b++) {
    let r = j + b - 1;
    r = wrap ? (r + m.h) % m.h : Math.min(m.h - 1, Math.max(0, r));
    let q = 0;
    for (let a = 0; a < 4; a++) q += bw[a] * m.a[r * m.w + ((i + a - 1 + m.w) % m.w)];
    s += bv[b] * q;
  }
  return s;
}
// 高度场 → 贴图：RG 为两个方向的坡度，B 为凹陷，A 为高度
export const SLOPE = 3; // 坡度编码范围 ±1.5
export const RELIEF = 0.024; // 高度编码范围（米）
function reliefTexture(H, w, h, du, dv, wrap) {
  const blur = (src, ru, rv) => {
    const t = new Float32Array(w * h);
    const o = new Float32Array(w * h);
    for (let y = 0; y < h; y++) {
      let s = 0;
      for (let k = -ru; k <= ru; k++) s += src[y * w + ((k + w) % w)];
      for (let x = 0; x < w; x++) {
        t[y * w + x] = s / (2 * ru + 1);
        s += src[y * w + ((x + ru + 1) % w)] - src[y * w + ((x - ru + w) % w)];
      }
    }
    const Y = (y) => (wrap ? (y + h) % h : Math.min(h - 1, Math.max(0, y)));
    for (let x = 0; x < w; x++) {
      let s = 0;
      for (let k = -rv; k <= rv; k++) s += t[Y(k) * w + x];
      for (let y = 0; y < h; y++) {
        o[y * w + x] = s / (2 * rv + 1);
        s += t[Y(y + rv + 1) * w + x] - t[Y(y - rv) * w + x];
      }
    }
    return o;
  };
  const R = (d, m) => Math.max(1, Math.round(m / d));
  const near = blur(H, R(du(0.5), 0.004), R(dv, 0.004));
  const wide = blur(blur(H, R(du(0.5), 0.009), R(dv, 0.009)), R(du(0.5), 0.009), R(dv, 0.009));
  const px = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    const y0 = wrap ? (y - 1 + h) % h : Math.max(0, y - 1);
    const y1 = wrap ? (y + 1) % h : Math.min(h - 1, y + 1);
    const ku = 1 / (2 * du(y / (h - 1)));
    const kv = 1 / (((wrap ? 2 : y1 - y0) || 1) * dv);
    for (let x = 0; x < w; x++) {
      const q = y * w + x;
      const su = (H[y * w + ((x + 1) % w)] - H[y * w + ((x - 1 + w) % w)]) * ku;
      const sv = (H[y1 * w + x] - H[y0 * w + x]) * kv;
      const cav = clamp(0.62 + (H[q] - near[q]) * 260 + (H[q] - wide[q]) * 95);
      px.set([clamp(su / SLOPE + 0.5) * 255, clamp(sv / SLOPE + 0.5) * 255, cav * 255, clamp(H[q] / RELIEF + 0.5) * 255], q * 4);
    }
  }
  const T = new THREE.DataTexture(px, w, h, THREE.RGBAFormat);
  T.wrapS = THREE.RepeatWrapping;
  T.wrapT = wrap ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  T.magFilter = THREE.LinearFilter;
  T.minFilter = THREE.LinearMipmapLinearFilter;
  T.generateMipmaps = true;
  T.anisotropy = 4;
  T.needsUpdate = true;
  return T;
}

// 平铺皱布：躯干与手套共用。sheetAt 返回离基准面的高度（米）
const sheet = unpack(SHEET);
const sheetMean = sheet.a.reduce((s, v) => s + v, 0) / sheet.a.length;
export const sheetAt = (u, v) => pick(sheet, u, v, true) - sheetMean;
export function sheetTexture() {
  const n = 256;
  const H = new Float32Array(n * n);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) H[y * n + x] = sheetAt(x / n, y / n);
  const d = 0.34 / n;
  return reliefTexture(H, n, n, () => d, d, true);
}

// ---------------------------------------------------------------- 右手（握住竖直轮圈，单位米）
// 局部坐标：+X 由轮心向外，+Y 沿轮圈向上，+Z 朝车手；原点为轮圈截面中心（截面半径约 16 毫米）
// 手指关节用“绕轮圈的角度 + 半径”描述，保证指腹真正贴在轮圈上
const at = ([R, deg], y) => [R * Math.cos((deg * Math.PI) / 180), y, -R * Math.sin((deg * Math.PI) / 180)];
const FINGERS = [
  { y: 0.0295, r: 0.0104, j: [[0.0345, -4], [0.0318, 72], [0.0278, 132], [0.0266, 172]], dy: [0.0014, 0.0002, -0.0026, -0.0062] },
  { y: 0.0105, r: 0.0109, j: [[0.0358, -7], [0.033, 74], [0.0285, 139], [0.0268, 191]], dy: [0, 0.0002, -0.0014, -0.0038] },
  { y: -0.0085, r: 0.0104, j: [[0.0352, -6], [0.0323, 77], [0.0279, 141], [0.0264, 187]], dy: [0, -0.0002, -0.0002, -0.0012] },
  { y: -0.0262, r: 0.0093, j: [[0.0331, -2], [0.0302, 80], [0.0262, 138], [0.0252, 170]], dy: [-0.0012, -0.0004, 0.0012, 0.0032] },
].map((f) => ({ ...f, p: f.j.map((q, k) => at(q, f.y + f.dy[k])), c: [0.0365, f.y * 0.5 - 0.0145, 0.058] }));
// 拇指斜跨轮圈，指尖勾向辐条
const THUMB = [[0.03, -0.006, 0.055], [0.0135, 0.0195, 0.0375], [-0.0068, 0.0352, 0.0298], [-0.0222, 0.0436, 0.0172]];

// 手指与拇指的骨架，着色器据此画缝线和关节折痕
export const GLOVE_GLSL = (() => {
  const v = (p) => `vec3(${p.map((q) => q.toFixed(5)).join(', ')})`;
  return `const vec3 FJ[16] = vec3[16](${FINGERS.flatMap((f) => f.p.map(v)).join(', ')});
const float FR[4] = float[4](${FINGERS.map((f) => f.r.toFixed(5)).join(', ')});
const vec3 TJ[4] = vec3[4](${THUMB.map(v).join(', ')});`;
})();

// 腕关节：转动中心、手掌末端，以及静止时手掌指向小臂的方向
export const CARPAL = new THREE.Vector3(0.0365, -0.018, 0.058);
export const WRIST = new THREE.Vector3(0.0425, -0.0315, 0.093);
export const PALM_DIR = WRIST.clone().sub(CARPAL).normalize();

function fingersSdf(x, y, z) {
  let d = 1e3;
  for (const f of FINGERS) {
    const [a, b, c, e] = f.p;
    let q = capsule(x, y, z, a, b, f.r * 1.1, f.r * 1.02);
    // 末两节连成一条顺滑弧线，指尖略扁
    let tipR = smin(capsule(x, y, z, b, c, f.r * 1.02, f.r * 0.97), capsule(x, y, z, c, e, f.r * 0.97, f.r * 0.93), 0.009);
    tipR += 0.0012 * smooth(0.0, -0.026, x) * smooth(-0.004, 0.006, z);
    q = smin(q, tipR, 0.0035);
    // 近端指节处皮料被撑起
    const k = Math.hypot(x - b[0], y - b[1], z - b[2]);
    q -= 0.0008 * Math.exp(-((k / 0.0085) ** 2));
    d = smin(d, q, 0.0074); // 戴着手套，指间只剩浅沟
  }
  return d;
}

function thumbSdf(x, y, z) {
  const [a, b, c, e] = THUMB;
  let d = capsule(x, y, z, a, b, 0.0152, 0.013);
  d = smin(d, capsule(x, y, z, b, c, 0.0128, 0.0112), 0.005);
  d = smin(d, capsule(x, y, z, c, e, 0.0112, 0.0092), 0.004);
  const k = Math.hypot(x - c[0], y - c[1], z - c[2]);
  return d - 0.0009 * Math.exp(-((k / 0.009) ** 2));
}

// 虎口：拇指根与食指根之间绷起的皮料
const webSdf = (x, y, z) => smin(
  capsule(x, y, z, [0.0165, 0.0165, 0.036], [0.0325, 0.0245, 0.006], 0.0088, 0.0096),
  capsule(x, y, z, [0.022, 0.01, 0.042], [0.0345, 0.02, 0.012], 0.0105, 0.0112), 0.012,
);

function palmSdf(x, y, z) {
  let d = 1e3;
  for (const f of FINGERS) {
    d = smin(d, capsule(x, y, z, f.p[0], f.c, 0.0122, 0.0138), 0.0125);
    // 掌指关节：手背上四个突起
    d = smin(d, sphere(x, y, z, f.p[0][0] + 0.0018, f.p[0][1], f.p[0][2], f.r * 1.16), 0.005);
  }
  // 大鱼际、小鱼际与掌心软垫，填满轮圈与手掌之间的空隙
  d = smin(d, capsule(x, y, z, [0.0205, 0.006, 0.0315], [0.0335, -0.02, 0.062], 0.0145, 0.0158), 0.013);
  d = smin(d, capsule(x, y, z, [0.0275, -0.0295, 0.018], [0.0375, -0.034, 0.06], 0.0116, 0.0138), 0.012);
  d = smin(d, ellipsoid(x, y, z, 0.0272, -0.0115, 0.0245, 0.012, 0.026, 0.016), 0.01);
  // 腕部为扁椭圆：左右两根并列
  d = smin(d, capsule(x, y, z, [0.0365, -0.0085, 0.058], [0.0435, -0.0268, 0.1], 0.0178, 0.0204), 0.018);
  d = smin(d, capsule(x, y, z, [0.0365, -0.0275, 0.058], [0.0435, -0.0408, 0.1], 0.0176, 0.0204), 0.018);
  return d;
}

function handSdf(x, y, z) {
  let d = smin(smin(palmSdf(x, y, z), webSdf(x, y, z), 0.01), fingersSdf(x, y, z), 0.0058);
  d = smin(d, thumbSdf(x, y, z), 0.0105);
  // 褶皱与缝线在着色器里按坐标绘制，网格只留皮料的轻微起伏
  return d + 0.0009 * N.n3(x * 58 + 3, y * 58, z * 58);
}

const around0 = (x, z) => {
  const a = (Math.atan2(-z, x) * 180) / Math.PI;
  return a < -100 ? a + 360 : a;
};

export function buildHand() {
  return sdfMesh(handSdf, [-0.046, -0.076, -0.056], [0.078, 0.07, 0.122], 0.0024, (x, y, z, nx, ny, nz) => {
    const inner = Math.hypot(x, z);
    const dF = fingersSdf(x, y, z);
    const dT = thumbSdf(x, y, z);
    const dP = palmSdf(x, y, z);
    const finger = smooth(0.003, -0.003, dF - Math.min(dT, dP));
    const thumb = smooth(0.004, -0.004, dT - Math.min(dF, dP));
    // 贴着轮圈的一面是深色防滑皮
    const face = -(nx * x + nz * z) / Math.max(inner, 1e-4); // 法线朝向轮圈的程度
    const grip = clamp(smooth(0.25, 0.75, face) * smooth(0.05, 0.034, inner));
    const occ = (h) => clamp(handSdf(x + nx * h, y + ny * h, z + nz * h) / h);
    const ao = clamp(0.6 * occ(0.004) + 0.4 * occ(0.011));
    const dirt = 0.92 + 0.16 * N.n3(x * 28, y * 28, z * 28);
    const m = lerp(lerp(0.3, 0.46, finger), 1.04, ao * ao);
    const c = GLOVE.map((v, i) => lerp(v * dirt, GLOVE_D[i], grip) * m);
    // 形变权重：腕部跟随小臂，手指可以张开，拇指可以抬起
    const t = (x - 0.036) * PALM_DIR.x + (y + 0.004) * PALM_DIR.y + (z - 0.014) * PALM_DIR.z;
    const around = around0(x, z);
    return {
      c, m: [lerp(0.9, 0.72, grip), 0, 13, 1],
      h: [smooth(0.014, 0.056, t) * (1 - finger), finger * smooth(2, 52, around), thumb * smooth(0.002, 0.034, Math.hypot(x - THUMB[1][0], y - THUMB[1][1], z - THUMB[1][2]) * (x < THUMB[1][0] ? 1 : 0))],
    };
  });
}

export function mirrorX(g) {
  const m = g.clone(); // 形变权重随 clone 一并复制，镜像不改变它
  const p = m.attributes.position;
  const n = m.attributes.normal;
  for (let i = 0; i < p.count; i++) {
    p.setX(i, -p.getX(i));
    n.setX(i, -n.getX(i));
  }
  const ix = m.index.array;
  for (let i = 0; i < ix.length; i += 3) {
    const t = ix[i];
    ix[i] = ix[i + 1];
    ix[i + 1] = t;
  }
  return m;
}

// ---------------------------------------------------------------- 头盔（局部原点为头部中心，朝 -Z）
function shellSdf(x, y, z) {
  let d = ellipsoid(x, y, z, 0, 0.018, 0.008, 0.128, 0.14, 0.153);
  d = smin(d, ellipsoid(x, y, z, 0, -0.05, -0.036, 0.108, 0.094, 0.122), 0.05);
  d = smin(d, ellipsoid(x, y, z, 0, -0.045, 0.05, 0.102, 0.09, 0.1), 0.04);
  d = smax(d, -(y + 0.126 + 0.18 * Math.max(0, z)), 0.02);
  return d;
}
// 面罩开口、密封条与转轴全部在着色器里按坐标绘制，网格保持光滑
function helmetSdf(x, y, z) {
  let d = shellSdf(x, y, z);
  // 顶部与后部导流脊
  d = smin(d, capsule(x, y, z, [0.03, 0.163, -0.03], [0.034, 0.118, 0.135], 0.004, 0.006), 0.012);
  d = smin(d, capsule(x, y, z, [-0.03, 0.163, -0.03], [-0.034, 0.118, 0.135], 0.004, 0.006), 0.012);
  d = smin(d, box(x, y, z, 0, 0.082, 0.152, 0.062, 0.006, 0.016, 0.005), 0.014);
  // 下沿滚边
  d = smin(d, Math.hypot(shellSdf(x, y, z), y + 0.122 + 0.18 * Math.max(0, z)) - 0.0052, 0.004);
  return d;
}

export function buildHelmet() {
  return sdfMesh(helmetSdf, [-0.16, -0.16, -0.19], [0.16, 0.19, 0.2], 0.0062, () => ({ c: [0.6, 0.6, 0.6], m: [0.16, 0, 10, 1] }));
}

// ---------------------------------------------------------------- 躯干（车体坐标）
export const SHOULDER = [
  new THREE.Vector3(-0.575, 0.985, 0.15), // 左
  new THREE.Vector3(-0.214, 0.985, 0.15), // 右
];
export const HEAD = new THREE.Vector3(-0.398, 1.238, 0.112);
export const TORSO_SHIFT = [-0.031, 0.035, -0.075]; // 躯干整体前移、上提
const LOW = 0.075; // 躯干建模坐标比实际坐姿高这么多

function torsoSdf(x, y0, z) {
  const y = y0 + LOW;
  let d = ellipsoid(x, y, z, -0.362, 0.84, 0.25, 0.185, 0.27, 0.125);
  d = smin(d, capsule(x, y, z, [-0.51, 1.035, 0.245], [-0.215, 1.035, 0.245], 0.072), 0.07);
  d = smin(d, capsule(x, y, z, [-0.362, 1.07, 0.235], [-0.362, 1.17, 0.215], 0.062), 0.05);
  d = smin(d, sphere(x, y, z, -0.545, 1.02, 0.228, 0.071), 0.03);
  d = smin(d, sphere(x, y, z, -0.182, 1.02, 0.228, 0.071), 0.03);
  return d + N.n3(x * 9, y * 7 + z * 5, z * 9 + 4) * 0.006;
}
// 皱布在躯干上的投影：网格与着色器用同一套坐标
const TE1 = [0.957, 0, -0.29];
const TE2 = [-0.145, 0.866, -0.479];
const TS = 4.4;
const torsoFold = (x, y, z) => sheetAt((x * TE1[0] + z * TE1[2]) * TS + 0.2, (x * TE2[0] + y * TE2[1] + z * TE2[2]) * TS + 0.1);
const g3 = (v) => `vec3(${v.map((q) => q.toFixed(4)).join(', ')})`;
export const TORSO_UV = `vec3 te1 = ${g3(TE1)}, te2 = ${g3(TE2)}, tp = q - vec3(${TORSO_SHIFT.map((q) => q.toFixed(4)).join(', ')}); vec2 tuv = vec2(dot(tp, te1), dot(tp, te2)) * ${TS.toFixed(2)} + vec2(0.2, 0.1);`;
const torsoCloth = (x, y, z) => torsoSdf(x, y, z) - torsoFold(x, y, z) * smooth(1.1 - LOW, 1.05 - LOW, y);

export function buildTorso() {
  return sdfMesh(torsoCloth, [-0.66, 0.52, 0.08], [-0.07, 1.19, 0.42], 0.0085, (x, y, z, nx, ny, nz) => {
    if (y + LOW > 1.125) return { c: [0.42, 0.42, 0.41], m: [0.95, 0, 2, 1] }; // 防火头套
    const o = clamp(0.5 * (torsoSdf(x + nx * 0.02, y + ny * 0.02, z + nz * 0.02) / 0.02) + 0.5 * (torsoSdf(x + nx * 0.045, y + ny * 0.045, z + nz * 0.045) / 0.045));
    const v = lerp(0.35, 1, o * o); // 着色器用红通道与底色之比还原遮蔽
    return { c: SUIT.map((q) => q * v), m: [0.9, 0, 11, 1] };
  }, torsoSdf);
}

// 安全带 + HANS 领架
export function strapPath(side) {
  const s = side ? 1 : -1;
  const X = -0.362 + s * 0.072;
  return [
    new THREE.Vector3(X + s * 0.01, 0.645, 0.1), new THREE.Vector3(X, 0.805, 0.103), new THREE.Vector3(X, 0.925, 0.13),
    new THREE.Vector3(X, 1.012, 0.2), new THREE.Vector3(X, 1.026, 0.27), new THREE.Vector3(X, 0.99, 0.36), new THREE.Vector3(X, 0.96, 0.46),
  ];
}

export function buildHans() {
  const f = (x, y0, z) => {
    const u = x + 0.362;
    const y = y0 + LOW;
    let d = capsule(Math.abs(u), y, z, [0.066, 1.0, 0.14], [0.07, 1.093, 0.215], 0.013);
    d = smin(d, capsule(Math.abs(u), y, z, [0.07, 1.093, 0.215], [0.078, 1.105, 0.3], 0.015), 0.015);
    // 颈后立起的领板
    const r = Math.hypot(u, z - 0.215);
    const col = smax(smax(Math.abs(r - 0.105) - 0.0085, Math.abs(y - 1.15) - 0.045, 0.012), 0.262 - z, 0.012);
    d = smin(d, col, 0.018);
    return d;
  };
  return sdfMesh(f, [-0.5, 0.88, 0.1], [-0.22, 1.145, 0.36], 0.0058, () => ({ c: [0.018, 0.018, 0.02], m: [0.25, 0, 3, 1] }));
}

// ---------------------------------------------------------------- 手臂：每帧沿 肩→肘→腕 曲线重算
const SEG = 40;
const L1 = 0.292;
const L2 = 0.262;
export const ARM_REACH = L1 + L2;
export const ARM_LEN = L1 + L2 + 0.03;
export const CUFF = 0.411; // 手套筒口位置，从肩量起
const WAIST = 0.547; // 手套腕部松紧带
// 环的位置：均匀分布，筒口处加密，让套口有利落的边
const RING = [];
for (let i = 0; i < 106; i++) RING.push((i / 105) * ARM_LEN);
RING.push(CUFF - 0.0012, CUFF, CUFF + 0.0018, CUFF + 0.0045);
RING.sort((a, b) => a - b);
const RINGS = RING.length;
const CA = Float64Array.from({ length: SEG + 1 }, (_, j) => Math.cos((j / SEG) * TAU));
const SA = Float64Array.from({ length: SEG + 1 }, (_, j) => Math.sin((j / SEG) * TAU));

// 布筒的平滑基准半径。腕部收成与手掌根部一致的扁椭圆，长轴在 a = 0 方向
function armBase(a, s) {
  let r = lerp(0.071, 0.0605, smooth(0, 0.14, s));
  r = lerp(r, 0.053, smooth(0.16, 0.3, s));
  r = lerp(r, 0.0435, smooth(0.3, 0.42, s));
  if (s >= CUFF) r = lerp(0.0498, 0.0262, smooth(CUFF - 0.01, WAIST, s));
  const c = Math.cos(a) / 0.0287;
  const d = Math.sin(a) / 0.0222;
  r = lerp(r, 1 / Math.sqrt(c * c + d * d), smooth(0.475, WAIST - 0.006, s));
  return r * lerp(1, 0.72, smooth(WAIST + 0.001, WAIST + 0.02, s)); // 过了松紧带就收进手掌里
}

// 整条手臂的褶皱高度场，两臂共用
const MW = 256;
const MH = 512;
let field;
function armField() {
  if (field) return field;
  const S = unpack(SLEEVE);
  const Gt = unpack(GAUNTLET);
  // 只取褶皱：减去每一圈的平均半径
  const mean = (m) => {
    const p = Float32Array.from({ length: m.h }, (_, y) => m.a.subarray(y * m.w, (y + 1) * m.w).reduce((q, v) => q + v, 0) / m.w);
    return p.map((_, y) => {
      let q = 0;
      let n = 0;
      for (let k = -6; k <= 6; k++) if (y + k >= 0 && y + k < m.h) [q, n] = [q + p[y + k], n + 1];
      return q / n;
    });
  };
  for (const m of [S, Gt]) {
    const p = mean(m);
    for (let y = 0; y < m.h; y++) for (let x = 0; x < m.w; x++) m.a[y * m.w + x] -= p[y];
  }
  const H = new Float32Array(MW * MH);
  for (let y = 0; y < MH; y++) {
    const s = (y / (MH - 1)) * ARM_LEN;
    for (let x = 0; x < MW; x++) {
      const u = x / MW;
      let h;
      if (s < CUFF) {
        h = pick(S, u, s / 0.432) * 0.92;
        // 上臂再叠一层斜向的大褶
        h += sheetAt(u * 1.0 + 0.1, s * 2.94 + 0.35) * 0.62 * smooth(0.0, 0.05, s) * smooth(0.27, 0.19, s);
      } else {
        const g = s - CUFF;
        h = pick(Gt, u, g / 0.172) * lerp(1.05, 0.5, smooth(0.08, 0.135, g));
        // 筒口滚边、压线，腕部松紧带与它两侧的细褶
        h += 0.0011 * smooth(0.0052, 0.0036, g) - 0.0005 * Math.exp(-(((g - 0.0165) / 0.0011) ** 2));
        const e = s - WAIST;
        const ph = u * TAU * 19 + 2.6 * N.n3(Math.cos(u * TAU) * 2, Math.sin(u * TAU) * 2, 4) + 1.2 * N.n3(Math.cos(u * TAU) * 5, Math.sin(u * TAU) * 5, g * 40);
        h += 0.00095 * Math.exp(-((e / 0.0135) ** 2)) * (Math.abs(Math.sin(ph / 2)) * 2 - 1.1) - 0.0012 * Math.exp(-((e / 0.0040) ** 2));
      }
      H[y * MW + x] = h;
    }
  }
  field = H;
  return H;
}
export function armTexture() {
  const H = armField();
  return reliefTexture(H, MW, MH, (v) => (TAU * lerp(0.062, 0.03, v)) / MW, ARM_LEN / (MH - 1), false);
}
// 网格顶点用的高度：在顶点间距内取平均
function armRelief(a, s) {
  const H = armField();
  const x = Math.round((a / TAU) * MW);
  const y = Math.round((s / ARM_LEN) * (MH - 1));
  let q = 0;
  let n = 0;
  const y0 = s < CUFF ? 0 : Math.ceil((CUFF / ARM_LEN) * (MH - 1));
  const y1 = s < CUFF ? Math.ceil((CUFF / ARM_LEN) * (MH - 1)) - 1 : MH - 1;
  for (let b = -2; b <= 2; b++) {
    const j = Math.min(y1, Math.max(y0, y + b));
    for (let c = -3; c <= 3; c++) {
      q += H[j * MW + ((x + c + MW) % MW)];
      n++;
    }
  }
  return (q / n) * smooth(WAIST + 0.006, WAIST - 0.012, s);
}

export class Arm {
  constructor(side) {
    this.side = side; // 0 左 1 右
    const cnt = RINGS * (SEG + 1);
    this.r = new Float32Array(cnt);
    this.nl = new Float32Array(cnt * 3); // 局部法线：径向、切向、轴向。只含基准形状，褶皱由贴图逐像素补上
    const col = new Float32Array(cnt * 3);
    const mat = new Float32Array(cnt * 4);
    const uv = new Float32Array(cnt * 2);
    const obj = new Float32Array(cnt * 3); // 随布料走的坐标，花纹不会在布面上游动
    for (let i = 0; i < RINGS; i++) {
      const s = RING[i];
      const glove = s >= CUFF;
      for (let j = 0; j <= SEG; j++) {
        const a = (j / SEG) * TAU;
        const k = i * (SEG + 1) + j;
        const r = armBase(a, s);
        this.r[k] = r + armRelief(a, s);
        const e = 0.003;
        const s0 = glove ? Math.max(CUFF, s - e) : s - e;
        const s1 = glove ? s + e : Math.min(CUFF - 1e-4, s + e);
        const dt = (armBase(a, s1) - armBase(a, s0)) / (s1 - s0);
        const da = (armBase(a + 0.05, s) - armBase(a - 0.05, s)) / (0.1 * r);
        const L = Math.hypot(1, dt, da);
        this.nl.set([1 / L, -da / L, -dt / L], k * 3);
        col.set(glove ? GLOVE : SUIT, k * 3);
        mat.set(glove ? [0.9, 0, 4, 1] : [0.92, 0, 12, 1], k * 4);
        uv.set([(j / SEG) * 0.32, s], k * 2);
        obj.set([Math.cos(a) * r + side * 1.7, s, Math.sin(a) * r], k * 3);
      }
    }
    const idx = [];
    for (let i = 0; i < RINGS - 1; i++) {
      for (let j = 0; j < SEG; j++) {
        const a = i * (SEG + 1) + j;
        const b = a + SEG + 1;
        idx.push(a, a + 1, b, a + 1, b + 1, b);
      }
    }
    const g = (this.geo = new THREE.BufferGeometry());
    this.pos = new THREE.BufferAttribute(new Float32Array(cnt * 3), 3).setUsage(THREE.DynamicDrawUsage);
    this.nor = new THREE.BufferAttribute(new Float32Array(cnt * 3), 3).setUsage(THREE.DynamicDrawUsage);
    g.setAttribute('position', this.pos);
    g.setAttribute('normal', this.nor);
    g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    g.setAttribute('aMat', new THREE.BufferAttribute(mat, 4));
    g.setAttribute('aObj', new THREE.BufferAttribute(obj, 3));
    g.setIndex(idx);
    this.E = new THREE.Vector3();
    this.F = new Float64Array(RINGS * 12); // 每圈：中心、轴向、两个径向基
    this.twist = 0;
  }

  // 套口末端几圈藏在手掌里，烘焙出来是全黑；改用套口外最后一圈的受光，避免黑色渗出来
  settle() {
    let e = 0;
    while (RING[e + 1] < WAIST - 0.016) e++;
    for (const k of ['aBake', 'aRest']) {
      const b = this.geo.attributes[k];
      const n = b.itemSize * (SEG + 1);
      for (let i = e + 1; i < RINGS; i++) b.array.copyWithin(i * n, e * n, (e + 1) * n);
      b.needsUpdate = true;
    }
  }

  // 两段骨骼求肘：S 肩、W 腕、hint 肘部自然垂向；结果写入 this.E
  elbow(S, W, hint) {
    const d = v1.subVectors(W, S);
    const D = Math.min(d.length(), (L1 + L2) * 0.998);
    d.normalize();
    const x = (L1 * L1 - L2 * L2 + D * D) / (2 * D);
    const h = Math.sqrt(Math.max(0, L1 * L1 - x * x));
    const n = v2.copy(hint).addScaledVector(d, -hint.dot(d)).normalize();
    this.H = (this.H || new THREE.Vector3()).copy(n);
    return this.E.copy(S).addScaledVector(d, x).addScaledVector(n, h);
  }

  // H 为腕关节转动中心，决定袖口末端切线；Y 为手掌宽度方向，小臂从肘到腕逐渐拧到与它对齐
  pose(S, W, H, hint, Y) {
    const E = this.elbow(S, W, hint);
    hint = this.H;
    const u1 = v3.subVectors(E, S).normalize();
    const u2 = v4.subVectors(W, E).normalize();
    const hand = v5.subVectors(H, W).normalize();
    const F = this.F;
    const T = v6;
    const C = v7;
    const A = v8.copy(hint);
    const B = v9;
    const bend = 0.055;
    const sign = this.side ? 1 : -1;
    for (let i = 0; i < RINGS; i++) {
      const s = RING[i];
      if (s < L1 - bend) {
        C.copy(S).addScaledVector(u1, s);
        T.copy(u1);
      } else if (s < L1 + bend) {
        const q = (s - (L1 - bend)) / (2 * bend);
        const a0 = va.copy(E).addScaledVector(u1, -bend);
        const a1 = vb.copy(E).addScaledVector(u2, bend);
        C.set(0, 0, 0).addScaledVector(a0, (1 - q) * (1 - q)).addScaledVector(E, 2 * q * (1 - q)).addScaledVector(a1, q * q);
        T.copy(u1).multiplyScalar(1 - q).addScaledVector(u2, q).normalize();
      } else {
        const q = s - L1;
        const w = smooth(L2 - 0.07, L2 + 0.03, q);
        C.copy(E).addScaledVector(u2, Math.min(q, L2)).addScaledVector(hand, Math.max(0, q - L2));
        T.copy(u2).multiplyScalar(1 - w).addScaledVector(hand, w).normalize();
      }
      A.addScaledVector(T, -A.dot(T)).normalize();
      B.crossVectors(T, A).multiplyScalar(sign);
      // a = 0 朝肘弯内侧（-A），角度增大转向 B
      F.set([C.x, C.y, C.z, T.x, T.y, T.z, -A.x, -A.y, -A.z, B.x, B.y, B.z], i * 12);
    }
    // 腕部需要拧转的角度，与上一帧连续
    let tw = Math.atan2(Y.dot(B), -Y.dot(A));
    tw += TAU * Math.round((this.twist - tw) / TAU);
    this.twist = tw = clamp(tw, -1.9, 1.9);
    const P = this.pos.array;
    const Nn = this.nor.array;
    const { r: rad, nl } = this;
    for (let i = 0, k = 0; i < RINGS; i++) {
      const o = i * 12;
      const d = tw * smooth(L1 + 0.01, L1 + L2 - 0.03, RING[i]);
      const cd = Math.cos(d);
      const sd = Math.sin(d);
      const ux = F[o + 6] * cd + F[o + 9] * sd;
      const uy = F[o + 7] * cd + F[o + 10] * sd;
      const uz = F[o + 8] * cd + F[o + 11] * sd;
      const vx = F[o + 9] * cd - F[o + 6] * sd;
      const vy = F[o + 10] * cd - F[o + 7] * sd;
      const vz = F[o + 11] * cd - F[o + 8] * sd;
      for (let j = 0; j <= SEG; j++, k++) {
        const ca = CA[j];
        const sa = SA[j];
        const r = rad[k];
        const rx = ux * ca + vx * sa;
        const ry = uy * ca + vy * sa;
        const rz = uz * ca + vz * sa;
        const q = k * 3;
        P[q] = F[o] + rx * r;
        P[q + 1] = F[o + 1] + ry * r;
        P[q + 2] = F[o + 2] + rz * r;
        const n0 = nl[q];
        const n1 = nl[q + 1];
        const n2 = nl[q + 2];
        Nn[q] = rx * n0 + (vx * ca - ux * sa) * n1 + F[o + 3] * n2;
        Nn[q + 1] = ry * n0 + (vy * ca - uy * sa) * n1 + F[o + 4] * n2;
        Nn[q + 2] = rz * n0 + (vz * ca - uz * sa) * n1 + F[o + 5] * n2;
      }
    }
    this.pos.needsUpdate = true;
    this.nor.needsUpdate = true;
  }
}
const v1 = new THREE.Vector3();
const v2 = new THREE.Vector3();
const v3 = new THREE.Vector3();
const v4 = new THREE.Vector3();
const v5 = new THREE.Vector3();
const v6 = new THREE.Vector3();
const v7 = new THREE.Vector3();
const v8 = new THREE.Vector3();
const v9 = new THREE.Vector3();
const va = new THREE.Vector3();
const vb = new THREE.Vector3();
