// 前风挡：雨滴落下、滑动、被雨刮清走；玻璃着色时把每颗水滴当透镜折射车外画面
import * as THREE from 'three';
import { clamp, lerp, rng, smooth } from './util.js';
import { FS } from './pipeline.js';
import { GLASS } from './cabin.js';
import { G } from './glsl.js';

const GW = 1.41; // 展开后的玻璃宽度（米，按底边）
const GH = GLASS.H;
export const PIVOT = [0, 0.012];
const R0 = 0.15;
const R1 = 0.665;
const SWEEP = (61 * Math.PI) / 180;

// 水滴贴片：x,y 位置（米）；sx,sy 半径；ang 朝向；seed；k 强度；mode 0 水滴 / 1 擦除
const DROP_V = /* glsl */ `
in vec4 iA; in vec4 iB; out vec2 q; flat out vec4 vB; uniform vec2 uGlass;
void main(){ float c = cos(iB.x), s = sin(iB.x); vec2 p = position.xy * iA.zw; p = vec2(c * p.x - s * p.y, s * p.x + c * p.y) + iA.xy;
  q = position.xy; vB = iB; gl_Position = vec4(p.x / uGlass.x * 2.0, p.y / uGlass.y * 2.0 - 1.0, 0.0, 1.0); }`;
const DROP_F = /* glsl */ `
precision highp float; in vec2 q; flat in vec4 vB; out vec4 o; uniform sampler2D tNoise;
void main(){
  float a = atan(q.y, q.x), r = length(q);
  float w = 0.80 + 0.12 * sin(a * 2.0 + vB.y * 6.3) + 0.07 * sin(a * 3.0 + vB.y * 17.0) + 0.05 * sin(a * 5.0 + vB.y * 31.0);
  float e = r / w; if (e > 1.0) discard;
  float m = smoothstep(1.0, 0.86, e) * vB.z;
  if (vB.w > 0.5) { o = vec4(0.0, 0.0, 0.0, m); return; }
  float c = cos(vB.x), s = sin(vB.x);
  vec2 n = normalize(q + 1e-5) * pow(e, 1.6); n = vec2(c * n.x - s * n.y, s * n.x + c * n.y);
  o = vec4(n * 0.5 + 0.5, sqrt(max(0.0, 1.0 - e * e)), m);
}`;

class DropBatch {
  constructor(cap) {
    this.cap = cap;
    this.n = 0;
    this.a = new Float32Array(cap * 4);
    this.b = new Float32Array(cap * 4);
    const g = (this.geo = new THREE.InstancedBufferGeometry());
    g.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3));
    g.setIndex([0, 1, 2, 0, 2, 3]);
    this.A = new THREE.InstancedBufferAttribute(this.a, 4).setUsage(THREE.DynamicDrawUsage);
    this.B = new THREE.InstancedBufferAttribute(this.b, 4).setUsage(THREE.DynamicDrawUsage);
    g.setAttribute('iA', this.A);
    g.setAttribute('iB', this.B);
  }

  put(x, y, sx, sy, ang, seed, k, mode = 0) {
    if (this.n >= this.cap) return;
    const i = this.n++ * 4;
    this.a[i] = x;
    this.a[i + 1] = y;
    this.a[i + 2] = sx;
    this.a[i + 3] = sy;
    this.b[i] = ang;
    this.b[i + 1] = seed;
    this.b[i + 2] = k;
    this.b[i + 3] = mode;
  }

  flush() {
    this.geo.instanceCount = this.n;
    this.A.needsUpdate = true;
    this.B.needsUpdate = true;
  }
}

