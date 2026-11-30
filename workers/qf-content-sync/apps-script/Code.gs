/**
 * QuranToSoul — Quran Foundation Content Sync (Google Apps Script runner)
 *
 * Keep this project private. Store all credentials in Script Properties,
 * never in this source file. The temporary Drive chunks are private and are
 * deleted after a successful import.
 *
 * Script Properties required:
 *   QF_CLIENT_ID
 *   QF_CLIENT_SECRET
 *   QTS_GATEWAY_URL       e.g. https://qurantosoul-qf-gateway.<subdomain>.workers.dev
 *   QTS_INGEST_TOKEN      same value as the Cloudflare Worker INGEST_TOKEN
 *
 * Initial setup:
 *   1. Save Script Properties.
 *   2. Run qtsTestConnection().
 *   3. Run qtsSetupGateway().
 *   4. Run qtsStartInitialImport() manually once.
 *
 * A weekly trigger is installed automatically after the initial import.
 */

const QTS = {
  resource: "quran_core:1",
  apiOrigin: "https://apis.quran.foundation/content",
  tokenUrl: "https://oauth2.quran.foundation/oauth2/token",
  expected: { chapter: 114, verse: 6236, word: 83665, juz: 30, hizb: 60, rub_el_hizb: 240 },
  total: 90345,
  recordsPerRequest: 25,
  requestsPerWave: 50,
  recordsPerDriveChunk: 5000,
  wavesPerExecution: 4,
  maxDailyRowsWritten: 70000
};

function qtsProps_() {
  return PropertiesService.getScriptProperties();
}

function qtsRequired_(key) {
  const value = qtsProps_().getProperty(key);
  if (!value) throw new Error("Missing Script Property: " + key);
  return value;
}

function qtsGateway_(path, payload) {
  const base = qtsRequired_("QTS_GATEWAY_URL").replace(/\/$/, "");
  const token = qtsRequired_("QTS_INGEST_TOKEN");
  const response = UrlFetchApp.fetch(base + path, {
    method: "post",
    contentType: "application/json",
    headers: { Authorization: "Bearer " + token },
    payload: JSON.stringify(payload || {}),
    muteHttpExceptions: true
  });
  const code = response.getResponseCode();
  const text = response.getContentText();
  let data = {};
  try { data = JSON.parse(text); } catch (e) {}
  if (code < 200 || code >= 300 || data.ok === false) {
    throw new Error("Gateway " + path + " failed (" + code + "): " + String(data.error || text).slice(0, 300));
  }
  return data;
}

function qtsQfToken_() {
  const id = qtsRequired_("QF_CLIENT_ID");
  const secret = qtsRequired_("QF_CLIENT_SECRET");
  const basic = Utilities.base64Encode(id + ":" + secret);
  const response = UrlFetchApp.fetch(QTS.tokenUrl, {
    method: "post",
    contentType: "application/x-www-form-urlencoded",
    headers: { Authorization: "Basic " + basic },
    payload: { grant_type: "client_credentials", scope: "content.sync.read" },
    muteHttpExceptions: true
  });
  const code = response.getResponseCode();
  const data = JSON.parse(response.getContentText());
  if (code < 200 || code >= 300 || !data.access_token) {
    throw new Error("Quran Foundation token request failed (" + code + "): " + String(data.error_description || data.error || "unknown").slice(0, 250));
  }
  return data.access_token;
}

function qtsQfGet_(pathOrUrl, token) {
  const url = /^https?:\/\//i.test(pathOrUrl) ? pathOrUrl : QTS.apiOrigin + pathOrUrl;
  const response = UrlFetchApp.fetch(url, {
    method: "get",
    headers: {
      "x-auth-token": token,
      "x-client-id": qtsRequired_("QF_CLIENT_ID"),
      Accept: "application/json"
    },
    muteHttpExceptions: true
  });
  const code = response.getResponseCode();
  const text = response.getContentText();
  if (code < 200 || code >= 300) {
    throw new Error("Quran Foundation request failed (" + code + "): " + text.slice(0, 250));
  }
  return JSON.parse(text);
}

function qtsSyncPages_(token, syncToken) {
  let path = syncToken
    ? "/api/v4/resources/sync?sync_token=" + encodeURIComponent(syncToken) + "&resources=quran_core%3A1&per_page=100"
    : "/api/v4/resources/sync?bootstrap=true&resources=quran_core%3A1&per_page=100";
  const pages = [];
  for (let i = 0; i < 100; i++) {
    const response = qtsQfGet_(path, token);
    if (!response.sync || !Array.isArray(response.sync.mutations)) {
      throw new Error("Unexpected Content Sync response shape");
    }
    pages.push(response.sync);
    if (!response.sync.has_more) return pages;
    if (!response.sync.next_page_url) throw new Error("Sync pagination cursor missing");
    path = response.sync.next_page_url;
  }
  throw new Error("Content Sync exceeded 100 pages");
}

