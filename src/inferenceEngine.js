// ─────────────────────────────────────────────────────────────────────────────
// InferenceEngine.js — the "THINKER".
//   • Forward chaining over fuzzy + symbolic rules (kb.json)
//   • Fuzzy membership → truth value; conclusion CF = rule CF × truth (min of AND)
//   • Certainty-factor combination when two rules support the same fact
//   • Non-monotonic reasoning: default beliefs can be RETRACTED; dependants cascade
//   • Conflict resolution: (1) safety VETO  (2) priority  (3) CF  (4) specificity
//   • CSP check on the winning command (safety limits across the whole fleet)
//   • Fuses the ML prediction (pred_dwell) with the symbolic rules
//   • No DOM, no A-Frame: runs inside a Web Worker and returns plain data.
// ─────────────────────────────────────────────────────────────────────────────

// ── Fuzzy membership functions ───────────────────────────────────────────────
export function tri(x, a, b, c) {
  if (x <= a || x >= c) return 0;
  return x < b ? (x - a) / (b - a) : (c - x) / (c - b);
}
export function trap(x, a, b, c, d) {
  if (x < b) return b === a ? 1 : Math.max(0, (x - a) / (b - a));
  if (x <= c) return 1;
  if (d === c) return 1;
  return Math.max(0, (d - x) / (d - c));
}
function mu(def, x) { return def.type === 'tri' ? tri(x, ...def.p) : trap(x, ...def.p); }

// ── Certainty-factor combination (MYCIN style, CF ∈ [-1, 1]) ────────────────
export function combineCF(a, b) {
  if (a >= 0 && b >= 0) return a + b * (1 - a);
  if (a <= 0 && b <= 0) return a + b * (1 + a);
  return (a + b) / (1 - Math.min(Math.abs(a), Math.abs(b)));
}

const CMP = { '>=': (a, b) => a >= b, '<=': (a, b) => a <= b, '>': (a, b) => a > b, '<': (a, b) => a < b, '==': (a, b) => a === b };
const r2 = x => Math.round(x * 100) / 100;

export class InferenceEngine {
  constructor(kb, model) {
    this.kb = kb;
    this.model = model;
    this.th = kb.thresholds;
    this.cons = kb.constraints;
    // resolve "same_as" aliases
    this.vars = {};
    for (const [name, def] of Object.entries(kb.variables)) {
      this.vars[name] = def.same_as ? kb.variables[def.same_as] : def;
    }
    this.busRules = kb.rules.filter(r => r.scope === 'bus');
    this.fleetRules = kb.rules.filter(r => r.scope === 'fleet');
    this.prevDefaults = new Set();      // for reporting belief revision between ticks
  }

  memberships(varName, x) {
    const out = {};
    for (const [s, def] of Object.entries(this.vars[varName].sets)) out[s] = mu(def, x);
    return out;
  }

  // ── truth of an IF-part ────────────────────────────────────────────────────
  evalConds(conds, vals, wm) {
    let truth = 1;
    const deps = [], detail = [];
    for (const c of conds) {
      let m = 0, text = '';
      if (c.var) {
        const v = vals[c.var];
        m = this.memberships(c.var, v)[c.is] ?? 0;
        text = `${c.var}=${r2(v)} is ${c.is} (μ=${m.toFixed(2)})`;
      } else if (c.fact) {
        const f = wm.get(c.fact);
        m = f && f.cf > 0 ? f.cf : 0;
        if (f) deps.push(c.fact);
        text = `${c.fact} (CF=${m.toFixed(2)})`;
      } else if (c.num) {
        const v = vals[c.num];
        m = CMP[c.op](v, c.value) ? 1 : 0;
        text = `${c.num}=${v} ${c.op} ${c.value}`;
      }
      detail.push({ text, m: r2(m) });
      truth = Math.min(truth, m);
      if (m === 0) { truth = 0; break; }
    }
    return { truth, deps, detail };
  }

