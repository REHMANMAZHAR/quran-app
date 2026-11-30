# QuranToSoul — Quran Foundation Content Sync (quran_core:1)

This is a separate Cloudflare Worker. It does not modify the existing Pages site, its static files, its D1 report table, or any existing Quran content.

## Scope

- Production Content Sync only: `quran_core:1`.
- Stores canonical Quran Foundation chapter, verse, word, Juz, Hizb and Rub-el-Hizb records in the dedicated `qurantosoul-db` D1 database.
- Does not import translations, tafseer, audio, word-by-word translation, or transliteration.
- Does not write Quran Foundation content into this public GitHub repository.
- Does not expose a raw-content download endpoint. `GET /status` exposes sync health only.
- Scheduled daily at 02:17 UTC; this is more frequent than the required seven-day maximum interval.
- Manual first run: authenticated `POST /admin/sync`.

## Required Worker secrets

Set these on the Worker (not in GitHub and not in browser code):

- `QF_CLIENT_ID`: the Production Client ID.
- `QF_CLIENT_SECRET`: the Production Client Secret.
- `SYNC_ADMIN_TOKEN`: a new, long random secret used only to authorise the manual sync endpoint.

The existing Pages project's secrets are not automatically inherited by this separate Worker. Add them independently after creating the Worker. Never commit these values.

## D1

The Worker uses the existing dedicated database:

- Name: `qurantosoul-db`
- ID: `faacc0e3-bcbe-4205-8600-7ef84961cefb`
- Binding: `DB`

The Worker creates its own `qf_*` tables on first use. Existing `reports` data is untouched.

## Deploy (after review and explicit approval)

From this directory, using Wrangler:

```sh
npx wrangler secret put QF_CLIENT_ID
npx wrangler secret put QF_CLIENT_SECRET
npx wrangler secret put SYNC_ADMIN_TOKEN
npx wrangler deploy
```

Do not run the above until the pull request has been reviewed and deployment is approved. The D1 binding is defined in `wrangler.toml`. The Worker is independent of the Pages deployment.

## First sync

After deployment and secret configuration, invoke:

```sh
curl -X POST https://qurantosoul-qf-sync.<your-workers-subdomain>.workers.dev/admin/sync \
  -H "Authorization: Bearer <SYNC_ADMIN_TOKEN>"
```

Check `GET /status`. A successful core import should report at least 90,345 records: 114 chapters, 6,236 verses, 83,665 words, 30 Juz, 60 Hizb and 240 Rub-el-Hizb boundaries.

## Sync correctness

- OAuth2 Client Credentials is requested server-side with only `content.sync.read`.
- The Production OAuth and Content API hosts are fixed in code; no environment mixing.
- All sync pages are followed using the returned cursor URL.
- Snapshots are validated before replacement and staged before an atomic D1 swap.
- Row mutations are applied in sequence order.
- The next sync token is committed only after every page and mutation has succeeded.
- Failed runs do not advance the sync checkpoint; row upserts/deletes are safe to replay.
- The manual endpoint requires a separate bearer secret; the status endpoint never returns the sync token.
- No Quran text is served by this Worker in this phase. App integration/read paths are a separate reviewed step.

## Official references

- Content Sync: https://api-docs.quran.foundation/docs/tutorials/content-sync/getting-started/
- Sync endpoint: https://api-docs.quran.foundation/docs/content_apis_versioned/4.0.0/resources-sync/
- OAuth2 quickstart: https://api-docs.quran.com/docs/quickstart/
- Developer Terms: https://api-docs.quran.foundation/legal/developer-terms/

## Important: Cloudflare Free-plan capacity check

Do not deploy this implementation until the account's Worker plan and limits have been checked. Cloudflare's current Free Worker limit is 10 ms CPU time and 50 subrequests per invocation. The initial 90,345-row import requires substantially more D1 write batches than that, and parsing the full snapshot may exceed the Free CPU allowance. A Workers Paid plan raises these limits, but it introduces recurring charges. The current implementation is therefore a review draft, not a confirmed zero-cost deployment.

Before choosing a runner, compare:
1. Workers Paid with an explicit spending limit; or
2. A local scheduled sync runner / GitHub Actions runner that writes to the same D1 database, without storing Quran content in the repository.

Do not enable the Cron Trigger or run the initial import until the execution model is selected and tested. The app remains unchanged either way.
