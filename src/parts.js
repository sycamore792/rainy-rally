// 舱内零件的公用材质、几何工具与仪表台断面
import * as THREE from 'three';
import { clamp, smooth } from './util.js';

export const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);

// 材质：c 基色，m = [粗糙度, 金属度, 着色种类, 预留]
export const M = {
  flock: { c: [0.044, 0.047, 0.056], m: [0.95, 0, 1, 1] },
  plastic: { c: [0.016, 0.0165, 0.018], m: [0.5, 0, 0, 1] },
  pillar: { c: [0.013, 0.0135, 0.015], m: [0.72, 0, 0, 1] },
  paint: { c: [0.05, 0.052, 0.056], m: [0.5, 0, 15, 1] },
  cage: { c: [0.135, 0.14, 0.148], m: [0.42, 0, 15, 1] },
  foam: { c: [0.1, 0.103, 0.108], m: [0.92, 0, 1, 1] },
  alu: { c: [0.55, 0.56, 0.58], m: [0.34, 1, 5, 1] },
  black: { c: [0.022, 0.022, 0.024], m: [0.42, 0.5, 5, 1] },
  gold: { c: [0.72, 0.45, 0.16], m: [0.28, 1, 5, 1] },
  carbon: { c: [0.02, 0.021, 0.023], m: [0.35, 0, 3, 1] },
  suede: { c: [0.0185, 0.0185, 0.02], m: [0.95, 0, 1, 1] },
  red: { c: [0.5, 0.018, 0.014], m: [0.34, 0, 0, 1] },
  yellow: { c: [0.62, 0.36, 0.012], m: [0.8, 0, 1, 1] },
  white: { c: [0.62, 0.62, 0.6], m: [0.6, 0, 0, 1] },
  belt: { c: [0.3, 0.012, 0.014], m: [0.8, 0, 7, 1] },
  steel: { c: [0.66, 0.67, 0.68], m: [0.2, 1, 5, 1] },
  seat: { c: [0.013, 0.0135, 0.015], m: [0.92, 0, 2, 1] },
  rubber: { c: [0.01, 0.01, 0.01], m: [0.8, 0, 0, 1] },
};

export class Build {
  constructor() {
    this.parts = [];
  }

  // inward：单面壳体，法线与绕序统一朝向舱内
  inward(g, mat) {
    const p = g.attributes.position;
    const q = g.attributes.normal;
    let s = 0;
    for (let i = 0; i < p.count; i++) s += q.getX(i) * (0 - p.getX(i)) + q.getY(i) * (1.0 - p.getY(i)) + q.getZ(i) * (-0.15 - p.getZ(i));
    if (s < 0) for (let i = 0; i < p.count; i++) q.setXYZ(i, -q.getX(i), -q.getY(i), -q.getZ(i));
    return this.add(g, mat);
  }

  add(g, mat, mtx) {
    const n = g.attributes.position.count;
    if (!g.attributes.color) {
      const c = new Float32Array(n * 3);
      const m = new Float32Array(n * 4);
      for (let i = 0; i < n; i++) {
        c.set(mat.c, i * 3);
        m.set(mat.m, i * 4);
      }
      g.setAttribute('color', new THREE.BufferAttribute(c, 3));
      g.setAttribute('aMat', new THREE.BufferAttribute(m, 4));
    }
    if (mtx) g.applyMatrix4(mtx);
    this.parts.push(g);
    return this;
  }

  merge() {
    let nv = 0;
    let ni = 0;
    for (const g of this.parts) {
      nv += g.attributes.position.count;
      ni += g.index ? g.index.count : g.attributes.position.count;
    }
    const out = new THREE.BufferGeometry();
    const A = { position: 3, normal: 3, uv: 2, color: 3, aMat: 4 };
    const arr = {};
    for (const k in A) arr[k] = new Float32Array(nv * A[k]);
    const idx = new Uint32Array(ni);
    let o = 0;
    let q = 0;
    for (const g of this.parts) {
      const n = g.attributes.position.count;
      for (const k in A) if (g.attributes[k]) arr[k].set(g.attributes[k].array.subarray(0, n * A[k]), o * A[k]);
      if (g.index) for (let i = 0; i < g.index.count; i++) idx[q++] = g.index.array[i] + o;
      else for (let i = 0; i < n; i++) idx[q++] = i + o;
      o += n;
    }
    for (const k in A) out.setAttribute(k, new THREE.BufferAttribute(arr[k], A[k]));
    out.setIndex(new THREE.BufferAttribute(idx, 1));
    return out;
  }
}

