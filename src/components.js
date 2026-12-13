// ─────────────────────────────────────────────────────────────────────────────
// components.js — A-Frame ECS layer (the 3D "toy world" + XAI board).
//   brt-world  : orchestrates simulation ↔ worker ↔ 3D scene, owns the controls
//   brt-bus    : one bus entity; the AI's commands change its look & state
//   brt-station: platform with a live crowd bar
//   xai-board  : floating 3D panel that draws the REAL ML + rule trace
//   face-camera: keeps text labels readable
// This file contains NO reasoning: all decisions come from InferenceEngine
// (running in worker.js). It only draws what the engine returned.
// ─────────────────────────────────────────────────────────────────────────────
import { Simulation } from './Simulation.js';

const THREE = AFRAME.THREE;
const R = 9;                         // ring radius (world units)
const COLORS = {
  ground: 0x0f1a24, road: 0x2a3036, platform: 0xe8dfc8, canopy: 0x3b4c5c,
  bus: 0x2c7be5, hold: 0xf2b134, skip: 0x8e7cf0, inject: 0x2fb5a0, broken: 0xe0533d
};

// ── helpers ──────────────────────────────────────────────────────────────────
function makeLabel(text, { w = 2.4, h = 0.6, px = 256, color = '#ffffff', bg = 'rgba(8,14,20,0.72)' } = {}) {
  const cv = document.createElement('canvas');
  cv.width = px; cv.height = Math.round(px * h / w);
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w, h),
    new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, toneMapped: false }));
  const set = (t, c = color) => {
    const g = cv.getContext('2d');
    g.clearRect(0, 0, cv.width, cv.height);
    g.fillStyle = bg; g.beginPath(); g.roundRect(2, 2, cv.width - 4, cv.height - 4, 14); g.fill();
    g.fillStyle = c; g.font = `600 ${Math.round(cv.height * 0.52)}px "Segoe UI", Helvetica, Arial, sans-serif`;
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(t, cv.width / 2, cv.height / 2 + 2);
    tex.needsUpdate = true;
  };
  set(text);
  return { mesh, set };
}

const polar = (s, L, r = R) => {
  const th = (2 * Math.PI * s) / L;
  return { x: r * Math.cos(th), z: r * Math.sin(th), yaw: Math.atan2(-Math.cos(th), -Math.sin(th)) };
};

// ── face-camera ──────────────────────────────────────────────────────────────
AFRAME.registerComponent('face-camera', {
  init() { this.v = new THREE.Vector3(); },
  tick() {
    const cam = this.el.sceneEl.camera;
    if (!cam) return;
    cam.getWorldPosition(this.v);
    this.el.object3D.lookAt(this.v);
  }
});

// ── brt-station ──────────────────────────────────────────────────────────────
AFRAME.registerComponent('brt-station', {
  schema: { name: { default: '' }, waiting: { default: 0 }, max: { default: 60 } },
  init() {
    const g = new THREE.Group();
    const plat = new THREE.Mesh(new THREE.BoxGeometry(3.2, 0.18, 1.3), new THREE.MeshStandardMaterial({ color: COLORS.platform }));
    plat.position.y = 0.09;
    const roof = new THREE.Mesh(new THREE.BoxGeometry(3.0, 0.08, 1.1), new THREE.MeshStandardMaterial({ color: COLORS.canopy }));
    roof.position.y = 1.5;
    g.add(plat, roof);
    for (const x of [-1.4, 1.4]) {
      const p = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 1.4, 8), new THREE.MeshStandardMaterial({ color: 0x8aa0b4 }));
      p.position.set(x, 0.8, 0.45); g.add(p);
    }
    const barGeo = new THREE.BoxGeometry(0.55, 1, 0.55); barGeo.translate(0, 0.5, 0);
    this.bar = new THREE.Mesh(barGeo, new THREE.MeshStandardMaterial({ color: 0x2fb5a0, emissive: 0x112211 }));
    this.bar.position.set(0, 0.18, -0.2);
    g.add(this.bar);
    this.label = makeLabel(this.data.name, { w: 3.0, h: 0.62, px: 384 });
    this.label.mesh.position.set(0, 2.3, 0);
    const lab = new THREE.Group(); lab.add(this.label.mesh); this.labGroup = lab; g.add(lab);
    this.el.setObject3D('station', g);
    this.col = new THREE.Color();
  },
  tick() {   // billboard just the label
    const cam = this.el.sceneEl.camera; if (!cam) return;
    cam.getWorldPosition(this._v || (this._v = new THREE.Vector3()));
    this.label.mesh.lookAt(this._v);
  },
  update() {
    const d = this.data, f = Math.min(1, d.waiting / d.max);
    this.bar.scale.y = Math.max(0.05, f * 2.6);
    this.col.setHSL(0.36 - 0.36 * f, 0.75, 0.5);
    this.bar.material.color.copy(this.col);
    this.label.set(`${d.name} · ${d.waiting}`, f > 0.65 ? '#ff9a85' : '#ffffff');
  }
});

