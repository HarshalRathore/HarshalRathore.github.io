// Home page: an ASCII koi pond. Grey water by day, fireflies light it at night.
// Koi are drawn as monospace cells; click to feed them, click a lotus leaf to open its flower.
import "./site.css";
import { clamp, rand, smoothstep, TAU } from "./pond/math";
import { DARK, type Palette, Renderer, type Rgb } from "./pond/renderer";
import { type Box, type Koi, type KoiMode, mergeBoxes, World } from "./pond/world";

/** Thin to heavy, so scale shading reads as form. */
const RAMP = "·:+=*%#";

/** Day: Dao Ho's original dark grey scene on his page colour #1a1917, no fireflies. */
const GREY: Palette = { ...DARK, bg: [26, 25, 23] };
/** Night: deep blue-black water; only firefly glows light the pond. */
const NIGHT: Palette = { ...DARK, bg: [11, 13, 20], water: [175, 205, 190], pellet: [255, 200, 110] };

/** Scene by local hour: [from hour, palette, darkness]. Scenes never blend; a switch is a cut with a 0.7 s fade. */
const SCENES: [number, Palette, number][] = [
  [6, GREY, 0],
  [18, NIGHT, 1],
];
/** Hours used by `?scene=` to preview a scene at any time. */
const PREVIEW: Record<string, number> = { day: 12, night: 23 };
/** Light where no firefly reaches, at night. Water and leaves read; koi stay as faint shadows. */
const NIGHT_AMBIENT = 0.11;

const mixRgb = (a: Rgb, b: Rgb, t: number): Rgb => [
  Math.round(a[0] + (b[0] - a[0]) * t),
  Math.round(a[1] + (b[1] - a[1]) * t),
  Math.round(a[2] + (b[2] - a[2]) * t),
];
const mix = (a: number, b: number, t: number): number => a + (b - a) * t;

function atHour(hour: number): { palette: Palette; dark: number } {
  const scene = SCENES.findLast(([from]) => hour >= from) ?? SCENES[SCENES.length - 1];
  return { palette: scene[1], dark: scene[2] };
}

const canvas = document.querySelector("canvas")!;
const renderer = new Renderer(canvas);
renderer.scaleGlyphs = RAMP;
const world = new World();
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;

const preview = PREVIEW[new URLSearchParams(location.search).get("scene") ?? ""];
const localHour = (): number => {
  const now = new Date();
  return now.getHours() + now.getMinutes() / 60;
};
let hour = preview ?? localHour();
if (preview === undefined) setInterval(() => (hour = localHour()), 30_000);
let dark = 0;

// ---------- Fireflies: fly on their own, each glow lights a circle of the pond ----------
interface Firefly {
  x: number;
  y: number;
  heading: number;
  speed: number;
  /** Seconds into its own flash cycle. */
  clock: number;
  /** One full cycle: flash, afterglow, fade, then dark. */
  period: number;
  radius: number;
  bob: number;
}
const FIREFLY_COLOR: Rgb = [232, 255, 92];
let fireflies: Firefly[] = [];
let haloSprite: HTMLCanvasElement | null = null;

function spawnFireflies(): void {
  const count = clamp(Math.round((world.width * world.height) / 85000), 8, 14);
  const radius = clamp(0.16 * Math.min(world.width, world.height) + 90, 155, 215);
  fireflies = Array.from({ length: count }, (_, i) => ({
    x: rand(0.08, 0.92) * world.width,
    y: rand(0.1, 0.9) * world.height,
    heading: rand(0, TAU),
    speed: rand(16, 30),
    clock: (i / count) * 5 + rand(0, 1),
    period: rand(3.4, 5),
    radius: radius * rand(0.85, 1.15),
    bob: rand(0, TAU),
  }));
  const size = 64;
  haloSprite = Object.assign(document.createElement("canvas"), { width: size, height: size });
  const sctx = haloSprite.getContext("2d")!;
  const gradient = sctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  gradient.addColorStop(0, `rgba(${FIREFLY_COLOR.join(",")},0.28)`);
  gradient.addColorStop(0.35, `rgba(${FIREFLY_COLOR.join(",")},0.09)`);
  gradient.addColorStop(1, `rgba(${FIREFLY_COLOR.join(",")},0)`);
  sctx.fillStyle = gradient;
  sctx.fillRect(0, 0, size, size);
}

