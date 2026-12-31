// A local stand-in for the three Apify API endpoints the script uses, so the tests need no token, no account and no internet:
//   POST /v2/actors/<actor>/runs      start a run (answers with the run, status READY; /v2/acts/ is the older name of the same path)
//   GET  /v2/actor-runs/<runId>       the run, with the final status of the scenario
//   GET  /v2/datasets/<id>/items      the rows of the scenario, page by page, with Apify's pagination headers
// Every request is recorded in `seen`, so a test can check what the script sent.
import { createServer } from 'node:http';

const json = (res, code, body, headers = {}) => {
    res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', ...headers });
    res.end(JSON.stringify(body));
};
const apiError = (res, code, type, message) => json(res, code, { error: { type, message } });

export async function startStandIn(scenario = {}) {
    const s = {
        runId: 'SampleRun0000001',
        actId: 'SampleActor00001',
        datasetId: 'SampleDataset001',
        status: 'SUCCEEDED',
        statusMessage: null,
        startedAt: '2026-12-31T06:17:03.000Z',
        finishedAt: '2026-12-31T06:17:41.000Z',
        rows: [],
        startError: null, // { code, type, message } answered to the start request
        runError: null, // { code, type, message } answered when the run is read
        datasetError: null, // { code, type, message } answered to the items request
        dropStartAnswer: false, // true: the run is created, then the connection of the first start request is cut
        ...scenario,
    };
    const seen = [];
    let created = 0;
    const run = (status) => ({
        id: s.runId,
        actId: s.actId,
        status,
        statusMessage: status === 'READY' ? null : s.statusMessage,
        startedAt: s.startedAt,
        finishedAt: status === 'READY' ? null : s.finishedAt,
        defaultDatasetId: s.datasetId,
        defaultKeyValueStoreId: 'SampleStore00001',
    });

    const server = createServer((req, res) => {
        const chunks = [];
        req.on('data', (c) => chunks.push(c));
        req.on('end', () => {
            const url = new URL(req.url, 'http://stand-in');
            const raw = Buffer.concat(chunks).toString('utf8');
            let body = null;
            try { body = raw ? JSON.parse(raw) : null; } catch { body = raw; }
            seen.push({ method: req.method, path: url.pathname, query: Object.fromEntries(url.searchParams), auth: req.headers.authorization ?? null, body });

            if (req.method === 'POST' && /^\/v2\/(acts|actors)\/aemon~ats-jobs-scraper\/runs$/.test(url.pathname)) {
                if (s.startError) return apiError(res, s.startError.code, s.startError.type, s.startError.message);
                created += 1;
                if (s.dropStartAnswer && created === 1) return req.socket.destroy();
                return json(res, 201, { data: run('READY') });
            }
            if (req.method === 'GET' && url.pathname === `/v2/actor-runs/${s.runId}` && s.runError) return apiError(res, s.runError.code, s.runError.type, s.runError.message);
            if (req.method === 'GET' && url.pathname === `/v2/actor-runs/${s.runId}`) return json(res, 200, { data: run(s.status) });
            if (req.method === 'GET' && url.pathname === `/v2/datasets/${s.datasetId}/items`) {
                if (s.datasetError) return apiError(res, s.datasetError.code, s.datasetError.type, s.datasetError.message);
                const offset = Number(url.searchParams.get('offset') ?? 0);
                const limit = Number(url.searchParams.get('limit') ?? 999999999999);
                const page = s.rows.slice(offset, offset + limit);
                return json(res, 200, page, {
                    'x-apify-pagination-total': String(s.rows.length),
                    'x-apify-pagination-offset': String(offset),
                    'x-apify-pagination-limit': String(limit),
                    'x-apify-pagination-count': String(page.length),
                    'x-apify-pagination-desc': 'false',
                });
            }
            return apiError(res, 404, 'record-not-found', `The stand-in has no ${req.method} ${url.pathname}`);
        });
    });
    await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
    const { port } = server.address();
    return {
        baseUrl: `http://127.0.0.1:${port}`,
        seen,
        runsCreated: () => created,
        close: () => new Promise((resolve) => { server.close(resolve); }),
    };
}
