// 材质烘焙：把成千上万的针叶、叶片、石子作为真实几何体渲染成贴图（反照率 / 法线 / 遮蔽）
import * as THREE from 'three';
import { rng, Noise, clamp, lerp, smooth, TAU } from './util.js';

const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);

// ---------------------------------------------------------------- 实例批次
export class Batch {
  constructor(geo, cap, kind = 0) {
    this.geo = geo;
    this.kind = kind;
    this.n = 0;
    this.cap = cap;
    this.a = new Float32Array(cap * 4);
    this.b = new Float32Array(cap * 4);
    this.c = new Float32Array(cap * 4);
    this.col = new Float32Array(cap * 4);
  }

  // O 原点，X/Y/Z 为已含缩放的基向量，col 线性颜色，extra 随类型含义不同
  put(O, X, Y, Z, r, g, b, extra = 0) {
    if (this.n >= this.cap) return;
    const i = this.n++ * 4;
    this.a.set([X.x, Y.x, Z.x, O.x], i);
    this.b.set([X.y, Y.y, Z.y, O.y], i);
    this.c.set([X.z, Y.z, Z.z, O.z], i);
    this.col.set([r, g, b, extra], i);
  }

  mesh(material) {
    const g = new THREE.InstancedBufferGeometry();
    g.index = this.geo.index;
    for (const k of ['position', 'normal', 'uv']) g.setAttribute(k, this.geo.attributes[k]);
    const add = (name, arr) => g.setAttribute(name, new THREE.InstancedBufferAttribute(arr.subarray(0, this.n * 4), 4));
    add('iA', this.a);
    add('iB', this.b);
    add('iC', this.c);
    add('iCol', this.col);
    g.instanceCount = this.n;
    const m = new THREE.Mesh(g, material.clone());
    m.material.uniforms.uKind.value = this.kind;
    m.frustumCulled = false;
    return m;
  }
}

// ---------------------------------------------------------------- 基础几何
export function leafGeo({ fold = 0.25, curl = 0.25, shape = 'ovate', ny = 7 } = {}) {
  const pos = [];
  const uv = [];
  const idx = [];
  const width = (t) => {
    if (shape === 'blade') return 0.5 * Math.pow(1 - t, 0.75) * (0.75 + 0.25 * smooth(0, 0.15, t));
    if (shape === 'needle') return 0.5 * (1 - t * t * 0.8);
    if (shape === 'pinna') return 0.5 * Math.pow(1 - t, 0.6) * smooth(-0.1, 0.1, t);
    const s = Math.sin(Math.PI * Math.pow(t, 0.72));
    return 0.5 * Math.pow(Math.max(s, 0), 0.8);
  };
  for (let j = 0; j <= ny; j++) {
    const t = j / ny;
    const w = width(t);
    for (let i = -1; i <= 1; i++) {
      const x = i * w;
      pos.push(x, t, -Math.abs(x) * fold - t * t * curl);
      uv.push(i * 0.5 + 0.5, t);
    }
  }
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < 2; i++) {
      const a = j * 3 + i;
      idx.push(a, a + 1, a + 3, a + 1, a + 4, a + 3);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

export function twigGeo(sides = 5) {
  const g = new THREE.CylinderGeometry(0.75, 1, 1, sides, 1, true);
  g.translate(0, 0.5, 0);
  return g;
}

export function stoneGeo(seed, detail = 2, rough = 0.34) {
  const g = new THREE.IcosahedronGeometry(1, detail);
  const N = new Noise(seed);
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const v = V().fromBufferAttribute(p, i).normalize();
    const n = N.n3(v.x * 1.4 + 7, v.y * 1.4 + 3, v.z * 1.4) * rough + N.n3(v.x * 3.1, v.y * 3.1 + 9, v.z * 3.1) * rough * 0.4;
    v.multiplyScalar(1 + n);
    p.setXYZ(i, v.x, v.y, v.z);
  }
  g.computeVertexNormals();
  // 非索引二十面体共享法线：按位置合并平滑
  const map = new Map();
  const nn = g.attributes.normal;
  const key = (i) => `${p.getX(i).toFixed(3)},${p.getY(i).toFixed(3)},${p.getZ(i).toFixed(3)}`;
  for (let i = 0; i < p.count; i++) {
    const k = key(i);
    const e = map.get(k) || V();
    e.add(V().fromBufferAttribute(nn, i));
    map.set(k, e);
  }
  for (let i = 0; i < p.count; i++) {
    const e = map.get(key(i)).clone().normalize();
    nn.setXYZ(i, e.x, e.y, e.z);
  }
  if (!g.attributes.uv) g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(p.count * 2), 2));
  return g;
}

// ---------------------------------------------------------------- 着色器
const BAKE_VERT = /* glsl */ `
in vec4 iA; in vec4 iB; in vec4 iC; in vec4 iCol;
uniform float uZ0, uZ1;
out vec2 vUv; out vec3 vN; out vec4 vC; out float vH; out vec3 vP; out vec3 vL;
void main(){
  vec4 p = vec4(position, 1.0);
  vec3 w = vec3(dot(iA, p), dot(iB, p), dot(iC, p));
  mat3 M = transpose(mat3(iA.xyz, iB.xyz, iC.xyz));
  vec3 X = M[0], Y = M[1], Z = M[2];
  // 逆转置，适配非均匀缩放
  vec3 n = X * normal.x / max(dot(X,X),1e-12) + Y * normal.y / max(dot(Y,Y),1e-12) + Z * normal.z / max(dot(Z,Z),1e-12);
  vN = normalize(n);
  vUv = uv; vC = iCol; vP = w; vL = position;
  vH = clamp((w.z - uZ0) / (uZ1 - uZ0), 0.0, 1.0);
  gl_Position = projectionMatrix * viewMatrix * vec4(w, 1.0);
}`;