/**
 * Brightness 0..1 over one cycle: a quick flash like a real firefly (0.15 s up, 0.3 s peak, 0.5 s down),
 * then a soft afterglow near 0.35 for about a second so lit koi stay readable, then dark.
 */
function glowOf(fly: Firefly): number {
  const t = fly.clock % fly.period;
  if (t < 0.15) return smoothstep(0, 0.15, t);
  if (t < 0.45) return 1;
  if (t < 0.95) return mix(1, 0.4, smoothstep(0.45, 0.95, t));
  if (t < 2) return mix(0.4, 0.3, (t - 0.95) / 1.05);
  if (t < 2.6) return 0.3 * (1 - smoothstep(2, 2.6, t));
  return 0;
}

function stepFireflies(dt: number): void {
  const margin = 0.06;
  for (const fly of fireflies) {
    fly.clock += dt;
    fly.heading += (Math.random() - 0.5) * 2.2 * dt;
    const nx = fly.x / world.width;
    const ny = fly.y / world.height;
    if (nx < margin || nx > 1 - margin || ny < margin || ny > 1 - margin) {
      const home = Math.atan2(world.height / 2 - fly.y, world.width / 2 - fly.x);
      fly.heading += clamp(Math.atan2(Math.sin(home - fly.heading), Math.cos(home - fly.heading)), -1.5 * dt, 1.5 * dt);
    }
    fly.bob += dt * 1.3;
    // A flashing firefly almost hovers, so the pool it lights holds still long enough to see the koi.
    const pace = fly.speed * (1 - 0.55 * glowOf(fly));
    fly.x += Math.cos(fly.heading) * pace * dt;
    fly.y += Math.sin(fly.heading) * pace * dt + Math.sin(fly.bob) * 6 * dt;
  }
}

function lightFireflies(): void {
  renderer.ambient = mix(1, reducedMotion ? 0.4 : NIGHT_AMBIENT, dark);
  renderer.lights = fireflies.map((fly) => ({ x: fly.x, y: fly.y, radius: fly.radius, strength: glowOf(fly) * dark }));
  world.lights = renderer.lights;
}

function drawFireflies(): void {
  if (dark < 0.05 || !haloSprite) return;
  const { w, h } = renderer.cell;
  const ctx = renderer.context;
  const haloSize = 9 * w;
  for (const fly of fireflies) {
    const glow = glowOf(fly) * dark;
    const alpha = 0.15 * dark + 0.85 * glow;
    if (alpha < 0.03) continue;
    // A flashing firefly climbs a little, as real ones do.
    const y = fly.y - 10 * glow;
    if (glow > 0.02) {
      ctx.save();
      ctx.globalAlpha = Math.min(1, glow * 1.2);
      ctx.globalCompositeOperation = "lighter";
      ctx.drawImage(haloSprite, fly.x - haloSize / 2, y - haloSize / 2, haloSize, haloSize);
      ctx.restore();
    }
    renderer.paint(fly.x, y, glow > 0.5 ? "*" : "·", [250, 255, 200], alpha, undefined, 0, true);
    renderer.paint(fly.x, fly.y + (2.5 + 1.5 * glow) * h, "~", FIREFLY_COLOR, 0.18 * glow, undefined, 0, true);
  }
}

// ---------- Lotus (Nelumbo) leaves: round, no notch, veins from a pale centre ----------
interface Pad {
  fx: number;
  fy: number;
  radius: number;
  seed: number;
  budAngle: number;
  bloom: number;
  open: boolean;
}
const pads: Pad[] = [];
function placePads(): void {
  pads.length = 0;
  if (world.width < 640) {
    pads.push({ fx: 0.84, fy: 0.5, radius: 40, seed: 1, budAngle: -2.2, bloom: 0, open: false });
    return;
  }
  pads.push(
    { fx: 0.84, fy: 0.62, radius: 84, seed: 1, budAngle: -2.4, bloom: 0, open: false },
    { fx: 0.95, fy: 0.86, radius: 56, seed: 2, budAngle: -2, bloom: 0, open: false },
    { fx: 0.66, fy: 0.9, radius: 40, seed: 3, budAngle: -1.2, bloom: 0, open: false },
  );
}
const padCenter = (pad: Pad) => ({
  x: pad.fx * world.width + Math.sin(0.13 * world.time + pad.seed) * 8,
  y: pad.fy * world.height + Math.cos(0.11 * world.time + 2 * pad.seed) * 5,
});
const budPoint = (pad: Pad) => {
  const c = padCenter(pad);
  return { x: c.x + Math.cos(pad.budAngle) * 0.62 * pad.radius, y: c.y + Math.sin(pad.budAngle) * 0.62 * pad.radius };
};

