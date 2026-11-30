# QuranToSoul — zero-recurring-cost Quran Foundation Content Sync

## Architecture

- **Google Apps Script** performs the scheduled Content Sync using Quran Foundation Production OAuth2 Client Credentials.
- **A small Cloudflare Worker on the Free plan** is an authenticated, narrowly scoped write gateway to the existing `qurantosoul-db` D1 database.
- The Worker has no Cron trigger and does not call Quran Foundation. It accepts only validated ingestion batches and row mutations.
- A private Google Drive folder temporarily holds small snapshot chunks during the first import. The chunks are trashed after successful activation. They are not shared or published.
- The live QuranToSoul website and its existing content are not changed by this integration phase.

## Important limits

- Cloudflare Workers Free currently allows 100,000 requests/day and 10 ms CPU/request. The gateway keeps each request small (25 records) and uses one D1 batch per request.
- D1 Free currently allows 100,000 rows written/day, 5 million rows read/day and 500 MB per database. The canonical Quran core snapshot is expected to contain 90,345 records. The import is deliberately a single versioned write per record; it does not copy the full snapshot into a second table. The runner reads the actual D1 `rows_written` metadata and pauses at 70,000 writes/day to leave account-level headroom; if index writes or other D1 use consume quota, the import can continue on later days.
- Google Apps Script consumer accounts currently have a six-minute execution limit, 50 MB URL Fetch response limit, 20,000 URL Fetch calls/day and 90 minutes/day of trigger runtime. The import is chunked and resumable using private temporary Drive files.
- These quotas can change. The initial snapshot size, Worker CPU time, D1 storage headroom and real account quotas must be measured in a controlled pilot before the full import.

## Data model and safety

- `qf_content_records` stores versioned records by `run_id`.
- `qf_sync_state.active_run_id` is the atomic pointer to the current validated snapshot.
- A new snapshot is staged under a new run ID. The active pointer changes only after exact record-type counts pass validation.
- Previous snapshots are retained as rollback copies. Cleanup is a separate controlled operation because the Free D1 daily write quota must not be exceeded.
- Incremental row mutations are applied idempotently. The Google Apps Script saves the next sync token only after all pages and mutations succeed.
- A resource invalidation deliberately stops without advancing the token; a complete replacement snapshot must be run before continuing.
- The Worker exposes no Quran-content read/download endpoint.
- No translation, tafsir, audio, word-by-word translation or transliteration is imported in this phase.

## Setup

### 1. Cloudflare Worker gateway

Deploy this Worker separately from Pages only after review and explicit approval.

- Worker name: `qurantosoul-qf-gateway`
- D1 binding: `DB` → existing `qurantosoul-db` (ID already recorded in Wrangler config).
- Add one Worker secret: `INGEST_TOKEN` — generate a long random value. Do not put it in GitHub or browser code.
- There is no Cron Trigger.
- After deployment, use the Apps Script function `qtsSetupGateway()` to create the isolated `qf_*` tables.

### 2. Google Apps Script

Create a private Apps Script project at https://script.google.com and copy `apps-script/Code.gs`.

In Project Settings → Script Properties, add:

| Property | Value |
|---|---|
| `QF_CLIENT_ID` | Existing Production Client ID |
| `QF_CLIENT_SECRET` | Existing Production Client Secret |
| `QTS_GATEWAY_URL` | Deployed Worker base URL |
| `QTS_INGEST_TOKEN` | Same random token as Worker secret |

Keep the Apps Script project private and restrict editors. Script Properties are server-side project settings, not a dedicated secrets vault; anyone with script edit access may be able to read or change them.

Run in order:
1. `qtsTestConnection()`
2. `qtsSetupGateway()`
3. `qtsStartInitialImport()` (manual, once)

The initial import creates temporary private Drive chunks and installs a one-minute continuation trigger. On successful validation and activation, it deletes the temporary files and installs an incremental trigger every six days to leave a safety margin under the seven-day freshness requirement.

## Validation gates before the first production import

- Verify the actual Production snapshot response size is below Apps Script's 50 MB URL Fetch limit.
- Confirm D1 has enough free storage under the 500 MB database limit.
- Run a small 25-record pilot and inspect Worker CPU time, D1 rows-written metadata and Apps Script execution duration.
- Confirm the exact counts: 114 chapters, 6,236 verses, 83,665 words, 30 Juz, 60 Hizb and 240 Rub-el-Hizb boundaries.
- Do not start the full import if any prior partial import has already consumed D1's 100,000 daily row-write allowance.
- Do not connect the app UI or change live Quran display in this PR.

## Official documentation

- Quran Foundation Content Sync: https://api-docs.quran.foundation/docs/tutorials/content-sync/getting-started/
- Quran Foundation Sync API: https://api-docs.quran.foundation/docs/content_apis_versioned/4.0.0/resources-sync/
- Quran Foundation snapshot API: https://api-docs.quran.foundation/docs/content_apis_versioned/4.0.0/resources-snapshot/
- Quran Foundation Developer Terms: https://api-docs.quran.foundation/legal/developer-terms/
- Google Apps Script quotas: https://developers.google.com/apps-script/guides/services/quotas
- Cloudflare Workers limits: https://developers.cloudflare.com/workers/platform/limits/
- Cloudflare D1 limits: https://developers.cloudflare.com/d1/platform/limits/

## Status

Draft implementation only. No Worker has been deployed, no secrets have been added to this Worker, no QF snapshot has been fetched, no D1 schema has been created, and no live website or Quran content has been changed.
