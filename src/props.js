// 赛道设施：标桩、隔离带、护栏、原木堆、岩石、起终点拱门、观众
import * as THREE from 'three';
import { clamp, lerp, smooth, rng, Noise, TAU } from './util.js';
import { COMMON, worldUniforms } from './glsl.js';
import { sdfMesh, smin, capsule, ellipsoid, sphere } from './sdf.js';
import { stoneGeo } from './bake.js';
import { t as tr, onLang } from './i18n.js';

const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);

const VERT = /* glsl */ `
in vec3 color; in vec4 aProp;
#ifdef INST
in vec4 iA; in vec4 iB; in vec4 iC;
#endif
uniform float uTime, uWind; uniform vec3 uCam;
out vec3 vP; out vec3 vN; out vec3 vC; out vec4 vQ; out vec2 vUv; out vec3 vO;
void main(){
  vec3 p = position, n = normal; vC = color; vQ = aProp; vO = position; vUv = uv;
#ifdef INST
  // iA: 位置+朝向；iB: 倒伏方向/角度/缩放/开阔度；iC: 染色
  p *= iB.z;
  if (iB.y > 0.001) { vec3 ax = vec3(cos(iB.x), 0.0, sin(iB.x)); float c = cos(iB.y), s = sin(iB.y); p = p * c + cross(ax, p) * s + ax * dot(ax, p) * (1.0 - c); n = n * c + cross(ax, n) * s + ax * dot(ax, n) * (1.0 - c); }
  float c = cos(iA.w), s = sin(iA.w);
  p = vec3(c * p.x + s * p.z, p.y, -s * p.x + c * p.z) + iA.xyz; n = vec3(c * n.x + s * n.z, n.y, -s * n.x + c * n.z);
  vQ.y = iB.w; if (aProp.w > 4.5 && aProp.w < 5.5) vC = color * iC.rgb;
#endif
  if (aProp.w > 5.5 && aProp.w < 6.5) p += (normal * sin(uTime * 7.0 + p.x * 2.1 + p.z * 1.7) * 0.045 + vec3(0., sin(uTime * 5.3 + p.x * 1.3) * 0.02, 0.)) * uWind * uv.x;
  vP = p; vN = n; gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
}`;

// aProp: 粗糙度, 天空开阔度, 镜面强度, 类型（0 素面 1 木材断面 2 树皮 3 横幅 4 岩石 5 可染色布料 6 塑料带）
const FRAG = /* glsl */ `
precision highp float;
layout(location=0) out vec4 o0; layout(location=1) out vec4 o1;
in vec3 vP; in vec3 vN; in vec3 vC; in vec4 vQ; in vec2 vUv; in vec3 vO;
uniform sampler2D tNoise, tBan, tBkA, tBkB, tLiA; ${COMMON}
void main(){
  vec3 N = normalize(vN), Vw = normalize(uCam - vP); if (dot(N, Vw) < 0.0) N = -N;
  int k = int(vQ.w + 0.5); vec3 c = vC; float rough = vQ.x, open = vQ.y, ao = 1.0;
  vec4 nz = texture(tNoise, vP.xz * 0.9 + vP.y * 0.37), nf = texture(tNoise, vP.xz * 4.1 + vP.y * 3.3);
  if (k == 1) { float r = length(vUv - 0.5) * 2.0; float ring = texture(tNoise, vec2(r * 1.3 + vC.r * 7.0, atan(vUv.y - .5, vUv.x - .5) * 0.02)).a;
    c = mix(vec3(0.30, 0.19, 0.095), vec3(0.17, 0.095, 0.045), smoothstep(0.35, 0.65, ring)) * mix(1.0, 0.6, smoothstep(0.3, 0.0, r)); c = mix(c, vec3(0.05, 0.035, 0.026), smoothstep(0.9, 0.97, r)); }
  else if (k == 2) { vec4 a = texture(tBkA, vUv), b = texture(tBkB, vUv); vec3 T = normalize(cross(N, vec3(0.31, 0.2, 0.9))), B = cross(N, T); vec2 q = b.xy * 2. - 1.; N = normalize(N + (T * q.x + B * q.y) * 0.8); c = a.rgb * 1.1; ao = b.z;
    float m = smoothstep(0.1, 0.9, N.y) * smoothstep(0.4, 0.65, nz.r); c = mix(c, vec3(0.05, 0.068, 0.02) * (0.5 + nf.a), m * 0.8); }
  else if (k == 3) { vec4 b = texture(tBan, vUv); c = b.rgb * vC; c *= 0.85 + 0.3 * nz.r; }
  else if (k == 4) { float m = smoothstep(0.35, 0.8, N.y * 0.75 + (nz.g - 0.5) * 1.3); vec3 st = mix(vec3(0.075, 0.075, 0.072), vec3(0.17, 0.165, 0.15), nz.r) * (0.6 + 0.8 * nf.a);
    vec3 ms = texture(tLiA, vP.xz / 1.7).rgb; c = mix(st, mix(vec3(0.045, 0.063, 0.018), ms, 0.35) * (0.6 + 0.8 * nf.g), m); rough = mix(0.5, 0.95, m); ao = 0.5 + 0.5 * smoothstep(-0.3, 0.5, N.y); vec3 g = vec3(nf.r, nf.g, nf.a) - .5; N = normalize(N + g * 0.7); }
  else if (k == 5 || k == 0) { c *= 0.84 + 0.32 * nz.r; }
  float dirt = smoothstep(0.5, 0.0, vO.y) * smoothstep(0.35, 0.7, nf.r) * step(vQ.w, 0.5);
  c = mix(c, vec3(0.13, 0.095, 0.055), dirt * 0.5);
  vec3 E = irradiance(N, open * ao) + irradiance(-N, open) * (k == 6 || k == 5 ? 0.18 : 0.0);
  vec3 R = reflect(-Vw, N); float nv = sat(dot(N, Vw)); float f = 0.04 + 0.96 * pow(1.0 - nv, 5.0);
  vec3 col = c * (1.0 - uWet * 0.12) * E;
  col += uSky * smoothstep(-0.2 * rough, 0.5 + 0.4 * rough, R.y) * open * (f * (1.0 - rough) + vQ.z * (0.35 + 0.65 * nf.a)) * mix(0.4, 1.0, uWet);
  o0 = vec4(col, 0.0); o1 = vec4(octE(N), 1.0, open);
}`;