function drawPads(): void {
  const { w, h } = renderer.cell;
  const bg = renderer.currentPalette.bg;
  const day = clamp((bg[0] + bg[1] + bg[2] - 150) / 500, 0, 1);
  const core = mixRgb([52, 96, 88], [150, 184, 160], day);
  const lit = mixRgb([70, 116, 104], [176, 204, 180], day);
  const rim = mixRgb([30, 64, 66], [118, 156, 136], day);
  const navel = mixRgb([120, 160, 130], [214, 228, 196], day);
  const vein = mixRgb([140, 184, 160], [86, 126, 104], day);
  for (const pad of pads) {
    const { x: cx, y: cy } = padCenter(pad);
    const r = pad.radius;
    for (let row = Math.floor((cy - r) / h); row * h <= cy + r; row++)
      for (let col = Math.floor((cx - r) / w); col * w <= cx + r; col++) {
        const x = col * w + w / 2;
        const y = row * h + h / 2;
        const dx = x - cx;
        const dy = (y - cy) * 1.12;
        const dist = Math.hypot(dx, dy);
        const angle = Math.atan2(dy, dx);
        const edgeR = r * (1 + 0.035 * Math.sin(7 * angle + pad.seed));
        if (dist > edgeR) continue;
        const edge = dist / edgeR;
        if (edge < 0.12) {
          renderer.paint(x, y, "·", vein, 0.6, navel, 1);
          continue;
        }
        const light = clamp(0.5 - 0.5 * ((dx + dy) / r), 0, 1);
        const tile = mixRgb(mixRgb(core, lit, light), rim, smoothstep(0.6, 1, edge));
        const spoke = TAU / 9;
        const off = Math.abs((((angle + pad.seed) % spoke) + spoke) % spoke - spoke / 2) * dist;
        const onVein = off < 0.42 * w && edge < 0.9;
        const dir = (((angle % Math.PI) + Math.PI) % Math.PI) / Math.PI;
        const glyph = onVein ? (dir < 0.125 || dir > 0.875 ? "-" : dir < 0.375 ? "\\" : dir < 0.625 ? "|" : "/") : " ";
        renderer.paint(x, y, glyph, vein, 0.5, tile, 1);
      }
    drawFlower(pad);
  }
}

const OUTER_PETALS = [")", "\\", "v", "/", "(", "\\", "^", "/"];
function drawFlower(pad: Pad): void {
  const { w, h } = renderer.cell;
  const { x, y } = budPoint(pad);
  const b = 1 - (1 - pad.bloom) ** 3;
  const stem: Rgb = [70, 120, 90];
  const petal: Rgb = [226, 120, 152];
  const pale: Rgb = [250, 214, 222];
  if (b < 0.08) {
    renderer.paint(x, y + h, "|", stem, 0.8);
    renderer.paint(x, y, "^", petal, 1);
    renderer.paint(x, y - h, "'", pale, 0.8);
    return;
  }
  // Pale petals catch what little light there is, so a bloom always answers the click, even at night.
  const k = mix(1, 0.6, dark);
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * TAU + Math.PI / 8;
    renderer.paint(x + Math.cos(a) * 3 * b * w, y + Math.sin(a) * 2.2 * b * h, OUTER_PETALS[i], petal, 0.95 * k, petal, 0.35 * k, true);
  }
  if (b > 0.35)
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * TAU;
      renderer.paint(x + Math.cos(a) * 1.6 * b * w, y + Math.sin(a) * 1.1 * b * h, "*", pale, 0.95 * k, petal, 0.25 * k, true);
    }
  renderer.paint(x, y, "o", [120, 86, 18], k, [236, 200, 90], k, true);
}

function padAt(x: number, y: number): Pad | null {
  for (const pad of pads) {
    const c = padCenter(pad);
    if (Math.hypot(x - c.x, (y - c.y) * 1.12) < pad.radius) return pad;
  }
  return null;
}

// ---------- Koi as agents ----------
const NAMES = ["Kesar", "Moti", "Neel", "Sona", "Tara", "Chandni", "Lali", "Megh"];
const VERBS: Record<KoiMode, string> = {
  wander: "wandering",
  curious: "curious",
  chase: "going for food",
  flee: "startled",
};
const nameOf = (koi: Koi) => NAMES[(koi.id - 1) % NAMES.length];

