// 隐式曲面建模：用距离函数描述形体，再以 surface nets 转成平滑网格（手套、头盔、躯干）
import * as THREE from 'three';

export const smin = (a, b, k) => {
  const h = Math.max(k - Math.abs(a - b), 0) / k;
  return Math.min(a, b) - h * h * k * 0.25;
};
export const smax = (a, b, k) => -smin(-a, -b, k);

export const sphere = (x, y, z, cx, cy, cz, r) => Math.hypot(x - cx, y - cy, z - cz) - r;

export const ellipsoid = (x, y, z, cx, cy, cz, rx, ry, rz) => {
  const a = (x - cx) / rx;
  const b = (y - cy) / ry;
  const c = (z - cz) / rz;
  const k0 = Math.hypot(a, b, c);
  const k1 = Math.hypot(a / rx, b / ry, c / rz);
  return k1 < 1e-9 ? -Math.min(rx, ry, rz) : (k0 * (k0 - 1)) / k1;
};

// 两端半径不同的胶囊；a、b 为 [x,y,z]
export const capsule = (x, y, z, a, b, r0, r1 = r0) => {
  const bx = b[0] - a[0];
  const by = b[1] - a[1];
  const bz = b[2] - a[2];
  const px = x - a[0];
  const py = y - a[1];
  const pz = z - a[2];
  let t = (px * bx + py * by + pz * bz) / (bx * bx + by * by + bz * bz);
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  return Math.hypot(px - bx * t, py - by * t, pz - bz * t) - (r0 + (r1 - r0) * t);
};

export const box = (x, y, z, cx, cy, cz, hx, hy, hz, r = 0) => {
  const qx = Math.abs(x - cx) - hx + r;
  const qy = Math.abs(y - cy) - hy + r;
  const qz = Math.abs(z - cz) - hz + r;
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0), Math.max(qz, 0)) + Math.min(Math.max(qx, qy, qz), 0) - r;
};

