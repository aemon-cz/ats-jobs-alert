// Offline tests: the real apify-client against a local stand-in for the Apify API (test/stand-in.mjs).
// No token, no account, no internet, no cost. Run: npm test
// UPDATE_SAMPLE=1 npm test rewrites sample/ from test/fixtures/sample-rows.json.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readdir, readFile, rm, writeFile, mkdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
    CONFIG_KEYS, CSV_COLUMNS, ConfigError, MAX_COMPANIES, RUN_TIMEOUT_SECS, csvCell, ghCommand, loadConfig, mdText, oneLine, parseArgs,
    runAlert, sortNewestFirst, toCsv,
} from '../new-jobs-alert.mjs';
import { startStandIn } from './stand-in.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = path.join(ROOT, 'new-jobs-alert.mjs');
const TOKEN = `apify_api_${'StandIn'.repeat(5)}`; // made up; the stand-in accepts anything
const readJson = async (p) => JSON.parse(await readFile(p, 'utf8'));
const lf = (s) => s.replace(/\r\n/g, '\n');
const SAMPLE_ROWS = await readJson(path.join(ROOT, 'test', 'fixtures', 'sample-rows.json'));
const DEFAULT_CONFIG = await readJson(path.join(ROOT, 'alert.config.json'));

const okRow = (n, extra = {}) => ({
    status: 'ok', ats: 'greenhouse', companyToken: 'examplerobotics', companyName: 'Example Robotics', jobId: String(4000000 + n),
    title: `Job ${n}`, locations: ['Berlin'], postedAt: new Date(Date.UTC(2026, 11, 1) + n * 60000).toISOString(),
    url: `https://job-boards.greenhouse.io/examplerobotics/jobs/${4000000 + n}`, ...extra,
});

/** Starts the stand-in, runs the script as a separate process against it, and returns what came out. */
async function runCli({ scenario = {}, config = DEFAULT_CONFIG, token = TOKEN, env = {}, args = null } = {}) {
    const stand = await startStandIn(scenario);
    const dir = await mkdtemp(path.join(os.tmpdir(), 'ats-alert-test-'));
    const cfg = path.join(dir, 'alert.config.json');
    const outDir = path.join(dir, 'out');
    await writeFile(cfg, typeof config === 'string' ? config : JSON.stringify(config), 'utf8');
    const childEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GITHUB_') && !k.startsWith('APIFY_')));
    Object.assign(childEnv, { APIFY_API_BASE_URL: stand.baseUrl, ...env });
    if (token) childEnv.APIFY_TOKEN = token;
    try {
        const result = await new Promise((resolve, reject) => {
            const child = spawn(process.execPath, [SCRIPT, ...(args ?? ['--config', cfg, '--out', outDir])], { cwd: dir, env: childEnv });
            let stdout = '';
            let stderr = '';
            child.stdout.on('data', (d) => { stdout += d; });
            child.stderr.on('data', (d) => { stderr += d; });
            child.on('error', reject);
            child.on('close', (code) => resolve({ code, stdout, stderr }));
        });
        const file = async (name) => (existsSync(path.join(outDir, name)) ? readFile(path.join(outDir, name), 'utf8') : null);
        return { ...result, runsCreated: stand.runsCreated(), seen: stand.seen, dir, outDir, json: await file('new-jobs.json'), csv: await file('new-jobs.csv'), summary: await file('summary.md') };
    } finally {
        await stand.close();
    }
}

const starts = (seen) => seen.filter((r) => r.method === 'POST' && r.path.endsWith('/runs'));
const itemReads = (seen) => seen.filter((r) => r.path.endsWith('/items'));

// ---------- the config and the Actor input ----------

test('the shipped config is valid and asks for only new jobs of the named companies', () => {
    const { input, runOptions } = loadConfig(DEFAULT_CONFIG);
    assert.equal(input.onlyNew, true);
    assert.equal(input.stateName, 'atsjobsalert');
    assert.deepEqual(input.companies, DEFAULT_CONFIG.companies);
    assert.equal(input.searchAllBoards, undefined);
    assert.equal(input.maxJobsPerCompany, 5000);
    assert.equal(runOptions.maxTotalChargeUsd, DEFAULT_CONFIG.maxCostUsd);
    assert.equal(runOptions.timeout, RUN_TIMEOUT_SECS);
    assert.equal(runOptions.log, null);
});

