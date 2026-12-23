// 植被：树木几何、远景替身、沿赛道分布、分级显示
import * as THREE from 'three';
import { clamp, lerp, smooth, rng, Noise, TAU } from './util.js';
import { COMMON, worldUniforms } from './glsl.js';
import { CHUNK } from './ground.js';

const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const UP = V(0, 1, 0);

// ---------------------------------------------------------------- 几何收集器
class TG {
  constructor() {
    this.p = [];
    this.n = [];
    this.u = [];
    this.m = [];
    this.i = [];
  }

  vert(P, N, u, v, ao, flex, mat) {
    this.p.push(P.x, P.y, P.z);
    this.n.push(N.x, N.y, N.z);
    this.u.push(u, v);
    this.m.push(ao, flex, mat, 0);
    return this.p.length / 3 - 1;
  }

  // 沿曲线的叶片条带；cols=3 时中线折起
  strip(pts, sides, halfW, cell, o = {}) {
    const { u0 = 0, u1 = 1, v0 = 0.004, v1 = 0.996, fold = 0, nrm, ao = [0.4, 1], flex = [0, 1], taper = 1 } = o;
    const cx = cell % 4;
    const cy = Math.floor(cell / 4);
    const cols = fold ? 3 : 2;
    const base = this.p.length / 3;
    const n = pts.length - 1;
    for (let k = 0; k <= n; k++) {
      const t = k / n;
      const w = halfW * lerp(1, taper, t);
      for (let c = 0; c < cols; c++) {
        const q = (c / (cols - 1)) * 2 - 1;
        const P = pts[k].clone().addScaledVector(sides[k], q * w);
        if (fold) P.y -= Math.abs(q) * w * fold;
        const N = nrm(t, q, sides[k]);
        const edge = 0.5 + 0.5 * Math.abs(q);
        this.vert(P, N, (cx + lerp(u0, u1, q * 0.5 + 0.5)) / 4, (cy + lerp(v0, v1, t)) / 2,
          lerp(ao[0], ao[1], Math.max(t, edge * 0.6 * t + 0.0)), lerp(flex[0], flex[1], t), 1);
      }
    }
    for (let k = 0; k < n; k++) {
      for (let c = 0; c < cols - 1; c++) {
        const a = base + k * cols + c;
        const b = a + cols;
        this.i.push(a, a + 1, b, a + 1, b + 1, b);
      }
    }
  }

  tube(pts, rads, sides, mat, ao = 0.7, flex = [0, 0]) {
    const base = this.p.length / 3;
    const n = pts.length - 1;
    let len = 0;
    const s = V();
    const u = V();
    const d = V();
    for (let k = 0; k <= n; k++) {
      d.copy(pts[Math.min(k + 1, n)]).sub(pts[Math.max(k - 1, 0)]).normalize();
      s.crossVectors(d, Math.abs(d.y) > 0.9 ? V(1, 0, 0) : UP).normalize();
      u.crossVectors(s, d).normalize();
      if (k) len += pts[k].distanceTo(pts[k - 1]);
      for (let c = 0; c <= sides; c++) {
        const a = (c / sides) * TAU;
        const N = V().addScaledVector(s, Math.cos(a)).addScaledVector(u, Math.sin(a));
        const P = pts[k].clone().addScaledVector(N, rads[k]);
        this.vert(P, N, (c / sides) * Math.max(1, Math.round((rads[0] * TAU) / 0.5)), len / 1.4, ao, lerp(flex[0], flex[1], k / n), mat);
      }
    }
    for (let k = 0; k < n; k++) {
      for (let c = 0; c < sides; c++) {
        const a = base + k * (sides + 1) + c;
        const b = a + sides + 1;
        this.i.push(a, b, a + 1, a + 1, b, b + 1);
      }
    }
  }

  build(H) {
    const g = new THREE.BufferGeometry();
    const cnt = this.p.length / 3;
    for (let i = 0; i < cnt; i++) this.m[i * 4 + 3] = clamp(this.p[i * 3 + 1] / H);
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.p, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.n, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.u, 2));
    g.setAttribute('aMis', new THREE.Float32BufferAttribute(this.m, 4));
    g.setIndex(cnt > 65535 ? this.i : new THREE.Uint16BufferAttribute(this.i, 1));
    g.userData.tris = this.i.length / 3;
    return g;
  }
}

function trunk(g, r, H, rad, lod, mat, lean = 0.012) {
  const n = lod ? 4 : 7;
  const pts = [];
  const rs = [];
  const ax = r.range(-lean, lean) * H;
  const az = r.range(-lean, lean) * H;
  for (let k = 0; k <= n; k++) {
    const t = Math.pow(k / n, 1.5);
    pts.push(V(ax * t + Math.sin(t * 5 + ax) * 0.03 * H * lean * 8, -0.35 + t * (H + 0.35), az * t));
    rs.push(rad * Math.pow(1 - t, 0.75) * (1 + 0.55 * Math.exp(-t * H * 1.4)) + 0.006);
  }
  g.tube(pts, rs, lod ? 5 : 9, mat, 0.62);
  return (h) => {
    const t = clamp((h + 0.35) / (H + 0.35));
    return V(ax * t + Math.sin(t * 5 + ax) * 0.03 * H * lean * 8, h, az * t);
  };
}

const bough = (g, r, P0, az, el, len, droop, cell, lod, aoTop, roll = 0, wk = 1) => {
  const d = V(Math.cos(az) * Math.cos(el), Math.sin(el), Math.sin(az) * Math.cos(el));
  const side = V().crossVectors(d, UP).normalize();
  if (roll) side.applyAxisAngle(d, roll);
  const seg = lod ? 1 : 2;
  const pts = [];
  const sides = [];
  for (let k = 0; k <= seg; k++) {
    const t = k / seg;
    const p = P0.clone().addScaledVector(d, len * t);
    p.y -= droop * len * t * t - 0.05 * len * smooth(0.6, 1, t);
    pts.push(p);
    sides.push(side);
  }
  const out = V(Math.cos(az), 0, Math.sin(az));
  g.strip(pts, sides, len * 0.31 * wk, cell, {
    u0: 0.19, u1: 0.81, v0: 0.01, v1: 0.985, fold: lod ? 0 : 0.32,
    nrm: (t, q, s) => V(0, 0.72, 0).addScaledVector(out, 0.45 + 0.5 * t).addScaledVector(s, q * 0.35).normalize(),
    ao: [0.16 * aoTop, aoTop], flex: [0.05, 0.55],
  });
};

