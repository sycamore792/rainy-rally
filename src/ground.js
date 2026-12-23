// 地面：沿赛道的高精度条带 + 林中粗网格，共用一套分层材质
import * as THREE from 'three';
import { clamp, lerp, smooth } from './util.js';
import { COMMON, worldUniforms } from './glsl.js';

export const CHUNK = 32;
const ROAD = [-1, -0.8, -0.55, -0.28, 0, 0.28, 0.55, 0.8, 1];
const OUT = [0.1, 0.32, 0.66, 1.08, 1.56, 2.1, 2.7, 3.4, 4.3, 5.4, 6.8, 8.6, 10.6, 12.3];
const COLS = ROAD.length + OUT.length * 2;

const VERT = /* glsl */ `
in vec4 aR; in vec4 aX; in vec3 aD;
out vec3 vP; out vec3 vN; out vec4 vR; out vec4 vX; out vec3 vD;
void main(){
  vP = position; vN = normal; vR = aR; vX = aX; vD = aD;
  gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0);
}`;

const FRAG = /* glsl */ `
precision highp float;
layout(location=0) out vec4 o0; layout(location=1) out vec4 o1;
in vec3 vP; in vec3 vN; in vec4 vR; in vec4 vX; in vec3 vD;
uniform sampler2D tNoise, tAsA, tAsB, tGrA, tGrB, tLiA, tLiB, tTuA, tTuB;
${COMMON}
struct L { vec3 c; float h; vec3 n; float ao; float r; };
L layer(sampler2D A, sampler2D B, vec2 p, float tile, float mixN){
  // 两个尺度交错采样，打散重复
  vec2 u = p / tile;
  mat2 R = mat2(0.788, -0.616, 0.616, 0.788);
  vec2 u2 = (R * p) / (tile * 1.73) + 0.37;
  vec4 a = texture(A, u), b = texture(B, u), a2 = texture(A, u2), b2 = texture(B, u2);
  float k = smoothstep(0.35, 0.65, mixN + (a2.a - a.a) * 0.6);
  L l; l.c = mix(a.rgb, a2.rgb, k); l.h = mix(a.a, a2.a, k);
  vec2 n1 = b.xy * 2.0 - 1.0, n2 = (b2.xy * 2.0 - 1.0) * R;
  l.n = vec3(mix(n1, n2, k), 0.0); l.ao = mix(b.z, b2.z, k); l.r = mix(b.w, b2.w, k);
  return l;
}
vec3 h32(vec2 p){ vec3 p3 = fract(p.xyx * vec3(.1031,.1030,.0973)); p3 += dot(p3, p3.yxz + 33.33); return fract((p3.xxy + p3.yzz) * p3.zyx); }
vec2 ripples(vec2 p){
  vec2 acc = vec2(0.0);
  for (int k = 0; k < 3; k++) {
    vec2 q = p * (5.0 + 2.3 * float(k)) + float(k) * 3.71 + 0.5;
    vec2 i = floor(q), f = fract(q) - 0.5;
    vec3 h = h32(i + float(k) * 17.0);
    float t = fract(uTime * (0.9 + 0.5 * h.x) + h.z);
    vec2 v = f - (h.xy - 0.5) * 0.55; float d = length(v), r = t * 0.5;
    acc += v / (d + 1e-3) * sin((d - r) * 44.0) * smoothstep(0.09, 0.0, abs(d - r)) * (1.0 - t);
  }
  return acc;
}
void main(){
  float s = vR.x, d = vR.y, halfW = vR.z, grav = vR.w;
  float open = vX.x, mud = vX.y, curv = vX.z, tree = vX.w;
  float u = abs(d) - halfW;
  vec2 xz = vP.xz;
  float dist = distance(vP, uCam);
  vec3 Ng = normalize(vN);
  vec2 rs = vec2(s, d);
  vec4 n1 = texture(tNoise, rs * vec2(0.0065, 0.016));
  vec4 n2 = texture(tNoise, rs * vec2(0.028, 0.055) + 0.21);
  vec4 n3 = texture(tNoise, xz * 0.16);
  vec4 n4 = texture(tNoise, xz * 0.61 + 0.4);

  // 行车线与车辙
  float line = -clamp(curv * 26.0, -0.85, 0.85) + (n1.g - 0.5) * 0.7;
  float rut = abs(abs(d - line) - 0.76);
  float track = exp(-rut * rut / 0.05) * smoothstep(0.3, -0.5, u);
  float trackW = exp(-rut * rut / 0.16) * smoothstep(0.3, -0.5, u);
  float inside = sat(d * sign(curv) / max(halfW, 1.0)) * smoothstep(0.006, 0.026, abs(curv));

  L gr = layer(tGrA, tGrB, xz, 2.4, n3.r);
  L tu = layer(tTuA, tTuB, xz, 2.0, n3.g);
  L li = layer(tLiA, tLiB, xz, 2.4, n4.r);

  vec3 col; vec3 dn; float rough, ao, water = 0.0;

  // ---- 柏油 ----
  float eN = (n2.r - 0.5) * 0.8 + (n4.g - 0.5) * 0.34;
  float eA = u + eN + 0.05;
  float gravelN = smoothstep(0.42, 0.58, grav + (n2.g - 0.5) * 0.7 * step(0.02, grav) * step(grav, 0.98));
  float asph = (1.0 - smoothstep(-0.03, 0.05, eA + (gr.h - 0.5) * 0.16)) * (1.0 - gravelN);
  // ---- 泥与碎石 ----
  float mm = mud * 0.62 + 0.66 * smoothstep(-1.25, 0.15, eA) + 0.55 * inside + (n2.g - 0.5) * 1.25 + (n1.r - 0.5) * 0.7 - 0.38 * trackW;
  float mudCov = smoothstep(0.62, 0.86, mm + (gr.h - 0.45) * 0.45);
  float film = smoothstep(0.15, 0.8, mm);
  // 弯心内侧车轮带上路的黄泥：沿出弯路线拖成两道，越远越淡越碎
  float drag = 0.0;
  if (vD.x > 0.01) {
    float e = d - vD.y, w = e + vD.z * 1.52;
    float s1 = texture(tNoise, vec2(s * 0.034, e * 0.62 + 0.13)).g, s2 = texture(tNoise, vec2(s * 0.13, e * 2.3 + 0.4)).r;
    float lane = exp(-e * e / 0.2) + 0.7 * exp(-w * w / 0.14) + 0.85 * smoothstep(-0.2, 0.7, e * vD.z);
    drag = vD.x * lane * smoothstep(0.30, 0.66, s1 * 0.62 + s2 * 0.42 + 0.2 * vD.x) * smoothstep(0.55, 0.1, u);
    drag *= 1.0 - smoothstep(0.02, 0.98, grav);
    mudCov = max(mudCov, smoothstep(0.42, 0.78, drag + (gr.h - 0.5) * 0.62));
    film = max(film, smoothstep(0.02, 0.75, drag));
  }
  // ---- 积水 ----
  float pN = texture(tNoise, rs * vec2(0.011, 0.05) + 0.37).r;
  float pud = smoothstep(0.565, 0.66, pN + track * 0.075 + 0.05 * smoothstep(-0.9, -0.1, u) * smoothstep(0.6, 0.0, u) + 0.03 * grav + 0.02 * inside);
  pud *= smoothstep(0.35, -0.15, u) * uWet;

  // 柏油本体
  L as = layer(tAsA, tAsB, xz, 1.5, n3.b);
  float crackN = texture(tNoise, rs * vec2(0.055, 0.085) + (n4.rg - 0.5) * 0.02).b;
  float crack = (1.0 - smoothstep(0.02, 0.075, crackN)) * smoothstep(0.52, 0.66, n1.r + 0.12 * smoothstep(-1.2, 0.0, u));
  float patchM = smoothstep(0.60, 0.64, texture(tNoise, vec2(floor(s / 9.0) * 0.137, floor(d / 1.5 + 0.5) * 0.31)).r + (n4.r - 0.5) * 0.05);
  vec2 pq = abs(fract(vec2(s / 9.0, d / 1.5 + 0.5)) - 0.5);
  patchM *= smoothstep(0.5, 0.485, pq.x + (n4.g - 0.5) * 0.02) * smoothstep(0.5, 0.45, pq.y + (n4.r - 0.5) * 0.06);
  // 顺着行车方向的深浅条带：磨亮的轮迹与发黑的湿面交替
  float bandN = texture(tNoise, vec2(s * 0.0115, d * 0.21 + 0.6)).g;
  vec3 cA = as.c * 1.26 * mix(0.8, 1.25, n2.b * 0.5 + n3.r * 0.5) * mix(0.76, 1.2, smoothstep(0.36, 0.62, bandN));
  cA *= mix(1.0, 0.66, patchM * 0.75);
  cA *= mix(1.0, 0.78, trackW);
  cA = mix(cA, vec3(0.012), crack * 0.85);
  vec3 mudC = gr.c * mix(0.78, 1.28, n3.r) * mix(vec3(1.0), vec3(0.93, 0.98, 1.06), n1.g);
  // 新鲜的泥偏黄、偏亮
  mudC = mix(mudC, mudC * vec3(1.5, 1.32, 1.0) + vec3(0.036, 0.030, 0.016), sat(drag * 1.3) * 0.85);
  cA = mix(cA, mudC * 0.72, film * 0.42);
  vec3 cM = mudC;
  float wetK = uWet;
  vec3 cRoad = mix(cA * mix(1.0, 0.6, wetK), cM * mix(1.0, 0.72, wetK), mudCov);
  vec3 nRoad = mix(as.n * 0.55 * (1.0 - 0.25 * patchM), gr.n * 0.8, mudCov);
  float rRoad = mix(mix(0.74, 0.36 - 0.10 * trackW, wetK), mix(0.85, 0.43 - 0.10 * trackW, wetK), mudCov);
  float aoRoad = mix(as.ao, gr.ao, mudCov);
  // 砂石路段：压实的车辙更亮更平
  vec3 cG = mudC * mix(1.0, 0.70, wetK) * mix(1.0, 1.12, trackW) * mix(1.12, 0.86, smoothstep(0.35, 0.65, n2.r));
  // 路肩
  vec3 cV = mudC * mix(1.0, 0.66, wetK) * mix(0.9, 0.72, smoothstep(0.0, 1.2, u));

  // ---- 草与林地 ----
  float vw = 0.55 + 0.75 * n2.r;
  float grassStart = smoothstep(-0.18, 0.55, u - vw * (0.35 + 0.8 * n4.g) + (tu.h - 0.5) * 0.7 - 0.35 * inside);
  float mid = exp(-pow((d - line) / 0.42, 2.0)) * grav * smoothstep(0.45, 0.7, n2.g + n4.r * 0.25);
  float litterK = smoothstep(-1.0, 2.2, u - tree + (n3.r - 0.5) * 5.0) * smoothstep(0.38, 0.55, n3.g + 0.35 * smoothstep(0.0, 6.0, u - tree));
  vec3 cT = tu.c * mix(vec3(0.78, 0.86, 0.72), vec3(1.16, 1.05, 0.88), smoothstep(0.3, 0.7, n1.b * 0.3 + n3.r * 0.7));
  vec3 cL = li.c * 0.92;
  vec3 soft = mix(cT, cL, litterK) * mix(1.0, 0.74, wetK);
  vec3 nSoft = mix(tu.n, li.n, litterK) * 0.9;
  float aoSoft = mix(tu.ao, li.ao, litterK);

  vec3 cBase = mix(cV, cG, smoothstep(0.35, -0.1, u) * gravelN);
  vec3 nBase = gr.n * 0.95; float rBase = mix(0.88, 0.5 - 0.14 * trackW, wetK), aoBase = gr.ao;
  col = mix(cBase, cRoad, asph); dn = mix(nBase, nRoad, asph); rough = mix(rBase, rRoad, asph); ao = mix(aoBase, aoRoad, asph);
  float gk = max(grassStart, mid * 0.85) * (1.0 - asph);
  col = mix(col, soft, gk); dn = mix(dn, nSoft, gk); rough = mix(rough, 0.82, gk); ao = mix(ao, aoSoft, gk);
  pud *= 1.0 - gk;

  // 零星落叶贴在路面
  vec4 lf = texture(tLiA, xz / 1.9 + 0.13);
  float leafy = smoothstep(0.62, 0.72, lf.a) * smoothstep(0.42, 0.75, n2.a * 0.25 + n3.g * 0.65 + 0.4 * smoothstep(-1.6, 0.1, u) - trackW * 0.35) * (1.0 - gk) * step(0.075, lf.r);
  col = mix(col, lf.rgb * 0.85, leafy);

  // 水面
  vec2 rip = dist < 24.0 ? ripples(xz) * uRain * smoothstep(24.0, 5.0, dist) : vec2(0.0);
  float damp = sat(pud * 1.4);
  col *= mix(1.0, 0.55, damp);
  rough = mix(rough, 0.055, pud * (1.0 - leafy * 0.7));
  dn *= 1.0 - 0.94 * pud;
  dn.xy += rip * (0.012 + 0.04 * pud) * smoothstep(0.6, 0.2, rough);
  // 路面大尺度起伏让倒影微微拉扯
  vec2 wav = vec2(texture(tNoise, xz * 0.19 + 0.11).g, texture(tNoise, xz * 0.19 + 0.57).g) - 0.5;
  dn.xy += wav * 0.05 * (1.0 - pud) * (1.0 - gk);

  float df = 1.0 / (1.0 + dist * 0.035);
  vec3 N = normalize(Ng + vec3(dn.x, 0.0, dn.y) * mix(0.35, 1.0, df));
  rough = clamp(rough + (1.0 - df) * 0.03, 0.045, 1.0);

  float oo = open * mix(1.0, ao, 0.8);
  vec3 E = irradiance(N, oo);
  vec3 lit = col * E;
  float refl = (1.0 - gk) * uWet;
  o0 = vec4(lit, refl * mix(0.75, 1.0, pud) * mix(0.55, 1.0, ao));
  o1 = vec4(octE(N), rough, open);
}`;