test('a search across the whole board list is refused, also when switched off', () => {
    for (const extra of [{ searchAllBoards: true }, { searchAllBoards: false }, { maxBoardsToScan: 100 }, { skipBoards: 500 }]) {
        assert.throws(() => loadConfig({ ...DEFAULT_CONFIG, ...extra }), (e) => e instanceof ConfigError && /companies you name/.test(e.message));
    }
});

test('config mistakes are errors, not silent defaults', () => {
    const bad = [
        [{ companies: [] }, /at least one company/],
        [{ companies: 'greenhouse:stripe' }, /list of text/],
        [{ companies: [1] }, /list of text/],
        [{ companies: Array.from({ length: MAX_COMPANIES + 1 }, (_, i) => `greenhouse:b${i}`) }, /at most 1000/],
        [{ stateName: 'my-alert' }, /letters or digits/],
        [{ stateName: '' }, /letters or digits/],
        [{ stateName: 'a'.repeat(41) }, /letters or digits/],
        [{ stateName: undefined }, /letters or digits/],
        [{ maxCostUsd: 0 }, /above 0/],
        [{ maxCostUsd: -1 }, /above 0/],
        [{ maxCostUsd: '1' }, /above 0/],
        [{ maxCostUsd: undefined }, /above 0/],
        [{ maxJobs: 0 }, /maxJobs/],
        [{ maxJobsPerCompany: 5001 }, /maxJobsPerCompany/],
        [{ maxJobsPerCompany: 2.5 }, /maxJobsPerCompany/],
        [{ postedWithinDays: 0 }, /postedWithinDays/],
        [{ includeDescription: 'full' }, /includeDescription/],
        [{ remoteOnly: 'yes' }, /remoteOnly/],
        [{ keywords: 'engineer' }, /keywords/],
        [{ onlyNew: false }, /always on/],
        [{ company: ['lever:palantir'] }, /Unknown key "company"/],
    ];
    for (const [change, message] of bad) {
        const raw = { ...DEFAULT_CONFIG, ...change };
        for (const [k, v] of Object.entries(change)) if (v === undefined) delete raw[k];
        assert.throws(() => loadConfig(raw), (e) => e instanceof ConfigError && message.test(e.message), JSON.stringify(change).slice(0, 80));
    }
    assert.throws(() => loadConfig(null), ConfigError);
    assert.throws(() => loadConfig([]), ConfigError);
});

test('optional filters are sent only when set; notes starting with "_" are ignored', () => {
    const minimal = loadConfig({ companies: ['lever:palantir'], stateName: 'a1', maxCostUsd: 0.5 }).input;
    assert.deepEqual(minimal, { companies: ['lever:palantir'], onlyNew: true, stateName: 'a1', maxJobs: 10000, maxJobsPerCompany: 5000, includeDescription: 'none' });
    const full = loadConfig({
        _note: 'ignored', companies: [' lever:palantir ', ''], stateName: 'a1', maxCostUsd: 2, maxJobs: 50, maxJobsPerCompany: 10, includeDescription: 'html',
        keywords: ['data', ' '], locations: ['Berlin'], matchDescription: true, remoteOnly: true, postedWithinDays: 7,
    }).input;
    assert.deepEqual(full, {
        companies: ['lever:palantir'], onlyNew: true, stateName: 'a1', maxJobs: 50, maxJobsPerCompany: 10, includeDescription: 'html',
        keywords: ['data'], locations: ['Berlin'], matchDescription: true, remoteOnly: true, postedWithinDays: 7,
    });
    assert.equal(loadConfig({ ...DEFAULT_CONFIG, keywords: [] }).input.keywords, undefined);
});

test('arguments', () => {
    assert.deepEqual(parseArgs([]), { config: 'alert.config.json', out: 'out', help: false });
    assert.deepEqual(parseArgs(['--config', 'a.json', '--out', 'x']), { config: 'a.json', out: 'x', help: false });
    assert.throws(() => parseArgs(['--config']), /Missing value/);
    assert.throws(() => parseArgs(['--out', '--config', 'a']), /Missing value/);
    assert.throws(() => parseArgs(['--companies', 'x']), /Unknown argument/);
});

// ---------- end to end against the stand-in ----------

