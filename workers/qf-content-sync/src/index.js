const TYPES = new Set(["chapter","verse","word","juz","hizb","rub_el_hizb"]);
const EXPECTED = {chapter:114,verse:6236,word:83665,juz:30,hizb:60,rub_el_hizb:240};
const TOTAL = 90345, MAX_BATCH = 100;
const H = {"content-type":"application/json; charset=utf-8","cache-control":"no-store"};
const json = (x,s=200)=>new Response(JSON.stringify(x),{status:s,headers:H});
const auth = (r,e)=>!!e.INGEST_TOKEN && r.headers.get("authorization")==="Bearer "+e.INGEST_TOKEN;
async function body(r){const n=Number(r.headers.get("content-length")||0);if(n>900000)throw Error("body too large");return r.json();}
async function setup(db){
 await db.batch([
 db.prepare(`CREATE TABLE IF NOT EXISTS qf_sync_state(resource_group TEXT NOT NULL,resource_id INTEGER NOT NULL,active_run_id TEXT,last_synced_at TEXT,record_count INTEGER NOT NULL DEFAULT 0,last_status TEXT NOT NULL DEFAULT 'never',last_error TEXT,sync_token TEXT,PRIMARY KEY(resource_group,resource_id))`),
 db.prepare(`CREATE TABLE IF NOT EXISTS qf_sync_runs(run_id TEXT PRIMARY KEY,resource_group TEXT NOT NULL,resource_id INTEGER NOT NULL,expected_count INTEGER NOT NULL,status TEXT NOT NULL,created_at TEXT NOT NULL,activated_at TEXT,snapshot_content_id TEXT,next_offset INTEGER NOT NULL DEFAULT 0,rows_written_total INTEGER NOT NULL DEFAULT 0,bootstrap_sync_token TEXT)`),
 db.prepare(`CREATE TABLE IF NOT EXISTS qf_content_records(run_id TEXT NOT NULL,record_type TEXT NOT NULL,record_key TEXT NOT NULL,record_json TEXT NOT NULL,PRIMARY KEY(run_id,record_type,record_key))`),
 db.prepare("CREATE INDEX IF NOT EXISTS idx_qf_content_run_type ON qf_content_records(run_id,record_type)"),
 db.prepare("INSERT OR IGNORE INTO qf_sync_state(resource_group,resource_id,last_status) VALUES('quran_core',1,'never')")
 ]);
 return {ok:true};
}
async function start(db,b){
 if(Number(b.expected_count)!==TOTAL || !/^[a-f0-9-]{16,64}$/i.test(String(b.run_id||"")) || !b.snapshot_content_id || !b.bootstrap_sync_token)throw Error("invalid bootstrap metadata");
 const existing=await db.prepare("SELECT * FROM qf_sync_runs WHERE status='staging' LIMIT 1").first();
 if(existing){
  if(existing.snapshot_content_id!==String(b.snapshot_content_id))throw Error("A different snapshot is staging. Do not mix snapshots; reviewed reset required.");
  return {ok:true,run_id:existing.run_id,next_offset:existing.next_offset,rows_written_total:existing.rows_written_total,resumed:true};
 }
 await db.prepare(`INSERT INTO qf_sync_runs(run_id,resource_group,resource_id,expected_count,status,created_at,snapshot_content_id,bootstrap_sync_token)
 VALUES(?,'quran_core',1,?,'staging',?,?,?)`).bind(b.run_id,TOTAL,new Date().toISOString(),String(b.snapshot_content_id),String(b.bootstrap_sync_token)).run();
 return {ok:true,run_id:b.run_id,next_offset:0,rows_written_total:0,resumed:false};
}
async function batch(db,b){
 const id=String(b.run_id||""), offset=Number(b.offset), rows=b.records;
 if(!Array.isArray(rows)||rows.length<1||rows.length>MAX_BATCH||!Number.isInteger(offset)||offset<0)throw Error("invalid batch");
 const run=await db.prepare("SELECT status,next_offset,expected_count FROM qf_sync_runs WHERE run_id=?").bind(id).first();
 if(!run||run.status!=="staging")throw Error("run is not staging");
 if(offset<run.next_offset && offset+rows.length<=run.next_offset)return {ok:true,duplicate:true,next_offset:run.next_offset,rows_written:0};
 if(offset!==run.next_offset || offset+rows.length>run.expected_count)throw Error("batch offset mismatch");
 const stmts=rows.map(x=>{
  if(!x||!TYPES.has(x.record_type)||x.id==null)throw Error("invalid record");
  return db.prepare(`INSERT INTO qf_content_records(run_id,record_type,record_key,record_json) VALUES(?,?,?,?)
   ON CONFLICT(run_id,record_type,record_key) DO UPDATE SET record_json=excluded.record_json
   WHERE record_json!=excluded.record_json`).bind(id,x.record_type,String(x.id),JSON.stringify(x));
 });
 stmts.push(db.prepare("UPDATE qf_sync_runs SET next_offset=?,rows_written_total=rows_written_total+? WHERE run_id=?")
   .bind(offset+rows.length,rows.length,id));
 const results=await db.batch(stmts);
 let writes=0;
 for(const r of results){const n=r.meta?.rows_written;if(typeof n!=="number")throw Error("D1 rows_written metadata unavailable");writes+=n;}
 const latest=await db.prepare("SELECT next_offset,rows_written_total FROM qf_sync_runs WHERE run_id=?").bind(id).first();
 return {ok:true,next_offset:latest.next_offset,rows_written:writes,rows_written_total:latest.rows_written_total};
}
async function activate(db,b){
 const id=String(b.run_id||""), run=await db.prepare("SELECT * FROM qf_sync_runs WHERE run_id=?").bind(id).first();
 if(!run||run.status!=="staging"||run.next_offset!==TOTAL)throw Error("snapshot incomplete; activation refused");
 const result=await db.prepare("SELECT record_type,COUNT(*) n FROM qf_content_records WHERE run_id=? GROUP BY record_type").bind(id).all();
 const counts={chapter:0,verse:0,word:0,juz:0,hizb:0,rub_el_hizb:0};
 for(const r of result.results||[]){if(!(r.record_type in counts))throw Error("unexpected record type");counts[r.record_type]=Number(r.n);}
 for(const k of Object.keys(EXPECTED))if(counts[k]!==EXPECTED[k])throw Error("count validation failed: "+JSON.stringify(counts));
 const now=new Date().toISOString();
 await db.batch([
  db.prepare("UPDATE qf_sync_runs SET status='retired' WHERE status='active' AND run_id!=?").bind(id),
  db.prepare("UPDATE qf_sync_runs SET status='active',activated_at=? WHERE run_id=?").bind(now,id),
  db.prepare("UPDATE qf_sync_state SET active_run_id=?,last_synced_at=?,record_count=?,last_status='ok',last_error=NULL,sync_token=? WHERE resource_group='quran_core' AND resource_id=1").bind(id,now,TOTAL,run.bootstrap_sync_token)
 ]);
 return {ok:true,active_run_id:id,record_count:TOTAL,counts};
}
async function apply(db,b){
 const ms=b.mutations;if(!Array.isArray(ms)||!ms.length||ms.length>MAX_BATCH)throw Error("invalid mutations");
 const st=await db.prepare("SELECT active_run_id FROM qf_sync_state WHERE resource_group='quran_core' AND resource_id=1").first();
 if(!st?.active_run_id)throw Error("no active snapshot");
 const q=[];
 for(const m of ms){
  if(m.resource_group!=="quran_core"||Number(m.resource_id)!==1)continue;
  if(m.type==="RESOURCE_UPDATE")continue;
  if(["RESOURCE_CREATE","RESOURCE_INVALIDATE","RESOURCE_DELETE"].includes(m.type))throw Error("resource-level change requires reviewed full refresh");
  if(!["ROW_CREATE","ROW_UPDATE","ROW_DELETE"].includes(m.type)||!TYPES.has(m.record_type)||m.record_key==null)throw Error("unsupported mutation");
  if(m.type==="ROW_DELETE")q.push(db.prepare("DELETE FROM qf_content_records WHERE run_id=? AND record_type=? AND record_key=?").bind(st.active_run_id,m.record_type,String(m.record_key)));
  else {if(!m.data||typeof m.data!=="object")throw Error("complete row data required");q.push(db.prepare(`INSERT INTO qf_content_records(run_id,record_type,record_key,record_json) VALUES(?,?,?,?)
   ON CONFLICT(run_id,record_type,record_key) DO UPDATE SET record_json=excluded.record_json`).bind(st.active_run_id,m.record_type,String(m.record_key),JSON.stringify(m.data)));}
 }
 if(q.length)await db.batch(q);
 return {ok:true,applied:q.length};
}
async function status(db){
 const state=await db.prepare("SELECT * FROM qf_sync_state WHERE resource_group='quran_core' AND resource_id=1").first();
 const staging=await db.prepare("SELECT run_id,snapshot_content_id,next_offset,expected_count,rows_written_total,status FROM qf_sync_runs WHERE status='staging' LIMIT 1").first();
 return json({ok:true,resource:"quran_core:1",state:state||null,staging:staging||null});
}
export default {async fetch(req,env){
 if(!env.DB)return json({ok:false,error:"D1 binding missing"},503);
 if(!auth(req,env))return json({ok:false,error:"unauthorized"},401);
 if(req.method!=="POST")return json({ok:false,error:"method_not_allowed"},405);
 const path=new URL(req.url).pathname;
 try{
  if(path==="/admin/ping")return json({ok:true,service:"qurantosoul-qf-gateway"});
  if(path==="/admin/setup")return json(await setup(env.DB));
  if(path==="/admin/status")return await status(env.DB);
  const b=await body(req);
  if(path==="/admin/start")return json(await start(env.DB,b));
  if(path==="/admin/batch")return json(await batch(env.DB,b));
  if(path==="/admin/activate")return json(await activate(env.DB,b));
  if(path==="/admin/apply")return json(await apply(env.DB,b));
  if(path==="/admin/save-token"){
   if(typeof b.sync_token!=="string"||!b.sync_token)throw Error("sync_token required");
   const now=new Date().toISOString();
   await env.DB.prepare("UPDATE qf_sync_state SET sync_token=?,last_synced_at=?,last_status='ok',last_error=NULL WHERE resource_group='quran_core' AND resource_id=1").bind(b.sync_token,now).run();
   return json({ok:true,last_synced_at:now});
  }
  return json({ok:false,error:"not_found"},404);
 }catch(e){return json({ok:false,error:String(e?.message||e).slice(0,350)},400);}
}};
