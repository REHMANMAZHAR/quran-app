#!/usr/bin/env python3
"""Quran Foundation Content Sync runner. No Quran data or credentials are written to GitHub artifacts/logs."""
import argparse, base64, datetime as dt, json, os, sys, urllib.error, urllib.parse, urllib.request, uuid

API_ORIGIN = "https://apis.quran.foundation/content"
TOKEN_URL = "https://oauth2.quran.foundation/oauth2/token"
EXPECTED = {"chapter":114,"verse":6236,"word":83665,"juz":30,"hizb":60,"rub_el_hizb":240}
TOTAL = sum(EXPECTED.values())
BATCH_SIZE = 100
MAX_WRITES_PER_RUN = 65000

class SyncError(RuntimeError): pass

def request_json(url, method="GET", headers=None, payload=None, timeout=90):
    data = None if payload is None else json.dumps(payload,separators=(",",":")).encode()
    req = urllib.request.Request(url,data=data,headers=headers or {},method=method)
    try:
        with urllib.request.urlopen(req,timeout=timeout) as res:
            raw=res.read()
            return json.loads(raw.decode("utf-8"))
    except urllib.error.HTTPError as exc:
        # Never echo response bodies: upstream errors may contain sensitive request details.
        raise SyncError("HTTP request failed with status %s" % exc.code) from None
    except (urllib.error.URLError,TimeoutError) as exc:
        raise SyncError("Network request failed: %s" % type(exc).__name__) from None
    except (UnicodeDecodeError,json.JSONDecodeError):
        raise SyncError("Remote service returned invalid JSON") from None

def qf_url(path):
    # QF returns relative /api/v4 paths. Never forward OAuth headers to an untrusted host.
    if not isinstance(path, str) or not path:
        raise SyncError("Quran Foundation returned an invalid API path")
    if path.startswith("/api/v4/"):
        return API_ORIGIN + path
    parts = urllib.parse.urlsplit(path)
    if (parts.scheme != "https" or parts.netloc != "apis.quran.foundation"
            or not parts.path.startswith("/content/api/v4/")
            or parts.username or parts.password):
        raise SyncError("Quran Foundation returned a non-Production API URL")
    return path

def qf_token(client_id, client_secret):
    basic=base64.b64encode((client_id+":"+client_secret).encode()).decode()
    data=urllib.parse.urlencode({"grant_type":"client_credentials","scope":"content.sync.read"}).encode()
    req=urllib.request.Request(TOKEN_URL,data=data,headers={"Authorization":"Basic "+basic,"Content-Type":"application/x-www-form-urlencoded"},method="POST")
    try:
        with urllib.request.urlopen(req,timeout=30) as res: body=json.loads(res.read().decode())
    except Exception as exc:
        raise SyncError("Quran Foundation OAuth failed (%s)" % type(exc).__name__) from None
    if not isinstance(body,dict) or not body.get("access_token"): raise SyncError("Quran Foundation OAuth returned no access token")
    return body["access_token"]

def qf_get(path, token, client_id):
    return request_json(qf_url(path),headers={"x-auth-token":token,"x-client-id":client_id,"Accept":"application/json"})

def sync_pages(token, client_id, sync_token=None):
    if sync_token:
        path="/api/v4/resources/sync?sync_token="+urllib.parse.quote(sync_token,safe="")+"&resources=quran_core%3A1&per_page=100"
    else:
        path="/api/v4/resources/sync?bootstrap=true&resources=quran_core%3A1&per_page=100"
    pages=[]
    for _ in range(100):
        page=qf_get(path,token,client_id)
        sync=page.get("sync") if isinstance(page,dict) else None
        if not isinstance(sync,dict) or not isinstance(sync.get("mutations"),list): raise SyncError("Unexpected Quran Foundation sync response envelope")
        pages.append(sync)
        if not sync.get("has_more"): return pages
        nxt=sync.get("next_page_url")
        if not isinstance(nxt,str) or not nxt: raise SyncError("Sync pagination URL missing")
        path=nxt
    raise SyncError("Sync pagination exceeded 100 pages")

def validate_snapshot(snapshot):
    if not isinstance(snapshot,dict) or snapshot.get("resource_group")!="quran_core" or int(snapshot.get("resource_id",0))!=1:
        raise SyncError("Snapshot identity does not match quran_core:1")
    records=snapshot.get("records")
    if not isinstance(records,list): raise SyncError("Snapshot records missing")
    counts={k:0 for k in EXPECTED}
    for row in records:
        if not isinstance(row,dict) or row.get("record_type") not in counts or row.get("id") is None:
            raise SyncError("Snapshot contains malformed or unexpected record")
        counts[row["record_type"]]+=1
    if counts!=EXPECTED or len(records)!=TOTAL: raise SyncError("Snapshot count validation failed: "+json.dumps(counts,sort_keys=True))
    # Quran Foundation documents resource_content_id=null for singleton quran_core:1.
    if "resource_content_id" not in snapshot or snapshot["resource_content_id"] is not None:
        raise SyncError("quran_core:1 snapshot must declare resource_content_id as null")
    sequence=snapshot.get("sync_sequence")
    if isinstance(sequence,bool) or not isinstance(sequence,int) or sequence < 0:
        raise SyncError("Snapshot sync_sequence missing or invalid; cannot safely resume")
    return records,sequence