// ── brt-bus ──────────────────────────────────────────────────────────────────
AFRAME.registerComponent('brt-bus', {
  schema: { id: { default: 0 }, status: { default: 'normal' }, load: { default: 0 }, selected: { default: false }, injected: { default: false } },
  init() {
    const g = new THREE.Group();
    const mat = () => new THREE.MeshStandardMaterial({ color: COLORS.bus, roughness: 0.5 });
    this.mats = [mat(), mat()];
    const a = new THREE.Mesh(new THREE.BoxGeometry(1.5, 0.75, 0.8), this.mats[0]); a.position.set(-0.85, 0.55, 0);
    const b = new THREE.Mesh(new THREE.BoxGeometry(1.5, 0.75, 0.8), this.mats[1]); b.position.set(0.85, 0.55, 0);
    const joint = new THREE.Mesh(new THREE.BoxGeometry(0.25, 0.6, 0.7), new THREE.MeshStandardMaterial({ color: 0x151b22 })); joint.position.set(0, 0.5, 0);
    const win = new THREE.Mesh(new THREE.BoxGeometry(3.1, 0.22, 0.82), new THREE.MeshStandardMaterial({ color: 0xbfe3ff, emissive: 0x3a5a78 })); win.position.set(0, 0.68, 0);
    this.loadBar = new THREE.Mesh(new THREE.BoxGeometry(3.0, 0.07, 0.3), new THREE.MeshBasicMaterial({ color: 0xffffff }));
    this.loadBar.position.set(0, 1.0, 0);
    this.ring = new THREE.Mesh(new THREE.RingGeometry(1.9, 2.1, 40), new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide }));
    this.ring.rotation.x = -Math.PI / 2; this.ring.position.y = 0.03; this.ring.visible = false;
    g.add(a, b, joint, win, this.loadBar, this.ring);
    this.label = makeLabel(`B${this.data.id}`, { w: 1.1, h: 0.5, px: 192 });
    this.label.mesh.position.set(0, 1.9, 0);
    g.add(this.label.mesh);
    this.el.setObject3D('bus', g);
    this.col = new THREE.Color();
  },
  tick() {
    const cam = this.el.sceneEl.camera; if (!cam) return;
    cam.getWorldPosition(this._v || (this._v = new THREE.Vector3()));
    this.label.mesh.lookAt(this._v);
  },
  update() {
    const d = this.data;
    const c = { normal: COLORS.bus, hold: COLORS.hold, skip: COLORS.skip, broken: COLORS.broken }[d.status] ?? COLORS.bus;
    this.col.setHex(d.injected && d.status === 'normal' ? COLORS.inject : c);
    this.mats.forEach(m => m.color.copy(this.col));
    const f = Math.max(0.02, d.load);
    this.loadBar.scale.x = f;
    this.loadBar.material.color.setHSL(0.36 - 0.36 * f, 0.8, 0.55);
    this.ring.visible = d.selected;
    const tag = d.status === 'hold' ? ' HOLD' : d.status === 'skip' ? ' SKIP' : d.status === 'broken' ? ' DOWN' : '';
    this.label.set(`B${d.id}${tag}`, d.status === 'normal' ? '#ffffff' : '#ffd88a');
  }
});

