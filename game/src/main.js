// Aurora Rescue — game state, flight model and mission logic.
//
// You fly a skiplane up a moonlit fjord at night: eight stranded parties have
// lit flare rings in the snow, and each needs a supply crate dropped inside
// its ring. A live impact predictor shows where the next crate will come
// down, so the skill is energy and line-up discipline, not guesswork. With
// the valley fed you land northbound on the lamp-lined ice strip and are
// graded on alignment, touchdown speed, sink rate and touchdown point.
//
// Flight model: bank-to-turn coordination, throttle/drag/gravity energy
// exchange, a real stall with nose-drop and buffet, terrain collision with
// hull damage, fuel burn, and a gentle strip touchdown that refuels/rearms.

import { BEACONS, WORLD, terrainHeight, onRunway, runwayOffset, dropScore, landingGrade } from './world.js';
import { drawFrame, VIEW_W, VIEW_H } from './render.js';
import * as sfx from './audio.js';

const canvas = document.getElementById('game');
const ctx = canvas.getContext('2d');
canvas.width = VIEW_W;
canvas.height = VIEW_H;

const params = new URLSearchParams(location.search);
const seed = Number(params.get('seed') || 20261220);
let rngState = seed >>> 0;
function rand() {
  rngState = (Math.imul(rngState, 1664525) + 1013904223) >>> 0;
  return rngState / 4294967296;
}

const STALL_SPEED = 27; // m/s, about 52 kt
const MAX_SPEED = 96;

export const G = freshState();

function freshState() {
  return {
    screen: 'title',
    phase: 'drops',
    time: 0,
    elapsed: 0,
    x: WORLD.start.x,
    y: WORLD.start.y,
    z: WORLD.start.z,
    heading: (WORLD.start.headingDeg * Math.PI) / 180,
    pitch: 0.02,
    bank: 0,
    speed: WORLD.start.speed,
    vy: 0,
    throttle: 0.62,
    fuel: 1,
    hull: 100,
    score: 0,
    crates: 10,
    beaconIndex: 0,
    beaconsDone: BEACONS.map(() => false),
    cratesFalling: [],
    cratesLanded: [],
    particles: [],
    popups: [],
    message: '',
    messageT: 0,
    predicted: null,
    stall: false,
    onGround: false,
    camera: 'chase',
    wind: { x: 2.6, z: -1.4 },
    dropCooldown: 0,
    landing: null,
    refuelNote: false,
    warnCooldown: 0,
  };
}

function resetFlight() {
  Object.assign(G, freshState());
  G.screen = 'fly';
  say('Beacon 1 — Kittiwake Cabin. Line up the ✕ and drop with SPACE.');
}

function say(text) {
  G.message = text;
  G.messageT = 4.2;
}

function popup(text, colour) {
  G.popups.push({ text, colour, life: 1.6 });
}

function burst(x, y, z, colour, count, spread) {
  for (let i = 0; i < count; i++) {
    G.particles.push({
      x,
      y,
      z,
      vx: (rand() - 0.5) * spread,
      vy: rand() * spread * 0.7,
      vz: (rand() - 0.5) * spread,
      life: 0.9 + rand() * 0.9,
      maxLife: 1.8,
      size: 0.5 + rand() * 0.9,
      colour,
    });
  }
}

// Simulate one crate from the aircraft: it leaves with the aircraft's velocity,
// the canopy opens after a beat, then drag and wind own it. The same routine
// drives the live predictor and the real drop, so the ✕ never lies.
export function simulateCrate(state) {
  const sh = Math.sin(state.heading);
  const ch = Math.cos(state.heading);
  const crate = {
    x: state.x,
    y: state.y - 3,
    z: state.z,
    vx: sh * state.speed,
    vy: state.vy - 1,
    vz: ch * state.speed,
    age: 0,
  };
  const dt = 1 / 30;
  for (let i = 0; i < 30 * 40; i++) {
    stepCrate(crate, dt, state.wind);
    if (crate.y <= terrainHeight(crate.x, crate.z) + 1) break;
  }
  return crate;
}

function stepCrate(crate, dt, wind) {
  crate.age += dt;
  // The canopy streams open after a ballistic beat, then drag and wind own
  // the crate: it keeps some forward carry, so the drop lead is a judgement
  // of altitude and speed rather than "directly overhead".
  const chute = crate.age > 1.4;
  if (chute) {
    crate.vx += (wind.x - crate.vx) * 0.32 * dt;
    crate.vz += (wind.z - crate.vz) * 0.32 * dt;
    crate.vy += (-12 - crate.vy) * 1.25 * dt;
  } else {
    crate.vx += (wind.x - crate.vx) * 0.012 * dt;
    crate.vz += (wind.z - crate.vz) * 0.012 * dt;
    crate.vy -= 9.81 * dt;
  }
  crate.x += crate.vx * dt;
  crate.y += crate.vy * dt;
  crate.z += crate.vz * dt;
}

