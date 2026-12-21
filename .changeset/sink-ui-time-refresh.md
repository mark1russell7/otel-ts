---
"@mark1russell7/otel-sink-ui": patch
---

The time bar has quick ranges (5m, 30m, 3h, 12h, 2d and 30d, and the calendar ranges today so far, yesterday, the day before yesterday, this week so far and the previous week), a time zone picker (the browser, UTC or an IANA zone) and an auto refresh picker from 5 s to 1 d. A calendar range stays relative to now, so the auto refresh moves it. A tick that comes while a load runs is skipped, and a hidden tab reads again when it shows. The zone also sets the typed times, the record times and the chart axes. The link has the keys `refresh` and `zone`, and `mount` and `App` take the options `refresh` and `zone`. The root entry exports `REFRESH_INTERVALS`, `startRefresh`, `calendarRange` and the time zone functions. `parseInstant`, `instantText`, `absoluteRange` and `rangeText` take an optional zone. PATCH: new features and a new optional parameter with the old default (the zone of the browser), before 1.0.0.
