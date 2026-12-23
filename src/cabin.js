// 驾驶舱：仪表台、防滚架、中控、方向盘、车手；按车窗方向烘焙的光照
import * as THREE from 'three';
import { clamp, lerp, smooth, soft, TAU } from './util.js';
import { G } from './glsl.js';
import { t as tr, lang, onLang } from './i18n.js';
import { V, M, Build, surf, rbox, tube, cyl, mt, indexed, dashPoint } from './parts.js';
import { SEAT_X, ATLAS, BOOK, buildTrim, buildCell, buildLegs, buildBook } from './interior.js';
import { WHEEL, SHOULDER, HEAD, CARPAL, WRIST, PALM_DIR, ARM_REACH, ARM_LEN, CUFF, TORSO_SHIFT, SLOPE, GLOVE_GLSL, TORSO_UV, Arm, armTexture, sheetTexture, buildHand, buildHelmet, buildTorso, buildHans, mirrorX, strapPath } from './driver.js';

// 前风挡（车体坐标）：四角 + 向外的弧度
export const GLASS = {
  bl: V(-0.705, 0.925, -0.985), br: V(0.705, 0.925, -0.985), tl: V(-0.585, 1.425, -0.345), tr: V(0.585, 1.425, -0.345),
  W: 1.41, H: 0.812,
  at(u, v, o = V()) {
    const c = 1 - (2 * u - 1) ** 2;
    const hw = lerp(0.705, 0.585, v);
    o.set((u * 2 - 1) * hw, lerp(0.925, 1.425, v) + 0.012 * c * v + 0.02 * Math.sin(v * Math.PI) * 0.78, lerp(-0.985, -0.345, v) - lerp(0.075, 0.05, v) * c - 0.02 * Math.sin(v * Math.PI) * 0.62);
    return o;
  },
};

// ---------------------------------------------------------------- 材质
const VERT = /* glsl */ `
in vec3 color; in vec4 aMat; in vec4 aBake; in vec3 aRest; in vec3 aHand; in vec3 aObj;
uniform sampler2D tProbe; uniform vec3 uGain;
uniform vec4 uWristQ; uniform vec3 uWristP; uniform float uOpen;
out vec3 vP; out vec3 vN; out vec3 vO; out vec3 vC; out vec4 vM; out vec4 vB; out vec2 vUv;
flat out vec3 fF; flat out vec3 fL; flat out vec3 fR; flat out float vK;
vec3 qrot(vec4 q, vec3 v){ return v + 2.0 * cross(q.xyz, cross(q.xyz, v) + q.w * v); }
void main(){
  vec3 lp = position, ln = normal;
  if (aHand.x + aHand.y + aHand.z > 0.001) {
    float sg = uWristP.x < 0.0 ? -1.0 : 1.0; // 左手是右手的镜像
    // 松手时四指绕掌指关节张开，拇指抬离轮圈
    float a = -uOpen * 0.95 * aHand.y * sg, c = cos(a), s = sin(a);
    vec3 o = vec3(0.0345 * sg, 0.0, 0.003), d = lp - o;
    lp = o + vec3(c * d.x + s * d.z, d.y, -s * d.x + c * d.z);
    ln = vec3(c * ln.x + s * ln.z, ln.y, -s * ln.x + c * ln.z);
    lp += vec3(0.007 * sg, 0.003, 0.014) * uOpen * aHand.z;
    // 腕部：按权重取部分旋转，掌面平滑过渡到小臂
    float h = acos(clamp(uWristQ.w, -1.0, 1.0)) * aHand.x, l = length(uWristQ.xyz);
    if (l > 1e-4) { vec4 q = vec4(uWristQ.xyz / l * sin(h), cos(h)); lp = uWristP + qrot(q, lp - uWristP); ln = qrot(q, ln); }
  }
  vec4 p = modelMatrix * vec4(lp, 1.0);
  vP = p.xyz; vN = mat3(modelMatrix) * ln; vO = dot(aObj, aObj) > 0.0 ? aObj : position; vC = color; vM = aMat; vK = aMat.z; vB = aBake; vUv = uv;
  // 车窗外的平均亮度：树荫下车内会随之变暗
  fF = mix(textureLod(tProbe, vec2(0.5, 0.42), 6.0).rgb, textureLod(tProbe, vec2(0.5, 0.75), 6.0).rgb, 0.45) * uGain.x;
  fL = textureLod(tProbe, vec2(0.05, 0.5), 5.5).rgb * uGain.y;
  fR = textureLod(tProbe, vec2(0.95, 0.5), 5.5).rgb * uGain.z;
  // 会动的部件：受光按当前朝向相对烘焙时朝向修正
  if (dot(aRest, aRest) > 0.5) {
    vec3 cn = normalize(vN), F = vec3(0.0, 0.47, -0.883), S = vec3(0.95, 0.31, 0.0), S2 = vec3(-0.95, 0.31, 0.0);
    vec3 now = 0.58 + 0.5 * vec3(dot(cn, F), dot(cn, S2), dot(cn, S)), was = 0.58 + 0.5 * vec3(dot(aRest, F), dot(aRest, S2), dot(aRest, S));
    vB.xyz *= clamp(now / was, vec3(0.4), vec3(2.2));
  }
  gl_Position = projectionMatrix * viewMatrix * p;
}`;