// ---- 云杉 ----
function spruce(seed, { H = 17, R = 2.7, h0 = 0.4, bare = 0, lod = 0 }) {
  const r = rng(seed);
  const g = new TG();
  const axis = trunk(g, r, H, 0.03 + H * 0.0125, lod, 0);
  let h = Math.max(h0, bare);
  let az = r() * TAU;
  if (bare) {
    // 林内大树：下部只剩枯枝
    const m = lod ? 7 : 22;
    for (let k = 0; k < m; k++) {
      const hh = lerp(0.9, bare + 0.8, (k + r()) / m);
      const a = r() * TAU;
      const len = r.range(0.7, 1.7);
      const d = V(Math.cos(a), r.range(-0.25, 0.12), Math.sin(a)).normalize();
      const p0 = axis(hh);
      const side = V().crossVectors(d, UP).normalize().applyAxisAngle(d, r.range(0, 3.1));
      const p1 = p0.clone().addScaledVector(d, len);
      p1.y -= 0.12 * len;
      g.strip([p0, p1], [side, side], len * 0.24, 7, { u0: 0.02, u1: 0.48, nrm: () => V(0, 1, 0), ao: [0.5, 0.8], flex: [0, 0.3] });
    }
  }
  while (h < H * 0.985) {
    const f = clamp((h - h0) / (H - h0));
    const coarse = lod || h > 10.5;
    const Rr = R * Math.pow(1 - f, 0.8) + 0.16;
    const n = lod ? 4 : coarse ? 5 : 6;
    az += 0.7 + r() * 0.6;
    const aoTop = lerp(0.72, 1, f);
    for (let k = 0; k < n; k++) {
      const a = az + (k / n) * TAU + r.range(-0.28, 0.28);
      const len = Rr * r.range(0.72, 1.16) * (coarse ? 1.12 : 1);
      const el = lerp(-0.2, 0.72, Math.pow(f, 1.4)) + r.range(-0.12, 0.12);
      const droop = lerp(0.24, 0.02, f) * r.range(0.6, 1.3);
      const P0 = axis(h + r.range(-0.1, 0.1));
      const cell = r() < 0.64 ? 0 : 1;
      bough(g, r, P0, a, el, len, droop, cell, coarse ? 1 : 0, aoTop, r.range(-0.4, 0.4), coarse ? 1.35 : 1.08);
      // 竖向补片，避免平视时枝条变成一条线
      if (!coarse || k % 2 === 0) bough(g, r, P0.clone().addScaledVector(UP, -0.05), a + r.range(-0.2, 0.2), el - 0.1, len * 0.94, droop, 1, 1, aoTop * 0.86, Math.PI / 2 + r.range(-0.5, 0.5), 0.85);
      if (!coarse && len > 1.35 && r() < 0.75) {
        const s = r.sign();
        const mid = axis(h).add(V(Math.cos(a) * len * 0.4, Math.sin(el) * len * 0.4 - droop * len * 0.16 - 0.06, Math.sin(a) * len * 0.4));
        bough(g, r, mid, a + s * r.range(0.5, 0.95), el - 0.15, len * r.range(0.45, 0.62), droop, 0, 1, aoTop * 0.95, r.range(-0.5, 0.5));
      }
    }
    h += (coarse ? (lod ? 0.82 : 0.66) : 0.37) * r.range(0.8, 1.2) * lerp(1, 0.72, f);
  }
  return g.build(H);
}

// ---- 小枝片：从 C 沿 out 方向伸出，略下垂 ----
const leafCard = (g, r, C, size, out, cell, ao, flex) => {
  const d = V(out.x + r.range(-0.55, 0.55), out.y * 0.8 + r.range(-0.25, 0.55), out.z + r.range(-0.55, 0.55)).normalize();
  const side = V().crossVectors(d, Math.abs(d.y) > 0.92 ? V(1, 0, 0) : UP).normalize();
  // 多数小枝平展，少数竖起，侧看也有体积
  side.applyAxisAngle(d, r() < 0.55 ? r.range(-0.5, 0.5) : r.range(0.6, 2.5));
  const st = C.clone().addScaledVector(d, -size * 0.42);
  const droop = size * r.range(0.05, 0.22);
  const pts = [0, 0.5, 1].map((t) => {
    const p = st.clone().addScaledVector(d, size * t);
    p.y -= droop * t * t;
    return p;
  });
  const cn = out.clone().multiplyScalar(0.7).add(V(0, 0.6, 0)).normalize();
  const mir = r() < 0.5;
  g.strip(pts, [side, side, side], size * 0.5, cell, {
    u0: mir ? 0.995 : 0.005, u1: mir ? 0.005 : 0.995, v0: 0.004, v1: 0.995,
    nrm: (t, q, s) => cn.clone().addScaledVector(s, q * 0.25).normalize(),
    ao: [ao * 0.62, ao], flex: [flex * 0.4, flex],
  });
};

// ---- 桦 / 杂木 ----
function broadTree(seed, { H = 11, spread = 0.3, cells = [2, 3], lod = 0, mat = 2, from = 0.24 }) {
  const r = rng(seed);
  const g = new TG();
  const axis = trunk(g, r, H * 0.94, 0.028 + H * 0.0078, lod, mat, 0.03);
  const n = lod ? 13 : 26;
  let az = r() * TAU;
  for (let k = 0; k < n; k++) {
    const f = (k + r() * 0.6) / n;
    const h = H * lerp(from, 0.95, f);
    az += 2.4 + r.range(-0.4, 0.4);
    const el = lerp(0.35, 1.05, f) + r.range(-0.15, 0.15);
    const len = H * spread * (1 - 0.6 * f) * r.range(0.75, 1.15);
    const p0 = axis(h);
    const d = V(Math.cos(az) * Math.cos(el), Math.sin(el), Math.sin(az) * Math.cos(el));
    const pm = p0.clone().addScaledVector(d, len * 0.55);
    const p1 = p0.clone().addScaledVector(d, len);
    p1.y -= len * 0.18;
    if (!lod) g.tube([p0, pm, p1], [0.028 * (1 - f * 0.6), 0.016, 0.006], 4, 0, 0.55, [0, 0.4]);
    const m = lod ? 4 : 13;
    for (let q = 0; q < m; q++) {
      const t = lerp(0.22, 1.05, (q + r()) / m);
      const C = p0.clone().lerp(p1, t).add(V(r.range(-0.35, 0.35), r.range(-0.4, 0.3), r.range(-0.35, 0.35)));
      const ax = axis(C.y);
      const out = V(C.x - ax.x, (h - H * 0.5) / H, C.z - ax.z);
      const rr = Math.hypot(out.x, out.z);
      out.normalize();
      leafCard(g, r, C, (lod ? 1.7 : 1.0) * r.range(0.7, 1.2), out, r.pick(cells), lerp(0.34, 1, smooth(0, H * spread * 0.85, rr)) * lerp(0.7, 1, f), 0.7);
    }
  }
  return g.build(H);
}

