const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { expect } = require('chai');
const { tests } = require('@iobroker/testing');
const { WbecMock } = require('./integration/mock-wbec');

// The harness installs the adapter into a temp dir where neither .npmrc nor the lock
// file apply; pin legacy-peer-deps for local runs (see ../CI-TROUBLESHOOTING.md §6).
process.env.NPM_CONFIG_LEGACY_PEER_DEPS = 'false';

/** Adapter name taken from io-package.json instead of being hard-coded. */
const ADAPTER_NAME = require('../io-package.json').common.name;

/** Default upper bound for polling on states, requests and log lines. */
const WAIT_MS = 15000;

/**
 * Base configuration for a fast test run: poll every second, little delay between requests.
 * `requestInterval` is set explicitly because io-package.json only provides `interval` (see the
 * pending test in the "default configuration" suite).
 */
const BASE_CONFIG = {
    requestInterval: 1,
    requestTimeout: 1000,
    maxRequestInterval: 100,
    energyMeterId: null,
};

/**
 * Full ID of a state owned by the adapter.
 *
 * @param {string} id relative ID such as "box0.chgStat"
 */
const fullId = id => `${ADAPTER_NAME}.0.${id}`;

/**
 * it() with an explicit timeout above WAIT_MS.
 *
 * @param {string} title test name
 * @param {() => Promise<void>} fn test body
 */
const check = (title, fn) => it(title, fn).timeout(WAIT_MS + 5000);

/**
 * Pending target test, blocked by a known adapter bug (named in a comment at the call site).
 *
 * @param {string} title test name
 * @param {() => Promise<void>} fn test body
 */
const pending = (title, fn) => it.skip(title, fn).timeout(WAIT_MS + 5000);

/**
 * @param {number} ms wait time
 */
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/**
 * Waits until the condition is met and returns the last result.
 *
 * @template T
 * @param {() => Promise<T> | T} read returns the current value
 * @param {(current: T) => boolean} isMet checks the value
 * @param {number} [timeoutMs] upper bound
 * @returns {Promise<T>} the value read last
 */
async function waitUntil(read, isMet, timeoutMs = WAIT_MS) {
    const end = Date.now() + timeoutMs;
    let current = await read();
    while (!isMet(current) && Date.now() < end) {
        await sleep(200);
        current = await read();
    }
    return current;
}

/**
 * Waits until all states carry the expected values, then compares.
 *
 * @param {import('@iobroker/testing/build/tests/integration/lib/harness').TestHarness} harness harness instance
 * @param {Record<string, ioBroker.StateValue>} expected relative state ID -> expected value
 */
async function expectValues(harness, expected) {
    const read = async () => {
        const actual = {};
        for (const id of Object.keys(expected)) {
            actual[id] = (await harness.states.getStateAsync(fullId(id)))?.val ?? null;
        }
        return actual;
    };
    const actual = await waitUntil(read, current => Object.keys(expected).every(id => current[id] === expected[id]));
    expect(actual).to.deep.equal(expected);
}

/**
 * Asserts that the adapter process has not exited.
 *
 * @param {import('@iobroker/testing/build/tests/integration/lib/harness').TestHarness} harness harness instance
 */
function expectRunning(harness) {
    expect(harness.didAdapterStop(), `adapter exited with ${harness.adapterExit}`).to.equal(false);
}

/**
 * Directory the adapter's file log transport writes to (`log/` inside the harness test dir).
 *
 * @param {import('@iobroker/testing/build/tests/integration/lib/harness').TestHarness} harness harness instance
 */
function logDir(harness) {
    // testDir is private in the typings, the fallback mirrors how the harness builds it.
    const testDir = harness.testDir ?? path.join(os.tmpdir(), `test-iobroker.${ADAPTER_NAME}`);
    return path.join(testDir, 'log');
}

/**
 * Concatenated content of all log files.
 *
 * @param {import('@iobroker/testing/build/tests/integration/lib/harness').TestHarness} harness harness instance
 */
function readLog(harness) {
    const dir = logDir(harness);
    if (!fs.existsSync(dir)) {
        return '';
    }
    return fs
        .readdirSync(dir)
        .filter(name => name.endsWith('.log'))
        .sort()
        .map(name => fs.readFileSync(path.join(dir, name), 'utf8'))
        .join('');
}

/**
 * Deletes all of the adapter's own states. The harness clears the database directory per suite(),
 * but states demonstrably survive that (see excess-energy-control); stale values would otherwise
 * satisfy an expectation before the adapter has polled at all.
 *
 * @param {import('@iobroker/testing/build/tests/integration/lib/harness').TestHarness} harness harness instance
 */