const FRAG = /* glsl */ `
precision highp float; out vec4 o;
in vec3 vP; in vec3 vN; in vec3 vO; in vec3 vC; in vec4 vM; in vec4 vB; in vec2 vUv;
flat in vec3 fF; flat in vec3 fL; flat in vec3 fR; flat in float vK;
uniform sampler2D tProbe, tNoise, tLabel, tDisp, tArm, tFold; uniform mat4 uProbeVP, modelMatrix; uniform mat3 uCarR; uniform vec3 uWristP; uniform float uTime, uDispOn;
#ifdef CUT
uniform float uCut;
#endif
${GLOVE_GLSL}
float sat(float x){ return clamp(x, 0.0, 1.0); }
vec3 probe(vec3 d, float lod){
  vec4 c = uProbeVP * vec4(uCarR * d, 0.0); if (c.w <= 0.02) c.w = 0.02;
  vec2 uv = clamp(c.xy / c.w * 0.5 + 0.5, 0.02, 0.98);
  return textureLod(tProbe, uv, lod).rgb;
}
float trap(vec2 q, float hb, float ht, float H, float b){
  float hw = mix(hb, ht, sat(q.y / H));
  return smoothstep(-b, b, hw - abs(q.x)) * smoothstep(-b, b, min(q.y, H - q.y));
}
vec3 sideRad(vec3 r, vec3 avg, float lod){ return mix(avg * vec3(0.20, 0.23, 0.17), mix(avg, probe(r, lod), 0.5), smoothstep(0.12, 0.62, r.y + 0.10 * sin(r.z * 9.0))); }
// 车窗当作柔光箱：求反射光线是否射出车窗
vec3 windows(vec3 p, vec3 r, float rough, vec4 bk){
  float lod = 1.0 + rough * 6.0, k = rough * rough * 1.9 + rough * 0.16 + 0.006;
  vec3 s = vec3(0.0);
  vec3 N = vec3(0.0, 0.791, -0.6118), U = vec3(0.0, 0.6118, 0.791), C = vec3(0.0, 0.925, -1.03);
  float dn = dot(r, N);
  if (dn > 0.0) { float t = dot(C - p, N) / dn; if (t > 0.0) { vec3 h = p + r * t - C; s += probe(r, lod) * trap(vec2(h.x, dot(h, U)), 0.70, 0.585, 0.81, k * t + 0.012) * sat(bk.x * 9.0); } }
  N = vec3(-0.953, 0.303, 0.0); U = vec3(0.303, 0.953, 0.0); C = vec3(-0.74, 0.93, -0.22);
  dn = dot(r, N);
  if (dn > 0.0) { float t = dot(C - p, N) / dn; if (t > 0.0) { vec3 h = p + r * t - C; s += sideRad(r, fL, lod) * trap(vec2(h.z, dot(h, U)), 0.54, 0.38, 0.45, k * t + 0.012) * sat(bk.y * 9.0); } }
  N.x = -N.x; U.x = -U.x; C.x = -C.x; dn = dot(r, N);
  if (dn > 0.0) { float t = dot(C - p, N) / dn; if (t > 0.0) { vec3 h = p + r * t - C; s += sideRad(r, fR, lod) * trap(vec2(h.z, dot(h, U)), 0.54, 0.38, 0.45, k * t + 0.012) * sat(bk.z * 9.0); } }
  return s;
}
vec3 tri(vec3 p, vec3 n, float s){
  vec3 w = pow(abs(n), vec3(4.0)); w /= w.x + w.y + w.z;
  return texture(tNoise, p.yz * s).rga * w.x + texture(tNoise, p.xz * s).rga * w.y + texture(tNoise, p.xy * s).rga * w.z;
}
vec3 bump(vec3 n, float h, float k){
  vec3 dx = dFdx(vP), dy = dFdy(vP); float hx = dFdx(h), hy = dFdy(h);
  vec3 r1 = cross(dy, n), r2 = cross(n, dx); float det = dot(dx, r1);
  vec3 g = sign(det) * (hx * r1 + hy * r2);
  return normalize(abs(det) * n - k * g);
}
// 模拟出来的皱布，三向投影。g 为物体坐标里的高度梯度，返回凹陷（0.62 为平处）
float folds(vec3 p, vec3 n, float s, out vec3 g){
  vec3 w = pow(abs(n), vec3(4.0)); w /= w.x + w.y + w.z;
  vec4 a = texture(tFold, p.zy * s), b = texture(tFold, p.xz * s + 0.37), c = texture(tFold, p.xy * s + 0.71);
  vec2 u = (a.xy - 0.5) * ${SLOPE}.0, v = (b.xy - 0.5) * ${SLOPE}.0, q = (c.xy - 0.5) * ${SLOPE}.0;
  g = vec3(0.0, u.y, u.x) * w.x + vec3(v.x, 0.0, v.y) * w.y + vec3(q.x, q.y, 0.0) * w.z;
  return dot(w, vec3(a.z, b.z, c.z));
}
float ridge(float x, float w){ x /= w; return exp(-x * x); }
// 手套手掌部分（右手静止坐标）：返回微观高度（米）。tip 指尖磨深，trim 深色拼片
float gloveRelief(vec3 q, vec3 n, float fp, out float tip, out float trim, out float thread){
  float best = 1e3, L = 0.0, ft = 0.0; int fi = 0, fk = 0;
  vec3 J = vec3(0.0); // 当前手指两个指节的累计长度
  for (int f = 0; f < 4; f++) {
    float run = 0.0; vec3 js = vec3(0.0);
    for (int k = 0; k < 3; k++) {
      vec3 a = FJ[f * 4 + k], d = FJ[f * 4 + k + 1] - a; float ln = length(d), t = dot(q - a, d) / (ln * ln);
      float e = length(q - a - d * clamp(t, 0.0, 1.0)) - FR[f];
      if (e < best) { best = e; fi = f; fk = k; ft = t; L = run + clamp(t, 0.0, 1.0) * ln; J = vec3(-1.0); }
      run += ln; js[k] = run;
    }
    if (fi == f) J = js;
  }
  vec3 a = FJ[fi * 4 + fk], b = FJ[fi * 4 + fk + 1], ax = normalize(b - a), c = a + (b - a) * clamp(ft, 0.0, 1.0);
  vec3 o = normalize(vec3(c.x, 0.0, c.z)); o = normalize(o - ax * dot(o, ax));
  vec3 sd = cross(ax, o), rd = normalize(q - c); float r = FR[fi];
  float ang = atan(dot(rd, sd), dot(rd, o)), ca = cos(ang);
  // 拇指
  vec3 ta = TJ[0], tb = TJ[1], tc = TJ[2], td = TJ[3];
  float dT = 1e3; { vec3 d = tb - ta; dT = length(q - ta - d * sat(dot(q - ta, d) / dot(d, d))) - 0.0142; d = tc - tb; dT = min(dT, length(q - tb - d * sat(dot(q - tb, d) / dot(d, d))) - 0.0121); d = td - tc; dT = min(dT, length(q - tc - d * sat(dot(q - tc, d) / dot(d, d))) - 0.0103); }
  float onF = (fk == 0 ? smoothstep(-0.1, 0.35, ft) : 1.0) * smoothstep(0.0045, 0.0015, best) * smoothstep(-0.001, 0.003, dT - best);
  float onT = smoothstep(0.003, 0.0, dT) * (1.0 - onF);
  float h = 0.0, vis = smoothstep(0.0022, 0.0008, fp), fine = smoothstep(0.0014, 0.0005, fp);
  // 每根手指两道外翻缝
  float u = (abs(ang) - 1.0) * r, st = step(0.32, fract(L / 0.0031));
  h += 0.0006 * ridge(u, 0.0010) * onF * vis; thread = ridge(u, 0.0005) * st * onF * fine;
  // 指节：背面几道细褶，内侧深折
  for (int k = 0; k < 2; k++) { float x = L - J[k]; h += onF * vis * ((k == 0 ? 0.00024 : 0.0) * cos(x * 1900.0) * ridge(x, 0.0055) * smoothstep(0.05, 0.7, ca) - 0.0011 * ridge(x, 0.0013) * smoothstep(0.1, 0.7, -ca)); }
  tip = onF * (fk == 2 ? smoothstep(-0.2, 0.75, ft) : 0.0) + onT * smoothstep(0.012, 0.0, length(q - td)) ;
  // 拇指贴片的环形缝
  float w = dT - 0.0042; h += 0.0005 * ridge(w, 0.0011) * vis * (1.0 - onF); thread = max(thread, ridge(w + 0.0016, 0.0005) * step(0.32, fract((q.x + q.y * 1.3 + q.z) / 0.0044)) * fine * (1.0 - onF));
  // 手背：指根护片
  float bk = smoothstep(0.1, 0.45, n.x) * (1.0 - onF);
  vec2 pb = abs(q.yz - vec2(0.0012, 0.0225)) - vec2(0.0335, 0.0125) + 0.006;
  float pd = length(max(pb, 0.0)) + min(max(pb.x, pb.y), 0.0) - 0.006;
  trim = bk * smoothstep(0.0006, -0.0006, pd);
  h += bk * vis * (0.0006 * smoothstep(0.0008, -0.0012, pd) - 0.0004 * ridge(pd - 0.0009, 0.0007)); thread = max(thread, bk * fine * ridge(pd + 0.0018, 0.0005) * step(0.32, fract((q.y + q.z) / 0.0044)));
  // 腕部被松紧带收出的纵向细褶
  float wr = smoothstep(0.060, 0.092, q.z), ph = atan(q.y + 0.03, q.x - 0.041) * 19.0 + 2.2 * sin(q.z * 90.0 + q.y * 60.0);
  h += 0.0007 * wr * vis * abs(sin(ph * 0.5));
  return h;
}
void main(){
  vec3 Px = dFdx(vP), Py = dFdy(vP); vec2 Ux = dFdx(vUv), Uy = dFdy(vUv);
  float hh = 0.0, fp = max(length(Px), length(Py)); // 微观高度（米），最后统一转成法线；fp 为像素对应的尺寸
  vec3 Ng = normalize(vN), Vw = normalize(cameraPosition - vP);
  // 第一人称不画自己的脖子和领架，切口里面涂黑。只给车手身体用：discard 会让显卡放弃提前剔除
#ifdef CUT
  if (uCut > 0.5) { if ((vO.y > 1.02 && length(vO.xz - vec2(-0.393, 0.14)) < 0.088) || (vO.y > 0.985 && int(vK + 0.5) == 3)) discard; if (dot(Ng, Vw) < 0.0 && length(vO.xz - vec2(-0.393, 0.14)) < 0.1) { o = vec4(0.0, 0.0, 0.0, 1.0); return; } }
#endif
  if (dot(Ng, Vw) < 0.0) Ng = normalize(Ng - 1.02 * dot(Ng, Vw) * Vw);
  vec3 N = Ng, alb = vC; float rough = vM.x, metal = vM.y; int kind = int(vK + 0.5);
  float sheen = 0.0, coat = 0.0, occ = 1.0, dist = distance(cameraPosition, vP);
  vec3 emi = vec3(0.0);
  float df = sat(1.6 - dist * 0.55);
  if (kind == 1) {                    // 植绒 / 翻毛皮
    vec3 t = tri(vO, Ng, 21.0), t2 = tri(vO, Ng, 3.2), t3 = tri(vO, Ng, 0.8);
    alb *= 0.72 + 0.7 * t.z * df + 0.35 * (t2.x - 0.5);
    // 朝上的面落了灰，擦过的地方干净些
    float du = smoothstep(0.3, 0.95, Ng.y) * smoothstep(0.36, 0.64, t3.x * 0.62 + t2.y * 0.38); alb = mix(alb, vec3(0.105, 0.098, 0.084), du * 0.3);
    sheen = 0.055; N = normalize(Ng + (t - 0.5) * 0.35 * df);
  } else if (kind == 2) {             // 赛车服斜纹布
    vec3 t = tri(vO, Ng, 5.0), t2 = tri(vO, Ng, 26.0);
    float w = sin((vO.x + vO.y) * 2600.0) * sin((vO.y - vO.z) * 2600.0);
    alb *= 0.8 + 0.42 * t.x + 0.12 * w * df; N = normalize(Ng + (t2 - 0.5) * 0.3 * df); sheen = 0.03;
  } else if (kind == 3) {             // 碳纤维
    vec2 q = vec2(vO.x + vO.z * 0.6, vO.y + vO.z * 0.8) * 420.0; vec2 c = floor(q);
    float tw = mod(c.x + c.y, 4.0) < 2.0 ? 1.0 : 0.0; alb *= mix(0.45, 1.5, tw); coat = 1.0; rough = mix(0.32, 0.45, tw);
  } else if (kind == 4 || kind == 13) { // 麂皮手套：4 为筒，13 为手掌
    float cav, thread = 0.0, tip = 0.0, trim = 0.0; vec3 G; mat3 mr = mat3(modelMatrix);
    if (kind == 4) {
      vec4 f = texture(tArm, vec2(vUv.x / 0.32, vUv.y / ${ARM_LEN.toFixed(4)})); vec2 sl = (f.xy - 0.5) * ${SLOPE}.0; cav = f.z;
      float dt = sign(Ux.x * Uy.y - Uy.x * Ux.y);
      G = sl.x * dt * normalize(Px * Uy.y - Py * Ux.y) + sl.y * dt * normalize(Py * Ux.x - Px * Uy.x);
      float g = vUv.y - ${CUFF.toFixed(4)}, arc = vUv.x * 0.94;
      trim = smoothstep(0.0048, 0.0042, g) * 1.4;
      thread = (ridge(g - 0.0165, 0.0006) + ridge(g - 0.0078, 0.0005)) * step(0.32, fract(arc / 0.0031)) * smoothstep(0.0015, 0.0006, fp);
    } else {
      vec3 q = vec3(vO.x * (uWristP.x < 0.0 ? -1.0 : 1.0), vO.yz), no = transpose(mr) * Ng; no.x *= uWristP.x < 0.0 ? -1.0 : 1.0;
      hh = gloveRelief(q, no, fp, tip, trim, thread);
      vec3 g; cav = folds(q, no, 10.5, g); g.x *= uWristP.x < 0.0 ? -1.0 : 1.0; G = mr * g * 0.95;
    }
    N = normalize(Ng - (G - dot(G, Ng) * Ng));
    vec3 t = tri(vO, Ng, 15.0), t2 = tri(vO, Ng, 3.0);
    N = normalize(N + (t - 0.5) * 0.34 * df);
    alb *= 0.86 + 0.26 * t2.x + 0.3 * (t.z - 0.5) * df;
    alb *= mix(0.62, 1.08, smoothstep(0.15, 0.8, cav)); occ *= mix(0.42, 1.0, smoothstep(0.08, 0.6, cav));
    alb = mix(alb, alb * vec3(0.36, 0.35, 0.35), min(trim, 1.0) * 0.72); alb *= 1.0 - 0.56 * tip; alb = mix(alb, vec3(0.07), thread * 0.6);
    sheen = 0.045;
  } else if (kind == 5) {             // 机加工金属
    float t = texture(tNoise, vec2(vO.x * 3.0 + vO.y * 40.0, vO.z * 40.0)).a; rough = clamp(rough + (t - 0.5) * 0.18, 0.08, 1.0);
  } else if (kind == 6) {             // 面板印字
    vec4 l = texture(tLabel, vUv); alb = l.rgb; rough = 0.55;
  } else if (kind == 7) {             // 织带
    float w = sin(vUv.x * 900.0) * 0.5 + 0.5, e = sin(vUv.y * 60.0); alb *= 0.66 + 0.45 * w; sheen = 0.05;
  } else if (kind == 8) {             // 仪表屏
    vec4 s = texture(tDisp, vUv); emi = s.rgb * 0.34 * uDispOn; alb = vec3(0.004); rough = 0.12;
  } else if (kind == 9) { coat = 1.0; // 清漆
    vec3 t = tri(vO, Ng, 6.0); rough = 0.35; alb *= 0.94 + 0.1 * t.x;
  } else if (kind == 10) {            // 头盔：面罩、密封条、涂装
    vec3 q = vO / 0.94;
    float vis = q.z > 0.0 ? 0.0225 - length(q.yz - vec2(0.018, 0.0)) : 0.0225 + 0.0225 * smoothstep(0.005, -0.085, q.z) - abs(q.y - 0.018);
    float aa = 0.0009; coat = 1.0; rough = 0.35;
    float w = q.y - 0.034 + 0.36 * max(0.0, q.z) - 0.10 * abs(q.x);
    vec3 white = vec3(0.60, 0.61, 0.62), blk = vec3(0.014, 0.015, 0.018), red = vec3(0.34, 0.012, 0.014);
    alb = mix(blk, white, smoothstep(-aa, aa, w));
    alb = mix(alb, red, smoothstep(-aa, aa, -w) * smoothstep(-aa, aa, w + 0.0105));
    alb = mix(alb, white * 0.8, smoothstep(-aa, aa, -(w + 0.0145)) * smoothstep(-aa, aa, w + 0.018));
    float st = q.y + 0.047 + 0.42 * q.z; alb = mix(alb, red, smoothstep(aa, -aa, abs(st) - 0.0085) * step(0.012, q.z) * step(w, -0.022));
    alb = mix(alb, white * 0.7, smoothstep(aa, -aa, abs(st - 0.0135) - 0.0016) * step(0.012, q.z) * step(w, -0.022));
    vec3 t = tri(q, Ng, 5.0); alb *= 0.88 + 0.16 * t.x;
    float seal = smoothstep(-0.0038, -0.003, vis);
    alb = mix(alb, vec3(0.012), seal); coat = 1.0 - seal; rough = mix(rough, 0.6, seal);
    float gl = smoothstep(0.0008, 0.0016, vis); alb = mix(alb, vec3(0.004, 0.0045, 0.006), gl); coat = mix(coat * 0.7, 0.42, gl);
    float rimL = smoothstep(0.0045, 0.0, abs(vis + 0.0012)); N = normalize(N + vec3(0.0, sign(q.y - 0.018), 0.0) * rimL * 0.35); rough = mix(rough, 0.12, gl);
    float pr = length(q.yz - vec2(0.018, 0.0)), pv = smoothstep(0.0134, 0.0126, pr) * smoothstep(0.108, 0.112, abs(q.x));
    alb = mix(alb, vec3(0.03) + 0.05 * smoothstep(0.0012, 0.0006, abs(q.y - 0.018)) * step(pr, 0.008) + 0.03 * smoothstep(0.0009, 0.0003, abs(pr - 0.0105)), pv); coat *= 1.0 - pv; rough = mix(rough, 0.5, pv);
    if (abs(q.y + 0.122 + 0.18 * max(0.0, q.z)) < 0.0085) { alb = vec3(0.012); rough = 0.75; coat = 0.0; }
  } else if (kind == 11 || kind == 12) { // 赛车服拼色
    float k1, k2, cav; vec3 q = vO, G;
    if (kind == 11) {
      float u = abs(q.x + 0.362); k1 = u - 0.098 - 0.34 * (0.99 - q.y); k2 = q.y - 0.80 + 0.5 * (u - 0.16);
      ${TORSO_UV}
      // 大褶之上再叠一层转了 60 度的小褶
      vec4 f = texture(tFold, tuv), f2 = texture(tFold, vec2(tuv.x * 0.5 - tuv.y * 0.866, tuv.x * 0.866 + tuv.y * 0.5) * 2.2 + 0.4);
      vec2 g = (f2.xy - 0.5) * ${SLOPE}.0, sl = (f.xy - 0.5) * ${SLOPE}.0 * 1.7 + vec2(g.x * 0.5 + g.y * 0.866, g.y * 0.5 - g.x * 0.866) * 0.75;
      cav = 0.62 + (f.z - 0.62) * 1.7 + (f2.z - 0.62) * 0.8; G = mat3(modelMatrix) * (te1 * sl.x + te2 * sl.y);
    } else {
      float a = vUv.x / 0.32 * 6.2831853; k1 = (cos(a - 0.35) * 0.5 + 0.5) * 0.17 - 0.052 - vUv.y * 0.36; k2 = 0.2 - vUv.y;
      vec4 f = texture(tArm, vec2(vUv.x / 0.32, vUv.y / ${ARM_LEN.toFixed(4)})); vec2 sl = (f.xy - 0.5) * ${SLOPE}.0; cav = f.z;
      float dt = sign(Ux.x * Uy.y - Uy.x * Ux.y);
      G = sl.x * dt * normalize(Px * Uy.y - Py * Ux.y) + sl.y * dt * normalize(Py * Ux.x - Px * Uy.x);
    }
    N = normalize(Ng - (G - dot(G, Ng) * Ng));
    float red = smoothstep(-0.0008, 0.0008, min(k1, k2)), wh = smoothstep(-0.0008, 0.0008, min(k1 + 0.0085, k2 + 0.0085)) * (1.0 - red);
    float ch = smoothstep(0.0008, -0.0008, abs(k1 - 0.03) - 0.004) * red;
    alb = mix(vec3(0.0195, 0.0205, 0.024), vec3(0.23, 0.0105, 0.012), red); alb = mix(alb, vec3(0.42), max(wh, ch)); alb *= clamp(vC.r / 0.021, 0.25, 1.3);
    vec3 t = tri(vO, Ng, 4.0), t2 = tri(vO, Ng, 23.0);
    // 斜纹织法，像素跟不上时淡出，避免摩尔纹
    float w = sin((q.x + q.y * 1.3 + q.z) * 2300.0) * sin((q.x - q.y + q.z * 0.4) * 2300.0) * smoothstep(0.0009, 0.0003, fp);
    float stitch = smoothstep(0.0011, 0.0004, abs(k1 + 0.013)) * step(0.0, sin(q.y * 1500.0)) * step(0.0, k2);
    alb *= 0.84 + 0.3 * t.x + 0.09 * w; alb = mix(alb, vec3(0.2), stitch * 0.5);
    alb *= mix(0.6, 1.1, smoothstep(0.15, 0.85, cav)); occ *= mix(0.34, 1.0, smoothstep(0.05, 0.6, cav));
    N = normalize(N + (t2 - 0.5) * 0.24 * df); sheen = 0.035;
  } else if (kind == 14) {            // 裤子
    vec3 g, no = transpose(mat3(modelMatrix)) * Ng; float cav = folds(vO, no, 4.4, g); vec3 G = mat3(modelMatrix) * g * 1.25;
    N = normalize(Ng - (G - dot(G, Ng) * Ng)); vec3 t = tri(vO, Ng, 4.0), t2 = tri(vO, Ng, 23.0);
    alb *= (0.84 + 0.3 * t.x) * mix(0.6, 1.1, smoothstep(0.15, 0.85, cav)); occ *= mix(0.4, 1.0, smoothstep(0.1, 0.6, cav)); N = normalize(N + (t2 - 0.5) * 0.24 * df); sheen = 0.035;
  } else if (kind == 15) {            // 刷漆的钢管与铝板：磕碰露底、积灰
    vec3 t = tri(vO, Ng, 2.6), t2 = tri(vO, Ng, 19.0), t3 = tri(vO, Ng, 7.0);
    float chip = smoothstep(0.735, 0.75, t.x * 0.62 + t2.x * 0.3 + t3.z * 0.12), sc = smoothstep(0.9, 0.93, texture(tNoise, vec2(dot(vO, vec3(1.3, 9.0, 1.7)), dot(vO, vec3(140.0, 20.0, 160.0)))).g + t.y * 0.25);
    alb *= 0.8 + 0.34 * t.y + 0.12 * t3.x; alb = mix(alb, vec3(0.3, 0.3, 0.29), max(chip, sc * 0.35)); metal = chip * 0.7; hh = -0.0002 * chip;
    float du = smoothstep(0.25, 0.95, Ng.y) * smoothstep(0.35, 0.7, t.z * 0.6 + t3.y * 0.4); alb = mix(alb, vec3(0.12, 0.11, 0.092), du * 0.35);
    rough = clamp(rough + (t3.x - 0.5) * 0.24 + du * 0.3, 0.12, 1.0);
  } else {
    vec3 t = tri(vO, Ng, 12.0); alb *= 0.86 + 0.28 * t.z; rough = clamp(rough + (t.x - 0.5) * 0.12, 0.05, 1.0);
  }
  N = bump(N, hh, 1.0);
  vec3 Lf = vec3(0.0, 0.47, -0.883);
  float nf = (0.42 + 0.58 * dot(N, Lf)) / max(0.42 + 0.58 * dot(Ng, Lf), 0.12);
  float nl = (0.5 + 0.5 * dot(N, vec3(-0.95, 0.31, 0.0))) / max(0.5 + 0.5 * dot(Ng, vec3(-0.95, 0.31, 0.0)), 0.15);
  float nr = (0.5 + 0.5 * dot(N, vec3(0.95, 0.31, 0.0))) / max(0.5 + 0.5 * dot(Ng, vec3(0.95, 0.31, 0.0)), 0.15);
  vec3 E = fF * vB.x * clamp(nf, 0.3, 1.9) + fL * vB.y * clamp(nl, 0.4, 1.7) + fR * vB.z * clamp(nr, 0.4, 1.7) + (fF + fL + fR) * 0.33 * (vB.w * 0.45 + 0.0035) * clamp((0.56 + 0.44 * N.y) / max(0.56 + 0.44 * Ng.y, 0.14), 0.35, 2.0); // 环境光上强下弱
  E *= occ;
  float nv = sat(dot(N, Vw));
  vec3 R = reflect(-Vw, N);
  vec3 F0 = mix(vec3(0.04), alb, metal);
  vec3 F = F0 + (max(vec3(1.0 - rough), F0) - F0) * pow(1.0 - nv, 5.0);
  vec3 S = windows(vP, R, rough, vB) + E * 0.25;
  float em = (1.0 - rough * 0.9) * (1.0 - rough * 0.45);
  vec3 col = alb * (1.0 - metal) * E + S * F * em;
  if (coat > 0.0) {
    vec3 R2 = reflect(-Vw, Ng); float fc = 0.04 + 0.96 * pow(1.0 - sat(dot(Ng, Vw)), 5.0);
    fc = min(fc, 0.62) * coat;
    col = col * (1.0 - fc) + windows(vP, R2, kind == 10 ? 0.16 : 0.08, max(vB, vec4(0.05))) * fc;
  }
  col += sheen * E * pow(1.0 - nv, 3.0) * 2.4;
  o = vec4(col + emi, 1.0);
}`;