const GLASS_V = /* glsl */ `out vec2 vG; out vec3 vP; void main(){ vG = uv; vP = position; gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0); }`;
const GLASS_F = /* glsl */ `
precision highp float; in vec2 vG; in vec3 vP; out vec4 o;
uniform sampler2D tExt, tProbe, tStat, tDyn, tNoise; uniform vec2 uRes, uGlass; uniform mat4 uProbeVP; uniform mat3 uCarR;
uniform vec4 uWipe; // 角度, 方向, 角速度, 是否工作
uniform float uFilm, uTime, uSide, uFog, uVeil; uniform vec2 uUV; uniform vec4 uCrack; // xy 撞击点, z 程度, w 花纹
float sat(float x){ return clamp(x, 0.0, 1.0); }
vec3 probe(vec3 d, float lod){ vec4 c = uProbeVP * vec4(uCarR * d, 0.0); c.w = max(c.w, 0.05); return textureLod(tProbe, clamp(c.xy / c.w * 0.5 + 0.5, 0.01, 0.99), lod).rgb; }
void main(){
  vec2 suv = gl_FragCoord.xy / uRes;
  vec3 V = normalize(vP - cameraPosition);
  vec2 g = vec2((vG.x - 0.5) * mix(uGlass.x, uGlass.x * 0.83, vG.y), vG.y * uGlass.y);
  vec2 tuv = uSide > 0.5 ? vG * uUV : vec2(g.x / uGlass.x + 0.5, vG.y);
  vec4 S = texture(tStat, tuv), D = uSide > 0.5 ? vec4(0.5, 0.5, 0.0, 0.0) : texture(tDyn, tuv);
  float m = max(S.a, D.a);
  vec2 n = mix(S.rg, D.rg, D.a) * 2.0 - 1.0; float th = mix(S.b, D.b, D.a);
  // 边框黑边：圆角 + 点阵过渡
  vec2 half2 = vec2(mix(0.705, 0.585, vG.y), uGlass.y * 0.5), c = vec2(g.x, g.y - half2.y);
  float bw = 0.018; vec2 dq = abs(c) - (half2 - bw - 0.05); float sd = length(max(dq, 0.0)) + min(max(dq.x, dq.y), 0.0) - 0.05;
  float frit = uSide > 0.5 ? 0.0 : smoothstep(-0.0008, 0.0008, sd);
  frit = max(frit, uSide > 0.5 ? 0.0 : 0.55 * smoothstep(-0.012, 0.0, sd));

  // 雨刮刚扫过的水膜与细密弧线
  float film = 0.0, arc = 0.0;
  if (uSide < 0.5 && uWipe.w > 0.5) {
    vec2 p = g - vec2(0.0, 0.012); float r = length(p), an = atan(p.x, p.y);
    float inR = smoothstep(0.145, 0.155, r) * smoothstep(0.668, 0.662, r) * step(abs(an), 1.075);
    float behind = (uWipe.x - an) * uWipe.y; float age = behind > 0.0 ? behind / max(uWipe.z, 0.2) : 9.0;
    float st = texture(tNoise, vec2(r * 9.0, 0.31)).a * 0.6 + texture(tNoise, vec2(r * 31.0, 0.77)).a * 0.4;
    film = inR * exp(-age / 0.2) * smoothstep(0.45, 0.78, st) * 0.38;
    arc = inR * smoothstep(0.70, 0.86, st) * 0.022;
  }
  film = max(film, uFilm * smoothstep(0.3, 0.7, texture(tNoise, g * vec2(3.0, 1.1) + vec2(0.0, uTime * 0.7)).r) * 0.8);

  vec3 bg = textureLod(tExt, suv, 0.0).rgb;
  // 水滴透镜：上下左右颠倒，边缘发暗，底部亮
  vec2 rf = suv - n * vec2(0.20, 0.27) * (0.6 + 0.4 * th);
  vec3 dir = normalize(V + vec3(-n.x * 0.85, -n.y * 1.05, 0.0));
  vec3 lens = textureLod(tExt, clamp(rf, 0.01, 0.99), 1.6).rgb;
  float out1 = smoothstep(0.93, 1.02, rf.y) + smoothstep(0.07, 0.0, min(rf.x, 1.0 - rf.x));
  lens = mix(lens, probe(dir, 1.0) * 0.72, sat(out1));
  float rim = dot(n, n);
  lens *= mix(0.92, 0.22, smoothstep(0.28, 0.95, rim) * smoothstep(-0.92, 0.25, n.y));
  lens += textureLod(tProbe, vec2(0.5, 0.8), 6.0).rgb * smoothstep(0.22, 0.05, length(n - vec2(-0.28, 0.42))) * 0.32;

  vec3 blurC = textureLod(tExt, suv, 5.0).rgb * 0.75 + textureLod(tExt, vec2(0.5, 0.6), 7.0).rgb * 0.25;
  float edge = smoothstep(-0.13, -0.005, sd) * (0.55 + 0.45 * smoothstep(0.35, 0.7, texture(tNoise, g * 0.8).r));
  float dirt = texture(tNoise, g * 4.0 + 0.4).a;
  float haze = uFog * (0.012 + 0.22 * edge * (uSide > 0.5 ? 0.4 : 1.0)) + 0.008 * dirt + arc;
  vec3 col = blurC * 1.02; float al = sat(haze);
  // 水膜：轻微扭曲
  vec2 fw = vec2(texture(tNoise, g * vec2(5.0, 1.4)).r - 0.5, texture(tNoise, g * vec2(7.0, 2.0) + 0.5).g - 0.5);
  vec3 fc = textureLod(tExt, suv + fw * 0.035, 2.2).rgb * 1.03;
  col = mix(col, fc, sat(film) / max(sat(film) + al, 1e-3)); al = sat(al + film * (1.0 - al));
  // 仪表台在玻璃上的淡淡反光
  float veil = uVeil * (0.35 + 0.65 * smoothstep(0.9, 0.1, vG.y));
  vec3 vc = textureLod(tProbe, vec2(0.5, 0.7), 6.0).rgb * 0.011 * veil;
  col = mix(col, lens, m / max(m + al * (1.0 - m), 1e-3)); al = m + al * (1.0 - m);
  // 撞击裂纹：放射状主裂 + 近处同心碎纹，断面散射天光
  if (uSide < 0.5 && uCrack.z > 0.01) {
    vec2 d = g - uCrack.xy; float r = length(d), a = atan(d.y, d.x) / 6.2831853;
    float w1 = texture(tNoise, vec2(a * 2.0, r * 0.9 + uCrack.w)).r - 0.5, w2 = texture(tNoise, g * 2.3 + uCrack.w).g - 0.5;
    float nR = 13.0, id = (a + w1 * 0.034 * smoothstep(0.0, 0.3, r) + w2 * 0.003) * nR + uCrack.w * 7.0;
    float ds = abs(fract(id) - 0.5) / nR * 6.2831853 * r;
    float len = uCrack.z * (0.10 + 0.75 * texture(tNoise, vec2(floor(id) * 0.137, 0.31 + uCrack.w)).g);
    float l1 = smoothstep(0.0009, 0.0002, ds) * smoothstep(len, len * 0.75, r);
    float rr = (r + w1 * 0.022 + w2 * 0.006) / 0.027; float ring = abs(fract(rr) - 0.5) * 0.032;
    float l2 = 0.7 * smoothstep(0.0008, 0.0002, ring) * smoothstep(0.16 * uCrack.z, 0.02, r) * step(0.47, texture(tNoise, vec2(floor(id) * 0.31, floor(rr) * 0.17)).r);
    float cr = max(l1, l2) + smoothstep(0.014 * uCrack.z, 0.004, r) * (0.35 + 0.65 * texture(tNoise, g * 22.0).a);
    vec3 cc = textureLod(tProbe, vec2(0.5, 0.72), 4.0).rgb * (0.10 + 0.62 * smoothstep(0.35, 0.7, texture(tNoise, vec2(a * 5.0, r * 3.0)).g));
    col = mix(col, cc, sat(cr) / max(sat(cr) + al, 1e-3)); al = sat(al + cr * 0.62 * (1.0 - al));
  }
  vec3 pm = col * al + vc;
  pm = mix(pm, vec3(0.0035), frit); al = mix(al, 1.0, frit);
  o = vec4(pm, al);
}`;