def gateway(base, secret, path, payload=None):
    return request_json(base.rstrip("/") + path,method="POST",headers={"Authorization":"Bearer "+secret,"Content-Type":"application/json"},payload=payload or {})

def bootstrap(base, secret, token, client_id):
    pages=sync_pages(token,client_id)
    mutations=[m for p in pages for m in p["mutations"]]
    create=next((m for m in mutations if m.get("resource_group")=="quran_core" and int(m.get("resource_id",0))==1 and m.get("type")=="RESOURCE_CREATE" and m.get("snapshot_url")),None)
    final=pages[-1]
    next_token=final.get("next_sync_token")
    if not next_token: raise SyncError("Final bootstrap page has no next_sync_token")
    if not create: raise SyncError("Bootstrap did not provide a quran_core:1 snapshot")
    snapshot=qf_get(create["snapshot_url"],token,client_id)
    records,snapshot_sequence=validate_snapshot(snapshot)
    status=gateway(base,secret,"/admin/status")
    staging=status.get("staging")
    run_id=staging.get("run_id") if staging else str(uuid.uuid4())
    started=gateway(base,secret,"/admin/start",{"run_id":run_id,"expected_count":TOTAL,"snapshot_sequence":snapshot_sequence,"bootstrap_sync_token":next_token})
    offset=int(started.get("next_offset",0))
    if offset>len(records): raise SyncError("D1 checkpoint exceeds snapshot length")
    written=0
    while offset<len(records):
        chunk=records[offset:offset+BATCH_SIZE]
        result=gateway(base,secret,"/admin/batch",{"run_id":started["run_id"],"offset":offset,"records":chunk})
        new_offset=int(result.get("next_offset",-1))
        if new_offset!=offset+len(chunk): raise SyncError("Gateway checkpoint did not advance as expected")
        offset=new_offset
        written+=int(result.get("rows_written",0))
        print("Snapshot staging progress: %d/%d records; D1 writes this run: %d" % (offset,TOTAL,written))
        if written>=MAX_WRITES_PER_RUN and offset<TOTAL:
            print("SAFE PAUSE: daily D1 write budget reached. The same snapshot checkpoint is stored privately in D1; the next scheduled run will resume.")
            return "paused"
    activated=gateway(base,secret,"/admin/activate",{"run_id":started["run_id"]})
    if activated.get("record_count")!=TOTAL: raise SyncError("Gateway did not confirm exact snapshot count")
    print("Bootstrap complete: 90,345 records validated and activated.")
    return "complete"

def incremental(base,secret,token,client_id):
    status=gateway(base,secret,"/admin/status")
    state=status.get("state") or {}
    if not state.get("active_run_id") or not state.get("sync_token"): raise SyncError("No active snapshot/sync token. Run workflow_dispatch with mode=bootstrap.")
    pages=sync_pages(token,client_id,state["sync_token"])
    mutations=sorted((m for p in pages for m in p["mutations"]),key=lambda x:int(x.get("sequence",0)))
    for m in mutations:
        if m.get("resource_group")=="quran_core" and int(m.get("resource_id",0))==1 and m.get("type") in ("RESOURCE_CREATE","RESOURCE_INVALIDATE","RESOURCE_DELETE"):
            raise SyncError("Quran Foundation requested a resource-level refresh/change. Token not advanced; reviewed bootstrap required.")
    applicable=[m for m in mutations if m.get("resource_group")=="quran_core" and int(m.get("resource_id",0))==1 and m.get("type") in ("ROW_CREATE","ROW_UPDATE","ROW_DELETE","RESOURCE_UPDATE")]
    for i in range(0,len(applicable),BATCH_SIZE):
        gateway(base,secret,"/admin/apply",{"mutations":applicable[i:i+BATCH_SIZE]})
    next_token=pages[-1].get("next_sync_token")
    if not next_token: raise SyncError("Final incremental page has no next_sync_token")
    gateway(base,secret,"/admin/save-token",{"sync_token":next_token})
    print("Incremental sync complete. Mutations processed: %d" % len(applicable))

def main():
    p=argparse.ArgumentParser()
    p.add_argument("--mode",choices=("auto","bootstrap","incremental"),default="auto")
    a=p.parse_args()
    base=os.environ["QTS_GATEWAY_URL"]; secret=os.environ["QTS_INGEST_TOKEN"]
    client_id=os.environ["QF_CLIENT_ID"]; client_secret=os.environ["QF_CLIENT_SECRET"]
    if not all((base,secret,client_id,client_secret)): raise SyncError("Required environment configuration missing")
    token=qf_token(client_id,client_secret)
    status=gateway(base,secret,"/admin/status")
    staging=status.get("staging"); state=status.get("state") or {}
    mode=a.mode
    if mode=="auto":
        if staging or not state.get("active_run_id"): mode="bootstrap"
        elif dt.datetime.now(dt.timezone.utc).weekday()==5: mode="incremental"
        else:
            print("No sync due today. Active snapshot is present; weekly incremental sync runs on Saturday 22:00 UTC.")
            return 0
    if mode=="bootstrap": bootstrap(base,secret,token,client_id)
    else: incremental(base,secret,token,client_id)
    return 0

if __name__=="__main__":
    try: sys.exit(main())
    except SyncError as exc:
        print("SYNC FAILED: "+str(exc),file=sys.stderr); sys.exit(1)
    except KeyError as exc:
        print("SYNC FAILED: required environment variable missing: "+str(exc),file=sys.stderr); sys.exit(1)