// ---------------------------------------------------------------- 静态舱体
function buildShell(b) {
  // 仪表台
  b.inward(surf(110, 60, (u, t) => dashPoint(u * 2 - 1, t)), M.flock);
  // 靠近风挡的除雾槽与缝线
  for (const [x0, x1] of [[-0.6, -0.42], [-0.36, -0.16], [-0.09, 0.12], [0.18, 0.38], [0.44, 0.6]]) {
    const pts = [];
    for (let k = 0; k <= 6; k++) {
      const p = dashPoint(lerp(x0, x1, k / 6) / 0.765, 0.125);
      pts.push(p.add(V(0, 0.0008, 0)));
    }
    b.add(tube(pts, 0.0034, 14, 6), M.rubber);
  }
  for (const t of [0.29, 0.415]) {
    const pts = [];
    for (let k = 0; k <= 40; k++) pts.push(dashPoint(-0.97 + (1.94 * k) / 40, t).add(V(0, -0.0002, 0)));
    b.add(tube(pts, 0.0009, 120, 5), M.rubber);
  }
  // A 柱
  for (const s of [-1, 1]) {
    b.inward(surf(10, 40, (u, v) => {
      const e = GLASS.at(s < 0 ? 0 : 1, v);
      const d = V(s * lerp(0.762, 0.62, v), lerp(0.925, 1.392, v), lerp(-0.79, -0.235, v));
      const p = e.lerp(d, u);
      p.x -= s * 0.021 * Math.sin(u * Math.PI);
      p.y -= 0.004 * Math.sin(u * Math.PI);
      return p;
    }), M.pillar);
    // 车门上框、腰线、门板
    b.add(tube([V(s * 0.62, 1.392, -0.235), V(s * 0.612, 1.4, 0.0), V(s * 0.606, 1.385, 0.36)], 0.024, 24, 10), M.pillar);
    b.inward(surf(40, 28, (u, v) => {
      const z = lerp(-0.98, 1.15, u);
      const y = lerp(0.945, 0.255, v);
      const x = 0.735 + 0.035 * smooth(0.02, 0.12, v) + 0.012 * Math.sin(v * 5);
      return V(s * x, y, z);
    }), M.carbon);
    b.add(tube([V(s * 0.742, 0.945, -0.82), V(s * 0.744, 0.948, -0.2), V(s * 0.74, 0.945, 0.7), V(s * 0.74, 0.94, 1.14)], 0.0165, 34, 10), M.pillar);
    // B 柱
    b.inward(surf(8, 20, (u, v) => V(s * lerp(0.75, 0.6, v), lerp(0.93, 1.4, v), lerp(0.36, 0.5, u))), M.pillar);
    // 防滚架：A 柱管 + 车顶纵梁
    const cg = [V(s * 0.7, 0.4, -0.66), V(s * 0.69, 0.7, -0.75), V(s * 0.662, 0.915, -0.845), V(s * 0.603, 1.18, -0.565), V(s * 0.558, 1.385, -0.318), V(s * 0.542, 1.428, -0.2), V(s * 0.53, 1.424, 0.1), V(s * 0.53, 1.424, 0.75)];
    b.add(tube(cg, 0.0195, 90, 14), M.cage);
    // 门杠
    b.add(tube([V(s * 0.72, 0.9, -1.04), V(s * 0.7, 0.62, -0.1), V(s * 0.69, 0.42, 0.6)], 0.0195, 30, 12), M.cage);
    b.add(tube([V(s * 0.695, 0.32, -0.9), V(s * 0.7, 0.62, -0.05), V(s * 0.69, 0.84, 0.6)], 0.0195, 30, 12), M.cage);
  }
  // 右侧 A 柱护套
  b.add(tube([V(0.664, 0.9, -0.85), V(0.636, 1.04, -0.713), V(0.598, 1.2, -0.543), V(0.575, 1.31, -0.41)], 0.0275, 40, 16), M.foam);
  b.add(tube([V(0.576, 1.305, -0.416), V(0.5735, 1.317, -0.402)], 0.0288, 4, 16), M.rubber);
  // 横杠与车顶
  b.add(tube([V(-0.548, 1.424, -0.262), V(0, 1.462, -0.3), V(0.548, 1.424, -0.262)], 0.0185, 40, 12), M.cage);
  b.add(tube([V(-0.52, 1.424, 0.62), V(0, 1.43, 0.18), V(0.52, 1.42, -0.25)], 0.0185, 30, 12), M.cage);
  b.inward(surf(40, 40, (u, v) => {
    const x = (u * 2 - 1) * lerp(0.6, 0.62, v);
    return V(x, 1.435 + 0.035 * (1 - (u * 2 - 1) ** 2) * smooth(0, 0.3, v) + 0.012 * smooth(0, 0.1, v), lerp(-0.345, 1.0, v) - 0.05 * (1 - (u * 2 - 1) ** 2) * (1 - v));
  }), M.paint);
  // 风挡下沿到仪表台之间的黑色封条
  b.inward(surf(60, 6, (u, v) => {
    const e = GLASS.at(u, 0.004);
    const d = dashPoint((u * 2 - 1) * 0.95, 0.05);
    return V(lerp(e.x, d.x, v), lerp(e.y, d.y + 0.001, v) - 0.006 * Math.sin(v * Math.PI), lerp(e.z, d.z, v));
  }), M.rubber);
  // 遮阳板与顶部黑边
  b.inward(surf(40, 4, (u, v) => {
    const e = GLASS.at(u, 1.0);
    return V(e.x * 1.03, e.y - 0.004 + 0.07 * v, e.z + 0.012 + 0.1 * v);
  }), M.pillar);
  // 地板、火墙、后隔板（主要作为遮光体）
  b.inward(surf(6, 6, (u, v) => V(lerp(-0.82, 0.82, u), 0.28, lerp(-1.12, 1.2, v))), M.rubber);
  b.inward(surf(6, 6, (u, v) => V(lerp(-0.78, 0.78, u), lerp(0.28, 0.9, v), -1.08)), M.rubber);
  b.inward(surf(10, 6, (u, v) => V(lerp(-0.78, 0.78, u), lerp(0.28, 1.02, v), 1.15)), M.rubber);
}