// ---------------------------------------------------------------- 收集器
class PB {
  constructor() {
    this.p = [];
    this.n = [];
    this.c = [];
    this.q = [];
    this.u = [];
    this.i = [];
  }

  // g: BufferGeometry；m: 变换；col/prop 可为数组或函数(顶点序号, 位置)
  add(g, m, col, prop, uvFn) {
    const p = g.attributes.position;
    const n = g.attributes.normal;
    const uv = g.attributes.uv;
    const base = this.p.length / 3;
    const nm = m ? new THREE.Matrix3().getNormalMatrix(m) : null;
    const v = V();
    for (let i = 0; i < p.count; i++) {
      v.fromBufferAttribute(p, i);
      const cc = typeof col === 'function' ? col(v, i) : col;
      if (uvFn) this.u.push(...uvFn(v, i));
      else this.u.push(uv ? uv.getX(i) : 0, uv ? uv.getY(i) : 0);
      if (m) v.applyMatrix4(m);
      this.p.push(v.x, v.y, v.z);
      v.fromBufferAttribute(n, i);
      if (nm) v.applyMatrix3(nm).normalize();
      this.n.push(v.x, v.y, v.z);
      this.c.push(...cc);
      this.q.push(...prop);
    }
    if (g.index) for (let i = 0; i < g.index.count; i++) this.i.push(g.index.array[i] + base);
    else for (let i = 0; i < p.count; i++) this.i.push(i + base);
  }

  quad(a, b, c, d, nrm, col, prop, uv = [0, 0, 1, 0, 1, 1, 0, 1]) {
    const base = this.p.length / 3;
    [a, b, c, d].forEach((v, k) => {
      this.p.push(v.x, v.y, v.z);
      this.n.push(nrm.x, nrm.y, nrm.z);
      this.c.push(...col);
      this.q.push(...prop);
      this.u.push(uv[k * 2], uv[k * 2 + 1]);
    });
    this.i.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }

  build() {
    const g = new THREE.BufferGeometry();
    const f = (a, k) => new THREE.Float32BufferAttribute(a, k);
    g.setAttribute('position', f(this.p, 3));
    g.setAttribute('normal', f(this.n, 3));
    g.setAttribute('color', f(this.c, 3));
    g.setAttribute('aProp', f(this.q, 4));
    g.setAttribute('uv', f(this.u, 2));
    g.setIndex(this.i);
    g.computeBoundingSphere();
    return g;
  }
}

const compose = (x, y, z, yaw = 0, rx = 0, rz = 0, sx = 1, sy = 1, sz = 1) => new THREE.Matrix4().compose(V(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, yaw, rz, 'YXZ')), V(sx, sy, sz));

function bannerTexture() {
  const c = document.createElement('canvas');
  c.width = 1024;
  c.height = 512;
  const T = new THREE.CanvasTexture(c);
  T.colorSpace = THREE.SRGBColorSpace;
  T.anisotropy = 8;
  const redraw = () => {
    drawBanners(c.getContext('2d'));
    T.needsUpdate = true;
  };
  redraw();
  onLang(redraw);
  return T;
}