test('a successful run: the exact input and run options are sent, new jobs are written newest first, exit 0', async () => {
    const r = await runCli({ scenario: { rows: SAMPLE_ROWS, statusMessage: 'Boards read 3, not found 1, failed 0; jobs delivered 4.' } });
    assert.equal(r.code, 0, r.stderr);
    const [start] = starts(r.seen);
    assert.equal(starts(r.seen).length, 1);
    assert.match(start.path, /^\/v2\/(acts|actors)\/aemon~ats-jobs-scraper\/runs$/);
    assert.deepEqual(start.body, loadConfig(DEFAULT_CONFIG).input);
    assert.equal(start.query.maxTotalChargeUsd, String(DEFAULT_CONFIG.maxCostUsd));
    assert.equal(start.query.timeout, String(RUN_TIMEOUT_SECS));
    for (const req of r.seen) {
        assert.equal(req.auth, `Bearer ${TOKEN}`);
        assert.ok(!JSON.stringify(req.query).includes(TOKEN), 'the token is never in a URL');
    }
    const jobs = JSON.parse(r.json);
    assert.deepEqual(jobs.map((j) => j.jobId), ['7d1e4b2c-88a0-4f7e-b5d6-0a1b2c3d4e5f', '4012345', '0f3c2a91-5b7e-4d8a-9c11-2e6f7a8b9c01', '4011987']);
    assert.ok(jobs.every((j) => j.status === 'ok'));
    const csvLines = lf(r.csv).trimEnd().split('\n');
    assert.equal(csvLines.length, 5);
    assert.equal(csvLines[0], CSV_COLUMNS.map((c) => `"${c}"`).join(','));
    assert.match(r.stdout, /New jobs: 4\. Boards with a problem: 2\./);
    assert.match(r.stdout, /Status message: Boards read 3/);
    assert.match(r.stderr, /Warning: Board greenhouse:examplerobotix: not_found \(BOARD_NOT_FOUND\)/);
    assert.match(r.stderr, /UNSUPPORTED_INPUT/);
    assert.doesNotMatch(r.stdout, /^::/m, 'no workflow commands outside GitHub Actions');
    assert.match(r.summary, /^# New jobs: 4$/m);
    assert.match(r.summary, /## Boards with a problem/);
});

test('no new jobs: empty files, a plain summary, exit 0', async () => {
    const r = await runCli({ scenario: { rows: [] } });
    assert.equal(r.code, 0, r.stderr);
    assert.deepEqual(JSON.parse(r.json), []);
    assert.equal(lf(r.csv), `${CSV_COLUMNS.map((c) => `"${c}"`).join(',')}\n`);
    assert.match(r.summary, /No new jobs since the last run\./);
    assert.match(r.stdout, /New jobs: 0\./);
});

test('a failed run exits 1 and still writes the jobs it delivered, because the Actor already counts them as delivered', async () => {
    for (const status of ['FAILED', 'TIMED-OUT', 'ABORTED']) {
        const r = await runCli({ scenario: { status, rows: [okRow(1), okRow(2)], statusMessage: 'The run failed: example' } });
        assert.equal(r.code, 1, status);
        assert.equal(JSON.parse(r.json).length, 2, status);
        assert.match(r.stderr, new RegExp(`ended with status ${status}\\. The 2 new job\\(s\\)`));
        assert.match(r.stderr, /https:\/\/console\.apify\.com\/view\/runs\/SampleRun0000001/);
        assert.match(r.summary, new RegExp(`\\*\\*${status.replace('-', '\\\\?-')}\\*\\*`));
    }
});

test('a run that cannot be started exits 1, writes nothing and never prints the token', async () => {
    const r = await runCli({ scenario: { startError: { code: 401, type: 'user-or-token-not-found', message: 'User was not found or authentication token is not valid' } } });
    assert.equal(r.code, 1);
    assert.match(r.stderr, /could not be started: User was not found/);
    assert.doesNotMatch(r.stderr, /may have started/);
    assert.equal(r.json, null);
    assert.ok(!r.stdout.includes(TOKEN) && !r.stderr.includes(TOKEN));
    assert.equal(itemReads(r.seen).length, 0);
});

test('the answer to the start is lost after the run was created: one run only, and the message says to look in the Console', async () => {
    const r = await runCli({ scenario: { dropStartAnswer: true, rows: SAMPLE_ROWS } });
    assert.equal(r.runsCreated, 1);
    assert.equal(starts(r.seen).length, 1);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /A run may have started all the same\. Look under Runs in Apify Console before you run this again, because a second run is paid again\./);
    assert.equal(r.json, null);
});

test('a 408 on the start is no refusal: one start, and the message says that a run may exist', async () => {
    const r = await runCli({ scenario: { startError: { code: 408, type: 'request-timeout', message: 'Timeout' } } });
    assert.equal(starts(r.seen).length, 1);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /A run may have started all the same/);
});