const BAKE_FRAG = /* glsl */ `
precision highp float;
layout(location=0) out vec4 o0;
layout(location=1) out vec4 o1;
in vec2 vUv; in vec3 vN; in vec4 vC; in float vH; in vec3 vP; in vec3 vL;
uniform float uKind, uGround;
float h31(vec3 p){ p = fract(p*vec3(.1031,.1030,.0973)); p += dot(p, p.yxz+33.33); return fract((p.x+p.y)*p.z); }
float n3(vec3 p){ vec3 i=floor(p), f=fract(p); f=f*f*(3.-2.*f);
  return mix(mix(mix(h31(i),h31(i+vec3(1,0,0)),f.x),mix(h31(i+vec3(0,1,0)),h31(i+vec3(1,1,0)),f.x),f.y),
             mix(mix(h31(i+vec3(0,0,1)),h31(i+vec3(1,0,1)),f.x),mix(h31(i+vec3(0,1,1)),h31(i+vec3(1,1,1)),f.x),f.y),f.z); }
void main(){
  vec3 n = normalize(vN);
  vec3 c = vC.rgb;
  float rough = 0.8;
  bool back = n.z < 0.0;
  if (back) n = -n;
  if (uKind > 0.5 && uKind < 1.5) {           // 阔叶
    float x = abs(vUv.x - 0.5) * 2.0;
    float mid = 1.0 - smoothstep(0.0, 0.10, x);
    float side = smoothstep(0.35, 0.5, abs(fract((vUv.y * 7.0 - x * 1.6)) - 0.5));
    c *= 0.88 + 0.2 * side;
    c = mix(c, c * 1.5 + vec3(0.012,0.014,0.004), mid * 0.7);
    float edge = smoothstep(0.55, 1.0, x) * vC.a;
    c = mix(c, vec3(0.16,0.075,0.022), edge * 0.8);
    float spot = smoothstep(0.72, 0.8, n3(vec3(vUv * vec2(9.,13.), vC.r * 91.)));
    c = mix(c, c * vec3(0.5,0.38,0.3), spot * vC.a);
    if (back) c = c * 1.18 + vec3(0.012);
    rough = 0.45;
  } else if (uKind < 2.5 && uKind > 1.5) {    // 草叶
    float x = abs(vUv.x - 0.5) * 2.0;
    c *= 0.82 + 0.3 * x;
    c = mix(c, vC.a > 0.5 ? c * vec3(1.35,1.18,0.8) : c, smoothstep(0.45, 1.0, vUv.y));
    c *= 0.55 + 0.45 * smoothstep(0.0, 0.35, vUv.y);
    rough = 0.55;
  } else if (uKind < 3.5 && uKind > 2.5) {    // 石子
    float a = n3(vL * 3.0 + vC.rgb * 40.0), b = n3(vL * 11.0 + vC.rgb * 70.0);
    c *= 0.72 + 0.38 * a + 0.22 * b;
    rough = 0.55 + 0.3 * b;
  } else if (uKind < 4.5 && uKind > 3.5) {    // 枝条
    float a = n3(vec3(vP.xy * 160.0, vC.r * 50.0));
    c *= 0.7 + 0.6 * a;
  } else if (uKind < 5.5 && uKind > 4.5) {    // 针叶
    c *= 0.72 + 0.5 * vUv.y;
    rough = 0.6;
  } else if (uKind > 5.5) {                   // 地面底层
    rough = 0.9;
  }
  if (uGround > 0.5) { o0 = vec4(c, rough); o1 = vec4(n * 0.5 + 0.5, vH); }
  else { o0 = vec4(c, 1.0); o1 = vec4(n * 0.5 + 0.5, vH); }
}`;

const FS_VERT = /* glsl */ `out vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`;

const BACK_FRAG = /* glsl */ `
precision highp float;
layout(location=0) out vec4 o0; layout(location=1) out vec4 o1; in vec2 vUv;
uniform vec3 uBack;
void main(){ o0 = vec4(uBack, 0.0); o1 = vec4(0.5, 0.5, 1.0, 0.0); }`;

// 地面底层：带起伏的泥土/沥青，可平铺
const GROUND_BASE_FRAG = /* glsl */ `
precision highp float;
layout(location=0) out vec4 o0; layout(location=1) out vec4 o1; in vec2 vUv;
uniform sampler2D tNoise; uniform vec3 uC0, uC1; uniform float uH0, uAmp, uTile, uRough;
float H(vec2 u){ return texture(tNoise, u).r * 0.55 + texture(tNoise, u * 3.0 + 0.3).g * 0.3 + texture(tNoise, u * 8.0).r * 0.15; }
void main(){
  float e = 1.0 / 1024.0;
  float h = H(vUv), hx = H(vUv + vec2(e,0.)), hy = H(vUv + vec2(0.,e));
  vec3 n = normalize(vec3(-(hx-h) * uAmp / (e*uTile), -(hy-h) * uAmp / (e*uTile), 1.0));
  float m = texture(tNoise, vUv * 2.0 + 0.7).g, f = texture(tNoise, vUv * 16.0).a;
  vec3 c = mix(uC0, uC1, smoothstep(0.35, 0.65, m)) * (0.75 + 0.5 * f);
  o0 = vec4(c, uRough); o1 = vec4(n * 0.5 + 0.5, clamp(uH0 + (h - 0.5) * 0.5, 0.0, 1.0));
}`;

// 由高度推算遮蔽，写出最终贴图
const FINISH_FRAG = /* glsl */ `
precision highp float;
layout(location=0) out vec4 o0; layout(location=1) out vec4 o1; in vec2 vUv;
uniform sampler2D t0, t1; uniform vec2 uPx; uniform float uGround, uAo;
void main(){
  vec4 a = texture(t0, vUv), b = texture(t1, vUv);
  float h = b.a, occ = 0.0, wsum = 0.0;
  for (int r = 0; r < 3; r++) {
    float R = r == 0 ? 2.5 : r == 1 ? 7.0 : 18.0;
    for (int i = 0; i < 12; i++) {
      float t = (float(i) + float(r) * 0.37) * 0.5236;
      vec2 u = vUv + vec2(cos(t), sin(t)) * R * uPx;
      vec4 q = texture(t1, u);
      float cover = uGround > 0.5 ? 1.0 : texture(t0, u).a;
      float d = max(q.a - h, 0.0) * cover;
      occ += clamp(d * uAo / (1.0 + float(r) * 0.8), 0.0, 1.0); wsum += 1.0;
    }
  }
  float ao = clamp(1.0 - 1.25 * occ / wsum, 0.0, 1.0);
  if (uGround > 0.5) { o0 = vec4(a.rgb * mix(0.55, 1.0, ao), h); o1 = vec4(b.xy, ao, a.a); }
  else { o0 = a; o1 = vec4(b.xyz, ao); }
}`;

