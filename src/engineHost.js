// Boots ML training + the inference engine. Used by worker.js (normal path)
// and by the main-thread fallback if the browser can't run module workers.
import { InferenceEngine } from './InferenceEngine.js';
import { trainFromConfig } from './MLModel.js';

export function bootEngine(kb) {
  const tr = trainFromConfig(kb.ml);
  const engine = new InferenceEngine(kb, tr.model);
  const info = {
    metrics: tr.metrics, confusion: tr.confusion, nTrain: tr.nTrain, nTest: tr.nTest, trainMs: Math.round(tr.trainMs * 10) / 10,
    coef: tr.model.coefficients(), importance: tr.model.importance(), ruleCount: kb.rules.length
  };
  return { engine, info };
}