async function clearStates(harness) {
    for (const id of (await harness.states.getKeys(`${ADAPTER_NAME}.0.*`)) ?? []) {
        await harness.states.delState(id);
    }
}

/**
 * Registers before/after hooks that start the wbec mock, configure and start the adapter.
 * Must be called inside suite().
 *
 * @param {() => import('@iobroker/testing/build/tests/integration/lib/harness').TestHarness} getHarness from suite()
 * @param {Record<string, unknown>} config native configuration (host is filled in from the mock)
 * @param {{ before?: (harness: import('@iobroker/testing/build/tests/integration/lib/harness').TestHarness) => Promise<void>, common?: Record<string, unknown> }} [options]
 *     extra setup before the start and changes to common of the instance object
 * @returns {{ harness: () => import('@iobroker/testing/build/tests/integration/lib/harness').TestHarness, mock: () => WbecMock, logOffset: () => number }} accessors
 */
function startAdapter(getHarness, config, options = {}) {
    let harness;
    let mock;
    let logOffset = 0;
    before(async function () {
        this.timeout(60000);
        harness = getHarness();
        mock = new WbecMock();
        const host = await mock.start();
        await clearStates(harness);
        if (options.before) {
            await options.before(harness);
        }
        await harness.changeAdapterConfig(ADAPTER_NAME, { native: { ...config, host }, common: options.common ?? {} });
        logOffset = readLog(harness).length;
        await harness.startAdapterAndWait();
    });
    after(async function () {
        this.timeout(10000);
        await mock?.stop();
    });
    return { harness: () => harness, mock: () => mock, logOffset: () => logOffset };
}

/**
 * Log lines written since the adapter of the current suite was started.
 *
 * @param {ReturnType<typeof startAdapter>} ctx accessors from startAdapter()
 */
const suiteLog = ctx => readLog(ctx.harness()).slice(ctx.logOffset());

/** Expected values for box0 derived from chgStat (comments: IEC 61851 state). */
const CHG_STAT_DERIVATIONS = {
    2: { vehiclePlugged: false, vehicleChargingRequest: false, chargingAllowed: false }, // A1
    3: { vehiclePlugged: false, vehicleChargingRequest: false, chargingAllowed: true }, // A2
    4: { vehiclePlugged: true, vehicleChargingRequest: false, chargingAllowed: false }, // B1
    5: { vehiclePlugged: true, vehicleChargingRequest: false, chargingAllowed: true }, // B2
    6: { vehiclePlugged: true, vehicleChargingRequest: true, chargingAllowed: false }, // C1
    7: { vehiclePlugged: true, vehicleChargingRequest: true, chargingAllowed: true }, // C2
};

/**
 * Prefixes the keys with "box0.".
 *
 * @param {Record<string, ioBroker.StateValue>} values relative to box0
 */
const box0 = values => Object.fromEntries(Object.entries(values).map(([key, val]) => [`box0.${key}`, val]));