function goalOf(koi: Koi): { x: number; y: number } | null {
  if (koi.mode === "chase" && koi.food) return koi.food;
  if (koi.mode === "curious" && world.pointer.active) return world.pointer;
  return null;
}

/** How much light falls on a koi, 0 hidden to 1 lit, from its brightest of head, middle and tail. */
function seenOf(koi: Koi): number {
  if (renderer.ambient >= 1) return 1;
  let lit = 0;
  for (const joint of [0, 6, 12]) lit = Math.max(lit, renderer.lightAt(koi.nodes[2 * joint], koi.nodes[2 * joint + 1]));
  return clamp((lit - renderer.ambient) / (1 - renderer.ambient), 0, 1);
}

/**
 * Pass 1 draws steering dots and target brackets (dots skip fish cells). Pass 2 draws name pills on top,
 * only for busy koi in enough light, above the body, never over another pill, a fish or the text.
 */
function drawTrace(): void {
  const { w } = renderer.cell;
  const palette = renderer.currentPalette;
  const ink = palette.water;
  const ctx = renderer.context;
  const busy = world.koi.map((koi) => ({ koi, seen: seenOf(koi) })).filter(({ koi, seen }) => koi.mode !== "wander" && seen >= 0.25);
  for (const { koi, seen } of busy) {
    const goal = goalOf(koi);
    if (!goal) continue;
    const hx = koi.nodes[0];
    const hy = koi.nodes[1];
    const steps = Math.floor(Math.hypot(goal.x - hx, goal.y - hy) / (1.6 * w));
    for (let i = 2; i < steps; i++) {
      const x = hx + ((goal.x - hx) * i) / steps;
      const y = hy + ((goal.y - hy) * i) / steps;
      if (!renderer.occupied(x, y)) renderer.paint(x, y, "·", ink, 0.22 + 0.2 * seen);
    }
    renderer.paint(goal.x - w, goal.y, "[", ink, 0.4 + 0.4 * seen, undefined, 0, true);
    renderer.paint(goal.x + w, goal.y, "]", ink, 0.4 + 0.4 * seen, undefined, 0, true);
  }
  const placed: Box[] = [...chrome];
  ctx.save();
  ctx.font = "10px ui-monospace, SFMono-Regular, Menlo, monospace";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  for (const { koi, seen } of busy) {
    const hx = koi.nodes[0];
    const ly = koi.nodes[1] - 0.22 * koi.length - 10;
    const text = `${nameOf(koi).toLowerCase()} · ${VERBS[koi.mode]}`;
    const width = ctx.measureText(text).width + 10;
    const box = { left: hx - width / 2, right: hx + width / 2, top: ly - 8, bottom: ly + 8 };
    if (box.left < 8 || box.right > world.width - 8 || box.top < 8 || box.bottom > world.height - 8) continue;
    const hits = (b: Box) => box.left < b.right && box.right > b.left && box.top < b.bottom && box.bottom > b.top;
    if (placed.some(hits) || world.avoid.some(hits) || renderer.occupiedBox(box)) continue;
    placed.push(box);
    const alpha = clamp(seen, 0.45, 0.9);
    ctx.globalAlpha = 0.8 * alpha;
    ctx.fillStyle = `rgb(${palette.bg.join(",")})`;
    ctx.beginPath();
    ctx.roundRect(box.left, box.top, width, 16, 8);
    ctx.fill();
    ctx.globalAlpha = alpha;
    ctx.fillStyle = `rgb(${ink.join(",")})`;
    ctx.fillText(text, hx, ly + 0.5);
  }
  ctx.restore();
}