function buildConsole(b) {
  // 中控面板：略微后仰的斜面
  const P = new THREE.Matrix4().compose(V(-0.022, 0.722, -0.548), new THREE.Quaternion().setFromEuler(new THREE.Euler(-0.2, 0.03, 0)), V(1, 1, 1));
  const at = (x, y, z, rx = 0, ry = 0, rz = 0) => P.clone().multiply(mt(x, y, z, rx, ry, rz));
  b.add(rbox(0.186, 0.262, 0.05, 0.008, 5), M.plastic, at(0, 0, -0.026));
  const face = surf(12, 18, (u, v) => V((u - 0.5) * 0.176, (v - 0.5) * 0.252, 0.0008));
  // 面板使用标签图集左半
  const uv = face.attributes.uv;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * 0.7, uv.getY(i));
  b.add(face, { c: [1, 1, 1], m: [0.5, 0, 6, 1] }, at(0, 0, 0));
  for (const [x, y] of [[-0.08, 0.118], [0.08, 0.118], [-0.08, -0.118], [0.08, -0.118]]) b.add(cyl(0.0032, 0.0032, 0.003, 10), M.alu, at(x, y, 0.002, Math.PI / 2));
  // 第一排：旋钮 / 旋钮 / 红色启动键
  const knob = (x, y, r, a, m = M.black) => {
    b.add(cyl(r * 0.88, r, 0.016, 24), m, at(x, y, 0.009, Math.PI / 2));
    b.add(rbox(0.0022, r * 0.8, 0.0014, 0.0005, 2), M.white, at(x + Math.sin(a) * r * 0.45, y + Math.cos(a) * r * 0.45, 0.0176, 0, 0, -a));
  };
  knob(-0.058, 0.078, 0.0115, -0.6);
  knob(0.002, 0.076, 0.0155, 0.7);
  b.add(cyl(0.0205, 0.0215, 0.006, 28), M.alu, at(0.058, 0.077, 0.004, Math.PI / 2));
  const dome = new THREE.SphereGeometry(0.0168, 24, 12, 0, TAU, 0, Math.PI * 0.42);
  b.add(dome, M.red, at(0.058, 0.077, -0.0005, Math.PI / 2));
  // 拨杆
  const toggle = (x, y, up, tip = M.alu) => {
    b.add(cyl(0.0058, 0.0062, 0.005, 6), M.steel, at(x, y, 0.003, Math.PI / 2));
    b.add(cyl(0.0021, 0.003, 0.018, 8), M.steel, at(x, y + (up ? 0.005 : -0.005), 0.0125, Math.PI / 2 - (up ? 0.5 : -0.5)));
    b.add(new THREE.SphereGeometry(0.0034, 10, 8), tip, at(x, y + (up ? 0.0094 : -0.0094), 0.0204));
  };
  const rows = [[0.026, [1, 0, 1, 1]], [-0.012, [1, 1, 0, 1]], [-0.052, [0, 1, 1, 0]]];
  rows.forEach(([y, up], r) => up.forEach((u, c) => toggle(-0.063 + c * 0.042, y, u, r === 0 && c === 1 ? M.red : r === 2 && c === 0 ? M.yellow : M.alu)));
  for (let c = 0; c < 3; c++) knob(-0.052 + c * 0.052, -0.095, 0.0095, -0.9 + c * 0.8);
  // 右侧拉环
  const ring = new THREE.TorusGeometry(0.052, 0.0027, 10, 56);
  b.add(ring, M.steel, mt(0.285, 0.762, -0.556, -0.08, 0.15, 0));
  b.add(rbox(0.02, 0.012, 0.014, 0.003, 3), M.steel, mt(0.285, 0.815, -0.562));
  b.add(cyl(0.004, 0.004, 0.022, 10), M.alu, mt(0.285, 0.818, -0.557, 0, 0, Math.PI / 2));
  // 扣板与出风口
  b.add(rbox(0.048, 0.016, 0.006, 0.003, 3), M.black, mt(0.165, 0.79, -0.567, -0.1));
  const fr = [];
  for (let k = 0; k < 40; k++) {
    const a = (k / 40) * TAU;
    const sx = Math.sign(Math.cos(a)) * Math.pow(Math.abs(Math.cos(a)), 0.35);
    const sy = Math.sign(Math.sin(a)) * Math.pow(Math.abs(Math.sin(a)), 0.35);
    fr.push(V(0.515 + sx * 0.052, 0.752 + sy * 0.03, -0.56 + (sy < 0 ? -0.006 : 0.002)));
  }
  b.add(tube(fr, 0.0028, 80, 8, true), M.plastic);
  for (let k = 0; k < 4; k++) b.add(rbox(0.086, 0.0035, 0.012, 0.0015, 2), M.plastic, mt(0.515, 0.733 + k * 0.0125, -0.565, 0.4));
}

