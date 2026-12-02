# QuranToSoul — Quran Foundation Content Sync (GitHub Actions)

## Status: draft implementation only

This implementation is prepared in PR #17. It is **not deployed or activated**. No GitHub secrets have been configured, no Worker has been deployed, no D1 schema has been applied, and no Quran Foundation snapshot has been fetched. The live QuranToSoul website and its current Quran content are unchanged.

## Architecture

- GitHub Actions runs a Python 3.12 sync client using Quran Foundation Production OAuth Client Credentials.
- The isolated Cloudflare Worker is an authenticated write-only gateway to the existing `qurantosoul-db` D1 database. It does not call Quran Foundation and has no public content-read endpoint.
- D1 holds the private snapshot staging records, snapshot sync sequence, durable next-record offset, and sync token. The runner does not use GitHub artifacts, repository files, or logs to persist Quran content or sync tokens.
- A bootstrap writes the canonical `quran_core:1` snapshot into a versioned run. The active snapshot pointer changes only after exact per-type counts pass.
- The runner caps each execution at approximately 65,000 D1 writes. If the import pauses, the next scheduled run fetches the snapshot again and resumes only if its `resource_content_id` matches the D1 checkpoint. If it differs, the run fails closed; it will not mix snapshots or delete staging automatically.
- Incremental mutations are applied idempotently. The sync token advances only after all pages and mutations are successfully applied.
- Resource-level create/invalidate/delete events stop incremental processing and require a reviewed full refresh.

## Schedule

The GitHub Actions workflow performs a daily lightweight check at 22:00 UTC. This allows an interrupted bootstrap to resume on the following day. Once a snapshot is active, the workflow performs incremental sync only on Saturday at 22:00 UTC — Sunday at 03:00 Pakistan Standard Time. It is a no-op on other days.

GitHub scheduled workflows can be delayed by GitHub. They are not a hard real-time guarantee.

## Expected snapshot

The canonical Quran Foundation snapshot is expected to contain exactly 90,345 records:

| Record type | Expected |
|---|---:|
| Chapters | 114 |
| Verses | 6,236 |
| Words | 83,665 |
| Juz | 30 |
| Hizb | 60 |
| Rub-el-Hizb | 240 |

The runner validates the snapshot identity, the required null `resource_content_id`, integer `sync_sequence`, record types, IDs and counts before import.

## Required GitHub Actions secrets

After the code review and only when deployment is separately approved, add these repository Actions secrets:

| Secret | Value |
|---|---|
| `QF_CLIENT_ID` | Quran Foundation Production Client ID |
| `QF_CLIENT_SECRET` | Quran Foundation Production Client Secret |
| `QTS_GATEWAY_URL` | Deployed Worker base URL |
| `QTS_INGEST_TOKEN` | Long random token, matching the Worker `INGEST_TOKEN` secret |

Never put secrets in source files, workflow YAML, issue comments, logs, browser code or chat. The existing Pages secret is not automatically available to GitHub Actions or to a separate Worker.

## Deployment sequence — not yet authorised

1. Review and merge this PR only after source review and passing tests.
2. Separately approve deployment of the Worker `qurantosoul-qf-gateway`, with binding `DB` to the existing `qurantosoul-db` database.
3. Add the Worker secret `INGEST_TOKEN`; do not reuse a token exposed elsewhere.
4. Apply `schema.sql` to the existing D1 database only after explicit approval. It creates isolated `qf_*` tables; it does not alter the app's existing tables.
5. Add the four GitHub Actions secrets listed above.
6. Run the Worker ping/setup and a controlled pilot. Measure D1 storage, rows written, Worker CPU, snapshot transfer size and action duration before allowing a full bootstrap.
7. Start the bootstrap using Actions → Quran Foundation Content Sync → Run workflow → `bootstrap`. If it pauses at the daily write guard, the daily scheduled run resumes it, provided the same snapshot sync sequence remains available.
8. Confirm exact counts, freshness and stored sync token. Connecting the app UI is a separate change requiring separate review and approval.

## Free-tier and correctness safeguards

- The current published D1 Free allowance is 100,000 rows written/day and 500 MB per database; Workers Free limits also apply. These limits can change.
- The runner's 65,000-write per-run guard is conservative, but a controlled pilot must confirm actual D1 metadata and storage use. It does not guarantee zero cost or sufficient database capacity.
- A full snapshot is expected to be roughly 90k records; its actual transfer size and D1 storage footprint have not yet been measured.
- If the snapshot sync sequence changes during a paused import, the runner stops rather than combining different snapshots. Manual inspection/reset is required.
- Old active snapshots are retained for rollback. No automatic cleanup is provided.
- No translations, tafsir, audio, word-by-word translation or transliteration is imported.
- QF content is not used for model training or fine-tuning. Use is limited to the app's permitted Content Sync purpose and must follow current QF Developer Terms, including refresh requirements.

## Tests

Pull requests touching the runner, tests, Worker or workflow run the standard-library unit tests for snapshot identity and exact counts. These tests do not call Quran Foundation or Cloudflare. A successful unit test is not a substitute for the controlled live pilot.

## Official references

- https://api-docs.quran.foundation/docs/tutorials/content-sync/getting-started/
- https://api-docs.quran.foundation/docs/content_apis_versioned/4.0.0/resources-sync/
- https://api-docs.quran.foundation/docs/content_apis_versioned/4.0.0/resources-snapshot/
- https://api-docs.quran.foundation/legal/developer-terms/
- https://docs.github.com/actions
- https://developers.cloudflare.com/d1/platform/limits/
- https://developers.cloudflare.com/workers/platform/limits/


## quran_core:1 snapshot identity correction

The official Quran Foundation snapshot schema specifies that singleton `quran_core:1` has `resource_content_id: null`. Its snapshot instead carries an integer `sync_sequence`. The runner validates the null content ID and non-negative sequence, and D1 stores that sequence as the resume identity. A resumed run is allowed only when a freshly fetched snapshot reports the same sequence. The runner also rejects absolute pagination/snapshot URLs unless they use the official Production Content API host, preventing authentication headers from being sent to an untrusted host.
