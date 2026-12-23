// 合成：车外画面 + 驾驶舱 + 车载摄像机的镜头特性（畸变、色散、泛光、自动曝光、颗粒、调色）
import * as THREE from 'three';
import { FS } from './pipeline.js';
import { G } from './glsl.js';

const BG = `precision highp float; in vec2 vUv; out vec4 o; uniform sampler2D t; void main(){ o = vec4(texture(t, vUv).rgb, 1.0); }`;

const DOWN = `precision highp float; in vec2 vUv; out vec4 o; uniform sampler2D t; uniform vec2 uPx; uniform float uFirst;
vec3 g(vec2 d){ return texture(t, vUv + d * uPx).rgb; }
void main(){ vec3 a = g(vec2(-2,2)), b = g(vec2(0,2)), c = g(vec2(2,2)), d = g(vec2(-2,0)), e = g(vec2(0)), f = g(vec2(2,0)), h = g(vec2(-2,-2)), i = g(vec2(0,-2)), j = g(vec2(2,-2));
  vec3 k = g(vec2(-1,1)), l = g(vec2(1,1)), m = g(vec2(-1,-1)), n = g(vec2(1,-1));
  vec3 r = e * .125 + (a + c + h + j) * .03125 + (b + d + f + i) * .0625 + (k + l + m + n) * .125;
  if (uFirst > .5) r = min(r, vec3(6.)); o = vec4(max(r, 0.), 1.); }`;

const UP = `precision highp float; in vec2 vUv; out vec4 o; uniform sampler2D t, tB; uniform vec2 uPx; uniform float uR;
void main(){ vec3 s = vec3(0.); vec2 d = uPx * uR;
  s += texture(t, vUv + vec2(-d.x, d.y)).rgb + texture(t, vUv + vec2(d.x, d.y)).rgb + texture(t, vUv - d).rgb + texture(t, vUv + vec2(d.x, -d.y)).rgb;
  s += 2. * (texture(t, vUv + vec2(0., d.y)).rgb + texture(t, vUv - vec2(0., d.y)).rgb + texture(t, vUv + vec2(d.x, 0.)).rgb + texture(t, vUv - vec2(d.x, 0.)).rgb) + 4. * texture(t, vUv).rgb;
  o = vec4(mix(texture(tB, vUv).rgb, s / 16., 0.62), 1.); }`;

const LUM = `precision highp float; out vec4 o; uniform sampler2D t, tP; uniform float uDt, uReset;
void main(){ float s = 0., w = 0.; for (int y = 0; y < 8; y++) for (int x = 0; x < 12; x++) { vec2 u = (vec2(float(x), float(y)) + .5) / vec2(12., 8.);
    float k = mix(.35, 1., smoothstep(.25, .6, u.y)); vec3 c = texture(t, u).rgb; s += k * log(max(dot(c, vec3(.2126, .7152, .0722)), 1e-4)); w += k; }
  float L = exp(s / w), p = texelFetch(tP, ivec2(0), 0).r; o = vec4(uReset > .5 ? L : p + (L - p) * (1. - exp(-uDt * (L > p ? 2.2 : 1.1))), 0., 0., 1.); }`;