// ── xai-board : the floating explanation panel ───────────────────────────────
AFRAME.registerComponent('xai-board', {
  schema: { width: { default: 20 } },
  init() {
    this.W = 1400; this.H = 900;
    const cv = document.createElement('canvas'); cv.width = this.W; cv.height = this.H;
    this.cv = cv; this.g = cv.getContext('2d');
    this.tex = new THREE.CanvasTexture(cv); this.tex.colorSpace = THREE.SRGBColorSpace; this.tex.anisotropy = 8;
    const w = this.data.width;
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w, w * this.H / this.W),
      new THREE.MeshBasicMaterial({ map: this.tex, toneMapped: false, side: THREE.DoubleSide }));
    this.el.setObject3D('mesh', mesh);
    this.draw(null);
  },

  // small drawing helpers
  T(s, x, y, o = {}) {
    const g = this.g; const size = o.size || 21;
    g.font = `${o.bold ? '700 ' : ''}${size}px ${o.head ? '"Segoe UI", Helvetica, Arial, sans-serif' : 'Consolas, Menlo, "Courier New", monospace'}`;
    g.fillStyle = o.color || '#dfe8ef'; g.textAlign = o.align || 'left'; g.textBaseline = 'alphabetic';
    let t = String(s);
    if (o.max) { while (t.length > 3 && g.measureText(t).width > o.max) t = t.slice(0, -2); if (t !== String(s)) t += '…'; }
    g.fillText(t, x, y);
  },
  panel(x, y, w, h, title, accent = '#f2b134') {
    const g = this.g;
    g.fillStyle = '#121f2b'; g.beginPath(); g.roundRect(x, y, w, h, 10); g.fill();
    g.fillStyle = accent; g.fillRect(x, y + 10, 5, 26);
    this.T(title, x + 16, y + 31, { head: true, bold: true, size: 22, color: accent });
  },

  draw(d) {
    const g = this.g, W = this.W, H = this.H;
    g.fillStyle = '#0a121a'; g.fillRect(0, 0, W, H);
    const AM = '#f2b134', TE = '#2fb5a0', RE = '#ff7a64', VI = '#a99bff', DIM = '#7f93a6';

    // header
    this.T('XAI TRACE BOARD', 20, 40, { head: true, bold: true, size: 32, color: '#ffffff' });
    if (!d || !d.latest) {
      this.T(d && d.status ? d.status : 'Waiting for the reasoning engine…', 20, 90, { head: true, size: 24, color: DIM });
      this.tex.needsUpdate = true; return;
    }
    const L = d.latest, sel = L.buses[d.selectedId];
    if (!sel) { this.tex.needsUpdate = true; return; }
    const st = d.stationName;
    this.T(`Bus ${sel.id} → ${st} · ETA ${Math.round(sel.eta)} s · ${d.pinned ? 'pinned' : 'auto'}`, 330, 38, { head: true, size: 22, color: '#bcd0e0' });
    this.T(`${d.mode} · ${L.ms} ms · controller ${d.controllerOn ? 'ACTING' : 'ADVISORY'}`, W - 20, 38, { align: 'right', size: 17, color: d.controllerOn ? TE : RE });

    // ── A: ML guesser ─────────────────────────────────────────────────────
    this.panel(20, 56, 440, 330, '1  ML GUESSER · linear regression', AM);
    this.T(`${sel.ml.dwell.toFixed(1)} s`, 36, 134, { head: true, bold: true, size: 52, color: '#ffffff' });
    this.T('dwell at next stop', 200, 112, { size: 18, color: DIM });
    this.T(`average stop ${sel.ml.baseline.toFixed(1)} s`, 200, 134, { size: 18, color: DIM });
    const mx = Math.max(12, ...sel.ml.contrib.map(c => Math.abs(c.value)));
    const cx = 300, scale = 100 / mx;
    sel.ml.contrib.forEach((c, i) => {
      const y = 175 + i * 44, v = sel.ml.features[i].value;
      this.T(c.name, 36, y + 6, { size: 20 });
      this.T(String(v), 150, y + 6, { size: 18, color: DIM });
      g.fillStyle = '#233444'; g.fillRect(cx - 100, y - 12, 200, 24);
      g.fillStyle = c.value >= 0 ? AM : TE;
      const w = c.value * scale; g.fillRect(w >= 0 ? cx : cx + w, y - 12, Math.abs(w), 24);
      this.T(`${c.value >= 0 ? '+' : ''}${c.value.toFixed(1)}s`, 418, y + 6, { align: 'right', size: 19 });
    });
    this.T('importance: ' + sel.ml.importance.map(i => `${i.name} ${(i.value * 100).toFixed(0)}%`).join(' · '), 36, 362, { size: 15, color: DIM, max: 410 });
    this.T(`test R²=${d.info.metrics.test.r2.toFixed(3)}  MAE=${d.info.metrics.test.mae.toFixed(2)}s`, 36, 380, { size: 15, color: DIM });

    // ── B: fuzzy inputs + facts ───────────────────────────────────────────
    this.panel(475, 56, 450, 330, '2  FUZZY INPUTS → FACTS', VI);
    const names = ['headway_front', 'headway_back', 'crowd', 'load', 'pred_dwell', 'traffic'];
    names.forEach((n, i) => {
      const y = 82 + 28 + i * 31, v = sel.inputs[n];
      this.T(n, 491, y, { size: 19 });
      this.T(`${v.value}`, 665, y, { size: 19, color: '#ffffff' });
      this.T(v.set, 745, y, { size: 19, color: VI });
      g.fillStyle = '#233444'; g.fillRect(830, y - 15, 80, 16);
      g.fillStyle = VI; g.fillRect(830, y - 15, 80 * v.mu, 16);
    });
    this.T('beliefs (CF):', 491, 322, { size: 18, color: DIM });
    const facts = sel.facts.length ? sel.facts.map(f => `${f.name}${f.isDefault ? '*' : ''} ${f.cf.toFixed(2)}`).join('  ') : '(none)';
    this.T(facts, 491, 346, { size: 18, max: 420, color: '#ffffff' });
    const rev = sel.revisions.length ? sel.revisions.join('; ') : (sel.retracted.length ? sel.retracted.map(r => `${r.fact} ✗ by ${r.rule}`).join('  ') : '* = default belief');
    this.T(rev, 491, 372, { size: 16, color: sel.retracted.length ? RE : DIM, max: 425 });

    // ── C: rules fired ────────────────────────────────────────────────────
    this.panel(940, 56, 440, 330, `3  RULES FIRED (${sel.fired.length})`, TE);
    const fr = [...sel.fired].sort((a, b) => b.eff - a.eff).slice(0, 9);
    fr.forEach((f, i) => {
      const y = 82 + 28 + i * 31, thn = f.then.action || (f.then.block ? '✋' + f.then.block : f.then.assert ? '+' + f.then.assert : '−' + f.then.retract);
      this.T(f.id, 956, y, { size: 19, bold: true, color: TE });
      this.T(`${f.truth.toFixed(2)}×${f.cf.toFixed(2)}=${f.eff.toFixed(2)}`, 1006, y, { size: 17, color: DIM });
      this.T(`P${f.priority} ${thn}${f.then.sec ? ' ' + f.then.sec + 's' : ''}`, 1150, y, { size: 18, max: 225 });
    });
    if (!fr.length) this.T('no rule above the α-cut', 956, 120, { size: 19, color: DIM });

    // ── D: conflict resolution ────────────────────────────────────────────
    this.panel(20, 400, 690, 250, '4  CONFLICT RESOLUTION → CSP → COMMAND', RE);
    const dc = sel.decision; let y = 460;
    const ranked = dc.ranked.map(c => `${c.rule}:${c.type}${c.sec ? c.sec : ''}(P${c.priority},${c.eff.toFixed(2)})`).join('  ');
    this.T('candidates: ' + (ranked || '—'), 36, y, { size: 18, max: 650 }); y += 27;
    if (dc.vetoes.length) { this.T('VETO: ' + dc.vetoes.map(v => `${v.rule}:${v.type} ✗ by ${v.by}(P${v.byPriority})`).join('  '), 36, y, { size: 18, color: RE, max: 650 }); y += 27; }
    dc.csp.slice(0, 2).forEach(c => {
      this.T(`CSP ${c.rule}: ` + c.checks.map(k => `${k.pass ? '✓' : '✗'}${k.id}`).join(' ') + (c.ok ? ' → pass' : ' → REJECTED'), 36, y, { size: 18, color: c.ok ? TE : RE, max: 650 }); y += 27;
    });
    const ch = dc.chosen;
    g.fillStyle = ch && ch.type !== 'RELEASE' ? (d.controllerOn && sel.actionable ? '#3a2b0a' : '#1f2a36') : '#16222d';
    g.beginPath(); g.roundRect(36, 584, 658, 58, 8); g.fill();
    const label = !ch ? 'NO ACTION' : ch.type === 'RELEASE' ? 'RELEASE — no intervention' : `${ch.type}${ch.sec ? ' ' + ch.sec + ' s' : ''}  via ${ch.rule}`;
    this.T(label, 52, 624, { head: true, bold: true, size: 28, color: ch && ch.type !== 'RELEASE' ? AM : '#9fb3c4' });
    this.T(sel.actionable ? (d.controllerOn ? 'sent to the bus' : 'not applied (AI off)') : 'preview · not in window yet', 686, 620, { align: 'right', size: 15, color: DIM });

    // ── E: proof trace ────────────────────────────────────────────────────
    this.panel(725, 400, 655, 250, '5  PROOF TRACE · WHY / HOW', AM);
    const kindColor = { ASSERT: TE, RETRACT: RE, CASCADE: RE, PROPOSE: AM, BLOCK: VI, DEFEATED: RE, WITHDRAWN: RE };
    const why = Object.entries(sel.why).slice(0, 3).map(([v, rs]) => `${v}←${[...new Set(rs)].slice(0, 3).join('/')}`).join('  ');
    this.T('WHY read: ' + (why || '—'), 741, 458, { size: 16, color: DIM, max: 625 });
    sel.trace.slice(0, 7).forEach((t, i) => this.T(`${t.kind.padEnd(8)} ${t.text}`, 741, 486 + i * 22, { size: 16, color: kindColor[t.kind] || '#dfe8ef', max: 625 }));
    if (!sel.trace.length) this.T('(no rule fired for this bus)', 741, 490, { size: 18, color: DIM });

    // ── F: fleet ──────────────────────────────────────────────────────────
    this.panel(20, 664, 690, 220, '6  FLEET LEVEL', VI);
    const fl = L.fleet;
    this.T(`max gap ${fl.inputs.max_gap}s · max crowd ${fl.inputs.max_crowd} · spares ${fl.inputs.spares} · traffic ${fl.inputs.traffic}`, 36, 718, { size: 18, max: 650 });
    this.T('beliefs: ' + (fl.facts.map(f => `${f.name}${f.isDefault ? '*' : ''} ${f.cf.toFixed(2)}`).join('  ') || '(none)') + (fl.revisions.length ? '   ✗ ' + fl.revisions.join('; ') : ''), 36, 745, { size: 18, max: 650, color: fl.revisions.length ? RE : '#ffffff' });
    const fc = fl.decision.chosen;
    this.T('fleet decision: ' + (fc ? `${fc.type} via ${fc.rule}` : 'none') + (fl.decision.vetoes.length ? `   veto ${fl.decision.vetoes.map(v => v.by).join(',')}` : ''), 36, 772, { size: 18, color: fc && fc.type === 'INJECT' ? AM : '#ffffff', max: 650 });
    this.T(`evenness (headway CV)  now ${d.cvNow.toFixed(2)} · avg ${d.cvAvg.toFixed(2)}   (lower = more even)`, 36, 806, { size: 19, color: d.cvNow > 0.5 ? RE : TE, bold: true });
    this.T(`commands so far: ${d.stats.holds} holds · ${d.stats.skips} skips · ${d.stats.injects} injects`, 36, 834, { size: 18, color: DIM });
    this.T(`KB: ${d.info.ruleCount} rules · train ${d.info.nTrain} / test ${d.info.nTest} · bucket accuracy ${(d.info.confusion.accuracy * 100).toFixed(0)}%`, 36, 862, { size: 16, color: DIM });

    // ── G: event log ──────────────────────────────────────────────────────
    this.panel(725, 664, 655, 220, '7  EVENT LOG', TE);
    d.events.slice(0, 7).forEach((e, i) => this.T(`${String(Math.round(e.t)).padStart(5)}s  ${e.text}`, 741, 722 + i * 24, { size: 17, max: 625, color: e.text.startsWith('FAULT') ? RE : '#dfe8ef' }));

    this.tex.needsUpdate = true;
  }
});