tests.integration(path.join(__dirname, '..'), {
    // Every suite() gets a fresh adapter process and its own wbec mock; the it() blocks within one
    // suite() share the running instance and build on each other in their order.
    defineAdditionalTests({ suite }) {
        suite('1. Polling the wbec REST API', getHarness => {
            const ctx = startAdapter(getHarness, BASE_CONFIG);

            check('requests /cfg and /json and reports info.connection = true', async () => {
                await expectValues(ctx.harness(), { 'info.connection': true });
                expect(ctx.mock().find('/cfg')).to.have.length.of.at.least(1);
                expect(ctx.mock().find('/json')).to.have.length.of.at.least(1);
            });

            check('mirrors the wbec config under cfg.*', async () => {
                await expectValues(ctx.harness(), {
                    'cfg.cfgCntWb': 1,
                    'cfg.cfgApSsid': 'wbec',
                    'cfg.cfgPvCycleTime': 30,
                });
            });

            check('writes the box values, scaling the 0.1 A / 0.1 °C fields', async () => {
                await expectValues(
                    ctx.harness(),
                    box0({
                        chgStat: 7,
                        currLim: 16,
                        currL1: 16,
                        currL2: 15.8,
                        pcbTemp: 32.5,
                        voltL1: 230,
                        power: 7360,
                        energyI: 1234.5,
                        resCode: '0',
                    }),
                );
            });

            check('counts the phases carrying current (> 6 A)', async () => {
                await expectValues(ctx.harness(), box0({ phases: 2, phasesAvailable: 2 }));
            });

            check('writes the wbec, pv, wifi, rfid and modbus sections', async () => {
                await expectValues(ctx.harness(), {
                    'wbec.version': 'v0.5.0',
                    'pv.mode': 2,
                    'pv.watt': -3500,
                    'wifi.rssi': -60,
                    'rfid.release': true,
                    'modbus.state.lastTm': 2000,
                });
            });

            for (const [chgStat, derived] of Object.entries(CHG_STAT_DERIVATIONS)) {
                check(`derives the vehicle/charging booleans from chgStat = ${chgStat}`, async () => {
                    ctx.mock().setBox(0, { chgStat: Number(chgStat) });
                    await expectValues(ctx.harness(), box0({ chgStat: Number(chgStat), ...derived }));
                });
            }

            check('reports info.connection = false when the device stops answering', async () => {
                await ctx.mock().stop();
                await expectValues(ctx.harness(), { 'info.connection': false });
                expectRunning(ctx.harness());
                expect(suiteLog(ctx)).to.contain('Error while updating data');
            });
        });

        suite('2. sendTo commands', getHarness => {
            // Workaround: io-package.json lacks common.messagebox, so js-controller never delivers
            // messages to the instance (see the pending test in suite 4). Enabled here on the
            // instance object to test the message handlers themselves.
            const ctx = startAdapter(getHarness, BASE_CONFIG, { common: { messagebox: true } });

            before(async function () {
                this.timeout(WAIT_MS + 5000);
                await ctx.harness().enableSendTo();
                // recalculatePowerTarget() needs the polled phases and voltages.
                await expectValues(ctx.harness(), box0({ phasesAvailable: 2, voltL3: 229 }));
            });

            /**
             * Sends a message to the instance; the adapter does not answer, so no callback is awaited.
             *
             * @param {string} command message command
             * @param {Record<string, unknown>} message payload
             */
            const sendTo = (command, message) => ctx.harness().sendTo(`${ADAPTER_NAME}.0`, command, message, () => {});

            /**
             * Waits for GET /json setter requests with the given query.
             *
             * @param {Record<string, string | number>} query expected query parameters
             */
            const waitForSetter = query =>
                waitUntil(
                    () => ctx.mock().find('/json', query),
                    found => found.length > 0,
                );

            // The README calls this message "setCurrent"; the command the adapter handles is setCurrLim.
            check('setCurrLim sends currLim in 0.1 A to the box', async () => {
                sendTo('setCurrLim', { id: 0, currLim: 10 });
                expect(await waitForSetter({ currLim: 100, id: 0 })).to.have.length(1);
                await expectValues(ctx.harness(), { 'box0.powerTarget': null, 'box0.currLim': 10 });
            });

            check('setCurrLim rounds to the allowed range (< 6 A -> 0, > 16 A -> 16 A)', async () => {
                sendTo('setCurrLim', { id: 0, currLim: 5 });
                expect(await waitForSetter({ currLim: 0, id: 0 })).to.have.length(1);
                sendTo('setCurrLim', { id: 0, currLim: 32 });
                expect(await waitForSetter({ currLim: 160, id: 0 })).to.have.length(1);
            });

            check('setPowerTarget converts the power into a current limit per phase', async () => {
                // 3600 W / 2 phases / 230 V (mean of 230, 231, 229) = 7.83 A -> 7.8 A -> currLim=78
                sendTo('setPowerTarget', { id: 0, powerTarget: 3600 });
                expect(await waitForSetter({ currLim: 78, id: 0 })).to.have.length(1);
                await expectValues(ctx.harness(), { 'box0.powerTarget': 3600 });
            });

            check('ignores messages without the mandatory values', async () => {
                const before = ctx.mock().requests.length;
                sendTo('setCurrLim', { id: 0 });
                sendTo('setPowerTarget', { id: 0 });
                sendTo('unknownCommand', {});
                const log = await waitUntil(
                    () => suiteLog(ctx),
                    text => text.includes('Received unknown message: unknownCommand'),
                );
                expect(log).to.contain('No value "currLim" found in message');
                expect(log).to.contain('No value "powerTarget" found in message');
                expect(log).to.contain('Received unknown message: unknownCommand');
                const setters = ctx.mock().requests.slice(before).filter(r => r.query.currLim !== undefined);
                expect(setters).to.have.length(0);
            });
        });

        suite('3. Invalid request interval', getHarness => {
            const ctx = startAdapter(getHarness, { ...BASE_CONFIG, requestInterval: -5 });

            // Known bug: the interval is only validated in the admin UI (jsonConfig min/max); the
            // adapter itself never checks requestInterval and logs nothing.
            pending('logs a validation error for the request interval', async () => {
                const log = await waitUntil(
                    () => suiteLog(ctx),
                    text => /requestInterval|request interval/i.test(text),
                );
                expect(log).to.match(/error.*(requestInterval|request interval)/i);
            });

            check('current behaviour: no crash, the interval is clamped and polling continues', async () => {
                await expectValues(ctx.harness(), { 'info.connection': true });
                const polls = await waitUntil(
                    () => ctx.mock().find('/json').filter(r => Object.keys(r.query).length === 0),
                    found => found.length >= 3,
                );
                expect(polls).to.have.length.of.at.least(3);
                expectRunning(ctx.harness());
            });
        });

        suite('4. Default configuration from io-package.json', getHarness => {
            // Only the host and a fast request queue are set; requestInterval stays unset as in a new instance.
            const ctx = startAdapter(getHarness, { maxRequestInterval: 100 });

            /** GET /json poll requests (without setter parameters) */
            const polls = () => ctx.mock().find('/json').filter(r => Object.keys(r.query).length === 0);

            // Known bug (new finding): io-package.json does not set common.messagebox, so js-controller
            // does not subscribe the instance to its message box and sendTo() never reaches onMessage().
            pending('receives sendTo messages with the instance object from io-package.json', async () => {
                await expectValues(ctx.harness(), { 'info.connection': true });
                await ctx.harness().enableSendTo();
                ctx.harness().sendTo(`${ADAPTER_NAME}.0`, 'setCurrLim', { id: 0, currLim: 10 }, () => {});
                const found = await waitUntil(
                    () => ctx.mock().find('/json', { currLim: 100, id: 0 }),
                    requests => requests.length > 0,
                );
                expect(found).to.have.length(1);
            });

            // Known bug (plan-06, "Befunde"): io-package.json provides native.interval, code and admin
            // read native.requestInterval -> setInterval(NaN) polls as fast as the request queue allows.
            pending('polls with the default interval of 60 s', async () => {
                await expectValues(ctx.harness(), { 'info.connection': true });
                const start = polls().length;
                await sleep(3000);
                expect(polls().length - start).to.be.at.most(1);
            });

            check('current behaviour: starts and polls without crashing', async () => {
                await expectValues(ctx.harness(), { 'info.connection': true, 'box0.chgStat': 7 });
                expectRunning(ctx.harness());
            });
        });

        suite('5. Energy meter forwarding', getHarness => {
            const METER_ID = '0_userdata.0.wbec_test_meter';
            const ctx = startAdapter(
                getHarness,
                { ...BASE_CONFIG, energyMeterId: METER_ID },
                {
                    before: async harness => {
                        await harness.objects.setObjectAsync(METER_ID, {
                            type: 'state',
                            common: {
                                name: 'meter',
                                type: 'number',
                                role: 'value.power',
                                unit: 'W',
                                read: true,
                                write: true,
                            },
                            native: {},
                        });
                    },
                },
            );

            // Known bug (plan-06, "Befunde"): handleStateChange() returns on ack=true before reaching
            // onEnergyMeterChange(), which in turn only accepts ack=true -> nothing is ever forwarded.
            pending('forwards a measured value (ack=true) to the wbec as pvWatt', async () => {
                await expectValues(ctx.harness(), { 'info.connection': true });
                await ctx.harness().states.setStateAsync(METER_ID, { val: -1234, ack: true });
                const found = await waitUntil(
                    () => ctx.mock().find('/pv', { pvWatt: -1234 }),
                    requests => requests.length > 0,
                );
                expect(found).to.have.length(1);
            });

            check('current behaviour: meter changes do not crash the adapter', async () => {
                await expectValues(ctx.harness(), { 'info.connection': true });
                const start = ctx.mock().requests.length;
                await ctx.harness().states.setStateAsync(METER_ID, { val: -1000, ack: true });
                await ctx.harness().states.setStateAsync(METER_ID, { val: -2000, ack: false });
                // let the adapter run through a few poll cycles
                await waitUntil(
                    () => ctx.mock().requests.length - start,
                    count => count >= 3,
                );
                expectRunning(ctx.harness());
            });
        });

        suite('6. Deleted state', getHarness => {
            const ctx = startAdapter(getHarness, BASE_CONFIG);

            // Known bug (plan-06, "Befunde"): onStateChange() passes state=null on to handleStateChange(),
            // which reads newState.ack -> TypeError -> unhandled rejection terminates the adapter.
            pending('recreates a deleted state and keeps running', async () => {
                await expectValues(ctx.harness(), { 'info.connection': true, 'box0.currLim': 16 });
                await ctx.harness().states.delStateAsync(fullId('box0.currLim'));
                await sleep(2000);
                expectRunning(ctx.harness());
                await expectValues(ctx.harness(), { 'box0.currLim': 16 });
            });
        });
    },
});
