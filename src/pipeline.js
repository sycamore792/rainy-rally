// 渲染管线：G-buffer → 遮蔽 → 湿面反射+雾 → 时域抗锯齿 → 运动模糊 → 车外画面
import * as THREE from 'three';
import { G, COMMON, SKY_FN } from './glsl.js';

const FSV = /* glsl */ `out vec2 vUv; void main(){ vUv = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 0.0, 1.0); }`;

export const DEPTH_FN = /* glsl */ `
uniform vec2 uNF; uniform vec2 uTan; uniform vec2 uJit;
float linZ(float d){ return uNF.x * uNF.y / (uNF.y - d * (uNF.y - uNF.x)); }
vec3 viewPos(vec2 uv, float d){ float z = linZ(d); return vec3(((uv * 2.0 - 1.0) - uJit) * uTan * z, -z); }
`;

export const FOG_FN = /* glsl */ `
uniform float uFogD; uniform vec3 uFogCol;
vec3 fogColor(vec3 dir){ return uFogCol * mix(0.62, 1.32, smoothstep(-0.10, 0.22, dir.y)); }
// 近处通透、远处迅速变浓，接近雨雾里的能见度
float fogAmount(float dist){ return 1.0 - exp(-pow(dist * uFogD, 1.45)); }`;

const AO_FRAG = /* glsl */ `
precision highp float; in vec2 vUv; out vec4 o;
uniform sampler2D tDepth, tBlue; uniform vec2 uPx; uniform float uFrame, uScale;
${DEPTH_FN}
void main(){
  // 半分辨率像素中心正好落在全分辨率像素边界上，挪到像素中心避免取样抖动
  vec2 uv = vUv + 0.25 * uPx;
  float d = texture(tDepth, uv).r;
  if (d >= 1.0) { o = vec4(1.0, uNF.y, 0.0, 0.0); return; }
  vec3 P = viewPos(uv, d);
  vec2 ex = vec2(uPx.x * 0.5, 0.0), ey = vec2(0.0, uPx.y * 0.5);
  vec3 a = viewPos(uv + ex, texture(tDepth, uv + ex).r) - P, a2 = P - viewPos(uv - ex, texture(tDepth, uv - ex).r);
  vec3 b = viewPos(uv + ey, texture(tDepth, uv + ey).r) - P, b2 = P - viewPos(uv - ey, texture(tDepth, uv - ey).r);
  if (abs(a2.z) < abs(a.z)) a = a2; if (abs(b2.z) < abs(b.z)) b = b2;
  vec3 N = normalize(cross(a, b));
  float R = 1.5, R2 = R * R;
  float px = min(R * uScale / -P.z, 110.0);
  float rot = 6.2831853 * fract(texelFetch(tBlue, ivec2(mod(gl_FragCoord.xy, 64.0)), 0).r + mod(uFrame, 64.0) * 0.61803399);
  float sum = 0.0;
  for (int i = 0; i < 11; i++) {
    float t = (float(i) + 0.5) / 11.0, an = t * 6.2831853 * 5.0 + rot;
    vec2 u = uv + vec2(cos(an), sin(an)) * t * px * uPx;
    vec3 v = viewPos(u, texture(tDepth, u).r) - P;
    float vv = dot(v, v), vn = dot(v, N) - 0.015 * -P.z * 0.05 - 0.01;
    float f = max(R2 - vv, 0.0);
    sum += f * f * f * max(vn / (0.02 + vv), 0.0);
  }
  float A = max(0.0, 1.0 - sum * 1.5 * 5.0 / (R2 * R2 * R2 * 11.0));
  o = vec4(A, -P.z, 0.0, 0.0);
}`;

