// Aurora Rescue — hand-in program (Node 22, standard library only).
//
// The game is the static site under game/ (open game/index.html in desktop
// Chrome; it plays offline with keyboard and mouse, no network requests).
// This program copies game/ and screenshots/ beside it into /output — or
// MAKEFUN_OUTPUT_DIR outside the grader — and writes dossier.json with
// buildDossier from the vendored make.fun library, unchanged.
//
// Local check:
//   mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts

import { cpSync, existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDossier, DossierError, type DossierCaps } from './vendor/makefun-game.ts';

const here = fileURLToPath(new URL('.', import.meta.url));
const out = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

// The bounty's caps: at most 4 screenshots of 256 KiB each, a 1.5 MiB dossier,
// and the game tree limits the scorer enforces.
const DOSSIER_MAX_BYTES = 1_572_864;
const caps: DossierCaps = {
  text_max_bytes: 163_840,
  screenshots: { max: 4, max_bytes: 262_144 },
  game_max_files: 993,
  game_max_bytes: 50_331_648,
  game_path_max_bytes: 1_000,
};

// Guard the screenshot count before copying, so a stray fifth still fails
// loudly here instead of at the gate.
const shotsDir = join(here, 'screenshots');
const shots = existsSync(shotsDir)
  ? readdirSync(shotsDir).filter((name) => /\.(jpe?g|png)$/i.test(name))
  : [];
if (shots.length < 3 || shots.length > caps.screenshots.max) {
  console.error(`screenshots/: expected 3-${caps.screenshots.max} images, found ${shots.length}`);
  process.exit(1);
}
for (const name of shots) {
  const size = statSync(join(shotsDir, name)).size;
  if (size > caps.screenshots.max_bytes) {
    console.error(`screenshots/${name}: ${size} bytes is over the ${caps.screenshots.max_bytes}-byte cap`);
    process.exit(1);
  }
}

mkdirSync(out, { recursive: true });
cpSync(join(here, 'game'), join(out, 'game'), { recursive: true });
mkdirSync(join(out, 'screenshots'), { recursive: true });
cpSync(shotsDir, join(out, 'screenshots'), { recursive: true });

try {
  const dossier = buildDossier(out, caps);
  const bytes = Buffer.byteLength(dossier);
  if (bytes > DOSSIER_MAX_BYTES) {
    console.error(`dossier.json: ${bytes} bytes is over the ${DOSSIER_MAX_BYTES}-byte cap`);
    process.exit(1);
  }
  writeFileSync(join(out, 'dossier.json'), dossier);
  console.log(`Aurora Rescue handed in: game/ + ${shots.length} screenshots (${shots.join(', ')}) copied, dossier.json ${bytes} bytes (cap ${DOSSIER_MAX_BYTES}).`);
} catch (err) {
  if (err instanceof DossierError) {
    console.error(`dossier refused: ${err.message}`);
    process.exit(1);
  }
  throw err;
}
