# Appendix — Rule Table (generated from kb.json)

CF = certainty factor of the rule. Truth = min of the condition truths (fuzzy μ or fact CF). Conclusion CF = rule CF × truth. Priority: 1 = most important. Kind: default = non-monotonic assumption; override = retracts a belief; safety = veto; action = proposes a command; derive = intermediate fact.

| ID | Scope | Kind | P | CF | IF (all of) | THEN | Meaning |
|---|---|---|---|---|---|---|---|
| R01 | bus | default | 5 | 0.60 | headway_front is ok AND headway_back is ok | ASSERT on_schedule | Assume bus is on schedule |
| R02 | fleet | default | 5 | 0.60 | max_gap is ok | ASSERT service_normal | Assume service is normal |
| R03 | bus | derive | 4 | 0.80 | headway_front is short | ASSERT bunched | Bus too close to leader = bunched |
| R04 | bus | derive | 4 | 0.60 | headway_front is short AND pred_dwell is short | ASSERT bunched | Close to leader and ML says short stop = bunched |
| R05 | bus | derive | 4 | 0.80 | headway_back is short AND headway_front is long | ASSERT lagging | Big gap ahead + follower close = lagging |
| R06 | bus | derive | 4 | 0.55 | headway_front is long AND load is high | ASSERT lagging | Big gap ahead + full bus = lagging |
| R07 | bus | override | 3 | 0.90 | bunched | RETRACT on_schedule | Bunching defeats the on-schedule assumption |
| R08 | bus | override | 3 | 0.90 | lagging | RETRACT on_schedule | Lagging defeats the on-schedule assumption |
| R09 | fleet | override | 3 | 0.90 | max_gap is long | RETRACT service_normal | Wide gap defeats 'service normal' |
| R10 | fleet | override | 3 | 0.95 | max_gap is very_long | RETRACT service_normal | Severe gap defeats 'service normal' |
| R11 | bus | derive | 5 | 0.70 | on_schedule | ASSERT release_normal | On schedule means normal release |
| R12 | bus | derive | 4 | 0.70 | pred_dwell is long AND crowd is high | ASSERT slow_station | Crowd + long predicted stop = slow station |
| R13 | bus | derive | 3 | 0.70 | slow_station AND headway_back is short | ASSERT fleet_request_support | Slow station + follower close = ask for support |
| R14 | bus | derive | 3 | 0.85 | headway_front is short AND headway_back is short | ASSERT platoon | Close ahead and behind = platoon |
| R15 | bus | action | 3 | 0.80 | bunched AND crowd is high | ACTION HOLD 45s | Bunched at crowded station: hold 45 s |
| R16 | bus | action | 3 | 0.70 | bunched AND crowd is medium | ACTION HOLD 30s | Bunched at medium crowd: hold 30 s |
| R17 | bus | action | 3 | 0.65 | bunched AND crowd is low AND pred_dwell is short | ACTION HOLD 20s | Bunched, quiet station, short stop: hold 20 s |
| R18 | bus | action | 2 | 0.85 | platoon | ACTION HOLD 60s | Platoon: hold 60 s |
| R19 | bus | action | 3 | 0.70 | bunched AND traffic is high | ACTION HOLD 20s | Bunched in heavy traffic: gentle hold 20 s |
| R20 | bus | action | 3 | 0.80 | lagging AND load is high | ACTION SKIP | Lagging and full: skip next station |
| R21 | bus | action | 3 | 0.55 | headway_front is long AND crowd is low AND load is medium | ACTION SKIP | Big gap, quiet station: skip |
| R22 | bus | action | 3 | 0.60 | lagging AND traffic is high | ACTION SKIP | Lagging in heavy traffic: skip |
| R23 | bus | action | 5 | 0.70 | on_schedule AND release_normal | ACTION RELEASE | On schedule: release normally |
| R24 | bus | safety | 1 | 0.95 | crowd is high AND load is low | BLOCK SKIP | Never skip a crowd when there is room |
| R25 | bus | safety | 1 | 0.90 | load is high | BLOCK HOLD | Never hold a nearly full bus |
| R26 | bus | safety | 2 | 0.80 | pred_dwell is long AND headway_front is short | BLOCK HOLD | ML says long stop ahead: no extra hold |
| R27 | bus | safety | 2 | 0.70 | crowd is medium AND load is low | BLOCK SKIP | Do not skip waiting passengers when seats are free |
| R28 | fleet | action | 2 | 0.85 | max_gap is very_long AND spares >= 1 | ACTION INJECT | Severe gap: inject spare bus |
| R29 | fleet | action | 3 | 0.75 | max_gap is long AND max_crowd is high AND spares >= 1 | ACTION INJECT | Wide gap + crowd: inject spare bus |
| R30 | fleet | action | 3 | 0.70 | fleet_request_support AND spares >= 1 | ACTION INJECT | Support requested: inject spare bus |
| R31 | fleet | action | 4 | 0.60 | max_crowd is high AND traffic is low AND spares >= 1 | ACTION INJECT | Crowded platform, light traffic: inject spare bus |
| R32 | fleet | safety | 1 | 1.00 | spares < 1 | BLOCK INJECT | No spare bus in depot: cannot inject |
| R33 | fleet | action | 5 | 0.60 | service_normal | ACTION RELEASE | Service normal: no fleet action |

## Fuzzy variables

| Variable | Unit | Set | Shape | Points |
|---|---|---|---|---|
| headway_front | s | short | trapezoid | [0, 0, 70, 130] |
| headway_front | s | ok | triangle | [70, 180, 290] |
| headway_front | s | long | trapezoid | [240, 320, 400, 480] |
| headway_front | s | very_long | trapezoid | [420, 520, 3000, 3000] |
| headway_back | — | (same as headway_front) | | |
| max_gap | — | (same as headway_front) | | |
| crowd | pax | low | trapezoid | [0, 0, 8, 20] |
| crowd | pax | medium | triangle | [12, 28, 48] |
| crowd | pax | high | trapezoid | [38, 55, 300, 300] |
| max_crowd | — | (same as crowd) | | |
| load | % | low | trapezoid | [0, 0, 25, 45] |
| load | % | medium | triangle | [30, 55, 80] |
| load | % | high | trapezoid | [65, 85, 100, 100] |
| pred_dwell | s | short | trapezoid | [0, 0, 25, 40] |
| pred_dwell | s | normal | triangle | [30, 45, 65] |
| pred_dwell | s | long | trapezoid | [55, 75, 300, 300] |
| traffic | index | low | trapezoid | [0, 0, 0.2, 0.45] |
| traffic | index | medium | triangle | [0.3, 0.55, 0.8] |
| traffic | index | high | trapezoid | [0.6, 0.85, 1, 1] |

## CSP constraints

| ID | Applies to | Constraint |
|---|---|---|
| C1 | HOLD | hold ≤ 60 s (clamped) |
| C2 | HOLD | holds in progress < 2 |
| C3 | HOLD | gap to follower ≥ 40 s |
| C4 | SKIP | skips in progress < 2 |
| C5 | INJECT | spare buses ≥ 1 |
| C6 | INJECT | ≥ 120 s since last injection |
| C7 | INJECT | active spare buses < 2 |
