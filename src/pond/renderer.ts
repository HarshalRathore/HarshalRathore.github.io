import { clamp, hash3, smoothstep, valueNoise } from "./math";
import { JOINTS, rippleLifetime, type Box, type Koi, type World } from "./world";

export type Rgb = readonly [number, number, number];

export interface Palette {
  /** The color tiles fade toward. Not the page background. */
  bg: Rgb;
  white: Rgb;
  red: Rgb;
  black: Rgb;
  fin: Rgb;
  eye: Rgb;
  water: Rgb;
  shadow: Rgb;
  shadowAlpha: number;
  pellet: Rgb;
  alpha: number;
  /** Opacity multiplier of a koi at the deepest depth. */
  depthFloor: number;
  /** Tile strength range [shadowed side, lit side]. */
  tile: readonly [number, number];
  /** Red scale ramp from shadow to highlight. */
  hi: readonly Rgb[];
  /** Glyph brightness relative to its tile. */
  ink: number;
}

export const DARK: Palette = {
  bg: [26, 25, 33],
  white: [236, 228, 218],
  red: [232, 96, 56],
  black: [92, 90, 108],
  fin: [214, 206, 198],
  eye: [20, 20, 26],
  water: [255, 247, 240],
  shadow: [0, 0, 0],
  shadowAlpha: 0.55,
  pellet: [236, 170, 92],
  alpha: 0.8,
  depthFloor: 0.4,
  tile: [0.68, 0.98],
  hi: [
    [112, 22, 24],
    [168, 34, 28],
    [214, 58, 30],
    [240, 96, 34],
    [250, 138, 52],
    [255, 178, 96],
  ],
  ink: 0.42,
};

export const LIGHT: Palette = {
  bg: [245, 244, 241],
  white: [112, 108, 104],
  red: [204, 62, 28],
  black: [36, 33, 40],
  fin: [138, 132, 126],
  eye: [24, 22, 26],
  water: [38, 37, 35],
  shadow: [60, 58, 56],
  shadowAlpha: 0.2,
  pellet: [176, 108, 40],
  alpha: 0.9,
  depthFloor: 0.55,
  tile: [0.78, 0.55],
  hi: [
    [138, 24, 22],
    [184, 38, 24],
    [222, 62, 28],
    [238, 100, 38],
    [244, 140, 66],
    [248, 176, 116],
  ],
  ink: 0.45,
};

/** Scale glyphs from light to dense. */
const SCALE_GLYPHS = "t%SX8@#";
export { SCALE_GLYPHS };
/** Four sub-sample offsets inside a cell, as x0, y0, x1, y1, ... fractions of the cell. */
const SUBSAMPLES = [0.25, 0.25, 0.75, 0.25, 0.25, 0.75, 0.75, 0.75];
const SAMPLES_PER_CELL = 5;

/** What a sample point hit on a koi. */
const enum Part {
  None = 0,
  Body = 1,
  Fin = 2,
  Eye = 3,
  /** The strip along the spine; drawn like body. */
  Ridge = 4,
  Barbel = 5,
}

interface Hit {
  part: Part;
  /** 0 on the spine, 1 at the body edge. */
  across: number;
  du: number;
  da: number;
}

interface Spot {
  s: number;
  v: number;
  rs: number;
  rv: number;
}

interface Markings {
  red: Spot[];
  black: Spot[];
}

/** Stroke glyph closest to the direction (dx, dy). */
function strokeGlyph(dx: number, dy: number): string {
  const len = Math.hypot(dx, dy) || 1;
  return Math.abs(dy) < 0.38 * len ? "-" : Math.abs(dx) < 0.38 * len ? "|" : dx * dy > 0 ? "\\" : "/";
}

/** Body half-width as a fraction of length, at arc position s (0 head, 1 tail tip). */
function bodyHalfWidth(s: number): number {
  return s < 0.12
    ? 0.11 * Math.pow(Math.sin(((s / 0.12) * Math.PI) / 2), 0.55)
    : s < 0.3
      ? 0.11 + 0.025 * smoothstep(0.12, 0.3, s)
      : 0.033 + 0.102 * (1 - smoothstep(0.3, 0.74, s));
}

/** Tests one fin ellipse rooted on the body edge at s0, tilted by `angle`. */
function hitFin(
  s: number,
  across: number,
  s0: number,
  angle: number,
  radiusS: number,
  radiusV: number,
  hit: Hit,
): boolean {
  const root = 0.85 * bodyHalfWidth(s0);
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const du = s - s0;
  const da = across - root;
  if (((du * cos + da * sin - radiusS) / radiusS) ** 2 + ((-du * sin + da * cos) / radiusV) ** 2 > 1) return false;
  hit.part = Part.Fin;
  hit.du = du;
  hit.da = da;
  return true;
}

