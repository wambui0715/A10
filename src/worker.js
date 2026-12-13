// worker.js — runs ML training + inference OFF the main thread so the 3D
// scene keeps its frame rate. Talks to the page with plain-data messages only
// (a Worker cannot touch the DOM or A-Frame).
import { bootEngine } from './EngineHost.js';

let host = null;

self.onmessage = (e) => {
  const m = e.data;
  if (m.type === 'init') {
    host = bootEngine(m.kb);
    self.postMessage({ type: 'ready', info: host.info });
  } else if (m.type === 'tick' && host) {
    self.postMessage({ type: 'result', result: host.engine.evaluate(m.snapshot) });
  }
};