// f(x,y,z) → 距离；base 可选，给出时法线取自它（褶皱留给贴图逐像素表现）；lo/hi 为包围盒；h 为网格边长；shade(x,y,z,nx,ny,nz) → {c:[r,g,b], m:[rough,metal,kind,scale], h?:[腕,指,拇] 形变权重}
export function sdfMesh(f, lo, hi, h, shade, base = f) {
  const nx = Math.ceil((hi[0] - lo[0]) / h) + 1;
  const ny = Math.ceil((hi[1] - lo[1]) / h) + 1;
  const nz = Math.ceil((hi[2] - lo[2]) / h) + 1;
  const D = new Float32Array(nx * ny * nz).fill(1e3);
  const id = (i, j, k) => (k * ny + j) * nx + i;
  // 先按块粗查，远离表面的块直接跳过
  const B = 5;
  const br = h * B * 0.5 * 1.7321 * 1.35 + h;
  for (let k = 0; k < nz; k += B) {
    for (let j = 0; j < ny; j += B) {
      for (let i = 0; i < nx; i += B) {
        const c = f(lo[0] + (i + B / 2) * h, lo[1] + (j + B / 2) * h, lo[2] + (k + B / 2) * h);
        if (Math.abs(c) > br) {
          if (c < 0) for (let c3 = k; c3 < Math.min(k + B, nz); c3++) for (let b = j; b < Math.min(j + B, ny); b++) for (let a = i; a < Math.min(i + B, nx); a++) D[id(a, b, c3)] = c;
          continue;
        }
        for (let c3 = k; c3 < Math.min(k + B, nz); c3++) {
          for (let b = j; b < Math.min(j + B, ny); b++) {
            for (let a = i; a < Math.min(i + B, nx); a++) D[id(a, b, c3)] = f(lo[0] + a * h, lo[1] + b * h, lo[2] + c3 * h);
          }
        }
      }
    }
  }
  const pos = [];
  const vid = new Int32Array(nx * ny * nz).fill(-1);
  for (let k = 0; k < nz - 1; k++) {
    for (let j = 0; j < ny - 1; j++) {
      for (let i = 0; i < nx - 1; i++) {
        const v = [D[id(i, j, k)], D[id(i + 1, j, k)], D[id(i, j + 1, k)], D[id(i + 1, j + 1, k)], D[id(i, j, k + 1)], D[id(i + 1, j, k + 1)], D[id(i, j + 1, k + 1)], D[id(i + 1, j + 1, k + 1)]];
        let m = 0;
        for (let q = 0; q < 8; q++) if (v[q] < 0) m |= 1 << q;
        if (m === 0 || m === 255) continue;
        let sx = 0;
        let sy = 0;
        let sz = 0;
        let c = 0;
        for (const [a, b] of EDGES) {
          const s0 = v[a] < 0;
          if (s0 === v[b] < 0) continue;
          const t = v[a] / (v[a] - v[b]);
          sx += (a & 1) + ((b & 1) - (a & 1)) * t;
          sy += ((a >> 1) & 1) + (((b >> 1) & 1) - ((a >> 1) & 1)) * t;
          sz += ((a >> 2) & 1) + (((b >> 2) & 1) - ((a >> 2) & 1)) * t;
          c++;
        }
        vid[id(i, j, k)] = pos.length / 3;
        pos.push(lo[0] + (i + sx / c) * h, lo[1] + (j + sy / c) * h, lo[2] + (k + sz / c) * h);
      }
    }
  }
  const idx = [];
  const quad = (a, b, c, d, flip) => {
    if (a < 0 || b < 0 || c < 0 || d < 0) return;
    if (flip) idx.push(a, c, b, b, c, d);
    else idx.push(a, b, c, b, d, c);
  };
  for (let k = 1; k < nz - 1; k++) {
    for (let j = 1; j < ny - 1; j++) {
      for (let i = 1; i < nx - 1; i++) {
        const s = D[id(i, j, k)] < 0;
        if (s !== D[id(i + 1, j, k)] < 0) quad(vid[id(i, j - 1, k - 1)], vid[id(i, j, k - 1)], vid[id(i, j - 1, k)], vid[id(i, j, k)], !s);
        if (s !== D[id(i, j + 1, k)] < 0) quad(vid[id(i - 1, j, k - 1)], vid[id(i, j, k - 1)], vid[id(i - 1, j, k)], vid[id(i, j, k)], s);
        if (s !== D[id(i, j, k + 1)] < 0) quad(vid[id(i - 1, j - 1, k)], vid[id(i, j - 1, k)], vid[id(i - 1, j, k)], vid[id(i, j, k)], !s);
      }
    }
  }
  // 顶点沿梯度贴回零等值面，再取梯度为法线
  const n = pos.length / 3;
  const nor = new Float32Array(n * 3);
  const col = new Float32Array(n * 3);
  const mat = new Float32Array(n * 4);
  let joint = null;
  const e = h * 0.35;
  for (let q = 0; q < n; q++) {
    let x = pos[q * 3];
    let y = pos[q * 3 + 1];
    let z = pos[q * 3 + 2];
    let gx = 0;
    let gy = 0;
    let gz = 0;
    for (let it = 0; it < 2; it++) {
      const d = f(x, y, z);
      gx = f(x + e, y, z) - f(x - e, y, z);
      gy = f(x, y + e, z) - f(x, y - e, z);
      gz = f(x, y, z + e) - f(x, y, z - e);
      const L = Math.hypot(gx, gy, gz) || 1;
      gx /= L;
      gy /= L;
      gz /= L;
      if (it === 0) {
        const s = Math.max(-h, Math.min(h, d));
        x -= gx * s;
        y -= gy * s;
        z -= gz * s;
      }
    }
    pos[q * 3] = x;
    pos[q * 3 + 1] = y;
    pos[q * 3 + 2] = z;
    if (base !== f) {
      gx = base(x + e, y, z) - base(x - e, y, z);
      gy = base(x, y + e, z) - base(x, y - e, z);
      gz = base(x, y, z + e) - base(x, y, z - e);
      const L = Math.hypot(gx, gy, gz) || 1;
      gx /= L;
      gy /= L;
      gz /= L;
    }
    nor.set([gx, gy, gz], q * 3);
    const s = shade(x, y, z, gx, gy, gz);
    col.set(s.c, q * 3);
    mat.set(s.m, q * 4);
    if (s.h) (joint ||= new Float32Array(n * 3)).set(s.h, q * 3);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(n * 2), 2));
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.setAttribute('aMat', new THREE.BufferAttribute(mat, 4));
  if (joint) g.setAttribute('aHand', new THREE.BufferAttribute(joint, 3));
  g.setIndex(n > 65535 ? new THREE.BufferAttribute(new Uint32Array(idx), 1) : new THREE.BufferAttribute(new Uint16Array(idx), 1));
  return g;
}

const EDGES = [
  [0, 1], [2, 3], [4, 5], [6, 7],
  [0, 2], [1, 3], [4, 6], [5, 7],
  [0, 4], [1, 5], [2, 6], [3, 7],
];