export function surf(nu, nv, f, uvs = [1, 1]) {
  const p = [];
  const u = [];
  const ix = [];
  for (let j = 0; j <= nv; j++) {
    for (let i = 0; i <= nu; i++) {
      const v = f(i / nu, j / nv);
      p.push(v.x ?? v[0], v.y ?? v[1], v.z ?? v[2]);
      u.push((i / nu) * uvs[0], (j / nv) * uvs[1]);
    }
  }
  for (let j = 0; j < nv; j++) {
    for (let i = 0; i < nu; i++) {
      const a = j * (nu + 1) + i;
      ix.push(a, a + 1, a + nu + 1, a + 1, a + nu + 2, a + nu + 1);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(u, 2));
  g.setIndex(ix);
  g.computeVertexNormals();
  return g;
}

export function rbox(w, h, d, r = 0.004, s = 4) {
  const g = new THREE.BoxGeometry(w, h, d, s, s, s);
  const p = g.attributes.position;
  const n = g.attributes.normal;
  const hx = w / 2 - r;
  const hy = h / 2 - r;
  const hz = d / 2 - r;
  const a = V();
  const b = V();
  for (let i = 0; i < p.count; i++) {
    a.fromBufferAttribute(p, i);
    // 让最外一圈网格线落在圆角起点
    for (const [k, H, F] of [['x', hx, w / 2], ['y', hy, h / 2], ['z', hz, d / 2]]) if (Math.abs(a[k]) < F - 1e-6 && Math.abs(a[k]) > H * 0.4) a[k] = Math.sign(a[k]) * H;
    b.set(clamp(a.x, -hx, hx), clamp(a.y, -hy, hy), clamp(a.z, -hz, hz));
    const q = a.clone().sub(b);
    if (q.lengthSq() < 1e-12) q.fromBufferAttribute(n, i);
    q.normalize();
    p.setXYZ(i, b.x + q.x * r, b.y + q.y * r, b.z + q.z * r);
    n.setXYZ(i, q.x, q.y, q.z);
  }
  return g;
}

export const tube = (pts, r, seg = 40, rad = 12, closed = false) => new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts, closed, 'catmullrom', 0.35), seg, r, rad, closed);
export const cyl = (r0, r1, h, n = 20, open = false) => new THREE.CylinderGeometry(r0, r1, h, n, 1, open);
export const mt = (x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0, s = 1) => new THREE.Matrix4().compose(V(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz, 'YXZ')), V(s, s, s));

export const indexed = (g) => {
  const n = g.attributes.position.count;
  g.setIndex([...Array(n).keys()]);
  return g;
};

// 仪表台断面（y, z），从风挡根部到下沿
const DASH = [[0.904, -1.075], [0.906, -0.98], [0.9, -0.86], [0.889, -0.745], [0.872, -0.652], [0.848, -0.598], [0.815, -0.572], [0.77, -0.566], [0.7, -0.582], [0.6, -0.618], [0.48, -0.665], [0.34, -0.72]];

export function dashPoint(u, t) {
  // u ∈ [-1,1]，t ∈ [0,1] 沿断面
  const f = t * (DASH.length - 1);
  const i = Math.min(DASH.length - 2, Math.floor(f));
  const q = f - i;
  const P = (k) => DASH[clamp(k, 0, DASH.length - 1)];
  const cr = (a, b, c, d) => 0.5 * (2 * b + (c - a) * q + (2 * a - 5 * b + 4 * c - d) * q * q + (3 * b - a - 3 * c + d) * q * q * q);
  let y = cr(P(i - 1)[0], P(i)[0], P(i + 1)[0], P(i + 2)[0]);
  let z = cr(P(i - 1)[1], P(i)[1], P(i + 1)[1], P(i + 2)[1]);
  const x = u * 0.765;
  z += 0.055 * u * u * smooth(0.45, 0, t) + 0.035 * smooth(0.72, 1, Math.abs(u)) * smooth(0.2, 0.5, t);
  // 车手前方的仪表罩隆起
  const h = Math.exp(-(((x + 0.36) / 0.155) ** 4));
  y += 0.02 * h * smooth(0.12, 0.34, t) * smooth(0.62, 0.42, t);
  y -= 0.012 * smooth(0.8, 1, Math.abs(u)) * smooth(0.5, 0.2, t);
  return V(x, y, z);
}
