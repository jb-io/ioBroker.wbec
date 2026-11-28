const http = require('node:http');
const path = require('node:path');
const fs = require('node:fs');

/** Directory with the recorded device responses shared with the unit tests. */
const FIXTURES = path.join(__dirname, '..', 'fixtures');

/**
 * Reads a JSON fixture; every call returns a fresh copy so tests can mutate it.
 *
 * @param {string} name file name inside test/fixtures
 */
const fixture = name => JSON.parse(fs.readFileSync(path.join(FIXTURES, name), 'utf8'));

/**
 * Local HTTP mock of the wbec REST API (see wbec.swagger.yaml).
 *
 * Supported endpoints: `GET /cfg`, `GET /json` (incl. the setter parameters `currLim`, `currFs`,
 * `wdTmOut`, `remLock`, `standby` with `id`), `GET /pv` (incl. `pvMode`, `pvWatt`, `pvWbId`) and
 * `GET /chargelog?id=&len=`. Every request is recorded in `requests`.
 */
class WbecMock {
    /** Loads the fixtures and creates the (not yet listening) server. */
    constructor() {
        /** Response of GET /cfg */
        this.cfg = fixture('cfg.json');
        /** Response of GET /json */
        this.json = fixture('json.json');
        /** Response of GET /chargelog */
        this.chargeLog = fixture('chargelog.json');
        /** All received requests: path, query parameters and time */
        this.requests = [];
        this.server = http.createServer((req, res) => this.handle(req, res));
    }

    /**
     * Starts listening on a dynamic port on 127.0.0.1.
     *
     * @returns {Promise<string>} host as expected by the adapter config (without protocol)
     */
    start() {
        return new Promise((resolve, reject) => {
            this.server.once('error', reject);
            this.server.listen(0, '127.0.0.1', () => {
                const address = this.server.address();
                resolve(`127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`);
            });
        });
    }

    /** Stops the server and drops open keep-alive connections. */
    stop() {
        return new Promise(resolve => {
            this.server.closeAllConnections();
            this.server.close(() => resolve(undefined));
        });
    }

    /**
     * Changes values of a box in the GET /json response.
     *
     * @param {number} id box index
     * @param {Record<string, number | string>} values values to merge in
     */
    setBox(id, values) {
        Object.assign(this.json.box[id], values);
    }

    /**
     * Returns the requests matching the path and (a subset of) the query parameters.
     *
     * @param {string} pathname e.g. "/json"
     * @param {Record<string, string>} [query] expected query parameters
     */
    find(pathname, query = {}) {
        return this.requests.filter(
            request =>
                request.path === pathname &&
                Object.entries(query).every(([key, value]) => request.query[key] === String(value)),
        );
    }

    /**
     * @param {import('node:http').IncomingMessage} req request
     * @param {import('node:http').ServerResponse} res response
     */
    handle(req, res) {
        const url = new URL(req.url || '/', 'http://127.0.0.1');
        const query = Object.fromEntries(url.searchParams.entries());
        this.requests.push({ path: url.pathname, query, time: Date.now() });

        let body;
        if (req.method !== 'GET') {
            body = undefined;
        } else if (url.pathname === '/cfg') {
            body = this.cfg;
        } else if (url.pathname === '/json') {
            const box = query.id !== undefined ? this.json.box[Number(query.id)] : undefined;
            for (const key of ['currLim', 'currFs', 'wdTmOut', 'remLock', 'standby']) {
                if (box && query[key] !== undefined) {
                    box[key] = Number(query[key]);
                }
            }
            body = this.json;
        } else if (url.pathname === '/pv') {
            const mapping = { pvMode: 'mode', pvWatt: 'watt', pvWbId: 'wbId' };
            for (const [param, key] of Object.entries(mapping)) {
                if (query[param] !== undefined) {
                    this.json.pv[key] = Number(query[param]);
                }
            }
            body = this.json.pv;
        } else if (url.pathname === '/chargelog') {
            body = this.chargeLog;
        }

        if (body === undefined) {
            res.writeHead(404, { 'Content-Type': 'text/plain' });
            res.end('Not found');
            return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(body));
    }
}

module.exports = { WbecMock };