// ── Bridge: page ↔ Web Worker (with main-thread fallback) ───────────────────
class Bridge {
  constructor(kb, onReady, onResult) { this.kb = kb; this.onReady = onReady; this.onResult = onResult; this.busy = false; this.ready = false; this.mode = 'starting'; }
  start() {
    try {
      this.worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
      this.mode = 'web worker';
      this.worker.onmessage = (e) => {
        const m = e.data;
        if (m.type === 'ready') { this.ready = true; clearTimeout(this.to); this.onReady(m.info, this.mode); }
        else if (m.type === 'result') { this.busy = false; this.onResult(m.result); }
      };
      this.worker.onerror = (ev) => { if (!this.ready) { console.warn('Worker failed → fallback', ev.message); this.fallback(); } };
      this.worker.postMessage({ type: 'init', kb: this.kb });
      this.to = setTimeout(() => { if (!this.ready) this.fallback(); }, 4000);
    } catch (err) { console.warn(err); this.fallback(); }
  }
  async fallback() {
    if (this.ready) return;
    try { this.worker && this.worker.terminate(); } catch (_) {}
    this.worker = null;
    const { bootEngine } = await import('./EngineHost.js');
    this.host = bootEngine(this.kb);
    this.mode = 'main thread (fallback)'; this.ready = true;
    this.onReady(this.host.info, this.mode);
  }
  request(snapshot) {
    this.busy = true;
    if (this.worker) this.worker.postMessage({ type: 'tick', snapshot });
    else { const r = this.host.engine.evaluate(snapshot); this.busy = false; this.onResult(r); }
  }
}