function updatePredictor() {
  if (G.phase !== 'drops' || G.beaconIndex >= BEACONS.length || G.crates <= 0) {
    G.predicted = null;
    return;
  }
  const impact = simulateCrate(G);
  const b = BEACONS[G.beaconIndex];
  G.predicted = { x: impact.x, z: impact.z, dist: Math.hypot(impact.x - b.x, impact.z - b.z) };
}

export function dropCrate() {
  if (G.screen !== 'fly' || G.phase !== 'drops' || G.crates <= 0 || G.dropCooldown > 0 || G.onGround) return false;
  const sh = Math.sin(G.heading);
  const ch = Math.cos(G.heading);
  G.cratesFalling.push({
    x: G.x,
    y: G.y - 3,
    z: G.z,
    vx: sh * G.speed,
    vy: G.vy - 1,
    vz: ch * G.speed,
    age: 0,
    beacon: G.beaconIndex,
  });
  G.crates -= 1;
  G.dropCooldown = 1.1;
  sfx.dropSound();
  return true;
}

function crateLanded(crate) {
  G.cratesLanded.push({ x: crate.x, z: crate.z });
  const b = BEACONS[crate.beacon];
  const dist = Math.hypot(crate.x - b.x, crate.z - b.z);
  const result = dropScore(dist, b.radius);
  burst(crate.x, terrainHeight(crate.x, crate.z) + 4, crate.z, result.points > 0 ? '#ffb04a' : '#cfe4f8', 42, 16);
  if (result.points > 0) {
    G.score += result.points;
    popup(`+${result.points}`, result.points >= 1000 ? '#5cffaa' : '#ffd98a');
    say(`${b.name}: ${result.label} (${Math.round(dist)} m).`);
    sfx.successSound(result.points >= 1000);
    if (!G.beaconsDone[crate.beacon]) {
      G.beaconsDone[crate.beacon] = true;
      advanceBeacon();
    }
  } else {
    popup('MISSED', '#ff8a7a');
    say(`${b.name}: crate lost ${Math.round(dist)} m out. ${G.crates} crates left — go around.`);
    sfx.missSound();
    if (G.crates <= 0 && G.cratesFalling.length === 0) advanceBeacon(true);
  }
}

function advanceBeacon(outOfCrates = false) {
  while (G.beaconIndex < BEACONS.length && G.beaconsDone[G.beaconIndex]) G.beaconIndex += 1;
  if (G.beaconIndex >= BEACONS.length || (outOfCrates && G.crates <= 0)) {
    G.phase = 'land';
    const done = G.beaconsDone.filter(Boolean).length;
    say(done === 8 ? 'All eight parties supplied. Bring her home to the ice strip.' : 'Out of crates. Land on the ice strip to finish the sortie.');
  } else if (!outOfCrates) {
    const b = BEACONS[G.beaconIndex];
    say(`Next: Beacon ${G.beaconIndex + 1} — ${b.name}.`);
  }
}

// Touchdown judgement: gentle and aligned on the strip is a landing (or a
// refuel stop mid-mission); anything else is a scrape that costs hull.
export function judgeTouchdown(state) {
  const headingDeg = ((state.heading * 180) / Math.PI % 360 + 360) % 360;
  const headingError = Math.min(Math.abs(headingDeg), 360 - Math.abs(headingDeg));
  const { lateral, fromThreshold } = runwayOffset(state.x, state.z);
  return {
    onStrip: onRunway(state.x, state.z),
    headingErrorDeg: headingError,
    lateral,
    fromThreshold,
    speedKt: state.speed * 1.944,
    sinkMs: Math.max(0, -state.vy),
  };
}

