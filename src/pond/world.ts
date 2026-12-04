import { TAU, angleDelta, clamp, rand } from "./math";

export type Variety = "kohaku" | "sanke" | "tancho";

/** Spine joints per koi. `nodes` holds them as x0, y0, x1, y1, ... from head to tail. */
export const JOINTS = 20;

export interface Koi {
  id: number;
  variety: Variety;
  length: number;
  nodes: Float32Array;
  heading: number;
  speed: number;
  /** Tail-wave phase. */
  phase: number;
  /** Smoothed turn rate, used to bank the pectoral fins. */
  turn: number;
  wander: number;
  curiosity: number;
  /** Near 0 is deep and faint, 1 is at the surface. */
  depth: number;
  depthTarget: number;
  depthMax: number;
  nextDive: number;
  nextSurface: number;
  nextWake: number;
  /** 0 is gliding, 1 is a full swim stroke. */
  beat: number;
  /** Spikes to 1 when food lands nearby, then decays. */
  rush: number;
  food: Pellet | null;
  burstUntil: number;
  nextBurst: number;
  finPhase: number;
  startle: number;
  fleeX: number;
  fleeY: number;
  gulp: number;
  /** What the koi is doing this step; read by the agent overlay. */
  mode: KoiMode;
}

export type KoiMode = "wander" | "curious" | "chase" | "flee";

export interface Pellet {
  x: number;
  y: number;
  born: number;
  /** Seconds the pellet falls before it lands on the water. */
  landAt: number;
  landed: boolean;
  vx: number;
  vy: number;
}

export interface Ripple {
  x: number;
  y: number;
  born: number;
  strength: number;
}

export interface Bite {
  x: number;
  y: number;
  born: number;
}

export interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

const MERGE_GAP = 160;

/** Joins text boxes that sit within MERGE_GAP of each other so koi swim around a block, not between its lines. */
export function mergeBoxes(boxes: Box[]): Box[] {
  const merged: Box[] = [];
  for (const box of [...boxes].sort((a, b) => a.top - b.top)) {
    const near = merged.find(
      (m) => box.top - m.bottom < MERGE_GAP && box.left - m.right < MERGE_GAP && m.left - box.right < MERGE_GAP,
    );
    if (!near) {
      merged.push({ ...box });
      continue;
    }
    near.left = Math.min(near.left, box.left);
    near.right = Math.max(near.right, box.right);
    near.bottom = Math.max(near.bottom, box.bottom);
  }
  return merged;
}

export interface Pointer {
  x: number;
  y: number;
  speed: number;
  active: boolean;
}

interface Vec {
  x: number;
  y: number;
}

const VARIETY_WEIGHTS: ReadonlyArray<readonly [Variety, number]> = [
  ["kohaku", 3],
  ["sanke", 2],
  ["tancho", 1],
];
const VARIETY_TOTAL = VARIETY_WEIGHTS.reduce((sum, [, weight]) => sum + weight, 0);

const MAX_PELLETS = 24;
const PELLET_LIFETIME = 14;
const BITE_LIFETIME = 0.45;
const RUSH_RADIUS = 650;

export const rippleLifetime = (ripple: Ripple): number => 2.2 + 1.6 * ripple.strength;

function pickVariety(): Variety {
  let roll = Math.random() * VARIETY_TOTAL;
  for (const [variety, weight] of VARIETY_WEIGHTS) if ((roll -= weight) <= 0) return variety;
  return "kohaku";
}

const avoidPush: Vec = { x: 0, y: 0 };

/** Sum of unit pushes away from every box closer than `radius`, falling off linearly. */
function pushFromBoxes(boxes: Box[], x: number, y: number, radius: number, out: Vec): void {
  out.x = 0;
  out.y = 0;
  for (const box of boxes) {
    let dx = x - clamp(x, box.left, box.right);
    let dy = y - clamp(y, box.top, box.bottom);
    let dist = Math.hypot(dx, dy);
    if (dist > radius) continue;
    if (dist < 0.001) {
      const gaps = [box.left - x, x - box.right, box.top - y, y - box.bottom];
      const side = gaps.indexOf(Math.max(...gaps));
      dx = side === 0 ? -1 : +(side === 1);
      dy = side === 2 ? -1 : +(side === 3);
      dist = 0;
    }
    const len = Math.hypot(dx, dy) || 1;
    out.x += (dx / len) * (1 - dist / radius);
    out.y += (dy / len) * (1 - dist / radius);
  }
}

export class World {
  width = 0;
  height = 0;
  time = 0;
  koi: Koi[] = [];
  pellets: Pellet[] = [];
  bites: Bite[] = [];
  lastFeed = -Infinity;
  ripples: Ripple[] = [];
  pointer: Pointer = { x: 0, y: 0, speed: 0, active: false };
  avoid: Box[] = [];
  /** Glowing lights over the water at night; koi drift toward them because insects fall in there. */
  lights: { x: number; y: number; strength: number }[] = [];

