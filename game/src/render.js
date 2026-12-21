// Aurora Rescue — renderer: a hand-rolled 3D projection on a 2D canvas.
// The valley is a height-field mesh sampled in a fan ahead of the aircraft,
// coloured by surface kind and fogged into the polar night. Above it: aurora
// ribbons with hanging rays, stars, a low moon. Below: pine forest, village
// windows, flare-lit drop rings and the lamp-lined ice strip. The aircraft is
// drawn as a detailed chase-view skiplane with a searchlight cone, and the HUD
// carries a compass tape, speed/altitude tapes, lit round gauges, a radar
// minimap and a next-beacon guide marker.

import { BEACONS, WORLD, terrainHeight, surfaceKind, villageLights, pineTrees } from './world.js';

export const VIEW_W = 1280;
export const VIEW_H = 720;
const FOCAL = 640;

const lights = villageLights();
const trees = pineTrees();
const stars = [];
{
  let seed = 424242;
  const rand = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  for (let i = 0; i < 340; i++) {
    stars.push({ az: rand() * Math.PI * 2, el: 0.04 + rand() * 1.25, r: 0.6 + rand() * 1.5, tw: rand() * 6.28 });
  }
}

const SURFACE = {
  ice: [150, 196, 218],
  forest: [18, 66, 62],
  rock: [92, 98, 122],
  snow: [226, 238, 252],
  snowfield: [164, 188, 220],
};

function clamp(v, a, b) {
  return v < a ? a : v > b ? b : v;
}

function mix(c, fog, t) {
  return `rgb(${Math.round(c[0] + (fog[0] - c[0]) * t)},${Math.round(c[1] + (fog[1] - c[1]) * t)},${Math.round(c[2] + (fog[2] - c[2]) * t)})`;
}

// Camera basis from heading and a damped share of the aircraft's pitch, so the
// horizon moves with the pilot but never whips around.
export function makeCamera(g) {
  const lookPitch = g.pitch * 0.52 - 0.055;
  const sh = Math.sin(g.heading);
  const ch = Math.cos(g.heading);
  const fwd = [sh * Math.cos(lookPitch), Math.sin(lookPitch), ch * Math.cos(lookPitch)];
  const right = [ch, 0, -sh];
  const up = [
    fwd[1] * right[2] - fwd[2] * right[1],
    fwd[2] * right[0] - fwd[0] * right[2],
    fwd[0] * right[1] - fwd[1] * right[0],
  ];
  const back = g.camera === 'cockpit' ? -2 : 44;
  const lift = g.camera === 'cockpit' ? 2.2 : 14.5;
  return {
    pos: [g.x - sh * back, g.y + lift, g.z - ch * back],
    fwd,
    right,
    up,
    heading: g.heading,
  };
}

// Project a world point; returns [screenX, screenY, depth] or null behind us.
export function project(cam, x, y, z) {
  const dx = x - cam.pos[0];
  const dy = y - cam.pos[1];
  const dz = z - cam.pos[2];
  const depth = dx * cam.fwd[0] + dy * cam.fwd[1] + dz * cam.fwd[2];
  if (depth < 6) return null;
  const rx = dx * cam.right[0] + dy * cam.right[1] + dz * cam.right[2];
  const ry = dx * cam.up[0] + dy * cam.up[1] + dz * cam.up[2];
  return [VIEW_W / 2 + (rx / depth) * FOCAL, VIEW_H / 2 - (ry / depth) * FOCAL, depth];
}