const RESOLVE_FRAG = /* glsl */ `
precision highp float; in vec2 vUv; out vec4 o;
uniform sampler2D tCol, tNrm, tDepth, tAO, tProbe;
uniform mat4 uP; uniform mat3 uCamR; uniform mat4 uProbeVP; uniform vec2 uPxA; uniform float uProbeK;
${COMMON} ${SKY_FN} ${DEPTH_FN} ${FOG_FN}
vec3 envBRDF(vec3 f0, float r, float nv){
  vec4 c0 = vec4(-1., -.0275, -.572, .022), c1 = vec4(1., .0425, 1.04, -.04);
  vec4 q = r * c0 + c1; float a = min(q.x * q.x, exp2(-9.28 * nv)) * q.x + q.y;
  vec2 AB = vec2(-1.04, 1.04) * a + q.zw; return f0 * AB.x + AB.y;
}
vec3 probe(vec3 dw, float rough){
#ifdef PROBE_PASS
  return skyColor(dw);
#else
  vec4 c = uProbeVP * vec4(dw, 0.0);
  vec3 f = fogColor(dw) * 0.55;
  if (c.w <= 0.0) return f;
  vec2 uv = c.xy / c.w * 0.5 + 0.5;
  vec2 e = smoothstep(vec2(0.5), vec2(0.42), abs(uv - 0.5));
  vec3 p = textureLod(tProbe, clamp(uv, 0.004, 0.996), 0.6 + rough * 4.5).rgb;
  return mix(f, p, e.x * e.y);
#endif
}
void main(){
  float d = texture(tDepth, vUv).r;
  vec4 col = texture(tCol, vUv);
  if (d >= 1.0) { o = vec4(col.rgb, 1.0); return; }
  vec3 P = viewPos(vUv, d);
  float dist = length(P);
  vec3 dw = uCamR * (P / dist);
  vec3 c = col.rgb;
#ifndef PROBE_PASS
  // 深度感知的遮蔽上采样
  float ao = 0.0, w = 0.0;
  for (int i = 0; i < 4; i++) {
    vec2 u = vUv + (vec2(float(i & 1), float(i >> 1)) - 0.5) * uPxA * 1.4;
    vec2 q = texture(tAO, u).rg; float k = 1.0 / (0.02 + abs(q.y + P.z) / (0.05 - P.z * 0.02));
    ao += q.x * k; w += k;
  }
  ao /= w;
  ao = mix(ao, 1.0, smoothstep(60.0, 140.0, dist));
  vec4 nr = texture(tNrm, vUv);
  c *= mix(0.16, 1.0, ao);
  if (col.a > 0.01) {
    vec3 N = octD(nr.xy); float rough = nr.z;
    vec3 V = -dw;
    vec2 bn = blue(gl_FragCoord.xy); float u1 = bn.x * 0.93, u2 = bn.y;
    float a = rough * rough;
    float ct = sqrt((1.0 - u1) / (1.0 + (a * a - 1.0) * u1)), st = sqrt(max(0.0, 1.0 - ct * ct));
    st *= 0.85; ct = sqrt(1.0 - st * st);
    vec3 T = normalize(cross(vec3(0., 0., 1.), N)), B = cross(N, T);
    vec3 H = normalize(T * (st * cos(6.2831853 * u2)) + B * (st * sin(6.2831853 * u2)) + N * ct);
    vec3 R = reflect(-V, H);
    if (R.y < 0.015) R = normalize(vec3(R.x, 0.015 - 0.4 * R.y, R.z));
    vec3 Rv = R * uCamR; // 世界→视图（正交阵转置）
    float t = 0.12 + 0.012 * dist, stp = (0.22 + 0.028 * dist) * (0.55 + 0.9 * blue(gl_FragCoord.yx + 23.0).x);
    vec3 hit = vec3(-1.0); float th = 0.0;
    for (int i = 0; i < 26; i++) {
      float t0 = t; t += stp; stp *= 1.27;
      vec3 q = P + Rv * t;
      if (q.z > -uNF.x || t > 420.0) break;
      vec4 k = uP * vec4(q, 1.0); vec2 uv = k.xy / k.w * 0.5 + 0.5;
      if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) break;
      float sz = linZ(texture(tDepth, uv).r), rz = -q.z;
      if (rz > sz && rz - sz < max(0.8, (t - t0) * 1.4)) {
        float lo = t0, hi = t;
        for (int j = 0; j < 4; j++) {
          float m = 0.5 * (lo + hi); vec3 qm = P + Rv * m; vec4 km = uP * vec4(qm, 1.0); vec2 um = km.xy / km.w * 0.5 + 0.5;
          if (-qm.z > linZ(texture(tDepth, um).r)) { hi = m; uv = um; } else lo = m;
        }
        hit = vec3(uv, 1.0); th = hi; break;
      }
    }
    vec3 pr = probe(R, rough) * mix(0.55, 1.0, nr.w);
    vec3 L = pr;
    if (hit.z > 0.0) {
      vec3 h = texture(tCol, hit.xy).rgb;
      h = mix(h, fogColor(R), fogAmount(dist + th));
      vec2 e = smoothstep(vec2(0.0), vec2(0.05), hit.xy) * smoothstep(vec2(1.0), vec2(0.95), hit.xy);
      L = mix(pr, h, e.x * e.y);
    }
    L = min(L, vec3(3.0));
    float nv = sat(dot(N, V));
    vec3 F = envBRDF(vec3(0.022), rough, max(nv, 0.03));
    c = c * (1.0 - F * col.a) + L * F * col.a * mix(0.5, 1.0, ao);
  }
#endif
  c = mix(c, fogColor(dw), fogAmount(dist));
  o = vec4(c, 1.0);
}`;

