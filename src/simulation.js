// ─────────────────────────────────────────────────────────────────────────────
// Simulation.js — the pretend BRT corridor (the "world"). Pure JS, no DOM.
// A ring route with 6 stations (stands in for the outbound+inbound loop).
// Buses follow each other, stop at stations, passengers arrive over time.
// Bunching EMERGES naturally: a late bus meets more people → longer stop →
// later still, while the bus behind catches up.
// The AI never edits this directly: it returns COMMANDS, apply() executes them.
// ─────────────────────────────────────────────────────────────────────────────
import { mulberry32, trueDwell } from './Dataset.js';

export const STATION_NAMES = ['CBD Kencom', 'Ngara', 'Pangani', 'Roysambu', 'Kasarani', 'Githurai'];
const WEIGHTS = [1.4, 1.0, 0.8, 1.0, 0.9, 1.2];

export class Simulation {
  constructor(cfg = {}) {
    this.cfg = Object.assign({
      L: 7200, nStations: 6, nBuses: 5, spares: 2,
      vFree: 12, vRef: 8, minGap: 30, capacity: 80,
      arrivalRate: 0.12, rushFactor: 2.5, alight: 0.4, seed: 7
    }, cfg);
    this.reset();
  }

  reset() {
    const c = this.cfg;
    this.rng = mulberry32(c.seed);
    this.t = 0;
    this.rush = false;
    this.traffic = 0.3;
    this.spacing = c.L / c.nStations;
    this.stations = Array.from({ length: c.nStations }, (_, i) => ({
      id: i, name: STATION_NAMES[i % STATION_NAMES.length], s: i * this.spacing, wf: 8 + Math.floor(this.rng() * 8), waiting: 0, rate: WEIGHTS[i % WEIGHTS.length]
    }));
    this.stations.forEach(s => (s.waiting = Math.floor(s.wf)));
    this.spares = c.spares;
    this.lastInjectT = -1e9;
    this.nextId = 1;
    this.buses = [];
    for (let i = 0; i < c.nBuses; i++) this.addBus((i * c.L) / c.nBuses + this.spacing * 0.3, false);
    this.events = [];
    this.waitIntegral = 0;
    this.cvHistory = [];
    this._cvTimer = 0;
    this.stats = { holds: 0, skips: 0, injects: 0 };
  }

  addBus(s, injected) {
    const b = { id: this.nextId++, s: ((s % this.cfg.L) + this.cfg.L) % this.cfg.L, v: 0, state: 'moving', at: -1,
      load: Math.round(15 + this.rng() * 25), dwellLeft: 0, holdPending: 0, holdActive: false, skipNext: false,
      command: null, broken: 0, injected, stationsSkipped: 0 };
    this.buses.push(b);
    return b;
  }

  log(text) { this.events.unshift({ t: this.t, text }); if (this.events.length > 30) this.events.pop(); }

  vNow() { return this.cfg.vFree * (1 - 0.45 * this.traffic); }

  // geometry helpers on the ring
  nextIndex(pos) { return (Math.floor(pos / this.spacing + 1e-9) + 1) % this.cfg.nStations; }
  distTo(b, stIdx) {
    const d = (this.stations[stIdx].s - b.s + this.cfg.L) % this.cfg.L;
    return d === 0 ? this.cfg.L : d;
  }
  ordered() { return [...this.buses].sort((a, b) => a.s - b.s); }

  step(dt) {
    const c = this.cfg;
    this.t += dt;
    const mult = this.rush ? c.rushFactor : 1;
    for (const st of this.stations) {
      st.wf = Math.min(120, st.wf + c.arrivalRate * st.rate * mult * dt);
      st.waiting = Math.floor(st.wf);
      this.waitIntegral += st.waiting * dt;
    }
    const ord = this.ordered();
    const n = ord.length;
    ord.forEach((b, i) => {
      const lead = ord[(i + 1) % n];
      b._distFront = n > 1 ? ((lead.s - b.s + c.L) % c.L) || c.L : c.L;
    });
    for (const b of ord) this.moveBus(b, dt);

    this._cvTimer += dt;
    if (this._cvTimer >= 10) { this._cvTimer = 0; this.cvHistory.push(this.headwayCV()); if (this.cvHistory.length > 120) this.cvHistory.shift(); }
  }