export function groundMaterial(tex) {
  const u = (rt) => [{ value: rt.textures[0] }, { value: rt.textures[1] }];
  const [tAsA, tAsB] = u(tex.asphalt);
  const [tGrA, tGrB] = u(tex.gravel);
  const [tLiA, tLiB] = u(tex.litter);
  const [tTuA, tTuB] = u(tex.grass);
  return new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3, vertexShader: VERT, fragmentShader: FRAG,
    uniforms: worldUniforms({ tAsA, tAsB, tGrA, tGrB, tLiA, tLiB, tTuA, tTuB }),
  });
}

// ---- 条带 ------------------------------------------------------------------
export class Ribbon {
  constructor(stage) {
    this.stage = stage;
    const n = stage.n;
    const D = (this.D = new Float32Array(n * COLS));
    const P = (this.P = new Float32Array(n * COLS * 3));
    const f = {};
    for (let i = 0; i < n; i++) {
      stage.frame(Math.min(i, n - 1.001), f);
      if (i < n) {
        f.x = stage.px[i];
        f.z = stage.pz[i];
        const a = stage.th[i];
        f.rx = -Math.sin(a);
        f.rz = Math.cos(a);
      }
      const half = stage.half[i];
      const sc = [0, 1].map((sd) => (stage.reach(i, sd) - half) / 12.25);
      for (let c = 0; c < COLS; c++) {
        let d;
        let skirt = 0;
        if (c < OUT.length) {
          const u = OUT[OUT.length - 1 - c];
          d = -(half + u * lerp(1, sc[0], smooth(0.5, 4, u)));
          if (c === 0) skirt = 0.3;
        } else if (c < OUT.length + ROAD.length) d = ROAD[c - OUT.length] * half;
        else {
          const u = OUT[c - OUT.length - ROAD.length];
          d = half + u * lerp(1, sc[1], smooth(0.5, 4, u));
          if (c === COLS - 1) skirt = 0.3;
        }
        const x = f.x + f.rx * d;
        const z = f.z + f.rz * d;
        const k = i * COLS + c;
        D[k] = d;
        P[k * 3] = x;
        P[k * 3 + 1] = stage.crossHeight(Math.min(i, n - 1.001), d, x, z) - skirt;
        P[k * 3 + 2] = z;
      }
    }
    const idx = [];
    for (let r = 0; r < CHUNK; r++) {
      for (let c = 0; c < COLS - 1; c++) {
        const a = r * COLS + c;
        const b = a + COLS;
        idx.push(a, a + 1, b, a + 1, b + 1, b);
      }
    }
    this.index = new THREE.BufferAttribute(new Uint16Array(idx), 1);
    this.#mudTracks();
  }

