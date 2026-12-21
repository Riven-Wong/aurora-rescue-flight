// Aurora Rescue — world model: a snowbound fjord valley under the northern lights.
// Pure data + height field, no rendering and no DOM, so the physics, the drop
// predictor and the self-test all read the same ground truth the renderer draws.
//
// Coordinates are metres: x east, z north, y up. Heading 0 faces north (+z),
// heading increases clockwise seen from above, like a compass.

export const WORLD = {
  name: 'Aurora Rescue',
  subtitle: 'eight supply drops under the northern lights, then home on the ice',
  // The ice strip sits on the frozen lake at the north end of the fjord.
  runway: { x: 0, z: 5200, length: 980, width: 84, headingDeg: 0, elevation: 18 },
  start: { x: -140, y: 430, z: -3600, headingDeg: 4, speed: 58 },
  parSeconds: 420,
};

// Eight stranded parties wait along the fjord. Each has a flare-lit drop zone;
// the crate must land inside the ring, the closer to the flare the better.
export const BEACONS = [
  { id: 1, name: 'Kittiwake Cabin', x: 260, z: -2700, radius: 150, note: 'two skiers, stove cold' },
  { id: 2, name: 'Frozen Falls Camp', x: -720, z: -1750, radius: 150, note: 'climbers above the icefall' },
  { id: 3, name: 'Sled Dog Post', x: 540, z: -820, radius: 160, note: 'team needs food tonight' },
  { id: 4, name: 'Aurora Observatory', x: -980, z: 240, radius: 160, note: 'generator fuel, crew of three' },
  { id: 5, name: 'Ferry Ice Crossing', x: 380, z: 1250, radius: 170, note: 'stranded ferry passengers' },
  { id: 6, name: 'Pine Hollow Village', x: -560, z: 2250, radius: 170, note: 'clinic supplies, urgent' },
  { id: 7, name: 'Glacier Weather Hut', x: 880, z: 3200, radius: 180, note: 'solo observer, radio fading' },
  { id: 8, name: 'Lighthouse Point', x: -340, z: 4150, radius: 180, note: 'keeper family, lamp oil' },
];

// Deterministic hash noise so every machine builds the identical valley.
function hash2(ix, iz) {
  let h = (ix * 374761393 + iz * 668265263) | 0;
  h = (h ^ (h >> 13)) | 0;
  h = Math.imul(h, 1274126177);
  return ((h ^ (h >> 16)) >>> 0) / 4294967295;
}

function smoothNoise(x, z, scale) {
  const gx = x / scale;
  const gz = z / scale;
  const ix = Math.floor(gx);
  const iz = Math.floor(gz);
  const fx = gx - ix;
  const fz = gz - iz;
  const sx = fx * fx * (3 - 2 * fx);
  const sz = fz * fz * (3 - 2 * fz);
  const a = hash2(ix, iz);
  const b = hash2(ix + 1, iz);
  const c = hash2(ix, iz + 1);
  const d = hash2(ix + 1, iz + 1);
  return a + (b - a) * sx + (c - a) * sz + (a - b - c + d) * sx * sz;
}

// The fjord winds north; its centreline is where the ice is flat and low.
export function fjordCentreX(z) {
  return 620 * Math.sin(z / 2100) + 240 * Math.sin(z / 760 + 1.7);
}

function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function smoothstep(a, b, v) {
  const t = clamp01((v - a) / (b - a));
  return t * t * (3 - 2 * t);
}

// Height of the ground at (x, z) in metres. Mountain walls rise either side of
// the fjord; beacon clearings and the lake runway are flattened into it.
export function terrainHeight(x, z) {
  const distFjord = Math.abs(x - fjordCentreX(z));
  const wall = smoothstep(520, 2600, distFjord);
  const ridge = 1 - Math.abs(2 * smoothNoise(x, z, 1500) - 1);
  const detail = smoothNoise(x, z, 420) * 0.55 + smoothNoise(x, z, 130) * 0.45;
  let h = 14 + wall * wall * (330 + 620 * ridge * ridge) + wall * 170 * detail;
  h += smoothNoise(x + 9000, z - 4000, 2600) * 60 * wall;

  // Frozen lake around the runway: dead flat ice at strip elevation.
  const lakeDx = (x - WORLD.runway.x) / 1500;
  const lakeDz = (z - WORLD.runway.z) / 1250;
  const lake = 1 - smoothstep(0.55, 1.0, Math.sqrt(lakeDx * lakeDx + lakeDz * lakeDz));
  h = h * (1 - lake) + WORLD.runway.elevation * lake;

  // Each beacon sits in a trampled clearing so a good drop can be judged fairly.
  for (const b of BEACONS) {
    const dx = x - b.x;
    const dz = z - b.z;
    const d2 = dx * dx + dz * dz;
    if (d2 < 520 * 520) {
      const flat = 1 - smoothstep(190, 520, Math.sqrt(d2));
      const clearing = 26 + 30 * smoothNoise(b.x, b.z, 900);
      h = h * (1 - flat) + clearing * flat;
    }
  }
  return h;
}