  resize(width: number, height: number): void {
    const first = this.width === 0;
    this.width = width;
    this.height = height;
    if (first) this.seed();
  }

  private seed(): void {
    const { width, height } = this;
    const baseLength = clamp(0.5 * Math.min(width, height), 170, 420);
    const adults = clamp(Math.round((width * height) / 24e4), 3, 6);
    const juveniles = width >= 1024 ? 2 : 0;
    this.koi = [];
    for (let index = 0; index < adults + juveniles; index++) {
      const juvenile = index >= adults;
      const length = baseLength * (juvenile ? rand(0.32, 0.45) : rand(0.6, 1));
      const depthMax = juvenile ? 0.72 : 1;
      const heading = rand(0, TAU);
      const x = rand(0.1 * width, 0.9 * width);
      const y = rand(0.1 * height, 0.9 * height);
      const nodes = new Float32Array(JOINTS * 2);
      const segment = length / (JOINTS - 1);
      for (let joint = 0; joint < JOINTS; joint++) {
        nodes[2 * joint] = x - Math.cos(heading) * segment * joint;
        nodes[2 * joint + 1] = y - Math.sin(heading) * segment * joint;
      }
      this.koi.push({
        id: index + 1,
        variety: pickVariety(),
        length,
        nodes,
        heading,
        speed: 20,
        phase: rand(0, TAU),
        turn: 0,
        wander: 0,
        curiosity: rand(0.35, 1),
        depth: rand(0.5, depthMax),
        depthTarget: rand(0.5, depthMax),
        depthMax,
        nextDive: rand(6, 18),
        nextSurface: rand(3, 14),
        nextWake: rand(0, 2),
        beat: 0,
        rush: 0,
        food: null,
        burstUntil: 0,
        nextBurst: rand(0, 3),
        finPhase: rand(0, TAU),
        startle: 0,
        fleeX: 0,
        fleeY: 0,
        gulp: 0,
        mode: "wander",
      });
    }
  }

  /** Scatters a handful of pellets around (x, y). They fall, land, then drift. */
  feed(x: number, y: number): void {
    this.lastFeed = this.time;
    this.ripples.push({ x, y, born: this.time, strength: 0.35 });
    const count = Math.min(5 + Math.floor(3 * Math.random()), MAX_PELLETS - this.pellets.length);
    for (let i = 0; i < count; i++) {
      const angle = rand(0, TAU);
      const radius = 34 * Math.sqrt(Math.random());
      const drift = rand(2, 6);
      this.pellets.push({
        x: x + Math.cos(angle) * radius * 1.3,
        y: y + Math.sin(angle) * radius,
        born: this.time,
        landAt: rand(0.15, 0.45),
        landed: false,
        vx: Math.cos(angle) * drift,
        vy: Math.sin(angle) * drift,
      });
    }
  }

  step(dt: number): void {
    this.time += dt;
    this.pointer.speed *= Math.exp(-(8 * dt));
    for (const koi of this.koi) this.stepKoi(koi, dt);
    const now = this.time;
    this.pellets = this.pellets.filter((pellet) => now - pellet.born < PELLET_LIFETIME);
    for (const pellet of this.pellets) {
      if (!pellet.landed) {
        if (now - pellet.born < pellet.landAt) continue;
        pellet.landed = true;
        this.ripples.push({ x: pellet.x, y: pellet.y, born: now, strength: 0.1 });
        for (const koi of this.koi)
          if (RUSH_RADIUS > Math.hypot(koi.nodes[0] - pellet.x, koi.nodes[1] - pellet.y)) koi.rush = 1;
        continue;
      }
      const drag = Math.exp(-(0.2 * dt));
      pellet.vx *= drag;
      pellet.vy *= drag;
      pellet.x += pellet.vx * dt;
      pellet.y += pellet.vy * dt;
    }
    this.ripples = this.ripples.filter((ripple) => now - ripple.born < rippleLifetime(ripple));
    this.bites = this.bites.filter((bite) => now - bite.born < BITE_LIFETIME);
  }