function buildColumn(b) {
  const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(-WHEEL.tilt, 0, 0));
  const C = V(WHEEL.x, WHEEL.y, WHEEL.z);
  const n = V(0, 0, 1).applyQuaternion(q);
  const along = (d) => C.clone().addScaledVector(n, -d);
  const rot = q.clone().multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(Math.PI / 2, 0, 0)));
  const at = (d) => new THREE.Matrix4().compose(along(d), rot, V(1, 1, 1));
  b.add(cyl(0.021, 0.024, 0.26, 22), M.black, at(0.255));
  b.add(cyl(0.0345, 0.0345, 0.012, 32), M.gold, at(0.112));
  b.add(cyl(0.0295, 0.0345, 0.012, 32), M.gold, at(0.1));
  b.add(cyl(0.0305, 0.0305, 0.02, 32), M.gold, at(0.13));
  // 显示屏外壳
  const D = new THREE.Matrix4().compose(V(-0.366, 0.997, -0.512), new THREE.Quaternion().setFromEuler(new THREE.Euler(-0.3, 0.12, 0, 'YXZ')), V(1, 1, 1));
  b.add(rbox(0.164, 0.103, 0.024, 0.007, 6), M.plastic, D.clone().multiply(mt(0, 0, -0.0125)));
  const s = surf(4, 4, (u, v) => V((u - 0.5) * 0.148, (v - 0.5) * 0.085, 0.0006));
  b.add(s, { c: [0, 0, 0], m: [0.1, 0, 8, 1] }, D);
  b.add(rbox(0.05, 0.05, 0.11, 0.008, 3), M.black, mt(-0.366, 0.94, -0.56, -0.3));
  // 组合杆
  for (const [sx, len] of [[-1, 0.1], [1, 0.1]]) {
    const p = along(0.135);
    b.add(tube([p.clone().add(V(sx * 0.025, 0.004, 0)), p.clone().add(V(sx * 0.07, 0.016, 0.004)), p.clone().add(V(sx * (0.03 + len), 0.026, 0.012))], 0.0052, 14, 8), M.plastic);
  }
}

function buildSeat(b) {
  // 桶形座椅：靠背 + 两侧翼
  b.add(surf(46, 50, (u, v) => {
    const a = (u * 2 - 1) * 1.62;
    const y = lerp(0.35, 1.32, v);
    const w = lerp(0.2, 0.235, smooth(0.1, 0.5, v)) * lerp(1, 0.78, smooth(0.62, 1, v));
    const d = lerp(0.17, 0.19, smooth(0.2, 0.6, v)) * lerp(1, 0.86, smooth(0.7, 1, v));
    return V(-0.362 + Math.sin(a) * w, y, 0.46 - Math.cos(a) * 0.05 - (1 - Math.cos(a)) * d * (0.75 + 0.25 * Math.sin(v * 3)) + 0.05 * v);
  }), M.seat);
  const edge = [];
  for (let k = 0; k <= 30; k++) {
    const v = k / 30;
    const a = 1.62;
    const y = lerp(0.35, 1.32, v);
    const w = lerp(0.2, 0.235, smooth(0.1, 0.5, v)) * lerp(1, 0.78, smooth(0.62, 1, v));
    const d = lerp(0.17, 0.19, smooth(0.2, 0.6, v)) * lerp(1, 0.86, smooth(0.7, 1, v));
    edge.push(V(-0.362 + Math.sin(a) * w, y, 0.46 - Math.cos(a) * 0.05 - (1 - Math.cos(a)) * d * (0.75 + 0.25 * Math.sin(v * 3)) + 0.05 * v));
  }
  b.add(tube(edge, 0.009, 60, 8), M.seat);
}

function buildWheel() {
  const b = new Build();
  const R = WHEEL.R;
  // 轮圈：略椭圆断面，正上方黄色标记
  const rim = surf(160, 20, (u, v) => {
    const a = u * TAU;
    const t = v * TAU;
    const r0 = 0.0147 + 0.0012 * smooth(0.4, 0.75, Math.abs(Math.cos(a)));
    const r = R + Math.cos(t) * r0;
    return V(Math.cos(a) * r, Math.sin(a) * r, Math.sin(t) * 0.0163);
  }, [6, 1]);
  const p = rim.attributes.position;
  const n = p.count;
  const c = new Float32Array(n * 3);
  const m = new Float32Array(n * 4);
  for (let i = 0; i < n; i++) {
    const a = Math.atan2(p.getY(i), p.getX(i));
    const mark = Math.abs(a - Math.PI / 2) < 0.075;
    // 双手常握的三点、九点位置磨得发亮发暗
    const worn = Math.exp(-((Math.min(Math.abs(a), Math.PI - Math.abs(a)) / 0.42) ** 2));
    c.set(mark ? M.yellow.c : [0.037, 0.0372, 0.039].map((v) => v * lerp(1, 0.6, worn)), i * 3);
    m.set(mark ? M.yellow.m : [lerp(0.95, 0.66, worn), 0, 1, 1], i * 4);
  }
  // 首尾法线缝合
  const nn = rim.attributes.normal;
  for (let j = 0; j <= 20; j++) {
    const a = j * 161;
    const e = a + 160;
    const v = V().fromBufferAttribute(nn, a).add(V().fromBufferAttribute(nn, e)).normalize();
    nn.setXYZ(a, v.x, v.y, v.z);
    nn.setXYZ(e, v.x, v.y, v.z);
  }
  rim.setAttribute('color', new THREE.BufferAttribute(c, 3));
  rim.setAttribute('aMat', new THREE.BufferAttribute(m, 4));
  b.add(rim);
  // 缝线
  for (let k = 0; k < 150; k++) {
    const a = (k / 150) * TAU;
    const g = new THREE.CapsuleGeometry(0.00062, 0.0032, 2, 5);
    b.add(g, { c: [0.16, 0.16, 0.17], m: [0.8, 0, 0, 1] }, mt(Math.cos(a) * (R - 0.0152), Math.sin(a) * (R - 0.0152), 0.0016, 0, 0, a + (k % 2 ? 0.55 : -0.55)));
  }
  // 三辐：碟形下沉
  const dish = 0.068;
  const depth = (r) => -dish * (1 - smooth(0.03, 0.142, r));
  for (const a of [0, Math.PI, -Math.PI / 2]) {
    const sh = new THREE.Shape();
    const w0 = 0.021;
    const w1 = 0.0165;
    sh.moveTo(0.02, -w0);
    sh.lineTo(0.09, -w1);
    sh.quadraticCurveTo(0.125, -w1, 0.147, -0.026);
    sh.lineTo(0.147, 0.026);
    sh.quadraticCurveTo(0.125, w1, 0.09, w1);
    sh.lineTo(0.02, w0);
    for (const [x, r] of [[0.066, 0.0085], [0.089, 0.0072], [0.109, 0.006]]) {
      const h = new THREE.Path();
      h.absarc(x, 0, r, 0, TAU);
      sh.holes.push(h);
    }
    const g = new THREE.ExtrudeGeometry(sh, { depth: 0.0036, bevelEnabled: true, bevelSize: 0.0009, bevelThickness: 0.0009, bevelSegments: 2, curveSegments: 14 });
    const gp = g.attributes.position;
    for (let i = 0; i < gp.count; i++) gp.setZ(i, gp.getZ(i) - 0.0018 + depth(Math.hypot(gp.getX(i), gp.getY(i))));
    g.computeVertexNormals();
    b.add(indexed(g), { c: [0.36, 0.365, 0.38], m: [0.44, 1, 5, 1] }, mt(0, 0, 0, 0, 0, a));
  }
  b.add(cyl(0.041, 0.041, 0.006, 40), M.black, mt(0, 0, -dish, Math.PI / 2));
  b.add(cyl(0.027, 0.031, 0.02, 32), M.black, mt(0, 0, -dish + 0.011, Math.PI / 2));
  b.add(cyl(0.0225, 0.0225, 0.003, 32), { c: [0.03, 0.03, 0.034], m: [0.3, 0, 0, 1] }, mt(0, 0, -dish + 0.0222, Math.PI / 2));
  for (let k = 0; k < 6; k++) {
    const a = (k / 6) * TAU + 0.26;
    b.add(cyl(0.0034, 0.0034, 0.004, 6), M.steel, mt(Math.cos(a) * 0.0355, Math.sin(a) * 0.0355, -dish + 0.0045, Math.PI / 2));
  }
  // 拇指按键
  for (const [x, y, mm] of [[-0.064, 0.026, M.red], [0.064, 0.026, M.yellow], [-0.05, 0.03, M.alu], [0.05, 0.03, M.alu]]) {
    b.add(cyl(0.0064, 0.0068, 0.012, 16), M.plastic, mt(x, y, depth(0.066) + 0.006, Math.PI / 2));
    b.add(cyl(0.0046, 0.0048, 0.005, 16), mm, mt(x, y, depth(0.066) + 0.013, Math.PI / 2));
  }
  for (const s of [-1, 1]) b.add(rbox(0.05, 0.016, 0.004, 0.0015, 3), M.black, mt(s * 0.05, 0.026, depth(0.058), 0, 0, 0));
  // 换挡拨片
  for (const s of [-1, 1]) {
    b.add(surf(10, 12, (u, v) => {
      const a = (s > 0 ? 0.02 : Math.PI - 0.02) + (v - 0.5) * 0.62;
      const r = lerp(0.045, 0.118, u);
      return V(Math.cos(a) * r, Math.sin(a) * r, -dish - 0.012 + 0.012 * u);
    }), M.carbon);
  }
  return b.merge();
}

function buildLever() {
  const b = new Build();
  b.add(tube([V(0, -0.36, 0.02), V(0, -0.18, 0.008), V(0, -0.035, 0)], 0.0075, 20, 10), M.alu);
  b.add(cyl(0.0135, 0.0165, 0.066, 22), M.suede, mt(0, 0, 0));
  b.add(new THREE.SphereGeometry(0.0138, 18, 10, 0, TAU, 0, Math.PI / 2), M.suede, mt(0, 0.033, 0));
  b.add(cyl(0.0172, 0.0172, 0.004, 22), M.gold, mt(0, -0.035, 0));
  return b.merge();
}

// ---------------------------------------------------------------- 贴图：中控标签、仪表屏
function labelTexture(pages) {
  const c = document.createElement('canvas');
  c.width = 1024;
  c.height = 1024;
  const T = new THREE.CanvasTexture(c);
  T.colorSpace = THREE.SRGBColorSpace;
  T.anisotropy = 8;
  T.generateMipmaps = true;
  T.minFilter = THREE.LinearMipmapLinearFilter;
  const redraw = () => {
    drawLabels(c.getContext('2d'));
    drawPrints(c.getContext('2d'), pages());
    T.needsUpdate = true;
  };
  redraw();
  onLang(redraw);
  return T;
}