  // 每个弯的带泥强度、泥痕中线与内侧方向。弯越急带得越多；只影响外观
  #mudTracks() {
    const st = this.stage;
    const T = (this.T = new Float32Array(st.n * 3));
    for (const q of st.notes) {
      if (q.kind !== 'turn') continue;
      const k = [0, 1.05, 1.1, 1, 0.74, 0.42, 0.16][q.g] * (0.78 + 0.44 * Math.abs(Math.sin(q.apex * 12.9898)));
      const L = q.g <= 3 ? 24 : 18;
      for (let i = Math.max(0, Math.floor(q.apex - 16)); i < Math.min(st.n, q.apex + 80); i++) {
        const x = i - q.apex;
        const a = k * smooth(-13, 1, x) * Math.exp(-Math.max(0, x - 5) / L);
        if (a <= T[i * 3]) continue;
        T.set([a, q.dir * (st.half[i] - 0.5 - 2.7 * smooth(-2, 46, x)), q.dir], i * 3);
      }
    }
  }

  chunk(ci, openAt) {
    const st = this.stage;
    const n = st.n;
    const cnt = (CHUNK + 1) * COLS;
    const pos = new Float32Array(cnt * 3);
    const nor = new Float32Array(cnt * 3);
    const aR = new Float32Array(cnt * 4);
    const aX = new Float32Array(cnt * 4);
    const aD = new Float32Array(cnt * 3);
    const P = this.P;
    for (let r = 0; r <= CHUNK; r++) {
      const i = Math.min(ci * CHUNK + r, n - 1);
      const i0 = Math.max(i - 1, 0);
      const i1 = Math.min(i + 1, n - 1);
      for (let c = 0; c < COLS; c++) {
        const k = i * COLS + c;
        const v = r * COLS + c;
        const c0 = Math.max(c - 1, 0);
        const c1 = Math.min(c + 1, COLS - 1);
        const a = (i0 * COLS + c) * 3;
        const b = (i1 * COLS + c) * 3;
        const e = (i * COLS + c0) * 3;
        const g = (i * COLS + c1) * 3;
        const sx = P[b] - P[a];
        const sy = P[b + 1] - P[a + 1];
        const sz = P[b + 2] - P[a + 2];
        const lx = P[g] - P[e];
        const ly = P[g + 1] - P[e + 1];
        const lz = P[g + 2] - P[e + 2];
        let nx = ly * sz - lz * sy;
        let ny = lz * sx - lx * sz;
        let nz = lx * sy - ly * sx;
        if (ny < 0) {
          nx = -nx;
          ny = -ny;
          nz = -nz;
        }
        const L = Math.hypot(nx, ny, nz) || 1;
        pos.set([P[k * 3], P[k * 3 + 1], P[k * 3 + 2]], v * 3);
        nor.set([nx / L, ny / L, nz / L], v * 3);
        const d = this.D[k];
        aR.set([i, d, st.half[i], st.gravel[i]], v * 4);
        aX.set([openAt(P[k * 3], P[k * 3 + 2]), st.mud[i], st.kSmooth[i], st.clear[d < 0 ? 0 : 1][i]], v * 4);
        aD.set(this.T.subarray(i * 3, i * 3 + 3), v * 3);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
    geo.setAttribute('aR', new THREE.BufferAttribute(aR, 4));
    geo.setAttribute('aX', new THREE.BufferAttribute(aX, 4));
    geo.setAttribute('aD', new THREE.BufferAttribute(aD, 3));
    geo.setIndex(this.index);
    geo.computeBoundingSphere();
    return geo;
  }
}

// ---- 林中粗网格 --------------------------------------------------------------
export const FAR_CELL = 4;
export const FAR_CHUNK = 64;

export function buildFarTerrain(stage, openAt) {
  const chunks = [];
  const seen = new Set();
  const res = FAR_CHUNK / FAR_CELL;
  const reach = 104;
  for (let i = 0; i < stage.n; i += 16) {
    const cx = Math.floor(stage.px[i] / FAR_CHUNK);
    const cz = Math.floor(stage.pz[i] / FAR_CHUNK);
    for (let a = -2; a <= 2; a++) for (let b = -2; b <= 2; b++) seen.add(`${cx + a},${cz + b}`);
  }
  const idx = [];
  for (let r = 0; r < res; r++) {
    for (let c = 0; c < res; c++) {
      const a = r * (res + 1) + c;
      const b = a + res + 1;
      idx.push(a, b, a + 1, a + 1, b, b + 1);
    }
  }
  const index = new THREE.BufferAttribute(new Uint16Array(idx), 1);
  const W = res + 3; // 多算一圈供法线使用
  const H = new Float32Array(W * W);
  const U = new Float32Array(W * W);
  const I = new Int32Array(W * W);
  const SD = new Float32Array(W * W);
  const cand = [];
  for (const key of seen) {
    const [gx, gz] = key.split(',').map(Number);
    const x0 = gx * FAR_CHUNK;
    const z0 = gz * FAR_CHUNK;
    stage.near(x0 + FAR_CHUNK / 2, z0 + FAR_CHUNK / 2, reach + FAR_CHUNK * 0.72, cand);
    if (!cand.length) continue;
    let any = false;
    for (let r = 0; r < W; r++) {
      for (let c = 0; c < W; c++) {
        const x = x0 + (c - 1) * FAR_CELL;
        const z = z0 + (r - 1) * FAR_CELL;
        const h = stage.farHeightFrom(cand, x, z);
        const k = r * W + c;
        H[k] = h;
        U[k] = stage._farU;
        I[k] = stage._farI;
        SD[k] = stage._farD;
        if (stage._farU < reach) any = true;
      }
    }
    if (!any) continue;
    const cnt = (res + 1) * (res + 1);
    const pos = new Float32Array(cnt * 3);
    const nor = new Float32Array(cnt * 3);
    const aR = new Float32Array(cnt * 4);
    const aX = new Float32Array(cnt * 4);
    let smin = 1e9;
    let smax = -1e9;
    for (let r = 0; r <= res; r++) {
      for (let c = 0; c <= res; c++) {
        const k = (r + 1) * W + c + 1;
        const v = r * (res + 1) + c;
        const x = x0 + c * FAR_CELL;
        const z = z0 + r * FAR_CELL;
        const i = I[k];
        const sd = SD[k] < 0 ? 0 : 1;
        const ad = Math.abs(SD[k]);
        const cover = stage.reach(i, sd);
        const sink = 1 - smooth(cover - 4.6, cover - 1.2, ad);
        pos.set([x, H[k] - 0.04 - 1.7 * sink, z], v * 3);
        const nx = H[k - 1] - H[k + 1];
        const nz = H[k - W] - H[k + W];
        const L = Math.hypot(nx, 2 * FAR_CELL, nz);
        nor.set([nx / L, (2 * FAR_CELL) / L, nz / L], v * 3);
        aR.set([i, SD[k], stage.half[i], stage.gravel[i]], v * 4);
        aX.set([openAt(x, z), stage.mud[i], 0, stage.clear[sd][i]], v * 4);
        smin = Math.min(smin, i);
        smax = Math.max(smax, i);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
    geo.setAttribute('aR', new THREE.BufferAttribute(aR, 4));
    geo.setAttribute('aX', new THREE.BufferAttribute(aX, 4));
    geo.setIndex(index);
    geo.computeBoundingSphere();
    chunks.push({ geo, smin, smax });
  }
  return chunks;
}