// ── brt-world ────────────────────────────────────────────────────────────────
AFRAME.registerComponent('brt-world', {
  init() {
    this.sim = new Simulation();
    this.timeScale = 6; this.paused = false; this.controllerOn = true;
    this.latest = null; this.selectedId = null; this.pinned = false; this.lastActedId = null;
    this.busEls = new Map(); this.sendTimer = 0; this.hudTimer = 0; this.uiTimer = 0; this.ready = false;
    this.status = 'Loading knowledge base…';
    this.buildStatic();
    this.bindUI();
    fetch('kb.json').then(r => r.json()).then(kb => {
      this.kb = kb; this.sim.windowS = kb.constraints.decision_window_s;
      this.bridge = new Bridge(kb, (info, mode) => { this.info = info; this.mode = mode; this.ready = true; this.hud.draw(this.hudData()); this.setStatus(`ready · ${mode}`); },
                                    (res) => this.onResult(res));
      this.bridge.start();
      this.status = 'Training ML model + starting engine…';
    }).catch(err => { this.status = 'Could not load kb.json — run through a local server (Live Server), not file://'; console.error(err); this.setStatus(this.status); });
  },

  buildStatic() {
    const root = this.el.object3D, L = this.sim.cfg.L;
    const ground = new THREE.Mesh(new THREE.CircleGeometry(16, 64), new THREE.MeshStandardMaterial({ color: COLORS.ground }));
    ground.rotation.x = -Math.PI / 2; ground.position.y = -0.02; root.add(ground);
    const road = new THREE.Mesh(new THREE.RingGeometry(R - 1.1, R + 1.1, 120), new THREE.MeshStandardMaterial({ color: COLORS.road, side: THREE.DoubleSide }));
    road.rotation.x = -Math.PI / 2; root.add(road);
    const dash = new THREE.MeshBasicMaterial({ color: 0xd9c46a });
    for (let i = 0; i < 72; i++) {
      const p = polar((i * L) / 72, L);
      const m = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.01, 0.07), dash);
      m.position.set(p.x, 0.012, p.z); m.rotation.y = p.yaw; root.add(m);
    }
    // stations
    this.stationEls = [];
    this.sim.stations.forEach(s => {
      const p = polar(s.s, L, R + 2.2);
      const el = document.createElement('a-entity');
      el.setAttribute('brt-station', { name: s.name, waiting: s.waiting });
      el.object3D.position.set(p.x, 0, p.z); el.object3D.rotation.y = p.yaw;
      this.el.appendChild(el); this.stationEls.push({ el, last: -1 });
    });
    // depot in the middle
    const depot = new THREE.Mesh(new THREE.BoxGeometry(3.4, 0.9, 2.4), new THREE.MeshStandardMaterial({ color: 0x33485b }));
    depot.position.y = 0.45; root.add(depot);
    this.depotLabel = makeLabel('DEPOT · spares 2', { w: 3.4, h: 0.7, px: 384 });
    this.depotLabel.mesh.position.set(0, 1.6, 0); this.depotGroup = new THREE.Group(); this.depotGroup.add(this.depotLabel.mesh); root.add(this.depotGroup);
    // XAI board
    this.boardEl = document.createElement('a-entity');
    this.boardEl.setAttribute('xai-board', { width: 19 });
    this.boardEl.object3D.position.set(-17.5, 8, 0); this.boardEl.object3D.rotation.y = THREE.MathUtils.degToRad(30);
    this.el.appendChild(this.boardEl);
    this.boardHome = { p: this.boardEl.object3D.position.clone(), r: this.boardEl.object3D.rotation.clone() };
    this.reading = false;
    this.hud = { draw: (d) => { const c = this.boardEl.components['xai-board']; if (c) c.draw(d); } };
    this._cv = new THREE.Vector3(); this._cq = new THREE.Quaternion();
  },

  hudData() {
    if (!this.latest) return { latest: null, status: this.status };
    const id = this.selectedId;
    const b = this.sim.buses.find(x => x.id === id);
    const nxt = b ? (b.state === 'moving' ? this.sim.nextIndex(b.s) : (b.at + 1) % this.sim.cfg.nStations) : 0;
    return {
      latest: this.latest, selectedId: id, pinned: this.pinned, stationName: this.sim.stations[nxt].name,
      info: this.info, mode: this.mode, controllerOn: this.controllerOn, stats: this.sim.stats, events: this.sim.events,
      cvNow: this.sim.headwayCV(), cvAvg: this.sim.avgCV()
    };
  },

  onResult(res) {
    this.latest = res;
    if (this.controllerOn) for (const c of res.commands) { if (this.sim.apply(c) && c.busId) this.lastActedId = c.busId; }
    if (!this.pinned || !res.buses[this.selectedId]) {
      let id = null;
      if (this.lastActedId && res.buses[this.lastActedId]) id = this.lastActedId;
      else {
        const act = Object.values(res.buses).filter(b => b.actionable).sort((a, b) => a.eta - b.eta)[0];
        id = act ? act.id : Object.values(res.buses).sort((a, b) => a.eta - b.eta)[0].id;
      }
      this.selectedId = id;
    }
    this.hudDirty = true;
  },

  select(id) { this.selectedId = id; this.pinned = true; this.hudDirty = true; },

  ensureBusEl(b) {
    let e = this.busEls.get(b.id);
    if (e) return e;
    const el = document.createElement('a-entity');
    el.classList.add('clickable');
    el.setAttribute('brt-bus', { id: b.id, injected: b.injected, status: 'normal', load: b.load / this.sim.cfg.capacity });
    el.addEventListener('click', () => this.select(b.id));
    this.el.appendChild(el);
    e = { el, key: '' };
    this.busEls.set(b.id, e);
    const rc = this.el.sceneEl.components.raycaster; if (rc && rc.refreshObjects) setTimeout(() => rc.refreshObjects(), 50);
    return e;
  },

  syncVisuals() {
    const sim = this.sim, L = sim.cfg.L;
    for (const b of sim.buses) {
      const e = this.ensureBusEl(b);
      const p = polar(b.s, L);
      e.el.object3D.position.set(p.x, 0, p.z); e.el.object3D.rotation.y = p.yaw;
      const status = b.state === 'broken' ? 'broken' : (b.holdActive || b.holdPending > 0) ? 'hold' : b.skipNext ? 'skip' : 'normal';
      const load = Math.round((b.load / sim.cfg.capacity) * 20) / 20, sel = b.id === this.selectedId;
      const key = `${status}|${load}|${sel}`;
      if (key !== e.key) { e.key = key; e.el.setAttribute('brt-bus', { id: b.id, status, load, selected: sel, injected: b.injected }); }
    }
    sim.stations.forEach((s, i) => {
      const e = this.stationEls[i];
      if (e.last !== s.waiting) { e.last = s.waiting; e.el.setAttribute('brt-station', 'waiting', s.waiting); }
    });
    if (this._spares !== sim.spares) { this._spares = sim.spares; this.depotLabel.set(`DEPOT · spares ${sim.spares}`); }
  },

  tick(time, dtMs) {
    const real = Math.min(dtMs / 1000, 0.05);
    this.depotGroup.lookAt(this.el.sceneEl.camera ? this.el.sceneEl.camera.getWorldPosition(this._cv) : this._cv);
    if (this.reading) this.placeReadingBoard();
    if (this.ready && !this.paused) {
      let rem = real * this.timeScale;
      while (rem > 0) { const d = Math.min(0.25, rem); this.sim.step(d); rem -= d; }
      this.sendTimer += real;
      if (this.sendTimer >= 0.5 && !this.bridge.busy) { this.sendTimer = 0; this.bridge.request(this.sim.snapshot()); }
    }
    this.syncVisuals();
    this.hudTimer += real;
    if (this.hudTimer >= 0.25 && this.hudDirty) { this.hudTimer = 0; this.hudDirty = false; this.hud.draw(this.hudData()); }
    this.uiTimer += real;
    if (this.uiTimer >= 0.5) { this.uiTimer = 0; this.updateReadout(); }
  },

  placeReadingBoard() {
    const cam = this.el.sceneEl.camera; if (!cam) return;
    const o = this.boardEl.object3D;
    cam.getWorldPosition(this._cv); cam.getWorldQuaternion(this._cq);
    const dir = new THREE.Vector3(0, 0, -1).applyQuaternion(this._cq);
    o.position.copy(this._cv).addScaledVector(dir, 9.5);
    o.quaternion.copy(this._cq);
  },
  toggleReading() {
    this.reading = !this.reading;
    const o = this.boardEl.object3D;
    if (!this.reading) { o.position.copy(this.boardHome.p); o.rotation.copy(this.boardHome.r); }
    const b = document.getElementById('btn-read'); if (b) b.textContent = this.reading ? 'Back to scene (H)' : 'Read the board (H)';
    document.body.classList.toggle('reading', this.reading);
  },

  // ── DOM control panel ───────────────────────────────────────────────────
  setStatus(t) { const e = document.getElementById('status'); if (e) e.textContent = t; },
  updateReadout() {
    const e = document.getElementById('readout'); if (!e) return;
    const s = this.sim;
    e.textContent = `t ${Math.round(s.t)}s · buses ${s.buses.length} · spares ${s.spares} · evenness now ${s.headwayCV().toFixed(2)} / avg ${s.avgCV().toFixed(2)}`;
  },
  bindUI() {
    const $ = id => document.getElementById(id), on = (id, fn) => { const e = $(id); if (e) e.addEventListener('click', fn); };
    on('btn-bunch', () => { this.sim.forceBunching(1); this.hudDirty = true; });
    on('btn-convoy', () => { this.sim.forceBunching(2); this.hudDirty = true; });
    on('btn-break', () => { this.sim.breakDown(90); this.hudDirty = true; });
    on('btn-rush', () => { this.sim.rush = !this.sim.rush; $('btn-rush').textContent = this.sim.rush ? 'Rush hour: ON' : 'Rush hour: OFF'; $('btn-rush').classList.toggle('on', this.sim.rush); });
    on('btn-ctrl', () => { this.controllerOn = !this.controllerOn; $('btn-ctrl').textContent = this.controllerOn ? 'AI controller: ON' : 'AI controller: OFF'; $('btn-ctrl').classList.toggle('on', this.controllerOn); this.hudDirty = true; });
    on('btn-pause', () => { this.paused = !this.paused; $('btn-pause').textContent = this.paused ? 'Resume (Space)' : 'Pause (Space)'; });
    on('btn-auto', () => { this.pinned = false; this.hudDirty = true; });
    on('btn-read', () => this.toggleReading());
    on('btn-reset', () => {
      for (const { el } of this.busEls.values()) el.parentNode && el.parentNode.removeChild(el);
      this.busEls.clear(); this.sim.reset(); this.latest = null; this.lastActedId = null; this.selectedId = null; this.pinned = false; this._spares = -1;
      this.hud.draw(this.hudData());
    });
    const tr = $('rng-traffic'); if (tr) tr.addEventListener('input', () => { this.sim.traffic = tr.value / 100; $('lbl-traffic').textContent = (tr.value / 100).toFixed(2); });
    const sp = $('rng-speed'); if (sp) sp.addEventListener('input', () => { this.timeScale = +sp.value; $('lbl-speed').textContent = sp.value + '×'; });
    window.addEventListener('keydown', (ev) => {
      if (ev.target && ev.target.tagName === 'INPUT') return;
      if (ev.code === 'Space') { ev.preventDefault(); $('btn-pause').click(); }
      if (ev.key === 'h' || ev.key === 'H') this.toggleReading();
    });
  }
});

// Create the world once the scene is ready (components must be registered first).
const scene = document.querySelector('a-scene');
const spawn = () => { const w = document.createElement('a-entity'); w.setAttribute('brt-world', ''); scene.appendChild(w); };
if (scene.hasLoaded) spawn(); else scene.addEventListener('loaded', spawn);
