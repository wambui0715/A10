// ─────────────────────────────────────────────────────────────────────────────
// Dataset.js — synthetic BRT telemetry (no backend, no real data feed).
// Ground-truth "physics" of how long a bus stays at a station (dwell time).
// Used for (1) generating the ML training set, (2) the live simulation.
//   dwell = 8 + 0.8*waiting + 0.2*load + 9*rush + 6*traffic + noise
// ─────────────────────────────────────────────────────────────────────────────

/** Small seeded random generator so results are repeatable (seed in kb.json). */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Normal-distributed noise (Box–Muller). */
export function gaussian(rng) {
  let u = 0;
  while (u === 0) u = rng();
  const v = rng();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

export const FEATURES = ['waiting', 'load', 'rush', 'traffic'];

export const TRUTH = { base: 8, waiting: 0.8, load: 0.2, rush: 9, traffic: 6, noiseSd: 3, min: 6, max: 150 };

/** Real dwell time (seconds) for one bus stop. Pass rng to add noise. */
export function trueDwell(f, rng) {
  const mean = TRUTH.base + TRUTH.waiting * f.waiting + TRUTH.load * f.load +
               TRUTH.rush * f.rush + TRUTH.traffic * f.traffic;
  const noise = rng ? gaussian(rng) * TRUTH.noiseSd : 0;
  return Math.min(TRUTH.max, Math.max(TRUTH.min, mean + noise));
}

/** Build n labelled rows: x = [waiting, load, rush, traffic], y = dwell seconds. */
export function generateDataset(n, seed) {
  const rng = mulberry32(seed);
  const X = [], y = [];
  for (let i = 0; i < n; i++) {
    const rush = rng() < 0.35 ? 1 : 0;
    const waiting = Math.min(90, Math.round(-Math.log(1 - rng()) * (rush ? 30 : 18)));
    const load = Math.round(rng() * 80);
    const traffic = Math.round(rng() * 100) / 100;
    X.push([waiting, load, rush, traffic]);
    y.push(trueDwell({ waiting, load, rush, traffic }, rng));
  }
  return { X, y };
}