// Surface kind for colouring: ice on the fjord floor and lake, pine forest on
// the lower slopes, bare rock mid-mountain, snowfields up high.
export function surfaceKind(x, z, h) {
  const distFjord = Math.abs(x - fjordCentreX(z));
  if (h < 40 && distFjord < 700) return 'ice';
  if (h < 300 && smoothNoise(x - 3000, z + 7000, 520) > 0.36) return 'forest';
  if (h > 560) return 'snow';
  if (h > 380) return 'rock';
  return 'snowfield';
}

// Is (x, z) on the ice strip itself (with a small shoulder)?
export function onRunway(x, z) {
  const r = WORLD.runway;
  return Math.abs(x - r.x) <= r.width / 2 + 6 && Math.abs(z - r.z) <= r.length / 2;
}

// Lateral offset from the strip centreline and distance from the threshold.
export function runwayOffset(x, z) {
  const r = WORLD.runway;
  return { lateral: x - r.x, fromThreshold: z - (r.z - r.length / 2) };
}

// Village and cabin lights scattered along the shore: deterministic points the
// renderer projects as warm windows against the blue snow.
export function villageLights() {
  const lights = [];
  let seed = 20261220;
  const rand = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  for (let i = 0; i < 260; i++) {
    const z = -3400 + rand() * 8000;
    const side = rand() < 0.5 ? -1 : 1;
    const x = fjordCentreX(z) + side * (430 + rand() * 520);
    lights.push({ x, z, warm: 0.65 + rand() * 0.35 });
  }
  for (const b of BEACONS) {
    for (let i = 0; i < 9; i++) {
      const a = rand() * Math.PI * 2;
      const d = 90 + rand() * 180;
      lights.push({ x: b.x + Math.cos(a) * d, z: b.z + Math.sin(a) * d, warm: 0.8 + rand() * 0.2 });
    }
  }
  return lights;
}

// Pine trees on the forested slopes, placed once and projected each frame.
export function pineTrees() {
  const trees = [];
  let seed = 987654321;
  const rand = () => {
    seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
    return seed / 4294967296;
  };
  for (let i = 0; i < 4200 && trees.length < 2400; i++) {
    const x = -3600 + rand() * 7200;
    const z = -4200 + rand() * 10600;
    const h = terrainHeight(x, z);
    if (surfaceKind(x, z, h) !== 'forest') continue;
    trees.push({ x, z, h, size: 16 + rand() * 17, lean: (rand() - 0.5) * 0.08 });
  }
  return trees;
}

// Score for a crate that came down `distance` metres from the flare.
export function dropScore(distance, radius) {
  if (distance <= 35) return { points: 1000, label: 'BULLSEYE — right by the flare' };
  if (distance <= 80) return { points: 700, label: 'Excellent drop' };
  if (distance <= radius) return { points: 450, label: 'Inside the ring' };
  if (distance <= radius + 90) return { points: 200, label: 'Close — they can sled to it' };
  return { points: 0, label: 'Lost in the snow' };
}

// Landing grade from alignment, lateral offset, touchdown speed and sink rate.
export function landingGrade({ headingErrorDeg, lateral, speedKt, sinkMs, fromThreshold }) {
  let score = 1000;
  score -= Math.min(320, Math.abs(headingErrorDeg) * 22);
  score -= Math.min(260, Math.abs(lateral) * 7);
  score -= Math.min(220, Math.max(0, speedKt - 62) * 6);
  score -= Math.min(260, Math.max(0, sinkMs - 1.2) * 90);
  if (fromThreshold < 60 || fromThreshold > 640) score -= 140;
  score = Math.max(0, Math.round(score));
  const grade = score >= 880 ? 'S' : score >= 720 ? 'A' : score >= 540 ? 'B' : score >= 340 ? 'C' : 'D';
  return { score, grade };
}