  // ── forward chaining for ONE subject (a bus, or the whole fleet) ───────────
  runChain(subject, rules, vals, seedFacts = new Map()) {
    const wm = new Map();                          // working memory: fact → {cf, supports, isDefault}
    for (const [k, v] of seedFacts) wm.set(k, { cf: v.cf, supports: [{ rule: v.rule, cf: v.cf, deps: [] }], isDefault: false });
    const retracted = new Map();                   // fact → rule that defeated it (cannot be re-asserted this tick)
    const cands = [], blocks = [], fired = [], trace = [], why = {};
    const done = new Set();
    const T = (kind, text) => trace.push({ kind, text });

    const recompute = f => { f.cf = f.supports.reduce((acc, s, i) => (i === 0 ? s.cf : combineCF(acc, s.cf)), 0); };
    const cascade = () => {                        // truth maintenance: drop conclusions that lost their premises
      let changed = true;
      while (changed) {
        changed = false;
        for (const [name, f] of [...wm]) {
          const keep = f.supports.filter(s => s.deps.every(d => wm.has(d)));
          if (keep.length !== f.supports.length) {
            changed = true;
            if (keep.length === 0) { wm.delete(name); T('CASCADE', `${name} withdrawn (its premise was retracted)`); }
            else { f.supports = keep; recompute(f); }
          }
        }
      }
    };

    for (let pass = 0; pass < 8; pass++) {
      let any = false;
      for (const r of rules) {
        if (done.has(r.id)) continue;
        const ev = this.evalConds(r.if, vals, wm);
        if (ev.truth < this.th.alpha_cut) continue;
        done.add(r.id); any = true;
        const eff = r.cf * ev.truth;
        const rec = { id: r.id, name: r.name, kind: r.kind, priority: r.priority, truth: r2(ev.truth), cf: r.cf, eff: r2(eff), detail: ev.detail, then: r.then };
        fired.push(rec);
        for (const c of r.if) if (c.var) (why[c.var] ||= []).push(r.id);
        const th = r.then;
        if (th.assert) {
          if (retracted.has(th.assert)) {
            T('DEFEATED', `${r.id}: ${th.assert} NOT asserted — already defeated by ${retracted.get(th.assert)}`);
          } else {
            const f = wm.get(th.assert) || { cf: 0, supports: [], isDefault: false };
            f.supports.push({ rule: r.id, cf: eff, deps: ev.deps });
            if (r.kind === 'default') f.isDefault = true;
            const before = f.supports.length > 1 ? f.cf : null;
            recompute(f); wm.set(th.assert, f);
            T('ASSERT', `${r.id}: ${th.assert} CF=${f.cf.toFixed(2)}` + (before !== null ? `  (combined ${before.toFixed(2)} ⊕ ${eff.toFixed(2)})` : `  (= ${r.cf} × ${ev.truth.toFixed(2)})`));
          }
        } else if (th.retract) {
          if (eff >= this.th.retract_min) {
            const had = wm.get(th.retract);
            retracted.set(th.retract, r.id);
            wm.delete(th.retract);
            T('RETRACT', `${r.id}: ${th.retract} RETRACTED (eff ${eff.toFixed(2)})${had ? '' : ' · pre-empted'}`);
            cascade();
          }
        } else if (th.action) {
          cands.push({ type: th.action, sec: th.sec, rule: r.id, name: r.name, eff, truth: ev.truth, priority: r.priority, spec: r.if.length, deps: ev.deps, command: th.action !== 'RELEASE' });
          T('PROPOSE', `${r.id}: ${th.action}${th.sec ? ' ' + th.sec + 's' : ''}  eff=${eff.toFixed(2)}  P${r.priority}`);
        } else if (th.block) {
          blocks.push({ action: th.block, rule: r.id, name: r.name, eff, priority: r.priority, deps: ev.deps });
          T('BLOCK', `${r.id}: ${th.block} forbidden  eff=${eff.toFixed(2)}  P${r.priority}`);
        }
      }
      if (!any) break;
    }
    cascade();
    // withdraw proposals/blocks whose premises were retracted
    const alive = x => x.deps.every(d => wm.has(d));
    const cOut = cands.filter(alive);
    for (const c of cands) if (!alive(c)) T('WITHDRAWN', `${c.rule}: ${c.type} proposal withdrawn (premise retracted)`);
    return { wm, fired, cands: cOut, blocks: blocks.filter(alive), trace, retracted, why };
  }