const FINAL = `precision highp float; in vec2 vUv; out vec4 o;
uniform sampler2D tC, tHalf, tBloom, tL, tBlue; uniform vec2 uPx, uShake; uniform vec4 uJello; uniform float uAsp, uTime, uFrame, uK, uKey, uGrain, uFade, uDesat, uSharp;
float curve(float x){ const float P = 1., a = 1.0, m = .20, l = .42, c = 1.27, b = .0; float l0 = (P - m) * l / a, S0 = m + l0, S1 = m + a * l0, C2 = a * P / (P - S1), CP = -C2 / P;
  float w0 = 1. - smoothstep(0., m, x), w2 = step(m + l0, x), w1 = 1. - w0 - w2; float T = m * pow(max(x, 0.) / m, c) + b, S = P - (P - S1) * exp(CP * (x - S0)), L = m + a * (x - m); return T * w0 + L * w1 + S * w2; }
float h12(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * .1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
void main(){
  vec2 uv = vUv + uShake; uv.x += uJello.x * sin(uv.y * uJello.y + uJello.z) + uJello.w * (uv.y - .5);
  vec2 p = (uv - .5) * vec2(uAsp, 1.); float r2 = dot(p, p), rc = .25 * (uAsp * uAsp + 1.);
  float z = 1. / (1. + uK * rc);
  float f = (1. + uK * r2) * z; vec2 q = p * f / vec2(uAsp, 1.);
  float ca = .0011 * r2;
  vec2 ug = q + .5, ur = q * (1. - ca) + .5, ub = q * (1. + ca) + .5;
  vec3 c = vec3(texture(tC, ur).r, texture(tC, ug).g, texture(tC, ub).b);
  // 车载小相机的过度锐化
  vec3 n = texture(tC, ug + vec2(uPx.x, 0.) * 1.2).rgb + texture(tC, ug - vec2(uPx.x, 0.) * 1.2).rgb + texture(tC, ug + vec2(0., uPx.y) * 1.2).rgb + texture(tC, ug - vec2(0., uPx.y) * 1.2).rgb;
  vec3 hf = clamp(c - n * .25, -.12, .12); c = max(c + hf * uSharp, 0.);
  // 色度抽样：颜色分辨率低于亮度
  vec3 lo = texture(tHalf, ug).rgb; float Y = dot(c, vec3(.299, .587, .114)), Yl = dot(lo, vec3(.299, .587, .114));
  c = mix(c, max(lo + (Y - Yl), 0.), .55);
  vec3 bl = texture(tBloom, ug).rgb; c = mix(c, bl, .038);
  float L = texelFetch(tL, ivec2(0), 0).r; float ev = clamp(uKey / max(L, 1e-3), 1.05, 2.7);
  c *= ev;
  float vg = 1. - .34 * smoothstep(.22, 1.05, r2 / rc * .95) - .10 * r2 / rc; c *= vg;
  // 调色：暗部偏青、压饱和；黑位贴近参考实拍（约 3/255）
  float g0 = dot(c, vec3(.2126, .7152, .0722)); c = mix(vec3(g0), c, uDesat);
  c *= mix(vec3(.93, 1.0, 1.035), vec3(1.02, 1.0, .965), smoothstep(.02, .7, g0));
  c = vec3(curve(c.r), curve(c.g), curve(c.b));
  c = c * .996 + vec3(.0008, .0010, .0012);
  c = mix(c * 12.92, 1.055 * pow(max(c, 0.), vec3(1. / 2.4)) - .055, step(.0031308, c));
  // 传感器颗粒：暗部更明显
  vec2 gp = floor(gl_FragCoord.xy / 1.25); float gr = h12(gp + fract(uFrame * .618) * 311.) + h12(gp * 1.7 + fract(uFrame * .371) * 173.) - 1.;
  float cl = h12(floor(gl_FragCoord.xy / 2.6) + fract(uFrame * .531) * 97.) - .5;
  float y2 = dot(c, vec3(.3, .6, .1)); c += (gr * .5 + vec3(cl, -cl * .4, cl * .6) * .35) * uGrain * mix(1.15, .45, smoothstep(.1, .8, y2));
  o = vec4(c * uFade, 1.);
}`;

const rt = (w, h, o = {}) => new THREE.WebGLRenderTarget(w, h, { type: THREE.HalfFloatType, depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, ...o });