// ---- 灌木 ----
function shrub(seed, { R = 1.35, H = 2.3, cells = [2], lod = 0, n = 120 }) {
  const r = rng(seed);
  const g = new TG();
  const stems = lod ? 0 : 8;
  for (let k = 0; k < stems; k++) {
    const a = (k / stems) * TAU + r.range(-0.3, 0.3);
    const e = r.range(0.9, 1.4);
    const L = H * r.range(0.6, 0.95);
    const p1 = V(Math.cos(a) * Math.cos(e) * L * 0.6, Math.sin(e) * L * 0.6, Math.sin(a) * Math.cos(e) * L * 0.6);
    const p2 = V(Math.cos(a) * Math.cos(e) * L * 1.3, Math.sin(e) * L, Math.sin(a) * Math.cos(e) * L * 1.3);
    g.tube([V(Math.cos(a) * 0.08, -0.1, Math.sin(a) * 0.08), p1, p2], [0.022, 0.014, 0.005], 4, 0, 0.45, [0, 0.4]);
  }
  const m = lod ? Math.round(n * 0.3) : n;
  for (let k = 0; k < m; k++) {
    // 椭球壳内取点，偏向外层，轮廓带起伏
    const a = r() * TAU;
    const y = Math.pow(r(), 0.8);
    const wob = 1 + 0.2 * Math.sin(a * 3 + seed) + 0.13 * Math.sin(a * 5 + seed * 2);
    const rad = Math.pow(r(), 0.42) * wob;
    const prof = Math.sqrt(Math.max(0.03, 1 - Math.pow(y * 1.03 - 0.28, 2) * 1.72));
    const C = V(Math.cos(a) * R * rad * prof, 0.16 + y * H * 0.92, Math.sin(a) * R * rad * prof);
    const out = V(Math.cos(a) * rad, (y - 0.42) * 1.3, Math.sin(a) * rad).normalize();
    leafCard(g, r, C, (lod ? 1.15 : 0.66) * r.range(0.7, 1.25), out, r.pick(cells), lerp(0.2, 1, Math.pow(rad / wob, 1.6)) * lerp(0.5, 1, smooth(0, 0.55, y)), 0.7);
  }
  return g.build(H);
}

// ---- 蕨 ----
function fern(seed, n = 9) {
  const r = rng(seed);
  const g = new TG();
  for (let k = 0; k < n; k++) {
    const a = (k / n) * TAU + r.range(-0.3, 0.3);
    const L = r.range(0.75, 1.15);
    let e = r.range(0.95, 1.35);
    const out = V(Math.cos(a), 0, Math.sin(a));
    const side = V(-Math.sin(a), 0, Math.cos(a));
    const pts = [V(out.x * 0.05, -0.03, out.z * 0.05)];
    const seg = 4;
    for (let q = 0; q < seg; q++) {
      pts.push(pts[q].clone().addScaledVector(out, (Math.cos(e) * L) / seg).addScaledVector(UP, (Math.sin(e) * L) / seg));
      e -= r.range(0.36, 0.58);
    }
    const s2 = side.clone().applyAxisAngle(out, r.range(-0.3, 0.3));
    g.strip(pts, pts.map(() => s2), L * 0.33, 4, {
      nrm: (t, q) => V(0, 0.9, 0).addScaledVector(out, 0.35 * t).addScaledVector(side, q * 0.3).normalize(),
      ao: [0.3, 1], flex: [0, 0.8],
    });
  }
  return g.build(1);
}

// ---- 草丛 / 杂草 ----
function tuft(seed, { quads = 3, cell = 5, w = 0.95, h = 1, u0 = 0, u1 = 1 }) {
  const r = rng(seed);
  const g = new TG();
  for (let k = 0; k < quads; k++) {
    const a = (k / quads) * Math.PI + r.range(-0.25, 0.25);
    const side = V(Math.cos(a), 0, Math.sin(a));
    const nx = V(-Math.sin(a), 0, Math.cos(a));
    const off = r.range(-0.1, 0.1);
    const lean = r.range(-0.18, 0.18);
    const pts = [0, 0.5, 1].map((t) => V(nx.x * (off + lean * t * t), t * h - 0.04, nx.z * (off + lean * t * t)));
    const mir = r() < 0.5;
    g.strip(pts, [side, side, side], w * 0.5, cell, {
      u0: mir ? u1 : u0, u1: mir ? u0 : u1, v0: 0.006, v1: 0.99,
      nrm: () => V(nx.x * 0.2, 1, nx.z * 0.2).normalize(), ao: [0.34, 1.05], flex: [0, 1],
    });
  }
  return g.build(1);
}

// ---------------------------------------------------------------- 着色器
const VERT = /* glsl */ `
in vec4 aMis; in vec4 iA; in vec4 iB; in vec4 iC;
uniform vec4 uLod; uniform vec3 uCam; uniform float uTime, uWind;
out vec2 vUv; out vec3 vP; out vec3 vN; out vec4 vM; out vec3 vTint; out vec4 vL; out vec2 vF;
#ifdef IMPOSTOR
uniform vec2 uSize; uniform float uRow, uRows; out vec4 vI;
#endif
void main(){
  float dist = distance(iA.xyz, uCam);
  // vF.x 淡入 0→1，vF.y 淡出 1→0
  vF = vec2(uLod.y > 0.0 ? clamp((dist - uLod.x) / (uLod.y - uLod.x), 0.0, 1.0) : 1.0, 1.0 - clamp((dist - uLod.z) / (uLod.w - uLod.z), 0.0, 1.0));
  if (vF.x <= 0.0 || vF.y <= 0.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  vec2 rd = vec2(cos(iC.w), sin(iC.w));
  vTint = iC.rgb; vL = vec4(rd, iB.z, iB.w);
#ifdef IMPOSTOR
  vec2 to = normalize(uCam.xz - iA.xz);
  vec3 Z = vec3(to.x, 0.0, to.y), X = vec3(to.y, 0.0, -to.x);
  vec2 q = uv - vec2(0.5, 0.0);
  vec3 wp = iA.xyz + X * q.x * uSize.x * iB.x + vec3(0., 1., 0.) * (q.y * uSize.y - 0.3) * iB.y;
  float ang = (atan(to.y, to.x) - iA.w) / 6.2831853 * 8.0;
  float a0 = floor(ang); vI = vec4(mod(a0, 8.0), mod(a0 + 1.0, 8.0), ang - a0, 0.0);
  vUv = uv; vN = Z; vM = vec4(1.0, 0.0, 1.0, uv.y);
  vP = wp; gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
#else
  float c = cos(iA.w), s = sin(iA.w);
  vec3 p = position * vec3(iB.x, iB.y, iB.x);
  vec3 q = vec3(c * p.x + s * p.z, p.y, -s * p.x + c * p.z);
  vec3 wp = iA.xyz + q;
  float ph = dot(iA.xz, vec2(0.21, 0.17));
  float gust = 0.6 + 0.4 * sin(uTime * 0.6 + ph * 0.35);
  float sway = aMis.w * aMis.w;
  wp.xz += uWind * gust * sway * iB.y * vec2(sin(uTime * 1.25 + ph), cos(uTime * 1.05 + ph * 1.3)) * 0.075;
  float fl = aMis.y * uWind * gust;
  wp += fl * vec3(sin(uTime * 4.1 + wp.x * 3.1 + wp.y * 2.0), sin(uTime * 4.7 + wp.z * 2.7) * 0.7, cos(uTime * 3.7 + wp.y * 3.3)) * 0.016;
  vN = vec3(c * normal.x + s * normal.z, normal.y, -s * normal.x + c * normal.z);
  vUv = uv; vM = aMis; vP = wp;
  gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
#endif
}`;