/** Events gather for 0.8 s, then one line per kind, so one click never prints six lines. */
type LogKind = "chase" | "curious" | "flee" | "full" | "ate";
const pending = new Map<LogKind, string[]>();
const logLines: string[] = [];
const lastMode = new Map<number, KoiMode>();
let lastBite = -1;
let nextFlush = 0;
let logDirty = true;
function note(kind: LogKind, name: string): void {
  const names = pending.get(kind) ?? [];
  // A koi that flips mode twice in one window still counts once; pellets eaten count every bite.
  if (kind === "ate" || !names.includes(name)) names.push(name);
  pending.set(kind, names);
}
const LOG_TEXT: Record<LogKind, (names: string[]) => string> = {
  chase: (n) => (n.length > 1 ? `${n.length} koi going for food` : `${n[0]} going for food`),
  curious: (n) => (n.length > 1 ? `${n.length} koi curious about you` : `${n[0]} is curious about you`),
  flee: (n) => (n.length > 1 ? `${n.length} koi startled` : `${n[0]} got startled`),
  full: (n) => (n.length > 1 ? `${n.length} koi full, back to wandering` : `${n[0]} is full, back to wandering`),
  ate: (n) => (n.length > 1 ? `${n.length} pellets eaten · ${world.pellets.length} left` : `${n[0]} ate a pellet · ${world.pellets.length} left`),
};
function stepLog(): void {
  for (const koi of world.koi) {
    const prev = lastMode.get(koi.id);
    lastMode.set(koi.id, koi.mode);
    if (prev === undefined || prev === koi.mode) continue;
    const name = nameOf(koi);
    if (koi.mode === "chase") note("chase", name);
    else if (koi.mode === "curious") note("curious", name);
    else if (koi.mode === "flee") note("flee", name);
    else if (prev === "chase") note("full", name);
  }
  const bite = world.bites.at(-1);
  if (bite && bite.born > lastBite) {
    lastBite = bite.born;
    const eater = world.koi.reduce((best, koi) =>
      Math.hypot(koi.nodes[0] - bite.x, koi.nodes[1] - bite.y) < Math.hypot(best.nodes[0] - bite.x, best.nodes[1] - bite.y)
        ? koi
        : best,
    );
    note("ate", nameOf(eater));
  }
  if (world.time < nextFlush || pending.size === 0) return;
  nextFlush = world.time + 0.8;
  for (const [kind, names] of pending) logLines.unshift(LOG_TEXT[kind](names));
  pending.clear();
  logLines.length = Math.min(logLines.length, 5);
  logDirty = true;
}
const logEl = document.querySelector<HTMLElement>("#log")!;
const logStatus = document.querySelector<HTMLElement>("#log-status")!;
const logList = document.querySelector<HTMLElement>("#log-lines")!;
/** Status changes often and is not announced; only the grouped lines (at most every 0.8 s) are live. */
function renderLog(): void {
  const busy = world.koi.filter((koi) => koi.mode !== "wander").length;
  const status = `${world.koi.length} koi · ${busy ? `${busy} busy` : "all idle"}`;
  if (logStatus.textContent !== status) logStatus.textContent = status;
  if (!logDirty) return;
  logDirty = false;
  logList.replaceChildren(
    ...logLines.map((text, i) => Object.assign(document.createElement("div"), { textContent: text, style: `opacity:${1 - 0.18 * i}` })),
  );
  measureChrome();
}

/** Nav and log panel, padded 8 px; trace pills keep clear of them. Read on layout or log change, not per frame. */
let chrome: Box[] = [];
function measureChrome(): void {
  const origin = canvas.getBoundingClientRect();
  chrome = [document.querySelector("nav")!, logEl].map((el) => {
    const r = el.getBoundingClientRect();
    return { left: r.left - origin.left - 8, right: r.right - origin.left + 8, top: r.top - origin.top - 8, bottom: r.bottom - origin.top + 8 };
  });
}

// ---------- Per frame ----------
let lookKey = "";
let activePalette: Palette | null = null;
function applyLook(): void {
  const key = hour.toFixed(2);
  if (key !== lookKey) {
    lookKey = key;
    const state = atHour(hour);
    dark = state.dark;
    // Scenes never blend; on every scene change (day, grey, night) the pond fades in over 0.7 s instead.
    if (activePalette && activePalette !== state.palette && !reducedMotion)
      canvas.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 700, easing: "ease-out" });
    activePalette = state.palette;
    renderer.setPalette(state.palette);
    const bg = state.palette.bg;
    document.body.style.background = `rgb(${bg.join(",")})`;
    const lum = bg.reduce((sum, c, i) => sum + [0.2126, 0.7152, 0.0722][i] * ((c / 255 + 0.055) / 1.055) ** 2.4, 0);
    document.body.dataset.tone = lum > 0.18 ? "light" : "dark";
  }
  lightFireflies();
}

function stepScene(dt: number): void {
  world.step(dt);
  stepFireflies(dt);
  for (const pad of pads) pad.bloom += ((pad.open ? 1 : 0) - pad.bloom) * Math.min(1, 4.5 * dt);
  stepLog();
}

renderer.afterCells = () => {
  drawPads();
  drawTrace();
  drawFireflies();
};
function draw(dt: number): void {
  applyLook();
  renderer.render(world, dt);
  renderLog();
}