test('a 429 means that nothing was started: three more tries, then no word about a possible run', async () => {
    const pauses = [];
    const lines = [];
    let tries = 0;
    const startClient = { actor: () => ({ start: async () => { tries += 1; throw Object.assign(new Error('Rate limit'), { statusCode: 429 }); } }) };
    const r = await runAlert({ client: null, startClient, input: {}, runOptions: {}, outDir: 'unused', out: (t) => lines.push(t), err: (t) => lines.push(t), pause: async (ms) => { pauses.push(ms); } });
    assert.equal(tries, 4);
    assert.deepEqual(pauses, [2000, 4000, 6000]);
    assert.equal(r.exitCode, 1);
    assert.match(lines.join('\n'), /could not be started: Rate limit/);
    assert.doesNotMatch(lines.join('\n'), /may have started|was started/);
});

test('a run that started but cannot be followed: the message names it and says where its jobs are', async () => {
    const r = await runCli({ scenario: { rows: [okRow(1)], runError: { code: 403, type: 'insufficient-permissions', message: 'No access' } }, env: { GITHUB_ACTIONS: 'true' } });
    assert.equal(r.code, 1);
    assert.equal(starts(r.seen).length, 1);
    assert.match(r.stderr, /could not be followed: No access/);
    assert.match(r.stderr, /The run SampleRun0000001 was started and may be charged\. Its jobs are in that run's dataset/);
    assert.match(r.stderr, /the next run will not deliver them again/);
    assert.doesNotMatch(r.stderr, /may have started/);
    assert.match(r.stdout, /::error::The Apify run could not be followed: No access\. The run SampleRun0000001 was started/);
    assert.equal(r.json, null);
});

test('a dataset that cannot be read exits 1 and names the dataset', async () => {
    const r = await runCli({ scenario: { rows: [okRow(1)], datasetError: { code: 403, type: 'insufficient-permissions', message: 'No access' } } });
    assert.equal(r.code, 1);
    assert.match(r.stderr, /dataset SampleDataset001 could not be read/);
    assert.equal(r.json, null);
});

test('no APIFY_TOKEN: exit 1 before any request', async () => {
    const r = await runCli({ token: null, scenario: { rows: [okRow(1)] } });
    assert.equal(r.code, 1);
    assert.match(r.stderr, /APIFY_TOKEN is not set/);
    assert.equal(r.seen.length, 0);
});

test('a bad config file: exit 1 before any request', async () => {
    for (const config of ['{ not json', JSON.stringify({ ...DEFAULT_CONFIG, searchAllBoards: true })]) {
        const r = await runCli({ config, scenario: { rows: [okRow(1)] } });
        assert.equal(r.code, 1);
        assert.match(r.stderr, /Error: /);
        assert.equal(r.seen.length, 0);
    }
    const missing = await runCli({ args: ['--config', 'nope.json'] });
    assert.equal(missing.code, 1);
    assert.match(missing.stderr, /Could not read the config file nope\.json/);
});

test('every page of a large dataset is read', async () => {
    const rows = Array.from({ length: 2345 }, (_, i) => okRow(i));
    const r = await runCli({ scenario: { rows } });
    assert.equal(r.code, 0, r.stderr);
    assert.equal(JSON.parse(r.json).length, 2345);
    assert.deepEqual(itemReads(r.seen).map((q) => [q.query.offset, q.query.limit]), [['0', '1000'], ['1000', '1000'], ['2000', '1000']]);
    assert.match(r.summary, /And 2245 more in new-jobs\.csv\./);
    assert.match(r.stdout, /\.\.\. and 2325 more/);
});

test('in GitHub Actions: the summary is added to the step summary and problems become escaped warnings', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'ats-alert-summary-'));
    const stepSummary = path.join(dir, 'step-summary.md');
    await writeFile(stepSummary, 'earlier step\n', 'utf8');
    const problem = { ...SAMPLE_ROWS[2], error: 'line one\n::error::injected 100%' };
    const r = await runCli({ scenario: { rows: [okRow(1), problem] }, env: { GITHUB_ACTIONS: 'true', GITHUB_STEP_SUMMARY: stepSummary } });
    assert.equal(r.code, 0, r.stderr);
    const written = await readFile(stepSummary, 'utf8');
    assert.ok(written.startsWith('earlier step\n# New jobs: 1'));
    const warnings = r.stdout.split('\n').filter((l) => l.startsWith('::warning::'));
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /line one%0A::error::injected 100%25/);
    assert.doesNotMatch(r.stdout, /^::error::/m);
    await rm(dir, { recursive: true, force: true });
});

