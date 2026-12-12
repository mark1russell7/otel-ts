---
"@mark1russell7/otel-sink": patch
---

TraceQL: `&&` and `||` have one precedence and group from the left, as in Tempo. This rule applies in a span set and between span sets. Thus `{ .a = 1 || .b = 2 && .c = 3 }` is `{ (.a = 1 || .b = 2) && .c = 3 }`, and a query from Grafana or Tempo gives the same answer in the sink.