  moveBus(b, dt) {
    const c = this.cfg;
    if (b.broken > 0) { b.broken -= dt; b.state = 'broken'; if (b.broken <= 0) { b.state = 'moving'; this.log(`Bus ${b.id} back in service`); } return; }
    if (b.state === 'dwelling') {
      b.dwellLeft -= dt;
      if (b.dwellLeft <= 0) {
        const st = this.stations[b.at];
        const add = Math.max(0, Math.min(st.waiting, c.capacity - b.load));   // late arrivals board before departure
        b.load += add; st.wf = Math.max(0, st.wf - add); st.waiting = Math.floor(st.wf);
        b.state = 'moving'; b.holdActive = false; b.at = -1;
      }
      return;
    }
    // moving
    const vt = this.vNow();
    let ds = vt * dt;
    ds = Math.max(0, Math.min(ds, b._distFront - c.minGap));       // dedicated lane: no overtaking
    const nxt = this.nextIndex(b.s);
    const dNext = this.distTo(b, nxt);
    if (ds >= dNext - 1e-6) {                                       // reaches a station this step
      b.s = this.stations[nxt].s;
      if (b.skipNext) {
        b.skipNext = false; b.command = null; b.stationsSkipped++;
        b.s = (b.s + 0.5) % c.L;
        this.log(`Bus ${b.id} expressed past ${this.stations[nxt].name}`);
      } else this.arrive(b, nxt);
    } else b.s = (b.s + ds) % c.L;
    b.v = vt;
  }

  arrive(b, idx) {
    const st = this.stations[idx];
    const arrivalFeatures = { waiting: st.waiting, load: b.load, rush: this.rush ? 1 : 0, traffic: this.traffic };
    const alight = Math.round(b.load * this.cfg.alight);
    b.load -= alight;
    const board = Math.max(0, Math.min(st.waiting, this.cfg.capacity - b.load));
    b.load += board; st.wf = Math.max(0, st.wf - board); st.waiting = Math.floor(st.wf);
    b.state = 'dwelling'; b.at = idx;
    b.dwellLeft = trueDwell(arrivalFeatures, this.rng) + b.holdPending;
    b.holdActive = b.holdPending > 0;
    b.holdPending = 0; b.command = null;
  }

  // ── what the AI can see ─────────────────────────────────────────────────
  headwayCV() {
    const ord = this.ordered(); const n = ord.length;
    if (n < 2) return 0;
    const gaps = ord.map((b, i) => (((ord[(i + 1) % n].s - b.s + this.cfg.L) % this.cfg.L) || this.cfg.L));
    const m = gaps.reduce((a, g) => a + g, 0) / n;
    return Math.sqrt(gaps.reduce((a, g) => a + (g - m) ** 2, 0) / n) / m;
  }
  avgCV() { const h = this.cvHistory.slice(-30); return h.length ? h.reduce((a, v) => a + v, 0) / h.length : 0; }