// 树皮
const BARK_FRAG = /* glsl */ `
precision highp float;
layout(location=0) out vec4 o0; layout(location=1) out vec4 o1; in vec2 vUv;
uniform sampler2D tNoise;
float H(vec2 u){
  vec2 w = vec2(texture(tNoise, u * vec2(1.,1.)).r, texture(tNoise, u * vec2(1.,1.) + .4).g) - .5;
  float r1 = abs(texture(tNoise, vec2(u.x * 3.0, u.y * 1.0) + w * vec2(.12,.05)).r - .5) * 2.;
  float r2 = abs(texture(tNoise, vec2(u.x * 5.0, u.y * 2.0) + w * vec2(.1,.03) + .3).g - .5) * 2.;
  float plate = smoothstep(.02, .32, min(r1 * 1.1, r2 * 1.35));
  return plate * .8 + .2 * texture(tNoise, u * vec2(6., 5.)).a;
}
void main(){
  vec2 e = vec2(1./512., 1./1024.);
  float h = H(vUv), hx = H(vUv + vec2(e.x, 0.)), hy = H(vUv + vec2(0., e.y));
  vec3 n = normalize(vec3(-(hx - h) * 3.2, -(hy - h) * 3.2, 1.));
  float v = texture(tNoise, vUv * vec2(2., 1.) + .15).r;
  vec3 c = mix(vec3(.018,.013,.010), mix(vec3(.105,.078,.058), vec3(.15,.125,.10), v), h);
  o0 = vec4(c, h); o1 = vec4(n.xy * .5 + .5, mix(.35, 1., h), .85);
}`;

// ---------------------------------------------------------------- 烘焙器
export class Baker {
  constructor(renderer) {
    this.r = renderer;
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2));
    this.quad.frustumCulled = false;
    this.qs = new THREE.Scene();
    this.qs.add(this.quad);
    this.qc = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    this.noise = makeNoiseTexture();
    this.mat = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: BAKE_VERT,
      fragmentShader: BAKE_FRAG,
      side: THREE.DoubleSide,
      uniforms: { uKind: { value: 0 }, uGround: { value: 0 }, uZ0: { value: -0.5 }, uZ1: { value: 0.5 } },
    });
  }

  fs(frag, uniforms) {
    return new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: FS_VERT, fragmentShader: frag, uniforms, depthTest: false, depthWrite: false,
    });
  }

  pass(mat, target) {
    this.quad.material = mat;
    this.r.setRenderTarget(target);
    this.r.render(this.qs, this.qc);
  }

  static target(w, h, { mips = true, repeat = false, samples = 0, aniso = 8 } = {}) {
    const rt = new THREE.WebGLRenderTarget(w, h, { count: 2, samples, depthBuffer: true, generateMipmaps: mips });
    rt.textures.forEach((t, i) => {
      t.format = THREE.RGBAFormat;
      t.type = THREE.UnsignedByteType;
      t.colorSpace = i === 0 ? THREE.SRGBColorSpace : THREE.NoColorSpace;
      t.generateMipmaps = mips;
      t.minFilter = mips ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter;
      t.magFilter = THREE.LinearFilter;
      t.wrapS = t.wrapT = repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
      t.anisotropy = mips ? aniso : 1;
    });
    return rt;
  }

  // 渲染一组批次到贴图；view 为正交范围
  capture(batches, { px, z0, z1, x0, x1, y0, y1, ground, base, back, ao = 6, target, cell }) {
    const r = this.r;
    const tmp = Baker.target(px, px, { mips: false, repeat: ground, samples: 4 });
    const scene = new THREE.Scene();
    const cam = new THREE.OrthographicCamera(x0, x1, y1, y0, -50, 50);
    cam.position.set(0, 0, 10);
    cam.updateMatrixWorld();
    r.setRenderTarget(tmp);
    r.setClearColor(0x000000, 0);
    r.autoClear = false;
    r.clear(true, true, false);
    if (ground) this.pass(this.fs(GROUND_BASE_FRAG, base), tmp);
    else this.pass(this.fs(BACK_FRAG, { uBack: { value: back } }), tmp);
    for (const b of batches) {
      if (!b.n) continue;
      const m = b.mesh(this.mat);
      m.material.uniforms.uGround.value = ground ? 1 : 0;
      m.material.uniforms.uZ0.value = z0;
      m.material.uniforms.uZ1.value = z1;
      scene.add(m);
    }
    r.setRenderTarget(tmp);
    r.render(scene, cam);
    // 写入最终目标（可为图集单元）
    if (cell) {
      target.viewport.set(...cell);
      target.scissor.set(...cell);
      target.scissorTest = true;
    }
    this.pass(
      this.fs(FINISH_FRAG, {
        t0: { value: tmp.textures[0] }, t1: { value: tmp.textures[1] },
        uPx: { value: new THREE.Vector2(1 / px, 1 / px) }, uGround: { value: ground ? 1 : 0 }, uAo: { value: ao },
      }),
      target,
    );
    if (cell) {
      target.scissorTest = false;
      target.viewport.set(0, 0, target.width, target.height);
    }
    r.setRenderTarget(null);
    tmp.dispose();
    scene.traverse((o) => {
      if (o.isMesh) {
        o.geometry.dispose();
        o.material.dispose();
      }
    });
  }

  bark() {
    const rt = Baker.target(512, 1024, { repeat: true });
    this.pass(this.fs(BARK_FRAG, { tNoise: { value: this.noise } }), rt);
    this.r.setRenderTarget(null);
    return rt;
  }
}

export function makeNoiseTexture(size = 512) {
  const A = new Noise(101);
  const B = new Noise(202);
  const C = new Noise(303);
  const r = rng(5);
  const cells = 14;
  const pts = [];
  for (let i = 0; i < cells * cells; i++) pts.push([r(), r()]);
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const v = y / size;
      const i = (y * size + x) * 4;
      data[i] = clamp(0.5 + 0.62 * A.fbm2(u * 4, v * 4, 6, 4)) * 255;
      data[i + 1] = clamp(0.5 + 0.62 * B.fbm2(u * 8, v * 8, 5, 8)) * 255;
      // 细胞边缘距离（裂缝）
      const wx = u + 0.012 * C.n2(u * 24, v * 24, 24);
      const wy = v + 0.012 * C.n2(u * 24 + 7, v * 24, 24);
      const cx = Math.floor(wx * cells);
      const cy = Math.floor(wy * cells);
      let d1 = 9;
      let d2 = 9;
      for (let a = -1; a <= 1; a++) {
        for (let b = -1; b <= 1; b++) {
          const qx = (((cx + a) % cells) + cells) % cells;
          const qy = (((cy + b) % cells) + cells) % cells;
          const p = pts[qy * cells + qx];
          const d = Math.hypot(cx + a + p[0] - wx * cells, cy + b + p[1] - wy * cells);
          if (d < d1) {
            d2 = d1;
            d1 = d;
          } else if (d < d2) d2 = d;
        }
      }
      data[i + 2] = clamp((d2 - d1) * 1.6) * 255;
      data[i + 3] = clamp(0.5 + 0.75 * C.fbm2(u * 48, v * 48, 3, 48, 0.6)) * 255;
    }
  }
  const t = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.magFilter = THREE.LinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = 8;
  t.needsUpdate = true;
  return t;
}