// ---------- the pieces ----------

test('CSV: every cell quoted, quotes doubled, formulas made plain text, lists joined', () => {
    assert.equal(csvCell('a "b"'), '"a ""b"""');
    for (const s of ['=1+1', '+1', '-1', '@SUM(A1)', '\tx', '\rx']) assert.equal(csvCell(s), `"'${s.replace(/"/g, '""')}"`);
    assert.equal(csvCell(-5), '"-5"');
    assert.equal(csvCell(null), '""');
    assert.equal(csvCell(['Berlin', 'Remote']), '"Berlin; Remote"');
    assert.equal(csvCell(true), '"true"');
    const csv = toCsv([{ title: 'Line\nbreak', locations: [] }]);
    assert.ok(csv.includes('"Line\nbreak"'));
});

test('newest first, rows without a date last, ties keep their order', () => {
    const rows = [{ id: 'a', postedAt: null }, { id: 'b', postedAt: '2026-12-01T00:00:00Z' }, { id: 'c', postedAt: '2026-12-02T00:00:00Z' },
        { id: 'd', postedAt: 'not a date' }, { id: 'e', postedAt: '2026-12-01T00:00:00Z' }];
    assert.deepEqual(sortNewestFirst(rows).map((r) => r.id), ['c', 'b', 'e', 'a', 'd']);
});

test('text from job boards cannot break the summary table, add links or start a log line', () => {
    assert.equal(mdText('A | B'), 'A \\| B');
    assert.equal(mdText('<script>x</script>'), '\\<script\\>x\\</script\\>');
    assert.equal(mdText('[click](javascript:alert(1))'), '\\[click\\]\\(javascript:alert\\(1\\)\\)');
    assert.equal(mdText('one\ntwo'), 'one two');
    assert.equal(oneLine('a\n::error::b\r\nc'), 'a ::error::b c');
    assert.equal(ghCommand('warning', 'x\ny%'), '::warning::x%0Ay%25');
});

test('a job link is used only when it is a plain https address', async () => {
    const r = await runCli({ scenario: { rows: [okRow(1, { url: 'javascript:alert(1)', title: 'Bad link' }), okRow(2, { url: 'https://example.com/a)b', title: 'Odd link' }), okRow(3, { title: 'Good link' })] } });
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.summary, /\| Bad link \|/);
    assert.match(r.summary, /\| Odd link \|/);
    assert.match(r.summary, /\[Good link\]\(https:\/\/job-boards\.greenhouse\.io\/examplerobotics\/jobs\/4000003\)/);
});

// ---------- the files of the repository ----------

test('sample/ is exactly what the script writes for test/fixtures/sample-rows.json', async () => {
    const r = await runCli({ scenario: { rows: SAMPLE_ROWS, statusMessage: 'Boards read 3, not found 1, failed 0; jobs delivered 4; left out: 37 by filters, 0 by restart, 0 by only new, 0 by limit.' } });
    assert.equal(r.code, 0, r.stderr);
    const sampleDir = path.join(ROOT, 'sample');
    if (process.env.UPDATE_SAMPLE === '1') {
        await mkdir(sampleDir, { recursive: true });
        for (const name of ['new-jobs.json', 'new-jobs.csv', 'summary.md']) await writeFile(path.join(sampleDir, name), await readFile(path.join(r.outDir, name), 'utf8'), 'utf8');
    }
    for (const name of ['new-jobs.json', 'new-jobs.csv', 'summary.md']) {
        assert.equal(lf(await readFile(path.join(sampleDir, name), 'utf8')), lf(await readFile(path.join(r.outDir, name), 'utf8')), name);
    }
});