/** Classifies a point in koi space. All distances are fractions of the koi length. */
function classify(
  s: number,
  dist: number,
  pastTail: number,
  flare: number,
  hit: Hit,
  aheadOfHead = 0,
  lateral = 0,
): boolean {
  hit.part = Part.None;
  hit.across = 1;
  hit.du = 1;
  hit.da = 0;
  if (aheadOfHead > 0) {
    if (aheadOfHead < 0.05 && 0.016 > Math.abs(lateral - (0.045 + 0.7 * aheadOfHead))) {
      hit.part = Part.Barbel;
      return true;
    }
    return false;
  }
  const half = bodyHalfWidth(s);
  if (s <= 0.74 && dist <= half) {
    const across = dist / half;
    hit.across = across;
    hit.part =
      s > 0.055 && s < 0.1 && across > 0.5 && across < 0.85
        ? Part.Eye
        : s > 0.28 && s < 0.6 && across < 0.14
          ? Part.Ridge
          : Part.Body;
    return true;
  }
  if (s > 0.68 && pastTail <= 0) {
    const tail = (0.03 + 0.15 * Math.pow(smoothstep(0.7, 1, s), 0.8)) * flare;
    if (dist <= tail && s <= 0.86 + (dist / tail) * 0.14) {
      hit.part = Part.Fin;
      hit.da = (dist / tail) * 0.8;
      return true;
    }
  }
  return (
    hitFin(s, dist, 0.19, 0.85 + 0.5 * (flare - 1), 0.066 * flare, 0.04, hit) ||
    hitFin(s, dist, 0.47, 0.75, 0.036, 0.018, hit)
  );
}

function generateMarkings(koi: Koi): Markings {
  const roll = (n: number) => hash3(koi.id, n, 41);
  if (koi.variety === "tancho") return { red: [{ s: 0.11, v: 0, rs: 0.05, rv: 0.055 }], black: [] };
  const red: Spot[] = [];
  if (0.75 > roll(0)) red.push({ s: 0.1, v: (roll(1) - 0.5) * 0.03, rs: 0.055 + 0.03 * roll(2), rv: 0.11 });
  const patches = 2 + Math.floor(2 * roll(3));
  for (let i = 0; i < patches; i++) {
    const span = 0.42 / patches;
    red.push({
      s: 0.25 + span * (i + 0.5) + (roll(10 + i) - 0.5) * span * 0.3,
      v: (roll(20 + i) - 0.5) * 0.05,
      rs: span * (0.32 + 0.12 * roll(30 + i)),
      rv: 0.09 + 0.05 * roll(40 + i),
    });
  }
  const black: Spot[] = [];
  if (koi.variety === "sanke") {
    const count = 4 + Math.floor(3 * roll(50));
    for (let i = 0; i < count; i++)
      black.push({ s: 0.24 + 0.44 * roll(60 + i), v: (roll(70 + i) - 0.5) * 0.16, rs: 0.022, rv: 0.026 });
  }
  return { red, black };
}

const insideSpot = (spot: Spot, s: number, v: number, wobble: number): boolean =>
  ((s - spot.s) / spot.rs) ** 2 + ((v - spot.v) / spot.rv) ** 2 < 1 + wobble;

const packRgb = (c: Rgb): number => (c[0] << 16) | (c[1] << 8) | c[2];

const mix = (a: Rgb, b: Rgb, t: number): Rgb => [
  (a[0] + (b[0] - a[0]) * t) | 0,
  (a[1] + (b[1] - a[1]) * t) | 0,
  (a[2] + (b[2] - a[2]) * t) | 0,
];

const scale = (c: Rgb, k: number): Rgb => [
  0 | Math.min(255, c[0] * k),
  0 | Math.min(255, c[1] * k),
  0 | Math.min(255, c[2] * k),
];

function rampAt(ramp: readonly Rgb[], t: number): Rgb {
  const pos = clamp(t, 0, 1) * (ramp.length - 1);
  const index = Math.min(ramp.length - 2, Math.floor(pos));
  return mix(ramp[index], ramp[index + 1], pos - index);
}

/**
 * Draws the pond as a grid of monospace cells. Each frame rasterizes every koi into per-cell
 * tile and glyph buffers, then paints shadows, wake, ripples, pellets, cells and bites in order.
 */