// 64² 蓝噪声：void-and-cluster，R/G 两个独立通道
export function makeBlueNoise(n = 64) {
  const N = n * n;
  const K = new Float32Array(N);
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const dx = Math.min(x, n - x);
      const dy = Math.min(y, n - y);
      K[y * n + x] = Math.exp(-(dx * dx + dy * dy) / (2 * 1.7 * 1.7));
    }
  }
  const gen = (seed) => {
    const r = rng(seed);
    const E = new Float32Array(N);
    const on = new Uint8Array(N);
    const splat = (p, sg) => {
      const px = p % n;
      const py = (p / n) | 0;
      for (let y = -6; y <= 6; y++) {
        const yy = (py + y + n) % n;
        const ky = ((y + n) % n) * n;
        for (let x = -6; x <= 6; x++) E[yy * n + ((px + x + n) % n)] += sg * K[ky + ((x + n) % n)];
      }
    };
    const pick = (want, sign) => {
      let best = -1;
      let bv = 1e9;
      for (let i = 0; i < N; i++) {
        if (on[i] !== want) continue;
        const v = sign * E[i];
        if (v < bv) {
          bv = v;
          best = i;
        }
      }
      return best;
    };
    const m0 = Math.floor(N * 0.1);
    for (let k = 0; k < m0; k++) {
      let p = Math.floor(r() * N);
      while (on[p]) p = (p + 1) % N;
      on[p] = 1;
      splat(p, 1);
    }
    for (let k = 0; k < 600; k++) {
      const c = pick(1, -1);
      on[c] = 0;
      splat(c, -1);
      const v = pick(0, 1);
      on[v] = 1;
      splat(v, 1);
      if (v === c) break;
    }
    const rank = new Float32Array(N);
    const on0 = on.slice();
    const E0 = E.slice();
    for (let k = m0 - 1; k >= 0; k--) {
      const c = pick(1, -1);
      on[c] = 0;
      splat(c, -1);
      rank[c] = k;
    }
    on.set(on0);
    E.set(E0);
    for (let k = m0; k < N; k++) {
      const v = pick(0, 1);
      on[v] = 1;
      splat(v, 1);
      rank[v] = k;
    }
    return rank;
  };
  const a = gen(3);
  const b = gen(8);
  const d = new Uint8Array(N * 4);
  for (let i = 0; i < N; i++) {
    d[i * 4] = ((a[i] + 0.5) / N) * 256;
    d[i * 4 + 1] = ((b[i] + 0.5) / N) * 256;
    d[i * 4 + 3] = 255;
  }
  const t = new THREE.DataTexture(d, n, n, THREE.RGBAFormat);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.minFilter = t.magFilter = THREE.NearestFilter;
  t.needsUpdate = true;
  return t;
}

// ---------------------------------------------------------------- 地面材质
const X = V();
const Y = V();
const Z = V();
const O = V();
const Q = new THREE.Quaternion();
const E = new THREE.Euler();

function putRot(b, x, y, z, ex, ey, ez, sx, sy, sz, r, g, bl, extra) {
  Q.setFromEuler(E.set(ex, ey, ez));
  X.set(sx, 0, 0).applyQuaternion(Q);
  Y.set(0, sy, 0).applyQuaternion(Q);
  Z.set(0, 0, sz).applyQuaternion(Q);
  b.put(O.set(x, y, z), X, Y, Z, r, g, bl, extra);
}

// 在 [0,T)² 内平铺：靠边的实例在对侧复制一份
function wrapPut(T, x, y, rad, fn) {
  const xs = [0];
  const ys = [0];
  if (x < rad) xs.push(T);
  if (x > T - rad) xs.push(-T);
  if (y < rad) ys.push(T);
  if (y > T - rad) ys.push(-T);
  for (const a of xs) for (const b of ys) fn(x + a, y + b);
}

