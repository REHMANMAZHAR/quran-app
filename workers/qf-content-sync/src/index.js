const API_ORIGIN = "https://apis.quran.foundation";
const API_BASE = API_ORIGIN + "/content/api/v4";
const RESOURCE_GROUP = "quran_core";
const RESOURCE_ID = 1;
const RESOURCE_FILTER = "quran_core:1";
const MAX_SYNC_PAGES = 100;
const WRITE_BATCH_SIZE = 50;

const JSON_HEADERS = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store"
};

function reply(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: JSON_HEADERS });
}

async function ensureSchema(db) {
  await db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS qf_sync_state (
      resource_group TEXT NOT NULL,
      resource_id INTEGER NOT NULL,
      sync_token TEXT,
      last_synced_at TEXT,
      record_count INTEGER NOT NULL DEFAULT 0,
      last_status TEXT NOT NULL DEFAULT 'never',
      last_error TEXT,
      lock_until TEXT,
      PRIMARY KEY (resource_group, resource_id)
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS qf_content_records (
      resource_group TEXT NOT NULL,
      resource_id INTEGER NOT NULL,
      record_type TEXT NOT NULL,
      record_key TEXT NOT NULL,
      record_json TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (resource_group, resource_id, record_type, record_key)
    )`),
    db.prepare(`CREATE INDEX IF NOT EXISTS idx_qf_records_verse
      ON qf_content_records (resource_group, resource_id, record_type)`),
    db.prepare(`CREATE TABLE IF NOT EXISTS qf_content_stage (
      run_id TEXT NOT NULL,
      resource_group TEXT NOT NULL,
      resource_id INTEGER NOT NULL,
      record_type TEXT NOT NULL,
      record_key TEXT NOT NULL,
      record_json TEXT NOT NULL,
      PRIMARY KEY (run_id, resource_group, resource_id, record_type, record_key)
    )`),
    db.prepare(`INSERT OR IGNORE INTO qf_sync_state
      (resource_group, resource_id, last_status) VALUES (?, ?, 'never')`)
      .bind(RESOURCE_GROUP, RESOURCE_ID)
  ]);
}

async function getAccessToken(env) {
  if (!env.QF_CLIENT_ID || !env.QF_CLIENT_SECRET) {
    throw new Error("Missing QF_CLIENT_ID or QF_CLIENT_SECRET Worker secret");
  }
  const basic = btoa(env.QF_CLIENT_ID + ":" + env.QF_CLIENT_SECRET);
  const response = await fetch("https://oauth2.quran.foundation/oauth2/token", {
    method: "POST",
    headers: {
      "authorization": "Basic " + basic,
      "content-type": "application/x-www-form-urlencoded"
    },
    body: new URLSearchParams({
      grant_type: "client_credentials",
      scope: "content.sync.read"
    })
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.access_token) {
    throw new Error("Quran Foundation token request failed (" + response.status + "): " +
      String(data.error_description || data.error || "unexpected response").slice(0, 240));
  }
  return data.access_token;
}

async function qfGet(pathOrUrl, token, env) {
  const url = pathOrUrl.startsWith("http")
    ? pathOrUrl
    : API_ORIGIN + "/content" + pathOrUrl;
  const response = await fetch(url, {
    headers: {
      "x-auth-token": token,
      "x-client-id": env.QF_CLIENT_ID,
      "accept": "application/json"
    }
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message = data.message || data.error || "unexpected response";
    throw new Error("Quran Foundation request failed (" + response.status + "): " +
      String(message).slice(0, 240));
  }
  return data;
}

async function getSyncPages(token, env, syncToken) {
  let path;
  if (syncToken) {
    const params = new URLSearchParams({
      sync_token: syncToken,
      resources: RESOURCE_FILTER,
      per_page: "100"
    });
    path = "/api/v4/resources/sync?" + params.toString();
  } else {
    const params = new URLSearchParams({
      bootstrap: "true",
      resources: RESOURCE_FILTER,
      per_page: "100"
    });
    path = "/api/v4/resources/sync?" + params.toString();
  }

  const pages = [];
  for (let i = 0; i < MAX_SYNC_PAGES; i++) {
    const page = await qfGet(path, token, env);
    if (!page.sync || !Array.isArray(page.sync.mutations)) {
      throw new Error("Unexpected Content Sync response shape");
    }
    pages.push(page.sync);
    if (!page.sync.has_more) return pages;
    if (!page.sync.next_page_url) throw new Error("Sync page says has_more without next_page_url");
    path = page.sync.next_page_url;
  }
  throw new Error("Content Sync exceeded the safety limit of " + MAX_SYNC_PAGES + " pages");
}

function validateCoreSnapshot(records) {
  if (!Array.isArray(records)) throw new Error("Quran core snapshot has no records array");
  const counts = { chapter: 0, verse: 0, word: 0, juz: 0, hizb: 0, rub_el_hizb: 0 };
  for (const row of records) {
    if (row && Object.prototype.hasOwnProperty.call(counts, row.record_type)) {
      counts[row.record_type]++;
    }
    if (!row || row.id == null || !row.record_type) {
      throw new Error("Snapshot contains a record without record_type or id");
    }
  }
  if (counts.chapter !== 114 || counts.verse !== 6236 || counts.word < 83665 ||
      counts.juz !== 30 || counts.hizb !== 60 || counts.rub_el_hizb !== 240) {
    throw new Error("Quran core snapshot validation failed: " + JSON.stringify(counts));
  }
  return counts;
}

async function inBatches(db, statements) {
  for (let i = 0; i < statements.length; i += WRITE_BATCH_SIZE) {
    await db.batch(statements.slice(i, i + WRITE_BATCH_SIZE));
  }
}

async function replaceSnapshot(db, snapshotUrl, token, env) {
  const snapshot = await qfGet(snapshotUrl, token, env);
  const records = snapshot.records;
  const counts = validateCoreSnapshot(records);
  const runId = crypto.randomUUID();
  const now = new Date().toISOString();

  await db.prepare("DELETE FROM qf_content_stage WHERE run_id = ?").bind(runId).run();
  const inserts = records.map(row => {
    const key = String(row.id);
    return db.prepare(`INSERT INTO qf_content_stage
      (run_id, resource_group, resource_id, record_type, record_key, record_json)
      VALUES (?, ?, ?, ?, ?, ?)`)
      .bind(runId, RESOURCE_GROUP, RESOURCE_ID, row.record_type, key, JSON.stringify(row));
  });
  await inBatches(db, inserts);

  // Swap the complete resource atomically only after the whole snapshot passed validation.
  await db.batch([
    db.prepare("DELETE FROM qf_content_records WHERE resource_group = ? AND resource_id = ?")
      .bind(RESOURCE_GROUP, RESOURCE_ID),
    db.prepare(`INSERT INTO qf_content_records
      (resource_group, resource_id, record_type, record_key, record_json, updated_at)
      SELECT resource_group, resource_id, record_type, record_key, record_json, ?
      FROM qf_content_stage WHERE run_id = ?`).bind(now, runId),
    db.prepare("DELETE FROM qf_content_stage WHERE run_id = ?").bind(runId)
  ]);
  return { recordCount: records.length, counts };
}

async function applyRowMutation(db, mutation) {
  const key = String(mutation.record_key ?? "");
  if (!mutation.record_type || !key) throw new Error("Row mutation is missing record_type or record_key");
  if (mutation.type === "ROW_DELETE") {
    return db.prepare(`DELETE FROM qf_content_records
      WHERE resource_group = ? AND resource_id = ? AND record_type = ? AND record_key = ?`)
      .bind(RESOURCE_GROUP, RESOURCE_ID, mutation.record_type, key).run();
  }
  if (!mutation.data || typeof mutation.data !== "object") {
    throw new Error("Row create/update mutation has no complete data row");
  }
  return db.prepare(`INSERT INTO qf_content_records
    (resource_group, resource_id, record_type, record_key, record_json, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(resource_group, resource_id, record_type, record_key)
    DO UPDATE SET record_json = excluded.record_json, updated_at = excluded.updated_at`)
    .bind(RESOURCE_GROUP, RESOURCE_ID, mutation.record_type, key,
      JSON.stringify(mutation.data), new Date().toISOString()).run();
}

async function applyMutation(db, mutation, token, env) {
  if (mutation.resource_group !== RESOURCE_GROUP || Number(mutation.resource_id) !== RESOURCE_ID) {
    return;
  }
  switch (mutation.type) {
    case "RESOURCE_CREATE":
    case "RESOURCE_INVALIDATE":
      if (!mutation.snapshot_url) throw new Error(mutation.type + " is missing snapshot_url");
      await replaceSnapshot(db, mutation.snapshot_url, token, env);
      break;
    case "RESOURCE_DELETE":
      await db.prepare("DELETE FROM qf_content_records WHERE resource_group = ? AND resource_id = ?")
        .bind(RESOURCE_GROUP, RESOURCE_ID).run();
      break;
    case "RESOURCE_UPDATE":
      break;
    case "ROW_CREATE":
    case "ROW_UPDATE":
    case "ROW_DELETE":
      await applyRowMutation(db, mutation);
      break;
    default:
      throw new Error("Unsupported Content Sync mutation type: " + mutation.type);
  }
}

async function acquireLock(db) {
  const now = new Date().toISOString();
  const until = new Date(Date.now() + 10 * 60 * 1000).toISOString();
  const result = await db.prepare(`UPDATE qf_sync_state SET lock_until = ?
    WHERE resource_group = ? AND resource_id = ?
      AND (lock_until IS NULL OR lock_until < ?)`)
    .bind(until, RESOURCE_GROUP, RESOURCE_ID, now).run();
  return Boolean(result.meta && result.meta.changes === 1);
}

async function runSync(env) {
  if (!env.DB) throw new Error("Missing D1 binding DB");
  await ensureSchema(env.DB);
  if (!(await acquireLock(env.DB))) {
    return { ok: false, skipped: true, reason: "sync_already_running" };
  }

  try {
    const token = await getAccessToken(env);
    const state = await env.DB.prepare(`SELECT sync_token FROM qf_sync_state
      WHERE resource_group = ? AND resource_id = ?`)
      .bind(RESOURCE_GROUP, RESOURCE_ID).first();
    const pages = await getSyncPages(token, env, state && state.sync_token);
    const mutations = pages.flatMap(page => page.mutations || []);

    // Apply mutations in API sequence order. Replaying a failed run is safe because
    // row writes are idempotent and the checkpoint is saved only after all pages finish.
    mutations.sort((a, b) => Number(a.sequence || 0) - Number(b.sequence || 0));
    for (const mutation of mutations) {
      await applyMutation(env.DB, mutation, token, env);
    }

    const finalPage = pages[pages.length - 1];
    if (!finalPage || !finalPage.next_sync_token) {
      throw new Error("Final Content Sync page did not provide next_sync_token");
    }
    const countRow = await env.DB.prepare(`SELECT COUNT(*) AS n FROM qf_content_records
      WHERE resource_group = ? AND resource_id = ?`)
      .bind(RESOURCE_GROUP, RESOURCE_ID).first();
    const recordCount = Number(countRow && countRow.n || 0);
    if (recordCount < 90345) {
      throw new Error("Stored Quran core is incomplete (" + recordCount + " records); checkpoint not advanced");
    }

    const syncedAt = new Date().toISOString();
    await env.DB.prepare(`UPDATE qf_sync_state SET sync_token = ?, last_synced_at = ?,
      record_count = ?, last_status = 'ok', last_error = NULL, lock_until = NULL
      WHERE resource_group = ? AND resource_id = ?`)
      .bind(finalPage.next_sync_token, syncedAt, recordCount, RESOURCE_GROUP, RESOURCE_ID).run();

    return { ok: true, syncedAt, recordCount, mutationCount: mutations.length };
  } catch (error) {
    const message = String(error && error.message || error).slice(0, 500);
    await env.DB.prepare(`UPDATE qf_sync_state SET last_status = 'error',
      last_error = ?, lock_until = NULL WHERE resource_group = ? AND resource_id = ?`)
      .bind(message, RESOURCE_GROUP, RESOURCE_ID).run();
    throw error;
  }
}

async function status(env) {
  await ensureSchema(env.DB);
  const state = await env.DB.prepare(`SELECT last_synced_at, record_count, last_status, last_error
    FROM qf_sync_state WHERE resource_group = ? AND resource_id = ?`)
    .bind(RESOURCE_GROUP, RESOURCE_ID).first();
  return reply({ ok: true, resource: RESOURCE_FILTER, ...(state || {}) });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/status") {
      if (!env.DB) return reply({ ok: false, error: "database_not_configured" }, 503);
      return status(env);
    }
    if (request.method === "POST" && url.pathname === "/admin/sync") {
      if (!env.SYNC_ADMIN_TOKEN) return reply({ ok: false, error: "admin_token_not_configured" }, 503);
      if (request.headers.get("authorization") !== "Bearer " + env.SYNC_ADMIN_TOKEN) {
        return reply({ ok: false, error: "unauthorized" }, 401);
      }
      try {
        return reply(await runSync(env));
      } catch (error) {
        return reply({ ok: false, error: String(error && error.message || error).slice(0, 500) }, 502);
      }
    }
    return reply({ ok: false, error: "not_found" }, 404);
  },
  async scheduled(_event, env, ctx) {
    ctx.waitUntil(runSync(env).catch(error => {
      console.error("Quran Foundation Content Sync failed:", String(error && error.message || error));
    }));
  }
};