export class Renderer {
  private ctx: CanvasRenderingContext2D;
  private dpr = 1;
  private cw = 8;
  private ch = 12;
  private cols = 0;
  private rows = 0;
  private palette: Palette = DARK;
  private styles = new Map<number, string>();
  private markingCache = new Map<number, Markings>();
  private fontFamily = "OpenMono, ui-monospace, SFMono-Regular, Menlo, monospace";
  private energy = new Float32Array(0);
  private energyTmp = new Float32Array(0);
  private cellGlyph = new Uint16Array(0);
  private cellColor = new Uint32Array(0);
  private cellAlpha = new Float32Array(0);
  private cellTile = new Uint32Array(0);
  private cellTileAlpha = new Float32Array(0);
  private cellDim = new Float32Array(0);
  private cellShadow = new Uint8Array(0);
  private spine = new Float32Array(JOINTS * 2);
  private arc = new Float32Array(JOINTS);
  private arcTotal = 1;
  private flareLeft = 1;
  private flareRight = 1;
  private hit: Hit = { part: Part.None, across: 1, du: 1, da: 0 };
  private hitS = 0;
  private hitV = 0;
  private hitDist = 0;
  private hitTx = 1;
  private hitTy = 0;
  private hitSeg = 0;
  /** Scale characters from light to dense. */
  scaleGlyphs = SCALE_GLYPHS;
  /** Brightness of cells no light reaches; 1 turns lighting off. */
  ambient = 1;
  /** Moving point lights (fireflies). `strength` 0..1 scales each one. */
  lights: { x: number; y: number; radius: number; strength: number }[] = [];
  private cellLight = new Float32Array(0);
  /** Drawn under the fish cells, after ripples and pellets. */
  beforeCells: ((world: World) => void) | null = null;
  /** Drawn on top of everything. */
  afterCells: ((world: World) => void) | null = null;
  get cell(): { w: number; h: number } {
    return { w: this.cw, h: this.ch };
  }
  get context(): CanvasRenderingContext2D {
    return this.ctx;
  }
  get currentPalette(): Palette {
    return this.palette;
  }

  setPalette(palette: Palette): void {
    this.palette = palette;
  }

  /**
   * Paints one character in the cell holding (x, y), with an optional tile. Light and text boxes dim it;
   * `selfLit` ignores the light mask. A tile with `tileAlpha >= 1` stays opaque and darkens toward the water
   * colour instead of turning see-through, so whatever swims below stays hidden.
   */
  paint(
    x: number,
    y: number,
    glyph: string,
    color: Rgb,
    alpha: number,
    tile?: Rgb,
    tileAlpha = 0,
    selfLit = false,
  ): void {
    const cell = this.cellIndex(x, y);
    if (cell < 0) return;
    const { ctx, cw, ch, cols } = this;
    const light = (selfLit ? 1 : this.cellLight[cell]) * this.cellDim[cell];
    const left = (cell % cols) * cw;
    const top = ((cell / cols) | 0) * ch;
    if (tile && tileAlpha >= 1) {
      const bg = this.palette.bg;
      ctx.globalAlpha = 1;
      ctx.fillStyle = this.style(
        packRgb([bg[0] + (tile[0] - bg[0]) * light, bg[1] + (tile[1] - bg[1]) * light, bg[2] + (tile[2] - bg[2]) * light]),
      );
      ctx.fillRect(left + 1, top + 1, cw - 1, ch - 1);
    } else if (tile && tileAlpha > 0) {
      ctx.globalAlpha = tileAlpha * light;
      ctx.fillStyle = this.style(packRgb(tile));
      ctx.fillRect(left + 1, top + 1, cw - 1, ch - 1);
    }
    if (glyph === " ") return;
    ctx.globalAlpha = alpha * light;
    ctx.fillStyle = this.style(packRgb(color));
    ctx.fillText(glyph, left + cw / 2, top + ch / 2 + 1);
  }

  /** True when a fish covers the cell holding (x, y). */
  occupied(x: number, y: number): boolean {
    const cell = this.cellIndex(x, y);
    return cell >= 0 && this.cellGlyph[cell] !== 0;
  }

  /** True when a fish covers any cell inside the box. */
  occupiedBox(box: Box): boolean {
    const { cols, rows, cw, ch, cellGlyph } = this;
    const c0 = Math.max(0, Math.floor(box.left / cw));
    const c1 = Math.min(cols - 1, Math.floor(box.right / cw));
    const r0 = Math.max(0, Math.floor(box.top / ch));
    const r1 = Math.min(rows - 1, Math.floor(box.bottom / ch));
    for (let row = r0; row <= r1; row++)
      for (let col = c0; col <= c1; col++) if (cellGlyph[row * cols + col] !== 0) return true;
    return false;
  }