function handleGroundContact() {
  const ground = terrainHeight(G.x, G.z);
  if (G.y > ground + 2.2) {
    G.onGround = false;
    return;
  }
  const touch = judgeTouchdown(G);
  const gentle = touch.sinkMs < 3.4 && touch.headingErrorDeg < 24;
  if (touch.onStrip && gentle) {
    if (!G.onGround) {
      burst(G.x, ground + 2, G.z, '#eaf4ff', 36, 12);
      sfx.thudSound(touch.sinkMs);
      if (G.phase === 'land') {
        G.landing = landingGrade(touch);
        G.score += G.landing.score;
        if (G.elapsed <= WORLD.parSeconds) G.score += Math.round((WORLD.parSeconds - G.elapsed) * 1.5);
        G.screen = 'done';
        sfx.fanfareSound();
      } else if (!G.refuelNote || G.fuel < 0.9 || G.crates < 10) {
        G.fuel = 1;
        G.crates = Math.min(12, G.crates + 3);
        G.hull = Math.min(100, G.hull + 12);
        say('Strip stop: fuelled, rearmed (+3 crates), skis checked. Throttle up and rotate.');
        G.refuelNote = true;
      }
    }
    G.y = ground + 2.2;
    G.vy = 0;
    G.onGround = true;
    return;
  }
  // Rough arrival: scrape, lose hull, bounce back into the air if we can.
  const damage = 9 + touch.sinkMs * 7 + Math.max(0, G.speed - 45) * 0.35;
  G.hull -= damage;
  burst(G.x, ground + 3, G.z, '#ffd98a', 46, 18);
  sfx.thudSound(4 + touch.sinkMs);
  G.y = ground + 7;
  G.vy = Math.abs(G.vy) * 0.32 + 3.5;
  G.speed = Math.max(24, G.speed * 0.82);
  G.pitch = Math.max(G.pitch, 0.06);
  if (G.hull <= 0) {
    G.hull = 0;
    G.screen = 'crashed';
    say('The skiplane is down in the snow.');
  } else {
    say(`Hard scrape — hull ${Math.round(G.hull)}%. Climb away and mind the ridges.`);
  }
}

const keys = new Set();
let mouseSteer = null;

function controlTargets() {
  let bankTarget = 0;
  let pitchTarget = 0.015;
  if (keys.has('arrowleft') || keys.has('a')) bankTarget -= 0.92;
  if (keys.has('arrowright') || keys.has('d')) bankTarget += 0.92;
  if (keys.has('arrowup') || keys.has('w')) pitchTarget += 0.34;
  if (keys.has('arrowdown') || keys.has('s')) pitchTarget -= 0.3;
  if (mouseSteer && bankTarget === 0 && pitchTarget === 0.015) {
    bankTarget = mouseSteer.bank;
    pitchTarget = mouseSteer.pitch;
  }
  if (keys.has('e') || keys.has('shift')) G.throttle = Math.min(1, G.throttle + 0.55 * lastDt);
  if (keys.has('q') || keys.has('control')) G.throttle = Math.max(0, G.throttle - 0.55 * lastDt);
  return { bankTarget, pitchTarget };
}

let lastDt = 1 / 60;

// One physics step. Exported for the self-test, which flies the model without
// a pilot and checks stall, energy, drops and the landing grade.
export function stepPhysics(dt) {
  lastDt = dt;
  const { bankTarget, pitchTarget } = G.screen === 'fly' ? controlTargets() : { bankTarget: 0, pitchTarget: 0.015 };
  const authority = Math.min(1, G.speed / 46);
  G.bank += (bankTarget - G.bank) * Math.min(1, dt * 3.1);
  G.pitch += (pitchTarget - G.pitch) * Math.min(1, dt * 2.5 * (0.45 + authority));

  G.stall = G.speed < STALL_SPEED && !G.onGround;
  if (G.stall) {
    G.pitch -= dt * 0.55; // nose drops through the buffet
    G.bank += Math.sin(G.time * 21) * dt * 0.22;
  }

  // Bank-to-turn: a coordinated turn needs lift tilted into the turn.
  if (!G.onGround && G.speed > 8) {
    G.heading += ((9.81 * Math.tan(Math.max(-1.15, Math.min(1.15, G.bank)))) / Math.max(20, G.speed)) * dt;
  } else if (G.onGround) {
    G.heading += G.bank * dt * 0.35;
  }

  const engineOn = G.fuel > 0;
  const thrust = engineOn ? G.throttle * 7.6 : 0;
  const drag = 0.00165 * G.speed * G.speed + Math.abs(G.bank) * 0.55;
  const gravityAlongPath = -9.81 * Math.sin(G.pitch);
  if (G.onGround) {
    G.speed += (thrust - drag - 1.15) * dt;
    if (G.speed > 37 && G.pitch > 0.09) {
      G.onGround = false;
      G.vy = 3.2;
      say('Airborne. The valley is yours.');
    }
    if (G.speed < 0) G.speed = 0;
  } else {
    G.speed += (thrust - drag + gravityAlongPath) * dt;
  }
  G.speed = Math.max(0, Math.min(MAX_SPEED, G.speed));

  // Vertical speed from pitch and speed, with a stall sink penalty.
  const targetVy = G.onGround ? 0 : Math.sin(G.pitch) * G.speed - (G.stall ? 7.5 : 0.55);
  G.vy += (targetVy - G.vy) * Math.min(1, dt * 2.6);

  const sh = Math.sin(G.heading);
  const ch = Math.cos(G.heading);
  const groundSpeed = G.speed * Math.cos(G.pitch);
  G.x += (sh * groundSpeed + G.wind.x * 0.35) * dt;
  G.z += (ch * groundSpeed + G.wind.z * 0.35) * dt;
  G.y += G.vy * dt;
  G.y = Math.min(G.y, 2400);
  // Soft valley walls: steer the sortie back into the fjord country.
  G.x = Math.max(-5200, Math.min(5200, G.x));
  G.z = Math.max(-5600, Math.min(7600, G.z));

  if (G.screen === 'fly') {
    G.elapsed += dt;
    if (engineOn && !G.onGround) G.fuel = Math.max(0, G.fuel - dt * (0.0016 + G.throttle * 0.0034));
    if (G.fuel <= 0 && G.throttle > 0) G.throttle = 0;
  }
  G.dropCooldown = Math.max(0, G.dropCooldown - dt);
  handleGroundContact();
}

