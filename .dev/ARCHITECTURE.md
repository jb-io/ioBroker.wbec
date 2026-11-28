# Architecture – ioBroker.wbec

## Overview

The adapter talks to a wbec controller (ESP8266 with Modbus connection to up to 16 Heidelberg
Energy Control wallboxes) via its HTTP API, using the `wbec-client` package. API reference:
`../../wbec.swagger.yaml` (outside the repo).

## Source layout

| Path | Purpose |
|---|---|
| `src/main.ts` | adapter class: lifecycle, polling, state creation, writes, messages, charge log |
| `src/i18n/box.ts` | names of the `box<N>.*` states |
| `src/i18n/cfg.ts` | names of the `cfg.*` states |
| `src/i18n/json.ts` | names of the `wbec`, `modbus`, `rfid`, `pv`, `wifi` states |
| `src/i18n/charge-log.ts` | names of the charge log states |
| `src/lib/adapter-config.d.ts` | typing of `this.config` |
| `admin/jsonConfig.json` | instance configuration with inline translations |

## Data flow

1. `onReady`: `info.connection = false`; without `host` the adapter stops with an error.
   `WbecClient(host, {timeout, maxRequestInterval})`, `requestConfig()` → `cfg.*` (deleted and
   recreated on each start). Then the states for `wbec`, `modbus`, `rfid`, `pv`, `wifi` and
   `box0 … box<cfgCntWb-1>` are created.
2. Polling: `setInterval(onInterval, max(maxRequestInterval * 1.1, requestInterval * 1000))`,
   plus an immediate `update()` (throttled). `onInterval` reads `/json`, writes all values with
   `ack: true` and derives `vehiclePlugged`, `vehicleChargingRequest`, `chargingAllowed` from
   `chgStat`. Currents from the device are in 0.1 A.
3. Writes (`ack: false`) on `box<N>.currLim`, `currFs`, `standby`, `remLock`, `wdTmOut`,
   `powerTarget` and `pv.mode`, `pv.watt`, `pv.wbId` are sent to the controller; afterwards
   `update()` refreshes the values.
4. `powerTarget`: `currLim = powerTarget / phasesAvailable / avg(voltL1..3)`, rounded by
   `roundCurrent()` (< 6 A → 0, ≥ 16 A → 16, otherwise 0.1 A steps). Recalculated when
   `phasesAvailable` changes; `chgStat <= 3` (no vehicle) resets `phasesAvailable` to 1.
5. Energy meter (`config.energyMeterId`): foreign state subscription, throttled to
   `cfgPvCycleTime`, value forwarded as `pvWatt`.
6. Charge log (if `cfgChargeLog` is set on the controller): read after start and on every
   `chgStat` change, `box<N>.chargeLog` is recreated with the last 10 sessions.
7. Messages `setCurrLim` (clears `powerTarget`, sets the limit) and `setPowerTarget` (writes
   `powerTarget` with `ack: false`, which triggers step 4).
8. `onUnload` clears interval/timeout and resets the client queue.

## Decisions and constraints

- The controller handles requests one by one; `wbec-client` queues them with a minimum gap
  of `maxRequestInterval` ms, `update()` is throttled to `maxRequestInterval * 1.1`.
- Object IDs from the controller configuration are sanitized (`FORBIDDEN_CHARS`, `.` and
  whitespace → `_`).
- All timer values are bounded to 16 … 2^31-1 ms (`boundTimeoutValue`).