// 上半：起点横幅；下半：终点横幅
function drawBanners(x) {
  const face = '"PingFang SC","Noto Sans SC","Microsoft YaHei",sans-serif';
  // 按横幅宽度自动缩放字号
  const write = (s, y) => {
    x.font = `800 150px ${face}`;
    x.font = `800 ${Math.min(150, Math.floor((150 * 900) / x.measureText(s).width))}px ${face}`;
    x.fillText(s, 512, y);
  };
  x.textAlign = 'center';
  x.textBaseline = 'middle';
  x.fillStyle = '#b3221a';
  x.fillRect(0, 0, 1024, 256);
  x.fillStyle = '#ecebe6';
  x.fillRect(0, 226, 1024, 30);
  write(tr('banner'), 116);
  x.fillStyle = '#e9e8e3';
  x.fillRect(0, 256, 1024, 256);
  for (let i = 0; i < 26; i++) for (let j = 0; j < 2; j++) {
    x.fillStyle = (i + j) % 2 ? '#16181a' : '#e9e8e3';
    x.fillRect(i * 40, 256 + j * 22, 40, 22);
    x.fillRect(i * 40, 468 + j * 22, 40, 22);
  }
  x.fillStyle = '#16181a';
  write(tr('bannerFinish'), 390);
}

// ---------------------------------------------------------------- 观众：连帽雨衣，三种姿势
function person(pose) {
  const arms = [
    // 双手插兜 / 举手机拍摄 / 单手撑伞
    [[[-0.2, 1.34, 0], [-0.27, 1.08, 0.02], [-0.17, 0.92, -0.1]], [[0.2, 1.34, 0], [0.27, 1.08, 0.02], [0.17, 0.92, -0.1]]],
    [[[-0.2, 1.36, 0], [-0.24, 1.2, -0.2], [-0.07, 1.46, -0.3]], [[0.2, 1.36, 0], [0.24, 1.2, -0.2], [0.07, 1.46, -0.3]]],
    [[[-0.2, 1.34, 0], [-0.26, 1.08, 0], [-0.2, 0.86, -0.02]], [[0.2, 1.35, 0], [0.25, 1.13, -0.1], [0.14, 1.27, -0.2]]],
  ][pose];
  const N = new Noise(pose + 3);
  const f = (x, y, z) => {
    let d = capsule(x, y, z, [0, 0.86, 0.01], [0, 1.3, 0.0], 0.185, 0.165);
    d = smin(d, capsule(x, y, z, [-0.16, 1.37, 0], [0.16, 1.37, 0], 0.075), 0.1);
    d = smin(d, ellipsoid(x, y, z, 0, 1.63, 0.0, 0.112, 0.145, 0.13), 0.05);
    for (const a of arms) {
      d = smin(d, capsule(x, y, z, a[0], a[1], 0.066, 0.056), 0.03);
      d = smin(d, capsule(x, y, z, a[1], a[2], 0.054, 0.045), 0.02);
      d = Math.min(d, sphere(x, y, z, a[2][0], a[2][1], a[2][2] - 0.02, 0.046));
    }
    d += 0.012 * N.n3(x * 11, y * 9, z * 11);
    const L = capsule(x, y, z, [-0.095, 0.84, 0], [-0.11, 0.1, 0.02], 0.096, 0.06);
    const R = capsule(x, y, z, [0.095, 0.84, 0], [0.12, 0.1, -0.03], 0.096, 0.06);
    d = Math.min(d, smin(L, R, 0.02));
    d = Math.min(d, capsule(x, y, z, [-0.11, 0.05, 0.05], [-0.12, 0.04, -0.12], 0.055), capsule(x, y, z, [0.12, 0.05, 0.0], [0.14, 0.04, -0.17], 0.055));
    // 脸部开口
    d = Math.max(d, -(ellipsoid(x, y, z, 0, 1.625, -0.135, 0.07, 0.092, 0.05)));
    return d;
  };
  return sdfMesh(f, [-0.42, -0.03, -0.42], [0.42, 1.84, 0.28], 0.025, (x, y, z, nx, ny, nz) => {
    let c = [1, 1, 1];
    let k = 5;
    if (y < 0.17) {
      c = [0.03, 0.03, 0.032];
      k = 0;
    } else if (y < 0.74) {
      c = [0.035, 0.04, 0.055];
      k = 0;
    }
    if (Math.hypot(x, (y - 1.625) * 0.76) < 0.074 && z < -0.07) {
      c = [0.42, 0.27, 0.19];
      k = 0;
    }
    if (pose === 1 && y > 1.4 && z < -0.27) {
      c = [0.03, 0.03, 0.035];
      k = 0;
    }
    return { c, m: [0.55, 1, 0.02, k] };
  });
}

function umbrella() {
  const g = new THREE.SphereGeometry(0.72, 16, 6, 0, TAU, 0, 0.92);
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const a = Math.atan2(p.getZ(i), p.getX(i));
    const r = Math.hypot(p.getX(i), p.getZ(i));
    p.setY(i, p.getY(i) - 0.45 - 0.05 * (r / 0.57) * Math.abs(Math.sin(a * 4)));
  }
  g.computeVertexNormals();
  return g;
}