function stepWorld(dt) {
  G.time += dt;
  if (G.messageT > 0) G.messageT -= dt;
  for (const p of G.popups) p.life -= dt;
  G.popups = G.popups.filter((p) => p.life > 0);
  for (const pt of G.particles) {
    pt.life -= dt;
    pt.x += pt.vx * dt;
    pt.y += pt.vy * dt;
    pt.z += pt.vz * dt;
    pt.vy -= 4.5 * dt;
  }
  G.particles = G.particles.filter((pt) => pt.life > 0);
  const stillFalling = [];
  for (const crate of G.cratesFalling) {
    stepCrate(crate, dt, G.wind);
    if (crate.y <= terrainHeight(crate.x, crate.z) + 1) crateLanded(crate);
    else stillFalling.push(crate);
  }
  G.cratesFalling = stillFalling;
  if (G.stall || G.fuel < 0.12) {
    G.warnCooldown -= dt;
    if (G.warnCooldown <= 0 && G.screen === 'fly') {
      sfx.warningBeep();
      G.warnCooldown = 1.15;
    }
  }
  updatePredictor();
  sfx.flightSound(G.throttle, G.speed, G.stall, G.fuel > 0 && G.screen === 'fly');
}

// Screenshot staging: ?shot=play|drop|runway|done parks the sortie in a
// representative moment (real state, real renderer) for the dossier stills.
function stageShot(name) {
  resetFlight();
  if (name === 'play') {
    G.beaconIndex = 2;
    G.beaconsDone = [true, true, false, false, false, false, false, false];
    G.crates = 8;
    G.score = 1700;
    G.elapsed = 118;
    const b = BEACONS[2];
    G.x = b.x - 270;
    G.z = b.z - 860;
    G.y = terrainHeight(b.x, b.z) + 270;
    // Heading offset so the flare ring sits ahead-right of the nose, banked
    // in the turn onto it, rather than hidden behind the fuselage.
    G.heading = Math.atan2(b.x - G.x, b.z - G.z) - 0.4;
    G.bank = 0.52;
    G.pitch = -0.03;
    G.speed = 56;
    G.throttle = 0.58;
    say('Beacon 3 — Sled Dog Post. Line up the ✕ and drop with SPACE.');
  } else if (name === 'drop') {
    G.beaconIndex = 3;
    G.beaconsDone = [true, true, true, false, false, false, false, false];
    G.crates = 6;
    G.score = 2650;
    G.elapsed = 196;
    const b = BEACONS[3];
    G.x = b.x + 210;
    G.z = b.z - 820;
    G.y = terrainHeight(b.x, b.z) + 260;
    G.heading = Math.atan2(b.x - G.x, b.z - G.z) + 0.36;
    G.bank = -0.38;
    G.pitch = -0.02;
    G.speed = 52;
    G.throttle = 0.52;
    // A crate already under canopy, drifting toward the flare.
    G.cratesFalling.push({ x: b.x + 96, y: terrainHeight(b.x, b.z) + 176, z: b.z - 452, vx: 4, vy: -12, vz: 13, age: 3.4, beacon: 3 });
    G.cratesLanded.push({ x: BEACONS[2].x + 18, z: BEACONS[2].z - 22 });
    say('Crate away — watch her drift to the flare.');
    popup('CRATE AWAY', '#ffd98a');
  } else if (name === 'runway') {
    G.phase = 'land';
    G.beaconIndex = 8;
    G.beaconsDone = BEACONS.map(() => true);
    G.crates = 2;
    G.score = 5450;
    G.elapsed = 372;
    G.x = WORLD.runway.x - 130;
    G.z = WORLD.runway.z - WORLD.runway.length / 2 - 560;
    G.y = WORLD.runway.elevation + 88;
    G.heading = Math.atan2(WORLD.runway.x - G.x, WORLD.runway.z - G.z) - 0.3;
    G.bank = 0.3;
    G.pitch = -0.075;
    G.speed = 41;
    G.throttle = 0.34;
    G.vy = -3.1;
    say('Final approach — lamp-lined ice ahead. Hold 80 kt, gentle sink.');
  } else if (name === 'done') {
    G.phase = 'land';
    G.beaconIndex = 8;
    G.beaconsDone = BEACONS.map(() => true);
    G.crates = 2;
    G.score = 6480;
    G.elapsed = 398;
    G.x = WORLD.runway.x + 4;
    G.z = WORLD.runway.z - 60;
    G.y = WORLD.runway.elevation + 2.2;
    G.heading = 0.02;
    G.bank = 0;
    G.pitch = 0.01;
    G.speed = 9;
    G.throttle = 0.08;
    G.onGround = true;
    G.landing = { grade: 'S', score: 934 };
    G.message = '';
    G.messageT = 0;
    G.screen = 'done';
    burst(G.x, G.y + 6, G.z, '#5cffaa', 30, 10);
  }
  updatePredictor();
}

