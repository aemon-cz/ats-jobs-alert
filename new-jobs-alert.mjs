#!/usr/bin/env node
// new-jobs-alert.mjs
//
// Runs the ATS Jobs Scraper Actor on Apify (aemon/ats-jobs-scraper) for the company job boards named in
// alert.config.json, with the Actor's "Only new jobs" option on, and writes the jobs that earlier runs did not deliver:
//   <out>/new-jobs.json   every new job, as the Actor returned it
//   <out>/new-jobs.csv    the same jobs, one line each, without the description
//   <out>/summary.md      a short table for people (in GitHub Actions it also goes to the run's summary page)
//
// Usage:   node new-jobs-alert.mjs [--config alert.config.json] [--out out]
// Needs:   APIFY_TOKEN in the environment (your Apify API token).
// Exit:    0 when the Apify run succeeded, also with no new jobs; 1 in every other case.
// Testing: APIFY_API_BASE_URL, when set, replaces https://api.apify.com. The offline tests point it at a local stand-in.
//
// The Actor keeps the "only new" record itself, in a named key-value store of YOUR Apify account
// ("onlynew-" + stateName, key "STATE"). This script never reads or writes that store.

import { ApifyClient } from 'apify-client';
import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const ACTOR_ID = 'aemon/ats-jobs-scraper';
export const MAX_COMPANIES = 1000; // the Actor reads at most 1,000 boards in one run
export const MAX_JOBS_PER_COMPANY = 5000;
export const DEFAULTS = { maxJobs: 10000, maxJobsPerCompany: 5000, includeDescription: 'none' };
// The Actor run gets 20 minutes. The Actor stops cleanly before its timeout and keeps what it delivered, and the
// GitHub job (30 minutes in daily.yml) is still waiting then, so no delivered job is left unsaved.
export const RUN_TIMEOUT_SECS = 1200;
const PAGE_SIZE = 1000;
const SUMMARY_ROWS = 100;
const CONSOLE_ROWS = 20;

export const USAGE = [
    'Usage: node new-jobs-alert.mjs [--config alert.config.json] [--out out]',
    'Environment: APIFY_TOKEN must be set.',
    'Output: <out>/new-jobs.json, <out>/new-jobs.csv and <out>/summary.md',
].join('\n');

export class ConfigError extends Error {}

const STRING_LISTS = ['keywords', 'locations'];
const BOOLEANS = ['matchDescription', 'remoteOnly'];
const DESCRIPTION_MODES = ['none', 'text', 'html'];
export const CONFIG_KEYS = ['companies', 'stateName', 'maxCostUsd', 'maxJobs', 'maxJobsPerCompany', 'includeDescription', 'postedWithinDays', ...STRING_LISTS, ...BOOLEANS];
// The Actor can also search its own list of thousands of company boards. A daily "only new" search over that whole
// list reads every board every day for a handful of new jobs; that is not what this script is for, so it refuses it.
const SEARCH_KEYS = ['searchAllBoards', 'maxBoardsToScan', 'skipBoards'];

function wholeNumber(value, name, min, max) {
    if (!Number.isInteger(value) || value < min || value > max) {
        throw new ConfigError(`"${name}" must be a whole number from ${min} to ${max}`);
    }
    return value;
}

function stringList(value, name) {
    if (!Array.isArray(value) || value.some((x) => typeof x !== 'string')) {
        throw new ConfigError(`"${name}" must be a list of text values`);
    }
    return value.map((x) => x.trim()).filter(Boolean);
}

/**
 * Checks the config object and returns the Actor input and the run options.
 * Keys that start with "_" are notes and are ignored. Any other unknown key is an error, so a typo is not silently dropped.
 */