const TAA_FRAG = /* glsl */ `
precision highp float; in vec2 vUv; out vec4 o;
uniform sampler2D tCur, tHist, tDepth; uniform mat4 uReproj; uniform vec2 uPx, uJit; uniform float uReset;
vec3 toY(vec3 c){ return vec3(dot(c, vec3(.25,.5,.25)), dot(c, vec3(.5,0.,-.5)), dot(c, vec3(-.25,.5,-.25))); }
vec3 toR(vec3 c){ return vec3(c.x + c.y - c.z, c.x + c.z, c.x - c.y - c.z); }
vec3 tm(vec3 c){ return c / (1.0 + max(c.r, max(c.g, c.b))); }
vec3 itm(vec3 c){ return c / max(1e-3, 1.0 - max(c.r, max(c.g, c.b))); }
vec3 hist(vec2 uv){
  vec2 sz = 1.0 / uPx, p = uv * sz, c = floor(p - 0.5) + 0.5, f = p - c;
  vec2 w0 = f * (-0.5 + f * (1.0 - 0.5 * f)), w1 = 1.0 + f * f * (-2.5 + 1.5 * f), w2 = f * (0.5 + f * (2.0 - 1.5 * f)), w3 = f * f * (-0.5 + 0.5 * f);
  vec2 w12 = w1 + w2, t0 = (c - 1.0) * uPx, t3 = (c + 2.0) * uPx, t12 = (c + w2 / w12) * uPx;
  vec4 r = vec4(texture(tHist, vec2(t12.x, t0.y)).rgb, 1.0) * (w12.x * w0.y) + vec4(texture(tHist, vec2(t0.x, t12.y)).rgb, 1.0) * (w0.x * w12.y)
    + vec4(texture(tHist, t12).rgb, 1.0) * (w12.x * w12.y) + vec4(texture(tHist, vec2(t3.x, t12.y)).rgb, 1.0) * (w3.x * w12.y) + vec4(texture(tHist, vec2(t12.x, t3.y)).rgb, 1.0) * (w12.x * w3.y);
  return max(r.rgb / r.a, 0.0);
}
void main(){
  float d = 1.0; vec2 bo = vec2(0.0);
  vec3 m1 = vec3(0.0), m2 = vec3(0.0), cc = vec3(0.0);
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    vec2 of = vec2(float(x), float(y)) * uPx;
    float dd = texture(tDepth, vUv + of).r; if (dd < d) { d = dd; bo = of; }
    vec3 c = toY(tm(texture(tCur, vUv + of).rgb));
    if (x == 0 && y == 0) cc = c;
    m1 += c; m2 += c * c;
  }
  m1 /= 9.0; vec3 sg = sqrt(max(m2 / 9.0 - m1 * m1, 0.0));
  vec2 nd = (vUv + bo) * 2.0 - 1.0;
  vec4 pp = uReproj * vec4(nd, d * 2.0 - 1.0, 1.0);
  vec2 vel = pp.xy / pp.w - (nd - uJit);
  vec2 pu = vUv + vel * 0.5;
  if (uReset > 0.5 || pu.x < 0.0 || pu.x > 1.0 || pu.y < 0.0 || pu.y > 1.0) { o = vec4(itm(toR(cc)), 1.0); return; }
  vec3 h = toY(tm(hist(pu)));
  vec3 lo = m1 - sg * 1.15, hi = m1 + sg * 1.15;
  h = clamp(h, lo, hi);
  float sp = length(vel / uPx * 0.5);
  float a = mix(0.085, 0.2, clamp(sp / 40.0, 0.0, 1.0));
  o = vec4(max(itm(toR(mix(h, cc, a))), 0.0), 1.0);
}`;

