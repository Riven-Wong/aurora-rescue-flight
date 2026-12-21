// Aurora Rescue — all sound is synthesised with WebAudio: a piston engine whose
// note follows the throttle, slipstream wind that follows airspeed, a crate
// whistle, radio blips and a small success chime. No audio files, no network.

let ctx = null;
let engineOsc = null;
let engineGain = null;
let windGain = null;
let windFilter = null;
let muted = false;

function ensureContext() {
  if (ctx) {
    if (ctx.state === 'suspended') ctx.resume();
    return ctx;
  }
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return null;
  ctx = new AC();

  // Engine: two detuned saws through a low-pass, pitch set by throttle.
  engineOsc = ctx.createOscillator();
  engineOsc.type = 'sawtooth';
  engineOsc.frequency.value = 62;
  const engineOsc2 = ctx.createOscillator();
  engineOsc2.type = 'square';
  engineOsc2.frequency.value = 31;
  const engineFilter = ctx.createBiquadFilter();
  engineFilter.type = 'lowpass';
  engineFilter.frequency.value = 420;
  engineGain = ctx.createGain();
  engineGain.gain.value = 0;
  engineOsc.connect(engineFilter);
  engineOsc2.connect(engineFilter);
  engineFilter.connect(engineGain).connect(ctx.destination);
  engineOsc.start();
  engineOsc2.start();
  engineOsc._sub = engineOsc2;

  // Wind: looping filtered noise, loudness set by airspeed.
  const len = ctx.sampleRate * 2;
  const buffer = ctx.createBuffer(1, len, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
  const wind = ctx.createBufferSource();
  wind.buffer = buffer;
  wind.loop = true;
  windFilter = ctx.createBiquadFilter();
  windFilter.type = 'bandpass';
  windFilter.frequency.value = 700;
  windFilter.Q.value = 0.6;
  windGain = ctx.createGain();
  windGain.gain.value = 0;
  wind.connect(windFilter).connect(windGain).connect(ctx.destination);
  wind.start();
  return ctx;
}

// Call on the first user gesture; browsers refuse audio before one.
export function startAudio() {
  ensureContext();
}

export function setMuted(value) {
  muted = value;
  if (ctx && muted) {
    engineGain.gain.setTargetAtTime(0, ctx.currentTime, 0.05);
    windGain.gain.setTargetAtTime(0, ctx.currentTime, 0.05);
  }
  return muted;
}

export function isMuted() {
  return muted;
}

// Continuous flight sound: engine note from throttle, wind from airspeed,
// a rough edge when the wing is stalling.
export function flightSound(throttle, speedMs, stalling, engineOn) {
  if (!ctx || muted) return;
  const t = ctx.currentTime;
  const rpm = engineOn ? 52 + throttle * 78 : 30;
  engineOsc.frequency.setTargetAtTime(rpm, t, 0.08);
  engineOsc._sub.frequency.setTargetAtTime(rpm / 2, t, 0.08);
  engineGain.gain.setTargetAtTime(engineOn ? 0.028 + throttle * 0.05 : 0.006, t, 0.1);
  windFilter.frequency.setTargetAtTime(420 + speedMs * 9, t, 0.15);
  // In the stall the slipstream breaks up: a rough buffet tremor on the wind.
  const buffet = stalling ? 0.028 + 0.02 * Math.sin(t * 47) : 0;
  windGain.gain.setTargetAtTime(Math.min(0.09, speedMs * 0.0011) + buffet, t, 0.05);
}

function blip(freq, at, dur, type, gain) {
  if (!ctx || muted) return;
  const osc = ctx.createOscillator();
  const g = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, at);
  g.gain.setValueAtTime(gain, at);
  g.gain.exponentialRampToValueAtTime(0.0001, at + dur);
  osc.connect(g).connect(ctx.destination);
  osc.start(at);
  osc.stop(at + dur + 0.02);
}

// Crate away: a short falling whistle as it leaves the slipstream.
export function dropSound() {
  if (!ctx || muted) return;
  const t = ctx.currentTime;
  const osc = ctx.createOscillator();
  const g = ctx.createGain();
  osc.type = 'sine';
  osc.frequency.setValueAtTime(1150, t);
  osc.frequency.exponentialRampToValueAtTime(420, t + 0.85);
  g.gain.setValueAtTime(0.045, t);
  g.gain.exponentialRampToValueAtTime(0.0001, t + 0.9);
  osc.connect(g).connect(ctx.destination);
  osc.start(t);
  osc.stop(t + 0.95);
}

// A crate found its party: radio blip, then a rising three-note chime.
export function successSound(bullseye) {
  if (!ctx || muted) return;
  const t = ctx.currentTime;
  blip(1560, t, 0.09, 'square', 0.02);
  blip(1560, t + 0.13, 0.09, 'square', 0.02);
  const notes = bullseye ? [659, 880, 1175, 1568] : [659, 880, 1175];
  notes.forEach((f, i) => blip(f, t + 0.28 + i * 0.13, 0.34, 'triangle', 0.055));
}

export function missSound() {
  if (!ctx || muted) return;
  const t = ctx.currentTime;
  blip(220, t, 0.3, 'triangle', 0.05);
  blip(165, t + 0.18, 0.42, 'triangle', 0.05);
}

// Snow thud for a hard arrival; volume follows how hard.
export function thudSound(strength) {
  if (!ctx || muted) return;
  const t = ctx.currentTime;
  const len = Math.floor(ctx.sampleRate * 0.22);
  const buffer = ctx.createBuffer(1, len, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / len);
  const src = ctx.createBufferSource();
  src.buffer = buffer;
  const filter = ctx.createBiquadFilter();
  filter.type = 'lowpass';
  filter.frequency.value = 240;
  const g = ctx.createGain();
  g.gain.value = Math.min(0.35, 0.08 + strength * 0.05);
  src.connect(filter).connect(g).connect(ctx.destination);
  src.start(t);
}

export function warningBeep() {
  if (!ctx || muted) return;
  blip(980, ctx.currentTime, 0.11, 'square', 0.025);
}

// Mission complete fanfare over the ice strip.
export function fanfareSound() {
  if (!ctx || muted) return;
  const t = ctx.currentTime;
  [523, 659, 784, 1047, 784, 1047].forEach((f, i) => blip(f, t + i * 0.16, 0.5, 'triangle', 0.06));
}