// ---------------------------------------------------------------- 主体
export class Props {
  constructor(stage, flora, baker, grounds) {
    this.stage = stage;
    this.flora = flora;
    this.group = new THREE.Group();
    this.solids = [];
    this.cells = new Map();
    const uni = worldUniforms({
      tBan: { value: bannerTexture() }, tBkA: { value: grounds.bark.textures[0] }, tBkB: { value: grounds.bark.textures[1] }, tLiA: { value: grounds.litter.textures[0] },
    });
    const mk = (inst) => new THREE.ShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader: VERT, fragmentShader: FRAG, uniforms: uni, side: THREE.DoubleSide, defines: inst ? { INST: 1 } : {} });
    this.mat = mk(false);
    this.matI = mk(true);
    const r = rng(stage.seed + 4242);
    this.#zones(r);
    this.#arches();
    this.#posts(r);
    this.#rocks(r);
    for (const [k, b] of this.cells) {
      const m = new THREE.Mesh(b.build(), this.mat);
      m.matrixAutoUpdate = false;
      m.userData.s = k * 64 + 32;
      m.renderOrder = 60;
      this.group.add(m);
    }
    this.meshes = [...this.group.children];
    this.#people(r);
    // 供碰撞查询的索引
    this.idx = new Map();
    for (const o of this.solids) {
      const k = Math.floor(o.s / 32);
      if (!this.idx.has(k)) this.idx.set(k, []);
      this.idx.get(k).push(o);
    }
  }

  cell(s) {
    const k = Math.floor(s / 64);
    if (!this.cells.has(k)) this.cells.set(k, new PB());
    return this.cells.get(k);
  }

  at(s, d) {
    const f = this.stage.frame(s);
    const x = f.x + f.rx * d;
    const z = f.z + f.rz * d;
    return { x, z, y: this.stage.crossHeight(s, d, x, z), th: f.th, f: { ...f }, open: this.flora.openAt(x, z) };
  }

  #zones(r) {
    const st = this.stage;
    this.crowd = [];
    for (const z of st.zones) {
      const sg = z.sd ? 1 : -1;
      if (z.kind === 'crowd') {
        // 隔离带：木桩 + 两道红白带
        const b = this.cell(z.s);
        const u0 = 3.4;
        const stakes = [];
        for (let s = z.s - z.len; s <= z.s + z.len; s += 3.4) {
          const i = Math.floor(s);
          stakes.push(this.at(s, sg * (st.half[i] + u0 + 0.5 * Math.sin(s * 0.7))));
        }
        const wood = new THREE.BoxGeometry(0.045, 1.35, 0.045);
        stakes.forEach((q) => b.add(wood, compose(q.x, q.y + 0.52, q.z, r() * 3, r.range(-0.06, 0.06), r.range(-0.06, 0.06)), [0.22, 0.15, 0.085], [0.85, q.open, 0, 0]));
        for (let k = 0; k < stakes.length - 1; k++) {
          const A = stakes[k];
          const B = stakes[k + 1];
          for (const h of [0.98, 0.62]) {
            const n = 14;
            for (let j = 0; j < n; j++) {
              const P = (t) => V(lerp(A.x, B.x, t), lerp(A.y, B.y, t) + h - 0.09 * Math.sin(t * Math.PI), lerp(A.z, B.z, t));
              const t0 = j / n;
              const t1 = (j + 1) / n;
              const a = P(t0);
              const c = P(t1);
              const nn = V(-(B.z - A.z), 0, B.x - A.x).normalize();
              const u = V(0, 0.034, 0);
              const w0 = Math.sin(t0 * Math.PI);
              const w1 = Math.sin(t1 * Math.PI);
              b.quad(a.clone().sub(u), c.clone().sub(u), c.clone().add(u), a.clone().add(u), nn, j % 2 ? [0.62, 0.62, 0.6] : [0.5, 0.02, 0.016], [0.35, A.open, 0.05, 6], [w0, 0, w1, 0, w1, 1, w0, 1]);
            }
          }
        }
        const cnt = z.s < st.startS + 20 || z.s > st.finishS ? 9 : r.int(5, 9);
        for (let k = 0; k < cnt; k++) {
          const s = z.s + r.range(-z.len + 1, z.len - 1);
          const i = Math.floor(s);
          const q = this.at(s, sg * (st.half[i] + r.range(4.4, 7.6)));
          this.crowd.push({ ...q, s, look: Math.atan2(-(q.f.x - q.x + r.range(-3, 3)), -(q.f.z - q.z + r.range(-3, 3))) });
        }
      } else if (z.kind === 'logs') {
        // 原木垛：断面朝路
        const b = this.cell(z.s);
        const i = Math.floor(z.s);
        const L = 3.4;
        const base = this.at(z.s, sg * (st.half[i] + 2.9 + L / 2));
        const rows = r.int(3, 5);
        const n0 = r.int(7, 11);
        const R = 0.155;
        const tx = base.f.tx;
        const tz = base.f.tz;
        for (let j = 0; j < rows; j++) {
          for (let k = 0; k < n0 - j; k++) {
            const rr = R * r.range(0.8, 1.12);
            const along = (k - (n0 - j - 1) / 2) * R * 2.03 + r.range(-0.01, 0.01);
            const h = rr + j * R * 1.76;
            const sh = r.range(-0.12, 0.12);
            const c = V(base.x + tx * along + base.f.rx * sg * sh, base.y + h - 0.03, base.z + tz * along + base.f.rz * sg * sh);
            const rot = new THREE.Matrix4().makeBasis(V(tx, 0, tz), V(base.f.rx * -sg, 0, base.f.rz * -sg), V(0, -sg * -1, 0).multiplyScalar(1));
            const m = new THREE.Matrix4().makeTranslation(c.x, c.y, c.z).multiply(rot);
            const o = base.open * (0.55 + 0.45 * (j / rows));
            b.add(new THREE.CylinderGeometry(rr, rr * r.range(0.86, 1), L, 11, 1, true), m, [1, 1, 1], [0.8, o, 0.0, 2], (v) => [Math.atan2(v.z, v.x) / TAU * 2, v.y / 1.4]);
            const cap = new THREE.CircleGeometry(rr, 14);
            cap.rotateX(-Math.PI / 2);
            cap.translate(0, L / 2, 0);
            b.add(cap, m, [r(), 1, 1], [0.6, o, 0.012, 1]);
          }
        }
        for (let q = -2; q <= 2; q++) {
          const a = (q / 2) * (n0 * R - 0.2);
          this.solids.push({ x: base.x + tx * a - base.f.rx * sg * (L / 2 - 0.3), z: base.z + tz * a - base.f.rz * sg * (L / 2 - 0.3), r: 0.45, s: z.s });
        }
      } else if (z.kind === 'rail') {
        const prof = [[0.36, 0.0], [0.40, 0.055], [0.45, 0.06], [0.485, 0.005], [0.535, 0.005], [0.57, 0.06], [0.62, 0.055], [0.66, 0.0]];
        for (let s = z.a; s < z.b; s++) {
          const b = this.cell(s);
          const F = [s, s + 1].map((q) => {
            const i = Math.floor(q);
            const flare = 0.9 * (1 - smooth(z.a, z.a + 7, q)) + 0.9 * smooth(z.b - 7, z.b, q);
            return this.at(q, sg * (st.half[i] + 0.95 + flare));
          });
          const n = V(-F[0].f.rx * sg, 0, -F[0].f.rz * sg);
          for (let k = 0; k < prof.length - 1; k++) {
            const pt = (q, w) => V(F[q].x + n.x * prof[w][1], F[q].y + prof[w][0], F[q].z + n.z * prof[w][1]);
            const dy = prof[k + 1][0] - prof[k][0];
            const dx = prof[k + 1][1] - prof[k][1];
            const nn = V(n.x * dy, -dx, n.z * dy).normalize();
            b.quad(pt(0, k), pt(1, k), pt(1, k + 1), pt(0, k + 1), nn, [0.2, 0.205, 0.2], [0.42, F[0].open, 0.09, 0]);
          }
          if ((s - z.a) % 2 === 0) {
            b.add(new THREE.BoxGeometry(0.055, 0.95, 0.11), compose(F[0].x - n.x * 0.07, F[0].y + 0.16, F[0].z - n.z * 0.07, Math.atan2(n.x, n.z)), [0.15, 0.15, 0.145], [0.55, F[0].open, 0.03, 0]);
          }
          this.solids.push({ x: F[0].x, z: F[0].z, r: 0.28, s, rail: true });
        }
      }
    }
  }

  #arches() {
    const st = this.stage;
    [[st.startS, 0.5], [st.finishS, 0]].forEach(([s, v0]) => {
      const b = this.cell(s);
      const i = Math.floor(s);
      const half = st.half[i] + 1.5;
      const C = this.at(s, 0);
      const L = this.at(s, -half);
      const R = this.at(s, half);
      const { rx, rz, tx, tz } = C.f;
      // 充气拱门：两根粗立柱 + 横梁
      const H = 4.5;
      const path = new THREE.CatmullRomCurve3([
        V(L.x, L.y - 0.1, L.z), V(L.x, C.y + 1.6, L.z), V(L.x + rx * 0.12, C.y + 3.5, L.z + rz * 0.12), V(C.x - rx * half * 0.72, C.y + H, C.z - rz * half * 0.72),
        V(C.x, C.y + H + 0.12, C.z), V(C.x + rx * half * 0.72, C.y + H, C.z + rz * half * 0.72), V(R.x - rx * 0.12, C.y + 3.5, R.z - rz * 0.12), V(R.x, C.y + 1.6, R.z), V(R.x, R.y - 0.1, R.z),
      ], false, 'catmullrom', 0.4);
      const col = v0 ? [0.42, 0.02, 0.016] : [0.03, 0.031, 0.034];
      b.add(new THREE.TubeGeometry(path, 70, 0.42, 18), null, col, [0.38, C.open, 0.02, 0]);
      // 正反两面横幅
      const w = half * 0.66;
      const h = w * 0.5;
      for (const sd of [-1, 1]) {
        const o = V(C.x - tx * 0.46 * sd, C.y + H - 0.02, C.z - tz * 0.46 * sd);
        const a = V(rx * w * sd, 0, rz * w * sd);
        const u = V(0, h * 0.5, 0);
        b.quad(o.clone().sub(a).sub(u), o.clone().add(a).sub(u), o.clone().add(a).add(u), o.clone().sub(a).add(u), V(-tx * sd, 0, -tz * sd), [1, 1, 1], [0.5, C.open, 0.01, 3], [0, v0, 1, v0, 1, v0 + 0.5, 0, v0 + 0.5]);
      }
      for (const q of [L, R]) this.solids.push({ x: q.x, z: q.z, r: 0.44, s });
    });
    // 提示牌：起终点前的圆形指示牌
    for (const [s, sd, col] of [[st.finishS - 100, 1, [0.72, 0.5, 0.02]], [st.finishS - 100, 0, [0.72, 0.5, 0.02]], [st.finishS - 2, 1, [0.55, 0.02, 0.016]], [st.finishS + 90, 1, [0.55, 0.02, 0.016]], [st.finishS + 90, 0, [0.55, 0.02, 0.016]]]) {
      const b = this.cell(s);
      const q = this.at(s, (sd ? 1 : -1) * (st.half[Math.floor(s)] + 1.9));
      const yaw = Math.atan2(-q.f.tx, -q.f.tz);
      b.add(new THREE.BoxGeometry(0.05, 1.7, 0.05), compose(q.x, q.y + 0.75, q.z, yaw), [0.2, 0.14, 0.08], [0.8, q.open, 0, 0]);
      const disc = new THREE.CylinderGeometry(0.36, 0.36, 0.014, 30);
      disc.rotateX(Math.PI / 2);
      b.add(disc, compose(q.x + q.f.tx * -0.035, q.y + 1.52, q.z + q.f.tz * -0.035, yaw), (v) => (Math.hypot(v.x, v.y) > 0.3 ? [0.62, 0.62, 0.6] : col), [0.4, q.open, 0.03, 0]);
      this.solids.push({ x: q.x, z: q.z, r: 0.05, s, soft: true });
    }
  }

  #posts(r) {
    const st = this.stage;
    const pb = new PB();
    const g = new THREE.BoxGeometry(0.105, 1.18, 0.05, 1, 12, 1);
    const p = g.attributes.position;
    for (let i = 0; i < p.count; i++) if (p.getY(i) > 0.55) p.setY(i, p.getY(i) + p.getZ(i) * 0.9);
    g.translate(0, 0.45, 0);
    pb.add(g, null, (v) => {
      const y = v.y + v.x * 0.5;
      return y > 0.66 && y < 0.88 ? [0.016, 0.016, 0.017] : [0.6, 0.6, 0.58];
    }, [0.45, 1, 0.012, 0]);
    const rf = new THREE.BoxGeometry(0.04, 0.14, 0.056);
    rf.translate(0, 0.77, 0);
    pb.add(rf, null, [0.85, 0.42, 0.06], [0.15, 1, 0.12, 0]);
    const geo = pb.build();
    const list = [];
    let last = [-99, -99];
    for (let s = st.startS + 14; s < st.finishS + 60; s += 2) {
      const i = Math.floor(s);
      const k = st.kSmooth[i];
      for (let sd = 0; sd < 2; sd++) {
        const outer = k * (sd ? 1 : -1) < -0.006;
        const gap = outer ? 13 : Math.abs(k) > 0.006 ? 60 : 44;
        if (s - last[sd] < gap || r() < 0.1) continue;
        if (st.zones.some((z) => z.sd === sd && ((z.kind === 'rail' && s > z.a - 3 && s < z.b + 3) || (z.kind === 'logs' && Math.abs(z.s - s) < 5)))) continue;
        last[sd] = s;
        const q = this.at(s, (sd ? 1 : -1) * (st.half[i] + r.range(0.62, 0.95)));
        list.push({ x: q.x, y: q.y - 0.04, z: q.z, yaw: Math.atan2(-q.f.tx, -q.f.tz) + r.range(-0.12, 0.12), s, open: q.open, lean: r() < 0.2 ? r.range(0.05, 0.22) : 0.01, dir: r() * TAU });
      }
    }
    this.posts = list.map((q) => ({ ...q, t: 0, a: q.lean, fall: 0, v: 0, off: [0, 0, 0] }));
    const n = list.length;
    this.pA = new Float32Array(n * 4);
    this.pB = new Float32Array(n * 4);
    const ig = new THREE.InstancedBufferGeometry();
    ig.index = geo.index;
    for (const k in geo.attributes) ig.setAttribute(k, geo.attributes[k]);
    ig.setAttribute('iA', (this.aA = new THREE.InstancedBufferAttribute(this.pA, 4).setUsage(THREE.DynamicDrawUsage)));
    ig.setAttribute('iB', (this.aB = new THREE.InstancedBufferAttribute(this.pB, 4).setUsage(THREE.DynamicDrawUsage)));
    ig.setAttribute('iC', new THREE.InstancedBufferAttribute(new Float32Array(n * 4).fill(1), 4));
    ig.instanceCount = n;
    const m = new THREE.Mesh(ig, this.matI);
    m.frustumCulled = false;
    m.renderOrder = 61;
    this.postMesh = m;
    this.group.add(m);
    this.posts.forEach((q, i) => {
      this.#writePost(i);
      this.solids.push({ x: q.x, z: q.z, r: 0.07, s: q.s, soft: true, post: i });
    });
  }

  #writePost(i) {
    const q = this.posts[i];
    this.pA.set([q.x + q.off[0], q.y + q.off[1], q.z + q.off[2], q.yaw], i * 4);
    this.pB.set([q.dir, q.a, 1, q.open], i * 4);
    this.aA.needsUpdate = true;
    this.aB.needsUpdate = true;
  }

  #rocks(r) {
    const st = this.stage;
    const G = [stoneGeo(31, 3, 0.5), stoneGeo(47, 3, 0.55), stoneGeo(53, 3, 0.42)];
    for (let k = 0; k < 330; k++) {
      const s = r.range(4, st.n - 5);
      const sd = r.int(0, 1);
      const i = Math.floor(s);
      const u = 0.9 + Math.pow(r(), 1.5) * 11;
      const R = r.range(0.14, 0.42) * (u > 3 ? 1.9 : 1);
      if (Math.abs(st.kSmooth[i]) > 0.035 || st.zones.some((z) => z.sd === sd && Math.abs(z.s - s) < 24 && u < 9)) continue;
      const d = (sd ? 1 : -1) * (st.half[i] + u + R);
      const q = this.at(s, d);
      const m = compose(q.x, q.y + R * 0.12, q.z, r() * TAU, r.range(-0.3, 0.3), r.range(-0.3, 0.3), R * r.range(0.9, 1.5), R * r.range(0.55, 0.85), R);
      this.cell(s).add(G[k % 3], m, [1, 1, 1], [0.6, q.open, 0.0, 4]);
      if (R > 0.24) this.solids.push({ x: q.x, z: q.z, r: R * 0.95, s });
    }
  }

  #people(r) {
    const geos = [0, 1, 2].map((k) => person(k));
    // sdfMesh 的 aMat 与本材质的 aProp 布局一致
    geos.forEach((g) => {
      g.setAttribute('aProp', g.attributes.aMat);
      g.deleteAttribute('aMat');
    });
    const ug = new PB();
    ug.add(umbrella(), compose(0, 2.05, -0.06), [1, 1, 1], [0.4, 1, 0.015, 5]);
    ug.add(new THREE.CylinderGeometry(0.009, 0.009, 1.0, 6), compose(0.1, 1.72, -0.18), [0.05, 0.05, 0.055], [0.4, 1, 0.02, 0]);
    const uGeo = ug.build();
    const coats = [[0.5, 0.36, 0.02], [0.4, 0.03, 0.02], [0.03, 0.09, 0.26], [0.05, 0.16, 0.1], [0.34, 0.35, 0.36], [0.03, 0.032, 0.036], [0.5, 0.16, 0.02], [0.26, 0.3, 0.33]];
    const lists = [[], [], [], []];
    for (const c of this.crowd) {
      const k = r() < 0.36 ? 2 : r() < 0.55 ? 1 : 0;
      const sc = r.range(0.92, 1.05);
      const it = { c, sc, col: r.pick(coats).map((v) => v * r.range(0.8, 1.15)) };
      lists[k].push(it);
      if (k === 2) lists[3].push({ c, sc, col: r.pick(coats).map((v) => v * 1.1) });
    }
    this.people = [];
    [...geos, uGeo].forEach((geo, k) => {
      const L = lists[k].sort((a, b) => a.c.s - b.c.s);
      if (!L.length) return;
      const n = L.length;
      const A = new Float32Array(n * 4);
      const B = new Float32Array(n * 4);
      const C = new Float32Array(n * 4);
      L.forEach((q, i) => {
        A.set([q.c.x, q.c.y - 0.02, q.c.z, q.c.look], i * 4);
        B.set([0, 0, q.sc, Math.max(0.3, q.c.open)], i * 4);
        C.set([...q.col, 1], i * 4);
      });
      const ig = new THREE.InstancedBufferGeometry();
      ig.index = geo.index;
      for (const a in geo.attributes) ig.setAttribute(a, geo.attributes[a]);
      const at = [A, B, C].map((a, q) => {
        const b = new THREE.InstancedBufferAttribute(a.slice(), 4).setUsage(THREE.DynamicDrawUsage);
        ig.setAttribute(['iA', 'iB', 'iC'][q], b);
        return b;
      });
      ig.instanceCount = 0;
      const m = new THREE.Mesh(ig, this.matI);
      m.frustumCulled = false;
      m.renderOrder = 62;
      m.visible = false;
      this.group.add(m);
      this.people.push({ m, L, all: [A, B, C], at, lo: 0, hi: 0 });
    });
  }

  // s 为车辆里程，cam 为镜头位置
  update(s, cam, dt = 0) {
    for (const m of this.meshes) m.visible = m.userData.s > s - 90 && m.userData.s < s + 330;
    // 观众按里程排好序，只把附近的一段交给显卡；人会随着车转身看
    const k = 1 - Math.exp(-dt * 3.6);
    this.people.forEach((p, q) => {
      const { L } = p;
      let lo = 0;
      while (lo < L.length && L[lo].c.s < s - 80) lo++;
      let hi = lo;
      while (hi < L.length && L[hi].c.s < s + 330) hi++;
      if (lo !== p.lo || hi !== p.hi) {
        p.lo = lo;
        p.hi = hi;
        p.at.forEach((a, i) => {
          a.array.set(p.all[i].subarray(lo * 4, hi * 4));
          a.needsUpdate = true;
        });
        p.m.geometry.instanceCount = hi - lo;
        p.m.visible = hi > lo;
      }
      for (let i = lo; i < hi; i++) {
        const { c } = L[i];
        // 撑伞的人在前三组里已经算过，伞跟着人转
        if (q < 3) {
          const dx = cam.x - c.x;
          const dz = cam.z - c.z;
          let d = Math.atan2(-dx, -dz) - c.look;
          d -= TAU * Math.round(d / TAU);
          const near = smooth(90, 45, Math.hypot(dx, dz));
          c.turn = (c.turn || 0) + (clamp(d, -1.15, 1.15) * near - (c.turn || 0)) * k;
        }
        p.at[0].array[(i - lo) * 4 + 3] = c.look + (c.turn || 0);
      }
      if (hi > lo) p.at[0].needsUpdate = true;
    });
  }

  near(car, out) {
    const k = Math.floor(car.s / 32);
    for (let a = -1; a <= 1; a++) {
      for (const o of this.idx.get(k + a) || []) if ((o.x - car.p[0]) ** 2 + (o.z - car.p[2]) ** 2 < 16) out.push(o);
    }
  }

  // 标桩被撞飞
  knock(o, car) {
    if (o.post === undefined) return;
    const q = this.posts[o.post];
    q.live = true;
    q.dir = Math.atan2(-car.v[0], car.v[2]) + (Math.random() - 0.5) * 0.7;
    q.w = 7 + Math.abs(car.speed) * 0.35;
    q.vel = [car.v[0] * 0.65, 2.2 + Math.random() * 2, car.v[2] * 0.65];
  }

  animate(dt) {
    if (!this.posts) return;
    for (let i = 0; i < this.posts.length; i++) {
      const q = this.posts[i];
      if (!q.live) continue;
      q.a = q.a + q.w * dt;
      q.vel[1] -= 9.8 * dt;
      for (let k = 0; k < 3; k++) q.off[k] += q.vel[k] * dt;
      if (q.off[1] < 0.02 && q.vel[1] < 0) {
        q.off[1] = 0.05;
        q.vel = q.vel.map((v) => v * 0.35);
        q.vel[1] = 0;
        q.w *= 0.3;
        if (q.w < 1.4) {
          q.a = Math.PI * 0.5 * Math.round(q.a / (Math.PI * 0.5) || 1);
          if (Math.round(q.a / (Math.PI * 0.5)) % 2 === 0) q.a += Math.PI / 2;
          q.live = false;
        }
      }
      this.#writePost(i);
    }
  }

  reset() {
    this.posts.forEach((q, i) => {
      q.a = q.lean;
      q.off = [0, 0, 0];
      q.live = false;
      this.#writePost(i);
    });
    for (const o of this.solids) o.down = false;
  }
}