const MB_FRAG = /* glsl */ `
precision highp float; in vec2 vUv; out vec4 o;
uniform sampler2D tCur, tDepth, tBlue; uniform mat4 uReproj; uniform vec2 uJit, uPx; uniform float uK, uFrame;
void main(){
  float d = texture(tDepth, vUv).r;
  vec2 nd = vUv * 2.0 - 1.0;
  vec4 pp = uReproj * vec4(nd, d * 2.0 - 1.0, 1.0);
  vec2 v = (pp.xy / pp.w - (nd - uJit)) * 0.5 * uK;
  float L = length(v); float mx = 0.085; if (L > mx) v *= mx / L;
  vec3 c = texture(tCur, vUv).rgb;
  if (L < 0.0006) { o = vec4(c, 1.0); return; }
  float j = fract(texelFetch(tBlue, ivec2(mod(gl_FragCoord.xy, 64.0)), 0).g + mod(uFrame, 64.0) * 0.61803399) - 0.5;
  vec3 s = vec3(0.0); float w = 0.0;
  for (int i = 0; i < 13; i++) {
    float t = (float(i) + j) / 12.0 - 0.5;
    vec2 u = vUv + v * t;
    float k = step(0.0, u.x) * step(u.x, 1.0) * step(0.0, u.y) * step(u.y, 1.0);
    s += texture(tCur, u).rgb * k; w += k;
  }
  o = vec4(s / max(w, 1.0), 1.0);
}`;

const SKY_VERT = /* glsl */ `out vec3 vD; uniform mat3 uCamR; uniform vec2 uTan; uniform vec2 uJit;
void main(){ vD = uCamR * vec3((position.xy - uJit) * uTan, -1.0); gl_Position = vec4(position.xy, 1.0, 1.0); }`;
const SKY_FRAG = /* glsl */ `
precision highp float; in vec3 vD; layout(location=0) out vec4 o0; layout(location=1) out vec4 o1;
${COMMON} ${SKY_FN} ${FOG_FN}
void main(){ vec3 d = normalize(vD); o0 = vec4(skyWithHills(d, fogColor(vec3(0., 0.08, 0.))), 0.0); o1 = vec4(0., 1., 1., 1.); }`;

const CLIPPED = new THREE.Color().setRGB(0.1, 0.1, 0.09, THREE.LinearSRGBColorSpace);

const halton = (i, b) => {
  let f = 1;
  let r = 0;
  while (i > 0) {
    f /= b;
    r += f * (i % b);
    i = Math.floor(i / b);
  }
  return r;
};

export class FS {
  constructor(renderer) {
    this.r = renderer;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
    this.geo = g;
    this.mesh = new THREE.Mesh(g);
    this.mesh.frustumCulled = false;
    this.scene = new THREE.Scene();
    this.scene.add(this.mesh);
    this.cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  }

  mat(frag, uniforms, defines = {}, extra = {}) {
    return new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: FSV, fragmentShader: frag, uniforms, defines, depthTest: false, depthWrite: false, ...extra,
    });
  }

  draw(mat, target) {
    this.mesh.material = mat;
    this.r.setRenderTarget(target);
    this.r.render(this.scene, this.cam);
  }
}

const rt = (w, h, o = {}) => {
  const t = new THREE.WebGLRenderTarget(w, h, {
    type: THREE.HalfFloatType, format: THREE.RGBAFormat, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, depthBuffer: false, ...o,
  });
  return t;
};