export function bakeGrounds(bk, px = 1024) {
  const out = {};
  const N = new Noise(55);
  const st = [stoneGeo(1, 1), stoneGeo(2, 1), stoneGeo(3, 2, 0.42), stoneGeo(4, 2, 0.42)];
  const base = (o) => ({
    tNoise: { value: bk.noise }, uC0: { value: V(...o.c0) }, uC1: { value: V(...o.c1) },
    uH0: { value: o.h0 }, uAmp: { value: o.amp }, uTile: { value: o.tile }, uRough: { value: o.rough },
  });

  { // 沥青：骨料 + 沥青胶结料
    const T = 1.5;
    const r = rng(11);
    const b = [new Batch(st[0], 30000, 3), new Batch(st[1], 30000, 3)];
    for (let i = 0; i < 36000; i++) {
      const s = 0.0024 + 0.0044 * Math.pow(r(), 2.2);
      const x = r() * T;
      const y = r() * T;
      const v = r();
      let c = v < 0.72 ? lerp(0.085, 0.16, r()) : v < 0.93 ? lerp(0.04, 0.07, r()) : lerp(0.22, 0.34, r());
      const warm = r();
      const rot = [r() * 6, r() * 6, r() * 6];
      wrapPut(T, x, y, s * 1.6, (a, q) => putRot(b[i & 1], a, q, -s * 0.35 - r() * s * 0.3, ...rot, s, s, s * 0.8,
        c * lerp(0.98, 1.1, warm), c * lerp(0.99, 1.02, warm), c * lerp(1.03, 0.9, warm)));
    }
    out.asphalt = Baker.target(px, px, { repeat: true });
    out.asphalt.tile = T;
    bk.capture(b, {
      px: px * 2, x0: 0, x1: T, y0: 0, y1: T, z0: -0.01, z1: 0.006, ground: true, ao: 5,
      base: base({ c0: [0.018, 0.018, 0.019], c1: [0.03, 0.03, 0.031], h0: 0.28, amp: 0.002, tile: T, rough: 0.7 }), target: out.asphalt,
    });
  }

  { // 泥砾：黄褐色泥浆里半埋的碎石
    const T = 2.4;
    const r = rng(12);
    const b = [new Batch(st[2], 16000, 3), new Batch(st[3], 16000, 3)];
    for (let i = 0; i < 15000; i++) {
      const s = 0.004 + 0.026 * Math.pow(r(), 4.2);
      const x = r() * T;
      const y = r() * T;
      const m = N.fbm2((x / T) * 5, (y / T) * 5, 3, 5);
      if (r() > 0.55 + m * 0.7) continue;
      const v = r();
      const c = v < 0.55 ? [0.27, 0.215, 0.145] : v < 0.82 ? [0.2, 0.185, 0.165] : v < 0.94 ? [0.11, 0.1, 0.09] : [0.42, 0.38, 0.31];
      const k = lerp(0.72, 1.2, r());
      const rot = [r() * 6, r() * 6, r() * 6];
      const bury = r.range(-0.55, 0.25) * s;
      wrapPut(T, x, y, s * 1.6, (a, q) => putRot(b[i & 1], a, q, bury, ...rot, s, s * r.range(0.75, 1), s * 0.75, c[0] * k, c[1] * k, c[2] * k));
    }
    out.gravel = Baker.target(px, px, { repeat: true });
    out.gravel.tile = T;
    bk.capture(b, {
      px: px * 2, x0: 0, x1: T, y0: 0, y1: T, z0: -0.02, z1: 0.026, ground: true, ao: 5,
      base: base({ c0: [0.21, 0.155, 0.092], c1: [0.29, 0.225, 0.14], h0: 0.36, amp: 0.02, tile: T, rough: 0.8 }), target: out.gravel,
    });
  }

  { // 林地：腐殖土 + 针叶 + 落叶 + 枯枝 + 苔藓
    const T = 2.4;
    const r = rng(13);
    const needle = new Batch(leafGeo({ shape: 'needle', ny: 2, fold: 0, curl: 0.05 }), 40000, 5);
    const leaf = new Batch(leafGeo({ fold: 0.3, curl: 0.3 }), 2600, 1);
    const moss = new Batch(st[0], 26000, 3);
    const twig = new Batch(twigGeo(6), 900, 4);
    for (let i = 0; i < 21000; i++) {
      const x = r() * T;
      const y = r() * T;
      const m = N.fbm2((x / T) * 4 + 0.2, (y / T) * 4, 4, 4);
      if (m < 0.03 + r() * 0.2) continue;
      const s = r.range(0.005, 0.012);
      const g = r.range(0.65, 1.25);
      const h = clamp((m - 0.05) * 0.06, 0, 0.018);
      wrapPut(T, x, y, 0.02, (a, q) => putRot(moss, a, q, h - 0.004, r() * 6, r() * 6, 0, s, s, s, 0.052 * g, 0.074 * g, 0.018 * g));
    }
    const nc = [[0.17, 0.085, 0.04], [0.12, 0.06, 0.03], [0.21, 0.125, 0.06], [0.08, 0.05, 0.03]];
    for (let i = 0; i < 30000; i++) {
      const c = r.pick(nc);
      const k = r.range(0.7, 1.25);
      const L = r.range(0.013, 0.024);
      wrapPut(T, r() * T, r() * T, 0.03, (a, q) => putRot(needle, a, q, r.range(0.001, 0.009), r.range(-0.25, 0.25), r.range(-0.5, 0.5), r() * TAU, 0.0017, L, L, c[0] * k, c[1] * k, c[2] * k));
    }
    const lc = [[0.19, 0.095, 0.035], [0.26, 0.16, 0.05], [0.13, 0.07, 0.035], [0.33, 0.23, 0.05], [0.16, 0.14, 0.04]];
    for (let i = 0; i < 900; i++) {
      const c = r.pick(lc);
      const k = r.range(0.65, 1.2);
      const L = r.range(0.035, 0.075);
      const w = L * r.range(0.5, 0.75);
      wrapPut(T, r() * T, r() * T, 0.08, (a, q) => putRot(leaf, a, q, r.range(0.006, 0.016), r.range(-0.35, 0.35), r.range(-0.4, 0.4), r() * TAU, w, L, L * r.sign(), c[0] * k, c[1] * k, c[2] * k, 0.9));
    }
    for (let i = 0; i < 170; i++) {
      const L = r.range(0.06, 0.3);
      const k = r.range(0.6, 1.2);
      wrapPut(T, r() * T, r() * T, 0.3, (a, q) => putRot(twig, a, q, r.range(0.004, 0.012), r.range(-0.06, 0.06), 0, r() * TAU, r.range(0.0015, 0.004), L, 0.003, 0.11 * k, 0.085 * k, 0.062 * k));
    }
    out.litter = Baker.target(px, px, { repeat: true });
    out.litter.tile = T;
    bk.capture([moss, needle, leaf, twig], {
      px: px * 2, x0: 0, x1: T, y0: 0, y1: T, z0: -0.02, z1: 0.028, ground: true, ao: 6,
      base: base({ c0: [0.03, 0.02, 0.012], c1: [0.055, 0.037, 0.021], h0: 0.3, amp: 0.022, tile: T, rough: 0.9 }), target: out.litter,
    });
  }

  { // 草皮：俯视的短草与枯草
    const T = 2.0;
    const r = rng(14);
    const blade = new Batch(leafGeo({ shape: 'blade', ny: 5, fold: 0.3, curl: 0.5 }), 60000, 2);
    for (let i = 0; i < 42000; i++) {
      const x = r() * T;
      const y = r() * T;
      const m = N.fbm2((x / T) * 4, (y / T) * 4 + 0.5, 4, 4);
      const dry = r() < clamp(0.32 + m * 0.9);
      const c = dry ? [0.24, 0.185, 0.085] : r() < 0.5 ? [0.075, 0.105, 0.026] : [0.105, 0.13, 0.036];
      const k = r.range(0.6, 1.25);
      const L = r.range(0.035, 0.1);
      const tilt = r.range(0.25, 1.15);
      const yaw = r() * TAU;
      wrapPut(T, x, y, 0.1, (a, q) => {
        // 叶片从地面斜向上：Y 为叶长方向
        const cy = Math.cos(yaw);
        const sy = Math.sin(yaw);
        const ct = Math.cos(tilt);
        const sn = Math.sin(tilt);
        X.set(-sy, cy, 0).multiplyScalar(r.range(0.0035, 0.007));
        Y.set(cy * ct, sy * ct, sn).multiplyScalar(L);
        Z.set(-cy * sn, -sy * sn, ct).multiplyScalar(L);
        blade.put(O.set(a, q, 0), X, Y, Z, c[0] * k, c[1] * k, c[2] * k, dry ? 1 : 0);
      });
    }
    out.grass = Baker.target(px, px, { repeat: true });
    out.grass.tile = T;
    bk.capture([blade], {
      px: px * 2, x0: 0, x1: T, y0: 0, y1: T, z0: -0.02, z1: 0.085, ground: true, ao: 6,
      base: base({ c0: [0.03, 0.024, 0.014], c1: [0.06, 0.05, 0.026], h0: 0.15, amp: 0.02, tile: T, rough: 0.9 }), target: out.grass,
    });
  }
  out.bark = bk.bark();
  return out;
}