  private computeLight(): void {
    const { cols, rows, cw, ch, ambient } = this;
    if (this.cellLight.length !== cols * rows) this.cellLight = new Float32Array(cols * rows);
    const cellLight = this.cellLight;
    cellLight.fill(ambient >= 1 ? 1 : ambient);
    if (ambient >= 1) return;
    for (const light of this.lights) {
      if (light.strength <= 0) continue;
      const col0 = Math.max(0, Math.floor((light.x - light.radius) / cw));
      const col1 = Math.min(cols - 1, Math.ceil((light.x + light.radius) / cw));
      const row0 = Math.max(0, Math.floor((light.y - light.radius) / ch));
      const row1 = Math.min(rows - 1, Math.ceil((light.y + light.radius) / ch));
      const r2 = light.radius * light.radius;
      const inner = 0.15 * light.radius;
      for (let row = row0; row <= row1; row++) {
        const dy = row * ch + ch / 2 - light.y;
        for (let col = col0; col <= col1; col++) {
          const dx = col * cw + cw / 2 - light.x;
          const d2 = dx * dx + dy * dy;
          if (d2 >= r2) continue;
          const lit = ambient + (1 - ambient) * light.strength * (1 - smoothstep(inner, light.radius, Math.sqrt(d2)));
          const cell = row * cols + col;
          if (lit > cellLight[cell]) cellLight[cell] = lit;
        }
      }
    }
  }

  /** Light level (ambient..1) of the cell holding (x, y). */
  lightAt(x: number, y: number): number {
    const cell = this.cellIndex(x, y);
    return cell < 0 ? this.ambient : this.cellLight[cell];
  }

  constructor(canvas: HTMLCanvasElement) {
    const ctx = canvas.getContext("2d");
    if (!ctx) throw Error("2D canvas unavailable");
    this.ctx = ctx;
  }

  setTheme(light: boolean): void {
    this.palette = light ? LIGHT : DARK;
  }

  resize(width: number, height: number, dpr: number): void {
    this.dpr = dpr;
    this.cw = clamp(Math.round(width / 125), 8, 12);
    this.ch = this.cw + 2;
    this.cols = Math.ceil(width / this.cw);
    this.rows = Math.ceil(height / this.ch);
    this.ctx.canvas.width = Math.round(width * dpr);
    this.ctx.canvas.height = Math.round(height * dpr);
    const cells = this.cols * this.rows;
    this.energy = new Float32Array(cells);
    this.energyTmp = new Float32Array(cells);
    this.cellGlyph = new Uint16Array(cells);
    this.cellColor = new Uint32Array(cells);
    this.cellAlpha = new Float32Array(cells);
    this.cellTile = new Uint32Array(cells);
    this.cellTileAlpha = new Float32Array(cells);
    this.cellDim = new Float32Array(cells).fill(1);
    this.cellShadow = new Uint8Array(cells);
  }

  /** Fades cells near the text boxes so koi swimming under the text stay readable. */
  setDimBoxes(boxes: Box[]): void {
    const { cols, rows, cw, ch, cellDim } = this;
    cellDim.fill(1);
    const fade = 6 * cw;
    for (const box of boxes) {
      const c0 = Math.max(0, Math.floor((box.left - fade) / cw));
      const c1 = Math.min(cols - 1, Math.floor((box.right + fade) / cw));
      const r0 = Math.max(0, Math.floor((box.top - fade) / ch));
      const r1 = Math.min(rows - 1, Math.floor((box.bottom + fade) / ch));
      for (let row = r0; row <= r1; row++)
        for (let col = c0; col <= c1; col++) {
          const x = col * cw + cw / 2;
          const y = row * ch + ch / 2;
          const dist = Math.hypot(Math.max(box.left - x, 0, x - box.right), Math.max(box.top - y, 0, y - box.bottom));
          const cell = row * cols + col;
          cellDim[cell] = Math.min(cellDim[cell], 0.06 + 0.94 * smoothstep(0, fade, dist));
        }
    }
  }

