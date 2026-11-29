import { test, mock } from "node:test";
import assert from "node:assert/strict";
const secret="test-only-credential-not-a-real-secret";
const venue={name:"Test hall",address:null,postcode:null};
const basic={id:"offering",title:"Test session",active:true,enrolment_scope:"per_occurrence",venue};
const occurrence=()=>({id:"one",status:"scheduled",starts_at:"2099-10-24T17:00:00Z",ends_at:"2099-10-24T18:00:00Z",venue:null,offering:basic});
const course=()=>({id:"run",starts_on:"2099-10-18",ends_on:"2099-11-08",starts_at_local:"18:00:00",ends_at_local:"19:00:00",venue:null,offering:{...basic,enrolment_scope:"per_run"}});
let occurrences:ReturnType<typeof occurrence>[]=[];
let runs:ReturnType<typeof course>[]=[];
const privateBooking=(id:string,kind:string,status="confirmed")=>({
  id,kind,status,starts_at:"2099-12-19T15:00:00Z",ends_at:"2099-12-19T16:00:00Z",venue,
});
let privateBookings:ReturnType<typeof privateBooking>[]=[];
let fail=false,failPrivate=false,reads=0;
mock.module("next/server",{namedExports:{NextResponse:{json:(body:unknown,options?:ResponseInit)=>Response.json(body,options)}}});
mock.module("@/lib/supabase/service",{namedExports:{createServiceClient:()=>({from:(table:string)=>{
  assert.ok(["mem_occurrences","mem_course_runs","mem_private_bookings"].includes(table));
  let cursor="";
  const query={select:(fields:string)=>{assert.doesNotMatch(fields,/account|member_id|email|payment|booking|note|invite/);
    if(table==="mem_private_bookings") assert.equal(fields,"id,kind,status,starts_at,ends_at,venue:mem_venues(name,address,postcode)");return query;},or:(filter:string)=>{assert.match(filter,/^(ends_at|ends_on)\.is\.null,(ends_at|ends_on)\.gte\./);return query;},in:(field:string,values:string[])=>{assert.deepEqual(values,field==="kind"?["birthday","coaching_one","coaching_group"]:["confirmed","cancelled"]);return query;},order:()=>query,limit:()=>query,gt:(_field:string,value:string)=>{cursor=value;return query;},then:(resolve:(x:unknown)=>void)=>{
    reads++;
    const rows=table==="mem_occurrences"?occurrences:table==="mem_course_runs"?runs:privateBookings;
    resolve(fail||(failPrivate&&table==="mem_private_bookings")?{data:null,error:{message:"outage"}}:{data:rows.filter(r=>r.id>cursor).sort((a,b)=>a.id.localeCompare(b.id)).slice(0,100),error:null});
  }};
  return query;
}})}});
const {GET}=await import("@/app/api/integrations/eccp/schedule/route");
function reset(){process.env.MEMBERS_ECCP_SCHEDULE_SECRET=secret;occurrences=[occurrence()];runs=[course()];privateBookings=[];delete process.env.MEMBERS_ECCP_PRIVATE_BOOKINGS_ENABLED;fail=failPrivate=false;reads=0;}
function request(query="",token=secret){return GET(new Request("https://example.test/schedule"+query,{headers:{authorization:"Bearer "+token}}));}
test("unauthorised and unconfigured requests never read data",async()=>{reset();assert.equal((await request("","wrong")).status,401);delete process.env.MEMBERS_ECCP_SCHEDULE_SECRET;assert.equal((await request()).status,503);assert.equal(reads,0);});
test("weekly dates and London DST, with no booking data",async()=>{reset();const response=await request();assert.equal(response.status,200);assert.equal(response.headers.get("cache-control"),"no-store");const body=await response.json();assert.equal(body.sessions.length,5);const dates=body.sessions.filter((s:{source_key:string})=>s.source_key.startsWith("course-run:"));assert.equal(dates[0].starts_at,"2099-10-18T17:00:00.000Z");assert.equal(dates.at(-1).starts_at,"2099-11-08T18:00:00.000Z");});
test("reschedules preserve occurrence identity; cancellation is explicit",async()=>{reset();const before=await (await request()).json();occurrences[0].starts_at="2099-10-25T17:00:00Z";occurrences[0].ends_at="2099-10-25T18:00:00Z";occurrences[0].status="cancelled_by_empowr";const after=await (await request()).json();assert.notEqual(before.snapshot_version,after.snapshot_version);const row=after.sessions.find((s:{source_key:string})=>s.source_key==="occurrence:one");assert.equal(row.status,"cancelled");assert.equal(row.starts_at,"2099-10-25T17:00:00.000Z");});
test("failed reads and incomplete run times fail closed",async()=>{reset();fail=true;assert.equal((await request()).status,503);reset();runs[0].starts_at_local="";assert.equal((await request()).status,503);});
test("bounded pages and changed snapshot rejection",async()=>{reset();runs=[];occurrences=Array.from({length:251},(_,i)=>({...occurrence(),id:String(i).padStart(4,"0")}));const first=await (await request()).json();assert.equal(first.sessions.length,250);assert.equal(first.complete,false);assert.equal(first.next_offset,250);const query="?offset=250&snapshot_version="+first.snapshot_version;const second=await (await request(query)).json();assert.equal(second.sessions.length,1);assert.equal(second.complete,true);occurrences.pop();assert.equal((await request(query)).status,409);assert.equal((await request("?offset=250")).status,400);});