function drawLabels(x) {
  const [knobs, ...rows] = tr('panel');
  const diffs = rows.pop();
  const face = lang() === 'en' ? '"Helvetica Neue",Arial,sans-serif' : '"PingFang SC","Noto Sans SC",sans-serif';
  x.fillStyle = '#212327';
  x.fillRect(0, 0, 1024, 1024);
  const W = 717;
  for (let i = 0; i < 5200; i++) {
    x.fillStyle = `rgba(${Math.random() < 0.5 ? '255,255,255' : '0,0,0'},${Math.random() * 0.05})`;
    x.fillRect(Math.random() * W, Math.random() * 1024, 1 + Math.random() * 3, 1);
  }
  x.strokeStyle = 'rgba(214,216,218,.62)';
  x.lineWidth = 3;
  const rr = (a, b, w, h, r) => {
    x.beginPath();
    x.roundRect(a, b, w, h, r);
    x.stroke();
  };
  rr(18, 18, W - 36, 988, 22);
  x.beginPath();
  x.moveTo(40, 319);
  x.lineTo(W - 40, 319);
  x.stroke();
  x.fillStyle = 'rgba(224,226,228,.86)';
  x.textAlign = 'center';
  x.font = `600 ${lang() === 'en' ? 22 : 25}px ${face}`;
  const X = (m) => (m / 0.176 + 0.5) * W;
  const Y = (m) => (0.5 - m / 0.252) * 1024;
  const t = (s, a, b, f) => {
    if (f) x.font = f;
    x.fillText(s, X(a), Y(b));
  };
  // 分隔线以上是旋钮与启动键，以下是拨杆，标签各归各行
  knobs.forEach((s, k) => t(s, -0.058 + k * 0.058 + (k === 1 ? 0.002 : 0), 0.0502));
  // 刻度
  for (const [cx, cy, r, n] of [[-0.058, 0.078, 0.0165, 7], [0.002, 0.076, 0.021, 9]]) {
    for (let k = 0; k < n; k++) {
      const a = -2.2 + (4.4 * k) / (n - 1);
      x.beginPath();
      x.moveTo(X(cx + Math.sin(a) * r), Y(cy + Math.cos(a) * r));
      x.lineTo(X(cx + Math.sin(a) * r * 1.16), Y(cy + Math.cos(a) * r * 1.16));
      x.stroke();
    }
  }
  x.font = `500 ${lang() === 'en' ? 20 : 21}px ${face}`;
  rows.forEach((r, i) => r.forEach((s, k) => t(s, -0.063 + k * 0.042, [0.0405, 0.0035, -0.0365][i])));
  diffs.forEach((s, k) => t(s, -0.052 + k * 0.052, -0.0745));
}

// 图集右栏：断电与灭火标志、车手铭牌、两页手写路书
function drawPrints(x, lines) {
  const en = lang() === 'en';
  const box = ([a, b, w, h], f) => {
    x.save();
    x.beginPath();
    x.rect(a, b, w, h);
    x.clip();
    x.translate(a, b);
    f(w, h);
    x.restore();
  };
  x.textAlign = 'center';
  box(ATLAS.spark, (w, h) => {
    x.fillStyle = '#1b1d20';
    x.fillRect(0, 0, w, h);
    x.fillStyle = '#2b57b8';
    x.strokeStyle = '#e9ebec';
    x.lineWidth = 7;
    x.lineJoin = 'round';
    x.beginPath();
    x.moveTo(w / 2, 12);
    x.lineTo(w - 10, h - 16);
    x.lineTo(10, h - 16);
    x.closePath();
    x.fill();
    x.stroke();
    x.fillStyle = '#e8362a';
    x.beginPath();
    for (const [p, q] of [[78, 38], [50, 84], [70, 84], [58, 118], [94, 72], [73, 72], [88, 44]]) x.lineTo(p, q);
    x.closePath();
    x.fill();
  });
  box(ATLAS.fire, (w, h) => {
    x.fillStyle = '#1b1d20';
    x.fillRect(0, 0, w, h);
    x.fillStyle = '#eceded';
    x.strokeStyle = '#d42a20';
    x.lineWidth = 12;
    x.beginPath();
    x.arc(w / 2, h / 2, 54, 0, TAU);
    x.fill();
    x.stroke();
    x.fillStyle = '#d42a20';
    x.font = '800 78px "Helvetica Neue",Arial,sans-serif';
    x.fillText('E', w / 2, h / 2 + 28);
  });
  box(ATLAS.plate, (w, h) => {
    x.fillStyle = '#c9c7bd';
    x.fillRect(0, 0, w, h);
    x.fillStyle = '#1d1f22';
    x.fillRect(0, 0, 84, h);
    x.fillStyle = '#e8e9e8';
    x.font = '800 54px "Helvetica Neue",Arial,sans-serif';
    x.fillText('27', 42, 64);
    x.fillStyle = '#1d1f22';
    x.font = en ? '700 27px "Helvetica Neue",Arial,sans-serif' : '700 34px "PingFang SC","Noto Sans SC",sans-serif';
    x.fillText(tr('title'), 187, en ? 40 : 44, 196);
    x.font = '500 19px "Helvetica Neue",Arial,sans-serif';
    x.fillText('5.0 km', 187, 72);
  });
  const page = (list, w, h) => {
    x.fillStyle = '#cfcaba';
    x.fillRect(0, 0, w, h);
    x.strokeStyle = 'rgba(80,110,160,.38)';
    x.lineWidth = 1.4;
    for (let k = 0; k < 12; k++) {
      x.beginPath();
      x.moveTo(8, 38 + k * 28);
      x.lineTo(w - 8, 38 + k * 28);
      x.stroke();
    }
    x.fillStyle = '#23262e';
    x.textAlign = 'left';
    x.font = en ? '600 23px "Bradley Hand","Segoe Print","Comic Sans MS",cursive' : '600 24px "Kaiti SC","STKaiti","KaiTi",serif';
    list.forEach((s, k) => {
      x.save();
      x.translate(16 + (k % 3) * 2, 33 + k * 28);
      x.rotate(((k * 7) % 5 - 2) * 0.004);
      x.fillText(s, 0, 0, w - 28);
      x.restore();
    });
    // 翻得多了，页角有点脏
    const g = x.createRadialGradient(w, h, 10, w, h, 170);
    g.addColorStop(0, 'rgba(70,58,40,.42)');
    g.addColorStop(1, 'rgba(70,58,40,0)');
    x.fillStyle = g;
    x.fillRect(0, 0, w, h);
  };
  box(ATLAS.left, (w, h) => page(lines.slice(0, 12), w, h));
  box(ATLAS.right, (w, h) => page(lines.slice(12, 24), w, h));
  x.textAlign = 'center';
}

export class DashDisplay {
  constructor() {
    this.c = document.createElement('canvas');
    this.c.width = 512;
    this.c.height = 284;
    this.x = this.c.getContext('2d');
    this.tex = new THREE.CanvasTexture(this.c);
    this.tex.colorSpace = THREE.SRGBColorSpace;
    this.tex.minFilter = THREE.LinearMipmapLinearFilter;
    this.tex.generateMipmaps = true;
    this.key = '';
  }

  draw(d) {
    const gear = d.gear === 0 ? 'N' : d.gear < 0 ? 'R' : String(d.gear);
    const v = Math.round(d.kmh);
    const seg = Math.round(clamp((d.rpm - 2200) / 5200) * 15);
    const key = `${gear}|${v}|${seg}|${Math.round(d.temp)}|${d.dist}|${d.shift ? 1 : 0}`;
    if (key === this.key) return;
    this.key = key;
    const { x } = this;
    x.fillStyle = '#04060a';
    x.fillRect(0, 0, 512, 284);
    for (let i = 0; i < 15; i++) {
      x.fillStyle = i < seg ? (d.shift ? '#4aa8ff' : i < 8 ? '#3ddc72' : i < 12 ? '#ffc52e' : '#ff4438') : '#161a20';
      x.fillRect(18 + i * 32, 14, 26, 20);
    }
    x.fillStyle = '#f4f7fa';
    x.textAlign = 'center';
    x.textBaseline = 'alphabetic';
    x.font = '800 218px "Helvetica Neue",Arial,sans-serif';
    x.fillText(gear, 118, 244);
    x.textAlign = 'right';
    x.font = '700 84px "Helvetica Neue",Arial,sans-serif';
    x.fillText(String(v), 440, 124);
    x.font = '500 26px "Helvetica Neue",Arial,sans-serif';
    x.fillStyle = '#9fb0bf';
    x.fillText('km/h', 500, 124);
    x.strokeStyle = '#303842';
    x.lineWidth = 2;
    x.beginPath();
    x.moveTo(236, 146);
    x.lineTo(500, 146);
    x.stroke();
    x.fillStyle = '#dfe7ee';
    x.font = '600 38px "Helvetica Neue",Arial,sans-serif';
    x.fillText(`${Math.round(d.rpm / 50) * 50}`, 440, 190);
    x.fillText(`${Math.round(d.temp)}°`, 330, 242);
    x.fillText(d.dist, 500, 242);
    x.font = '500 22px "Helvetica Neue",Arial,sans-serif';
    x.fillStyle = '#9fb0bf';
    x.fillText('rpm', 500, 190);
    this.tex.needsUpdate = true;
  }
}