export class Exterior {
  constructor(renderer) {
    this.r = renderer;
    this.fs = new FS(renderer);
    this.cam = new THREE.PerspectiveCamera(60, 1, 0.35, 1400);
    this.pcam = new THREE.PerspectiveCamera(72, 16 / 9, 0.5, 700);
    this.prevVP = new THREE.Matrix4();
    this.frame = 0;
    this.reset = true;
    this.shutter = 1 / 80;
    const v2 = () => ({ value: new THREE.Vector2() });
    const U = (this.U = {
      uNF: { value: new THREE.Vector2(this.cam.near, this.cam.far) }, uTan: v2(), uJit: v2(), uPx: v2(), uPxA: v2(),
      uCamR: { value: new THREE.Matrix3() }, uP: { value: new THREE.Matrix4() }, uReproj: { value: new THREE.Matrix4() },
      uProbeVP: { value: new THREE.Matrix4() }, uScale: { value: 1 }, uK: { value: 1 }, uReset: { value: 1 },
    });
    const PU = (this.PU = {
      uNF: { value: new THREE.Vector2(this.pcam.near, this.pcam.far) }, uTan: v2(), uJit: v2(), uCamR: { value: new THREE.Matrix3() },
    });
    const w = { uTime: G.uTime, uFrame: G.uFrame, uCam: G.uCam, uSky: G.uSky, uBounce: G.uBounce, uWet: G.uWet, uRain: G.uRain, tNoise: G.tNoise, tBlue: G.tBlue, uFogD: G.uFogD, uFogCol: G.uFogCol };
    const T = () => ({ value: null });
    this.mAO = this.fs.mat(AO_FRAG, { ...U, uFrame: G.uFrame, tBlue: G.tBlue, tDepth: T(), uPx: v2() });
    this.mRes = this.fs.mat(RESOLVE_FRAG, { ...w, ...U, tCol: T(), tNrm: T(), tDepth: T(), tAO: T(), tProbe: T() });
    this.mResP = this.fs.mat(RESOLVE_FRAG, { ...w, ...U, ...PU, tCol: T(), tNrm: T(), tDepth: T(), tAO: T(), tProbe: T() }, { PROBE_PASS: 1 });
    this.mTAA = this.fs.mat(TAA_FRAG, { ...U, tCur: T(), tHist: T(), tDepth: T() });
    this.mMB = this.fs.mat(MB_FRAG, { ...U, uFrame: G.uFrame, tBlue: G.tBlue, tCur: T(), tDepth: T() });
    const sky = (u) => {
      const m = new THREE.Mesh(this.fs.geo, new THREE.ShaderMaterial({
        glslVersion: THREE.GLSL3, vertexShader: SKY_VERT, fragmentShader: SKY_FRAG, uniforms: { ...w, ...u }, depthWrite: false, depthFunc: THREE.LessEqualDepth,
      }));
      m.frustumCulled = false;
      m.renderOrder = 1000;
      return m;
    };
    this.sky = sky(U);
    this.skyP = sky(PU);
    this.skyScene = new THREE.Scene();
    this.skyScene.add(this.sky);
    this.skySceneP = new THREE.Scene();
    this.skySceneP.add(this.skyP);

    const pw = 384;
    const ph = 216;
    this.rtP = rt(pw, ph, { depthBuffer: true, depthTexture: new THREE.DepthTexture(pw, ph, THREE.UnsignedIntType) });
    this.rtP2 = rt(pw, ph, { generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter });
    this.size(1280, 720);
  }

