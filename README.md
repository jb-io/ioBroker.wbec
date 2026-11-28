![Logo](admin/wbec.png)
# ioBroker.wbec

[![NPM version](https://img.shields.io/npm/v/iobroker.wbec.svg)](https://www.npmjs.com/package/iobroker.wbec)
[![Downloads](https://img.shields.io/npm/dm/iobroker.wbec.svg)](https://www.npmjs.com/package/iobroker.wbec)
![Number of Installations](https://iobroker.live/badges/wbec-installed.svg)
![Current version in stable repository](https://iobroker.live/badges/wbec-stable.svg)
[![License: GPL v3](https://img.shields.io/badge/License-GPLv3-blue.svg)](https://www.gnu.org/licenses/gpl-3.0)

[![NPM](https://nodei.co/npm/iobroker.wbec.png?downloads=true)](https://nodei.co/npm/iobroker.wbec/)

**Tests:** ![Test and Release](https://github.com/jb-io/ioBroker.wbec/workflows/Test%20and%20Release/badge.svg)

## wbec adapter for ioBroker

Integration of the [wbec](https://github.com/steff393/wbec) controller (ESP8266) for Heidelberg
Wallbox Energy Control. The adapter polls the controller at a configurable interval and
provides writable states, e.g. for the charging current and for PV surplus charging.

The wbec controller is developed by Stefan Ferstl ([steff393](https://github.com/steff393/wbec)).
Many thanks for providing this excellent controller and for the support! More information:
[wbec website](https://steff393.github.io/wbec-site/).

## Requirements

- A wbec controller connected to one or more Heidelberg Energy Control wallboxes, reachable
  via HTTP on the local network
- Node.js >= 22
- js-controller >= 6.0.11, admin >= 7.6.20

## Configuration

### General tab

#### Host

Host name or IP address of the wbec controller.

#### Request interval

Polling interval in seconds.

#### Request timeout

Timeout of a single HTTP request in milliseconds. Default `5000`.

#### Max request interval

Minimum gap between two requests to the controller in milliseconds (the controller handles
only one request at a time). Default `5000`.

### Energy control tab

#### Energy meter ID

Optional state of an energy meter (e.g. grid power in watt). Its value is forwarded to the
controller's PV control (`pv.watt`).

## States

| State | Writable | Description |
|---|---|---|
| `info.connection` | – | Controller reachable |
| `cfg.*` | – | Controller configuration (`/cfg`), recreated on every start |
| `wbec.*` | – | Firmware version, build date, time, §14a EnWG status |
| `modbus.state.*` | – | Modbus timing |
| `rfid.*` | – | RFID status (enabled, release, last card ID) |
| `pv.mode` | yes | PV charging mode: 0 Disabled, 1 Off, 2 Pv, 3 PvWithMin |
| `pv.watt` | yes | Power at the grid connection point (W) for PV control |
| `pv.wbId` | yes | Wallbox controlled by the PV control |
| `wifi.*` | – | MAC, RSSI, signal, channel |
| `box<N>.currL1` … `currL3`, `voltL1` … `voltL3`, `power`, `energyP`, `energyI`, `energyC` | – | Measurements of wallbox `N` |
| `box<N>.chgStat` | – | Charging state (A1 … F) |
| `box<N>.vehiclePlugged`, `vehicleChargingRequest`, `chargingAllowed` | – | Booleans derived from `chgStat` |
| `box<N>.currLim` | yes | Current limit (A) |
| `box<N>.currFs` | yes | Fail-safe current (A) |
| `box<N>.powerTarget` | yes | Target power (W), converted to a current limit using the available phases and voltage |
| `box<N>.standby`, `remLock`, `wdTmOut` | yes | Standby, remote lock, watchdog timeout (ms) |
| `box<N>.chargeLog.<n>.*` | – | Last charging sessions (timestamp, duration, energy, user), if the charge log is enabled on the controller |

## Messages

### setCurrLim

Sets the current limit for a wallbox directly without modifying adapter states.

**Parameters:**
- `id`: Box ID (0-15)
- `currLim`: Current limit in ampere

**Example:**
```javascript
// Set charging current to 16A for box 0
sendTo('wbec.0', 'setCurrLim', { id: 0, currLim: 16 });
```

### setPowerTarget

Sets the current limit depending on phases and voltage to match the target power.

**Parameters:**
- `id`: Box ID (0-15)
- `powerTarget`: Power in watt

**Example:**
```javascript
// Set charging power to 3600W for box 0
sendTo('wbec.0', 'setPowerTarget', { id: 0, powerTarget: 3600 });
```

## Behaviour worth knowing

- Current limits are rounded to 0.1 A; values below 6 A become 0 (no charging), values above
  16 A are capped at 16 A.
- Setting `currLim` (state or message) clears `powerTarget`.

## Changelog
<!--
    Placeholder for the next version (at the beginning of the line):
    ### **WORK IN PROGRESS**
-->

### **WORK IN PROGRESS**
* [FIX] Use plain strings for `validatorErrorText` in the admin settings, translations moved to `admin/i18n`

### 0.5.0 (2026-11-28)
* [TASK] Harmonize project structure, tooling and tests
* [TASK] Require js-controller >= 6.0.11 and admin >= 7.6.20
* [TASK] Test on Node.js 22.x, 24.x and 26.x, publish to npm via trusted publishing and update the Dependabot configuration
* [TASK] Sanitize object ids to void object ids with invalid characters 
* [TASK] Add validation for interval or timeout times
* [TASK] Bump node version for tests

### 0.4.6 (2025-06-02)
* [FEATURE] Add separate boolean states vehiclePlugged, vehicleChargingRequest, chargingAllowed defined by chgStat 
* [FEATURE] Add further writable states: standby, remLock, wdTmOut, curLimFs

### 0.4.5 (2025-05-26)
* [BUGFIX] Avoid exception if charge log is empty
* [TASK] Add warn logging, if resCode is not zero

### 0.4.4 (2025-05-25)
* [TASK] Add translations for all states

### 0.4.3 (2025-05-22)
* [UPDATE] Update @iobroker/adapter-dev to 1.4.0
* [UPDATE] Update @iobroker/testing to 5.0.4

### 0.4.2 (2025-05-22)
* [UPDATE] Update @iobroker/adapter-core to 3.2.3
* [UPDATE] Update admin dependency to 7.4.10

### 0.4.1 (2025-05-22)
* [BUGFIX] Update node version for github workflows
* [REFACTOR] Fix eslint and apply suggestions

### 0.4.0 (2025-05-22)
* [REFACTOR] Fix various issues reported from adapter checker
* [FEATURE] Assert all timers are reset onUnload adapter

### 0.3.1 (2025-05-22)
* [BUGFIX] Assert set current values are in valid range between 6..16 or 0

### 0.3.0 (2025-05-21)
* [FEATURE] Add debug logging for every request
* [FEATURE] Filter onStateChange events to avoid handling on unchanged values
* [FEATURE] Add message handler to receive `setPowerTarget` messages
* [FEATURE] Add `phasesAvailable` state that remains at last used phases
* [FEATURE] Add `setCurrent` message handler to allow setting currLim for box without modifying states.

### 0.2.0 (2025-05-15)
* [REFACTOR] Replace internal wbec client by separate library https://www.npmjs.com/package/wbec-client
* [FEATURE] New maxRequestInterval parameter asserts that wbec is not flooded with requests
* [BUGFIX] charge logs only get requested if enabled on wbec config

### 0.1.4 (2025-04-24)
* [BUGFIX] Slow down initial requests to avoid wbec overload on adapter start

### 0.1.3 (2024-11-30)
* [BUGFIX] Allow configurable Timeout for requests

### 0.1.2 (2024-09-19)
* [TASK] Add admin link to wbec

### 0.1.1 (2024-09-17)
* [TASK] Add error handling on external requests
* [TASK] Update dependencies from dependabot

### 0.1.0 (2024-09-08)
* [TASK] initial release

## License

[Licensed under GPLv3](LICENSE) Copyright (c) 2024-2026 jb-io