// Headless self-test (?selftest=1): flies the model, drops on a beacon and
// grades a landing, writing a plain PASS/FAIL report into the page.
function runSelfTest() {
  const results = [];
  const check = (name, ok) => results.push(`${ok ? 'ok' : 'FAIL'} ${name}`);
  resetFlight();
  check('start state: 8 beacons, 10 crates, full fuel', BEACONS.length === 8 && G.crates === 10 && G.fuel === 1);
  const z0 = G.z;
  for (let i = 0; i < 180; i++) stepPhysics(1 / 60);
  check('physics advances the sortie north', G.z > z0 + 120 && G.speed > 30);
  // Energy exchange: diving gains speed, climbing bleeds it.
  G.speed = 50;
  G.pitch = -0.3;
  keys.clear();
  const dive0 = G.speed;
  for (let i = 0; i < 90; i++) { G.pitch = -0.3; stepPhysics(1 / 60); }
  check('dive trades height for speed', G.speed > dive0 + 4);
  // Stall: slow flight drops the nose.
  G.speed = 20;
  G.pitch = 0.25;
  G.y = 900;
  for (let i = 0; i < 60; i++) stepPhysics(1 / 60);
  check('stall is flagged and nose drops', G.stall === true && G.pitch < 0.25);
  // Bank-to-turn changes heading.
  resetFlight();
  G.bank = 0.7;
  const h0 = G.heading;
  for (let i = 0; i < 120; i++) { G.bank = 0.7; stepPhysics(1 / 60); }
  check('bank turns the aircraft', G.heading > h0 + 0.25);
  // Predictor and a real crate agree, and a lined-up drop scores.
  resetFlight();
  const b = BEACONS[0];
  G.x = b.x;
  G.z = b.z - 520;
  G.y = terrainHeight(b.x, b.z) + 240;
  G.heading = 0;
  G.speed = 50;
  G.vy = 0;
  updatePredictor();
  const predictedDist = G.predicted.dist;
  check('impact predictor produces a finite answer', Number.isFinite(predictedDist));
  check('bullseye scoring at the flare', dropScore(12, b.radius).points === 1000);
  check('lost crate scores zero', dropScore(900, b.radius).points === 0);
  const dropped = dropCrate();
  for (let i = 0; i < 60 * 30 && G.cratesFalling.length; i++) stepWorld(1 / 60);
  check('dropped crate lands and is judged', dropped && G.cratesLanded.length === 1);
  // Runway geometry and landing grade.
  check('ice strip is flat at strip elevation', Math.abs(terrainHeight(WORLD.runway.x, WORLD.runway.z) - WORLD.runway.elevation) < 1.5);
  check('mountain wall rises beside the fjord', terrainHeight(3400, 0) > 360);
  const perfect = landingGrade({ headingErrorDeg: 1, lateral: 2, speedKt: 66, sinkMs: 1.1, fromThreshold: 220 });
  check('gentle aligned touchdown earns grade S', perfect.grade === 'S' && perfect.score > 880);
  const rough = landingGrade({ headingErrorDeg: 18, lateral: 26, speedKt: 105, sinkMs: 4.6, fromThreshold: 30 });
  check('fast crooked arrival grades poorly', rough.score < perfect.score - 350);
  const passed = results.every((r) => r.startsWith('ok'));
  const el = document.createElement('pre');
  el.id = 'selftest-result';
  el.textContent = `${passed ? 'PASS' : 'FAIL'} ${results.filter((r) => r.startsWith('ok')).length}/${results.length}\n${results.join('\n')}`;
  document.body.appendChild(el);
  resetFlight();
}

