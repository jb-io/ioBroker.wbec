import { expect } from 'chai';
import sinon from 'sinon';
import { activeTimers, logged, object, runReady, runTimers, runUnload, stateValue } from './helpers/mockAdapter';
import { buildConfig, client, setup, type WbecEnvironment } from './helpers/wbec';
import json from './fixtures/json.json';

/**
 * Starts the adapter and runs the first poll.
 *
 * @param env environment
 */
async function startAndPoll(env: WbecEnvironment): Promise<void> {
    await runReady(env.adapter);
    await runTimers(env, 'timeout');
}

/**
 * @param box differing box values
 * @returns the json response with the first box replaced
 */
const jsonWithBox = (box: Partial<(typeof json.box)[0]>): typeof json => ({
    ...structuredClone(json),
    box: [{ ...json.box[0], ...box }],
});

describe('main (wiring)', () => {
    describe('start', () => {
        it('creates the client with host, timeout and rate limit', async () => {
            const env = setup(buildConfig({ requestTimeout: 3000, maxRequestInterval: 2000 }));

            await runReady(env.adapter);

            expect(client().host).to.equal('192.168.0.20');
            expect(client().options).to.deep.equal({ timeout: 3000, maxRequestInterval: 2000 });
        });

        it('exits without host', async () => {
            const env = setup(buildConfig({ host: '' }));

            expect(await runReady(env.adapter), 'terminate').to.equal(false);

            expect(logged(env, 'error')).to.deep.equal(['Exit because host is not configured']);
            expect(stateValue(env, 'info.connection')).to.equal(false);
            expect(env.timers).to.be.empty;
        });

        it('stops if the configuration of the wallbox cannot be read', async () => {
            const env = setup(buildConfig(), stub => {
                stub.requestConfig = sinon.stub().rejects(new Error('timeout of 5000ms exceeded'));
            });

            await runReady(env.adapter);

            expect(logged(env, 'error')).to.deep.equal(['Error: timeout of 5000ms exceeded']);
            expect(env.timers).to.be.empty;
        });

        it('creates the states of the wbec and of every box', async () => {
            const env = setup(buildConfig(), stub => {
                stub.requestConfig = sinon.stub().resolves({ cfgCntWb: 2, cfgChargeLog: 0, cfgPvCycleTime: 30 });
            });

            await runReady(env.adapter);

            for (const id of ['wbec.version', 'modbus.state.millis', 'rfid.lastId', 'pv.mode', 'wifi.rssi']) {
                expect(object(env, id), id).to.have.property('type', 'state');
            }
            for (const box of ['box0', 'box1']) {
                expect(object(env, box).type).to.equal('device');
                expect(object(env, `${box}.currLim`).common).to.include({ type: 'number', unit: 'A', write: true });
                expect(stateValue(env, `${box}.powerTarget`)).to.equal(null);
                expect(stateValue(env, `${box}.phasesAvailable`)).to.equal(1);
            }
            expect(object(env, 'box2')).to.equal(undefined);
            expect(env.adapter.subscribeStates.calledWith('box1.currLim')).to.equal(true);
            expect(env.adapter.subscribeStates.calledWith('pv.*')).to.equal(true);
        });
    });

    describe('configuration states', () => {
        it('mirrors the configuration of the wallbox as read-only states with translated names', async () => {
            const env = setup();

            await runReady(env.adapter);

            expect(stateValue(env, 'cfg.cfgPvCycleTime')).to.equal(30);
            expect(object(env, 'cfg.cfgPvCycleTime').common).to.include({ type: 'number', write: false });
            expect(stateValue(env, 'cfg.cfgApSsid')).to.equal('wbec');
            expect(object(env, 'cfg.cfgApSsid').common.type).to.equal('string');
            expect(object(env, 'cfg.cfgApSsid').common.name.de).to.equal('(!) Name des initialen Access Points');
        });

        it('sanitizes configuration keys into valid object ids', async () => {
            const env = setup(buildConfig(), stub => {
                stub.requestConfig = sinon.stub().resolves({ cfgCntWb: 0, 'cfg.Mqtt Topic': 'wbec/power', 'cfg*Star': 1 });
            });

            await runReady(env.adapter);

            expect(stateValue(env, 'cfg.cfg_Mqtt_Topic')).to.equal('wbec/power');
            expect(stateValue(env, 'cfg.cfg_Star')).to.equal(1);
            // Untranslated keys keep their raw name.
            expect(object(env, 'cfg.cfg_Mqtt_Topic').common.name).to.equal('cfg.Mqtt Topic');
        });

        it('removes configuration states of a previous run first', async () => {
            const env = setup();
            env.database.publishObject({ _id: 'wbec.0.cfg', type: 'device', common: {}, native: {} });

            await runReady(env.adapter);

            expect(env.adapter.delObject.calledWith('cfg')).to.equal(true);
        });
    });

    describe('timers', () => {
        it('polls with the request interval and requests the first data after one second', async () => {
            const env = setup();

            await runReady(env.adapter);

            expect(env.timers.map(({ kind, ms }) => `${kind} ${ms}`)).to.deep.equal(['interval 60000', 'timeout 1000']);
        });

        it('never polls faster than the rate limit of the client allows', async () => {
            const env = setup(buildConfig({ requestInterval: 1, maxRequestInterval: 5000 }));

            await runReady(env.adapter);

            expect(env.timers[0].ms).to.equal(5500);
        });

        it('bounds intervals to what setInterval accepts', async () => {
            const huge = setup(buildConfig({ requestInterval: 10_000_000 }));
            await runReady(huge.adapter);
            expect(huge.timers[0].ms).to.equal(0x7fffffff);

            const tiny = setup(buildConfig({ requestInterval: 0, maxRequestInterval: 0 }));
            await runReady(tiny.adapter);
            expect(tiny.timers[0].ms).to.equal(16);
        });

        it('throttles updates to the rate limit of the client', () => {
            const env = setup(buildConfig({ maxRequestInterval: 2000 }));

            expect(env.throttles).to.deep.equal([2200]);
        });

        it('schedules a charge log request per box, staggered by the rate limit', async () => {
            const env = setup(buildConfig({ maxRequestInterval: 1000 }), stub => {
                stub.requestConfig = sinon.stub().resolves({ cfgCntWb: 2, cfgChargeLog: 1 });
            });

            await runReady(env.adapter);

            expect(env.timers.slice(2).map(({ ms }) => ms)).to.deep.equal([3000, 4000]);
        });
    });

    describe('polling', () => {
        it('writes the values of the wbec, scaling currents and temperature from 1/10', async () => {
            const env = setup();

            await startAndPoll(env);

            expect(stateValue(env, 'info.connection')).to.equal(true);
            expect(stateValue(env, 'box0.currLim')).to.equal(16);
            expect(stateValue(env, 'box0.currL1')).to.equal(16);
            expect(stateValue(env, 'box0.currL2')).to.equal(15.8);
            expect(stateValue(env, 'box0.currL3')).to.equal(0);
            expect(stateValue(env, 'box0.pcbTemp')).to.equal(32.5);
            expect(stateValue(env, 'box0.voltL1')).to.equal(230);
            expect(stateValue(env, 'box0.power')).to.equal(7360);
            expect(stateValue(env, 'wbec.version')).to.equal('v0.5.0');
            expect(stateValue(env, 'modbus.state.millis')).to.equal(123456);
            expect(stateValue(env, 'rfid.release')).to.equal(true);
            expect(stateValue(env, 'pv.watt')).to.equal(-3500);
            expect(stateValue(env, 'wifi.mac')).to.equal('AA:BB:CC:DD:EE:FF');
        });

        it('counts the phases carrying more than 6 A', async () => {
            const env = setup();

            await startAndPoll(env);

            expect(stateValue(env, 'box0.phases')).to.equal(2);
            expect(stateValue(env, 'box0.phasesAvailable')).to.equal(2);
        });

        it('keeps the available phases while the vehicle does not charge', async () => {
            const env = setup();
            await startAndPoll(env);
            client().requestJson.resolves(jsonWithBox({ currL1: 0, currL2: 0, currL3: 0 }));

            await env.timers[0].callback();

            expect(stateValue(env, 'box0.phases')).to.equal(0);
            expect(stateValue(env, 'box0.phasesAvailable')).to.equal(2);
        });

        const chgStatCases: [number, boolean, boolean, boolean][] = [
            // chgStat, vehiclePlugged, vehicleChargingRequest, chargingAllowed
            [2, false, false, false],
            [3, false, false, true],
            [4, true, false, false],
            [5, true, false, true],
            [6, true, true, false],
            [7, true, true, true],
        ];
        for (const [chgStat, plugged, request, allowed] of chgStatCases) {
            it(`derives plugged=${plugged}, request=${request}, allowed=${allowed} from chgStat ${chgStat}`, async () => {
                const env = setup(buildConfig(), stub => {
                    stub.requestJson = sinon.stub().resolves(jsonWithBox({ chgStat }));
                });

                await startAndPoll(env);

                expect(stateValue(env, 'box0.vehiclePlugged'), 'vehiclePlugged').to.equal(plugged);
                expect(stateValue(env, 'box0.vehicleChargingRequest'), 'vehicleChargingRequest').to.equal(request);
                expect(stateValue(env, 'box0.chargingAllowed'), 'chargingAllowed').to.equal(allowed);
            });
        }

        it('leaves the derived states untouched for error states', async () => {
            const env = setup(buildConfig(), stub => {
                stub.requestJson = sinon.stub().resolves(jsonWithBox({ chgStat: 9 }));
            });

            await startAndPoll(env);

            expect(stateValue(env, 'box0.vehiclePlugged')).to.equal(undefined);
        });

        it('warns about an invalid response code', async () => {
            const env = setup(buildConfig(), stub => {
                stub.requestJson = sinon.stub().resolves(jsonWithBox({ resCode: '2' }));
            });

            await startAndPoll(env);

            expect(logged(env, 'warn')).to.deep.equal(['Received invalid response code for Box 0 (resCode=2)']);
        });

        it('skips boxes the wbec reports as null', async () => {
            const env = setup(buildConfig(), stub => {
                stub.requestJson = sinon.stub().resolves({ ...structuredClone(json), box: [null] });
            });

            await startAndPoll(env);

            expect(logged(env, 'error')).to.be.empty;
            expect(stateValue(env, 'box0.chgStat')).to.equal(undefined);
            expect(stateValue(env, 'wbec.version')).to.equal('v0.5.0');
        });

        it('resets the connection if the wbec does not answer', async () => {
            const env = setup();
            await startAndPoll(env);
            client().requestJson.rejects(new Error('connect EHOSTUNREACH 192.168.0.20:80'));

            await env.timers[0].callback();

            expect(stateValue(env, 'info.connection')).to.equal(false);
            expect(logged(env, 'error')[0]).to.include('EHOSTUNREACH');
        });
    });

    describe('charge log', () => {
        /** @returns an environment with charge log enabled and its timer run */
        async function withChargeLog(): Promise<WbecEnvironment> {
            const env = setup(buildConfig(), stub => {
                stub.requestConfig = sinon.stub().resolves({ cfgCntWb: 1, cfgChargeLog: 1 });
            });
            await runReady(env.adapter);
            await env.timers[2].callback();
            return env;
        }

        it('writes the last ten entries, newest with the highest index', async () => {
            const env = await withChargeLog();

            expect(client().requestChargeLog.calledOnceWith(0, 10)).to.equal(true);
            expect(stateValue(env, 'box0.chargeLog.1.timestamp')).to.equal(1764316800);
            expect(stateValue(env, 'box0.chargeLog.1.energy')).to.equal(7200);
            expect(stateValue(env, 'box0.chargeLog.0.duration')).to.equal(1800);
            expect(stateValue(env, 'box0.chargeLog.0.user')).to.equal(2);
            expect(object(env, 'box0.chargeLog.1.energy').common).to.include({ unit: 'Wh', role: 'value.energy' });
        });

        it('warns about an invalid charge log', async () => {
            const env = setup(buildConfig(), stub => {
                stub.requestConfig = sinon.stub().resolves({ cfgCntWb: 1, cfgChargeLog: 1 });
                stub.requestChargeLog = sinon.stub().resolves({ error: 'busy' });
            });
            await runReady(env.adapter);

            await env.timers[2].callback();

            expect(logged(env, 'warn')).to.deep.equal(['Received invalid charge log format for Box: 0']);
        });
    });

    describe('unload', () => {
        it('clears the timers and resets the request queue of the client', async () => {
            const env = setup();
            await runReady(env.adapter);

            await runUnload(env.adapter);

            expect(activeTimers(env)).to.be.empty;
            expect(client().clientReset.calledOnce).to.equal(true);
        });

        it('calls the callback if the adapter never created a client', async () => {
            const env = setup(buildConfig({ host: '' }));
            await runReady(env.adapter);

            await runUnload(env.adapter);
        });
    });
});
