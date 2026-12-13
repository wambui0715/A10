// ─────────────────────────────────────────────────────────────────────────────
// MLModel.js — the "GUESSER". Multiple linear regression written from scratch
// (normal equations + ridge term). Predicts dwell time at the next station.
// Pure ES6, no libraries, no network.
//   dwell ≈ intercept + c1*waiting + c2*load + c3*rush + c4*traffic
// ─────────────────────────────────────────────────────────────────────────────
import { FEATURES, generateDataset } from './Dataset.js';

/** Solve A·w = b with Gauss–Jordan elimination (partial pivoting). */
function solve(A, b) {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    [M[c], M[p]] = [M[p], M[c]];
    const d = M[c][c] || 1e-12;
    for (let k = c; k <= n; k++) M[c][k] /= d;
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r][c];
      for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  return M.map(row => row[n]);
}

export class LinearRegression {
  constructor({ ridge = 1e-3, names = FEATURES } = {}) {
    this.ridge = ridge;      // HYPERPARAMETER: regularisation strength
    this.names = names;
  }

  fit(X, y) {
    const n = X.length, p = X[0].length;
    this.mean = Array(p).fill(0);
    this.std = Array(p).fill(0);
    for (const x of X) x.forEach((v, j) => (this.mean[j] += v / n));
    for (const x of X) x.forEach((v, j) => (this.std[j] += (v - this.mean[j]) ** 2 / n));
    this.std = this.std.map(s => Math.sqrt(s) || 1);

    // Normal equations on standardised features: (ZᵀZ + λnI) w = Zᵀy
    const A = Array.from({ length: p + 1 }, () => Array(p + 1).fill(0));
    const b = Array(p + 1).fill(0);
    for (let r = 0; r < n; r++) {
      const z = [1, ...X[r].map((v, j) => (v - this.mean[j]) / this.std[j])];
      for (let i = 0; i <= p; i++) {
        b[i] += z[i] * y[r];
        for (let j = 0; j <= p; j++) A[i][j] += z[i] * z[j];
      }
    }
    for (let i = 1; i <= p; i++) A[i][i] += this.ridge * n;
    const w = solve(A, b);
    this.bias = w[0];            // average dwell
    this.wz = w.slice(1);        // weights in standardised space
    this.coef = this.wz.map((wz, j) => wz / this.std[j]);                 // seconds per unit
    this.intercept = this.bias - this.coef.reduce((s, c, j) => s + c * this.mean[j], 0);
    return this;
  }

  predict(x) {
    return this.intercept + this.coef.reduce((s, c, j) => s + c * x[j], 0);
  }

  /** Local explanation: seconds each feature adds/removes vs. an average stop. */
  contributions(x) {
    return this.names.map((name, j) => ({ name, value: this.coef[j] * (x[j] - this.mean[j]) }));
  }

  /** Global feature importance (share of total |standardised weight|). */
  importance() {
    const tot = this.wz.reduce((s, w) => s + Math.abs(w), 0) || 1;
    return this.names.map((name, j) => ({ name, value: Math.abs(this.wz[j]) / tot }));
  }

  coefficients() {
    return { intercept: this.intercept, ...Object.fromEntries(this.names.map((n, j) => [n, this.coef[j]])) };
  }
}

/** MAE, RMSE and R² on a labelled set. */
export function evaluate(model, X, y) {
  const n = y.length;
  const mean = y.reduce((s, v) => s + v, 0) / n;
  let ae = 0, se = 0, tot = 0;
  for (let i = 0; i < n; i++) {
    const e = model.predict(X[i]) - y[i];
    ae += Math.abs(e); se += e * e; tot += (y[i] - mean) ** 2;
  }
  return { mae: ae / n, rmse: Math.sqrt(se / n), r2: 1 - se / tot };
}

/** 3×3 confusion matrix after bucketing dwell into short / normal / long. */
export function confusion(model, X, y, cuts = [30, 55]) {
  const bucket = v => (v < cuts[0] ? 0 : v < cuts[1] ? 1 : 2);
  const m = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  for (let i = 0; i < y.length; i++) m[bucket(y[i])][bucket(model.predict(X[i]))]++;
  const total = y.length;
  const correct = m[0][0] + m[1][1] + m[2][2];
  return { labels: ['short', 'normal', 'long'], matrix: m, accuracy: correct / total };
}

/** Train from the "ml" block of kb.json and report the metrics used in the report. */
export function trainFromConfig(cfg) {
  const t0 = (typeof performance !== 'undefined' ? performance.now() : Date.now());
  const { X, y } = generateDataset(cfg.nSamples, cfg.seed);
  const cut = Math.floor(X.length * (1 - cfg.testSplit));
  const model = new LinearRegression({ ridge: cfg.ridge }).fit(X.slice(0, cut), y.slice(0, cut));
  const Xt = X.slice(cut), yt = y.slice(cut);
  const t1 = (typeof performance !== 'undefined' ? performance.now() : Date.now());
  return {
    model,
    nTrain: cut,
    nTest: Xt.length,
    trainMs: t1 - t0,
    metrics: { train: evaluate(model, X.slice(0, cut), y.slice(0, cut)), test: evaluate(model, Xt, yt) },
    confusion: confusion(model, Xt, yt)
  };
}