const FRAG = /* glsl */ `
precision highp float;
layout(location=0) out vec4 o0; layout(location=1) out vec4 o1;
in vec2 vUv; in vec3 vP; in vec3 vN; in vec4 vM; in vec3 vTint; in vec4 vL; in vec2 vF;
uniform sampler2D tAtA, tAtB, tBkA, tBkB, tNoise; uniform float uKindF;
#ifdef IMPOSTOR
uniform float uRow, uRows; in vec4 vI;
#endif
${COMMON}
void main(){
  vec2 bl = blue(gl_FragCoord.xy); float dn = bl.x;
  if (vF.y <= dn || vF.x < dn) discard;
  vec3 Vw = normalize(uCam - vP);
  float mat = vM.z, ao = vM.x; vec3 alb, N; float trans = 0.0, gloss = 0.55;
#ifdef IMPOSTOR
  float k = vI.z > fract(dn * 7.3) ? vI.y : vI.x;
  vec2 uvI = vec2((k + clamp(vUv.x, 0.004, 0.996)) / 8.0, (uRow + clamp(vUv.y, 0.002, 0.998)) / uRows);
  vec2 gx = dFdx(vUv) / vec2(8.0, uRows), gy = dFdy(vUv) / vec2(8.0, uRows); // 用连续坐标求导，避免视角切换处取到最粗层级
  vec4 a = textureGrad(tAtA, uvI, gx, gy), b = textureGrad(tAtB, uvI, gx, gy);
  vec2 dx = gx * vec2(2048.0, 512.0 * uRows), dy = gy * vec2(2048.0, 512.0 * uRows);
  float lod = max(0.0, 0.5 * log2(max(dot(dx, dx), dot(dy, dy)) + 1e-6));
  float dh = fract(bl.y + dot(vP, vec3(0.71, 1.31, 0.93)));
  if (a.a * 1.12 < mix(0.45, clamp(dh, 0.06, 0.94), smoothstep(0.0, 2.0, lod))) discard;
  vec3 nm = b.xyz * 2.0 - 1.0; vec3 Z = normalize(vN), X = vec3(Z.z, 0.0, -Z.x);
  N = normalize(X * nm.x + vec3(0., 1., 0.) * nm.y + Z * nm.z);
  alb = a.rgb; ao = b.a; trans = 0.25;
#else
  if (mat > 0.9 && mat < 1.1) {
    vec4 a = texture(tAtA, vUv, -0.8);
    vec2 sz = vec2(textureSize(tAtA, 0));
    vec2 dx = dFdx(vUv) * sz, dy = dFdy(vUv) * sz;
    float lod = max(0.0, 0.5 * log2(max(dot(dx, dx), dot(dy, dy)) + 1e-6));
    float dh = fract(bl.y + dot(vP, vec3(0.71, 1.31, 0.93)));
    if (a.a * 1.15 < mix(0.42, clamp(dh, 0.06, 0.94), smoothstep(0.4, 2.8, lod))) discard;
    vec4 b = texture(tAtB, vUv, -0.6);
    vec3 nm = b.xyz * 2.0 - 1.0;
    vec3 px = dFdx(vP), py = dFdy(vP); vec2 ux = dFdx(vUv), uy = dFdy(vUv);
    vec3 Ng = normalize(cross(px, py));
    vec3 T = px * uy.y - py * ux.y, B = py * ux.x - px * uy.x;
    float dt = ux.x * uy.y - ux.y * uy.x; float sg = dt < 0.0 ? -1.0 : 1.0;
    T = normalize(T * sg - Ng * dot(T * sg, Ng)); B = normalize(B * sg - Ng * dot(B * sg, Ng));
    vec3 Nl = normalize(T * nm.x + B * nm.y + Ng * nm.z);
    vec3 Nc = normalize(vN);
    N = normalize(mix(Nc, Nl, 0.52));
    alb = a.rgb; ao *= mix(0.42, 1.0, b.a); trans = 0.42;
  } else {
    vec4 a = texture(tBkA, vUv * vec2(1.0, 1.0)), b = texture(tBkB, vUv);
    vec3 Nc = normalize(vN); vec3 T = normalize(cross(vec3(0., 1., 0.), Nc)), B = cross(Nc, T);
    vec2 nb = b.xy * 2.0 - 1.0;
    N = normalize(Nc + (T * nb.x + B * nb.y) * 0.9);
    alb = a.rgb * b.z;
    float mossy = smoothstep(0.35, 0.7, texture(tNoise, vP.xz * 0.5 + vP.y * 0.12).r + 0.28 * smoothstep(1.8, 0.0, vP.y - (vP.y - vM.w * 12.0)) * 0.6);
    alb = mix(alb, vec3(0.045, 0.062, 0.02) * (0.6 + a.a), mossy * 0.55);
    if (mat > 1.5) {
      float ring = texture(tNoise, vUv * vec2(0.7, 3.1)).r, sp = texture(tNoise, vUv * vec2(0.25, 1.7) + 0.4).g;
      vec3 white = mix(vec3(0.36, 0.34, 0.30), vec3(0.50, 0.48, 0.44), ring);
      alb = mix(white, vec3(0.03, 0.026, 0.022), smoothstep(0.57, 0.66, sp) + 0.85 * smoothstep(0.12, 0.0, vM.w));
      N = Nc;
    }
    alb *= mix(1.0, 0.6, uWet); gloss = 0.5;
  }
#endif
#ifdef IMPOSTOR
  alb *= vTint;
#else
  if (mat > 0.9 && mat < 1.1) alb *= vTint; // 色调只作用于叶子，枝干保持树皮本色
#endif
  // 树冠越高越亮，朝路一侧更亮，林内幽暗
  float open = mix(vL.w, max(vL.w, 0.82), smoothstep(0.22, 1.0, vM.w) * uKindF);
  float face = dot(normalize(N.xz + 1e-4), vL.xy);
  open *= 1.0 + vL.z * (0.7 * face + 0.25);
  open = clamp(open, 0.02, 1.0) * ao;
  vec3 E = irradiance(N, open);
  vec3 Eb = irradiance(-N, open) * vec3(1.05, 1.12, 0.62);
  vec3 col = alb * (E + Eb * trans);
  // 湿叶的天光反光
  vec3 R = reflect(-Vw, N);
  float fr = 0.035 + 0.965 * pow(1.0 - sat(dot(N, Vw)), 5.0);
  col += uSky * fr * smoothstep(-0.15, 0.75, R.y) * open * gloss * (0.25 + 0.75 * uWet) * 0.55;
  o0 = vec4(col, 0.0); o1 = vec4(octE(N), 1.0, open);
}`;