// ---------------------------------------------------------------- 植被图集
// 4×2 单元：0 云杉枝A 1 云杉枝B 2 阔叶A 3 阔叶B 4 蕨叶 5 青草 6 枯草 7 左半:枯枝 右半:杂草
export const ATLAS_COLS = 4;
export const ATLAS_ROWS = 2;

const tangentFrame = (dir, out) => {
  // 给定枝条方向，构造任意正交基
  out.d.copy(dir).normalize();
  out.u.set(0, 0, 1);
  if (Math.abs(out.d.z) > 0.93) out.u.set(1, 0, 0);
  out.s.crossVectors(out.d, out.u).normalize();
  out.u.crossVectors(out.s, out.d).normalize();
  return out;
};

export function bakeFlora(bk, cellPx = 1024) {
  const atlas = Baker.target(cellPx * ATLAS_COLS, cellPx * ATLAS_ROWS, { aniso: 4 });
  const cellRect = (i) => [(i % ATLAS_COLS) * cellPx, Math.floor(i / ATLAS_COLS) * cellPx, cellPx, cellPx];
  const F = { d: V(), u: V(), s: V() };
  const needleG = leafGeo({ shape: 'needle', ny: 2, fold: 0, curl: 0.08 });
  const twigG = twigGeo(5);
  const px = Math.min(2048, cellPx * 2);

  // ---- 云杉枝
  const spruce = (seed, opt) => {
    const r = rng(seed);
    const nd = new Batch(needleG, 90000, 5);
    const tw = new Batch(twigG, 6000, 4);
    const P = V();
    const D = V();
    const cloth = (p0, dir, len, rad, tone, dens, tipLight) => {
      // 沿一段小枝铺针叶
      const steps = Math.max(2, Math.floor(len / 0.03));
      const seg = len / steps;
      P.copy(p0);
      D.copy(dir);
      for (let k = 0; k < steps; k++) {
        const t = k / steps;
        tangentFrame(D, F);
        const w = rad * (1 - 0.6 * t);
        tw.put(P, X.copy(F.s).multiplyScalar(w), Y.copy(F.d).multiplyScalar(seg * 1.05), Z.copy(F.u).multiplyScalar(w), 0.10, 0.062, 0.036);
        const cnt = Math.round(seg * dens);
        for (let q = 0; q < cnt; q++) {
          const f = (q + r()) / cnt;
          const az = r() * TAU;
          const spread = r.range(0.62, 1.12);
          const L = opt.needle * r.range(0.75, 1.15) * (1 - 0.25 * t);
          const ca = Math.cos(az);
          const sa = Math.sin(az) * 0.8 + 0.12;
          const c = Math.cos(spread);
          const s = Math.sin(spread);
          Y.set(0, 0, 0).addScaledVector(F.d, c).addScaledVector(F.s, s * ca).addScaledVector(F.u, s * sa).normalize();
          X.crossVectors(Y, Z.set(0, 0, 1)).normalize().multiplyScalar(0.0023);
          if (X.lengthSq() < 1e-9) X.set(0.0023, 0, 0);
          Z.crossVectors(X, Y).normalize();
          // 法线取枝条径向，形成圆柱感
          Z.multiplyScalar(0.55).addScaledVector(F.s, ca * 0.6).addScaledVector(F.u, sa * 0.6).normalize();
          if (Z.z < 0) Z.multiplyScalar(-1);
          const k2 = tone * r.range(0.7, 1.3) * (1 + tipLight * smooth(0.55, 1, t + f / steps));
          O.copy(P).addScaledVector(F.d, seg * f);
          nd.put(O, X, Y.multiplyScalar(L), Z.multiplyScalar(L), 0.034 * k2, 0.055 * k2, 0.021 * k2, 0);
        }
        P.addScaledVector(D, seg);
        D.addScaledVector(opt.bend, seg).normalize();
      }
    };
    const main = V(0, -0.49, 0);
    const mdir = V(0.02, 1, 0);
    const N = 46;
    let side = 1;
    for (let k = 0; k < N; k++) {
      const t = k / N;
      const p = V(main.x + Math.sin(t * 3) * 0.012, main.y + t * 0.93, -0.05 * t * t);
      if (k % 2 === 0) {
        tangentFrame(mdir, F);
        tw.put(p, X.copy(F.s).multiplyScalar(0.0065 * (1 - 0.8 * t)), Y.set(0, 0.043, 0), Z.copy(F.u).multiplyScalar(0.0065 * (1 - 0.8 * t)), 0.12, 0.075, 0.045);
      }
      cloth(p, mdir, 0.021, 0.001, 0.9, 900, 0.2);
      if (t < opt.bare) continue;
      side = -side;
      if (r() < opt.gap) continue;
      const ang = r.range(0.75, 1.05) * (1 - 0.25 * t);
      const len = (0.43 * Math.pow(1 - t, 0.8) + 0.035) * r.range(0.72, 1.08) * smooth(-0.25, 0.22, t);
      const d = V(Math.sin(ang) * side, Math.cos(ang), r.range(-0.3, 0.12)).normalize();
      const tone = r.range(0.72, 1.2);
      cloth(p, d, len, 0.0028, tone, opt.dens, 0.75);
      // 三级小枝
      const m = Math.floor(len / 0.05);
      for (let q = 1; q < m; q++) {
        if (r() < 0.12) continue;
        const f = q / m;
        const pp = p.clone().addScaledVector(d, len * f);
        const s2 = q % 2 ? 1 : -1;
        const a2 = Math.atan2(d.x, d.y) + s2 * r.range(0.65, 0.95);
        const d2 = V(Math.sin(a2), Math.cos(a2), r.range(-0.45, 0.25)).normalize();
        cloth(pp, d2, r.range(0.05, 0.1) * (1.25 - f * 0.7), 0.0016, tone * r.range(0.85, 1.15), opt.dens, 0.85);
      }
    }
    return [tw, nd];
  };
  const view = { x0: -0.5, x1: 0.5, y0: -0.5, y1: 0.5, z0: -0.16, z1: 0.12, px, target: atlas };
  bk.capture(spruce(21, { needle: 0.024, dens: 980, gap: 0.02, bare: 0.03, bend: V(0, 0.25, -0.35) }), {
    ...view, back: V(0.034, 0.05, 0.021), ao: 5, cell: cellRect(0),
  });
  bk.capture(spruce(35, { needle: 0.022, dens: 800, gap: 0.14, bare: 0.1, bend: V(0, 0.1, -0.7) }), {
    ...view, back: V(0.034, 0.05, 0.021), ao: 5, cell: cellRect(1),
  });

  // ---- 阔叶小枝：主枝 + 互生侧枝，叶片近似排在一个平面里，留出大量空隙
  const spray = (seed, opt) => {
    const r = rng(seed);
    const lf = new Batch(leafGeo({ fold: 0.26, curl: 0.24 }), 4000, 1);
    const tw = new Batch(twigG, 2600, 4);
    const leaf = (p, a, L) => {
      if (Math.abs(p.x + Math.sin(a) * L) > 0.485 || p.y + Math.cos(a) * L > 0.485 || p.y + Math.cos(a) * L < -0.47) return;
      const Ld = V(Math.sin(a), Math.cos(a), r.range(-0.55, 0.35)).normalize();
      const n = V(r.range(-0.62, 0.62), r.range(-0.4, 0.7), r.range(0.45, 1)).normalize();
      const sx = V().crossVectors(Ld, n).normalize();
      n.crossVectors(sx, Ld).normalize();
      const u = r();
      let c;
      if (u < opt.autumn * 0.18) c = [0.2, 0.1, 0.035];
      else if (u < opt.autumn) c = [0.2, 0.185, 0.045];
      else if (u < opt.autumn + 0.42) c = [0.1, 0.135, 0.034];
      else c = [0.062, 0.096, 0.027];
      const k = r.range(0.7, 1.28);
      lf.put(p.clone(), sx.multiplyScalar(L * opt.ratio * r.range(0.85, 1.12)), Ld.multiplyScalar(L), n.multiplyScalar(L), c[0] * k, c[1] * k, c[2] * k, r() < 0.35 ? r.range(0.2, 1) : 0.08);
    };
    const twig = (p0, a0, len, rad, depth) => {
      const n = Math.max(2, Math.round(len / opt.node));
      const seg = len / n;
      let a = a0;
      const p = p0.clone();
      let sd = r.sign();
      for (let k = 0; k < n; k++) {
        const t = k / n;
        const d = V(Math.sin(a), Math.cos(a), r.range(-0.12, 0.12)).normalize();
        const w = rad * (1 - 0.75 * t);
        tw.put(p.clone(), X.set(d.y, -d.x, 0).multiplyScalar(w), Y.copy(d).multiplyScalar(seg * 1.06), Z.set(0, 0, w), 0.095, 0.066, 0.042);
        p.addScaledVector(d, seg);
        a += r.range(-0.13, 0.13);
        sd = -sd;
        const L = opt.size * r.range(0.72, 1.18) * (1 - 0.25 * t);
        if (depth < opt.depth && t < 0.82 && r() < opt.branch) twig(p, a + sd * r.range(0.65, 1.0), len * r.range(0.4, 0.62) * (1.1 - 0.6 * t), rad * 0.62, depth + 1);
        else if (t > 0.08 || depth) leaf(p, a + sd * r.range(0.6, 1.25), L);
        if (depth && r() < opt.twin) leaf(p, a - sd * r.range(0.6, 1.25), L * 0.9);
      }
      leaf(p, a + r.range(-0.2, 0.2), opt.size * 1.1);
    };
    twig(V(0, -0.5, 0), r.range(-0.06, 0.06), 0.9, 0.0068, 0);
    twig(V(0, -0.34, 0.02), 0.62, 0.55, 0.005, 1);
    twig(V(0, -0.3, -0.02), -0.66, 0.55, 0.005, 1);
    return [tw, lf];
  };
  bk.capture(spray(41, { size: 0.125, ratio: 0.6, node: 0.072, depth: 2, autumn: 0.07, branch: 0.6, twin: 0.35 }), {
    ...view, z0: -0.2, z1: 0.16, back: V(0.08, 0.105, 0.03), ao: 4, cell: cellRect(2),
  });
  bk.capture(spray(58, { size: 0.078, ratio: 0.74, node: 0.046, depth: 2, autumn: 0.2, branch: 0.52, twin: 0.45 }), {
    ...view, z0: -0.2, z1: 0.16, back: V(0.115, 0.12, 0.032), ao: 4, cell: cellRect(3),
  });

  { // ---- 蕨叶
    const r = rng(61);
    const lf = new Batch(leafGeo({ shape: 'pinna', fold: 0.15, curl: 0.25, ny: 5 }), 6000, 2);
    const tw = new Batch(twigG, 200, 4);
    const n = 34;
    for (let k = 0; k < n; k++) {
      const t = k / n;
      const y = -0.49 + t * 0.96;
      const xx = Math.sin(t * 2.6) * 0.02;
      tw.put(V(xx, y, 0), X.set(0.0042 * (1 - 0.85 * t), 0, 0), Y.set(0, 0.031, 0), Z.set(0, 0, 0.004), 0.12, 0.10, 0.035);
      if (t < 0.13) continue;
      const len = 0.47 * Math.pow(Math.sin(Math.PI * Math.pow(clamp((t - 0.08) / 0.93), 0.62)), 0.9) * r.range(0.9, 1.05) + 0.012;
      for (const sg of [-1, 1]) {
        const a = lerp(1.32, 0.95, t) + r.range(-0.08, 0.08);
        const pd = V(Math.sin(a) * sg, Math.cos(a), r.range(-0.2, 0.1)).normalize();
        const m = Math.max(3, Math.floor(len / 0.021));
        const old = smooth(0.45, 1.1, r() * 0.6 + t * 0.5) * 0.8;
        for (let q = 0; q < m; q++) {
          const f = q / m;
          const pp = V(xx, y, 0).addScaledVector(pd, len * f);
          const l2 = 0.062 * (1 - f * 0.86) * Math.min(1, len * 4) + 0.006;
          for (const s2 of [-1, 1]) {
            const a2 = Math.atan2(pd.x, pd.y) + s2 * 1.05;
            const d2 = V(Math.sin(a2), Math.cos(a2), r.range(-0.3, 0.2)).normalize();
            const nn = V(r.range(-0.3, 0.3), r.range(-0.2, 0.4), 1).normalize();
            const sx = V().crossVectors(d2, nn).normalize();
            nn.crossVectors(sx, d2).normalize();
            const kk = r.range(0.75, 1.2);
            const c = [lerp(0.095, 0.27, old), lerp(0.135, 0.15, old), lerp(0.03, 0.035, old)];
            lf.put(pp, sx.multiplyScalar(0.021), d2.multiplyScalar(l2), nn.multiplyScalar(l2), c[0] * kk, c[1] * kk, c[2] * kk, 0);
          }
        }
      }
    }
    bk.capture([tw, lf], { ...view, z0: -0.12, z1: 0.08, back: V(0.13, 0.14, 0.035), ao: 4, cell: cellRect(4) });
  }

  // ---- 草丛
  const grass = (seed, dryness, count, seeds) => {
    const r = rng(seed);
    const hd = new Batch(leafGeo({ shape: 'needle', ny: 2, fold: 0, curl: 0 }), 4000, 5);
    const tw = new Batch(twigG, 1200, 4);
    for (let i = 0; i < count; i++) {
      const x0 = r.gauss() * 0.17;
      const lean = x0 * 0.9 + r.gauss() * 0.24;
      const H = r.range(0.32, 0.93) * (1 - Math.abs(x0) * 0.9);
      const w = r.range(0.0065, 0.014);
      const dry = r() < dryness;
      const c = dry ? [0.27, 0.205, 0.1] : r() < 0.5 ? [0.085, 0.125, 0.03] : [0.12, 0.155, 0.045];
      const k = r.range(0.62, 1.2);
      // 叶片由多段拼成弧线
      const n = 6;
      let p = V(x0, -0.5, r.range(-0.12, 0.12));
      let a = lean * 0.4;
      const bend = lean * r.range(0.6, 2.4) + r.range(-0.25, 0.25);
      for (let q = 0; q < n; q++) {
        const t = q / n;
        const d = V(Math.sin(a), Math.cos(a), r.range(-0.08, 0.08)).normalize();
        const L = (H / n) * 1.04;
        const ww = w * Math.pow(1 - t, 0.6);
        const ww2 = w * Math.pow(Math.max(0, 1 - (q + 1) / n), 0.6);
        const sx = V(d.y, -d.x, 0).normalize();
        const nn = V(r.range(-0.6, 0.6), 0.25, 0.8).normalize();
        const kk = k * lerp(0.5, 1.12, smooth(0, 0.5, t));
        tw.put(p, X.copy(sx).multiplyScalar(ww * 0.5), Y.copy(d).multiplyScalar(L), Z.copy(nn).multiplyScalar(Math.max(ww2, 0.001) * 0.4), c[0] * kk, c[1] * kk, c[2] * kk);
        p = p.clone().addScaledVector(d, H / n);
        a += bend / n;
      }
    }
    for (let i = 0; i < seeds; i++) {
      const x0 = r.gauss() * 0.15;
      const a = x0 + r.gauss() * 0.12;
      const H = r.range(0.7, 0.96);
      const d = V(Math.sin(a), Math.cos(a), 0);
      const p = V(x0, -0.5, 0.05);
      tw.put(p, X.set(0.0018, 0, 0), Y.copy(d).multiplyScalar(H), Z.set(0, 0, 0.0018), 0.3, 0.22, 0.11);
      for (let q = 0; q < 46; q++) {
        const f = r.range(0.74, 1);
        const b = a + r.sign() * r.range(0.2, 0.75);
        const L = r.range(0.016, 0.036);
        hd.put(p.clone().addScaledVector(d, H * f), X.set(0.0032, 0, 0), Y.set(Math.sin(b), Math.cos(b), 0).multiplyScalar(L), Z.set(0, 0, 1), 0.3 * r.range(0.7, 1.2), 0.21 * r.range(0.7, 1.2), 0.11);
      }
    }
    return [tw, hd].filter((b) => b.n);
  };
  bk.capture(grass(71, 0.16, 190, 2), { ...view, z0: -0.15, z1: 0.15, back: V(0.1, 0.12, 0.035), ao: 4, cell: cellRect(5) });
  bk.capture(grass(83, 0.66, 170, 12), { ...view, z0: -0.15, z1: 0.15, back: V(0.2, 0.165, 0.075), ao: 4, cell: cellRect(6) });

  { // ---- 枯枝（左半）与杂草（右半）
    const r = rng(91);
    const tw = new Batch(twigG, 5000, 4);
    const lf = new Batch(leafGeo({ fold: 0.3, curl: 0.3 }), 1200, 1);
    const grow = (p, a, len, rad, depth) => {
      const n = 5;
      for (let q = 0; q < n; q++) {
        const d = V(Math.sin(a), Math.cos(a), r.range(-0.1, 0.1)).normalize();
        tw.put(p, X.set(d.y, -d.x, 0).multiplyScalar(rad), Y.copy(d).multiplyScalar(len / n * 1.05), Z.set(0, 0, rad), 0.1, 0.092, 0.074);
        p = p.clone().addScaledVector(d, len / n);
        if (depth < 3 && q > 0) for (const s of [-1, 1]) if (r() < 0.78) grow(p, a + s * r.range(0.45, 0.9), len * r.range(0.25, 0.45), rad * 0.55, depth + 1);
        a += r.range(-0.12, 0.12);
        rad *= 0.82;
      }
    };
    grow(V(-0.25, -0.5, 0), 0, 0.92, 0.0045, 1);
    for (let i = 0; i < 11; i++) {
      const x0 = 0.25 + r.range(-0.1, 0.1);
      let a = r.range(-0.42, 0.42);
      let p = V(x0, -0.5, r.range(-0.08, 0.08));
      const H = r.range(0.4, 0.92);
      const n = 10;
      for (let q = 0; q < n; q++) {
        const d = V(Math.sin(a) * 0.8, Math.cos(a), 0).normalize();
        tw.put(p, X.set(0.0024, 0, 0), Y.copy(d).multiplyScalar(H / n * 1.05), Z.set(0, 0, 0.0024), 0.14, 0.1, 0.04);
        for (const s of [-1, 1]) {
          const b = a + s * r.range(0.7, 1.4);
          const L = r.range(0.045, 0.085) * (1.15 - 0.6 * (q / n));
          const Ld = V(Math.sin(b), Math.cos(b) * 0.7, r.range(-0.3, 0.4)).normalize();
          const nn = V(r.range(-0.4, 0.4), 0.55, 0.7).normalize();
          const sx = V().crossVectors(Ld, nn).normalize();
          nn.crossVectors(sx, Ld).normalize();
          const old = r() < 0.2;
          const k = r.range(0.7, 1.25);
          const c = old ? [0.24, 0.13, 0.04] : [0.075, 0.115, 0.03];
          if (Math.abs(p.x + Ld.x * L - 0.25) < 0.235) lf.put(p, sx.multiplyScalar(L * 0.55), Ld.multiplyScalar(L), nn.multiplyScalar(L), c[0] * k, c[1] * k, c[2] * k, 0.4);
        }
        p = p.clone().addScaledVector(d, H / n);
        p.x = clamp(p.x, 0.03, 0.47);
        a += r.range(-0.08, 0.08);
      }
    }
    bk.capture([tw, lf], { ...view, z0: -0.15, z1: 0.15, back: V(0.1, 0.095, 0.05), ao: 4, cell: cellRect(7) });
  }
  return atlas;
}