test('the workflow: daily schedule, token only from the repository secret, no overlap, files kept', async () => {
    const yml = await readFile(path.join(ROOT, '.github', 'workflows', 'daily.yml'), 'utf8');
    assert.match(yml, /schedule:\s*\n\s*#.*\n\s*- cron: "17 6 \* \* \*"/);
    assert.match(yml, /workflow_dispatch:/);
    assert.match(yml, /APIFY_TOKEN: \$\{\{ secrets\.APIFY_TOKEN \}\}/);
    assert.equal((yml.match(/APIFY_TOKEN/g) || []).length, 2, 'the token is named once, as the secret');
    assert.match(yml, /permissions:\s*\n\s*contents: read/);
    assert.match(yml, /concurrency:\s*\n\s*group: new-jobs-alert\s*\n\s*cancel-in-progress: false/);
    assert.match(yml, /run: node new-jobs-alert\.mjs --config alert\.config\.json --out out/);
    assert.match(yml, /if: always\(\)\s*\n\s*uses: actions\/upload-artifact@/);
    // the template repository itself has no secret, so it must not fail (and send failure notices) every day; copies run
    assert.match(yml, /\n {4}if: github\.repository != 'aemon-cz\/ats-jobs-alert'\n {4}runs-on: ubuntu-latest/);
    const minutes = Number(/timeout-minutes: (\d+)/.exec(yml)[1]);
    assert.ok(minutes * 60 > RUN_TIMEOUT_SECS, 'the GitHub job waits longer than the Apify run may take');
    for (const [, ref] of yml.matchAll(/uses: ([^\s#]+)/g)) assert.match(ref, /@[0-9a-f]{40}$/, `${ref} is pinned to a commit`);
});

async function repoFiles(dir = ROOT) {
    const out = [];
    for (const entry of await readdir(dir, { withFileTypes: true })) {
        if (entry.name === 'node_modules' || entry.name === 'out' || entry.name === '.git') continue;
        const p = path.join(dir, entry.name);
        if (entry.isDirectory()) out.push(...await repoFiles(p));
        else out.push(p);
    }
    return out;
}

test('no token, referral code or price figure in any file of the repository', async () => {
    for (const file of await repoFiles()) {
        const text = await readFile(file, 'utf8');
        const name = path.relative(ROOT, file);
        assert.doesNotMatch(text, /apify_api_[A-Za-z0-9]{20,}/, `${name} holds something that looks like an Apify token`);
        assert.doesNotMatch(text, /[?&]fpr=/, `${name} holds a referral code`);
        if (name.endsWith('.md')) assert.doesNotMatch(text, /\$\s?\d/, `${name} names a price`);
    }
});

test('FIELDS.md lists every Actor input field and run option the script can send, and every output field it reads', async () => {
    const md = await readFile(path.join(ROOT, 'FIELDS.md'), 'utf8');
    const section = (title) => {
        const start = md.indexOf(`## ${title}`);
        assert.ok(start >= 0, `FIELDS.md has a "## ${title}" section`);
        const end = md.indexOf('\n## ', start + 3);
        return md.slice(start, end === -1 ? undefined : end);
    };
    const names = (text) => [...text.matchAll(/^\| `([A-Za-z]+)` \|/gm)].map((m) => m[1]).sort();
    const all = loadConfig({
        companies: ['lever:palantir'], stateName: 'a1', maxCostUsd: 1, maxJobs: 1, maxJobsPerCompany: 1, includeDescription: 'text',
        keywords: ['a'], locations: ['b'], matchDescription: true, remoteOnly: true, postedWithinDays: 1,
    });
    assert.deepEqual(names(section('Actor input fields')), Object.keys(all.input).sort());
    assert.deepEqual(names(section('Run options')), Object.keys(all.runOptions).filter((k) => k !== 'log').sort());
    assert.deepEqual(names(section('Output fields')), [...new Set([...CSV_COLUMNS, 'status', 'errorCode', 'error'])].sort());
    // every config key is explained in the README
    const readme = await readFile(path.join(ROOT, 'README.md'), 'utf8');
    for (const key of CONFIG_KEYS) assert.match(readme, new RegExp(`\\| \`${key}\` \\|`), `README explains "${key}"`);
});