// ---------------------------------------------------------------- 光照烘焙：从各方向投深度，累积每个顶点能看见的车窗
function bakeLight(renderer, meshes, moving) {
  let n = 0;
  for (const m of meshes) n += m.geometry.attributes.position.count;
  const W = 512;
  const H = Math.ceil(n / W);
  const P = new Float32Array(W * H * 4);
  const Nn = new Float32Array(W * H * 4);
  let o = 0;
  const v = V();
  const nm = new THREE.Matrix3();
  for (const m of meshes) {
    m.updateMatrixWorld(true);
    nm.getNormalMatrix(m.matrixWorld);
    const p = m.geometry.attributes.position;
    const q = m.geometry.attributes.normal;
    m.userData.bakeAt = o;
    for (let i = 0; i < p.count; i++, o++) {
      v.fromBufferAttribute(p, i).applyMatrix4(m.matrixWorld);
      P.set([v.x, v.y, v.z, 1], o * 4);
      v.fromBufferAttribute(q, i).applyMatrix3(nm).normalize();
      Nn.set([v.x, v.y, v.z, 0], o * 4);
    }
  }
  const tex = (a) => {
    const t = new THREE.DataTexture(a, W, H, THREE.RGBAFormat, THREE.FloatType);
    t.needsUpdate = true;
    return t;
  };
  const tP = tex(P);
  const tN = tex(Nn);
  const S = 768;
  const depth = new THREE.WebGLRenderTarget(S, S, { depthTexture: new THREE.DepthTexture(S, S, THREE.FloatType) });
  const acc = new THREE.WebGLRenderTarget(W, H, { type: THREE.FloatType, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, depthBuffer: false });
  const scene = new THREE.Scene();
  const dm = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide, colorWrite: false });
  for (const m of meshes) {
    const k = new THREE.Mesh(m.geometry, dm);
    k.matrixAutoUpdate = false;
    k.matrix.copy(m.matrixWorld);
    k.frustumCulled = false;
    scene.add(k);
  }
  const R = 1.55;
  const C = V(0, 0.92, -0.1);
  const cam = new THREE.OrthographicCamera(-R, R, R, -R, 0.01, R * 2 + 0.02);
  const mat = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3, depthTest: false, depthWrite: false, transparent: true, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor, blendEquation: THREE.AddEquation, blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneFactor,
    vertexShader: 'void main(){ gl_Position = vec4(position.xy, 0.0, 1.0); }',
    fragmentShader: `precision highp float; out vec4 o; uniform highp sampler2D tP, tN, tD; uniform mat4 uVP; uniform vec3 uDir; uniform vec4 uW;
      void main(){ ivec2 c = ivec2(gl_FragCoord.xy); vec4 p = texelFetch(tP, c, 0); if (p.w < 0.5) discard; vec3 n = texelFetch(tN, c, 0).xyz;
        float nl = dot(n, uDir); if (nl <= 0.0) { o = vec4(0.0); return; }
        vec4 q = uVP * vec4(p.xyz + n * 0.008 + uDir * 0.006, 1.0); vec3 s = q.xyz * 0.5 + 0.5; float vis = 0.0;
        for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) vis += step(s.z - 0.0012, texture(tD, s.xy + vec2(float(x), float(y)) * 1.2 / ${S}.0).r);
        o = uW * nl * vis / 9.0; }`,
    uniforms: { tP: { value: tP }, tN: { value: tN }, tD: { value: depth.depthTexture }, uVP: { value: new THREE.Matrix4() }, uDir: { value: V() }, uW: { value: new THREE.Vector4() } },
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
  const q = new THREE.Mesh(g, mat);
  q.frustumCulled = false;
  const qs = new THREE.Scene();
  qs.add(q);
  renderer.autoClear = false;
  renderer.setRenderTarget(acc);
  renderer.setClearColor(0, 0);
  renderer.clear(true, false, false);
  const D = 240;
  for (let i = 0; i < D; i++) {
    const y = 1 - ((i + 0.5) / D) * 2;
    if (y < -0.35) continue;
    const r = Math.sqrt(1 - y * y);
    const a = i * 2.399963;
    const d = V(Math.cos(a) * r, y, Math.sin(a) * r);
    // 路廊方向：上方是天，水平方向是树与路
    const L = lerp(0.3, 1.0, smooth(0.02, 0.5, y));
    const f = smooth(-0.15, -0.55, d.z);
    const s = 1 - f;
    const back = smooth(0.45, 0.85, d.z);
    const w = (4 / D) * L;
    mat.uniforms.uW.value.set(f * w, s * (d.x < 0 ? 1 : 0) * (1 - back) * w, s * (d.x >= 0 ? 1 : 0) * (1 - back) * w, back * w);
    cam.position.copy(C).addScaledVector(d, R + 0.01);
    cam.up.set(0, 1, 0);
    if (Math.abs(d.y) > 0.98) cam.up.set(0, 0, 1);
    cam.lookAt(C);
    cam.updateMatrixWorld();
    mat.uniforms.uVP.value.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
    mat.uniforms.uDir.value.copy(d);
    renderer.setRenderTarget(depth);
    renderer.clear(true, true, false);
    renderer.render(scene, cam);
    renderer.setRenderTarget(acc);
    renderer.render(qs, cam);
  }
  const out = new Float32Array(W * H * 4);
  renderer.readRenderTargetPixels(acc, 0, 0, W, H, out);
  renderer.setRenderTarget(null);
  for (const m of meshes) {
    const c = m.geometry.attributes.position.count;
    m.geometry.setAttribute('aBake', new THREE.BufferAttribute(out.slice(m.userData.bakeAt * 4, (m.userData.bakeAt + c) * 4), 4));
    if (moving.has(m)) {
      const rest = new Float32Array(c * 3);
      for (let i = 0; i < c; i++) rest.set(Nn.subarray((m.userData.bakeAt + i) * 4, (m.userData.bakeAt + i) * 4 + 3), i * 3);
      m.geometry.setAttribute('aRest', new THREE.BufferAttribute(rest, 3));
    }
  }
  depth.dispose();
  acc.dispose();
  tP.dispose();
  tN.dispose();
}

// ---------------------------------------------------------------- 组装
const LEVER = V(-0.092, 0.792, -0.262); // 换挡杆头
const HBRAKE = V(-0.032, 0.745, -0.315); // 手刹杆头