export function loadConfig(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new ConfigError('The config must be a JSON object');
    for (const key of Object.keys(raw)) {
        if (key.startsWith('_')) continue;
        if (SEARCH_KEYS.includes(key)) {
            throw new ConfigError(`"${key}" is not used here. This script watches the companies you name in "companies". `
                + 'To find companies by keyword, use the search across all companies in the Actor itself, then put the companies you want to watch in "companies"');
        }
        if (key === 'onlyNew') throw new ConfigError('"onlyNew" is always on in this script; remove it from the config');
        if (!CONFIG_KEYS.includes(key)) throw new ConfigError(`Unknown key "${key}" in the config. Known keys: ${CONFIG_KEYS.join(', ')}`);
    }

    const companies = stringList(raw.companies ?? [], 'companies');
    if (companies.length === 0) throw new ConfigError('"companies" must name at least one company job board, for example "greenhouse:stripe"');
    if (companies.length > MAX_COMPANIES) {
        throw new ConfigError(`"companies" has ${companies.length} entries; the Actor reads at most ${MAX_COMPANIES} boards in one run. Split the list over two repositories or two configs with different "stateName" values`);
    }

    if (typeof raw.stateName !== 'string' || !/^[A-Za-z0-9]{1,40}$/.test(raw.stateName)) {
        throw new ConfigError('"stateName" must be 1 to 40 letters or digits (a to z, 0 to 9), for example "myjobalert". It names the Actor\'s "only new" record in your Apify account');
    }

    if (typeof raw.maxCostUsd !== 'number' || !Number.isFinite(raw.maxCostUsd) || raw.maxCostUsd <= 0) {
        throw new ConfigError('"maxCostUsd" must be a number above 0: the most one run may cost, in US dollars');
    }

    const input = {
        companies,
        onlyNew: true,
        stateName: raw.stateName,
        maxJobs: raw.maxJobs === undefined ? DEFAULTS.maxJobs : wholeNumber(raw.maxJobs, 'maxJobs', 1, 1000000),
        maxJobsPerCompany: raw.maxJobsPerCompany === undefined ? DEFAULTS.maxJobsPerCompany : wholeNumber(raw.maxJobsPerCompany, 'maxJobsPerCompany', 1, MAX_JOBS_PER_COMPANY),
        includeDescription: DEFAULTS.includeDescription,
    };
    if (raw.includeDescription !== undefined) {
        if (!DESCRIPTION_MODES.includes(raw.includeDescription)) throw new ConfigError('"includeDescription" must be "none", "text" or "html"');
        input.includeDescription = raw.includeDescription;
    }
    for (const name of STRING_LISTS) {
        if (raw[name] === undefined) continue;
        const list = stringList(raw[name], name);
        if (list.length) input[name] = list;
    }
    for (const name of BOOLEANS) {
        if (raw[name] === undefined) continue;
        if (typeof raw[name] !== 'boolean') throw new ConfigError(`"${name}" must be true or false`);
        input[name] = raw[name];
    }
    if (raw.postedWithinDays !== undefined) input.postedWithinDays = wholeNumber(raw.postedWithinDays, 'postedWithinDays', 1, 3650);

    return { input, runOptions: { maxTotalChargeUsd: raw.maxCostUsd, timeout: RUN_TIMEOUT_SECS, log: null } };
}

export function parseArgs(argv) {
    const opts = { config: 'alert.config.json', out: 'out', help: false };
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];
        if (arg === '--help' || arg === '-h') {
            opts.help = true;
            continue;
        }
        if (arg !== '--config' && arg !== '--out') throw new ConfigError(`Unknown argument: ${arg}`);
        const value = argv[++i];
        if (value === undefined || value.startsWith('--')) throw new ConfigError(`Missing value for ${arg}`);
        opts[arg.slice(2)] = value;
    }
    return opts;
}

/** Reads every row of a dataset, page by page. */
export async function readAllItems(client, datasetId) {
    const rows = [];
    for (let offset = 0; ;) {
        const { items } = await client.dataset(datasetId).listItems({ offset, limit: PAGE_SIZE });
        rows.push(...items);
        if (items.length < PAGE_SIZE) break;
        offset += items.length;
    }
    return rows;
}

function timeOf(row) {
    const t = Date.parse(row?.postedAt ?? '');
    return Number.isNaN(t) ? null : t;
}