  render(world: World, dt: number): void {
    const { ctx, dpr, cols } = this;
    if (cols === 0) return;
    this.cellGlyph.fill(0);
    this.cellTileAlpha.fill(0);
    this.cellShadow.fill(0);
    for (const koi of [...world.koi].sort((a, b) => a.depth - b.depth)) this.rasterizeKoi(koi, world.time);
    this.computeLight();
    this.depositWake(world);
    this.diffuse(dt);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.font = `600 ${Math.round(0.72 * this.ch)}px ${this.fontFamily}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    this.drawShadows();
    this.drawWake();
    this.drawRipples(world);
    this.drawPellets(world);
    this.beforeCells?.(world);
    this.drawCells();
    this.drawBites(world);
    this.afterCells?.(world);
    ctx.globalAlpha = 1;
  }

  private style(rgb: number): string {
    let style = this.styles.get(rgb);
    if (!style) {
      style = `rgb(${rgb >>> 16},${(rgb >>> 8) & 255},${255 & rgb})`;
      this.styles.set(rgb, style);
    }
    return style;
  }

  private glyphAt(cell: number, glyph: string, color: Rgb, alpha: number): void {
    const { ctx, cw, ch, cols } = this;
    ctx.globalAlpha = alpha * this.cellLight[cell];
    ctx.fillStyle = this.style(packRgb(color));
    ctx.fillText(glyph, (cell % cols) * cw + cw / 2, ((cell / cols) | 0) * ch + ch / 2);
  }

  private cellIndex(x: number, y: number): number {
    const col = Math.floor(x / this.cw);
    const row = Math.floor(y / this.ch);
    return col < 0 || row < 0 || col >= this.cols || row >= this.rows ? -1 : row * this.cols + col;
  }

  /**
   * Projects (x, y) onto the nearest spine segment in [segLo, segHi] and classifies it.
   * Leaves the projection in hitS, hitV, hitDist, hitTx, hitTy, hitSeg and the part in `hit`.
   */
  private sample(x: number, y: number, length: number, segLo = 0, segHi = JOINTS - 2): boolean {
    const { spine, arc } = this;
    let best = Infinity;
    let s = 0;
    let side = 1;
    let pastTail = 0;
    let aheadOfHead = 0;
    let lateral = 0;
    for (let seg = segLo; seg <= segHi; seg++) {
      const ax = spine[2 * seg];
      const ay = spine[2 * seg + 1];
      const sx = spine[(seg + 1) * 2] - ax;
      const sy = spine[(seg + 1) * 2 + 1] - ay;
      const lenSq = sx * sx + sy * sy || 1;
      const t = ((x - ax) * sx + (y - ay) * sy) / lenSq;
      const tc = clamp(t, 0, 1);
      const distSq = (x - ax - sx * tc) ** 2 + (y - ay - sy * tc) ** 2;
      if (distSq < best) {
        const segLen = Math.sqrt(lenSq);
        best = distSq;
        s = (arc[seg] + tc * segLen) / this.arcTotal;
        side = sx * (y - ay) - sy * (x - ax) >= 0 ? 1 : -1;
        pastTail = seg === JOINTS - 2 ? Math.max(0, t - 1) * segLen : 0;
        aheadOfHead = seg === 0 ? Math.max(0, -t) * segLen : 0;
        lateral = Math.abs(sx * (y - ay) - sy * (x - ax)) / segLen;
        this.hitTx = sx / segLen;
        this.hitTy = sy / segLen;
        this.hitSeg = seg;
      }
    }
    const dist = Math.sqrt(best);
    this.hitDist = dist;
    this.hitS = s;
    this.hitV = dist * side;
    return classify(
      s,
      dist / length,
      pastTail / length,
      side > 0 ? this.flareLeft : this.flareRight,
      this.hit,
      aheadOfHead / length,
      lateral / length,
    );
  }

  private skin(koi: Koi, s: number, v: number, across: number): Rgb {
    const palette = this.palette;
    const lateral = v / koi.length;
    if (across > 0.9 || s > 0.74) return palette.white;
    const wobble = (valueNoise(14 * s + koi.id, 30 * lateral, koi.id + 3) - 0.5) * 0.6;
    const markings = this.markings(koi);
    for (const spot of markings.black) if (insideSpot(spot, s, lateral, wobble)) return palette.black;
    for (const spot of markings.red) if (insideSpot(spot, s, lateral, wobble)) return palette.red;
    return palette.white;
  }

  private markings(koi: Koi): Markings {
    let markings = this.markingCache.get(koi.id);
    if (!markings) {
      markings = generateMarkings(koi);
      this.markingCache.set(koi.id, markings);
    }
    return markings;
  }

  private rasterizeKoi(koi: Koi, time: number): void {
    const {
      spine,
      arc,
      cw,
      ch,
      cols,
      rows,
      cellGlyph,
      cellColor,
      cellAlpha,
      cellTile,
      cellTileAlpha,
      palette,
    } = this;
    const length = koi.length;
    const nodes = koi.nodes;
    const amplitude = 0.2 + 1.1 * koi.beat;

    // Offset each joint sideways along a travelling sine wave so the tail swings more than the head.
    for (let joint = 0; joint < JOINTS; joint++) {
      const u = joint / (JOINTS - 1);
      const prev = Math.max(0, joint - 1);
      const next = Math.min(JOINTS - 1, joint + 1);
      let tx = nodes[2 * prev] - nodes[2 * next];
      let ty = nodes[2 * prev + 1] - nodes[2 * next + 1];
      const len = Math.hypot(tx, ty) || 1;
      tx /= len;
      ty /= len;
      const sway = 0.04 * length * (0.05 + 0.95 * Math.pow(u, 2.2)) * amplitude * Math.sin(koi.phase - 4.6 * u);
      spine[2 * joint] = nodes[2 * joint] - ty * sway;
      spine[2 * joint + 1] = nodes[2 * joint + 1] + tx * sway;
    }
    arc[0] = 0;
    for (let joint = 1; joint < JOINTS; joint++)
      arc[joint] =
        arc[joint - 1] +
        Math.hypot(spine[2 * joint] - spine[(joint - 1) * 2], spine[2 * joint + 1] - spine[(joint - 1) * 2 + 1]);
    this.arcTotal = arc[JOINTS - 1] || 1;

    const spread = 1 - 0.25 * koi.beat;
    const flutter = 0.18 * (1 - koi.beat) * Math.sin(koi.finPhase);
    const bank = clamp(0.6 * koi.turn, -0.35, 0.35);
    this.flareLeft = spread + flutter - bank;
    this.flareRight = spread - flutter + bank;

    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (let joint = 0; joint < JOINTS; joint++) {
      minX = Math.min(minX, spine[2 * joint]);
      maxX = Math.max(maxX, spine[2 * joint]);
      minY = Math.min(minY, spine[2 * joint + 1]);
      maxY = Math.max(maxY, spine[2 * joint + 1]);
    }
    const pad = 0.26 * length;
    const c0 = Math.max(0, Math.floor((minX - pad) / cw));
    const c1 = Math.min(cols - 1, Math.floor((maxX + pad) / cw));
    const r0 = Math.max(0, Math.floor((minY - pad) / ch));
    const r1 = Math.min(rows - 1, Math.floor((maxY + pad) / ch));
    if (c0 > c1 || r0 > r1) return;

    const diag = Math.hypot(cw, ch);
    const shadowDx = Math.round((0.07 * length * koi.depth) / cw) + 1;
    const shadowDy = Math.round((0.05 * length * koi.depth) / ch) + 1;
    const alpha = palette.alpha * (palette.depthFloor + (1 - palette.depthFloor) * koi.depth);
    const [tileShade, tileLit] = palette.tile;
    const hit = this.hit;

    for (let row = r0; row <= r1; row++)
      for (let col = c0; col <= c1; col++) {
        const x0 = col * cw;
        const y0 = row * ch;
        const centerHit = this.sample(x0 + cw / 2, y0 + ch / 2, length);
        if (!centerHit && this.hitDist > length * (this.hitS > 0.4 && this.hitS < 0.62 ? 0.15 : 0.25) + diag) {
          // Far from the body: skip the columns that cannot reach it.
          col += Math.max(0, Math.floor((this.hitDist - 0.25 * length - diag) / cw));
          continue;
        }
        const segLo = Math.max(0, this.hitSeg - 2);
        const segHi = Math.min(JOINTS - 2, this.hitSeg + 2);
        let { part, across } = hit;
        let s = this.hitS;
        let v = this.hitV;
        let tx = this.hitTx;
        let ty = this.hitTy;
        let coverage = centerHit ? 1 : 0;
        let offsetX = 0;
        let offsetY = 0;
        const solid =
          centerHit &&
          part !== Part.Fin &&
          part !== Part.Barbel &&
          s > 0.04 &&
          s < 0.72 &&
          bodyHalfWidth(s) * length - this.hitDist > 0.35 * diag;
        if (solid) coverage = SAMPLES_PER_CELL;
        for (let k = 0; !solid && k < SUBSAMPLES.length; k += 2)
          if (this.sample(x0 + SUBSAMPLES[k] * cw, y0 + SUBSAMPLES[k + 1] * ch, length, segLo, segHi)) {
            offsetX += (SUBSAMPLES[k] - 0.5) * cw;
            offsetY += (SUBSAMPLES[k + 1] - 0.5) * ch;
            if (coverage === 0) {
              ({ part, across } = hit);
              s = this.hitS;
              v = this.hitV;
              tx = this.hitTx;
              ty = this.hitTy;
            }
            coverage++;
          }
        if (coverage === 0) continue;
        this.hitTx = tx;
        this.hitTy = ty;

        const cover = coverage / SAMPLES_PER_CELL;
        const side = v >= 0 ? 1 : -1;
        const cell = row * cols + col;
        const noise = (0xffffffff * hash3(Math.round(90 * s), Math.round(v / (0.8 * cw)), koi.id)) >>> 0;
        const opaque = centerHit && cover >= 0.6;
        let glyph = " ";
        let ink: Rgb = palette.fin;
        let inkAlpha = alpha;
        let tile: Rgb | null = null;
        let tileAlpha = 0;

        if (part === Part.Barbel) {
          glyph = strokeGlyph(-tx - side * ty * 0.7, -ty + side * tx * 0.7);
          ink = scale(mix(palette.bg, palette.fin, 0.9), palette.ink + 0.3);
        } else if (part === Part.Eye && opaque) {
          tile = mix(palette.bg, palette.eye, 0.85);
          tileAlpha = alpha;
          glyph = "o";
          ink = mix(palette.bg, palette.white, 0.9);
        } else if (part === Part.Fin) {
          tile = mix(palette.bg, palette.fin, 0.55);
          tileAlpha = 0.45 * alpha * cover;
          if (noise % 2 == 0) {
            glyph = ".";
            inkAlpha *= 0.6 * cover;
          }
        } else {
          const skin = this.skin(koi, s, v, across);
          const light = side * (0.6 * ty - 0.8 * tx) * across;
          const shade = clamp(0.22 + 0.5 * Math.sqrt(1 - across * across) + 0.18 * light, 0, 1);
          if (skin === palette.red) {
            const bias = (hash3(koi.id, 5, 17) - 0.5) * 0.3;
            const mottle = (valueNoise(9 * s + koi.id, (v / length) * 18, koi.id + 21) - 0.5) * 0.25;
            const shimmer = Math.max(0, Math.sin(11 * s - 1.8 * time + koi.id) - 0.7) / 0.3;
            tile = rampAt(palette.hi, 0.15 + 0.8 * shade + bias + mottle + 0.35 * shimmer);
          } else tile = mix(palette.bg, skin, tileShade + (tileLit - tileShade) * shade);
          if (coverage === SAMPLES_PER_CELL) {
            const shadowCol = col + shadowDx;
            const shadowRow = row + shadowDy;
            if (shadowCol < cols && shadowRow < rows) this.cellShadow[shadowRow * cols + shadowCol] = 1;
            tileAlpha = alpha;
            if (s < 0.035 && across < 0.6 && koi.gulp > 0.5) {
              glyph = "o";
              ink = palette.eye;
            } else {
              glyph =
                this.scaleGlyphs[
                  clamp(Math.round((1 - shade) * 4) + ((noise >>> 4) % 3), 0, this.scaleGlyphs.length - 1)
                ];
              ink = scale(tile, palette.ink);
              if (skin === palette.white) inkAlpha *= 0.6;
              // A few scales catch the light for a moment, each on its own clock.
              const epoch = Math.floor(1.4 * time + (noise % 997) / 97);
              if (0.03 > hash3(noise, epoch, 7)) tile = mix(tile, palette.bg, 0.45);
            }
          } else {
            tileAlpha = alpha * cover * 0.55;
            if (Math.hypot(offsetX, offsetY) > 0.2 * cw && noise % 3 == 0) {
              glyph = ".";
              ink = scale(tile, palette.ink);
            }
          }
        }
        if (glyph !== " " || tileAlpha !== 0) {
          cellTile[cell] = tile ? packRgb(tile) : 0;
          cellTileAlpha[cell] = tileAlpha;
          cellGlyph[cell] = glyph.charCodeAt(0);
          cellColor[cell] = packRgb(ink);
          cellAlpha[cell] = inkAlpha;
        }
      }
  }

  private drawCells(): void {
    const { ctx, cw, ch, cols, cellGlyph, cellColor, cellAlpha, cellTile, cellTileAlpha, cellDim } = this;
    for (let cell = 0; cell < cellGlyph.length; cell++) {
      const code = cellGlyph[cell];
      if (!code) continue;
      const x = (cell % cols) * cw;
      const y = ((cell / cols) | 0) * ch;
      if (cellTileAlpha[cell] > 0) {
        ctx.globalAlpha = cellTileAlpha[cell] * cellDim[cell] * this.cellLight[cell];
        ctx.fillStyle = this.style(cellTile[cell]);
        ctx.fillRect(x + 1, y + 1, cw - 1, ch - 1);
      }
      if (code !== 32) {
        ctx.globalAlpha = cellAlpha[cell] * cellDim[cell] * this.cellLight[cell];
        ctx.fillStyle = this.style(cellColor[cell]);
        ctx.fillText(String.fromCharCode(code), x + cw / 2, y + ch / 2 + 1);
      }
    }
  }

  private depositWake(world: World): void {
    const { energy } = this;
    for (const koi of world.koi)
      for (let joint = 16; joint < JOINTS; joint++) {
        const cell = this.cellIndex(koi.nodes[2 * joint], koi.nodes[2 * joint + 1]);
        if (cell >= 0) energy[cell] = Math.min(1.5, energy[cell] + 0.035 + 0.0012 * koi.speed);
      }
    if (world.pointer.active) {
      const cell = this.cellIndex(world.pointer.x, world.pointer.y);
      if (cell >= 0) energy[cell] = Math.min(1.5, energy[cell] + 0.12);
    }
  }

  /** One blur-and-decay pass over the wake energy field. */
  private diffuse(dt: number): void {
    const { cols, rows, energy, energyTmp } = this;
    const decay = Math.exp(-(1.1 * dt));
    for (let row = 0; row < rows; row++)
      for (let col = 0; col < cols; col++) {
        const cell = row * cols + col;
        const left = col > 0 ? energy[cell - 1] : energy[cell];
        const right = col < cols - 1 ? energy[cell + 1] : energy[cell];
        const up = row > 0 ? energy[cell - cols] : energy[cell];
        const down = row < rows - 1 ? energy[cell + cols] : energy[cell];
        energyTmp[cell] = (4 * energy[cell] + left + right + up + down) * 0.125 * decay;
      }
    this.energy = energyTmp;
    this.energyTmp = energy;
  }

  private drawShadows(): void {
    const { cellShadow, cellGlyph, cellDim, palette } = this;
    for (let cell = 0; cell < cellShadow.length; cell++)
      if (cellShadow[cell] && !cellGlyph[cell])
        this.glyphAt(cell, ":", palette.shadow, palette.shadowAlpha * cellDim[cell]);
  }

  private drawWake(): void {
    const { energy, cellGlyph, cellShadow, palette } = this;
    for (let cell = 0; cell < energy.length; cell++) {
      const level = energy[cell];
      if (level < 0.22 || cellGlyph[cell] || cellShadow[cell]) continue;
      this.glyphAt(cell, level > 0.5 ? "-" : ".", palette.water, 0.35 * Math.min(1, (level - 0.22) * 1.4));
    }
  }

  private drawRipples(world: World): void {
    const { cw, ch, cols, rows, cellGlyph, palette } = this;
    for (const ripple of world.ripples) {
      const age = world.time - ripple.born;
      const fade = Math.pow(1 - age / rippleLifetime(ripple), 1.5) * ripple.strength;
      for (let ring = 0; ring < 2; ring++) {
        const radius = 52 * Math.max(0, age - 0.45 * ring) * (0.7 + 0.5 * ripple.strength);
        if (radius < 2) continue;
        const band = 0.6 * cw;
        const c0 = Math.max(0, Math.floor((ripple.x - radius - cw) / cw));
        const c1 = Math.min(cols - 1, Math.floor((ripple.x + radius + cw) / cw));
        const r0 = Math.max(0, Math.floor((ripple.y - radius - ch) / ch));
        const r1 = Math.min(rows - 1, Math.floor((ripple.y + radius + ch) / ch));
        const alpha = fade * (ring === 0 ? 0.55 : 0.3);
        for (let row = r0; row <= r1; row++)
          for (let col = c0; col <= c1; col++) {
            const cell = row * cols + col;
            if (cellGlyph[cell]) continue;
            const dx = col * cw + cw / 2 - ripple.x;
            const dy = row * ch + ch / 2 - ripple.y;
            if (Math.abs(Math.hypot(dx, dy) - radius) > band) continue;
            this.glyphAt(cell, ring === 1 ? "." : strokeGlyph(-dy, dx), palette.water, alpha);
          }
      }
    }
  }

  private drawBites(world: World): void {
    const { palette } = this;
    for (const bite of world.bites) {
      const cell = this.cellIndex(bite.x, bite.y);
      if (cell < 0) continue;
      const age = (world.time - bite.born) / 0.45;
      const glyph = age < 0.35 ? "*" : age < 0.7 ? "+" : ".";
      this.glyphAt(cell, glyph, palette.pellet, Math.min(1, 1.6 * palette.alpha) * (1 - age * age));
    }
  }

  private drawPellets(world: World): void {
    const { cellGlyph, palette, ch } = this;
    for (const pellet of world.pellets) {
      const age = world.time - pellet.born;
      if (!pellet.landed) {
        const fall = age / pellet.landAt;
        const cell = this.cellIndex(pellet.x, pellet.y - (1 - fall) * ch * 1.5);
        if (cell < 0 || cellGlyph[cell]) continue;
        this.glyphAt(cell, fall < 0.5 ? "'" : ".", palette.pellet, palette.alpha * (0.5 + 0.4 * fall));
        continue;
      }
      const cell = this.cellIndex(pellet.x, pellet.y);
      if (cell < 0 || cellGlyph[cell]) continue;
      const soak = smoothstep(9, 14, age);
      const bob = 0.8 + 0.2 * Math.sin(3 * age + pellet.x);
      this.glyphAt(cell, soak > 0.55 ? "." : "o", palette.pellet, palette.alpha * bob * (1 - 0.85 * soak));
    }
  }
}