// 远景替身烘焙
const IMP_VERT = /* glsl */ `
in vec4 aMis; out vec2 vUv; out vec3 vN; out vec4 vM; out vec3 vP;
void main(){ vUv = uv; vN = normal; vM = aMis; vP = position; gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0); }`;
const IMP_FRAG = /* glsl */ `
precision highp float;
layout(location=0) out vec4 o0; layout(location=1) out vec4 o1;
in vec2 vUv; in vec3 vN; in vec4 vM; in vec3 vP; uniform sampler2D tAtA, tAtB, tBkA, tBkB, tNoise; uniform mat3 uVM;
void main(){
  vec3 N; vec3 alb; float ao = vM.x;
  if (vM.z > 0.9 && vM.z < 1.1) {
    vec4 a = texture(tAtA, vUv, -1.0); if (a.a < 0.4) discard;
    vec4 b = texture(tAtB, vUv); alb = a.rgb; ao *= mix(0.42, 1.0, b.a);
    N = normalize(normalize(vN) + vec3(b.x - 0.5, b.y - 0.5, 0.0) * 0.7);
  } else {
    alb = texture(tBkA, vUv).rgb; N = normalize(vN);
    if (vM.z > 1.5) { float sp = texture(tNoise, vUv * vec2(0.25, 1.7) + 0.4).g; alb = mix(vec3(0.4, 0.38, 0.34), vec3(0.03), smoothstep(0.57, 0.66, sp)); }
    alb *= 0.6;
  }
  o0 = vec4(alb, 1.0); o1 = vec4((uVM * N) * 0.5 + 0.5, ao);
}`;

export class Flora {
  constructor(stage, baker, atlas, bark, Baker, q = {}) {
    this.stage = stage;
    this.q = { grass: 1, tree: 1, ...q };
    this.group = new THREE.Group();
    this.atlas = atlas;
    this.uTex = {
      tAtA: { value: atlas.textures[0] }, tAtB: { value: atlas.textures[1] },
      tBkA: { value: bark.textures[0] }, tBkB: { value: bark.textures[1] },
    };
    this.#types();
    this.#impostors(baker, Baker);
    this.#scatterTrees();
    this.#lightMap();
    this.#scatterRest();
  }