/** Newest posting first; rows without a date last; ties keep their order. */
export function sortNewestFirst(rows) {
    return rows
        .map((row, index) => ({ row, index, t: timeOf(row) }))
        .sort((a, b) => {
            if (a.t === null || b.t === null) return (a.t === null) - (b.t === null) || a.index - b.index;
            return b.t - a.t || a.index - b.index;
        })
        .map((x) => x.row);
}

export const CSV_COLUMNS = [
    'postedAt', 'companyName', 'title', 'locations', 'remote', 'workplaceType', 'department', 'team', 'employmentType',
    'salaryMin', 'salaryMax', 'salaryCurrency', 'salaryPeriod', 'url', 'applyUrl', 'ats', 'companyToken', 'jobId', 'fetchedAt',
];

export function csvCell(value) {
    let s;
    if (value === null || value === undefined) s = '';
    else if (Array.isArray(value)) s = value.map((x) => String(x ?? '')).join('; ');
    else s = String(value);
    // A cell that starts with one of these can be run as a formula by a spreadsheet: make it plain text.
    if (typeof value !== 'number' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return `"${s.replace(/"/g, '""')}"`;
}

export function toCsv(rows) {
    const lines = [CSV_COLUMNS.map(csvCell).join(',')];
    for (const row of rows) lines.push(CSV_COLUMNS.map((c) => csvCell(row[c])).join(','));
    return `${lines.join('\n')}\n`;
}

/** Text from a job board, made safe for one Markdown table cell. */
export function mdText(value) {
    const s = Array.isArray(value) ? value.join('; ') : String(value ?? '');
    return s.replace(/[\r\n\t]+/g, ' ').replace(/[\\`*_{}[\]()<>#+!|~&]/g, '\\$&').trim();
}

const safeLink = (url) => (typeof url === 'string' && /^https:\/\/[^\s<>()"'`]+$/.test(url) ? url : null);
const day = (iso) => (typeof iso === 'string' && /^\d{4}-\d{2}-\d{2}/.test(iso) ? iso.slice(0, 10) : '');
const boardName = (row) => (row?.ats ? `${row.ats}:${row.companyToken ?? ''}` : String(row?.companyToken ?? 'input'));
const runLink = (id) => `https://console.apify.com/view/runs/${encodeURIComponent(id)}`;

function when(run) {
    const iso = run?.finishedAt instanceof Date ? run.finishedAt.toISOString() : run?.finishedAt;
    return typeof iso === 'string' && iso.length >= 16 ? `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC` : 'unknown time';
}

export function toSummary({ run, jobs, problems }) {
    const lines = [`# New jobs: ${jobs.length}`, ''];
    lines.push(`Apify run [${mdText(run.id)}](${runLink(run.id)}) of \`${ACTOR_ID}\`, finished ${when(run)}: **${mdText(run.status)}**.`, '');
    if (jobs.length === 0) {
        lines.push('No new jobs since the last run.', '');
    } else {
        lines.push('| Posted | Company | Job | Location |', '|---|---|---|---|');
        for (const job of jobs.slice(0, SUMMARY_ROWS)) {
            const link = safeLink(job.url);
            const title = mdText(job.title) || '(no title)';
            lines.push(`| ${day(job.postedAt)} | ${mdText(job.companyName ?? job.companyToken)} | ${link ? `[${title}](${link})` : title} | ${mdText(job.locations)} |`);
        }
        if (jobs.length > SUMMARY_ROWS) lines.push('', `And ${jobs.length - SUMMARY_ROWS} more in new-jobs.csv.`);
        lines.push('');
    }
    if (problems.length) {
        lines.push('## Boards with a problem', '', 'These rows are not jobs and are not charged.', '');
        for (const p of problems) lines.push(`- ${mdText(boardName(p))}: ${mdText(p.status)}${p.errorCode ? `, ${mdText(p.errorCode)}` : ''}${p.error ? `. ${mdText(p.error)}` : ''}`);
        lines.push('');
    }
    if (run.statusMessage) lines.push(`Status message of the run: ${mdText(run.statusMessage)}`, '');
    return lines.join('\n');
}

/** One line for the log: no line breaks, so text from a job board can never start a line of its own. */
export const oneLine = (value) => String(value ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
/** A GitHub Actions workflow command ("::warning::..."), with its message escaped as GitHub asks. */
export const ghCommand = (kind, message) => `::${kind}::${String(message).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A')}`;

export const MAY_HAVE_STARTED = 'A run may have started all the same. Look under Runs in Apify Console before you run this again, '
    + 'because a second run is paid again.';

/** For a run that started but could not be followed: with "Only new jobs" its jobs count as delivered, so they exist only in its dataset. */
const startedText = (id) => `The run ${id} was started and may be charged. Its jobs are in that run's dataset (Apify Console, Runs). `
    + `With Only new jobs on, the next run will not deliver them again. Run: ${runLink(id)}`;

const pauseFor = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

/**
 * Starts the paid run. `startClient` must be made with `maxRetries: 0`: apify-client otherwise repeats the start after a lost
 * answer, and each repeat is another paid run. Only a 429 is tried again (3 times), because it means nothing was started.
 * An error gets `mayHaveStarted` unless Apify clearly refused the start.
 */
async function startRun(startClient, input, options, pause) {
    for (let retry = 1; ; retry++) {
        let run;
        try {
            run = await startClient.actor(ACTOR_ID).start(input, options);
        } catch (e) {
            if (e?.statusCode === 429 && retry <= 3) {
                await pause(retry * 2000);
                continue;
            }
            const refused = e?.statusCode >= 400 && e.statusCode < 500 && e.statusCode !== 408;
            throw Object.assign(new Error(e?.message ?? String(e)), { mayHaveStarted: !refused });
        }
        if (typeof run?.id !== 'string' || !run.id) throw Object.assign(new Error('Apify did not return a run'), { mayHaveStarted: true });
        return run;
    }
}

/**
 * Runs the Actor and writes the files. Returns { exitCode, jobs, problems, run }; never throws for an expected failure.
 * `env` is the process environment (GITHUB_ACTIONS, GITHUB_STEP_SUMMARY); `out` and `err` take one line each.
 */
export async function runAlert({ client, startClient, input, runOptions, outDir, env = {}, out = console.log, err = console.error, token = '', pause = pauseFor }) {
    const hide = (text) => (token && token.length >= 8 ? String(text).split(token).join('***') : String(text));
    const say = (text) => out(hide(text));
    const warn = (text) => err(hide(text));
    const inActions = env.GITHUB_ACTIONS === 'true';

    let run;
    let startedId = null;
    try {
        const { log, ...startOptions } = runOptions; // `log` belongs to call(); waiting this way streams no log
        startedId = (await startRun(startClient, input, startOptions, pause)).id;
        run = await client.run(startedId).waitForFinish();
    } catch (e) {
        const what = `The Apify run could not be ${startedId ? 'followed' : 'started'}: ${e?.message ?? e}`;
        const next = startedId ? startedText(startedId) : e?.mayHaveStarted ? MAY_HAVE_STARTED : '';
        warn(oneLine(what));
        if (next) warn(next);
        if (inActions) say(ghCommand('error', hide(next ? `${what.replace(/\.$/, '')}. ${next}` : what)));
        return { exitCode: 1, jobs: [], problems: [], run: null };
    }

    let rows = [];
    if (run?.defaultDatasetId) {
        try {
            rows = await readAllItems(client, run.defaultDatasetId);
        } catch (e) {
            warn(`Run ${run.id} ended with status ${run.status}, but its dataset ${run.defaultDatasetId} could not be read: ${oneLine(e?.message ?? e)}`);
            warn(`The jobs stay in that dataset in your Apify account (Storage). Run: ${runLink(run.id)}`);
            if (inActions) say(ghCommand('error', `The dataset of run ${run.id} could not be read`));
            return { exitCode: 1, jobs: [], problems: [], run };
        }
    }

    const jobs = sortNewestFirst(rows.filter((r) => r && r.status === 'ok'));
    const problems = rows.filter((r) => r && r.status !== 'ok');
    const summary = toSummary({ run, jobs, problems });

    await mkdir(outDir, { recursive: true });
    await writeFile(path.join(outDir, 'new-jobs.json'), `${JSON.stringify(jobs, null, 2)}\n`, 'utf8');
    await writeFile(path.join(outDir, 'new-jobs.csv'), toCsv(jobs), 'utf8');
    await writeFile(path.join(outDir, 'summary.md'), summary, 'utf8');
    if (env.GITHUB_STEP_SUMMARY) await appendFile(env.GITHUB_STEP_SUMMARY, summary, 'utf8');

    say(`Apify run ${run.id}: ${run.status}. New jobs: ${jobs.length}. Boards with a problem: ${problems.length}.`);
    if (run.statusMessage) say(`Status message: ${oneLine(run.statusMessage)}`);
    for (const job of jobs.slice(0, CONSOLE_ROWS)) say(`  ${day(job.postedAt) || '----------'}  ${oneLine(job.companyName ?? job.companyToken)}: ${oneLine(job.title)}  ${oneLine(job.url)}`);
    if (jobs.length > CONSOLE_ROWS) say(`  ... and ${jobs.length - CONSOLE_ROWS} more`);
    say(`Written to ${path.join(outDir, 'new-jobs.json')}, ${path.join(outDir, 'new-jobs.csv')} and ${path.join(outDir, 'summary.md')}`);
    for (const p of problems) {
        const text = `Board ${boardName(p)}: ${p.status}${p.errorCode ? ` (${p.errorCode})` : ''}${p.error ? `: ${p.error}` : ''}`;
        warn(`Warning: ${oneLine(text)}`);
        if (inActions) say(ghCommand('warning', hide(text)));
    }

    if (run.status !== 'SUCCEEDED') {
        const text = `The Apify run ${run.id} ended with status ${run.status}. The ${jobs.length} new job(s) it delivered before that are in the files, `
            + `because the Actor already counts them as delivered. Check the run: ${runLink(run.id)}`;
        warn(text);
        if (inActions) say(ghCommand('error', hide(text)));
        return { exitCode: 1, jobs, problems, run };
    }
    return { exitCode: 0, jobs, problems, run };
}

export async function main(argv = process.argv.slice(2), env = process.env) {
    let opts;
    let config;
    try {
        opts = parseArgs(argv);
        if (opts.help) {
            console.log(USAGE);
            return 0;
        }
        let text;
        try {
            text = await readFile(opts.config, 'utf8');
        } catch (e) {
            throw new ConfigError(`Could not read the config file ${opts.config}: ${e.message}`);
        }
        let raw;
        try {
            raw = JSON.parse(text);
        } catch (e) {
            throw new ConfigError(`${opts.config} is not valid JSON: ${e.message}`);
        }
        config = loadConfig(raw);
    } catch (e) {
        if (!(e instanceof ConfigError)) throw e;
        console.error(`Error: ${e.message}\n\n${USAGE}`);
        return 1;
    }

    const token = env.APIFY_TOKEN;
    if (!token) {
        console.error('Error: APIFY_TOKEN is not set. Your token is in Apify Console under Settings > API & Integrations. '
            + 'In GitHub Actions, add it as a repository secret named APIFY_TOKEN.');
        return 1;
    }
    const clientOptions = { token, ...(env.APIFY_API_BASE_URL ? { baseUrl: env.APIFY_API_BASE_URL } : {}) };
    const client = new ApifyClient(clientOptions);
    const startClient = new ApifyClient({ ...clientOptions, maxRetries: 0 });
    const { exitCode } = await runAlert({ client, startClient, ...config, outDir: opts.out, env, token });
    return exitCode;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
    main().then((code) => { process.exitCode = code; }, (e) => {
        console.error(`Error: ${oneLine(e?.message ?? e)}`);
        process.exitCode = 1;
    });
}