export class Windshield {
  constructor(renderer, cabin) {
    this.r = renderer;
    this.fs = new FS(renderer);
    this.rand = rng(99);
    const W = 1792;
    const H = Math.round((W * GH) / GW / 2) * 2;
    const opt = { type: THREE.UnsignedByteType, depthBuffer: false, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: true };
    this.stat = new THREE.WebGLRenderTarget(W, H, opt);
    this.dyn = new THREE.WebGLRenderTarget(W, H, opt);
    this.side = new THREE.WebGLRenderTarget(1024, 1024, { ...opt, wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping });
    this.batch = new DropBatch(1600);
    this.scene = new THREE.Scene();
    const mk = (erase) => new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: DROP_V, fragmentShader: DROP_F, depthTest: false, depthWrite: false, transparent: true, side: THREE.DoubleSide,
      uniforms: { uGlass: { value: new THREE.Vector2(GW, GH) }, tNoise: G.tNoise },
      blending: THREE.CustomBlending, blendEquation: THREE.AddEquation,
      ...(erase
        ? { blendSrc: THREE.ZeroFactor, blendDst: THREE.OneFactor, blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneMinusSrcAlphaFactor }
        : { blendSrc: THREE.SrcAlphaFactor, blendDst: THREE.OneMinusSrcAlphaFactor, blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneMinusSrcAlphaFactor }),
    });
    this.mDrop = mk(false);
    this.mErase = mk(true);
    this.mesh = new THREE.Mesh(this.batch.geo, this.mDrop);
    this.mesh.frustumCulled = false;
    this.scene.add(this.mesh);
    this.cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

    // 扇形擦除
    const n = 14;
    this.fan = new THREE.BufferGeometry();
    this.fan.setAttribute('position', new THREE.BufferAttribute(new Float32Array((n + 1) * 2 * 3), 3).setUsage(THREE.DynamicDrawUsage));
    const ix = [];
    for (let i = 0; i < n; i++) ix.push(i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 1, i * 2 + 3, i * 2 + 2);
    this.fan.setIndex(ix);
    this.fanN = n;
    this.fanMesh = new THREE.Mesh(this.fan, new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3, depthTest: false, depthWrite: false, transparent: true, side: THREE.DoubleSide,
      vertexShader: `out vec2 p; uniform vec2 uGlass; void main(){ p = position.xy; gl_Position = vec4(p.x / uGlass.x * 2.0, p.y / uGlass.y * 2.0 - 1.0, 0.0, 1.0); }`,
      fragmentShader: `precision highp float; in vec2 p; out vec4 o; uniform sampler2D tNoise; void main(){ float r = length(p - vec2(0.0, 0.012)); float s = texture(tNoise, vec2(r * 13.0, 0.17)).a; o = vec4(0.0, 0.0, 0.0, mix(1.0, 0.72, smoothstep(0.72, 0.85, s))); }`,
      uniforms: { uGlass: { value: new THREE.Vector2(GW, GH) }, tNoise: G.tNoise },
      blending: THREE.CustomBlending, blendEquation: THREE.AddEquation, blendSrc: THREE.ZeroFactor, blendDst: THREE.OneFactor, blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
    }));
    this.fanMesh.frustumCulled = false;
    this.fanScene = new THREE.Scene();
    this.fanScene.add(this.fanMesh);

    this.drops = [];
    this.phase = 0;
    this.angle = -SWEEP;
    this.wipe = 1;
    this.film = 0;
    this.acc = 0;
    this.sideShift = 0;

    // 玻璃网格
    const surf = (nu, nv, f) => {
      const p = [];
      const u = [];
      const ix2 = [];
      for (let j = 0; j <= nv; j++) for (let i = 0; i <= nu; i++) {
        const v = f(i / nu, j / nv);
        p.push(v.x, v.y, v.z);
        u.push(i / nu, j / nv);
      }
      for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) {
        const a = j * (nu + 1) + i;
        ix2.push(a, a + 1, a + nu + 1, a + 1, a + nu + 2, a + nu + 1);
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
      g.setAttribute('uv', new THREE.Float32BufferAttribute(u, 2));
      g.setIndex(ix2);
      return g;
    };
    const uni = (side) => ({
      tExt: { value: null }, tProbe: { value: null }, tStat: { value: side ? this.side.texture : this.stat.texture }, tDyn: { value: this.dyn.texture }, tNoise: G.tNoise,
      uRes: { value: new THREE.Vector2() }, uGlass: { value: new THREE.Vector2(GW, GH) }, uProbeVP: cabin.uniforms.uProbeVP, uCarR: cabin.uniforms.uCarR,
      uWipe: { value: new THREE.Vector4() }, uFilm: { value: 0 }, uTime: G.uTime, uSide: { value: side ? 1 : 0 }, uFog: { value: 1 }, uVeil: { value: side ? 0.4 : 1 }, uUV: { value: new THREE.Vector2(side ? 1.6 : 1, side ? 0.7 : 1) }, uCrack: { value: new THREE.Vector4(0, 0, 0, 0) },
    });
    const mat = (u) => new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: GLASS_V, fragmentShader: GLASS_F, uniforms: u, transparent: true, depthWrite: false, side: THREE.DoubleSide,
      blending: THREE.CustomBlending, blendEquation: THREE.AddEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor, blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
    });
    this.uF = uni(false);
    this.uS = uni(true);
    const front = new THREE.Mesh(surf(40, 24, (u, v) => GLASS.at(u, v)), mat(this.uF));
    front.renderOrder = 100;
    cabin.scene.add(front);
    const sm = mat(this.uS);
    for (const s of [-1, 1]) {
      const m = new THREE.Mesh(surf(16, 8, (u, v) => new THREE.Vector3(s * lerp(0.752, 0.618, v), lerp(0.94, 1.39, v), lerp(lerp(-0.8, -0.24, v), 0.38, u))), sm);
      m.renderOrder = 99;
      cabin.scene.add(m);
    }

    // 雨刮：臂 + 胶条，沿玻璃曲面弯曲
    this.wiperMat = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: 'out vec3 vN; out vec3 vP; void main(){ vN = normal; vP = position; gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0); }',
      fragmentShader: `precision highp float; in vec3 vN; in vec3 vP; out vec4 o; uniform sampler2D tProbe;
        void main(){ vec3 n = normalize(vN), v = normalize(cameraPosition - vP); if (dot(n, v) < 0.0) n = -n; vec3 sky = textureLod(tProbe, vec2(0.5, 0.75), 5.0).rgb;
          float up = n.y * 0.5 + 0.5; vec3 r = reflect(-v, n); float f = 0.04 + 0.96 * pow(1.0 - clamp(dot(n, v), 0.0, 1.0), 5.0);
          o = vec4(sky * (0.012 * up + 0.006) + sky * f * smoothstep(-0.1, 0.8, r.y) * 0.13, 1.0); }`,
      uniforms: { tProbe: this.uF.tProbe }, side: THREE.DoubleSide,
    });
    this.wiper = this.#wiperGeo();
    const wm = new THREE.Mesh(this.wiper.geo, this.wiperMat);
    wm.frustumCulled = false;
    wm.renderOrder = -10;
    cabin.scene.add(wm);

    this.zero = new THREE.Color().setRGB(0.5, 0.5, 0, THREE.LinearSRGBColorSpace);
    this.#clear();
    this.#seedSide();
    // 开场时玻璃上已有积雨
    for (let i = 0; i < 1500; i++) this.#small(1);
    this.#stamp(this.stat, this.mDrop);
  }

  #clear() {
    const r = this.r;
    r.autoClear = false;
    r.setClearColor(this.zero, 0);
    for (const t of [this.stat, this.dyn, this.side]) {
      r.setRenderTarget(t);
      r.clear(true, false, false);
    }
  }

  #stamp(target, mat) {
    if (!this.batch.n) return;
    this.batch.flush();
    this.mesh.material = mat;
    this.r.setRenderTarget(target);
    this.r.render(this.scene, this.cam);
    this.batch.n = 0;
  }

  #seedSide() {
    const r = this.rand;
    for (let i = 0; i < 950; i++) {
      const s = 0.0026 + 0.0085 * Math.pow(r(), 5);
      this.batch.put((r() - 0.5) * GW, r() * GH, s * r.range(1, 1.7), s, r.range(-0.3, 0.3), r(), r.range(0.55, 1));
    }
    for (let i = 0; i < 34; i++) {
      let x = (r() - 0.5) * GW;
      let y = r() * GH;
      const n = r.int(8, 22);
      for (let k = 0; k < n; k++) {
        this.batch.put(x, y, r.range(0.006, 0.014), r.range(0.0022, 0.004), r.range(-0.25, 0.1), r(), r.range(0.4, 0.8));
        x += 0.013;
        y -= r.range(-0.001, 0.005);
      }
    }
    this.#stamp(this.side, this.mDrop);
  }

  // 一颗静止小水滴
  #small(k = 1) {
    const r = this.rand;
    const y = Math.pow(r(), 0.92) * GH;
    const hw = lerp(0.705, 0.585, y / GH);
    const s = (0.00115 + 0.0042 * Math.pow(r(), 5.5)) * k;
    this.batch.put((r() * 2 - 1) * hw, y, s * r.range(0.85, 1.25), s * r.range(0.9, 1.35), r.range(-0.6, 0.6), r(), r.range(0.65, 1));
  }

  splash(power = 1) {
    const r = this.rand;
    const cx = r.range(-0.35, 0.35);
    for (let i = 0; i < 240 * power; i++) {
      const s = 0.0014 + 0.0065 * Math.pow(r(), 3.2);
      this.batch.put(clamp(cx + r.gauss() * 0.36, -0.69, 0.69), clamp(Math.abs(r.gauss()) * 0.34, 0, GH), s, s * r.range(1, 1.9), r.range(-0.4, 0.4), r(), 1);
    }
    this.#stamp(this.stat, this.mDrop);
    for (let i = 0; i < 26 * power; i++) this.#spawnBig(clamp(cx + r.gauss() * 0.34, -0.66, 0.66), r() * 0.5, r.range(0.0032, 0.006));
    this.film = Math.min(1, this.film + 0.85 * power);
  }

  // k 为 0 时换上新玻璃；多次撞击只会加重
  crack(x, y, k) {
    const c = this.uF.uCrack.value;
    if (k <= 0) c.set(0, 0, 0, 0);
    else if (c.z < 0.01) c.set(x, y, 0.45 + k * 0.55, this.rand());
    else c.z = Math.min(1.25, c.z + k * 0.3);
  }

  #spawnBig(x, y, s) {
    if (this.drops.length > 420) return;
    this.drops.push({ x, y, s, vx: 0, vy: 0, seed: this.rand(), age: 0, next: 0 });
  }

  // rain 0..1，speed m/s，g 侧向加速度
  update(dt, { rain, speed, gLat = 0, wiperOn = true }) {
    const r = this.rand;
    // 雨刮角度：两端减速
    const period = lerp(2.6, 1.05, clamp(rain * 0.75 + this.film));
    const prev = this.angle;
    if (wiperOn && rain > 0.02) this.phase += dt / period;
    else if (Math.abs(this.angle + SWEEP) > 0.02) this.phase += dt / period;
    const u = this.phase % 1;
    this.angle = -SWEEP * Math.cos(u * Math.PI * 2);
    const dir = u < 0.5 ? 1 : -1;
    const w = Math.abs(this.angle - prev) / Math.max(dt, 1e-4);
    this.wipeSpeed = w;
    this.moving = Math.abs(this.angle - prev) > 1e-5;
    this.uF.uWipe.value.set(this.angle, dir, w, this.moving ? 1 : 0);
    this.film = Math.max(0, this.film - dt * 0.9);

    // 新雨滴
    this.acc += dt * rain * lerp(170, 430, clamp(speed / 30));
    const n = Math.floor(this.acc);
    this.acc -= n;
    for (let i = 0; i < Math.min(n, 60); i++) this.#small(1);
    this.#stamp(this.stat, this.mDrop);
    if (r() < rain * dt * lerp(7, 24, clamp(speed / 30))) {
      const y = Math.pow(r(), 0.8) * GH;
      this.#spawnBig((r() * 2 - 1) * lerp(0.69, 0.57, y / GH), y, r.range(0.0024, 0.0044));
    }

    // 大水滴：低速下流，高速被气流推着往上往外爬
    const lift = clamp((speed - 9) / 16, -0.55, 1.6);
    const trail = [];
    for (const d of this.drops) {
      d.age += dt;
      const heavy = (d.s - 0.002) / 0.004;
      const ax = d.x * 0.35 * Math.max(0, lift) + gLat * 0.012 + (r() - 0.5) * 0.5;
      const ay = lift * 0.55 * (0.4 + heavy);
      d.vx += (ax - d.vx * 3.2) * dt;
      d.vy += (ay * (0.5 + r()) - d.vy * 2.6) * dt;
      const sp = Math.hypot(d.vx, d.vy);
      const go = sp > 0.02 ? 1 : 0;
      d.x += d.vx * dt * go;
      d.y += d.vy * dt * go;
      d.next -= sp * dt;
      if (d.next < 0 && go) {
        d.next = r.range(0.004, 0.014);
        trail.push(d.x + (r() - 0.5) * d.s * 0.6, d.y - Math.sign(d.vy) * d.s * 1.3, d.s * r.range(0.22, 0.45));
        d.s *= 0.994;
      }
    }
    const s0 = Math.min(prev, this.angle) - 0.012;
    const s1 = Math.max(prev, this.angle) + 0.012;
    this.drops = this.drops.filter((d) => {
      if (d.y > GH || d.y < 0 || Math.abs(d.x) > 0.71 || d.s < 0.0014 || d.age > 14) return false;
      const px = d.x - PIVOT[0];
      const py = d.y - PIVOT[1];
      const R = Math.hypot(px, py);
      const a = Math.atan2(px, py);
      return !(this.moving && R > R0 && R < R1 && a > s0 && a < s1);
    });
    // 水滴越积越多时会合并流走：随机抹掉小片区域，使密度趋于稳定
    this.runoff = (this.runoff || 0) + dt * lerp(40, 150, clamp(rain));
    for (; this.runoff > 1; this.runoff--) {
      const k = r.range(0.010, 0.024);
      this.batch.put((r() * 2 - 1) * 0.7, r() * GH, k, k * r.range(1, 1.8), r.range(-0.3, 0.3), r(), r.range(0.45, 0.95), 1);
    }
    // 行进路径抹掉小水滴，再留下细碎尾迹
    for (const d of this.drops) if (Math.hypot(d.vx, d.vy) > 0.02) this.batch.put(d.x, d.y, d.s * 1.05, d.s * 1.15, 0, d.seed, 1, 1);
    this.#stamp(this.stat, this.mErase);
    for (let i = 0; i < trail.length; i += 3) this.batch.put(trail[i], trail[i + 1], trail[i + 2], trail[i + 2] * 1.3, 0, r(), 0.9);
    this.#stamp(this.stat, this.mDrop);

    // 雨刮扇形清扫
    if (this.moving) {
      const p = this.fan.attributes.position;
      const a0 = prev - dir * 0.004;
      const a1 = this.angle + dir * 0.004;
      for (let i = 0; i <= this.fanN; i++) {
        const a = lerp(a0, a1, i / this.fanN);
        p.setXYZ(i * 2, PIVOT[0] + Math.sin(a) * R0, PIVOT[1] + Math.cos(a) * R0, 0);
        p.setXYZ(i * 2 + 1, PIVOT[0] + Math.sin(a) * R1, PIVOT[1] + Math.cos(a) * R1, 0);
      }
      p.needsUpdate = true;
      this.r.setRenderTarget(this.stat);
      this.r.render(this.fanScene, this.cam);
    }

    // 动态层：会移动的大水滴
    this.r.setRenderTarget(this.dyn);
    this.r.setClearColor(this.zero, 0);
    this.r.clear(true, false, false);
    for (const d of this.drops) {
      const sp = Math.hypot(d.vx, d.vy);
      const st = 1 + Math.min(1.1, sp * 2.6);
      const a = sp > 0.02 ? Math.atan2(-d.vx, d.vy) : 0;
      this.batch.put(d.x, d.y, d.s, d.s * 1.12 * st, a, d.seed, 1);
    }
    this.#stamp(this.dyn, this.mDrop);
    this.r.setRenderTarget(null);
    this.#poseWiper();
    this.uF.uFilm.value = this.film * 0.7;
  }

  // ---- 雨刮几何 ----
  #wiperGeo() {
    const parts = [
      { n: 14, w: 0.0045, h: 0.011, off: 0.0065 }, // 胶条
      { n: 14, w: 0.0085, h: 0.0055, off: 0.0165 }, // 骨架
      { n: 8, w: 0.0085, h: 0.0065, off: 0.028 }, // 摆臂
      { n: 2, w: 0.019, h: 0.014, off: 0.024 }, // 转轴座
    ];
    let v = 0;
    const idx = [];
    for (const p of parts) {
      p.v = v;
      for (let i = 0; i < p.n; i++) for (let k = 0; k < 4; k++) {
        const a = v + i * 8 + k * 2;
        const b = a + 8;
        idx.push(a, b, a + 1, a + 1, b, b + 1);
      }
      v += (p.n + 1) * 8;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(v * 3), 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(v * 3), 3).setUsage(THREE.DynamicDrawUsage));
    geo.setIndex(idx);
    return { geo, parts };
  }

  #onGlass(X, Y, off, o) {
    const v = clamp(Y / GH, -0.05, 1);
    const hw = lerp(0.705, 0.585, v);
    GLASS.at(clamp(X / (2 * hw) + 0.5, 0, 1), v, o);
    o.y += 0.791 * off;
    o.z -= 0.6118 * off;
    return o;
  }

  #poseWiper() {
    const { geo, parts } = this.wiper;
    const P = geo.attributes.position.array;
    const N = geo.attributes.normal.array;
    const a = this.angle;
    const at = (r, off, o, side = 0) => this.#onGlass(PIVOT[0] + Math.sin(a) * r + Math.cos(a) * side, PIVOT[1] + Math.cos(a) * r - Math.sin(a) * side, off, o);
    parts.forEach((p, k) => {
      for (let i = 0; i <= p.n; i++) {
        const t = i / p.n;
        let r = lerp(R0, R1, t);
        let off = p.off;
        let side = 0;
        let w = p.w;
        if (k === 1) {
          r = lerp(R0 + 0.02, R1 - 0.02, t);
          off += 0.006 * Math.sin(t * Math.PI);
          w *= lerp(0.6, 1, Math.sin(t * Math.PI));
        } else if (k === 2) {
          r = lerp(0.0, (R0 + R1) / 2, t);
          off = lerp(0.03, 0.024, t) + 0.012 * Math.sin(t * Math.PI);
          side = -0.012 * Math.sin(t * Math.PI);
          w *= lerp(1.35, 0.8, t);
        } else if (k === 3) r = lerp(-0.018, 0.02, t);
        at(r, off, c0, side);
        at(r + 0.01, off, c1, side);
        T.subVectors(c1, c0).normalize();
        U.set(0, 0.791, -0.6118);
        B.crossVectors(T, U).normalize();
        U.crossVectors(B, T).normalize();
        for (let q = 0; q < 4; q++) {
          // 每条棱两个顶点，保证平直面法线
          const n0 = [B, U, B, U][q];
          const s0 = [1, 1, -1, -1][q];
          const e1 = [U, B, U, B][q];
          for (let z = 0; z < 2; z++) {
            const id = (p.v + i * 8 + q * 2 + z) * 3;
            const sz = z ? 1 : -1;
            const hn = q % 2 ? p.h : w;
            const he = q % 2 ? w : p.h;
            for (let ax = 0; ax < 3; ax++) {
              const nn = n0.getComponent(ax) * s0;
              P[id + ax] = c0.getComponent(ax) + nn * hn * 0.5 + e1.getComponent(ax) * sz * he * 0.5;
              N[id + ax] = nn;
            }
          }
        }
      }
    });
    geo.attributes.position.needsUpdate = true;
    geo.attributes.normal.needsUpdate = true;
  }

  bind(ext, w, h) {
    for (const u of [this.uF, this.uS]) {
      u.tExt.value = ext.texture;
      u.tProbe.value = ext.probe;
      u.uRes.value.set(w, h);
    }
  }
}
const c0 = new THREE.Vector3();
const c1 = new THREE.Vector3();
const T = new THREE.Vector3();
const U = new THREE.Vector3();
const B = new THREE.Vector3();
