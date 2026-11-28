# AGENTS.md

Guidance for coding agents and developers working on `ioBroker.wbec`.
`CLAUDE.md` is local only (git-ignored) and contains just `@AGENTS.md`.

## 1. What this is

An ioBroker adapter (Node/TypeScript) for the [wbec](https://github.com/steff393/wbec)
controller (ESP8266) of Heidelberg Energy Control wallboxes. It polls the controller's REST API
(`/cfg`, `/json`, `/chargelog`) via the `wbec-client` package, writes the values to states and
forwards writes on selected states and the messages `setCurrLim` / `setPowerTarget` to the
controller. API reference: `../wbec.swagger.yaml`.

## 2. Commands

```bash
npm ci                     # install (legacy-peer-deps=false via .npmrc)
npm run build              # compile src/ to build/ (build-adapter ts)
npm run check              # tsc --noEmit
npm run lint               # eslint (0 errors required, warnings allowed)
npm test                   # unit/wiring tests + package tests
npx mocha --config test/mocharc.custom.json --grep "<test name>"                 # filter by test name
npx mocha --require test/mocha.setup.js --require ts-node/register test/<file>.test.ts   # single file
npm run build && npm run test:integration                          # integration test (harness)
```

## 3. Tests

- All tests live in `test/` (`test/**/*.test.ts`), the structure mirrors `src/`. The glob is
  defined only in `test/mocharc.custom.json` (`sh` has no `globstar`, a `**` glob in an npm
  script silently matches one level only). mocha merges positional files with that `spec`, so
  `--config test/mocharc.custom.json <file>` still runs everything – use `--grep` or bypass the
  config as shown under Commands.
- chai 4 + chai-as-promised 7 + sinon-chai 3, set up in `test/mocha.setup.js`.
- Wiring test for `main.ts`: `utils.unit.createMocks()` / `createAsserts()` + `proxyquire`
  (`tests.unit` is deprecated).
- Mock quirks: `terminate()` throws; `*Async` stubs are separate stubs;
  `setTimeout`/`clearTimeout`/`delay`/`delObjectAsync` must be added manually.
- No real network requests: HTTP clients are stubbed with `sinon`/`proxyquire`, the
  integration test uses a local `node:http` mock under `test/integration/`.
- Shared helpers in `test/helpers/`, fixtures in `test/fixtures/`.
- Repo specifics:
  - `test/helpers/wbec.ts` – `WbecClientStub` replaces `wbec-client` via proxyquire,
    `lodash.throttle` is passed through. Fixtures `cfg.json`, `json.json`, `chargelog.json`.
  - `test/main.control.test.ts` – writes on states and messages.
  - `test/integration/mock-wbec.js` – REST mock based on `../wbec.swagger.yaml`. The suite
    sets `common.messagebox: true` itself (missing in `io-package.json`, see
    `.dev/DEVELOPMENT.md`). Log checks read `<testDir>/log/*.log`.
  - Tests blocked by known bugs are `it.skip` with a comment.

## 4. Dev environment

`@iobroker/dev-server` (not a devDependency, run via `npx --yes @iobroker/dev-server <cmd>`),
state under `.dev-server/default/` (git-ignored).

- `npx @iobroker/dev-server watch` – build, install and run with hot reload; admin on
  `http://localhost:8081`.
- js-controller and admin are on `latest` in `.dev-server/default/package.json`.
- Node 22 (`.nvmrc`).

## 5. Architecture

- `src/main.ts` – the whole adapter: reads `/cfg` on start (→ `cfg.*`), creates the states for
  the controller and each wallbox (`cfgCntWb`), polls `/json` every `requestInterval` seconds,
  handles writes (`box<N>.*`, `pv.*`), messages, the optional energy meter subscription and the
  charge log.
- `src/i18n/*.ts` – state names in 11 languages (`box`, `cfg`, `json`, `charge-log`).
- `wbec-client` serializes requests (`maxRequestInterval`); `update()` is throttled.
- Admin UI: JSON config in `admin/jsonConfig.json` with inline translations (no `admin/i18n/`).

Details: `.dev/ARCHITECTURE.md`.

## 6. Changelog and release

- New entries only below `### **WORK IN PROGRESS**` in `README.md`, tags `[FIX]`, `[ENH]`,
  `[TASK]`, one bullet per change. Do not rewrite existing entries (they must match
  `io-package.json` → `common.news`).
- Pushing a `v*` tag runs the `deploy` job: publish to npm via trusted publishing (OIDC, no
  `NPM_TOKEN`) and create a GitHub release. The package must list this repository and
  `test-and-release.yml` as trusted publisher on npmjs.com.
- `npm run release` (release-script with plugins `iobroker`, `license`, `manual-review`) sets
  the version, `news` and builds before committing. Check the machine translations in
  `common.news` during the manual review step.
- Repo specifics: `build/` is versioned, run the release with `--all`. The release script
  requires `master` and an upstream; there is also a `develop` branch, CI runs on `master` only.

## 7. Toolchain pitfalls

- `legacy-peer-deps` must be `false` (`.npmrc`), otherwise peer deps of
  `@iobroker/eslint-config` / `@iobroker/adapter-core` are missing from the lock file.
- Stay on chai 4 / chai-as-promised 7 / sinon-chai 3 (newer versions are ESM-only).
- ESLint stays on 9 (required by `@iobroker/eslint-config`); Prettier is configured but not
  enforced by lint yet. Rules with findings in existing code are set to `warn` in
  `eslint.config.mjs`.
- The integration test runs against `build/` – always build first.
- `lodash` is imported in `src/` but only listed as devDependency (comes in transitively via
  js-controller) – to be moved to `dependencies` in a later round.
- Only `package-lock.json` is used (no `yarn.lock`).

## 8. CI troubleshooting

See `../CI-TROUBLESHOOTING.md`. Recurring root cause: `~/.npmrc` sets
`legacy-peer-deps=true`, so local installs differ from CI. Verify with
`npm ci --legacy-peer-deps=false` and
`NPM_CONFIG_LEGACY_PEER_DEPS=false npm run test:integration`.

## 9. Commits

- English commit messages with a `[FIX]` / `[ENH]` / `[TASK]` prefix.
- No AI attribution (no `Co-Authored-By` trailer, no "Generated with" lines).
