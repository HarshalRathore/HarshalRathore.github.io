export const TAU = 2 * Math.PI;

export const clamp = (value: number, lo: number, hi: number): number =>
  value < lo ? lo : value > hi ? hi : value;

export const rand = (lo: number, hi: number): number => lo + Math.random() * (hi - lo);

export function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/** Signed shortest rotation from `from` to `to`, in (-PI, PI]. */
export function angleDelta(from: number, to: number): number {
  let delta = (to - from) % TAU;
  if (delta > Math.PI) delta -= TAU;
  if (delta < -Math.PI) delta += TAU;
  return delta;
}

/** Stable hash of three integers to [0, 1). Drives every per-koi pattern, so it must never change. */
export function hash3(a: number, b: number, c: number): number {
  let h =
    Math.imul(a | 0, 0x165667b1) ^ Math.imul(b | 0, 0x27d4eb2f) ^ Math.imul(c | 0, 0x55fdc781);
  h = Math.imul(h ^ (h >>> 13), 0x4bf19f61);
  return ((h ^= h >>> 16) >>> 0) / 0x100000000;
}

/** Smooth 2D value noise over the hash3 lattice. */
export function valueNoise(x: number, y: number, seed: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = smoothstep(0, 1, x - ix);
  const fy = smoothstep(0, 1, y - iy);
  const n00 = hash3(ix, iy, seed);
  const n10 = hash3(ix + 1, iy, seed);
  const n01 = hash3(ix, iy + 1, seed);
  return (
    n00 + (n10 - n00) * fx + (n01 - n00) * fy + (n00 - n10 - n01 + hash3(ix + 1, iy + 1, seed)) * fx * fy
  );
}