  size(w, h) {
    w = Math.max(320, Math.round(w / 2) * 2);
    h = Math.max(180, Math.round(h / 2) * 2);
    if (this.w === w && this.h === h) return;
    this.w = w;
    this.h = h;
    for (const k of ['rtG', 'rtAO', 'rtR', 'rtA', 'rtB', 'rtOut']) this[k]?.dispose();
    this.rtG = rt(w, h, { count: 2, depthBuffer: true, depthTexture: new THREE.DepthTexture(w, h, THREE.FloatType), minFilter: THREE.LinearFilter });
    this.rtAO = rt(w / 2, h / 2, { format: THREE.RGFormat, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
    this.rtR = rt(w, h);
    this.rtA = rt(w, h);
    this.rtB = rt(w, h);
    this.rtOut = rt(w, h, { generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter });
    this._clip = -1;
    this.U.uPx.value.set(1 / w, 1 / h);
    this.U.uPxA.value.set(2 / w, 2 / h);
    this.mAO.uniforms.uPx.value.set(2 / w, 2 / h);
    this.reset = true;
  }

  get texture() {
    return this.rtOut.texture;
  }

  get probe() {
    return this.rtP2.texture;
  }

  // 画面下沿被舱体遮住的比例（0..0.5），车外各步骤都跳过这部分
  clip(k) {
    const y = Math.floor((this.h * k) / 8) * 8;
    if (this._clip === y) return;
    this._clip = y;
    for (const t of [this.rtG, this.rtAO, this.rtR, this.rtA, this.rtB, this.rtOut]) {
      const s = t.height / this.h;
      t.scissorTest = false;
      this.r.setRenderTarget(t);
      this.r.setClearColor(CLIPPED, 1);
      this.r.clear(true, true, false);
      t.scissor.set(0, Math.floor(y * s), t.width, t.height);
      t.scissorTest = y > 0;
    }
    this.r.setRenderTarget(null);
  }

  // pose: 相机世界矩阵；fov 为竖直视角
  render(world, pose, fov, aspect, dt, overlay) {
    const { scene } = world;
    const { r, cam, pcam, U, PU, fs } = this;
    r.autoClear = false;
    cam.fov = fov;
    cam.aspect = aspect;
    cam.updateProjectionMatrix();
    cam.matrixAutoUpdate = false;
    cam.matrixWorldAutoUpdate = false;
    cam.matrix.copy(pose);
    cam.matrixWorld.copy(pose);
    cam.matrixWorldInverse.copy(pose).invert();
    const vp = new THREE.Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
    if (this.reset) this.prevVP.copy(vp);
    this.frame++;
    G.uFrame.value = this.frame;
    G.uCam.value.setFromMatrixPosition(pose);
    const jx = ((halton((this.frame % 16) + 1, 2) - 0.5) * 2) / this.w;
    const jy = ((halton((this.frame % 16) + 1, 3) - 0.5) * 2) / this.h;
    U.uJit.value.set(jx, jy);
    U.uTan.value.set(1 / cam.projectionMatrix.elements[0], 1 / cam.projectionMatrix.elements[5]);
    U.uCamR.value.setFromMatrix4(pose);
    cam.projectionMatrix.elements[8] -= jx;
    cam.projectionMatrix.elements[9] -= jy;
    cam.projectionMatrixInverse.copy(cam.projectionMatrix).invert();
    U.uP.value.copy(cam.projectionMatrix);
    const inv = new THREE.Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse).invert();
    U.uReproj.value.multiplyMatrices(this.prevVP, inv);
    U.uScale.value = (this.h / 2) * 0.5 / U.uTan.value.y;
    U.uReset.value = this.reset ? 1 : 0;

    // 反射探针：朝前上方的低清广角
    pcam.matrixAutoUpdate = false;
    pcam.matrixWorldAutoUpdate = false;
    const e = pose.elements;
    const yaw = Math.atan2(-e[8], -e[10]);
    pcam.matrixWorld.makeRotationFromEuler(new THREE.Euler(0.42, yaw, 0, 'YXZ')).setPosition(G.uCam.value);
    pcam.matrix.copy(pcam.matrixWorld);
    pcam.matrixWorldInverse.copy(pcam.matrixWorld).invert();
    PU.uTan.value.set(1 / pcam.projectionMatrix.elements[0], 1 / pcam.projectionMatrix.elements[5]);
    PU.uCamR.value.setFromMatrix4(pcam.matrixWorld);
    U.uProbeVP.value.multiplyMatrices(pcam.projectionMatrix, pcam.matrixWorldInverse);
    r.setRenderTarget(this.rtP);
    r.setClearColor(0, 0);
    r.clear(true, true, false);
    world.flora.group.visible = false;
    world.flora.probe.visible = true;
    r.render(scene, pcam);
    world.flora.group.visible = true;
    world.flora.probe.visible = false;
    r.render(this.skySceneP, pcam);
    let u = this.mResP.uniforms;
    u.tCol.value = this.rtP.texture;
    u.tDepth.value = this.rtP.depthTexture;
    fs.draw(this.mResP, this.rtP2);

    r.setRenderTarget(this.rtG);
    r.clear(true, true, false);
    r.render(scene, cam);
    r.render(this.skyScene, cam);

    this.mAO.uniforms.tDepth.value = this.rtG.depthTexture;
    fs.draw(this.mAO, this.rtAO);

    u = this.mRes.uniforms;
    u.tCol.value = this.rtG.textures[0];
    u.tNrm.value = this.rtG.textures[1];
    u.tDepth.value = this.rtG.depthTexture;
    u.tAO.value = this.rtAO.texture;
    u.tProbe.value = this.rtP2.texture;
    fs.draw(this.mRes, this.rtR);

    u = this.mTAA.uniforms;
    u.tCur.value = this.rtR.texture;
    u.tHist.value = this.rtA.texture;
    u.tDepth.value = this.rtG.depthTexture;
    fs.draw(this.mTAA, this.rtB);
    [this.rtA, this.rtB] = [this.rtB, this.rtA];

    U.uK.value = dt > 0 ? Math.min(2.5, this.shutter / dt) : 0;
    u = this.mMB.uniforms;
    u.tCur.value = this.rtA.texture;
    u.tDepth.value = this.rtG.depthTexture;
    if (overlay) this.rtOut.texture.generateMipmaps = false;
    fs.draw(this.mMB, this.rtOut);
    if (overlay) {
      this.rtOut.texture.generateMipmaps = true;
      r.setRenderTarget(this.rtOut);
      overlay(cam, U, this.rtG.depthTexture);
    }

    this.prevVP.copy(vp);
    this.reset = false;
  }
}
