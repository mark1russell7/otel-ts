---
"@mark1russell7/otel-sink": patch
---

Fix `otel-sink supervise`: the supervisor declares its readiness, liveness, startup budget and shutdown profile. In 0.4.8, `run()` refused the declaration, so the user service stopped at once and no sink started. A test calls `describe()` on the declaration of the supervisor for each profile.
