---
"@mark1russell7/otel-ts": minor
---

The metric views remove more attributes of high cardinality. Before, they removed the context keys with `cardinality: "high"` and `client.address`. Now they also remove each name of the new list `HIGH_CARDINALITY_ATTRIBUTES` of the new entry `/metric-keys`: the address and the port of the other side (`client.*`, `source.*`, `network.peer.*`), `url.full`, `url.query`, `user_agent.original` and the data of a person (`user.*`, `enduser.pseudo.id`, `session.previous_id`). `url.path` stays. The new functions `isHighCardinalityKey` and `highCardinalityKeysOf` of `/metric-keys` give the same rule to the gate of a program, so each gate has the list of the views. MINOR before 1.0.0: a point loses attributes that a caller set.