function qtsValidate_(records) {
  if (!Array.isArray(records)) throw new Error("Snapshot records array missing");
  const counts = { chapter: 0, verse: 0, word: 0, juz: 0, hizb: 0, rub_el_hizb: 0 };
  records.forEach(function (row) {
    if (!row || row.id == null || !Object.prototype.hasOwnProperty.call(counts, row.record_type)) {
      throw new Error("Snapshot contains a malformed or unexpected record");
    }
    counts[row.record_type]++;
  });
  Object.keys(QTS.expected).forEach(function (key) {
    if (counts[key] !== QTS.expected[key]) {
      throw new Error("Snapshot count validation failed: " + JSON.stringify(counts));
    }
  });
  if (records.length !== QTS.total) throw new Error("Snapshot total is not 90,345");
  return counts;
}

function qtsGetOrCreateFolder_() {
  return DriveApp.createFolder("QuranToSoul-QF-Temporary-Import-" + new Date().getTime());
}

function qtsRemoveContinueTriggers_() {
  ScriptApp.getProjectTriggers().forEach(function (trigger) {
    if (trigger.getHandlerFunction() === "qtsContinueInitialImport") ScriptApp.deleteTrigger(trigger);
  });
  qtsProps_().deleteProperty("QTS_CONTINUE_SCHEDULE");
}

function qtsScheduleMinuteContinue_() {
  const props = qtsProps_();
  if (props.getProperty("QTS_CONTINUE_SCHEDULE") === "minute") return;
  qtsRemoveContinueTriggers_();
  ScriptApp.newTrigger("qtsContinueInitialImport").timeBased().everyMinutes(1).create();
  props.setProperty("QTS_CONTINUE_SCHEDULE", "minute");
}

function qtsScheduleDailyContinue_() {
  const props = qtsProps_();
  if (props.getProperty("QTS_CONTINUE_SCHEDULE") === "daily") return;
  qtsRemoveContinueTriggers_();
  ScriptApp.newTrigger("qtsContinueInitialImport").timeBased().everyDays(1).atHour(3).create();
  props.setProperty("QTS_CONTINUE_SCHEDULE", "daily");
}

function qtsStartInitialImport() {
  const props = qtsProps_();
  if (props.getProperty("QTS_IMPORT_RUN_ID")) {
    throw new Error("An import is already in progress. Run qtsContinueInitialImport() or inspect the saved progress first.");
  }

  const token = qtsQfToken_();
  const pages = qtsSyncPages_(token, null);
  const mutations = pages.reduce(function (all, page) {
    return all.concat(page.mutations || []);
  }, []).sort(function (a, b) { return Number(a.sequence || 0) - Number(b.sequence || 0); });
  const create = mutations.find(function (m) {
    return m.resource_group === "quran_core" && Number(m.resource_id) === 1 &&
      m.type === "RESOURCE_CREATE" && m.snapshot_url;
  });
  if (!create) throw new Error("Bootstrap did not return a quran_core:1 RESOURCE_CREATE snapshot");
  const finalPage = pages[pages.length - 1];
  if (!finalPage.next_sync_token) throw new Error("Final bootstrap page did not return next_sync_token");

  const snapshot = qtsQfGet_(create.snapshot_url, token);
  const counts = qtsValidate_(snapshot.records);
  const runId = Utilities.getUuid();
  const folder = qtsGetOrCreateFolder_();
  const chunkIds = [];

  for (let offset = 0; offset < snapshot.records.length; offset += QTS.recordsPerDriveChunk) {
    const chunk = snapshot.records.slice(offset, offset + QTS.recordsPerDriveChunk);
    const file = folder.createFile(
      "qts-qf-" + runId + "-" + chunkIds.length + ".json",
      JSON.stringify(chunk),
      MimeType.PLAIN_TEXT
    );
    chunkIds.push(file.getId());
  }

  qtsGateway_("/admin/start", { run_id: runId, expected_count: QTS.total });
  props.setProperties({
    QTS_IMPORT_RUN_ID: runId,
    QTS_IMPORT_CHUNK_IDS: JSON.stringify(chunkIds),
    QTS_IMPORT_CHUNK_INDEX: "0",
    QTS_IMPORT_OFFSET: "0",
    QTS_PENDING_SYNC_TOKEN: finalPage.next_sync_token,
    QTS_IMPORT_FOLDER_ID: folder.getId(),
    QTS_IMPORT_COUNTS: JSON.stringify(counts)
  }, false);

  qtsScheduleMinuteContinue_();
  qtsContinueInitialImport();
}