  // ── CSP: global safety limits on the chosen command ───────────────────────
  checkCSP(c, ctx, bus) {
    const k = this.cons, checks = [];
    const add = (id, pass, detail) => checks.push({ id, pass, detail });
    let sec = c.sec;
    if (c.type === 'HOLD') {
      if (sec > k.max_hold_s) { add('C1', true, `hold ${sec}s clamped to ${k.max_hold_s}s`); sec = k.max_hold_s; }
      else add('C1', true, `hold ${sec}s ≤ ${k.max_hold_s}s`);
      add('C2', ctx.holds < k.max_concurrent_holds, `holds in progress ${ctx.holds} < ${k.max_concurrent_holds}`);
      add('C3', bus.hbS >= k.min_follower_headway_s, `follower gap ${Math.round(bus.hbS)}s ≥ ${k.min_follower_headway_s}s`);
    } else if (c.type === 'SKIP') {
      add('C4', ctx.skips < k.max_concurrent_skips, `skips in progress ${ctx.skips} < ${k.max_concurrent_skips}`);
    } else if (c.type === 'INJECT') {
      add('C5', ctx.spares >= 1, `spare buses ${ctx.spares} ≥ 1`);
      add('C6', ctx.t - ctx.lastInjectT >= k.inject_cooldown_s, `cooldown ${Math.round(ctx.t - ctx.lastInjectT)}s ≥ ${k.inject_cooldown_s}s`);
      add('C7', ctx.activeSpares < k.max_active_spares, `active spares ${ctx.activeSpares} < ${k.max_active_spares}`);
    }
    return { ok: checks.every(x => x.pass), checks, sec };
  }

  // ── conflict resolution ────────────────────────────────────────────────────
  resolve(ch, ctx, bus, commit) {
    const th = this.th;
    const considered = ch.cands.filter(c => c.eff >= th.action_min);
    const vetoes = [], remaining = [];
    for (const c of considered) {
      const b = ch.blocks.find(b => b.action === c.type && b.eff >= th.veto_min && b.priority < c.priority);
      if (b) vetoes.push({ type: c.type, rule: c.rule, by: b.rule, byPriority: b.priority });
      else remaining.push(c);
    }
    // 2) priority (lower number first) 3) CF 4) specificity (more conditions) 5) id
    remaining.sort((a, b) => a.priority - b.priority || b.eff - a.eff || b.spec - a.spec || a.rule.localeCompare(b.rule));
    const csp = [];
    let chosen = null;
    for (const c of remaining) {
      if (!c.command) { chosen = { ...c }; break; }
      const v = this.checkCSP(c, ctx, bus);
      csp.push({ rule: c.rule, type: c.type, ok: v.ok, checks: v.checks });
      if (v.ok) { chosen = { ...c, sec: v.sec }; break; }
    }
    if (chosen && chosen.command && commit) {
      if (chosen.type === 'HOLD') ctx.holds++;
      if (chosen.type === 'SKIP') ctx.skips++;
      if (chosen.type === 'INJECT') { ctx.spares--; ctx.activeSpares++; ctx.lastInjectT = ctx.t; }
    }
    const strip = c => ({ rule: c.rule, type: c.type, sec: c.sec, eff: r2(c.eff), priority: c.priority });
    return { considered: considered.map(strip), vetoes, ranked: remaining.map(strip), csp, chosen: chosen ? strip(chosen) : null, command: chosen && chosen.command ? chosen : null };
  }