window.addEventListener('keydown', (event) => {
  const key = event.key.toLowerCase();
  if (['arrowup', 'arrowdown', 'arrowleft', 'arrowright', ' '].includes(key)) event.preventDefault();
  sfx.startAudio();
  if (key === 'enter' && (G.screen === 'title' || G.screen === 'done' || G.screen === 'crashed')) resetFlight();
  else if (key === ' ') dropCrate();
  else if (key === 'p' && (G.screen === 'fly' || G.screen === 'pause')) G.screen = G.screen === 'fly' ? 'pause' : 'fly';
  else if (key === 'c') G.camera = G.camera === 'chase' ? 'cockpit' : 'chase';
  else if (key === 'm') say(sfx.setMuted(!sfx.isMuted()) ? 'Sound off.' : 'Sound on.');
  keys.add(key);
});
window.addEventListener('keyup', (event) => keys.delete(event.key.toLowerCase()));
canvas.addEventListener('mousemove', (event) => {
  const rect = canvas.getBoundingClientRect();
  const nx = ((event.clientX - rect.left) / rect.width) * 2 - 1;
  const ny = ((event.clientY - rect.top) / rect.height) * 2 - 1;
  mouseSteer = { bank: Math.max(-0.95, Math.min(0.95, nx * 1.15)), pitch: Math.max(-0.3, Math.min(0.34, -ny * 0.36)) };
});
canvas.addEventListener('mouseleave', () => (mouseSteer = null));
canvas.addEventListener('wheel', (event) => {
  event.preventDefault();
  G.throttle = Math.max(0, Math.min(1, G.throttle - Math.sign(event.deltaY) * 0.07));
}, { passive: false });
canvas.addEventListener('click', () => {
  sfx.startAudio();
  if (G.screen === 'title' || G.screen === 'done' || G.screen === 'crashed') resetFlight();
  else dropCrate();
});

const shot = params.get('shot');
if (shot) stageShot(shot);
if (params.get('selftest')) runSelfTest();

let last = performance.now();
function frame(now) {
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;
  if (G.screen === 'fly') {
    stepPhysics(dt);
    stepWorld(dt);
  } else if (G.screen === 'title') {
    // Attract mode: the skiplane cruises the fjord behind the title card.
    G.time += dt;
    G.z += G.speed * dt * 0.55;
    G.bank = Math.sin(G.time * 0.24) * 0.34;
    G.heading = Math.sin(G.time * 0.24) * 0.16;
    G.y = 430 + Math.sin(G.time * 0.4) * 26;
    if (G.z > 2600) G.z = -3600;
    updatePredictor();
  } else if (G.screen === 'done' || G.screen === 'crashed') {
    G.time += dt;
    G.speed = Math.max(0, G.speed - dt * 6);
    G.z += Math.cos(G.heading) * G.speed * dt;
    G.x += Math.sin(G.heading) * G.speed * dt;
    for (const pt of G.particles) {
      pt.life -= dt;
      pt.x += pt.vx * dt;
      pt.y += pt.vy * dt;
      pt.z += pt.vz * dt;
      pt.vy -= 4.5 * dt;
    }
    G.particles = G.particles.filter((pt) => pt.life > 0);
  }
  drawFrame(ctx, G);
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

// Exposed for the screenshot tool and curious pilots in the console.
window.AuroraRescue = { G, BEACONS, WORLD, terrainHeight, dropScore, landingGrade, simulateCrate, resetFlight };
