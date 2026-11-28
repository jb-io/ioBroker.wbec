import { expect } from 'chai';
import { logged, runReady, runTimers, stateValue } from './helpers/mockAdapter';
import { buildConfig, changeState, client, setup, type WbecEnvironment } from './helpers/wbec';

/**
 * Starts the adapter, runs the first poll and forgets the timers created so far, so a test
 * can check whether a state change requested an update.
 *
 * @param config instance configuration
 * @returns the environment
 */
async function started(config = buildConfig()): Promise<WbecEnvironment> {
    const env = setup(config);
    await runReady(env.adapter);
    await runTimers(env, 'timeout');
    env.timers.length = 0;
    return env;
}

/**
 * @param env environment
 * @returns true if an update (poll after one second) was scheduled
 */
const updateRequested = (env: WbecEnvironment): boolean =>
    env.timers.some(({ kind, ms }) => kind === 'timeout' && ms === 1000);

/**
 * Sends a message to the adapter as sendTo() would.
 *
 * @param env environment
 * @param command message command
 * @param message message payload
 */
async function sendTo(env: WbecEnvironment, command: string, message: Record<string, unknown>): Promise<void> {
    await env.adapter.messageHandler({ command, message, from: 'system.adapter.javascript.0', _id: 1 });
}

describe('main (control)', () => {
    describe('current limit', () => {
        for (const [requested, sent] of [
            [10, 100],
            [7.25, 73],
            [5.9, 0],
            [16, 160],
            [32, 160],
        ]) {
            it(`sends ${requested} A as ${sent} (1/10 A, below 6 A off, at most 16 A)`, async () => {
                const env = await started();

                await changeState(env, 'wbec.0.box0.currLim', requested);

                expect(client().setCurrentLimit.calledOnceWith(0, sent)).to.equal(true);
            });
        }

        it('clears the power target, because the limit was set directly', async () => {
            const env = await started();
            env.database.publishState('wbec.0.box0.powerTarget', { val: 5000, ack: true });

            await changeState(env, 'wbec.0.box0.currLim', 10);

            expect(stateValue(env, 'box0.powerTarget')).to.equal(null);
            expect(updateRequested(env)).to.equal(true);
        });

        it('ignores acknowledged values written by the adapter itself', async () => {
            const env = await started();

            await changeState(env, 'wbec.0.box0.currLim', 10, true);

            expect(client().setCurrentLimit.called).to.equal(false);
            expect(updateRequested(env)).to.equal(false);
        });

        it('addresses the box from the state id', async () => {
            const env = await started();

            await changeState(env, 'wbec.0.box3.currLim', 8);

            expect(client().setCurrentLimit.calledOnceWith(3, 80)).to.equal(true);
        });

        it('logs a failing request instead of throwing', async () => {
            const env = await started();
            client().setCurrentLimit.rejects(new Error('busy'));

            await changeState(env, 'wbec.0.box0.currLim', 10);

            expect(logged(env, 'error')[0]).to.include('Error while setting current limit for Box: 0 to 10');
        });
    });

    describe('box settings', () => {
        it('sends the failsafe current in 1/10 A', async () => {
            const env = await started();

            await changeState(env, 'wbec.0.box0.currFs', 6);

            expect(client().setFailsafeCurrentLimit.calledOnceWith(0, 60)).to.equal(true);
            expect(updateRequested(env)).to.equal(true);
        });

        it('sends standby, remote lock and watchdog timeout as numbers', async () => {
            const env = await started();

            await changeState(env, 'wbec.0.box0.standby', '4');
            await changeState(env, 'wbec.0.box0.remLock', true);
            await changeState(env, 'wbec.0.box0.wdTmOut', 30000);

            expect(client().setStandby.calledOnceWith(0, 4)).to.equal(true);
            expect(client().setRemLock.calledOnceWith(0, 1)).to.equal(true);
            expect(client().setWatchdogTimeout.calledOnceWith(0, 30000)).to.equal(true);
        });

        it('does not request an update if a setting fails', async () => {
            const env = await started();
            client().setStandby.rejects(new Error('busy'));

            await changeState(env, 'wbec.0.box0.standby', 0);

            expect(updateRequested(env)).to.equal(false);
            expect(logged(env, 'error')[0]).to.include('Error while setting standby for Box: 0 to 0');
        });
    });

    describe('power target', () => {
        /**
         * @param env environment
         * @param phases available phases
         * @param volts voltage of each phase
         */
        const prepare = (env: WbecEnvironment, phases: number, volts: (number | undefined)[]): void => {
            env.database.publishState('wbec.0.box0.phasesAvailable', { val: phases, ack: true });
            volts.forEach((volt, index) => {
                if (volt === undefined) {
                    env.database.deleteState(`wbec.0.box0.voltL${index + 1}`);
                } else {
                    env.database.publishState(`wbec.0.box0.voltL${index + 1}`, { val: volt, ack: true });
                }
            });
        };

        for (const [watts, phases, sent] of [
            [11040, 3, 160],
            [4140, 3, 60],
            [3680, 1, 160],
            [2300, 1, 100],
            [1000, 3, 0],
        ]) {
            it(`turns ${watts} W on ${phases} phase(s) at 230 V into ${sent / 10} A`, async () => {
                const env = await started();
                prepare(env, phases, [230, 230, 230]);
                // js-controller has stored the command before it calls the handler.
                env.database.publishState('wbec.0.box0.powerTarget', { val: watts, ack: false });

                await changeState(env, 'wbec.0.box0.powerTarget', watts);

                expect(client().setCurrentLimit.lastCall?.args).to.deep.equal([0, sent]);
            });
        }

        it('recalculates from the state, acknowledges it and requests an update', async () => {
            const env = await started();
            prepare(env, 3, [230, 230, 230]);
            env.database.publishState('wbec.0.box0.powerTarget', { val: 6900, ack: false });

            await changeState(env, 'wbec.0.box0.powerTarget', 6900);

            expect(client().setCurrentLimit.calledOnceWith(0, 100)).to.equal(true);
            expect(env.database.getState('wbec.0.box0.powerTarget')).to.include({ val: 6900, ack: true });
            expect(updateRequested(env)).to.equal(true);
        });

        it('averages the voltages of the phases that report one', async () => {
            const env = await started();
            prepare(env, 1, [240, undefined, undefined]);
            env.database.publishState('wbec.0.box0.powerTarget', { val: 2400, ack: false });

            await changeState(env, 'wbec.0.box0.powerTarget', 2400);

            expect(client().setCurrentLimit.calledOnceWith(0, 100)).to.equal(true);
        });

        it('turns charging off without voltage', async () => {
            const env = await started();
            prepare(env, 3, [0, 0, 0]);
            env.database.publishState('wbec.0.box0.powerTarget', { val: 6900, ack: false });

            await changeState(env, 'wbec.0.box0.powerTarget', 6900);

            expect(client().setCurrentLimit.calledOnceWith(0, 0)).to.equal(true);
        });

        it('does nothing while no power target is set', async () => {
            const env = await started();
            env.database.publishState('wbec.0.box0.powerTarget', { val: null, ack: false });

            await changeState(env, 'wbec.0.box0.powerTarget', null);

            expect(client().setCurrentLimit.called).to.equal(false);
        });

        it('recalculates when the number of available phases changes', async () => {
            const env = await started();
            prepare(env, 1, [230, 230, 230]);
            env.database.publishState('wbec.0.box0.powerTarget', { val: 6900, ack: true });

            await changeState(env, 'wbec.0.box0.phasesAvailable', 1, true);
            expect(client().setCurrentLimit.lastCall?.args).to.deep.equal([0, 160]);

            prepare(env, 3, [230, 230, 230]);
            await changeState(env, 'wbec.0.box0.phasesAvailable', 3, true);
            expect(client().setCurrentLimit.lastCall?.args).to.deep.equal([0, 100]);

            // Same value again: nothing to do.
            await changeState(env, 'wbec.0.box0.phasesAvailable', 3, true);
            expect(client().setCurrentLimit.callCount).to.equal(2);
        });
    });

    describe('charge state changes', () => {
        it('falls back to one available phase when the vehicle is unplugged', async () => {
            const env = await started();
            env.database.publishState('wbec.0.box0.phasesAvailable', { val: 3, ack: true });

            await changeState(env, 'wbec.0.box0.chgStat', 7, true);
            await changeState(env, 'wbec.0.box0.chgStat', 3, true);

            expect(stateValue(env, 'box0.phasesAvailable')).to.equal(1);
        });

        it('refreshes the charge log after a charge state change if enabled', async () => {
            const env = setup(buildConfig(), stub => {
                stub.requestConfig.resolves({ cfgCntWb: 1, cfgChargeLog: 1 });
            });
            await runReady(env.adapter);

            await changeState(env, 'wbec.0.box0.chgStat', 7, true);
            expect(client().requestChargeLog.called, 'first value').to.equal(false);
            await changeState(env, 'wbec.0.box0.chgStat', 5, true);

            expect(client().requestChargeLog.calledOnceWith(0, 10)).to.equal(true);
        });
    });

    describe('pv', () => {
        for (const [state, value, parameters] of [
            ['mode', 3, { pvMode: 3 }],
            ['watt', -4200, { pvWatt: -4200 }],
            ['wbId', 1, { pvWbId: 1 }],
        ] as const) {
            it(`forwards pv.${state} as ${Object.keys(parameters)[0]}`, async () => {
                const env = await started();

                await changeState(env, `wbec.0.pv.${state}`, value);

                expect(client().setPvValue.calledOnceWith(parameters)).to.equal(true);
                expect(updateRequested(env)).to.equal(true);
            });
        }

        it('ignores acknowledged pv values', async () => {
            const env = await started();

            await changeState(env, 'wbec.0.pv.watt', 100, true);

            expect(client().setPvValue.called).to.equal(false);
        });

        it('logs a failing pv request', async () => {
            const env = await started();
            client().setPvValue.rejects(new Error('busy'));

            await changeState(env, 'wbec.0.pv.mode', 1);

            expect(logged(env, 'error')[0]).to.include('Error while setting pv value for parameter: mode to 1');
            expect(updateRequested(env)).to.equal(false);
        });
    });

    describe('energy meter', () => {
        it('subscribes the configured energy meter and throttles it to the pv cycle time', async () => {
            const env = setup(buildConfig({ energyMeterId: 'smartmeter.0.power' }));

            await runReady(env.adapter);

            expect(env.adapter.subscribeForeignStates.calledOnceWith('smartmeter.0.power')).to.equal(true);
            // update (1.1 x maxRequestInterval) and the energy meter (cfgPvCycleTime = 30 s)
            expect(env.throttles).to.deep.equal([1100, 30000]);
        });

        it('does not subscribe anything without energy meter', async () => {
            const env = setup();

            await runReady(env.adapter);

            expect(env.adapter.subscribeForeignStates.called).to.equal(false);
        });
    });

    describe('messages', () => {
        it('setCurrLim clears the power target and sends the limit', async () => {
            const env = await started();
            env.database.publishState('wbec.0.box1.powerTarget', { val: 5000, ack: true });

            await sendTo(env, 'setCurrLim', { id: 1, currLim: 8 });

            expect(stateValue(env, 'box1.powerTarget')).to.equal(null);
            expect(client().setCurrentLimit.calledOnceWith(1, 80)).to.equal(true);
        });

        it('setPowerTarget writes the target as command for the state change handler', async () => {
            const env = await started();

            await sendTo(env, 'setPowerTarget', { id: 0, powerTarget: 4140 });

            expect(env.database.getState('wbec.0.box0.powerTarget')).to.include({ val: 4140, ack: false });
            expect(client().setCurrentLimit.called).to.equal(false);
        });

        for (const [command, message, warning] of [
            ['setCurrLim', { currLim: 8 }, 'No value "id" found in message'],
            ['setCurrLim', { id: 0 }, 'No value "currLim" found in message'],
            ['setPowerTarget', { powerTarget: 1000 }, 'No value "id" found in message'],
            ['setPowerTarget', { id: 0 }, 'No value "powerTarget" found in message'],
            ['reboot', {}, 'Received unknown message: reboot'],
        ] as const) {
            it(`warns about ${command} ${JSON.stringify(message)}`, async () => {
                const env = await started();

                await sendTo(env, command, message);

                expect(logged(env, 'warn')).to.deep.equal([warning]);
                expect(client().setCurrentLimit.called).to.equal(false);
            });
        }
    });
});