  // ── one reasoning cycle over a snapshot of the whole corridor ─────────────
  evaluate(snap) {
    const t0 = (typeof performance !== 'undefined' ? performance.now() : Date.now());
    const ctx = { holds: snap.holds, skips: snap.skips, spares: snap.spares, activeSpares: snap.activeSpares, lastInjectT: snap.lastInjectT, t: snap.t };
    const commands = [];
    const buses = {};
    const fleetSeed = new Map();
    const chains = new Map();
    const currentDefaults = new Set();

    // 1) ML + fuzzy inputs + forward chaining per bus
    for (const b of snap.buses) {
      const feats = [b.waitingNext, b.loadPax, snap.rush ? 1 : 0, snap.traffic];
      const dwell = this.model.predict(feats);
      const vals = { headway_front: b.hfS, headway_back: b.hbS, crowd: b.waitingNext, load: b.loadPct, pred_dwell: dwell, traffic: snap.traffic };
      const ch = this.runChain(`bus${b.id}`, this.busRules, vals);
      chains.set(b.id, { ch, vals, feats, dwell });
      for (const [name, f] of ch.wm) {
        if (name.startsWith('fleet_')) {
          const prev = fleetSeed.get(name);
          fleetSeed.set(name, { cf: prev ? combineCF(prev.cf, f.cf) : f.cf, rule: `bus${b.id}` });
        }
        if (f.isDefault) currentDefaults.add(`bus${b.id}:${name}`);
      }
    }

    // 2) conflict resolution + CSP per bus (soonest arrival first)
    const order = [...snap.buses].sort((a, b) => a.etaNext - b.etaNext);
    for (const b of order) {
      const { ch, vals, feats, dwell } = chains.get(b.id);
      const res = this.resolve(ch, ctx, b, b.eligible);
      if (b.eligible && res.command) {
        const c = res.command;
        commands.push(c.type === 'HOLD' ? { type: 'HOLD', busId: b.id, sec: c.sec, rule: c.rule }
                    : { type: 'SKIP', busId: b.id, rule: c.rule });
      }
      // belief-revision report (defaults held last tick, defeated now)
      const revisions = [];
      for (const key of this.prevDefaults) {
        const [subj, fact] = key.split(':');
        if (subj === `bus${b.id}` && ch.retracted.has(fact) && !ch.wm.has(fact))
          revisions.push(`${fact} revised → retracted by ${ch.retracted.get(fact)}`);
      }
      const tops = {};
      for (const v of Object.keys(vals)) {
        const m = this.memberships(v, vals[v]);
        const [s, x] = Object.entries(m).sort((p, q) => q[1] - p[1])[0];
        tops[v] = { value: r2(vals[v]), set: s, mu: r2(x) };
      }
      const imp = this.model.importance();
      buses[b.id] = {
        id: b.id, eta: r2(b.etaNext), actionable: !!b.eligible, inputs: tops,
        ml: { dwell: r2(dwell), features: this.model.names.map((n, i) => ({ name: n, value: r2(feats[i]) })),
              contrib: this.model.contributions(feats).map(c => ({ name: c.name, value: r2(c.value) })),
              importance: imp.map(i => ({ name: i.name, value: r2(i.value) })), baseline: r2(this.model.bias) },
        facts: [...ch.wm].map(([name, f]) => ({ name, cf: r2(f.cf), isDefault: f.isDefault })),
        retracted: [...ch.retracted].map(([fact, rule]) => ({ fact, rule })),
        fired: ch.fired.map(f => ({ id: f.id, name: f.name, kind: f.kind, priority: f.priority, truth: f.truth, cf: f.cf, eff: f.eff, detail: f.detail, then: f.then })),
        why: ch.why, revisions, trace: ch.trace,
        decision: { considered: res.considered, vetoes: res.vetoes, ranked: res.ranked, csp: res.csp, chosen: res.chosen }
      };
    }

    // 3) fleet-level reasoning (defaults, INJECT) — fed by facts that buses escalated
    const fvals = {
      max_gap: Math.max(0, ...snap.buses.map(b => b.hfS)),
      max_crowd: Math.max(0, ...snap.stations.map(s => s.waiting)),
      traffic: snap.traffic, spares: snap.spares
    };
    const fch = this.runChain('fleet', this.fleetRules, fvals, fleetSeed);
    for (const [name, f] of fch.wm) if (f.isDefault) currentDefaults.add(`fleet:${name}`);
    const fres = this.resolve(fch, ctx, null, true);
    if (fres.command && fres.command.type === 'INJECT') {
      commands.push({ type: 'INJECT', stationId: snap.maxStation, rule: fres.command.rule });
    }
    const fleetRevisions = [];
    for (const key of this.prevDefaults) {
      const [subj, fact] = key.split(':');
      if (subj === 'fleet' && fch.retracted.has(fact) && !fch.wm.has(fact)) fleetRevisions.push(`${fact} revised → retracted by ${fch.retracted.get(fact)}`);
    }
    this.prevDefaults = currentDefaults;

    const t1 = (typeof performance !== 'undefined' ? performance.now() : Date.now());
    return {
      t: snap.t, commands, buses,
      fleet: {
        inputs: { max_gap: r2(fvals.max_gap), max_crowd: fvals.max_crowd, traffic: fvals.traffic, spares: fvals.spares },
        facts: [...fch.wm].map(([name, f]) => ({ name, cf: r2(f.cf), isDefault: f.isDefault })),
        fired: fch.fired.map(f => ({ id: f.id, name: f.name, kind: f.kind, priority: f.priority, truth: f.truth, cf: f.cf, eff: f.eff, detail: f.detail, then: f.then })),
        trace: fch.trace, revisions: fleetRevisions,
        decision: { considered: fres.considered, vetoes: fres.vetoes, ranked: fres.ranked, csp: fres.csp, chosen: fres.chosen }
      },
      ms: r2(t1 - t0)
    };
  }
}
