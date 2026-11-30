const ALLOWED_TYPES = new Set(["chapter", "verse", "word", "juz", "hizb", "rub_el_hizb"]);
const MAX_BATCH = 25;
const EXPECTED = { chapter: 114, verse: 6236, word: 83665, juz: 30, hizb: 60, rub_el_hizb: 240 };

const HEADERS = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store"
};

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: HEADERS });
}

function authorised(request, env) {
  const supplied = request.headers.get("authorization") || "";
  return Boolean(env.INGEST_TOKEN) && supplied === "Bearer " + env.INGEST_TOKEN;
}

async function readBody(request) {
  const length = Number(request.headers.get("content-length") || 0);
  if (length > 300000) throw new Error("Request body exceeds 300 KB");
  return request.json();
}

async function setup(db) {
  await db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS qf_sync_state (
      resource_group TEXT NOT NULL,
      resource_id INTEGER NOT NULL,
      active_run_id TEXT,
      last_synced_at TEXT,
      record_count INTEGER NOT NULL DEFAULT 0,
      last_status TEXT NOT NULL DEFAULT 'never',
      last_error TEXT,
      PRIMARY KEY (resource_group, resource_id)
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS qf_sync_runs (
      run_id TEXT PRIMARY KEY,
      resource_group TEXT NOT NULL,
      resource_id INTEGER NOT NULL,
      expected_count INTEGER NOT NULL,
      status TEXT NOT NULL,
      created_at TEXT NOT NULL,
      activated_at TEXT
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS qf_content_records (
      run_id TEXT NOT NULL,
      record_type TEXT NOT NULL,
      record_key TEXT NOT NULL,
      record_json TEXT NOT NULL,
      PRIMARY KEY (run_id, record_type, record_key)
    )`),
    db.prepare("CREATE INDEX IF NOT EXISTS idx_qf_content_run_type ON qf_content_records (run_id, record_type)"),
    db.prepare(`INSERT OR IGNORE INTO qf_sync_state
      (resource_group, resource_id, last_status) VALUES ('quran_core', 1, 'never')`)
  ]);
  return { ok: true, schema: "ready" };
}

async function startRun(db, body) {
  const runId = String(body.run_id || "");
  const expectedCount = Number(body.expected_count);
  if (!/^[a-zA-Z0-9-]{16,64}$/.test(runId)) throw new Error("Invalid run_id");
  if (expectedCount !== 90345) throw new Error("Unexpected expected_count; quran_core:1 must contain 90,345 records");
  const staging = await db.prepare("SELECT run_id FROM qf_sync_runs WHERE status = 'staging' LIMIT 1").first();
  if (staging && staging.run_id !== runId) throw new Error("Another snapshot import is already staging");
  await db.prepare(`INSERT INTO qf_sync_runs
    (run_id, resource_group, resource_id, expected_count, status, created_at)
    VALUES (?, 'quran_core', 1, ?, 'staging', ?)
    ON CONFLICT(run_id) DO NOTHING`)
    .bind(runId, expectedCount, new Date().toISOString()).run();
  return { ok: true, run_id: runId };
}

async function writeBatch(db, body) {
  const runId = String(body.run_id || "");
  const records = body.records;
  if (!Array.isArray(records) || records.length < 1 || records.length > MAX_BATCH) {
    throw new Error("records must contain between 1 and " + MAX_BATCH + " rows");
  }
  const run = await db.prepare("SELECT status FROM qf_sync_runs WHERE run_id = ?").bind(runId).first();
  if (!run || run.status !== "staging") throw new Error("Snapshot run is not in staging state");

  const statements = records.map(row => {
    if (!row || !ALLOWED_TYPES.has(row.record_type) || row.id == null) {
      throw new Error("Snapshot row has an invalid type or missing id");
    }
    return db.prepare(`INSERT INTO qf_content_records
      (run_id, record_type, record_key, record_json)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(run_id, record_type, record_key)
      DO UPDATE SET record_json = excluded.record_json
      WHERE record_json != excluded.record_json`)
      .bind(runId, row.record_type, String(row.id), JSON.stringify(row));
  });
  const results = await db.batch(statements);
  const rowsWritten = results.reduce((sum, result) => {
    const value = result.meta && result.meta.rows_written;
    if (typeof value !== "number") {
      throw new Error("D1 did not return rows_written metadata; refusing to continue without quota accounting");
    }
    return sum + value;
  }, 0);
  return { ok: true, accepted: records.length, rows_written: rowsWritten };
}

async function activateRun(db, body) {
  const runId = String(body.run_id || "");
  const countsResult = await db.prepare(`SELECT record_type, COUNT(*) AS n
    FROM qf_content_records WHERE run_id = ? GROUP BY record_type`).bind(runId).all();
  const counts = { chapter: 0, verse: 0, word: 0, juz: 0, hizb: 0, rub_el_hizb: 0 };
  for (const row of (countsResult.results || [])) {
    if (Object.prototype.hasOwnProperty.call(counts, row.record_type)) counts[row.record_type] = Number(row.n);
    else throw new Error("Snapshot contains an unexpected record type: " + row.record_type);
  }
  for (const key of Object.keys(EXPECTED)) {
    if (counts[key] !== EXPECTED[key]) {
      throw new Error("Snapshot validation failed: " + JSON.stringify(counts));
    }
  }
  const total = Object.values(counts).reduce((sum, n) => sum + n, 0);
  if (total !== 90345) throw new Error("Snapshot total is not 90,345");

  const run = await db.prepare("SELECT status FROM qf_sync_runs WHERE run_id = ?").bind(runId).first();
  if (!run || run.status !== "staging") throw new Error("Snapshot run is not ready to activate");

  const now = new Date().toISOString();
  await db.batch([
    db.prepare(`UPDATE qf_sync_runs SET status = 'retired'
      WHERE status = 'active' AND run_id != ?`).bind(runId),
    db.prepare(`UPDATE qf_sync_runs SET status = 'active', activated_at = ?
      WHERE run_id = ?`).bind(now, runId),
    db.prepare(`UPDATE qf_sync_state SET active_run_id = ?, last_synced_at = ?,
      record_count = ?, last_status = 'ok', last_error = NULL
      WHERE resource_group = 'quran_core' AND resource_id = 1`).bind(runId, now, total)
  ]);
  return { ok: true, active_run_id: runId, record_count: total, counts };
}

async function applyMutations(db, body) {
  const mutations = body.mutations;
  if (!Array.isArray(mutations) || mutations.length < 1 || mutations.length > MAX_BATCH) {
    throw new Error("mutations must contain between 1 and " + MAX_BATCH + " items");
  }
  const state = await db.prepare(`SELECT active_run_id FROM qf_sync_state
    WHERE resource_group = 'quran_core' AND resource_id = 1`).first();
  if (!state || !state.active_run_id) throw new Error("No active Quran core snapshot");
  const runId = state.active_run_id;
  const statements = [];

  for (const mutation of mutations) {
    if (mutation.resource_group !== "quran_core" || Number(mutation.resource_id) !== 1) continue;
    if (mutation.type === "RESOURCE_UPDATE") continue;
    if (mutation.type === "RESOURCE_DELETE") {
      throw new Error("quran_core resource deletion requires a separately reviewed operation");
    }
    if (mutation.type === "RESOURCE_CREATE" || mutation.type === "RESOURCE_INVALIDATE") {
      throw new Error("Full snapshot refresh required for " + mutation.type);
    }
    if (!["ROW_CREATE", "ROW_UPDATE", "ROW_DELETE"].includes(mutation.type) ||
        !ALLOWED_TYPES.has(mutation.record_type) || mutation.record_key == null) {
      throw new Error("Unsupported or malformed row mutation");
    }
    if (mutation.type === "ROW_DELETE") {
      statements.push(db.prepare(`DELETE FROM qf_content_records
        WHERE run_id = ? AND record_type = ? AND record_key = ?`)
        .bind(runId, mutation.record_type, String(mutation.record_key)));
    } else {
      if (!mutation.data || typeof mutation.data !== "object") throw new Error("Mutation has no complete data row");
      statements.push(db.prepare(`INSERT INTO qf_content_records
        (run_id, record_type, record_key, record_json) VALUES (?, ?, ?, ?)
        ON CONFLICT(run_id, record_type, record_key)
        DO UPDATE SET record_json = excluded.record_json`)
        .bind(runId, mutation.record_type, String(mutation.record_key), JSON.stringify(mutation.data)));
    }
  }
  if (statements.length) await db.batch(statements);
  return { ok: true, applied: statements.length, active_run_id: runId };
}

async function markSynced(db) {
  const now = new Date().toISOString();
  await db.prepare(`UPDATE qf_sync_state SET last_synced_at = ?,
    last_status = 'ok', last_error = NULL
    WHERE resource_group = 'quran_core' AND resource_id = 1`).bind(now).run();
  return { ok: true, last_synced_at: now };
}

async function status(db) {
  const state = await db.prepare(`SELECT active_run_id, last_synced_at, record_count, last_status, last_error
    FROM qf_sync_state WHERE resource_group = 'quran_core' AND resource_id = 1`).first();
  return json({ ok: true, resource: "quran_core:1", ...(state || {}) });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!env.DB) return json({ ok: false, error: "D1 binding DB is missing" }, 503);
    if (!authorised(request, env)) return json({ ok: false, error: "unauthorized" }, 401);
    if (request.method !== "POST") return json({ ok: false, error: "method_not_allowed" }, 405);

    try {
      if (url.pathname === "/admin/ping") return json({ ok: true, service: "qurantosoul-qf-gateway" });
      if (url.pathname === "/admin/setup") return json(await setup(env.DB));
      const body = await readBody(request);
      if (url.pathname === "/admin/start") return json(await startRun(env.DB, body));
      if (url.pathname === "/admin/batch") return json(await writeBatch(env.DB, body));
      if (url.pathname === "/admin/activate") return json(await activateRun(env.DB, body));
      if (url.pathname === "/admin/apply") return json(await applyMutations(env.DB, body));
      if (url.pathname === "/admin/status") return await status(env.DB);
      if (url.pathname === "/admin/mark-synced") return json(await markSynced(env.DB));
      return json({ ok: false, error: "not_found" }, 404);
    } catch (error) {
      return json({ ok: false, error: String(error && error.message || error).slice(0, 400) }, 400);
    }
  }
};