  #types() {
    const T = (this.types = {});
    const tree = (name, H, W, g0, g1, near, mid, k = 1) => (T[name] = { H, W, geos: [g0, g1], near, mid, imp: true, kind: k });
    const S = (seed, o) => [spruce(seed, { ...o, lod: 0 }), spruce(seed, { ...o, lod: 1 })];
    tree('spA', 18, 7.2, ...S(3, { H: 18, R: 2.75, h0: 0.3 }), 40, 92);
    tree('spB', 15, 6.6, ...S(8, { H: 15, R: 2.5, h0: 0.2 }), 40, 92);
    tree('spC', 20, 7.2, ...S(12, { H: 20, R: 2.6, h0: 0.4, bare: 5.6 }), 34, 80);
    tree('spY', 4.6, 2.9, ...S(19, { H: 4.6, R: 1.15, h0: 0.12 }), 34, 78);
    const B = (seed, o) => [broadTree(seed, { ...o, lod: 0 }), broadTree(seed, { ...o, lod: 1 })];
    tree('brA', 11, 7.4, ...B(5, { H: 11, cells: [3, 3, 2] }), 40, 95);
    tree('brB', 8.5, 6.4, ...B(9, { H: 8.5, cells: [2], mat: 0, spread: 0.36, from: 0.16 }), 40, 95);
    const sh = (name, o) => (T[name] = { H: o.H, W: o.R * 2, geos: [shrub(o.seed, { ...o, lod: 0 }), shrub(o.seed, { ...o, lod: 1 })], near: 32, mid: 300, kind: 0.4 });
    sh('shA', { seed: 4, R: 1.45, H: 2.5, cells: [2, 2, 3], n: 270 });
    sh('shB', { seed: 7, R: 1.25, H: 1.9, cells: [3, 3, 2], n: 220 });
    sh('shC', { seed: 13, R: 1.0, H: 1.15, cells: [2, 3], n: 130 });
    T.fern = { H: 1, W: 2, geos: [fern(6)], near: 95, kind: 0 };
    T.grA = { H: 1, W: 1, geos: [tuft(2, { cell: 5 }), tuft(2, { cell: 5, quads: 2, w: 1.25 })], near: 26, mid: 78, kind: 0 };
    T.grB = { H: 1, W: 1, geos: [tuft(3, { cell: 6 }), tuft(3, { cell: 6, quads: 2, w: 1.25 })], near: 26, mid: 78, kind: 0 };
    T.weed = { H: 1, W: 0.6, geos: [tuft(5, { cell: 7, u0: 0.52, u1: 0.98, w: 0.62, quads: 3 })], near: 60, kind: 0 };
    this.stats = Object.fromEntries(Object.entries(T).map(([k, t]) => [k, t.geos.map((g) => g.userData.tris)]));
  }

  #impostors(bk, Baker) {
    const names = Object.keys(this.types).filter((k) => this.types[k].imp);
    const CW = 256;
    const CH = 512;
    const rt = Baker.target(CW * 8, CH * names.length, { aniso: 2 });
    const mat = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: IMP_VERT, fragmentShader: IMP_FRAG, side: THREE.DoubleSide,
      uniforms: { ...this.uTex, tNoise: { value: bk.noise }, uVM: { value: new THREE.Matrix3() } },
    });
    const r = bk.r;
    const scene = new THREE.Scene();
    const mesh = new THREE.Mesh(undefined, mat);
    mesh.frustumCulled = false;
    scene.add(mesh);
    r.autoClear = false;
    r.setRenderTarget(rt);
    r.setClearColor(0x0a0d06, 0);
    r.clear(true, true, false);
    rt.textures.forEach((t) => (t.generateMipmaps = false));
    rt.scissorTest = true;
    names.forEach((nm, row) => {
      const t = this.types[nm];
      t.row = row;
      mesh.geometry = t.geos[0];
      for (let k = 0; k < 8; k++) {
        const a = (k / 8) * TAU;
        const cam = new THREE.OrthographicCamera(-t.W / 2, t.W / 2, t.H, 0, 0.1, 100);
        cam.position.set(Math.cos(a) * 40, -0.3, Math.sin(a) * 40);
        cam.lookAt(0, -0.3, 0);
        cam.updateMatrixWorld();
        cam.updateProjectionMatrix();
        mat.uniforms.uVM.value.setFromMatrix4(cam.matrixWorldInverse);
        rt.viewport.set(k * CW, row * CH, CW, CH);
        rt.scissor.copy(rt.viewport);
        if (row === names.length - 1 && k === 7) rt.textures.forEach((x) => (x.generateMipmaps = true));
        r.setRenderTarget(rt);
        r.render(scene, cam);
      }
    });
    rt.scissorTest = false;
    rt.viewport.set(0, 0, rt.width, rt.height);
    r.setRenderTarget(null);
    this.imp = rt;
    this.impRows = names.length;
  }

  #mat(type, lod, L) {
    const t = this.types[type];
    const imp = lod === 2;
    return new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: VERT, fragmentShader: FRAG, side: THREE.DoubleSide,
      defines: imp ? { IMPOSTOR: 1 } : {},
      uniforms: worldUniforms({
        ...this.uTex,
        ...(imp ? { tAtA: { value: this.imp.textures[0] }, tAtB: { value: this.imp.textures[1] }, uSize: { value: new THREE.Vector2(t.W, t.H) }, uRow: { value: t.row }, uRows: { value: this.impRows } } : {}),
        uLod: { value: new THREE.Vector4(...L) }, uKindF: { value: t.kind },
      }),
    });
  }

  #scatterTrees() {
    const st = this.stage;
    const nC = Math.ceil(st.n / CHUNK);
    this.chunks = Array.from({ length: nC }, (_, i) => ({ i, inst: {}, solids: [], group: null }));
    const N = (this.N = new Noise(st.seed + 501));
    const f = {};
    this.trees = [];
    const step = 3.1;
    for (const ch of this.chunks) {
      const r = rng(st.seed * 7919 + ch.i * 131);
      for (let sd = 0; sd < 2; sd++) {
        const sg = sd ? 1 : -1;
        for (let a = 0; a < CHUNK; a += step) {
          for (let b = 0; b < 52; b += step) {
            const s = ch.i * CHUNK + a + r() * step;
            const j0 = r();
            const pk = r();
            const pv = r();
            if (s >= st.n - 1) continue;
            const i = Math.floor(s);
            const u = st.clear[sd][i] + 0.8 + b + j0 * step * 0.9;
            const d = sg * (st.half[i] + u);
            st.frame(s, f);
            const x = f.x + f.rx * d;
            const z = f.z + f.rz * d;
            const depth = b + j0 * step;
            const dens = 0.62 + 0.5 * N.n2(x * 0.045, z * 0.045);
            if (pk > dens * (depth < 4 ? 0.85 : 1)) continue;
            const loc = st.locate(x, z, 75);
            if (!loc || Math.abs(loc.s - s) > 14) continue;
            const biome = clamp(st.biome[i] + 0.55 * N.n2(x * 0.02 + 9, z * 0.02) - 0.25 * smooth(4, 20, depth), 0, 1);
            let type;
            if (pv < biome * (depth < 9 ? 0.8 : 0.45)) type = r() < 0.55 ? 'brA' : 'brB';
            else if (depth < 6) type = r() < 0.42 ? 'spA' : r() < 0.7 ? 'spB' : 'spY';
            else type = r() < 0.66 ? 'spC' : 'spA';
            const k = r.range(0.78, 1.22);
            this.trees.push({ c: ch.i, type, x, z, s, d, k, ky: k * r.range(0.9, 1.12), yaw: r() * TAU, depth, th: Math.atan2(f.z - z, f.x - x), v: r(), v2: r() });
          }
        }
      }
    }
  }

  // 由树木密度推算每处的天空开阔度
  #lightMap() {
    const st = this.stage;
    let x0 = 1e9;
    let x1 = -1e9;
    let z0 = 1e9;
    let z1 = -1e9;
    for (let i = 0; i < st.n; i += 8) {
      x0 = Math.min(x0, st.px[i]);
      x1 = Math.max(x1, st.px[i]);
      z0 = Math.min(z0, st.pz[i]);
      z1 = Math.max(z1, st.pz[i]);
    }
    const c = 3;
    x0 -= 130;
    z0 -= 130;
    const w = Math.ceil((x1 + 130 - x0) / c);
    const h = Math.ceil((z1 + 130 - z0) / c);
    let A = new Float32Array(w * h);
    for (const t of this.trees) {
      const wgt = t.type === 'spY' ? 0.25 : t.type[0] === 'b' ? 0.7 : 1;
      const i = Math.floor((t.x - x0) / c);
      const j = Math.floor((t.z - z0) / c);
      A[j * w + i] += wgt * t.k;
    }
    const box = (src, rad) => {
      const tmp = new Float32Array(w * h);
      const dst = new Float32Array(w * h);
      const inv = 1 / (2 * rad + 1);
      for (let j = 0; j < h; j++) {
        let s = 0;
        for (let i = -rad; i < w; i++) {
          if (i + rad < w) s += src[j * w + i + rad];
          if (i - rad - 1 >= 0) s -= src[j * w + i - rad - 1];
          if (i >= 0) tmp[j * w + i] = s * inv;
        }
      }
      for (let i = 0; i < w; i++) {
        let s = 0;
        for (let j = -rad; j < h; j++) {
          if (j + rad < h) s += tmp[(j + rad) * w + i];
          if (j - rad - 1 >= 0) s -= tmp[(j - rad - 1) * w + i];
          if (j >= 0) dst[j * w + i] = s * inv;
        }
      }
      return dst;
    };
    const near = box(box(A, 1), 1);
    const wide = box(box(A, 3), 3);
    const O = new Float32Array(w * h);
    // near/wide 为每格平均棵数，满林约 0.6
    for (let k = 0; k < O.length; k++) O[k] = Math.exp(-3.1 * near[k]) / (1 + 2.1 * wide[k]);
    this.light = { O, w, h, x0, z0, c };
    this.openAt = (x, z) => {
      const fx = (x - x0) / c - 0.5;
      const fz = (z - z0) / c - 0.5;
      const i = Math.floor(fx);
      const j = Math.floor(fz);
      if (i < 0 || j < 0 || i >= w - 1 || j >= h - 1) return 0.12;
      const u = fx - i;
      const v = fz - j;
      const k = j * w + i;
      return lerp(lerp(O[k], O[k + 1], u), lerp(O[k + w], O[k + w + 1], u), v);
    };
  }

  surfaceY(s, d, x, z) {
    return Math.abs(d) < 12.5 ? this.stage.crossHeight(s, d, x, z) : this.stage.farHeight(x, z);
  }

  #push(ch, type, x, y, z, yaw, sx, sy, edge, open, tr, tg, tb, th) {
    const a = (ch.inst[type] ||= []);
    a.push(x, y, z, yaw, sx, sy, edge, open, tr, tg, tb, th);
  }

  #scatterRest() {
    const st = this.stage;
    const N = this.N;
    const f = {};
    // 树
    for (const t of this.trees) {
      const ch = this.chunks[t.c];
      const y = this.surfaceY(t.s, t.d, t.x, t.z);
      const edge = 1 - smooth(1, 8, t.depth);
      const v = lerp(0.78, 1.22, t.v);
      let tint;
      if (t.type[0] === 'b') tint = t.v2 < 0.55 ? [0.95 * v, 1.02 * v, 0.85 * v] : t.v2 < 0.85 ? [1.25 * v, 1.12 * v, 0.72 * v] : [1.5 * v, 1.12 * v, 0.62 * v];
      else tint = [v * lerp(0.9, 1.16, t.v2), v, v * lerp(1.12, 0.86, t.v2)];
      this.#push(ch, t.type, t.x, y, t.z, t.yaw, t.k, t.ky, edge, this.openAt(t.x, t.z), ...tint, t.th);
      if (t.depth < 16) ch.solids.push({ x: t.x, z: t.z, r: t.type === 'spY' ? 0.07 : t.type[0] === 'b' ? 0.12 : 0.2 * t.k, soft: t.type === 'spY' });
    }
    const gq = this.q.grass;
    for (const ch of this.chunks) {
      const r = rng(st.seed * 104729 + ch.i * 977);
      const place = (s, sd, u, fn) => {
        if (s >= st.n - 1 || s < 0) return;
        const i = Math.floor(s);
        const d = (sd ? 1 : -1) * (st.half[i] + u);
        st.frame(s, f);
        const x = f.x + f.rx * d;
        const z = f.z + f.rz * d;
        if (u > 6 || Math.abs(st.kSmooth[i]) > 0.03) {
          const loc = st.locate(x, z, 40);
          if (!loc || Math.abs(loc.s - s) > 8) return;
        }
        fn(x, z, d, i, Math.atan2(f.z - z, f.x - x));
      };
      for (let sd = 0; sd < 2; sd++) {
        // 灌木与幼树：林缘一线
        for (let a = 0; a < CHUNK; a += 1.75) {
          for (let b = -1.1; b < 9; b += 1.75) {
            const s = ch.i * CHUNK + a + r() * 1.75;
            const uu = r() * 1.6;
            const p = r();
            const pt = r();
            const v = r.range(0.76, 1.2);
            const hue = r();
            const k = r.range(0.68, 1.3);
            const yaw = r() * TAU;
            if (s >= st.n - 1) continue;
            const i0 = Math.floor(s);
            const u = st.clear[sd][i0] + b + uu;
            if (u < 1.5) continue;
            place(s, sd, u, (x, z, d, i, th) => {
              const nz = N.n2(x * 0.075 + 40, z * 0.075);
              const near = 1 - smooth(1.5, 8, b);
              if (p > (0.3 + 0.55 * nz) * (0.25 + 0.75 * near) + 0.16 * near) return;
              const biome = clamp(st.biome[i] + 0.4 * nz);
              const type = b < 0.3 ? (pt < 0.72 ? 'shC' : 'shB') : pt < 0.4 ? 'shA' : pt < 0.8 ? 'shB' : pt < 0.8 + 0.2 * (1 - biome) ? 'spY' : 'shA';
              const o = this.openAt(x, z);
              let tint = hue < 0.5 ? [0.92, 1.03, 0.86] : hue < 0.8 ? [1.2, 1.12, 0.74] : hue < 0.93 ? [1.45, 1.18, 0.62] : [1.5, 0.86, 0.6];
              if (type === 'spY') tint = [1.05, 1, 0.9];
              const kk = type === 'spY' ? k * 0.55 : k;
              const y = this.surfaceY(s, d, x, z) - 0.06;
              this.#push(ch, type, x, y, z, yaw, kk, kk * v, 1 - smooth(1, 6, b), o, tint[0] * v, tint[1] * v, tint[2] * v, th);
            });
          }
        }
        // 蕨
        for (let a = 0; a < CHUNK; a += 1.25) {
          for (let b = 1.2; b < 15; b += 1.25) {
            const s = ch.i * CHUNK + a + r() * 1.25;
            const u = b + r() * 1.2;
            const p = r();
            const k = r.range(0.6, 1.25);
            const v = r.range(0.75, 1.2);
            const hue = r();
            const yaw = r() * TAU;
            place(s, sd, u, (x, z, d, i, th) => {
              const nz = N.n2(x * 0.11 + 70, z * 0.11);
              const past = u - st.clear[sd][i];
              if (p > (nz * 1.3 - 0.02) * smooth(-2.4, 0.5, past) * gq) return;
              const tint = hue < 0.6 ? [0.95, 1.05, 0.85] : [1.35, 1.05, 0.7];
              this.#push(ch, 'fern', x, this.surfaceY(s, d, x, z), z, yaw, k, k * 0.95, 0.6 * (1 - smooth(1, 7, past)), this.openAt(x, z), tint[0] * v, tint[1] * v, tint[2] * v, th);
            });
          }
        }
        // 草与杂草：从路肩外沿到林缘
        const gs = 0.44 / Math.sqrt(gq);
        for (let a = 0; a < CHUNK; a += gs) {
          for (let b = 0.32; b < 8.2; b += gs * (1 + b * 0.09)) {
            const s = ch.i * CHUNK + a + r() * gs;
            const u = b + r() * gs;
            const p = r();
            const p2 = r();
            const k = r.range(0.62, 1.2);
            const v = r.range(0.78, 1.18);
            const yaw = r() * TAU;
            place(s, sd, u, (x, z, d, i, th) => {
              const past = u - st.clear[sd][i];
              const n1 = N.n2(x * 0.3, z * 0.3);
              const n2 = N.n2(x * 0.06 + 20, z * 0.06);
              const start = smooth(0.35 + st.verge[sd][i] * 0.55, 1.7 + st.verge[sd][i] * 0.5, u + n1 * 0.7);
              if (p > start * (0.95 + 0.4 * n1) * (1 - 0.8 * smooth(1.5, 7, past))) return;
              const dry = clamp(0.5 + 0.9 * n2 + 0.3 * n1);
              const type = p2 < 0.045 ? 'weed' : p2 < 0.045 + dry * 0.8 ? 'grB' : 'grA';
              const h = (type === 'weed' ? 0.5 : lerp(0.24, 0.8, smooth(0.4, 3.0, u)) * lerp(0.75, 1.25, 0.5 + n1)) * k;
              const w = (type === 'weed' ? 0.55 : lerp(0.48, 0.82, smooth(0.4, 3, u))) * k;
              this.#push(ch, type, x, this.surfaceY(s, d, x, z) - 0.02, z, yaw, w, h, 0.25, this.openAt(x, z), v * lerp(0.95, 1.12, dry), v, v * 0.92, th);
            });
          }
        }
      }
    }
    let total = 0;
    for (const ch of this.chunks) {
      for (const k in ch.inst) {
        ch.inst[k] = Float32Array.from(ch.inst[k]);
        total += ch.inst[k].length / 12;
      }
    }
    this.total = total;
    this.trees = null;
  }

  // 每个类型 × 细节级别一个动态批次；probe 为反射探针用的简化版
  #buckets() {
    this.probe = new THREE.Group();
    this.bk = {};
    const caps = { grass: [2600, 15000], tree: [260, 900, 5200], shrub: [320, 2600], other: [5200] };
    for (const type in this.types) {
      const t = this.types[type];
      const cap = type.startsWith('gr') ? caps.grass : t.imp ? caps.tree : type.startsWith('sh') ? caps.shrub : caps.other;
      const lods = t.geos.length + (t.imp ? 1 : 0);
      const ranges = [[0, 0, t.near - 6, t.near], [t.near - 6, t.near, t.mid - 10, t.mid], [t.mid - 10, t.mid, 460, 500]];
      t.lod = [];
      for (let l = 0; l < lods; l++) {
        const b = this.#bucket(type, l, cap[l], ranges[l]);
        b.mesh.renderOrder = l * 20 + (type.startsWith('gr') ? 10 : t.imp ? 2 : 5);
        t.lod.push(b);
        this.group.add(b.mesh);
      }
      if (t.imp || type.startsWith('sh')) {
        t.plod = [this.#bucket(type, 1, 1400, t.imp ? [0, 0, 44, 50] : [0, 0, 140, 150])];
        if (t.imp) t.plod.push(this.#bucket(type, 2, 4200, [44, 50, 330, 350]));
        t.plod.forEach((b) => this.probe.add(b.mesh));
      }
    }
  }

  #bucket(type, l, cap, lod) {
    const t = this.types[type];
    const arr = new Float32Array(cap * 12);
    const buf = new THREE.InstancedInterleavedBuffer(arr, 12);
    buf.setUsage(THREE.DynamicDrawUsage);
    const src = l === 2 ? impostorQuad() : t.geos[l];
    const geo = new THREE.InstancedBufferGeometry();
    geo.index = src.index;
    for (const k of ['position', 'normal', 'uv', 'aMis']) if (src.attributes[k]) geo.setAttribute(k, src.attributes[k]);
    geo.setAttribute('iA', new THREE.InterleavedBufferAttribute(buf, 4, 0));
    geo.setAttribute('iB', new THREE.InterleavedBufferAttribute(buf, 4, 4));
    geo.setAttribute('iC', new THREE.InterleavedBufferAttribute(buf, 4, 8));
    const mesh = new THREE.Mesh(geo, this.#mat(type, l, lod));
    mesh.frustumCulled = false;
    mesh.matrixAutoUpdate = false;
    return { arr, buf, geo, mesh, cap, n: 0, r0: lod[0], r1: lod[3] };
  }

  // view: {x,z,fx,fz,tan}（水平朝向与半视场正切）
  #fill(key, c0, c1, view, stepS) {
    const { x: cx, z: cz, fx, fz, tan } = view;
    const sec = Math.sqrt(1 + tan * tan);
    for (const type in this.types) for (const b of this.types[type][key] || []) b.n = 0;
    for (let c = c0; c <= c1; c++) {
      const ch = this.chunks[c];
      if (!ch) continue;
      for (const type in ch.inst) {
        const t = this.types[type];
        const L = t[key];
        if (!L) continue;
        const a = ch.inst[type];
        const max = L[L.length - 1].r1;
        const max2 = max * max;
        const W = t.W * 0.75;
        for (let k = 0; k < a.length; k += 12) {
          const dx = a[k] - cx;
          const dz = a[k + 2] - cz;
          const d2 = dx * dx + dz * dz;
          if (d2 > max2) continue;
          const f = dx * fx + dz * fz;
          if (f < -W) continue;
          const l = Math.abs(dx * fz - dz * fx);
          if (l > f * tan + W * sec) continue;
          const d = Math.sqrt(d2);
          for (let q = 0; q < L.length; q++) {
            const b = L[q];
            if (d < b.r0 - 0.5 || d > b.r1 + 0.5 || b.n >= b.cap) continue;
            const o = b.n++ * 12;
            const A = b.arr;
            for (let j = 0; j < 12; j++) A[o + j] = a[k + j];
          }
        }
      }
    }
    for (const type in this.types) {
      for (const b of this.types[type][key] || []) {
        b.geo.instanceCount = b.n;
        b.mesh.visible = b.n > 0;
        if (!b.n) continue;
        b.buf.clearUpdateRanges();
        b.buf.addUpdateRange(0, b.n * 12);
        b.buf.needsUpdate = true;
      }
    }
  }

  update(s, view, probeView) {
    if (!this.bk) this.#buckets();
    const c = Math.floor(s / CHUNK);
    this.#fill('lod', c - 2, c + 14, view);
    this.#fill('plod', c - 3, c + 10, probeView);
  }
}

let _q;
function impostorQuad() {
  if (_q) return _q;
  _q = new THREE.PlaneGeometry(1, 1);
  _q.translate(0.5, 0.5, 0);
  return _q;
}