export class Compositor {
  constructor(renderer) {
    this.r = renderer;
    const fs = (this.fs = new FS(renderer));
    const t = () => ({ value: null });
    const v2 = () => ({ value: new THREE.Vector2() });
    this.mBg = fs.mat(BG, { t: t() });
    this.mDown = fs.mat(DOWN, { t: t(), uPx: v2(), uFirst: { value: 0 } });
    this.mUp = fs.mat(UP, { t: t(), tB: t(), uPx: v2(), uR: { value: 1 } });
    this.mLum = fs.mat(LUM, { t: t(), tP: t(), uDt: { value: 0 }, uReset: { value: 1 } });
    this.lum = [0, 1].map(() => rt(1, 1, { minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter }));
    this.U = {
      tC: t(), tHalf: t(), tBloom: t(), tL: t(), tBlue: G.tBlue, uPx: v2(), uShake: v2(), uJello: { value: new THREE.Vector4(0, 0, 0, 0) }, uAsp: { value: 1.78 }, uTime: G.uTime, uFrame: G.uFrame,
      uK: { value: 0.085 }, uKey: { value: 0.335 }, uGrain: { value: 0.038 }, uFade: { value: 1 }, uDesat: { value: 1.08 }, uSharp: { value: 0.55 },
    };
    this.mFinal = fs.mat(FINAL, this.U);
    this.cam = new THREE.PerspectiveCamera(43, 1.78, 0.03, 8);
    this.cam.matrixAutoUpdate = false;
    this.cam.matrixWorldAutoUpdate = false;
    this.reset = true;
  }

  size(w, h) {
    if (this.w === w && this.h === h) return;
    this.w = w;
    this.h = h;
    this.main?.dispose();
    this.main = new THREE.WebGLRenderTarget(w, h, { samples: 4, type: THREE.HalfFloatType, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter });
    (this.dn || []).concat(this.up || []).forEach((x) => x.dispose());
    this.dn = [];
    this.up = [];
    let a = w;
    let b = h;
    for (let i = 0; i < 6; i++) {
      a = Math.max(2, Math.ceil(a / 2));
      b = Math.max(2, Math.ceil(b / 2));
      this.dn.push(rt(a, b));
      this.up.push(rt(a, b));
    }
    this.reset = true;
  }

  // local：相机在车体坐标中的位姿
  render(ext, cabin, local, vfov, dt, target = null) {
    const { r, fs, cam } = this;
    cam.fov = vfov;
    cam.aspect = this.w / this.h;
    cam.updateProjectionMatrix();
    cam.matrix.copy(local);
    cam.matrixWorld.copy(local);
    cam.matrixWorldInverse.copy(local).invert();
    r.autoClear = false;
    r.setRenderTarget(this.main);
    r.setClearColor(0, 1);
    r.clear(true, true, false);
    this.mBg.uniforms.t.value = ext.texture;
    fs.draw(this.mBg, this.main);
    if (cabin) {
      r.setRenderTarget(this.main);
      r.render(cabin.scene, cam);
    }
    let src = this.main.texture;
    let sw = this.w;
    let sh = this.h;
    this.dn.forEach((d, i) => {
      const u = this.mDown.uniforms;
      u.t.value = src;
      u.uPx.value.set(1 / sw, 1 / sh);
      u.uFirst.value = i === 0 ? 1 : 0;
      fs.draw(this.mDown, d);
      src = d.texture;
      sw = d.width;
      sh = d.height;
    });
    let last = this.dn[this.dn.length - 1];
    for (let i = this.dn.length - 2; i >= 1; i--) {
      const u = this.mUp.uniforms;
      u.t.value = last.texture;
      u.tB.value = this.dn[i].texture;
      u.uPx.value.set(1 / last.width, 1 / last.height);
      fs.draw(this.mUp, this.up[i]);
      last = this.up[i];
    }
    const ul = this.mLum.uniforms;
    ul.t.value = this.dn[4].texture;
    ul.tP.value = this.lum[0].texture;
    ul.uDt.value = dt;
    ul.uReset.value = this.reset ? 1 : 0;
    fs.draw(this.mLum, this.lum[1]);
    this.lum.reverse();
    const U = this.U;
    U.tC.value = this.main.texture;
    U.tHalf.value = this.dn[0].texture;
    U.tBloom.value = last.texture;
    U.tL.value = this.lum[0].texture;
    U.uPx.value.set(1 / this.w, 1 / this.h);
    U.uAsp.value = this.w / this.h;
    fs.draw(this.mFinal, target);
    this.reset = false;
  }
}

