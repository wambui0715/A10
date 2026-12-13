# Nairobi BRT Headway Controller — COM 316 Assignment 2 (Case A10)

A client-side neuro-symbolic AI in the browser: a **linear-regression** dwell-time predictor feeds a **fuzzy forward-chaining rule engine** (33 rules, certainty factors, non-monotonic belief revision, conflict resolution, CSP safety limits). It issues HOLD / SKIP / INJECT commands to buses in a 3D A-Frame corridor and explains every decision on a floating XAI board.

## Run it
1. Open the `brt-twin` folder in VS Code (File → Open Folder).
2. Right-click `index.html` → **Open with Live Server** (or run `python -m http.server 8000` in the folder and open http://localhost:8000).
3. Use Chrome or Edge. `vendor/aframe.min.js` is bundled, so it works offline.
4. Tests: `node tests/run_tests.js` (24 test cases; copy the output into the report).

## Files = modules
| File | Role | Explain it as |
|---|---|---|
| `src/Dataset.js` | synthetic telemetry + "real" dwell physics | where the training data comes from |
| `src/MLModel.js` | linear regression (normal equations), MAE/R², confusion matrix | the **Guesser** |
| `kb.json` | 33 rules, fuzzy sets, CSP limits, ML hyper-parameters | the **Rule book** |
| `src/InferenceEngine.js` | forward chaining, CF, retraction, conflict resolution, CSP | the **Thinker** |
| `src/worker.js`, `src/EngineHost.js` | run ML + engine off the main thread | keeps 60 FPS |
| `src/Simulation.js` | the pretend corridor (buses, passengers, faults) | the **world** |
| `src/components.js`, `index.html` | A-Frame components + XAI board + controls | the **3D bridge** |

## Data flow (say this in the viva)
Simulation snapshot → **worker** → ML predicts dwell → fuzzify inputs → forward-chain rules (assert / retract / propose / block) → veto → priority → CF → specificity → CSP check → command → Simulation executes it → components change colour/state → XAI board shows the real trace.

## Conflict-resolution strategy (write exactly this)
1. **Safety veto:** a block rule with strictly higher priority (lower number) removes the proposal.  
2. **Priority** (1 = most important).  3. **Effective CF** (rule CF × truth).  4. **Specificity** (more conditions).  5. Rule id.  
Then the CSP (C1–C7) must accept the winner; otherwise the next candidate is tried.

## Safe live changes for the viva (edit `kb.json`, save, refresh)
| Change | Where | What you will see |
|---|---|---|
| Hold length | rule `R15` → `"sec": 45` → `20` | buses wait less at crowded stations |
| Rule certainty | `R18` `"cf"` 0.85 → 0.4 | convoy rule loses to ordinary holds |
| Priority | `R26` `"priority"` 2 → 4 | ML "long stop" no longer blocks holds |
| Fuzzy shape | `headway_front.short` `[0,0,70,130]` → `[0,0,100,160]` | bunching is detected earlier |
| CSP limit | `max_concurrent_holds` 2 → 1 | fewer simultaneous holds |
| ML hyper-parameter | `ml.ridge` 0.001 → 5, or `nSamples` 2000 → 50 | R² on the board changes |

## What the controls do
Force bunching / Make convoy / Break down a bus = fault injection. **AI controller OFF** shows the problem unfixed; the evenness number (headway CV, lower is better) is the metric. **H** brings the XAI board up close.
