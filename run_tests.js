// Run:  node tests/run_tests.js      (needs Node 18+; no installs)
// Each test = one "test case" for the report (ID, what, expected, result).
import fs from 'fs';
import { bootEngine } from '../src/EngineHost.js';
import { InferenceEngine, tri, trap, combineCF } from '../src/InferenceEngine.js';
import { Simulation } from '../src/Simulation.js';

const kb = JSON.parse(fs.readFileSync(new URL('../kb.json', import.meta.url)));
const { engine, info } = bootEngine(kb);
let pass = 0, fail = 0;
const rows = [];
function T(id, what, fn) {
  let ok = false, note = '';
  try { const r = fn(); ok = r === true || (r && r.ok); note = r && r.note ? r.note : ''; } catch (e) { note = 'ERROR ' + e.message; }
  ok ? pass++ : fail++;
  rows.push(`${ok ? 'PASS' : 'FAIL'}  ${id}  ${what}${note ? '  → ' + note : ''}`);
}
const bus = (o = {}) => ({ id: 1, state: 'moving', injected: false, hfS: 180, hbS: 180, nextStation: 1, etaNext: 20, waitingNext: 20, loadPax: 30, loadPct: 37.5, eligible: true, held: false, skipping: false, hasCommand: false, ...o });
const snap = (buses, o = {}) => ({ t: 1000, rush: false, traffic: 0.3, buses, stations: [{ id: 0, waiting: 10 }, { id: 1, waiting: 20 }], maxStation: 1, holds: 0, skips: 0, spares: 2, activeSpares: 0, lastInjectT: -1e9, ...o });
const fresh = () => new InferenceEngine(kb, engine.model);

