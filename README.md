# ats-jobs-alert

Get the new job openings of the companies you name, every day, as a CSV and a JSON file. It works for companies that hire through **Greenhouse**, **Lever** or **Ashby** and reads their public job boards. A GitHub Actions workflow runs it once a day, so you don't need a server.

Repository: `aemon-cz/ats-jobs-alert`

**Who is behind this:** Aemon wrote this script and also builds the [ATS Jobs Scraper](https://apify.com/aemon/ats-jobs-scraper) Actor that it calls. An Actor is a program that runs on the Apify platform. This one is a paid service, and we earn money when you use it.

## What it does

1. It starts ATS Jobs Scraper on your Apify account for the job boards listed in `alert.config.json`, with the Actor's **Only new jobs** option on.
2. The Actor keeps a record of the jobs it has already delivered, in your own Apify account. So each run returns only the jobs that earlier runs did not deliver. The record is kept per board, so adding a company to the list later does not make the other companies' jobs new again.
3. The script writes three files:
   - `out/new-jobs.csv`: one line per new job (title, company, places, remote, pay where the company publishes it, posting date, job link, apply link)
   - `out/new-jobs.json`: the same jobs with every field the Actor returns
   - `out/summary.md`: a short table. In GitHub Actions it also appears on the page of the workflow run.
4. When the Apify run fails, the script exits with code 1 and the workflow run turns red. GitHub then sends its usual notice of a failed run (for a schedule, to the person who last changed the `cron` line).

It watches **the companies you name**. The Actor can also search the boards of thousands of companies by keyword. That search is for finding companies, and this script refuses it: find the companies once in the Actor itself, then put the ones you want to watch in `companies`.

```text
Apify run SampleRun0000001: SUCCEEDED. New jobs: 4. Boards with a problem: 2.
Status message: Boards read 3, not found 1, failed 0; jobs delivered 4; left out: 37 by filters, 0 by restart, 0 by only new, 0 by limit.
  2026-12-30  example-labs: Data Engineer, Growth  https://jobs.ashbyhq.com/example-labs/7d1e4b2c-88a0-4f7e-b5d6-0a1b2c3d4e5f
  2026-12-30  Example Robotics: Senior Data Engineer  https://job-boards.greenhouse.io/examplerobotics/jobs/4012345
  2026-12-29  example-analytics: Analytics Engineer  https://jobs.lever.co/example-analytics/0f3c2a91-5b7e-4d8a-9c11-2e6f7a8b9c01
  2026-12-28  Example Robotics: Data Engineer (Contract) | Rotterdam  https://job-boards.greenhouse.io/examplerobotics/jobs/4011987
Written to out/new-jobs.json, out/new-jobs.csv and out/summary.md
Warning: Board greenhouse:examplerobotix: not_found (BOARD_NOT_FOUND): This job board was not found. Check the company name or link.
Warning: Board https://careers.example.com/jobs: error (UNSUPPORTED_INPUT): "https://careers.example.com/jobs" is not a supported board. Use "greenhouse:token", "lever:site", "ashby:name", or a board URL on boards.greenhouse.io, job-boards.greenhouse.io, jobs.lever.co, jobs.ashbyhq.com (or their API hosts)
```

This is the output for the made-up jobs of made-up companies in [`test/fixtures/sample-rows.json`](test/fixtures/sample-rows.json); the files it wrote are in [`sample/`](sample).

## Setup in 3 steps

1. **Make your own copy.** Click **Use this template** > **Create a new repository**. A private repository works too.
2. **Add your Apify token as a secret.** Copy your token from Apify Console, under **Settings > API & Integrations**. Apify has a free plan with some credit every month. In your new repository, open **Settings > Secrets and variables > Actions > New repository secret**, name it `APIFY_TOKEN` and paste the token.
3. **Name your companies** in `alert.config.json` and commit the change. Then open **Actions > Daily new jobs > Run workflow** for the first run. After that it runs every day at 06:17 UTC; change the `cron` line in `.github/workflows/daily.yml` for another time.

To get a company's board, open its careers page and click a job. If the address starts with `boards.greenhouse.io`, `job-boards.greenhouse.io`, `jobs.lever.co` or `jobs.ashbyhq.com`, paste it as it is. Short names such as `greenhouse:stripe`, `lever:palantir` or `ashby:ashby` work too.

## alert.config.json

```json
{
  "companies": ["https://boards.greenhouse.io/greenhouse", "https://jobs.ashbyhq.com/ashby", "https://jobs.lever.co/palantir"],
  "keywords": ["engineer", "engineering"],
  "stateName": "atsjobsalert",
  "maxCostUsd": 1,
  "maxJobs": 10000,
  "maxJobsPerCompany": 5000,
  "includeDescription": "none"
}
```

| Key | What it does |
|---|---|
| `companies` | Required. Board links or short names, one per company, at most 1,000. |
| `stateName` | Required. Letters and digits only. The name of the Actor's "only new" record. Give two different alerts that watch the same company two different names. |
| `maxCostUsd` | Required. The most one run may cost, in US dollars. Apify does not charge a run more than this; the Actor stops cleanly at the limit. |
| `maxJobs` | Most jobs in one run. Default 10000. |
| `maxJobsPerCompany` | Most jobs from one company, newest first. Default 5000, at most 5000. Keep it high, see "Good to know". |
| `includeDescription` | `none` (default), `text` or `html`: whether the JSON file holds the job description. With `none`, Greenhouse jobs have no department, because Greenhouse sends it only with the description. |
| `keywords` | Keep a job when its title has one of these words. Whole words, any case: `engineer` does not find "Engineering", so add both. |
| `matchDescription` | `true` to look for the keywords in the description too. |
| `locations` | Keep a job when one of its places has one of these words, for example `"Berlin"` or `"United States"`. |
| `remoteOnly` | `true` to keep only jobs the board marks as remote. Greenhouse has no remote field; there a job counts as remote only when its place says "Remote". |
| `postedWithinDays` | Keep only jobs posted in the last N days. |

Keys that start with `_` are notes and are ignored. Any other unknown key is an error, so a typo does not go unnoticed.

[FIELDS.md](FIELDS.md) lists every Actor field the script sends and reads.

## What it costs

You pay Apify for each job the Actor delivers, through your own Apify account. The prices, the free plan and the discounts of higher plans are on the [Actor's pricing page](https://apify.com/aemon/ats-jobs-scraper/pricing). Companies that are not found, boards that fail and jobs your filters leave out are not charged.

- **The first run costs the most.** Every open job of your companies is new to it, so it delivers all of them once. Later runs deliver only new jobs.
- To keep it small, use `keywords`, `locations` or `remoteOnly`. `postedWithinDays` also helps: an older job is never delivered, also not later, and is never charged.
- `maxCostUsd` caps every run. If a run reaches it, the jobs it did not deliver come in a later run.
- GitHub Actions is free for public repositories. In a private repository the runs use your account's Actions minutes.

## Run it on your computer

```bash
npm ci
export APIFY_TOKEN=your_token        # Linux, macOS
$env:APIFY_TOKEN = "your_token"      # Windows PowerShell
node new-jobs-alert.mjs --config alert.config.json --out out
```

It needs Node.js 22 or newer. The local runs and the daily workflow share the record when they use the same `stateName`, so a job delivered on your computer is not delivered again by the workflow.

## Good to know

- **Starting over.** The record lives in a key-value store of your Apify account named `onlynew-` followed by your `stateName` in lower case. Delete it in Apify Console (**Storage**), and the next run delivers every open job again, and is charged for them.
- **Jobs a limit left out come later.** A job that `maxJobs`, `maxJobsPerCompany` or `maxCostUsd` kept out of a run is not in the record, so a later run delivers it as new. That is why `maxJobsPerCompany` should cover whole boards.
- **Very large boards.** The record keeps at most 5,000 jobs per company. A company with more than 5,000 open jobs gets some of its older jobs delivered again in later runs, and they are charged again. Very few boards are that big.
- **A failed run still saves its jobs.** If the Apify run fails after it delivered some jobs, those jobs are in the files anyway, because the Actor already counts them as delivered. The script still exits with 1.
- **One run at a time.** The workflow does not start a second run while one is going; two runs at once could both deliver the same jobs.
- **Boards with a problem** (a company that was not found, a link that is not a supported board) are listed in the summary and as warnings in the log. They are not charged.
- **Where to look.** Each workflow run keeps the `out/` folder as an artifact named `new-jobs` for 30 days, and its summary page shows the table.
- **Public repositories show everything.** Anyone can see the run summaries, the logs and the files there, and so your list of companies. Use a private repository if that matters.
- **GitHub pauses idle schedules.** In a public repository GitHub turns off scheduled workflows when the repository has had no activity for 60 days. Turn it back on in the Actions tab. A schedule can also start a little late when GitHub is busy.
- **Only these three systems.** Companies on Workday, SmartRecruiters or their own career sites are not covered. A company shows only what it publishes on its public board.
- **The data.** The Actor masks e-mail addresses, phone numbers in international or US format and personal profile links in the job texts, and adds no person fields. You are responsible for how you use the data.

## Tests

```bash
npm test
```

The tests run the real `apify-client` against a local stand-in for the Apify API. They need no token and no internet, and they cost nothing.

## License

MIT, see [LICENSE](LICENSE).
