# What this script depends on

`new-jobs-alert.mjs` talks to one Actor, [ATS Jobs Scraper](https://apify.com/aemon/ats-jobs-scraper) (`aemon/ats-jobs-scraper`). These are the names it relies on. If the Actor renames one, this list says what to change. The test `FIELDS.md lists every Actor input field ...` fails when the script sends a field that is not listed here.

Checked against the Actor's input schema on 31 December 2026.

## Actor input fields

| Field | Type | What the script sends | From `alert.config.json` |
|---|---|---|---|
| `companies` | list of text | the company job boards, at most 1,000 | `companies` (required) |
| `onlyNew` | true or false | always `true` | not configurable |
| `stateName` | text | the name of the "only new" record | `stateName` (required, letters and digits only) |
| `maxJobs` | whole number | most jobs in one run | `maxJobs` (default 10000) |
| `maxJobsPerCompany` | whole number | most jobs from one board, newest first | `maxJobsPerCompany` (default 5000, at most 5000) |
| `includeDescription` | `none`, `text` or `html` | whether rows hold the description | `includeDescription` (default `none`) |
| `keywords` | list of text | sent only when not empty | `keywords` |
| `locations` | list of text | sent only when not empty | `locations` |
| `matchDescription` | true or false | sent only when set | `matchDescription` |
| `remoteOnly` | true or false | sent only when set | `remoteOnly` |
| `postedWithinDays` | whole number | sent only when set | `postedWithinDays` |

Never sent: `searchAllBoards`, `maxBoardsToScan` and `skipBoards`. The config refuses them, because this script watches the companies you name.

## Run options

Options of the Apify run itself, not of the Actor (Apify API, "Run Actor").

| Option | What the script sends |
|---|---|
| `maxTotalChargeUsd` | `maxCostUsd` from the config: the most the run may cost |
| `timeout` | 1200 seconds |

## The Actor's "only new" record

The Actor keeps it in a named key-value store of your own Apify account: `onlynew-` followed by `stateName` in lower case, under the key `STATE`. The script never opens that store. Delete the store in Apify Console (Storage) to start over.

## Output fields

The script keeps the rows whose `status` is `ok` as new jobs and reports the others as boards with a problem.

| Field | Used for |
|---|---|
| `status` | `ok` is a job; `not_found` and `error` are boards with a problem |
| `errorCode` | shown for a board with a problem |
| `error` | shown for a board with a problem |
| `postedAt` | sort order, CSV, summary |
| `companyName` | CSV, summary |
| `title` | CSV, summary |
| `locations` | CSV, summary |
| `remote` | CSV |
| `workplaceType` | CSV |
| `department` | CSV |
| `team` | CSV |
| `employmentType` | CSV |
| `salaryMin` | CSV |
| `salaryMax` | CSV |
| `salaryCurrency` | CSV |
| `salaryPeriod` | CSV |
| `url` | CSV, summary link |
| `applyUrl` | CSV |
| `ats` | CSV, problem lines |
| `companyToken` | CSV, problem lines |
| `jobId` | CSV |
| `fetchedAt` | CSV |

`new-jobs.json` holds each row exactly as the Actor returned it, so fields not listed here (for example `descriptionText`) are there too.