function drawSky(ctx, g, cam) {
  const grad = ctx.createLinearGradient(0, 0, 0, VIEW_H * 0.72);
  grad.addColorStop(0, '#040818');
  grad.addColorStop(0.45, '#0a1836');
  grad.addColorStop(0.78, '#17365c');
  grad.addColorStop(1, '#2a5a7c');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, VIEW_W, VIEW_H);

  // Stars ride the heading so turning sweeps the sky past the canopy.
  const horizonY = VIEW_H / 2 + Math.tan(-(g.pitch * 0.52 - 0.055)) * FOCAL;
  for (const s of stars) {
    let rel = s.az - g.heading;
    while (rel > Math.PI) rel -= Math.PI * 2;
    while (rel < -Math.PI) rel += Math.PI * 2;
    if (Math.abs(rel) > 1.15) continue;
    const sx = VIEW_W / 2 + Math.tan(rel) * FOCAL;
    const sy = horizonY - Math.tan(s.el) * FOCAL * 0.62;
    if (sy < -4 || sy > VIEW_H) continue;
    const tw = 0.55 + 0.45 * Math.sin(g.time * 2.2 + s.tw);
    ctx.fillStyle = `rgba(230,240,255,${0.75 * tw})`;
    ctx.beginPath();
    ctx.arc(sx, sy, s.r, 0, Math.PI * 2);
    ctx.fill();
  }

  // Low moon to the north-east with a halo on the snow haze.
  let moonRel = 1.02 - g.heading;
  while (moonRel > Math.PI) moonRel -= Math.PI * 2;
  while (moonRel < -Math.PI) moonRel += Math.PI * 2;
  if (Math.abs(moonRel) < 1.2) {
    const mx = VIEW_W / 2 + Math.tan(moonRel) * FOCAL;
    const my = horizonY - 205;
    const halo = ctx.createRadialGradient(mx, my, 8, mx, my, 120);
    halo.addColorStop(0, 'rgba(220,235,255,0.5)');
    halo.addColorStop(1, 'rgba(220,235,255,0)');
    ctx.fillStyle = halo;
    ctx.fillRect(mx - 130, my - 130, 260, 260);
    ctx.fillStyle = '#eef4ff';
    ctx.beginPath();
    ctx.arc(mx, my, 27, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = 'rgba(180,198,226,0.55)';
    for (const [cx, cy, r] of [[-8, -4, 6], [9, 7, 4.5], [3, -12, 3.5]]) {
      ctx.beginPath();
      ctx.arc(mx + cx, my + cy, r, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  drawAurora(ctx, g, horizonY);
}

// Three aurora curtains: a glowing lower edge, translucent body above it and
// vertical rays hanging from the fold, all slowly breathing with time.
function drawAurora(ctx, g, horizonY) {
  const bands = [
    { base: 150, amp: 34, hue: '64,255,170', alpha: 0.3, speed: 0.16, phase: 0 },
    { base: 228, amp: 44, hue: '52,220,205', alpha: 0.2, speed: 0.11, phase: 2.1 },
    { base: 310, amp: 52, hue: '150,110,255', alpha: 0.12, speed: 0.07, phase: 4.4 },
  ];
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  for (const band of bands) {
    const edge = [];
    for (let sx = -40; sx <= VIEW_W + 40; sx += 32) {
      const u = (sx / VIEW_W) * Math.PI * 2;
      const y =
        horizonY - band.base -
        Math.sin(u * 1.6 + band.phase + g.heading * 1.4 + g.time * band.speed) * band.amp -
        Math.sin(u * 3.7 - g.time * band.speed * 1.7 + band.phase) * band.amp * 0.32;
      edge.push([sx, y]);
    }
    // Curtain body fading upward.
    const grad = ctx.createLinearGradient(0, horizonY - band.base - 240, 0, horizonY - band.base + 30);
    grad.addColorStop(0, `rgba(${band.hue},0)`);
    grad.addColorStop(0.75, `rgba(${band.hue},${band.alpha * 0.75})`);
    grad.addColorStop(1, `rgba(${band.hue},${band.alpha * 1.25})`);
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.moveTo(edge[0][0], edge[0][1]);
    for (const [x, y] of edge) ctx.lineTo(x, y);
    for (let i = edge.length - 1; i >= 0; i--) ctx.lineTo(edge[i][0], edge[i][1] - 210);
    ctx.closePath();
    ctx.fill();
    // Hanging rays.
    ctx.strokeStyle = `rgba(${band.hue},${band.alpha * 0.32})`;
    ctx.lineWidth = 9;
    for (let i = 0; i < edge.length; i += 2) {
      const [x, y] = edge[i];
      const len = 70 + 60 * Math.sin(i * 1.7 + g.time * 0.5 + band.phase);
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x + 7, y - len);
      ctx.stroke();
    }
    // Bright lower rim.
    ctx.strokeStyle = `rgba(${band.hue},${Math.min(0.6, band.alpha * 1.6)})`;
    ctx.lineWidth = 5;
    ctx.beginPath();
    edge.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
    ctx.stroke();
  }
  ctx.restore();
}

// The height-field mesh: rows of samples fanning ahead, drawn far to near.
function drawTerrain(ctx, g, cam) {
  const rows = [24, 42, 66, 98, 140, 195, 265, 355, 470, 615, 800, 1030, 1320, 1700, 2200, 2900, 3900, 5400, 7600];
  const cols = 41;
  const sh = Math.sin(g.heading);
  const ch = Math.cos(g.heading);
  const grid = rows.map((d) => {
    const pts = [];
    for (let c = 0; c < cols; c++) {
      const lat = ((c / (cols - 1)) * 2 - 1) * (d * 1.28 + 60);
      const x = g.x + sh * d + ch * lat;
      const z = g.z + ch * d - sh * lat;
      const h = terrainHeight(x, z);
      pts.push({ x, z, h, p: project(cam, x, h, z) });
    }
    return pts;
  });
  const fog = [16, 34, 62];
  for (let r = rows.length - 2; r >= 0; r--) {
    for (let c = 0; c < cols - 1; c++) {
      const a = grid[r][c];
      const b = grid[r][c + 1];
      const d = grid[r + 1][c + 1];
      const e = grid[r + 1][c];
      if (!a.p || !b.p || !d.p || !e.p) continue;
      const cx = (a.x + d.x) / 2;
      const cz = (a.z + d.z) / 2;
      const chgt = (a.h + b.h + d.h + e.h) / 4;
      const kind = surfaceKind(cx, cz, chgt);
      let col = SURFACE[kind];
      // Blend surface colours by height so forest fades into snowfield and
      // rock into snow instead of switching in hard bands.
      const blendTo = (target, t) => {
        col = [col[0] + (target[0] - col[0]) * t, col[1] + (target[1] - col[1]) * t, col[2] + (target[2] - col[2]) * t];
      };
      if (kind === 'forest') blendTo(SURFACE.snowfield, clamp((chgt - 110) / 240, 0, 0.75));
      if (kind === 'snowfield') blendTo(SURFACE.snow, clamp((chgt - 240) / 320, 0, 0.8));
      if (kind === 'rock') blendTo(SURFACE.snow, clamp((chgt - 430) / 260, 0, 0.75));
      if (kind === 'ice') blendTo(SURFACE.snowfield, clamp((chgt - 24) / 60, 0, 0.5));
      // Slope shading: faces tilted toward the moon catch more light.
      const slope = clamp(((e.h + d.h) / 2 - (a.h + b.h) / 2) / Math.max(30, rows[r + 1] - rows[r]), -1, 1);
      const grain = 0.97 + 0.05 * Math.abs(Math.sin(cx * 0.011 + cz * 0.017));
      const shade = (0.88 + slope * 0.13 + clamp(chgt / 1800, 0, 0.14)) * grain;
      col = [col[0] * shade, col[1] * shade, col[2] * shade];
      const fogT = clamp((rows[r] - 500) / 5200, 0, 0.82);
      ctx.fillStyle = mix(col, fog, fogT);
      ctx.beginPath();
      ctx.moveTo(a.p[0], a.p[1]);
      ctx.lineTo(b.p[0], b.p[1]);
      ctx.lineTo(d.p[0], d.p[1]);
      ctx.lineTo(e.p[0], e.p[1]);
      ctx.closePath();
      ctx.fill();
    }
  }
}

function groundCircle(ctx, cam, x, z, radius, stroke, width, dash) {
  ctx.save();
  ctx.strokeStyle = stroke;
  ctx.lineWidth = width;
  if (dash) ctx.setLineDash(dash);
  ctx.beginPath();
  let started = false;
  for (let i = 0; i <= 44; i++) {
    const a = (i / 44) * Math.PI * 2;
    const px = x + Math.cos(a) * radius;
    const pz = z + Math.sin(a) * radius;
    const p = project(cam, px, terrainHeight(px, pz) + 1.2, pz);
    if (!p) {
      started = false;
      continue;
    }
    if (!started) {
      ctx.moveTo(p[0], p[1]);
      started = true;
    } else ctx.lineTo(p[0], p[1]);
  }
  ctx.stroke();
  ctx.restore();
}

// The lamp-lined ice strip: dark ploughed surface, centreline, threshold bars
// and amber edge lamps the pilot can pick out from miles away.
function drawRunway(ctx, g, cam) {
  const r = WORLD.runway;
  const corners = [
    [r.x - r.width / 2, r.z - r.length / 2],
    [r.x + r.width / 2, r.z - r.length / 2],
    [r.x + r.width / 2, r.z + r.length / 2],
    [r.x - r.width / 2, r.z + r.length / 2],
  ].map(([x, z]) => project(cam, x, r.elevation + 0.6, z));
  if (corners.some((p) => !p)) return;
  ctx.fillStyle = '#1f425c';
  ctx.beginPath();
  corners.forEach((p, i) => (i === 0 ? ctx.moveTo(p[0], p[1]) : ctx.lineTo(p[0], p[1])));
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = 'rgba(255,196,96,0.85)';
  ctx.lineWidth = 2;
  ctx.stroke();
  // Centreline dashes and threshold piano keys.
  ctx.fillStyle = 'rgba(240,248,255,0.9)';
  for (let d = 40; d < r.length - 30; d += 78) {
    const z0 = r.z - r.length / 2 + d;
    const quad = [
      [r.x - 1.4, z0],
      [r.x + 1.4, z0],
      [r.x + 1.4, z0 + 34],
      [r.x - 1.4, z0 + 34],
    ].map(([x, z]) => project(cam, x, r.elevation + 0.9, z));
    if (quad.some((p) => !p)) continue;
    ctx.beginPath();
    quad.forEach((p, i) => (i === 0 ? ctx.moveTo(p[0], p[1]) : ctx.lineTo(p[0], p[1])));
    ctx.closePath();
    ctx.fill();
  }
  for (let i = -2; i <= 2; i++) {
    const x = r.x + i * 11;
    const quad = [
      [x - 2.4, r.z - r.length / 2 + 14],
      [x + 2.4, r.z - r.length / 2 + 14],
      [x + 2.4, r.z - r.length / 2 + 58],
      [x - 2.4, r.z - r.length / 2 + 58],
    ].map(([qx, qz]) => project(cam, qx, r.elevation + 0.9, qz));
    if (quad.some((p) => !p)) continue;
    ctx.beginPath();
    quad.forEach((p, i) => (i === 0 ? ctx.moveTo(p[0], p[1]) : ctx.lineTo(p[0], p[1])));
    ctx.closePath();
    ctx.fill();
  }
  // Edge lamps, green threshold, red far end.
  for (let d = 0; d <= r.length; d += 82) {
    for (const side of [-1, 1]) {
      const p = project(cam, r.x + side * (r.width / 2 + 5), r.elevation + 2.2, r.z - r.length / 2 + d);
      if (!p) continue;
      const s = clamp(1600 / p[2], 1.6, 6.5);
      ctx.fillStyle = d === 0 ? '#5cff8a' : d >= r.length - 1 ? '#ff5c5c' : '#ffc460';
      ctx.beginPath();
      ctx.arc(p[0], p[1], s, 0, Math.PI * 2);
      ctx.fill();
    }
  }
}

// One rescue beacon: flare ring, light pillar, tents and a smoke of sparks.
function drawBeacon(ctx, g, cam, beacon, isNext, done) {
  const groundY = terrainHeight(beacon.x, beacon.z);
  const centre = project(cam, beacon.x, groundY + 2, beacon.z);
  if (!centre || centre[2] > 9000) return;
  const pulse = 0.72 + 0.28 * Math.sin(g.time * 3.4 + beacon.id);
  if (done) {
    groundCircle(ctx, cam, beacon.x, beacon.z, beacon.radius, 'rgba(92,255,170,0.5)', 3);
    return;
  }
  const ringColour = isNext ? `rgba(255,150,48,${0.95 * pulse})` : 'rgba(255,170,90,0.4)';
  groundCircle(ctx, cam, beacon.x, beacon.z, beacon.radius, ringColour, isNext ? 5 : 3);
  groundCircle(ctx, cam, beacon.x, beacon.z, 35, `rgba(255,220,120,${0.9 * pulse})`, 3);
  // Light pillar so the party can be found across the valley.
  const top = project(cam, beacon.x, groundY + 230, beacon.z);
  if (top && isNext) {
    const wBase = clamp(26000 / centre[2], 4, 46);
    const grad = ctx.createLinearGradient(0, top[1], 0, centre[1]);
    grad.addColorStop(0, 'rgba(255,160,60,0)');
    grad.addColorStop(1, 'rgba(255,160,60,0.34)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.moveTo(centre[0] - wBase, centre[1]);
    ctx.lineTo(centre[0] + wBase, centre[1]);
    ctx.lineTo(top[0] + wBase * 0.32, top[1]);
    ctx.lineTo(top[0] - wBase * 0.32, top[1]);
    ctx.closePath();
    ctx.fill();
  }
  // Flare glow and tents huddled by the ring.
  const glowR = clamp(15000 / centre[2], 5, 60);
  const glow = ctx.createRadialGradient(centre[0], centre[1], 1, centre[0], centre[1], glowR);
  glow.addColorStop(0, `rgba(255,190,90,${0.85 * pulse})`);
  glow.addColorStop(1, 'rgba(255,120,40,0)');
  ctx.fillStyle = glow;
  ctx.fillRect(centre[0] - glowR, centre[1] - glowR, glowR * 2, glowR * 2);
  for (let i = 0; i < 3; i++) {
    const a = beacon.id * 1.3 + i * 2.2;
    const tx = beacon.x + Math.cos(a) * 62;
    const tz = beacon.z + Math.sin(a) * 62;
    const p = project(cam, tx, terrainHeight(tx, tz), tz);
    if (!p) continue;
    const s = clamp(5200 / p[2], 1.5, 26);
    ctx.fillStyle = '#20344e';
    ctx.beginPath();
    ctx.moveTo(p[0] - s, p[1]);
    ctx.lineTo(p[0], p[1] - s * 0.72);
    ctx.lineTo(p[0] + s, p[1]);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = 'rgba(255,196,96,0.95)';
    ctx.fillRect(p[0] - s * 0.14, p[1] - s * 0.34, s * 0.28, s * 0.3);
  }
}

function drawTreesAndLights(ctx, g, cam) {
  for (const t of trees) {
    const dx = t.x - g.x;
    const dz = t.z - g.z;
    const d2 = dx * dx + dz * dz;
    if (d2 > 1500 * 1500 || d2 < 900) continue;
    const p = project(cam, t.x, t.h, t.z);
    if (!p || p[0] < -30 || p[0] > VIEW_W + 30 || p[1] < 0 || p[1] > VIEW_H + 20) continue;
    const s = (t.size / p[2]) * FOCAL;
    if (s < 2.2) continue;
    ctx.fillStyle = '#0e2c2c';
    for (let tier = 0; tier < 3; tier++) {
      const w = s * (0.34 - tier * 0.085);
      const yBase = p[1] - s * tier * 0.3;
      ctx.beginPath();
      ctx.moveTo(p[0] - w, yBase);
      ctx.lineTo(p[0] + t.lean * s, yBase - s * 0.52);
      ctx.lineTo(p[0] + w, yBase);
      ctx.closePath();
      ctx.fill();
    }
    ctx.fillStyle = 'rgba(220,236,250,0.75)';
    ctx.beginPath();
    ctx.arc(p[0] + t.lean * s, p[1] - s * 1.08, Math.max(1, s * 0.05), 0, Math.PI * 2);
    ctx.fill();
  }
  for (const l of lights) {
    const dx = l.x - g.x;
    const dz = l.z - g.z;
    if (dx * dx + dz * dz > 5200 * 5200) continue;
    const p = project(cam, l.x, terrainHeight(l.x, l.z) + 4, l.z);
    if (!p || p[0] < 0 || p[0] > VIEW_W || p[1] < 0 || p[1] > VIEW_H) continue;
    const s = clamp(2600 / p[2], 1, 4.2);
    ctx.fillStyle = `rgba(255,${Math.round(178 * l.warm)},92,0.9)`;
    ctx.beginPath();
    ctx.arc(p[0], p[1], s, 0, Math.PI * 2);
    ctx.fill();
  }
}

// Falling supply crates under orange canopies, plus landed ones by the flare.
function drawCrates(ctx, g, cam) {
  for (const c of g.cratesFalling) {
    const p = project(cam, c.x, c.y, c.z);
    if (!p) continue;
    const s = clamp(4200 / p[2], 3, 54);
    ctx.strokeStyle = 'rgba(240,245,255,0.85)';
    ctx.lineWidth = Math.max(1, s * 0.045);
    for (const side of [-1, 0, 1]) {
      ctx.beginPath();
      ctx.moveTo(p[0] + side * s * 0.72, p[1] - s * 0.78);
      ctx.lineTo(p[0], p[1] + s * 0.12);
      ctx.stroke();
    }
    ctx.fillStyle = '#ff7a2e';
    ctx.beginPath();
    ctx.arc(p[0], p[1] - s * 0.72, s * 0.78, Math.PI, 0);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = '#fff3e2';
    ctx.beginPath();
    ctx.arc(p[0], p[1] - s * 0.72, s * 0.4, Math.PI, 0);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = '#8a5a2b';
    ctx.fillRect(p[0] - s * 0.3, p[1] + s * 0.1, s * 0.6, s * 0.52);
    ctx.strokeStyle = '#5e3c1a';
    ctx.strokeRect(p[0] - s * 0.3, p[1] + s * 0.1, s * 0.6, s * 0.52);
  }
  for (const c of g.cratesLanded) {
    const p = project(cam, c.x, terrainHeight(c.x, c.z) + 2, c.z);
    if (!p) continue;
    const s = clamp(3600 / p[2], 2, 30);
    ctx.fillStyle = '#ff8c3a';
    ctx.fillRect(p[0] - s * 0.5, p[1] - s * 0.16, s, s * 0.2);
    ctx.fillStyle = '#8a5a2b';
    ctx.fillRect(p[0] - s * 0.3, p[1] - s * 0.55, s * 0.6, s * 0.42);
  }
}

// Particles: score bursts, snow spray on touchdown, flare sparks.
function drawParticles(ctx, g, cam) {
  for (const pt of g.particles) {
    const p = project(cam, pt.x, pt.y, pt.z);
    if (!p) continue;
    const s = clamp((pt.size * FOCAL) / p[2], 1, 9);
    ctx.fillStyle = pt.colour;
    ctx.globalAlpha = clamp(pt.life / pt.maxLife, 0, 1);
    ctx.beginPath();
    ctx.arc(p[0], p[1], s, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
}

// The skiplane from chase view: long wing, lit cabin, orange rescue livery,
// spinning prop disc, skis, nav lights and a strobe.
function drawAircraft(ctx, g) {
  const cx = VIEW_W / 2;
  const cy = 478 - g.pitch * 130;
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(-g.bank * 0.88);
  ctx.scale(1.1, 0.87);
  const bob = Math.sin(g.time * 7) * (g.stall ? 3.2 : 0.8);
  ctx.translate(0, bob);

  // Wing with dihedral, aileron lines and tip tanks.
  const wing = (side) => {
    ctx.beginPath();
    ctx.moveTo(side * 26, -16);
    ctx.lineTo(side * 218, -44);
    ctx.lineTo(side * 232, -30);
    ctx.lineTo(side * 34, 16);
    ctx.closePath();
    const grad = ctx.createLinearGradient(0, -48, 0, 18);
    grad.addColorStop(0, '#f4f8fc');
    grad.addColorStop(0.55, '#c9d8e8');
    grad.addColorStop(1, '#8fa9c4');
    ctx.fillStyle = grad;
    ctx.fill();
    ctx.strokeStyle = 'rgba(30,50,80,0.55)';
    ctx.lineWidth = 1.6;
    ctx.stroke();
    // Orange rescue band near each tip.
    ctx.fillStyle = '#ff7a2e';
    ctx.beginPath();
    ctx.moveTo(side * 168, -38);
    ctx.lineTo(side * 196, -41);
    ctx.lineTo(side * 202, -27);
    ctx.lineTo(side * 172, -22);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = 'rgba(30,50,80,0.4)';
    ctx.beginPath();
    ctx.moveTo(side * 70, -24);
    ctx.lineTo(side * 78, 4);
    ctx.moveTo(side * 128, -31);
    ctx.lineTo(side * 134, -6);
    ctx.stroke();
  };
  wing(-1);
  wing(1);

  // Tailplane and fin with the rescue registration.
  ctx.fillStyle = '#dbe7f4';
  for (const side of [-1, 1]) {
    ctx.beginPath();
    ctx.moveTo(side * 12, 58);
    ctx.lineTo(side * 86, 44);
    ctx.lineTo(side * 92, 56);
    ctx.lineTo(side * 16, 78);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = 'rgba(30,50,80,0.5)';
    ctx.stroke();
  }
  ctx.beginPath();
  ctx.moveTo(-7, 84);
  ctx.lineTo(-4, 8);
  ctx.quadraticCurveTo(0, -6, 7, 4);
  ctx.lineTo(11, 84);
  ctx.closePath();
  ctx.fillStyle = '#ff7a2e';
  ctx.fill();
  ctx.fillStyle = '#17365c';
  ctx.font = 'bold 15px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.save();
  ctx.translate(2, 52);
  ctx.rotate(Math.PI / 2);
  ctx.fillText('AR-8', 0, 5);
  ctx.restore();

  // Fuselage tapering away to the prop, lit cabin windows along the spine.
  const body = ctx.createLinearGradient(-40, 0, 40, 0);
  body.addColorStop(0, '#9db8d2');
  body.addColorStop(0.5, '#f7fbff');
  body.addColorStop(1, '#8aa6c2');
  ctx.fillStyle = body;
  ctx.beginPath();
  ctx.moveTo(-30, 88);
  ctx.quadraticCurveTo(-40, 10, -24, -52);
  ctx.quadraticCurveTo(-12, -96, 0, -104);
  ctx.quadraticCurveTo(12, -96, 24, -52);
  ctx.quadraticCurveTo(40, 10, 30, 88);
  ctx.quadraticCurveTo(0, 102, -30, 88);
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = 'rgba(30,50,80,0.5)';
  ctx.stroke();
  // Teal cheatline and cabin glass.
  ctx.fillStyle = '#14707e';
  ctx.beginPath();
  ctx.moveTo(-27, 30);
  ctx.quadraticCurveTo(0, 18, 27, 30);
  ctx.lineTo(25, 48);
  ctx.quadraticCurveTo(0, 38, -25, 48);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = '#ffd98a';
  for (let i = 0; i < 4; i++) {
    const wy = -38 + i * 17;
    const ww = 11 - i * 0.8;
    ctx.fillRect(-ww - 7, wy, ww, 9);
    ctx.fillRect(7, wy, ww, 9);
  }
  ctx.fillStyle = '#bfe9ff';
  ctx.beginPath();
  ctx.moveTo(-15, -74);
  ctx.quadraticCurveTo(0, -88, 15, -74);
  ctx.lineTo(13, -58);
  ctx.quadraticCurveTo(0, -66, -13, -58);
  ctx.closePath();
  ctx.fill();

  // Prop disc and blades at the nose.
  ctx.save();
  ctx.translate(0, -104);
  ctx.fillStyle = 'rgba(200,225,250,0.16)';
  ctx.beginPath();
  ctx.ellipse(0, 0, 58, 13, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.rotate(g.time * 34);
  ctx.fillStyle = 'rgba(24,36,56,0.75)';
  ctx.fillRect(-56, -2.4, 112, 4.8);
  ctx.restore();
  ctx.fillStyle = '#ff7a2e';
  ctx.beginPath();
  ctx.arc(0, -104, 6, 0, Math.PI * 2);
  ctx.fill();

  // Skis on struts, ready for the ice.
  ctx.strokeStyle = '#33506e';
  ctx.lineWidth = 4;
  for (const side of [-1, 1]) {
    ctx.beginPath();
    ctx.moveTo(side * 18, 34);
    ctx.lineTo(side * 34, 96);
    ctx.moveTo(side * 10, 66);
    ctx.lineTo(side * 34, 96);
    ctx.stroke();
    ctx.fillStyle = '#e8562a';
    ctx.beginPath();
    ctx.moveTo(side * 34 - 7, 118);
    ctx.lineTo(side * 34 - 6, 88);
    ctx.quadraticCurveTo(side * 34, 80, side * 34 + 6, 88);
    ctx.lineTo(side * 34 + 7, 118);
    ctx.closePath();
    ctx.fill();
  }

  // Nav lights and tail strobe.
  ctx.fillStyle = '#ff4040';
  ctx.beginPath();
  ctx.arc(-230, -36, 5, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#3dff7a';
  ctx.beginPath();
  ctx.arc(230, -36, 5, 0, Math.PI * 2);
  ctx.fill();
  if (g.time % 1.1 < 0.07) {
    ctx.fillStyle = 'rgba(255,255,255,0.95)';
    ctx.beginPath();
    ctx.arc(0, 92, 7, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

// Searchlight cone from the belly to a bright pool on the snow ahead.
function drawSearchlight(ctx, g, cam) {
  if (g.camera !== 'chase') return;
  const sh = Math.sin(g.heading);
  const ch = Math.cos(g.heading);
  const ahead = 430;
  const tx = g.x + sh * ahead;
  const tz = g.z + ch * ahead;
  const ty = terrainHeight(tx, tz);
  const pool = project(cam, tx, ty + 1, tz);
  if (!pool) return;
  const originX = VIEW_W / 2;
  const originY = 478 - g.pitch * 130 + 40;
  const grad = ctx.createLinearGradient(originX, originY, pool[0], pool[1]);
  grad.addColorStop(0, 'rgba(255,240,190,0.30)');
  grad.addColorStop(1, 'rgba(255,240,190,0.05)');
  ctx.fillStyle = grad;
  const w = clamp(36000 / pool[2], 18, 120);
  ctx.beginPath();
  ctx.moveTo(originX - 12, originY);
  ctx.lineTo(originX + 12, originY);
  ctx.lineTo(pool[0] + w, pool[1]);
  ctx.lineTo(pool[0] - w, pool[1]);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = 'rgba(255,242,196,0.20)';
  ctx.beginPath();
  ctx.ellipse(pool[0], pool[1], w, w * 0.3, 0, 0, Math.PI * 2);
  ctx.fill();
}

// Cockpit view: glareshield, lit panel and the cowl ahead.
function drawCockpit(ctx, g) {
  ctx.fillStyle = '#101c2c';
  ctx.beginPath();
  ctx.moveTo(0, VIEW_H);
  ctx.lineTo(0, 560);
  ctx.quadraticCurveTo(VIEW_W / 2, 492, VIEW_W, 560);
  ctx.lineTo(VIEW_W, VIEW_H);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = '#ff7a2e';
  ctx.beginPath();
  ctx.ellipse(VIEW_W / 2, 548, 120, 30, 0, Math.PI, 0);
  ctx.fill();
  ctx.strokeStyle = '#0a1420';
  ctx.lineWidth = 16;
  ctx.beginPath();
  ctx.moveTo(120, VIEW_H);
  ctx.lineTo(310, 470);
  ctx.moveTo(VIEW_W - 120, VIEW_H);
  ctx.lineTo(VIEW_W - 310, 470);
  ctx.stroke();
  drawGaugeCluster(ctx, g, VIEW_W / 2 - 210, 640, 1.05);
}

function roundGauge(ctx, x, y, r, label, valueText, frac, colour) {
  ctx.fillStyle = '#0b1626';
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = 'rgba(255,196,96,0.75)';
  ctx.lineWidth = 2;
  ctx.stroke();
  for (let i = 0; i <= 10; i++) {
    const a = Math.PI * 0.75 + (i / 10) * Math.PI * 1.5;
    ctx.strokeStyle = 'rgba(220,238,255,0.7)';
    ctx.lineWidth = i % 5 === 0 ? 2.4 : 1.2;
    ctx.beginPath();
    ctx.moveTo(x + Math.cos(a) * (r - 7), y + Math.sin(a) * (r - 7));
    ctx.lineTo(x + Math.cos(a) * (r - 2), y + Math.sin(a) * (r - 2));
    ctx.stroke();
  }
  const a = Math.PI * 0.75 + clamp(frac, 0, 1) * Math.PI * 1.5;
  ctx.strokeStyle = colour;
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(x + Math.cos(a) * (r - 9), y + Math.sin(a) * (r - 9));
  ctx.stroke();
  ctx.fillStyle = '#ffd98a';
  ctx.beginPath();
  ctx.arc(x, y, 3.4, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = 'rgba(220,238,255,0.85)';
  ctx.font = 'bold 10px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText(label, x, y + r * 0.52);
  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold 13px ui-monospace, monospace';
  ctx.fillText(valueText, x, y + r * 0.52 + 14);
}

// Lit instrument cluster: attitude ball, airspeed and altimeter.
function drawGaugeCluster(ctx, g, x, y, scale) {
  const r = 46 * scale;
  // Attitude indicator with sky/ground split following bank and pitch.
  ctx.save();
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.clip();
  ctx.translate(x, y);
  ctx.rotate(-g.bank);
  ctx.translate(0, g.pitch * 90 * scale);
  ctx.fillStyle = '#2a6ea8';
  ctx.fillRect(-r * 1.6, -r * 1.6, r * 3.2, r * 1.6);
  ctx.fillStyle = '#7a5a38';
  ctx.fillRect(-r * 1.6, 0, r * 3.2, r * 1.6);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(-r * 1.6, -1.2, r * 3.2, 2.4);
  ctx.restore();
  ctx.strokeStyle = 'rgba(255,196,96,0.85)';
  ctx.lineWidth = 2.4;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.stroke();
  ctx.strokeStyle = '#ffd98a';
  ctx.lineWidth = 3.4;
  ctx.beginPath();
  ctx.moveTo(x - 24 * scale, y);
  ctx.lineTo(x - 8 * scale, y);
  ctx.lineTo(x, y + 7 * scale);
  ctx.lineTo(x + 8 * scale, y);
  ctx.lineTo(x + 24 * scale, y);
  ctx.stroke();
  ctx.fillStyle = 'rgba(220,238,255,0.9)';
  ctx.font = 'bold 10px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('ATTITUDE', x, y + r + 13);

  const kt = g.speed * 1.944;
  const ft = Math.max(0, (g.y - terrainHeight(g.x, g.z)) * 3.281);
  roundGauge(ctx, x + 112 * scale, y, r, 'AIRSPEED KT', String(Math.round(kt)), kt / 180, '#5ce1ff');
  roundGauge(ctx, x + 224 * scale, y, r, 'ALT AGL FT', String(Math.round(ft)), (ft % 1000) / 1000, '#ffd98a');
}

function panel(ctx, x, y, w, h) {
  ctx.fillStyle = 'rgba(6,16,32,0.62)';
  ctx.strokeStyle = 'rgba(120,200,255,0.35)';
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, 10);
  ctx.fill();
  ctx.stroke();
}

// Full HUD: compass tape, speed/altitude tapes, mission panel, guide marker,
// radar minimap, warnings and the drop prompt.
function drawHud(ctx, g, cam) {
  const kt = g.speed * 1.944;
  const aglFt = Math.max(0, (g.y - terrainHeight(g.x, g.z)) * 3.281);
  const hdgDeg = ((g.heading * 180) / Math.PI % 360 + 360) % 360;

  // Compass tape across the top.
  panel(ctx, VIEW_W / 2 - 230, 12, 460, 46);
  ctx.save();
  ctx.beginPath();
  ctx.rect(VIEW_W / 2 - 224, 14, 448, 42);
  ctx.clip();
  ctx.textAlign = 'center';
  for (let d = -70; d <= 70; d += 5) {
    const deg = ((Math.round(hdgDeg / 5) * 5 + d) % 360 + 360) % 360;
    const x = VIEW_W / 2 + (deg - hdgDeg > 180 ? deg - hdgDeg - 360 : deg - hdgDeg < -180 ? deg - hdgDeg + 360 : deg - hdgDeg) * 3.1;
    const cardinal = { 0: 'N', 45: 'NE', 90: 'E', 135: 'SE', 180: 'S', 225: 'SW', 270: 'W', 315: 'NW' }[deg];
    ctx.strokeStyle = 'rgba(220,238,255,0.8)';
    ctx.lineWidth = deg % 15 === 0 ? 2 : 1;
    ctx.beginPath();
    ctx.moveTo(x, 44);
    ctx.lineTo(x, deg % 15 === 0 ? 32 : 38);
    ctx.stroke();
    if (cardinal) {
      ctx.fillStyle = deg === 0 ? '#ffd98a' : '#eaf4ff';
      ctx.font = 'bold 16px system-ui, sans-serif';
      ctx.fillText(cardinal, x, 30);
    } else if (deg % 30 === 0) {
      ctx.fillStyle = 'rgba(200,224,250,0.85)';
      ctx.font = 'bold 12px ui-monospace, monospace';
      ctx.fillText(String(deg / 10).padStart(2, '0'), x, 30);
    }
  }
  ctx.restore();
  ctx.fillStyle = '#ffd98a';
  ctx.beginPath();
  ctx.moveTo(VIEW_W / 2 - 8, 58);
  ctx.lineTo(VIEW_W / 2 + 8, 58);
  ctx.lineTo(VIEW_W / 2, 68);
  ctx.closePath();
  ctx.fill();
  ctx.font = 'bold 17px ui-monospace, monospace';
  ctx.textAlign = 'center';
  ctx.fillText(`HDG ${String(Math.round(hdgDeg)).padStart(3, '0')}°`, VIEW_W / 2, 88);

  // Speed tape left, altitude tape right, big digital readouts under each.
  const tape = (x, value, step, label, unit, colour) => {
    panel(ctx, x, 190, 86, 300);
    ctx.save();
    ctx.beginPath();
    ctx.rect(x + 3, 194, 80, 250);
    ctx.clip();
    ctx.textAlign = 'center';
    const base = Math.round(value / step) * step;
    for (let v = base - step * 6; v <= base + step * 6; v += step) {
      if (v < 0 || Math.abs(v - value) < step * 0.62) continue;
      const y = 319 - ((v - value) / step) * 34;
      ctx.strokeStyle = 'rgba(220,238,255,0.75)';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(x + 12, y);
      ctx.lineTo(x + 28, y);
      ctx.stroke();
      ctx.fillStyle = 'rgba(234,244,255,0.92)';
      ctx.font = 'bold 14px ui-monospace, monospace';
      ctx.fillText(String(v), x + 56, y + 5);
    }
    ctx.restore();
    ctx.fillStyle = colour;
    ctx.beginPath();
    ctx.roundRect(x + 8, 300, 70, 38, 6);
    ctx.fill();
    ctx.fillStyle = '#06121f';
    ctx.font = 'bold 21px ui-monospace, monospace';
    ctx.textAlign = 'center';
    ctx.fillText(String(Math.round(value)), x + 43, 327);
    ctx.fillStyle = '#eaf4ff';
    ctx.font = 'bold 12px system-ui, sans-serif';
    ctx.fillText(`${label} ${unit}`, x + 43, 466);
  };
  tape(16, kt, 10, 'SPEED', 'KT', '#5ce1ff');
  tape(VIEW_W - 102, aglFt, 100, 'ALT AGL', 'FT', '#ffd98a');

  // Vertical speed + throttle + fuel under the speed tape.
  panel(ctx, 16, 502, 150, 92);
  ctx.textAlign = 'left';
  ctx.fillStyle = '#eaf4ff';
  ctx.font = 'bold 12px system-ui, sans-serif';
  ctx.fillText(`V/S ${g.vy >= 0 ? '+' : ''}${Math.round(g.vy * 196.85)} FT/MIN`, 26, 524);
  ctx.fillText('THROTTLE', 26, 546);
  ctx.fillStyle = 'rgba(120,160,200,0.35)';
  ctx.fillRect(26, 552, 128, 9);
  ctx.fillStyle = '#5ce1ff';
  ctx.fillRect(26, 552, 128 * g.throttle, 9);
  ctx.fillStyle = '#eaf4ff';
  ctx.fillText('FUEL', 26, 578);
  ctx.fillStyle = 'rgba(120,160,200,0.35)';
  ctx.fillRect(66, 570, 88, 9);
  ctx.fillStyle = g.fuel < 0.18 ? '#ff5c5c' : '#ffd98a';
  ctx.fillRect(66, 570, 88 * clamp(g.fuel, 0, 1), 9);

  // Mission panel top-left: next party, crates, score, hull.
  panel(ctx, 16, 12, 330, 118);
  ctx.textAlign = 'left';
  ctx.fillStyle = '#ffd98a';
  ctx.font = 'bold 19px system-ui, sans-serif';
  ctx.fillText('AURORA RESCUE', 30, 40);
  ctx.fillStyle = '#eaf4ff';
  ctx.font = 'bold 14px system-ui, sans-serif';
  if (g.phase === 'drops' && g.beaconIndex < BEACONS.length) {
    const b = BEACONS[g.beaconIndex];
    ctx.fillText(`BEACON ${g.beaconIndex + 1}/8 — ${b.name}`, 30, 64);
    ctx.fillStyle = 'rgba(200,224,250,0.9)';
    ctx.font = '13px system-ui, sans-serif';
    ctx.fillText(b.note, 30, 84);
  } else {
    ctx.fillText('ALL PARTIES SUPPLIED — LAND ON THE ICE', 30, 64);
    ctx.fillStyle = 'rgba(200,224,250,0.9)';
    ctx.font = '13px system-ui, sans-serif';
    ctx.fillText('lamp-lined strip on the frozen lake, heading north', 30, 84);
  }
  ctx.fillStyle = '#eaf4ff';
  ctx.font = 'bold 14px ui-monospace, monospace';
  ctx.fillText(`CRATES ${g.crates}   SCORE ${g.score}`, 30, 108);
  // Beacon pips and hull hearts.
  for (let i = 0; i < BEACONS.length; i++) {
    ctx.fillStyle = g.beaconsDone[i] ? '#5cffaa' : i === g.beaconIndex && g.phase === 'drops' ? '#ffb04a' : 'rgba(160,190,220,0.4)';
    ctx.beginPath();
    ctx.arc(238 + i * 13, 102, 4.6, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.fillStyle = g.hull > 45 ? '#5cffaa' : g.hull > 20 ? '#ffb04a' : '#ff5c5c';
  ctx.fillText(`HULL ${Math.round(g.hull)}%`, 252, 40);

  // Clock top-right.
  panel(ctx, VIEW_W - 196, 12, 180, 62);
  const mm = Math.floor(g.elapsed / 60);
  const ss = Math.floor(g.elapsed % 60);
  ctx.textAlign = 'center';
  ctx.fillStyle = '#eaf4ff';
  ctx.font = 'bold 22px ui-monospace, monospace';
  ctx.fillText(`${mm}:${String(ss).padStart(2, '0')}`, VIEW_W - 106, 42);
  ctx.font = 'bold 11px system-ui, sans-serif';
  ctx.fillStyle = 'rgba(200,224,250,0.9)';
  ctx.fillText(`PAR ${Math.floor(WORLD.parSeconds / 60)}:00 · WIND ${Math.round(Math.hypot(g.wind.x, g.wind.z) * 1.944)} KT`, VIEW_W - 106, 62);

  if (g.screen === 'fly' || g.screen === 'pause') drawGuideMarker(ctx, g, cam);
  drawRadar(ctx, g);
  if (g.camera === 'chase') drawGaugeCluster(ctx, g, 208, 642, 0.74);

  // Centre reticle and flight-path marker.
  ctx.strokeStyle = 'rgba(140,255,190,0.9)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(VIEW_W / 2, 318, 15, 0, Math.PI * 2);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(VIEW_W / 2 - 30, 318);
  ctx.lineTo(VIEW_W / 2 - 18, 318);
  ctx.moveTo(VIEW_W / 2 + 18, 318);
  ctx.lineTo(VIEW_W / 2 + 30, 318);
  ctx.stroke();

  // Warnings.
  const warnings = [];
  if (g.stall) warnings.push('STALL — NOSE DOWN, ADD POWER');
  if (aglFt < 260 && g.vy < -3 && !g.onGround) warnings.push('TERRAIN — PULL UP');
  if (g.fuel < 0.15 && g.fuel > 0) warnings.push('LOW FUEL — LAND OR REFUEL ON THE STRIP');
  if (g.fuel <= 0) warnings.push('ENGINE OUT — GLIDE TO THE ICE');
  if (warnings.length && Math.floor(g.time * 2.4) % 2 === 0) {
    ctx.fillStyle = 'rgba(160,20,20,0.78)';
    ctx.beginPath();
    ctx.roundRect(VIEW_W / 2 - 240, 104, 480, 34, 8);
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 17px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(warnings[0], VIEW_W / 2, 127);
  }

  // Drop prompt driven by the live impact predictor.
  if (g.phase === 'drops' && g.screen === 'fly' && g.predicted) {
    const inRing = g.predicted.dist <= BEACONS[g.beaconIndex].radius;
    const bullseye = g.predicted.dist <= 60;
    ctx.fillStyle = bullseye ? 'rgba(18,140,70,0.88)' : inRing ? 'rgba(20,110,120,0.85)' : 'rgba(6,16,32,0.62)';
    ctx.beginPath();
    ctx.roundRect(VIEW_W / 2 - 210, 640, 520, 40, 10);
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 18px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(
      g.crates <= 0
        ? 'NO CRATES LEFT — HEAD FOR THE ICE STRIP'
        : bullseye
          ? '● DROP NOW — SPACE ●'
          : inRing
            ? 'IN THE RING — SPACE TO DROP'
            : `predicted impact ${Math.round(g.predicted.dist)} m from flare — line up the ✕`,
      VIEW_W / 2 + 50,
      666,
    );
  }

  // Transient message and score popups.
  if (g.message && g.messageT > 0) {
    ctx.globalAlpha = clamp(g.messageT, 0, 1);
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 26px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.shadowColor = 'rgba(0,0,0,0.8)';
    ctx.shadowBlur = 8;
    ctx.fillText(g.message, VIEW_W / 2, 196);
    ctx.shadowBlur = 0;
    ctx.globalAlpha = 1;
  }
  for (const p of g.popups) {
    ctx.globalAlpha = clamp(p.life, 0, 1);
    ctx.fillStyle = p.colour;
    ctx.font = 'bold 30px ui-monospace, monospace';
    ctx.textAlign = 'center';
    ctx.fillText(p.text, VIEW_W / 2, 250 - (1.6 - p.life) * 34);
    ctx.globalAlpha = 1;
  }
}

// Diamond marker on the next beacon (or the strip), clamped to the screen edge
// with an arrow when it is off to the side or behind.
function drawGuideMarker(ctx, g, cam) {
  const target =
    g.phase === 'drops' && g.beaconIndex < BEACONS.length
      ? BEACONS[g.beaconIndex]
      : { x: WORLD.runway.x, z: WORLD.runway.z - WORLD.runway.length / 2, name: 'Ice strip' };
  const dist = Math.hypot(target.x - g.x, target.z - g.z);
  const p = project(cam, target.x, terrainHeight(target.x, target.z) + 26, target.z);
  let sx;
  let sy;
  let offscreen = false;
  if (p && p[0] > 60 && p[0] < VIEW_W - 60 && p[1] > 90 && p[1] < VIEW_H - 90) {
    [sx, sy] = p;
  } else {
    offscreen = true;
    const bearing = Math.atan2(target.x - g.x, target.z - g.z);
    let rel = bearing - g.heading;
    while (rel > Math.PI) rel -= Math.PI * 2;
    while (rel < -Math.PI) rel += Math.PI * 2;
    sx = clamp(VIEW_W / 2 + Math.sin(rel) * 470, 90, VIEW_W - 90);
    sy = Math.abs(rel) > 2.2 ? VIEW_H - 120 : 150;
  }
  ctx.save();
  ctx.translate(sx, sy);
  ctx.strokeStyle = '#ffb04a';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(0, -17);
  ctx.lineTo(13, 0);
  ctx.lineTo(0, 17);
  ctx.lineTo(-13, 0);
  ctx.closePath();
  ctx.stroke();
  ctx.fillStyle = '#ffb04a';
  ctx.beginPath();
  ctx.arc(0, 0, 3.4, 0, Math.PI * 2);
  ctx.fill();
  if (offscreen) {
    ctx.fillStyle = '#ffb04a';
    ctx.font = 'bold 20px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(sx < VIEW_W / 2 - 40 ? '◀' : sx > VIEW_W / 2 + 40 ? '▶' : '▼', 0, -24);
  }
  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold 15px ui-monospace, monospace';
  ctx.textAlign = 'center';
  ctx.shadowColor = 'rgba(0,0,0,0.85)';
  ctx.shadowBlur = 6;
  ctx.fillText(`${target.name} · ${dist >= 1000 ? `${(dist / 1000).toFixed(1)} km` : `${Math.round(dist)} m`}`, 0, 38);
  ctx.restore();
}

// Radar minimap: fjord beacons, the strip, and the aircraft as a heading dart.
function drawRadar(ctx, g) {
  const cx = VIEW_W - 108;
  const cy = 596;
  const r = 88;
  ctx.fillStyle = 'rgba(6,20,36,0.72)';
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = 'rgba(92,225,255,0.55)';
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.strokeStyle = 'rgba(92,225,255,0.2)';
  for (const rr of [r * 0.38, r * 0.7]) {
    ctx.beginPath();
    ctx.arc(cx, cy, rr, 0, Math.PI * 2);
    ctx.stroke();
  }
  const scale = r / 6200;
  const plot = (x, z) => [cx + (x - g.x) * scale, cy - (z - g.z) * scale];
  // Runway as a pale bar.
  const [rx0, ry0] = plot(WORLD.runway.x, WORLD.runway.z - WORLD.runway.length / 2);
  const [rx1, ry1] = plot(WORLD.runway.x, WORLD.runway.z + WORLD.runway.length / 2);
  ctx.strokeStyle = '#eaf4ff';
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.moveTo(rx0, ry0);
  ctx.lineTo(rx1, ry1);
  ctx.stroke();
  BEACONS.forEach((b, i) => {
    const [bx, by] = plot(b.x, b.z);
    if (Math.hypot(bx - cx, by - cy) > r - 6) return;
    ctx.fillStyle = g.beaconsDone[i] ? '#5cffaa' : i === g.beaconIndex && g.phase === 'drops' ? '#ffb04a' : 'rgba(255,176,74,0.45)';
    ctx.beginPath();
    ctx.arc(bx, by, i === g.beaconIndex ? 5.4 : 3.6, 0, Math.PI * 2);
    ctx.fill();
  });
  // Aircraft dart rotated to heading, north up.
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(g.heading);
  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  ctx.moveTo(0, -11);
  ctx.lineTo(7, 8);
  ctx.lineTo(0, 4);
  ctx.lineTo(-7, 8);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
  ctx.fillStyle = '#ffd98a';
  ctx.font = 'bold 13px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('N', cx, cy - r + 16);
}

// Screen-space snow streaks rushing past the canopy.
function drawSnow(ctx, g) {
  ctx.strokeStyle = 'rgba(235,245,255,0.5)';
  ctx.lineWidth = 1.6;
  const drift = -g.bank * 260;
  for (let i = 0; i < 90; i++) {
    const seed = i * 137.5;
    const x = ((seed * 7.3 + g.time * (60 + drift)) % (VIEW_W + 80) + VIEW_W + 80) % (VIEW_W + 80) - 40;
    const y = ((seed * 3.1 + g.time * (140 + g.speed * 3.4)) % (VIEW_H + 60) + VIEW_H + 60) % (VIEW_H + 60) - 30;
    const len = 4 + g.speed * 0.16;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x - drift * 0.02 - 2, y + len);
    ctx.stroke();
  }
}

function overlayPanel(ctx, w, h) {
  const x = (VIEW_W - w) / 2;
  const y = (VIEW_H - h) / 2;
  ctx.fillStyle = 'rgba(5,14,30,0.82)';
  ctx.strokeStyle = 'rgba(120,200,255,0.5)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, 16);
  ctx.fill();
  ctx.stroke();
  return [x, y];
}

function drawTitle(ctx, g) {
  const [x, y] = overlayPanel(ctx, 760, 470);
  ctx.textAlign = 'center';
  ctx.fillStyle = '#8affc9';
  ctx.font = 'bold 58px system-ui, sans-serif';
  ctx.fillText('AURORA RESCUE', VIEW_W / 2, y + 82);
  ctx.fillStyle = '#ffd98a';
  ctx.font = 'bold 19px system-ui, sans-serif';
  ctx.fillText('eight supply drops under the northern lights, then home on the ice', VIEW_W / 2, y + 118);
  ctx.fillStyle = '#eaf4ff';
  ctx.font = '17px system-ui, sans-serif';
  const lines = [
    'Eight parties are stranded along the fjord tonight. Fly the flare rings,',
    'watch the ✕ impact predictor, and put a crate inside each ring —',
    'bullseyes by the flare score most. Ten crates, one tank of fuel,',
    'then land northbound on the lamp-lined ice strip and take your grade.',
    '',
    'W/S or ↑/↓ pitch · A/D or ←/→ bank · E/Q or wheel throttle',
    'SPACE drop crate · mouse steers · C cockpit · P pause · M mute',
    'Touch down gently on the strip mid-mission to refuel and rearm.',
  ];
  lines.forEach((line, i) => ctx.fillText(line, VIEW_W / 2, y + 162 + i * 27));
  if (Math.floor(g.time * 1.6) % 2 === 0) {
    ctx.fillStyle = '#5cffaa';
    ctx.font = 'bold 24px system-ui, sans-serif';
    ctx.fillText('PRESS ENTER TO FLY', VIEW_W / 2, y + 428);
  }
  void x;
}

function drawEnd(ctx, g) {
  const won = g.screen === 'done';
  const [x, y] = overlayPanel(ctx, 680, 440);
  void x;
  ctx.textAlign = 'center';
  ctx.fillStyle = won ? '#8affc9' : '#ff8a7a';
  ctx.font = 'bold 44px system-ui, sans-serif';
  ctx.fillText(won ? 'HOME ON THE ICE' : 'DOWN IN THE SNOW', VIEW_W / 2, y + 72);
  if (won && g.landing) {
    // Grade seal.
    ctx.strokeStyle = '#ffd98a';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.arc(VIEW_W / 2, y + 168, 52, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = '#ffd98a';
    ctx.font = 'bold 64px system-ui, sans-serif';
    ctx.fillText(g.landing.grade, VIEW_W / 2, y + 190);
    ctx.font = 'bold 16px system-ui, sans-serif';
    ctx.fillText('LANDING GRADE', VIEW_W / 2, y + 242);
  }
  ctx.fillStyle = '#eaf4ff';
  ctx.font = '18px system-ui, sans-serif';
  const done = g.beaconsDone.filter(Boolean).length;
  const mm = Math.floor(g.elapsed / 60);
  const ss = Math.floor(g.elapsed % 60);
  const lines = [
    `Parties supplied: ${done} / 8`,
    `Drop + landing score: ${g.score}`,
    `Time: ${mm}:${String(ss).padStart(2, '0')}  ·  Hull: ${Math.round(g.hull)}%  ·  Crates left: ${g.crates}`,
    won ? 'Every flare you fed tonight is still burning. Well flown.' : 'The rescue sleds will dig you out by dawn. Fly again.',
  ];
  lines.forEach((line, i) => ctx.fillText(line, VIEW_W / 2, y + (won ? 282 : 170) + i * 32));
  if (Math.floor(g.time * 1.6) % 2 === 0) {
    ctx.fillStyle = '#5cffaa';
    ctx.font = 'bold 22px system-ui, sans-serif';
    ctx.fillText('PRESS ENTER TO FLY AGAIN', VIEW_W / 2, y + 408);
  }
}

// One frame: sky, valley, beacons, crates, aircraft, weather, HUD, overlays.
export function drawFrame(ctx, g) {
  const cam = makeCamera(g);
  drawSky(ctx, g, cam);
  drawTerrain(ctx, g, cam);
  drawRunway(ctx, g, cam);
  BEACONS.forEach((b, i) => drawBeacon(ctx, g, cam, b, g.phase === 'drops' && i === g.beaconIndex, g.beaconsDone[i]));
  // Predicted impact marker for the next crate.
  if (g.phase === 'drops' && g.predicted && g.screen === 'fly') {
    const px = g.predicted.x;
    const pz = g.predicted.z;
    const inRing = g.predicted.dist <= BEACONS[g.beaconIndex].radius;
    groundCircle(ctx, cam, px, pz, 26, inRing ? 'rgba(92,255,170,0.95)' : 'rgba(255,196,96,0.9)', 3.4);
    const p = project(cam, px, terrainHeight(px, pz) + 2, pz);
    if (p) {
      ctx.strokeStyle = inRing ? '#5cffaa' : '#ffc460';
      ctx.lineWidth = 3.4;
      const s = clamp(9000 / p[2], 6, 30);
      ctx.beginPath();
      ctx.moveTo(p[0] - s, p[1] - s * 0.4);
      ctx.lineTo(p[0] + s, p[1] + s * 0.4);
      ctx.moveTo(p[0] + s, p[1] - s * 0.4);
      ctx.lineTo(p[0] - s, p[1] + s * 0.4);
      ctx.stroke();
    }
  }
  drawTreesAndLights(ctx, g, cam);
  drawCrates(ctx, g, cam);
  drawParticles(ctx, g, cam);
  drawSearchlight(ctx, g, cam);
  if (g.camera === 'cockpit') drawCockpit(ctx, g);
  else drawAircraft(ctx, g);
  drawSnow(ctx, g);
  if (g.screen !== 'title') drawHud(ctx, g, cam);
  if (g.screen === 'title') drawTitle(ctx, g);
  if (g.screen === 'done' || g.screen === 'crashed') drawEnd(ctx, g);
  if (g.screen === 'pause') {
    const [, y] = overlayPanel(ctx, 460, 190);
    ctx.textAlign = 'center';
    ctx.fillStyle = '#eaf4ff';
    ctx.font = 'bold 36px system-ui, sans-serif';
    ctx.fillText('PAUSED', VIEW_W / 2, y + 78);
    ctx.font = '17px system-ui, sans-serif';
    ctx.fillText('P to resume · the aurora waits for no one', VIEW_W / 2, y + 122);
  }
  // Soft vignette to seat the night around the edges.
  const vig = ctx.createRadialGradient(VIEW_W / 2, VIEW_H / 2, VIEW_H * 0.42, VIEW_W / 2, VIEW_H / 2, VIEW_H * 0.95);
  vig.addColorStop(0, 'rgba(2,6,16,0)');
  vig.addColorStop(1, 'rgba(2,6,16,0.42)');
  ctx.fillStyle = vig;
  ctx.fillRect(0, 0, VIEW_W, VIEW_H);
}