// ---------------------------------------------------------------- 空中的雨丝
export class RainStreaks {
  constructor(n = 1500) {
    const g = new THREE.InstancedBufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute([-1, 0, 0, 1, 0, 0, 1, 1, 0, -1, 1, 0], 3));
    g.setIndex([0, 1, 2, 0, 2, 3]);
    const s = new Float32Array(n * 4);
    for (let i = 0; i < n * 4; i++) s[i] = Math.random();
    g.setAttribute('iS', new THREE.InstancedBufferAttribute(s, 4));
    g.instanceCount = n;
    this.max = n;
    this.geo = g;
    this.u = {
      uCam: G.uCam, uVel: { value: new THREE.Vector3() }, uTime: G.uTime, uT: { value: 0 }, uShut: { value: 1 / 70 }, tDepth: { value: null }, uNF: { value: null }, uRes: { value: new THREE.Vector2() },
      uSky: G.uSky, uAmt: { value: 1 }, uOff: { value: new THREE.Vector3() },
    };
    this.mat = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3, uniforms: this.u, transparent: true, depthTest: false, depthWrite: false, side: THREE.DoubleSide, blending: THREE.NormalBlending,
      vertexShader: `in vec4 iS; uniform vec3 uCam, uVel, uOff; uniform float uShut; out float vA; out float vZ; out vec2 vQ;
        void main(){ vec3 box = vec3(26., 15., 26.); vec3 b = iS.xyz * box + uOff * (0.88 + 0.24 * iS.w); vec3 rel = mod(b - uCam + box * .5, box) - box * .5;
          vec3 v = (vec3(0.8, -8.4 * (0.85 + 0.3 * iS.w), 0.4) - uVel) * uShut;
          vec3 a0 = rel + uCam, a1 = a0 + v; vec4 c0 = projectionMatrix * viewMatrix * vec4(a0, 1.), c1 = projectionMatrix * viewMatrix * vec4(a1, 1.);
          float d = length(rel); if (c0.w < 1.9 || c1.w < 1.9) { gl_Position = vec4(2., 2., 2., 1.); return; }
          vec2 s0 = c0.xy / c0.w, s1 = c1.xy / c1.w, dir = normalize(s1 - s0 + 1e-6); vec2 nrm = vec2(-dir.y, dir.x);
          vec4 c = mix(c0, c1, position.y); float px = 0.0011 / c.w * projectionMatrix[1][1] + 0.0007; c.xy += nrm * position.x * px * c.w * vec2(projectionMatrix[0][0] / projectionMatrix[1][1], 1.);
          vA = smoothstep(13., 6., d) * smoothstep(1.9, 3.2, d) * min(1., 0.0035 / max(length(s1 - s0), 0.002) * 9.); vZ = c.w; vQ = vec2(position.x, position.y * 2. - 1.); gl_Position = c; }`,
      fragmentShader: `precision highp float; in float vA; in float vZ; in vec2 vQ; out vec4 o; uniform sampler2D tDepth; uniform vec2 uNF, uRes; uniform vec3 uSky; uniform float uAmt;
        void main(){ float d = texture(tDepth, gl_FragCoord.xy / uRes).r; float z = uNF.x * uNF.y / (uNF.y - d * (uNF.y - uNF.x)); if (z < vZ) discard;
          float a = vA * (1. - vQ.x * vQ.x) * (1. - pow(abs(vQ.y), 3.)) * .34 * uAmt; o = vec4(uSky * .78, a); }`,
    });
    this.mesh = new THREE.Mesh(g, this.mat);
    this.mesh.frustumCulled = false;
    this.scene = new THREE.Scene();
    this.scene.add(this.mesh);
  }

  update(dt, vel, rain) {
    const o = this.u.uOff.value;
    o.x += 0.8 * dt;
    o.y -= 8.4 * dt;
    o.z += 0.4 * dt;
    this.u.uVel.value.copy(vel);
    this.u.uAmt.value = rain;
    this.geo.instanceCount = Math.floor(this.max * Math.min(1, 0.25 + rain));
  }

  draw(r, cam, NF, depth, w, h) {
    this.u.tDepth.value = depth;
    this.u.uNF = NF;
    this.mat.uniforms.uNF = NF;
    this.u.uRes.value.set(w, h);
    r.render(this.scene, cam);
  }
}
