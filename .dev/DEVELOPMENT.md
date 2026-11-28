# Development notes – ioBroker.wbec

Commands, tests, dev-server and release: see `../AGENTS.md`.

## Open tasks

From the former README section "Open Tasks":

- Try to reset the wbec client on connection error
- Set standby to 4 after adapter startup if it equals zero

## Known issues

Found while writing the tests (2026-11). `src/` was not changed in that round; the affected
tests are marked `it.skip` with a reference to the bug.

- `io-package.json` has no `common.messagebox: true` → `sendTo` never reaches the adapter, the
  messages documented in the README have no effect.
- `io-package.json` `native.interval`, code and admin read `requestInterval` → a new instance
  without saved configuration polls with `NaN` ms (Node: 1 ms, only slowed down by the client
  queue). Many "request queue was reset" errors on unload.
- Admin validators compare `requestTimeout` / `maxRequestInterval` (ms) with
  `requestInterval` (s); the adapter itself does not validate the intervals.
- Energy meter forwarding is dead: `handleStateChange` returns early on `ack=true`,
  `onEnergyMeterChange` requires `ack=true`.
- Deleted state (`state=null`) → `newState.ack` on `undefined` → unhandled rejection.
- `lodash` is imported in `src/` but only listed as devDependency.
- Lint warnings in existing code (rules set to `warn` in `eslint.config.mjs`).
- Formatting with Prettier (`npm run format`) as a separate commit.