function qtsContinueInitialImport() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) {
    Logger.log("Another import continuation is already running; this trigger will exit.");
    return;
  }
  try {
    qtsContinueInitialImportLocked_();
  } finally {
    lock.releaseLock();
  }
}

function qtsContinueInitialImportLocked_() {
  const props = qtsProps_();
  const runId = props.getProperty("QTS_IMPORT_RUN_ID");
  if (!runId) return;
  const chunkIds = JSON.parse(props.getProperty("QTS_IMPORT_CHUNK_IDS") || "[]");
  let chunkIndex = Number(props.getProperty("QTS_IMPORT_CHUNK_INDEX") || 0);
  let offset = Number(props.getProperty("QTS_IMPORT_OFFSET") || 0);
  const today = Utilities.formatDate(new Date(), "UTC", "yyyy-MM-dd");
  if (props.getProperty("QTS_IMPORT_DAILY_DATE") !== today) {
    props.setProperties({ QTS_IMPORT_DAILY_DATE: today, QTS_IMPORT_DAILY_ROWS: "0" }, false);
  }
  let dailyRowsWritten = Number(props.getProperty("QTS_IMPORT_DAILY_ROWS") || 0);
  if (dailyRowsWritten >= QTS.maxDailyRowsWritten) {
    qtsScheduleDailyContinue_();
    Logger.log("Daily D1 write safety budget reached; import will resume tomorrow.");
    return;
  }
  qtsScheduleMinuteContinue_();
  const started = Date.now();

  if (!chunkIds.length) throw new Error("No temporary import chunks found");

  if (chunkIndex < chunkIds.length) {
    const file = DriveApp.getFileById(chunkIds[chunkIndex]);
    const rows = JSON.parse(file.getBlob().getDataAsString("UTF-8"));

    for (let wave = 0; wave < QTS.wavesPerExecution && offset < rows.length; wave++) {
      const requests = [];
      for (let i = 0; i < QTS.requestsPerWave && offset + i * QTS.recordsPerRequest < rows.length; i++) {
        const start = offset + i * QTS.recordsPerRequest;
        const batch = rows.slice(start, Math.min(start + QTS.recordsPerRequest, rows.length));
        const payload = JSON.stringify({ run_id: runId, records: batch });
        requests.push({
          url: qtsRequired_("QTS_GATEWAY_URL").replace(/\/$/, "") + "/admin/batch",
          method: "post",
          contentType: "application/json",
          headers: { Authorization: "Bearer " + qtsRequired_("QTS_INGEST_TOKEN") },
          payload: payload,
          muteHttpExceptions: true
        });
      }
      if (!requests.length) break;
      const responses = UrlFetchApp.fetchAll(requests);
      let waveRowsWritten = 0;
      for (let i = 0; i < responses.length; i++) {
        const code = responses[i].getResponseCode();
        const responseText = responses[i].getContentText();
        let data = {};
        try { data = JSON.parse(responseText); } catch (e) {}
        if (code < 200 || code >= 300 || data.ok !== true) {
          throw new Error("Gateway batch failed (" + code + "): " + String(data.error || responseText).slice(0, 250));
        }
        if (typeof data.rows_written !== "number") {
          throw new Error("Gateway did not report D1 rows_written; pausing to protect the Free quota.");
        }
        waveRowsWritten += data.rows_written;
      }
      offset += requests.length * QTS.recordsPerRequest;
      dailyRowsWritten += waveRowsWritten;
      props.setProperties({
        QTS_IMPORT_OFFSET: String(offset),
        QTS_IMPORT_DAILY_DATE: today,
        QTS_IMPORT_DAILY_ROWS: String(dailyRowsWritten)
      }, false);
      if (Date.now() - started > 240000 || dailyRowsWritten >= QTS.maxDailyRowsWritten) break;
    }

    if (offset >= rows.length) {
      chunkIndex++;
      offset = 0;
      props.setProperty("QTS_IMPORT_CHUNK_INDEX", String(chunkIndex));
      props.setProperty("QTS_IMPORT_OFFSET", "0");
    }
  }

  if (chunkIndex >= chunkIds.length) {
    const result = qtsGateway_("/admin/activate", { run_id: runId });
    if (!result.ok || result.record_count !== QTS.total) throw new Error("Gateway did not confirm the complete active snapshot");
    props.setProperty("QTS_SYNC_TOKEN", props.getProperty("QTS_PENDING_SYNC_TOKEN"));
    const folderId = props.getProperty("QTS_IMPORT_FOLDER_ID");
    chunkIds.forEach(function (id) { try { DriveApp.getFileById(id).setTrashed(true); } catch (e) {} });
    clearImportState_();
    qtsRemoveContinueTriggers_();
    qtsInstallWeeklyTrigger();
    Logger.log("Quran core import complete: " + result.record_count + " records");
  } else if (dailyRowsWritten >= QTS.maxDailyRowsWritten) {
    qtsScheduleDailyContinue_();
    Logger.log("Daily D1 write safety budget reached (" + dailyRowsWritten + " rows written); import resumes tomorrow.");
  } else {
    qtsScheduleMinuteContinue_();
    Logger.log("Import progress: chunk " + (chunkIndex + 1) + "/" + chunkIds.length + ", offset " + offset +
      "; D1 rows written today: " + dailyRowsWritten);
  }
}