export class Cabin {
  // notes()：领航员本子上的路书，按当前语言
  constructor(renderer, notes = () => []) {
    this.scene = new THREE.Scene();
    this.display = new DashDisplay();
    this.display.draw({ gear: 1, kmh: 0, rpm: 1200, temp: 84, dist: '0.0' });
    this.uniforms = {
      tProbe: { value: null }, tNoise: G.tNoise, tLabel: { value: labelTexture(notes) }, tDisp: { value: this.display.tex }, tArm: { value: armTexture() }, tFold: { value: sheetTexture() },
      uProbeVP: { value: new THREE.Matrix4() }, uCarR: { value: new THREE.Matrix3() }, uTime: G.uTime, uDispOn: { value: 1 },
      uGain: { value: V(1, 0.8, 0.8) },
      uWristQ: { value: new THREE.Vector4(0, 0, 0, 1) }, uWristP: { value: V() }, uOpen: { value: 0 },
    };
    this.mat = new THREE.ShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader: VERT, fragmentShader: FRAG, uniforms: this.uniforms, side: THREE.DoubleSide });
    const mesh = (g, parent = this.scene) => {
      const m = new THREE.Mesh(g, this.mat);
      m.frustumCulled = false;
      parent.add(m);
      return m;
    };

    const b = new Build();
    buildShell(b);
    buildConsole(b);
    buildColumn(b);
    b.add(buildTrim());
    this.shell = mesh(b.merge());
    // 只有第一人称看得到的内饰
    this.fp = new THREE.Group();
    this.scene.add(this.fp);
    this.cell = mesh(buildCell(), this.fp);

    // 方向盘
    this.wheel = new THREE.Group();
    this.wheel.position.set(WHEEL.x, WHEEL.y, WHEEL.z);
    this.wheel.rotation.x = -WHEEL.tilt;
    this.wheelSpin = new THREE.Group();
    this.wheel.add(this.wheelSpin);
    this.scene.add(this.wheel);
    mesh(buildWheel(), this.wheelSpin);

    // 换挡杆与手刹
    const lv = buildLever();
    this.lever = mesh(lv);
    this.lever.position.copy(LEVER);
    this.hbrake = mesh(lv.clone());
    this.hbrake.position.copy(HBRAKE);

    // 车手
    this.driver = new THREE.Group();
    this.scene.add(this.driver);
    const seat = new Build();
    buildSeat(seat);
    this.seat = mesh(seat.merge());
    this.seat.position.set(-0.031, 0, -0.055);
    this.torso = new THREE.Group();
    this.driver.add(this.torso);
    const tb = new Build();
    const ts = mt(...TORSO_SHIFT);
    tb.add(buildTorso(), null, ts);
    tb.add(buildHans(), null, ts);
    for (const s of [0, 1]) {
      const path = new THREE.CatmullRomCurve3(strapPath(s));
      tb.add(surf(6, 60, (u, v) => {
        const p = path.getPoint(v);
        const t = path.getTangent(v);
        const nrm = V(0, t.z, -t.y).normalize();
        if (nrm.y < 0) nrm.multiplyScalar(-1);
        const w = (u - 0.5) * 0.072;
        return p.add(V(w, 0, 0)).addScaledVector(nrm, 0.004 - 0.05 * w * w * 10 * 0.2);
      }, [1, 1]), M.belt, ts);
    }
    const body = tb.merge();
    const own = mesh(body, this.torso);
    own.material = new THREE.ShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader: VERT, fragmentShader: FRAG, side: THREE.DoubleSide, defines: { CUT: 1 }, uniforms: { ...this.uniforms, uCut: (this.uCut = { value: 0 }) } });
    this.head = new THREE.Group();
    this.head.position.copy(HEAD);
    this.torso.add(this.head);
    const hb = new Build();
    hb.add(buildHelmet(), null, new THREE.Matrix4().makeScale(0.94, 0.94, 0.94));
    // 对讲线
    hb.add(tube([V(-0.1, -0.09, -0.1), V(-0.13, -0.14, -0.04), V(-0.11, -0.2, 0.06), V(-0.07, -0.26, 0.12)], 0.0032, 24, 6), M.rubber);
    const helmet = hb.merge();
    mesh(helmet, this.head);
    this.head.rotation.set(-0.07, 0.03, 0);

    const hand = buildHand();
    const both = [mirrorX(hand), hand];
    const makeHands = (parent) => both.map((q, i) => {
      const g = parent ? q.clone() : q; // 各自烘焙光照，不能共用几何
      const m = mesh(g, parent);
      m.material = new THREE.ShaderMaterial({
        glslVersion: THREE.GLSL3, vertexShader: VERT, fragmentShader: FRAG, side: THREE.DoubleSide,
        uniforms: { ...this.uniforms, uWristQ: { value: new THREE.Vector4(0, 0, 0, 1) }, uWristP: { value: V((i ? 1 : -1) * CARPAL.x, CARPAL.y, CARPAL.z) }, uOpen: { value: 0 } },
      });
      m.matrixAutoUpdate = false;
      m.userData.roll = 0;
      m.userData.q = new THREE.Quaternion();
      m.userData.open = 0;
      return m;
    });
    this.hands = makeHands();
    this.arms = [new Arm(0), new Arm(1)];
    this.armMesh = this.arms.map((a) => mesh(a.geo));
    this.crew = { hands: this.hands, arms: this.arms, shoulder: (i, o) => o.copy(SHOULDER[i]).applyMatrix4(this.torso.matrixWorld) };

    // 腿；领航员：坐在右侧，捧着路书本
    const legs = buildLegs();
    mesh(legs, this.fp);
    const mate = (this.mate = new THREE.Group());
    this.fp.add(mate);
    const D = SEAT_X * 2;
    const shift = (g) => {
      const m = mesh(g.clone(), mate);
      m.position.x = D;
      return m;
    };
    shift(this.seat.geometry).position.set(D - 0.031, 0, -0.055);
    shift(legs);
    mate.body = new THREE.Group();
    mate.body.position.x = D;
    mate.add(mate.body);
    mesh(body.clone(), mate.body);
    mate.head = new THREE.Group();
    mate.head.position.copy(HEAD);
    mate.body.add(mate.head);
    mesh(helmet.clone(), mate.head);
    mate.book = mesh(buildBook(), mate);
    mate.crew = { hands: makeHands(mate), arms: [new Arm(0), new Arm(1)], shoulder: (i, o) => o.copy(SHOULDER[i]).applyMatrix4(mate.body.matrixWorld) };
    mate.crew.arms.forEach((a) => mesh(a.geo, mate));

    this.state = { steer: 0, steerV: 0, slip: 0, swayX: 0, swayZ: 0, headX: 0, headZ: 0 };
    this.pose(0, 0);
    this.#read(0);
    const all = [];
    this.scene.updateMatrixWorld(true);
    this.scene.traverse((o) => o.isMesh && all.push(o));
    // 逐个复制共享几何，保证各自拥有光照
    bakeLight(renderer, all, new Set(all.filter((m) => m !== this.shell && m !== this.seat && m !== this.cell)));
    for (const c of [this.crew, mate.crew]) c.arms.forEach((a) => a.settle());
    this.meshes = all;
  }

  // steer: 方向盘转角（弧度，右打为正）；reach: 右手离开方向盘的程度 0..1；target: 0 换挡杆 1 手刹；dt 为 0 时直接到位
  pose(steer, reach = 0, target = 0, pull = 0, dt = 0) {
    this.wheelSpin.rotation.z = -steer;
    this.wheel.updateMatrixWorld(true);
    this.lever.rotation.x = target === 0 ? pull * 0.16 : 0;
    this.hbrake.rotation.x = target === 1 ? pull * 0.22 : 0;
    this.torso.updateMatrixWorld(true);
    const k = dt > 0 ? 1 - Math.exp(-dt * 20) : 1;
    let slip = 0;
    for (let i = 0; i < 2; i++) {
      // u：手沿轮圈抬高的角度。小角度时手随盘走，再大就让轮圈从手里滑过，双手始终留在舒服的区间
      const raw = i ? -steer : steer;
      let u = raw > 0 ? soft(raw, 0.7, 1.08) : soft(raw, 0.82, 1.28);
      slip = Math.max(slip, Math.abs(raw - u));
      if (i) {
        // 右手离开轮圈后不再被转动的方向盘牵着走；回来时先滑着跟上，再握紧
        const st = this.state;
        st.held = reach > 0.001 ? 0 : Math.min(1, (st.held ?? 1) + dt * 5);
        const rate = reach > 0.001 ? lerp(5, 40, (1 - reach) ** 2) : lerp(40, 240, st.held ** 2);
        st.uR = dt > 0 && st.uR !== undefined ? st.uR + (u - st.uR) * (1 - Math.exp(-rate * dt)) : u;
        u = st.uR;
      }
      const G = tmpA.makeRotationZ(i ? u : -u).multiply(tmpB.makeTranslation(i ? WHEEL.R : -WHEEL.R, 0, 0)).premultiply(this.wheel.matrixWorld);
      G.decompose(gp, gq, s1);
      // 肘部自然下垂；手放低时肘向后收
      const up = smooth(0.1, 1.05, u);
      const dn = smooth(0.1, 1.25, -u);
      const hint = hv.set(0.28 - 0.14 * up - 0.1 * dn, -1 + 0.2 * dn, 0.24 + 0.1 * up + 0.42 * dn);
      let open = 0;
      if (i && reach > 0.001) {
        const src = target ? this.hbrake : this.lever;
        src.updateMatrixWorld(true);
        tmpC.multiplyMatrices(src.matrixWorld, tmpB.compose(v0.set(0, 0.004, 0), q0.setFromEuler(e0.set(-0.25, 0.3, -0.12)), one)).decompose(p2, q2, s2);
        const t = smooth(0, 1, reach);
        gp.lerp(p2, t);
        gp.y += Math.sin(t * Math.PI) * 0.022;
        gp.z += Math.sin(t * Math.PI) * 0.034;
        gq.slerp(q2, t);
        hint.lerp(v0.set(0.2, -1, 0.42), t);
        open = Math.sin(t * Math.PI) * 0.85;
      }
      if (!i) hint.x *= -1;
      this.#grip(this.crew, i, gp, gq, hint, open, k);
    }
    // 轮圈在手里滑动时手指略松
    const v = dt > 0 ? Math.abs(slip - this.state.slip) / dt : 0;
    this.state.slip = slip;
    this.state.loose = (this.state.loose || 0) + (clamp(v * 0.09, 0, 0.3) - (this.state.loose || 0)) * k;
  }

  // 领航员：低头看本子，隔几秒抬头看一眼路；身体和本子随车晃动
  #read(dt) {
    const { mate, state: s } = this;
    mate.clock = (mate.clock || 0) + dt;
    const up = Math.max(0, Math.sin(mate.clock * 1.15) * 0.7 + Math.sin(mate.clock * 0.43 + 1.3) * 0.6 - 0.62) * 1.8;
    const k = dt > 0 ? 1 - Math.exp(-dt * 6) : 1;
    mate.glance = (mate.glance || 0) + (clamp(up) - (mate.glance || 0)) * k;
    mate.body.position.set(SEAT_X * 2 + s.swayX * 0.9, 0, s.swayZ * 0.9);
    mate.body.rotation.set(s.swayZ * 0.8 + 0.02, 0, -s.swayX * 1.1);
    mate.head.rotation.set(lerp(-0.5, -0.1, mate.glance) + s.headZ, lerp(0.02, 0.05, mate.glance), s.headX);
    const b = mate.book;
    b.position.set(BOOK.x + s.swayX * 0.6, BOOK.y + 0.004 * Math.sin(mate.clock * 9.1) * clamp(Math.abs(s.headZ) * 12), BOOK.z + s.swayZ * 0.6);
    b.rotation.set(-BOOK.tilt, 0, s.headX * 0.25);
    mate.updateWorldMatrix(true, true);
    for (let i = 0; i < 2; i++) {
      tmpA.copy(b.matrixWorld).multiply(tmpB.makeTranslation((i ? 1 : -1) * (BOOK.w / 2 + 0.004), -0.03, 0.001)).decompose(gp, gq, s1);
      this.#grip(mate.crew, i, gp, gq, hv.set(i ? 0.42 : -0.42, -1, 0.34), 0.12, 1);
    }
  }

  // 给定握点位姿，求手掌绕轮圈的滚转、腕部弯曲与手臂。内部统一按右手计算，左手镜像
  #grip(crew, i, P, Q, hint, open, k) {
    const m = crew.hands[i];
    const h = m.userData;
    const arm = crew.arms[i];
    const sg = i ? 1 : -1;
    const S0 = crew.shoulder(i, sv);
    iq.copy(Q).invert();
    const base = Math.atan2(PALM_DIR.x, PALM_DIR.z);
    const world = (src, q, roll, out) => {
      out.copy(src).sub(CARPAL).applyQuaternion(q).add(CARPAL).applyAxisAngle(UP, roll);
      out.x *= sg;
      return out.applyQuaternion(Q).add(P);
    };
    // 够不着时肩膀前送几厘米，手和袖口不会脱开
    const shoulder = (W) => {
      const D = W.distanceTo(S0);
      return sx.copy(S0).addScaledVector(dv.subVectors(W, S0).normalize(), clamp(D - ARM_REACH * 0.93, 0, 0.09));
    };
    let roll = h.roll;
    const q = wq.copy(h.q);
    for (let n = 0; n < 4; n++) {
      const W = world(WRIST, q, roll, wv);
      const f = fv.subVectors(arm.elbow(shoulder(W), W, hint), W).normalize().applyQuaternion(iq);
      f.x *= sg;
      roll = clamp(Math.atan2(f.x, f.z) - base, -0.62, 0.62);
      f.applyAxisAngle(UP, -roll);
      q.setFromUnitVectors(PALM_DIR, f);
      const ang = 2 * Math.acos(clamp(q.w, -1, 1));
      if (ang > 0.82) q.slerpQuaternions(ident, wq2.copy(q), 0.82 / ang);
    }
    h.roll += (roll - h.roll) * k;
    h.q.slerp(q, k);
    h.open += (Math.max(open, this.state.loose || 0) - h.open) * k;
    m.matrix.compose(P, wq2.copy(Q).multiply(q0.setFromAxisAngle(UP, sg * h.roll)), one);
    m.matrixWorldNeedsUpdate = true;
    const u = m.material.uniforms;
    u.uWristQ.value.set(h.q.x, sg * h.q.y, sg * h.q.z, h.q.w);
    u.uOpen.value = h.open;
    const W = world(WRIST, h.q, h.roll, wv);
    // 手掌宽度方向，小臂随它拧转
    const Y = yv.set(0, 1, 0).applyQuaternion(h.q).applyAxisAngle(UP, h.roll);
    Y.x *= sg;
    arm.pose(shoulder(W), W, world(CARPAL, h.q, h.roll, hw), hint, Y.applyQuaternion(Q));
  }

  // 每帧：把车辆状态映射到车手动作
  update(car, dt) {
    const s = this.state;
    const k = (c) => 1 - Math.exp(-dt * c);
    // 方向盘与双臂有质量：限制角加速度和角速度，快速反打时先加速、再收住
    const n = Math.max(1, Math.ceil(dt * 240));
    const h = dt / n;
    for (let i = 0; i < n; i++) {
      const acc = clamp((car.steerWheel - s.steer) * 235 - s.steerV * 28.5, -96, 96);
      s.steerV = clamp(s.steerV + acc * h, -8.2, 8.2);
      s.steer += s.steerV * h;
    }
    // 身体与头部随 g 值晃动
    s.swayX += (clamp(-car.gLat * 0.016, -0.026, 0.026) - s.swayX) * k(7);
    s.swayZ += (clamp(-car.gLong * 0.012, -0.022, 0.022) - s.swayZ) * k(7);
    s.headX += (clamp(-car.gLat * 0.1, -0.15, 0.15) - s.headX) * k(5.5);
    s.headZ += (clamp(-car.gLong * 0.05, -0.08, 0.08) - s.headZ) * k(5.5);
    this.torso.position.set(s.swayX, car.bounce * 0.35, s.swayZ);
    this.torso.rotation.set(s.swayZ * 0.8, -s.steer * 0.055, -s.swayX * 1.1);
    this.head.rotation.set(-0.07 + s.headZ + car.bounce * 0.8, 0.03 - s.steer * 0.04 + car.lookYaw * 0.85, s.headX);
    this.pose(s.steer, car.reach, car.reachTarget, car.pull, dt);
    if (this.fp.visible && this.mate.visible) this.#read(dt);
  }

  setView(mode) {
    // 第一人称隐藏自己的头盔和脖子，显示双腿、领航员和后舱
    const own = mode === 'driver';
    this.head.visible = !own;
    this.uCut.value = own ? 1 : 0;
    this.fp.visible = own;
  }
}

const tmpA = new THREE.Matrix4();
const tmpB = new THREE.Matrix4();
const tmpC = new THREE.Matrix4();
const v0 = V();
const p2 = V();
const s1 = V();
const s2 = V();
const q0 = new THREE.Quaternion();
const q2 = new THREE.Quaternion();
const e0 = new THREE.Euler();
const one = V(1, 1, 1);
const UP = V(0, 1, 0);
const ident = new THREE.Quaternion();
const gp = V();
const gq = new THREE.Quaternion();
const iq = new THREE.Quaternion();
const wq = new THREE.Quaternion();
const wq2 = new THREE.Quaternion();
const hv = V();
const hw = V();
const wv = V();
const fv = V();
const sv = V();
const sx = V();
const dv = V();
const yv = V();
