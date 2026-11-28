import sinon from 'sinon';
import { createMockEnvironment, esModule, loadAdapter, type MockEnvironment } from './mockAdapter';
import cfg from '../fixtures/cfg.json';
import json from '../fixtures/json.json';
import chargeLog from '../fixtures/chargelog.json';

/** Replaces `wbec-client`; records instances and stubs every request. */
export class WbecClientStub {
    public static instances: WbecClientStub[] = [];
    /** Runs on construction, lets a test replace single stubs before main.ts uses them. */
    public static configure: ((client: WbecClientStub) => void) | null = null;

    public requestConfig = sinon.stub().resolves(structuredClone(cfg));
    public requestJson = sinon.stub().resolves(structuredClone(json));
    public requestChargeLog = sinon.stub().resolves(structuredClone(chargeLog));
    public setPvValue = sinon.stub().resolves({});
    public setCurrentLimit = sinon.stub().resolves({});
    public setFailsafeCurrentLimit = sinon.stub().resolves({});
    public setWatchdogTimeout = sinon.stub().resolves({});
    public setStandby = sinon.stub().resolves({});
    public setRemLock = sinon.stub().resolves({});
    public clientReset = sinon.spy();

    /**
     * @param host host passed by main.ts
     * @param options client options passed by main.ts
     * @param options.timeout request timeout in ms
     * @param options.maxRequestInterval minimum time between two requests in ms
     */
    public constructor(
        public readonly host: string,
        public readonly options: { timeout: number; maxRequestInterval: number },
    ) {
        WbecClientStub.instances.push(this);
        WbecClientStub.configure?.(this);
    }
}

/** A wiring test environment of the wbec adapter. */
export interface WbecEnvironment extends MockEnvironment {
    /** Wait times passed to lodash.throttle, in call order */
    throttles: number[];
}

/**
 * @param overrides differing configuration values
 * @returns a usable instance configuration
 */
export const buildConfig = (overrides: Partial<ioBroker.AdapterConfig> = {}): ioBroker.AdapterConfig => ({
    host: '192.168.0.20',
    requestInterval: 60,
    energyMeterId: null,
    requestTimeout: 5000,
    maxRequestInterval: 1000,
    ...overrides,
});

/**
 * Loads main.ts with the mock adapter, a stubbed wbec client and a pass-through throttle
 * (lodash.throttle would defer calls with real timers).
 *
 * @param config instance configuration
 * @param configure adjusts the client stub right after main.ts created it
 * @returns the environment
 */
export function setup(
    config: ioBroker.AdapterConfig = buildConfig(),
    configure: ((client: WbecClientStub) => void) | null = null,
): WbecEnvironment {
    WbecClientStub.instances = [];
    WbecClientStub.configure = configure;
    const env = createMockEnvironment('wbec', config);
    const throttles: number[] = [];
    loadAdapter(env, {
        'wbec-client/dist/WbecClient': esModule(WbecClientStub),
        lodash: {
            throttle: <T>(fn: T, wait: number): T => {
                throttles.push(wait);
                return fn;
            },
            '@noCallThru': true,
        },
    });
    return { ...env, throttles };
}

/** @returns the client created by main.ts */
export function client(): WbecClientStub {
    if (WbecClientStub.instances.length !== 1) {
        throw new Error(`expected one client, got ${WbecClientStub.instances.length}`);
    }
    return WbecClientStub.instances[0];
}

/**
 * Sends a state change to the adapter as js-controller would.
 *
 * @param env environment
 * @param id full state id
 * @param val new value
 * @param ack acknowledged flag
 */
export async function changeState(env: MockEnvironment, id: string, val: ioBroker.StateValue, ack = false): Promise<void> {
    await env.adapter.stateChangeHandler(id, { val, ack, ts: Date.now(), lc: Date.now(), from: 'test' });
}