// ── knowledge base ───────────────────────────────────────────────────────────
T('T01', 'KB has ≥ 25 rules, unique ids, CF within [-1,1]', () => {
  const ids = new Set(kb.rules.map(r => r.id));
  return { ok: kb.rules.length >= 25 && ids.size === kb.rules.length && kb.rules.every(r => r.cf >= -1 && r.cf <= 1), note: `${kb.rules.length} rules` };
});
T('T02', 'KB mixes rule kinds: default, derive, override, action, safety', () => {
  const kinds = new Set(kb.rules.map(r => r.kind)); return { ok: ['default', 'derive', 'override', 'action', 'safety'].every(k => kinds.has(k)), note: [...kinds].join(',') };
});
// ── fuzzy + CF maths ─────────────────────────────────────────────────────────
T('T03', 'Triangular membership: peak = 1, feet = 0', () => tri(180, 70, 180, 290) === 1 && tri(70, 70, 180, 290) === 0 && Math.abs(tri(125, 70, 180, 290) - 0.5) < 1e-9);
T('T04', 'Trapezoid shoulders: left & right edges stay 1', () => trap(0, 0, 0, 70, 130) === 1 && trap(5000, 420, 520, 3000, 3000) === 1 && trap(100, 0, 0, 70, 130) === 0.5);
T('T05', 'CF combination: 0.8 ⊕ 0.6 = 0.92; opposite signs reduce', () => Math.abs(combineCF(0.8, 0.6) - 0.92) < 1e-9 && combineCF(0.8, -0.5) < 0.8);
// ── ML ───────────────────────────────────────────────────────────────────────
T('T06', 'Linear regression test R² ≥ 0.90 and MAE ≤ 4 s', () => ({ ok: info.metrics.test.r2 >= 0.9 && info.metrics.test.mae <= 4, note: `R²=${info.metrics.test.r2.toFixed(3)} MAE=${info.metrics.test.mae.toFixed(2)}s` }));
T('T07', 'Learned coefficients ≈ ground truth (waiting 0.8, load 0.2, rush 9)', () => {
  const c = info.coef; return { ok: Math.abs(c.waiting - 0.8) < 0.1 && Math.abs(c.load - 0.2) < 0.05 && Math.abs(c.rush - 9) < 1.5, note: `w=${c.waiting.toFixed(2)} l=${c.load.toFixed(2)} r=${c.rush.toFixed(1)}` };
});
T('T08', 'Bucket confusion accuracy (short/normal/long) ≥ 85 %', () => ({ ok: info.confusion.accuracy >= 0.85, note: `${(info.confusion.accuracy * 100).toFixed(1)}%` }));
// ── forward chaining, CF, non-monotonic ─────────────────────────────────────
T('T09', 'Two rules support "bunched": CFs combine (R03 ⊕ R04)', () => {
  const r = fresh().evaluate(snap([bus({ hfS: 40, waitingNext: 2, loadPax: 20, loadPct: 25 })]));
  const f = r.buses[1].facts.find(x => x.name === 'bunched'); return { ok: f && f.cf > 0.8, note: `bunched CF=${f && f.cf}` };
});
T('T10', 'Default belief on_schedule asserted for a healthy bus (non-monotonic default)', () => {
  const r = fresh().evaluate(snap([bus()])); const f = r.buses[1].facts.find(x => x.name === 'on_schedule'); return { ok: f && f.isDefault && f.cf > 0.5, note: JSON.stringify(f) };
});
T('T11', 'Belief revision across ticks: on_schedule defeated when bunching appears', () => {
  const e = fresh(); e.evaluate(snap([bus()]));
  const r = e.evaluate(snap([bus({ hfS: 30 })]));
  return { ok: r.buses[1].revisions.some(x => x.includes('on_schedule')) && !r.buses[1].facts.some(f => f.name === 'on_schedule'), note: r.buses[1].revisions[0] };
});
T('T12', 'Truth maintenance: retracting a premise withdraws its conclusions + proposals', () => {
  const k = JSON.parse(JSON.stringify(kb));
  const r07 = k.rules.find(r => r.id === 'R07'); r07.if = [{ var: 'headway_front', is: 'ok' }];   // defeater now fires on a healthy bus…
  k.rules = [...k.rules.filter(r => r.id !== 'R07'), r07];                                       // …AFTER R11/R23 already fired
  const r = new InferenceEngine(k, engine.model).evaluate(snap([bus()]));
  const b = r.buses[1];
  const trace = b.trace.map(t => t.kind);
  return { ok: !b.facts.some(f => f.name === 'release_normal') && trace.includes('CASCADE') && trace.includes('WITHDRAWN'), note: trace.join(',') };
});
T('T13', 'Chaining depth 3: slow_station → fleet_request_support → INJECT (R12,R13,R30)', () => {
  const r = fresh().evaluate(snap([bus({ hbS: 50, waitingNext: 70, loadPax: 20, loadPct: 25 })]));
  const ids = r.fleet.fired.map(f => f.id); const b = r.buses[1].fired.map(f => f.id);
  return { ok: b.includes('R12') && b.includes('R13') && ids.includes('R30'), note: `bus:${b.join(',')} fleet:${ids.join(',')}` };
});
// ── conflict resolution ─────────────────────────────────────────────────────
T('T14', 'Safety veto: nearly full bus is never held (R25 beats R15)', () => {
  const r = fresh().evaluate(snap([bus({ hfS: 40, waitingNext: 60, loadPax: 76, loadPct: 95 })]));
  const d = r.buses[1].decision; return { ok: d.vetoes.some(v => v.by === 'R25') && !r.commands.some(c => c.type === 'HOLD'), note: JSON.stringify(d.vetoes) };
});
T('T15', 'Priority: platoon HOLD 60 (R18, P2) beats ordinary HOLD (P3)', () => {
  const r = fresh().evaluate(snap([bus({ hfS: 40, hbS: 60, waitingNext: 30, loadPax: 25, loadPct: 31 })]));
  const c = r.commands.find(x => x.type === 'HOLD'); return { ok: c && c.rule === 'R18' && c.sec === 60, note: JSON.stringify(c) };
});
T('T16', 'Fusion: ML "long stop ahead" changes the decision (R26 blocks the hold)', () => {
  const quiet = fresh().evaluate(snap([bus({ hfS: 60, waitingNext: 28, loadPax: 20, loadPct: 25 })]));
  const busy = fresh().evaluate(snap([bus({ hfS: 60, waitingNext: 75, loadPax: 20, loadPct: 25 })]));
  const h1 = quiet.commands.some(c => c.type === 'HOLD'), h2 = busy.commands.some(c => c.type === 'HOLD');
  return { ok: h1 && !h2, note: `quiet:${h1 ? 'HOLD' : 'none'}  crowded(ML dwell ${busy.buses[1].ml.dwell}s): ${h2 ? 'HOLD' : 'no hold'}` };
});
T('T17', 'Do not skip a crowd when the bus has room (R24 vetoes SKIP)', () => {
  const r = fresh().evaluate(snap([bus({ hfS: 330, hbS: 60, waitingNext: 60, loadPax: 5, loadPct: 6 })], { traffic: 0.9 }));   // heavy traffic makes R22 propose SKIP
  return { ok: r.buses[1].decision.vetoes.some(v => v.type === 'SKIP' && v.by === 'R24') && !r.commands.some(c => c.type === 'SKIP'), note: JSON.stringify(r.buses[1].decision.vetoes) };
});
T('T18', 'Lagging full bus → SKIP (R20)', () => {
  const r = fresh().evaluate(snap([bus({ hfS: 330, hbS: 60, waitingNext: 10, loadPax: 72, loadPct: 90 })]));
  const c = r.commands.find(x => x.type === 'SKIP'); return { ok: !!c, note: JSON.stringify(c) };
});
// ── CSP ──────────────────────────────────────────────────────────────────────
T('T19', 'CSP C2: no third concurrent hold', () => {
  const r = fresh().evaluate(snap([bus({ hfS: 40, hbS: 60, waitingNext: 30, loadPct: 31 })], { holds: 2 }));
  return { ok: !r.commands.some(c => c.type === 'HOLD') && r.buses[1].decision.csp.some(c => c.checks.some(k => k.id === 'C2' && !k.pass)) };
});
T('T20', 'CSP C3: refuse to hold when follower gap < 40 s', () => {
  const r = fresh().evaluate(snap([bus({ hfS: 40, hbS: 30, waitingNext: 30, loadPct: 31 })]));
  return { ok: !r.commands.some(c => c.type === 'HOLD') && r.buses[1].decision.csp.some(c => c.checks.some(k => k.id === 'C3' && !k.pass)) };
});
T('T21', 'INJECT on severe gap; blocked with no spares (R32); cooldown C6', () => {
  const b = [bus({ hfS: 600 })];
  const a = fresh().evaluate(snap(b)).commands.some(c => c.type === 'INJECT');
  const n = fresh().evaluate(snap(b, { spares: 0 }));
  const cd = fresh().evaluate(snap(b, { lastInjectT: 950 })).commands.some(c => c.type === 'INJECT');
  return { ok: a && !n.commands.some(c => c.type === 'INJECT') && n.fleet.trace.some(t => t.kind === 'BLOCK' && t.text.includes('R32')) && !cd, note: `inject:${a} noSpares:blocked cooldown:blocked` };
});
// ── system ───────────────────────────────────────────────────────────────────
T('T22', 'Engine output is plain data (safe for postMessage / structuredClone)', () => { structuredClone(fresh().evaluate(snap([bus()]))); return true; });
T('T23', 'Engine reads ONLY the snapshot (no DOM / A-Frame references)', () => !/document\.|window\.|AFRAME/.test(fs.readFileSync(new URL('../src/InferenceEngine.js', import.meta.url), 'utf8').replace(/\/\/.*$/gm, '')));
function run(on, seed, T_END = 6000) {
  const sim = new Simulation({ seed }); sim.windowS = kb.constraints.decision_window_s;
  const e = fresh(); let next = 0; const cvs = [];
  for (let t = 0; t < T_END; t += 0.25) {
    sim.step(0.25);
    if (sim.t >= next) { next += 3; const res = e.evaluate(sim.snapshot()); if (on) res.commands.forEach(c => sim.apply(c)); }
    if (Math.abs(sim.t - 1200) < 0.13) sim.forceBunching(2);
    if (Math.abs(sim.t - 3000) < 0.13) sim.breakDown(120);
    if (Math.abs(sim.t - 4200) < 0.13) sim.forceBunching(1);
    if (sim.t > 600 && Math.round(sim.t * 4) % 40 === 0) cvs.push(sim.headwayCV());
  }
  return cvs.reduce((a, v) => a + v, 0) / cvs.length;
}
T('T24', 'Closed loop (3 seeds, faults injected): AI ON gives more even headways than OFF', () => {
  const out = [7, 11, 23].map(s => [run(false, s), run(true, s)]);
  return { ok: out.every(([off, on]) => on < off * 0.8), note: out.map(([o, n]) => `OFF ${o.toFixed(2)} → ON ${n.toFixed(2)}`).join(' | ') };
});

console.log('\nCOM 316 · BRT Headway Controller — test cases\n' + '─'.repeat(60));
rows.forEach(r => console.log(r));
console.log('─'.repeat(60) + `\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
