# V.I.S.I.O.N. Mindscape — Agent Lifecycle

This document defines the autonomous execution lifecycle across the V.I.S.I.O.N. Mindscape platform.

| Stage | Mindscape Responsibility |
|---|---|
| PLAN | V.I.S.I.O.N. classifies intent, selects active entity/pipeline, and loads J.O.C.A.S.T.A. calibration |
| CONTAIN | V.E.R.O.N.I.C.A. captures point-in-time memory, task, and workspace snapshots before risky actions |
| CREATE | Active entities generate tool calls, procedural scripts, or workspace artifacts |
| VERIFY | Run `npm test` (`tsx --test`), `npm run lint` (`tsc --noEmit`), and isolated `node:vm` sandbox verification |
| HEAL | Route sandbox failures to U. trace analysis and U.L.T.R.O.N. critique for deterministic patch + re-verify or rollback |
| SECURE | J.A.R.V.I.S. secret audits, U.L.T.R.O.N. red-teaming, SSRF guards, and workspace path sanitization |
| PACKAGE | Compile reproducible production bundle via `npm run build` (`dist/`) |
| MONITOR | D.U.M.-E. `WatchdogSupervisor` heartbeats, circuit-breaker fire suppression, and `/api/telemetry` tracking |
| GOVERN | `AuditManager` sanitized JSON/Markdown audit exports and verified lifecycle reporting |

## Target Operating Mode

```
Intent (@agent or Auto V.I.S.I.O.N.)
  → J.O.C.A.S.T.A. calibration & context assembly
  → V.E.R.O.N.I.C.A. snapshot
  → tool / sandbox execution (Groq / Gemini / Mock)
  → verification & U./U.L.T.R.O.N. self-healing
  → D.U.M.-E. watchdog & AuditManager governance
```