function clearImportState_() {
  const props = qtsProps_();
  [
    "QTS_IMPORT_RUN_ID", "QTS_IMPORT_CHUNK_IDS", "QTS_IMPORT_CHUNK_INDEX",
    "QTS_IMPORT_OFFSET", "QTS_PENDING_SYNC_TOKEN", "QTS_IMPORT_FOLDER_ID", "QTS_IMPORT_COUNTS",
    "QTS_IMPORT_DAILY_DATE", "QTS_IMPORT_DAILY_ROWS", "QTS_CONTINUE_SCHEDULE"
  ].forEach(function (key) { props.deleteProperty(key); });
}

function qtsInstallWeeklyTrigger() {
  ScriptApp.getProjectTriggers().forEach(function (trigger) {
    if (trigger.getHandlerFunction() === "qtsRunIncrementalSync") ScriptApp.deleteTrigger(trigger);
  });
  ScriptApp.newTrigger("qtsRunIncrementalSync").timeBased().everyDays(6).atHour(3).create();
}

function qtsRunIncrementalSync() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) {
    Logger.log("Another QuranToSoul sync is already running; this trigger will exit.");
    return;
  }
  try {
    qtsRunIncrementalSyncLocked_();
  } finally {
    lock.releaseLock();
  }
}

function qtsRunIncrementalSyncLocked_() {
  const props = qtsProps_();
  if (props.getProperty("QTS_IMPORT_RUN_ID")) {
    throw new Error("A full snapshot import is in progress; incremental sync is paused.");
  }
  const syncToken = props.getProperty("QTS_SYNC_TOKEN");
  if (!syncToken) throw new Error("No successful bootstrap sync token exists yet");

  const token = qtsQfToken_();
  const pages = qtsSyncPages_(token, syncToken);
  const mutations = pages.reduce(function (all, page) {
    return all.concat(page.mutations || []);
  }, []).sort(function (a, b) { return Number(a.sequence || 0) - Number(b.sequence || 0); });

  if (mutations.some(function (m) {
    return m.resource_group === "quran_core" && Number(m.resource_id) === 1 &&
      ["RESOURCE_CREATE", "RESOURCE_INVALIDATE"].includes(m.type);
  })) {
    throw new Error("Quran Foundation requested a full snapshot refresh. The checkpoint was not advanced; a reviewed refresh run is required.");
  }

  const applicable = mutations.filter(function (m) {
    return m.resource_group === "quran_core" && Number(m.resource_id) === 1 &&
      ["ROW_CREATE", "ROW_UPDATE", "ROW_DELETE", "RESOURCE_UPDATE"].includes(m.type);
  });

  for (let i = 0; i < applicable.length; i += QTS.recordsPerRequest) {
    qtsGateway_("/admin/apply", { mutations: applicable.slice(i, i + QTS.recordsPerRequest) });
  }

  const finalPage = pages[pages.length - 1];
  if (!finalPage || !finalPage.next_sync_token) throw new Error("Final sync page did not return next_sync_token");
  qtsGateway_("/admin/mark-synced", {});
  props.setProperty("QTS_SYNC_TOKEN", finalPage.next_sync_token);
  Logger.log("Incremental sync complete. Mutations processed: " + applicable.length);
}

function qtsTestConnection() {
  const id = qtsRequired_("QF_CLIENT_ID");
  qtsRequired_("QF_CLIENT_SECRET");
  qtsRequired_("QTS_GATEWAY_URL");
  qtsRequired_("QTS_INGEST_TOKEN");
  const gateway = qtsGateway_("/admin/ping", {});
  const token = qtsQfToken_();
  if (!token) throw new Error("Quran Foundation authentication failed");
  Logger.log("Configuration valid. Gateway service: " + gateway.service);
  return { ok: true, gateway: gateway, quranFoundationOAuth: "ok", clientIdPresent: Boolean(id) };
}

function qtsSetupGateway() {
  const result = qtsGateway_("/admin/setup", {});
  Logger.log(JSON.stringify(result));
  return result;
}