  snapshot() {
    const c = this.cfg, ord = this.ordered(), n = ord.length;
    const info = new Map();
    ord.forEach((b, i) => {
      const lead = ord[(i + 1) % n], foll = ord[(i - 1 + n) % n];
      const dF = n > 1 ? (((lead.s - b.s + c.L) % c.L) || c.L) : c.L;
      const dB = n > 1 ? (((b.s - foll.s + c.L) % c.L) || c.L) : c.L;
      info.set(b.id, { dF, dB });
    });
    const vnow = this.vNow();
    const mult = this.rush ? c.rushFactor : 1;
    const window = this.windowS || 45;
    const buses = this.buses.map(b => {
      const { dF, dB } = info.get(b.id);
      const moving = b.state === 'moving';
      const nxt = moving ? this.nextIndex(b.s) : (b.at >= 0 ? (b.at + 1) % c.nStations : this.nextIndex(b.s));
      const dN = moving ? this.distTo(b, nxt) : this.spacing;
      const eta = dN / vnow + (moving ? 0 : b.dwellLeft);
      const st = this.stations[nxt];
      const projected = Math.min(120, Math.round(st.wf + c.arrivalRate * st.rate * mult * eta));
      return {
        id: b.id, state: b.state, injected: b.injected, hfS: dF / c.vRef, hbS: dB / c.vRef,
        nextStation: nxt, etaNext: eta, waitingNext: projected, loadPax: b.load, loadPct: (b.load / c.capacity) * 100,
        eligible: moving && !b.command && eta <= window, held: b.holdActive || b.holdPending > 0, skipping: b.skipNext, hasCommand: !!b.command
      };
    });
    const maxSt = this.stations.reduce((m, s) => (s.waiting > m.waiting ? s : m), this.stations[0]);
    return {
      t: this.t, rush: this.rush, traffic: this.traffic, buses,
      stations: this.stations.map(s => ({ id: s.id, waiting: s.waiting })), maxStation: maxSt.id,
      holds: buses.filter(b => b.held).length, skips: buses.filter(b => b.skipping).length,
      spares: this.spares, activeSpares: this.buses.filter(b => b.injected).length, lastInjectT: this.lastInjectT
    };
  }

  // ── commands from the inference engine ─────────────────────────────────
  apply(cmd) {
    if (cmd.type === 'HOLD') {
      const b = this.buses.find(x => x.id === cmd.busId); if (!b || b.command) return false;
      b.holdPending = cmd.sec; b.command = 'HOLD'; this.stats.holds++;
      this.log(`HOLD ${cmd.sec}s → Bus ${b.id}  (${cmd.rule})`); return true;
    }
    if (cmd.type === 'SKIP') {
      const b = this.buses.find(x => x.id === cmd.busId); if (!b || b.command) return false;
      b.skipNext = true; b.command = 'SKIP'; this.stats.skips++;
      this.log(`SKIP next stop → Bus ${b.id}  (${cmd.rule})`); return true;
    }
    if (cmd.type === 'INJECT') {
      if (this.spares < 1) return false;
      const st = this.stations[cmd.stationId];
      const b = this.addBus(st.s - 60, true); b.load = 0;
      this.spares--; this.lastInjectT = this.t; this.stats.injects++;
      this.log(`INJECT spare Bus ${b.id} at ${st.name}  (${cmd.rule})`); return true;
    }
    return false;
  }

  // ── user fault injection (the "break it" buttons) ─────────────────────
  forceBunching(count = 1) {
    const ord = this.ordered().filter(b => b.state === 'moving' || b.state === 'dwelling');
    if (ord.length < 3) return;
    const i = Math.floor(this.rng() * ord.length);
    const leader = ord[(i + 1) % ord.length];
    let prev = leader;
    for (let k = 0; k < count; k++) {
      const b = ord[((i - k) % ord.length + ord.length) % ord.length];
      b.s = ((prev.s - 90) % this.cfg.L + this.cfg.L) % this.cfg.L;
      b.state = 'moving'; b.at = -1; b.command = null; b.holdPending = 0; b.holdActive = false;
      prev = b;
    }
    this.log(count > 1 ? 'FAULT: 3-bus convoy created' : 'FAULT: bunching forced');
  }
  breakDown(seconds = 90) {
    const mv = this.buses.filter(b => b.state === 'moving' && !b.broken);
    if (!mv.length) return;
    const b = mv[Math.floor(this.rng() * mv.length)];
    b.broken = seconds; b.state = 'broken'; this.log(`FAULT: Bus ${b.id} broke down for ${seconds}s`);
  }
}