let last = performance.now();
let acc = 0;
let running = false;
function frame(time: number): void {
  if (!running) return;
  const dt = Math.min(0.1, (time - last) / 1000);
  last = time;
  acc += dt;
  let steps = 0;
  while (acc >= 1 / 60 && steps < 4) {
    stepScene(1 / 60);
    acc -= 1 / 60;
    steps++;
  }
  if (steps === 4) acc = 0;
  draw(dt);
  requestAnimationFrame(frame);
}
/** Runs only while the tab is visible, so a background tab costs nothing. */
function setRunning(on: boolean): void {
  if (reducedMotion || on === running) return;
  running = on;
  if (on) {
    last = performance.now();
    requestAnimationFrame(frame);
  }
}

function measure(): void {
  measureChrome();
  const origin = canvas.getBoundingClientRect();
  const boxes = mergeBoxes(
    Array.from(document.querySelectorAll("[data-koi-avoid]"), (el) => el.getBoundingClientRect()).map(
      (rect): Box => ({
        left: rect.left - origin.left,
        top: rect.top - origin.top,
        right: rect.right - origin.left,
        bottom: rect.bottom - origin.top,
      }),
    ),
  );
  renderer.setDimBoxes(boxes);
  world.avoid = boxes;
}

function resize(): void {
  const rect = canvas.getBoundingClientRect();
  renderer.resize(rect.width, rect.height, Math.min(devicePixelRatio || 1, 2));
  world.resize(rect.width, rect.height);
  placePads();
  spawnFireflies();
  measure();
  if (reducedMotion) {
    for (let i = 0; i < 180; i++) stepScene(1 / 60);
    draw(0);
  }
}

// ---------- Input: feeding and koi curiosity only; fireflies ignore the cursor ----------
let lastMove = 0;
window.addEventListener("pointermove", (event) => {
  if (event.pointerType === "touch") return;
  const rect = canvas.getBoundingClientRect();
  const x = event.clientX - rect.left;
  const y = event.clientY - rect.top;
  const elapsed = Math.max(1, event.timeStamp - lastMove) / 1000;
  world.pointer.speed += (Math.min(Math.hypot(x - world.pointer.x, y - world.pointer.y) / elapsed, 5000) - world.pointer.speed) * 0.5;
  lastMove = event.timeStamp;
  world.pointer.x = x;
  world.pointer.y = y;
  world.pointer.active = true;
  document.body.style.cursor = padAt(x, y) ? "pointer" : "";
});
document.documentElement.addEventListener("pointerleave", () => (world.pointer.active = false));

const hint = document.querySelector<HTMLElement>("#hint")!;
hint.textContent = "click the water to feed the koi · click a lotus leaf";
window.addEventListener("click", (event) => {
  if ((event.target as Element).closest("a, button, input, label")) return;
  const rect = canvas.getBoundingClientRect();
  const x = event.clientX - rect.left;
  const y = event.clientY - rect.top;
  hint.classList.add("gone");
  const pad = padAt(x, y);
  if (pad) {
    pad.open = !pad.open;
    world.ripples.push({ x, y, born: world.time, strength: 0.3 });
  } else world.feed(x, y);
  if (reducedMotion) settleStill();
});

/** Reduced motion: no swimming. The pond jumps to its next calm state through a short cross-fade. */
function settleStill(): void {
  for (let i = 0; i < 150; i++) stepScene(1 / 60);
  draw(0);
  canvas.animate([{ opacity: 0.35 }, { opacity: 1 }], { duration: 450, easing: "ease-out" });
}

/** Keyboard route to the same action: drops food on open water away from the text. */
document.querySelector("#feed")!.addEventListener("click", (event) => {
  event.stopPropagation();
  hint.classList.add("gone");
  for (let tries = 0; tries < 40; tries++) {
    const x = rand(0.15, 0.85) * world.width;
    const y = rand(0.15, 0.6) * world.height;
    if (world.avoid.some((b) => x > b.left - 60 && x < b.right + 60 && y > b.top - 60 && y < b.bottom + 60) || padAt(x, y)) continue;
    world.feed(x, y);
    break;
  }
  if (reducedMotion) settleStill();
});

new ResizeObserver(resize).observe(canvas);
new ResizeObserver(measure).observe(document.querySelector("main")!);
document.addEventListener("visibilitychange", () => setRunning(document.visibilityState === "visible"));
setRunning(document.visibilityState === "visible");
