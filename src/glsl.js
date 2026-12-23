// 世界材质共用的 GLSL 与 uniform
import * as THREE from 'three';

export const G = {
  uTime: { value: 0 },
  uFrame: { value: 0 },
  uCam: { value: new THREE.Vector3() },
  uSky: { value: new THREE.Vector3(0.93, 0.98, 1.05) },
  uBounce: { value: new THREE.Vector3(0.055, 0.052, 0.038) },
  uWet: { value: 1 },
  uRain: { value: 1 },
  uFogD: { value: 0.0043 },
  uFogCol: { value: new THREE.Vector3(0.47, 0.5, 0.49) },
  uWind: { value: 1 },
  tNoise: { value: null },
  tBlue: { value: null },
};

export const COMMON = /* glsl */ `
#define PI 3.14159265
uniform vec3 uSky, uBounce, uCam;
uniform float uTime, uFrame, uWet, uRain;
uniform sampler2D tBlue;
float sat(float x){ return clamp(x, 0.0, 1.0); }
// 蓝噪声 + 黄金分割时间偏移
vec2 blue(vec2 p){ return fract(texelFetch(tBlue, ivec2(mod(p, 64.0)), 0).rg + mod(uFrame, 64.0) * vec2(0.61803399, 0.75487767)); }
float ign(vec2 p){ p += 5.588238 * mod(uFrame, 32.0); return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }
// 阴天天光辐照度（已除以 π），open 为该点天空开阔度
vec3 irradiance(vec3 n, float open){
  float up = n.y * 0.5 + 0.5;
  float s = up * up * (1.9 - 0.9 * up);
  return uSky * s * open + uBounce * (1.0 - up) * (0.35 + 0.65 * open);
}
vec2 octE(vec3 n){ n /= abs(n.x)+abs(n.y)+abs(n.z); vec2 e = n.y >= 0.0 ? n.xz : (1.0 - abs(n.zx)) * vec2(n.x >= 0.0 ? 1.0 : -1.0, n.z >= 0.0 ? 1.0 : -1.0); return e; }
vec3 octD(vec2 e){ vec3 n = vec3(e.x, 1.0 - abs(e.x) - abs(e.y), e.y); float t = max(-n.y, 0.0); n.x += n.x >= 0.0 ? -t : t; n.z += n.z >= 0.0 ? -t : t; return normalize(n); }
`;

export const SKY_FN = /* glsl */ `
uniform sampler2D tNoise;
vec3 skyColor(vec3 d){
  float e = d.y;
  vec2 q = d.xz / (max(e, 0.0) + 0.22);
  float c = texture(tNoise, q * 0.055 + uTime * 0.0006).r * 0.6 + texture(tNoise, q * 0.16 + 0.3 + uTime * 0.0011).g * 0.4;
  vec3 col = uSky * mix(0.82, 1.12, smoothstep(0.3, 0.7, c)) * mix(0.86, 1.06, smoothstep(0.0, 0.5, e));
  return col;
}
// 远山林线：雾里的几层剪影
vec3 skyWithHills(vec3 d, vec3 fog){
  vec3 col = skyColor(d);
  float az = atan(d.x, d.z) / 6.2831853;
  float el = d.y;
  for (int i = 2; i >= 0; i--) {
    float k = float(i);
    float h = 0.020 + 0.032 * k + (texture(tNoise, vec2(az * (2.0 + k), 0.13 + 0.21 * k)).r - 0.5) * (0.07 + 0.03 * k)
      + (texture(tNoise, vec2(az * 26.0, 0.4 + 0.1 * k)).g - 0.5) * 0.010;
    vec3 hc = mix(vec3(0.05, 0.065, 0.055), fog, 0.56 + 0.17 * k);
    col = mix(col, hc, smoothstep(0.004, -0.004, el - h));
  }
  return col;
}
`;

export function worldUniforms(extra = {}) {
  return {
    uTime: G.uTime, uFrame: G.uFrame, uCam: G.uCam, uSky: G.uSky, uBounce: G.uBounce,
    uWet: G.uWet, uRain: G.uRain, uWind: G.uWind, tNoise: G.tNoise, tBlue: G.tBlue, ...extra,
  };
}