  private stepKoi(koi: Koi, dt: number): void {
    const { width, height, pointer, time } = this;
    const length = koi.length;
    const nodes = koi.nodes;
    const headX = nodes[0];
    const headY = nodes[1];
    let steerX = Math.cos(koi.heading);
    let steerY = Math.sin(koi.heading);

    koi.wander = clamp(koi.wander + (Math.random() - 0.5) * dt * 2.4, -0.9, 0.9);
    steerX += 0.6 * Math.cos(koi.heading + koi.wander);
    steerY += 0.6 * Math.sin(koi.heading + koi.wander);

    const food = this.pickFood(koi, headX, headY, Math.max(1.6 * length + 220, koi.rush > 0 ? RUSH_RADIUS : 0));
    const pointerDist = Math.hypot(pointer.x - headX, pointer.y - headY);
    const recentlyFed = time - this.lastFeed < 2;
    if (!food && !recentlyFed && pointer.active && pointer.speed > 1100 && pointerDist < 0.9 * length) {
      koi.startle = 1;
      koi.fleeX = pointer.x;
      koi.fleeY = pointer.y;
    }
    koi.startle = Math.max(0, koi.startle - 0.6 * dt);

    const fleeing = koi.startle > 0.3 && !food;
    let chasing = false;
    let curious = false;
    let closeness = 0;
    if (fleeing) {
      const dx = headX - koi.fleeX;
      const dy = headY - koi.fleeY;
      const dist = Math.hypot(dx, dy) || 1;
      steerX += (dx / dist) * 4 * koi.startle;
      steerY += (dy / dist) * 4 * koi.startle;
    } else if (food) {
      const dx = food.x - headX;
      const dy = food.y - headY;
      const dist = Math.hypot(dx, dy) || 1;
      steerX += (dx / dist) * 3;
      steerY += (dy / dist) * 3;
      chasing = true;
      closeness = clamp(1 - dist / (1.2 * length), 0, 1);
    } else if (pointer.active && pointerDist < 300) {
      const dx = pointer.x - headX;
      const dy = pointer.y - headY;
      const dist = pointerDist || 1;
      // Far away the koi swims toward the pointer; up close it circles it.
      const pull = koi.curiosity * (1 - dist / 300) * 2.2;
      const toward = clamp(dist / (0.6 * length), 0, 1);
      steerX += ((dx / dist) * toward - (dy / dist) * (1 - toward)) * pull;
      steerY += ((dy / dist) * toward + (dx / dist) * (1 - toward)) * pull;
      curious = true;
    } else {
      let best: { x: number; y: number; strength: number } | null = null;
      let bestDist = 460;
      for (const light of this.lights) {
        if (light.strength < 0.25) continue;
        const dist = Math.hypot(light.x - headX, light.y - headY);
        if (dist < bestDist) {
          bestDist = dist;
          best = light;
        }
      }
      if (best && bestDist > 0.35 * length) {
        const pull = 0.9 * (0.4 + koi.curiosity) * best.strength;
        steerX += ((best.x - headX) / bestDist) * pull;
        steerY += ((best.y - headY) / bestDist) * pull;
      }
    }

    for (const other of this.koi) {
      if (other === koi) continue;
      const otherX = other.nodes[0];
      const otherY = other.nodes[1];
      if (Math.abs(otherX - headX) > 2 * length || Math.abs(otherY - headY) > 2 * length) continue;
      for (let joint = 0; joint < JOINTS; joint += 3) {
        const dx = headX - other.nodes[2 * joint];
        const dy = headY - other.nodes[2 * joint + 1];
        const dist = Math.hypot(dx, dy);
        const reach = (length + other.length) * (food ? 0.12 : 0.28);
        if (dist < reach && dist > 0.001) {
          const push = (1 - dist / reach) * 2.4;
          steerX += (dx / dist) * push;
          steerY += (dy / dist) * push;
        }
      }
      if (!chasing && Math.hypot(otherX - headX, otherY - headY) < 1.6 * length) {
        steerX += 0.18 * Math.cos(other.heading);
        steerY += 0.18 * Math.sin(other.heading);
      }
    }

    pushFromBoxes(this.avoid, headX, headY, 0.4 * length, avoidPush);
    steerX += avoidPush.x * (chasing || curious ? 1.2 : 1.8);
    steerY += avoidPush.y * (chasing || curious ? 1.2 : 1.8);

    const overshoot = Math.max(-headX, headX - width, -headY, headY - height);
    if (overshoot > -(0.25 * length)) {
      const pull = 3.5 * clamp((overshoot + 0.25 * length) / (0.5 * length), 0, 1);
      const dx = width / 2 - headX;
      const dy = height / 2 - headY;
      const dist = Math.hypot(dx, dy) || 1;
      steerX += (dx / dist) * pull;
      steerY += (dy / dist) * pull;
    }

    koi.mode = fleeing ? "flee" : chasing ? "chase" : curious ? "curious" : "wander";
    const desired = Math.atan2(steerY, steerX);
    const maxTurn =
      (1 + 0.6 * koi.rush) *
      Math.min(fleeing ? 3 : chasing ? 1.9 + closeness : curious ? 1.2 : 0.7, (koi.speed / length) * 4) *
      dt;
    const turn = clamp(angleDelta(koi.heading, desired), -maxTurn, maxTurn);
    koi.heading += turn;
    koi.turn += (turn / dt - koi.turn) * Math.min(1, 3 * dt);
    if (time > koi.nextBurst && time > koi.burstUntil) {
      koi.burstUntil = time + rand(0.7, 1.6);
      koi.nextBurst = koi.burstUntil + rand(1.2, 4);
    }

    const swimming = fleeing || chasing || time < koi.burstUntil;
    koi.beat += ((swimming ? 1 : 0) - koi.beat) * Math.min(1, 3 * dt);
    if (koi.beat > 0.6 && koi.depth > 0.65 && time > koi.nextWake) {
      this.ripples.push({ x: nodes[34], y: nodes[35], born: time, strength: 0.25 + 0.2 * koi.depth });
      koi.nextWake = time + rand(0.8, 1.6) / koi.beat;
    }
    koi.rush = Math.max(0, koi.rush - 0.7 * dt);

    const cruise = 12 + 0.05 * length;
    const targetSpeed =
      (1 + 0.8 * koi.rush) *
        (fleeing
          ? 3.2 * cruise
          : chasing
            ? cruise * (1.9 + closeness)
            : swimming
              ? cruise * (curious ? 1.6 : 1.35)
              : 0.45 * cruise);
    koi.speed += (targetSpeed - koi.speed) * Math.min(1, dt * (swimming ? 1.6 + 3 * koi.rush : 0.35));
    koi.phase += dt * (0.6 + koi.beat * (2.2 + koi.speed / 11));
    koi.finPhase += 2.4 * dt;
    koi.gulp += ((chasing && closeness > 0.55 ? 1 : 0) - koi.gulp) * Math.min(1, 6 * dt);
    if (time > koi.nextDive) {
      // Now and then a koi sinks low and rests, so only half its body shows through the water.
      koi.depthTarget = Math.random() < 0.4 ? rand(0.12, 0.3) : rand(0.5, koi.depthMax);
      koi.nextDive = time + rand(8, 20);
    }
    koi.depth += ((chasing ? 1 : koi.depthTarget) - koi.depth) * Math.min(1, dt * (chasing ? 0.8 : 0.15));
    nodes[0] += Math.cos(koi.heading) * koi.speed * dt;
    nodes[1] += Math.sin(koi.heading) * koi.speed * dt;

    // Each joint follows the one ahead at a fixed distance, bending at most 0.16 rad.
    const segment = length / (JOINTS - 1);
    let back = koi.heading + Math.PI;
    for (let joint = 1; joint < JOINTS; joint++) {
      const prevX = nodes[(joint - 1) * 2];
      const prevY = nodes[(joint - 1) * 2 + 1];
      let angle = Math.atan2(nodes[2 * joint + 1] - prevY, nodes[2 * joint] - prevX);
      angle = back + clamp(angleDelta(back, angle), -0.16, 0.16);
      nodes[2 * joint] = prevX + Math.cos(angle) * segment;
      nodes[2 * joint + 1] = prevY + Math.sin(angle) * segment;
      back = angle;
    }

    const biteRadius = 0.08 * length + 6;
    const before = this.pellets.length;
    this.pellets = this.pellets.filter(
      (pellet) =>
        !pellet.landed || (pellet.x - nodes[0]) ** 2 + (pellet.y - nodes[1]) ** 2 > biteRadius * biteRadius,
    );
    if (this.pellets.length < before) {
      this.ripples.push({ x: nodes[0], y: nodes[1], born: time, strength: 0.6 });
      this.bites.push({ x: nodes[0], y: nodes[1], born: time });
      koi.nextSurface = time + rand(6, 16);
    } else if (time > koi.nextSurface) {
      this.ripples.push({ x: nodes[0], y: nodes[1], born: time, strength: 0.3 });
      koi.nextSurface = time + rand(8, 20);
    }
  }

  /** Keeps the current target unless it was eaten, drifted out of reach, or a much closer pellet landed. */
  private pickFood(koi: Koi, x: number, y: number, reach: number): Pellet | null {
    if (koi.food && !this.pellets.includes(koi.food)) koi.food = null;
    const nearest = this.nearestPellet(x, y, reach);
    if (!koi.food) return (koi.food = nearest);
    const current = Math.hypot(koi.food.x - x, koi.food.y - y);
    if (current > 1.3 * reach) koi.food = nearest;
    else if (nearest && Math.hypot(nearest.x - x, nearest.y - y) < 0.5 * current) koi.food = nearest;
    return koi.food;
  }

  private nearestPellet(x: number, y: number, reach: number): Pellet | null {
    let best: Pellet | null = null;
    let bestDist = reach * reach;
    for (const pellet of this.pellets) {
      if (!pellet.landed) continue;
      const dist = (pellet.x - x) ** 2 + (pellet.y - y) ** 2;
      if (dist < bestDist) {
        bestDist = dist;
        best = pellet;
      }
    }
    return best;
  }
}