test("deleted occurrences and deactivated offerings disappear from a complete snapshot",async()=>{
  reset();
  const before=await (await request()).json();
  occurrences=[];
  runs[0].offering={...runs[0].offering,active:false};
  const response=await request();
  assert.equal(response.status,200);
  const after=await response.json();
  assert.equal(after.complete,true);
  assert.equal(after.total,0);
  assert.deepEqual(after.sessions,[]);
  assert.notEqual(after.snapshot_version,before.snapshot_version);
});
test("course shortening retains stable keys for unchanged dates",async()=>{
  reset();
  const before=await (await request()).json();
  runs[0].ends_on="2099-10-25";
  const after=await (await request()).json();
  assert.equal(after.complete,true);
  assert.equal(after.total,3);
  assert.deepEqual(after.sessions,before.sessions.filter((s:{source_key:string})=>!s.source_key.endsWith("2099-11-01")&&!s.source_key.endsWith("2099-11-08")));
  assert.notEqual(after.snapshot_version,before.snapshot_version);
});
test("per-run occurrences are not duplicated in the weekly schedule",async()=>{
  reset();
  occurrences[0].offering={...basic,enrolment_scope:"per_run"};
  const body=await (await request()).json();
  assert.equal(body.total,4);
  assert.ok(body.sessions.every((s:{source_key:string})=>s.source_key.startsWith("course-run:")));
});

test("statuses map explicitly: completed is omitted, unknown fails closed",async()=>{
  reset();
  const before=(await (await request()).json()).total;
  occurrences[0].status="completed";
  const after=await (await request()).json();
  assert.equal(after.total,before-1);
  assert.ok(after.sessions.every((s:{status:string})=>s.status!=="cancelled"));
  reset();
  occurrences[0].status="postponed";
  assert.equal((await request()).status,503);
});

test("private booking backfill is gated and includes only eligible staffing sessions",async()=>{
  reset();
  privateBookings=[
    privateBooking("party","birthday"),
    privateBooking("one","coaching_one"),
    privateBooking("group","coaching_group"),
    privateBooking("pending","birthday","pending_payment"),
    privateBooking("block","block"),
    privateBooking("custom","custom"),
    {...privateBooking("ended","coaching_one"),starts_at:"2000-01-01T15:00:00Z",ends_at:"2000-01-01T16:00:00Z"},
  ];
  const baseline=await (await request()).json();
  assert.equal(reads,4);
  assert.equal(baseline.total,5);
  process.env.MEMBERS_ECCP_PRIVATE_BOOKINGS_ENABLED="true";
  const body=await (await request()).json();
  assert.deepEqual(body.sessions.filter((s:{source_key:string})=>s.source_key.startsWith("private-booking:")),
    [["group","Private group coaching"],["one","Private 1:1 coaching"],["party","Birthday party"]].map(([id,title])=>({
      source_key:"private-booking:"+id,offering_id:id,title,venue,status:"scheduled",
      starts_at:"2099-12-19T15:00:00.000Z",ends_at:"2099-12-19T16:00:00.000Z",
    })));
  assert.equal((await (await request()).json()).snapshot_version,body.snapshot_version);
});

test("private reschedules keep their identity and cancellation updates the same key",async()=>{
  reset();
  process.env.MEMBERS_ECCP_PRIVATE_BOOKINGS_ENABLED="true";
  privateBookings=[privateBooking("one","coaching_one")];
  const before=await (await request()).json();
  privateBookings[0].starts_at="2099-12-26T15:00:00Z";
  privateBookings[0].ends_at="2099-12-26T16:00:00Z";
  const moved=await (await request()).json();
  assert.notEqual(moved.snapshot_version,before.snapshot_version);
  const key="private-booking:one";
  assert.equal(moved.sessions.find((s:{source_key:string})=>s.source_key===key)?.starts_at,"2099-12-26T15:00:00.000Z");
  privateBookings[0].status="cancelled";
  const cancelled=await (await request()).json();
  assert.notEqual(cancelled.snapshot_version,moved.snapshot_version);
  assert.equal(cancelled.sessions.find((s:{source_key:string})=>s.source_key===key)?.status,"cancelled");
});

test("a private booking read failure invalidates the whole snapshot",async()=>{
  reset();
  process.env.MEMBERS_ECCP_PRIVATE_BOOKINGS_ENABLED="true";
  failPrivate=true;
  assert.equal((await request()).status,503);
});
