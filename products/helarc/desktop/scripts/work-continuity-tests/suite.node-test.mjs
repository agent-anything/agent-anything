import assert from "node:assert/strict";
import {test} from "node:test";
import {mkdtemp,readFile,rm,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {audit,byId} from "./catalog.mjs";
import {Blocked,MissingEvidence,cut,effect,has,newProcess,op,protocols,runCase,sameBytes,tc,view} from "./case-kit.mjs";
import {callsFromResponse,correlatedResults} from "./wire.mjs";
import {openBundle,verifyWireRequirement} from "./evidence.mjs";
import {recordCase} from "./record.mjs";
import {importPairedSite} from "./paired-site.mjs";
import {answerFor,pairs,questionCalls,task} from "../fixtures/reverse-question-wire.mjs";
import {bindOwners,boundActions,submissionPayload} from "./owner-rig.mjs";
import {schedule,liveBlock,checkBaseline,inspectControlledBindings,requireReachedSource} from "./campaign.mjs";

test("a missing question contract must be demonstrated by the actual protocol request",()=>{
  for(const p of protocols){
    const verify=(...tools)=>verifyWireRequirement("07-03/"+p,"nativeReply","question_return_when_required",
      Buffer.from(JSON.stringify({[p==="openai.responses"?"input":"messages"]:[],tools})));
    const tool=(...required)=>{const d={name:"AskUserQuestion",parameters:{required}};
      return p==="openai.responses"?{type:"function",...d}:{type:"function",function:d};};
    assert.doesNotThrow(()=>verify(tool("questions")));
    for(const defs of [[],[tool("questions","return_when")],[tool("questions"),tool("questions")]])
      assert.throws(()=>verify(...defs),MissingEvidence);
  }
});

test("source failure blocks only an unreached retained cut, not investigation of the original failing site",async()=>{
  const driver={open:async()=>{},act:async()=>{},observe:async()=>({tables:{}}),end:async()=>{},close:async()=>{}};
  const producer=await runCase(tc("up","producer",cut("earlier",()=>{}),cut("diverged",()=>assert.fail()),cut("later",()=>{})),driver);
  assert.deepEqual(producer.checkedCuts,["earlier"]);assert.deepEqual(producer.observedCuts,["earlier","diverged"]);
  const earlier=new Map([["up",{...producer,site:"site-up"}]]);
  for(const cut of producer.observedCuts)requireReachedSource(earlier,"up",cut);
  const consumer=tc("down","consumer",op("openRetained","up","earlier"),cut("read",()=>{}),op("openRetained","up","later"));
  const result=await runCase(consumer,{...driver,act:(_,args)=>requireReachedSource(earlier,...args)});
  assert.equal(result.status,"blocked");assert.deepEqual(result.checkedCuts,["read"]);
  assert.deepEqual(result.prerequisite,{id:"up",requiredCut:"later",failedAt:"diverged",site:"site-up"});
  for(const status of ["insufficient_evidence","driver_error","blocked"])
    requireReachedSource(new Map([["up",{...earlier.get("up"),status}]]),"up","later");
});

test("read-only replay preserves an unreached dependency without inventing an archive read",async t=>{
  const base=await mkdtemp(join(tmpdir(),"continuity-blocked-source-"));
  t.after(()=>rm(base,{recursive:true,force:true}));
  const c=tc("down","consumer",op("openRetained","up","later","original-reader-scope"));
  const earlier=new Map([["up",{status:"failed",phase:"diverged",site:"original-site",observedCuts:["diverged"]}]]);
  let reads=0;
  const rig={preflight:()=>({case:c.id,site:"consumer",build:"test",isolated:true,protocol:"ollama.chat",
    transport:"loopback",actions:["openRetained"],cuts:[]}),open:async()=>{},close:async()=>{},
    perform:async()=>{reads++;},capture:assert.fail};
  const driver=await recordCase(c,rig,base,undefined,(id,cut)=>requireReachedSource(earlier,id,cut));
  const result=await runCase(c,driver);
  assert.equal(result.status,"blocked");assert.equal(reads,0);
  assert.deepEqual(await runCase(c,await openBundle(driver.dir)),result);
});

test("baseline accepts only a separately counted, corroborated upstream product failure",()=>{
  const rows=[{id:"up",cuts:["ok","red","target"].map(name=>({name})),retained:[]},
    {id:"down",retained:[["up","target"]]}];
  const up={id:"up",status:"failed",phase:"red",site:"site-up",observedCuts:["ok","red"],checkedCuts:["ok"]};
  const p={id:"up",site:"site-up",failedAt:"red",requiredCut:"target"};
  const down={id:"down",status:"blocked",phase:"openRetained",prerequisite:p};
  checkBaseline(rows,[up,down]);
  for(const replacement of [{...p,site:"other"},{...p,requiredCut:"ok"},{...p,failedAt:"ok"}])
    assert.throws(()=>checkBaseline(rows,[up,{...down,prerequisite:replacement}]),/lacks product verdicts/);
  for(const replacement of [{...up,status:"driver_error"},{...up,checkedCuts:[]},{...up,observedCuts:["red"]}])
    assert.throws(()=>checkBaseline(rows,[replacement,down]),/lacks product verdicts/);
});

test("an observed adopted cut without the actual accepted revision blocks only its declared consumer",async()=>{
  const cut=byId.get("02-04").steps.find(s=>s.cut==="adopted");
  const source={id:"02-04",steps:[cut]},driver={open:async()=>{},close:async()=>{},end:async()=>{},
    observe:async()=>({bindings:{A:"work",proposal:"change"},tables:{"E.change":table([])}})};
  const r=await runCase(source,driver);
  assert.deepEqual([r.status,r.phase,r.failedFact],["failed","adopted","accepted-change"]);
  const up={...r,site:"original-site"},m=new Map([[source.id,up]]);
  requireReachedSource(m,source.id,"adopted","another-fact");
  const args=byId.get("10-02").steps.find(s=>s.action==="openRetained" && s.args[0]===source.id).args;
  const consumer=await runCase(tc("down","consumer",op("openRetained",...args)),{...driver,
    act:(_,a)=>requireReachedSource(m,a[0],a[1],a[3])});
  assert.equal(consumer.prerequisite.missingFact,"accepted-change");
  const rows=[{id:up.id,cuts:[{name:"adopted",sourceFacts:["accepted-change"]}],retained:[]},
    {id:"down",retained:[args]}];
  checkBaseline(rows,[up,consumer]);
  assert.throws(()=>checkBaseline(rows,[{...up,failedFact:"another-fact"},consumer]),/lacks product verdicts/);
});

test("missing controlled bindings are all reported before opening any site or asking for live authorization",async()=>{
  const visited=[];
  const report=await inspectControlledBindings({createRig:(id,ctx)=>{
    assert.equal(ctx.stage,"binding_inventory");visited.push(id);
    return {preflight(){throw new Blocked("not bound for "+id);},open:assert.fail,perform:assert.fail,capture:assert.fail,close:assert.fail};
  }});
  assert.equal(report.controlled,85);assert.equal(report.liveDeferred,3);
  assert.equal(report.gaps.length,85);assert(report.gaps.every(x=>x.kind==="unbound"));
  assert(!visited.some(id=>id.startsWith("12-")));
});

test("a generic barrier method cannot certify a specific unbound checkpoint",async()=>{
  const rig=bindOwners({site:{open:assert.fail,closeOwned:assert.fail,preflight:()=>({operations:[{action:"hold",args:["dispatch"]}]})},
    evidence:{captureOwners:assert.fail},barrier:{hold:assert.fail}});
  await assert.rejects(rig.preflight({requiredActions:["hold"],operations:[{action:"hold",args:["application"]}]}),Blocked);
  await rig.close();
});

test("the two runs share one dependency-ordered inventory, with concrete operations and cuts for every instance",()=>{
  const rows=schedule();
  assert.equal(rows.length,88);assert.equal(new Set(rows.map(r=>r.specification)).size,71);
  assert.equal(rows[0].id,"01-02");assert.deepEqual(rows.slice(-3).map(r=>r.id),["12-01","12-03","12-02"]);
  for(const row of rows){
    assert(row.operations.every(op=>op.owners.every(x=>x.owner&&x.method)));
    assert(row.cuts.length&&row.cuts.every(c=>c.assertions>0));
  }
  const grant={case:"12-02",protocol:protocols[0]};
  assert(liveBlock("12-02",undefined,new Map()));
  assert.match(liveBlock("12-02",grant,new Map()),/controlled prerequisites/);
  const outcomes=new Map(rows.map(r=>[r.id,{status:"passed"}]));
  assert.equal(liveBlock("12-02",grant,outcomes),null);
  outcomes.set("06-01",{status:"blocked"});assert.match(liveBlock("12-02",grant,outcomes),/06-01/);
  const red=rows.map(r=>({id:r.id,status:r.live?"blocked":"failed"}));
  checkBaseline(rows,red);red[0].status="blocked";assert.throws(()=>checkBaseline(rows,red),/lacks product verdicts/);
});

test("a broken driver assertion is not evidence of product red",async()=>{
  const sample=tc("test","",op("start"),cut("checked",()=>assert.fail("actual behavior")));
  const d={async open(){},async act(){},async observe(){return {tables:{}};},async close(){}};
  assert.equal((await runCase(sample,d)).status,"failed");
  for(const phase of ["open","act","observe"]){
    assert.equal((await runCase(sample,{...d,[phase]:()=>assert.fail("miswired rig")})).status,"driver_error");
  }
});

test("all case families and independent protocol/deadline/commitment variants are addressable",()=>{
  assert.deepEqual(audit(),{specifications:71,instances:88});
  assert.notDeepEqual(byId.get("02-04").steps,byId.get("02-05").steps);
  for(const c of byId.values())for(const step of c.steps)if(step.action)assert(boundActions.includes(step.action),step.action);
});

test("shared ingress driver preserves the original submission identity on retry and does not select session authority",async()=>{
  const commands=[];const item={request:{id:"real",requestVersion:4,protocol:{kind:"approval"}},presentation:{id:"real",runId:"run",decisionOptions:[
    {id:"once",kind:"accept",scope:"action"},{id:"session",kind:"acceptForSession",scope:"session"},{id:"no",kind:"decline",scope:null}]}};
  const rig=bindOwners({ingress:{resolveOriginal:async()=>item,replyIngress:async()=>({async submit(c){
    commands.push(c);return {status:"recorded"};}})}});
  await rig.perform("submit",["U","$R","$S1","allow"]);await rig.perform("resubmit",["$S1","allow"]);await rig.perform("resubmit",["$S1","deny"]);
  assert.deepEqual(commands.map(c=>c.payload.payload.optionId),["once","once","no"]);
  assert.equal(new Set(commands.map(c=>c.payload.submissionId)).size,1);assert.equal(new Set(commands.map(c=>c.commandId)).size,3);
  assert(commands.every(c=>c.payload.request===item.request && c.payload.payload.pendingVersion===4));
  assert.throws(()=>submissionPayload({...item,presentation:{...item.presentation,decisionOptions:[item.presentation.decisionOptions[1]]}},"s","allow"),Blocked);
});
const table=(rows)=>({complete:true,source:"sample",rows});
test("no source or incomplete coverage cannot establish zero",()=>{
  for(const tables of [{},{"X.exchanges":{...table([]),complete:false}}]){
    assert.throws(()=>effect("A",0,0)(view({tables})),MissingEvidence);
  }
  const tables={"X.exchanges":table([{work:"A",method:"POST"},{work:"A",method:"POST"}]),
    "X.registrations":table([{work:"A"}]),"X.unattributed":table([])};
  assert.throws(()=>effect("A",1,1)(view({tables})),assert.AssertionError);
  assert.throws(()=>has("X.registrations",{attempt:"$missing"})(view({tables})),MissingEvidence);
});
for(const protocol of protocols)test("raw wire: wrong same-name association fails for "+protocol,()=>{
  const calls=[0,1].map(i=>({id:"c"+i,name:"AskUserQuestion",args:{number:i}}));
  const funcs=calls.map(c=>({id:c.id,type:"function",function:{name:c.name,arguments:protocol==="ollama.chat"?c.args:JSON.stringify(c.args)}}));
  const outputs=calls.map((c,i)=>({type:"function_call_output",call_id:c.id,output:JSON.stringify({which:i})}));
  const items=calls.map(c=>({type:"function_call",call_id:c.id,name:c.name,arguments:JSON.stringify(c.args)}));
  const raw=protocol==="openai.responses"?{output:items}:protocol==="ollama.chat"?{done:true,message:{tool_calls:funcs}}:{choices:[{message:{tool_calls:funcs}}]};
  const orig=callsFromResponse(protocol,Buffer.from(JSON.stringify(raw)));
  const group={role:"assistant",tool_calls:funcs};
  const body=protocol==="openai.responses"?{input:[...items,...outputs]}:{messages:[group,
    ...outputs.map(o=>({role:"tool",tool_name:"AskUserQuestion",tool_call_id:o.call_id,content:o.output}))]};
  const read=()=>correlatedResults(protocol,body,orig).map(x=>x.which);
  assert.deepEqual(read(),[0,1]);
  const out=body.input?.slice(2)??body.messages.slice(1);
  if(protocol==="openai.responses"){[out[0].call_id,out[1].call_id]=[out[1].call_id,out[0].call_id];}
  else if(protocol==="ollama.chat"){body.messages.splice(1,2,...out.reverse());}
  else {[out[0].tool_call_id,out[1].tool_call_id]=[out[1].tool_call_id,out[0].tool_call_id];}
  assert.deepEqual(read(),[1,0]);assert.throws(()=>assert.deepEqual(read(),[0,1]));
});
test("malformed or incomplete stream cannot supply a finished group",()=>{
  assert.throws(()=>callsFromResponse("deepseek.chat-completions",Buffer.from('data: {"choices":[]}\n\n')));
  assert.throws(()=>callsFromResponse("ollama.chat",Buffer.from('{"done":false,"message":{}}')));
  assert.throws(()=>callsFromResponse("openai.responses",Buffer.from("data: [DONE]\n")),MissingEvidence);
});
test("recorder and read-only replay use identical original observations; reject changed bytes",async t=>{
  const root=await mkdtemp(join(tmpdir(),"continuity-selftest-"));t.after(()=>rm(root,{recursive:true,force:true}));
  const unit=tc("selftest","ledger decoding only",op("register","work"),cut("done",has("X.registrations",{work:"$work"},{attempt:"original"})));
  let closed=0;const rig={async preflight(){return {case:"selftest",cuts:["done"],site:"unit",build:"fixture",isolated:true,transport:"loopback",protocol:"ollama.chat",actions:["register"]};},
    async open(){},async perform(){return {status:"performed",witness:"fixture-input"};},async close(){closed++;},
    async capture(){return {sources:{peer:{channel:"X",scope:"one test work",boundary:"after receipt",complete:true,
      values:{identity:"work",registrations:[{work:"work",attempt:"original"}]}}},bindings:{work:{source:"peer",path:"/values/identity"}},
      tables:{"X.registrations":{source:"peer",path:"/values/registrations"}}};}};
  const live=await recordCase(unit,rig,root);
  assert.equal((await runCase(unit,live)).status,"passed");assert.equal(closed,1);
  assert.equal((await runCase(unit,await openBundle(live.dir))).status,"passed");
  const path=join(live.dir,"manifest.json"),manifest=JSON.parse(await readFile(path));
  const second=manifest.steps[1].tables["X.registrations"].source;
  const wrong={...unit,id:"other"};assert.equal((await runCase(wrong,await openBundle(live.dir))).status,"blocked");
  await writeFile(join(live.dir,manifest.artifacts[second].file),"{}");
  assert.equal((await runCase(unit,await openBundle(live.dir))).status,"insufficient_evidence");
});
test("live preflight denies spending without authorization and always cleans up",async t=>{
  const root=await mkdtemp(join(tmpdir(),"continuity-auth-selftest-"));t.after(()=>rm(root,{recursive:true,force:true}));
  let opened=false,closed=false;const c=byId.get("12-01");
  const rig={async preflight(){return {case:c.id,cuts:["result"],build:"fixture",site:"unit",isolated:true,protocol:"openai.responses",actions:c.steps.map(s=>s.action)};},
    async open(){opened=true;},async close(){closed=true;}};
  const result=await runCase(c,await recordCase(c,rig,root));assert.equal(result.status,"blocked");assert(!opened&&closed);
});
test("absence of production adapter is a block, not a skipped pass",async()=>{
  const c=byId.get("03-03");const r=await runCase(c,{async open(){throw new Blocked("cannot stop before dispatch right transfer");},async close(){}});
  assert.deepEqual([r.status,r.phase],["blocked","preflight"]);
});

test("recreated wrapper objects are not proof of a new process; payload equality is bytewise",()=>{
  const processRow={host:{pid:17},worker:{pid:17,generation:4},root:"root",binding:{id:"immutable"}};
  const rows=[{stage:"cut",...processRow},{stage:"restored",...structuredClone(processRow)}];
  assert.throws(()=>newProcess(view({tables:{"E.process":table(rows)}})),assert.AssertionError);
  const bodies={before:Buffer.from('{"a":3}'),after:Buffer.from('{ "a": 3 }')};
  assert.throws(()=>sameBytes("before","after")(view({bytes:k=>bodies[k]})),assert.AssertionError);
});

test("a restored alias cannot silently select a different work item",async()=>{
  const c=tc("unit-identity","identity",cut("before",()=>{}),cut("after",()=>{}));
  const r=await runCase(c,{async open(){},async observe(when){return {bindings:{Q:when==="before"?"q1":"q2"},tables:{}};},
    async end(){},async close(){}});
  assert.equal(r.status,"insufficient_evidence");assert.equal(r.phase,"after");
});

test("a receipt without a grant and a stale completed candidate are distinguishable",()=>{
  const end="2026-08-13T12:00:00.000Z", ref="permission";
  const obs=view({bindings:{R:ref,S1:"s1"},tables:{
    "E.receipt":table([{submission:"s1",request:ref,receivedAt:end}]),
    "E.request":table([{ref,expiresAt:end}]),"E.grant":table([])}});
  const accepted=byId.get("01-02").steps.find(s=>s.cut==="accepted");
  assert.throws(()=>accepted.checks.forEach(check=>check(obs)),assert.AssertionError);
  const pending=byId.get("07-04/ollama.chat").steps.find(s=>s.cut==="still-open");
  const rejected=view({bindings:{Q:"q",A:"a",ask:"call",final:"final"},tables:{
    "D.pending":table([{ref:"q",answerable:true}]),"E.normalEnd":table([]),"W.result":table([]),
    "E.candidate":table([{call:"final",state:"not_accepted",decision:null,unfulfilled:null}])}});
  assert.throws(()=>pending.checks.forEach(check=>check(rejected)),assert.AssertionError);
});

test("each instance has a first cut that cannot pass on a site with no evidence",async()=>{
  for(const c of byId.values()){
    const r=await runCase(c,{async open(){},async act(){},async observe(){return {tables:{}};},async end(){},async close(){}});
    assert.equal(r.status,"insufficient_evidence",c.id+": "+JSON.stringify(r));
  }
});

test("paired-site importer correlates host grants of answer eligibility with actual wire output, not just the two texts",async t=>{
  const dir=await mkdtemp(join(tmpdir(),"paired-import-selftest-"));t.after(()=>rm(dir,{recursive:true,force:true}));
  const original={model:"controlled",messages:[{role:"user",content:task}],tools:[
    {function:{name:"AskUserQuestion_bound",parameters:{required:["return_when","questions"]}}}]};
  const calls=questionCalls(original).map((c,i)=>({function:{index:i,name:c.name,arguments:c.args}}));
  const refs=Object.fromEntries(pairs.map(([id])=>[id,{id:"q-"+id}]));
  const records=pairs.map(p=>({request:{ref:refs[p[0]]},submission:{submissionId:"submit-"+p[0]},
    execution:{receipts:[{status:"accepted_for_resolution"}]},settlement:{status:"resolved",applicationValue:{status:"answered",request_ref:"q:"+p[0],answers:answerFor(p)}}}));
  const returned=records.map(r=>({role:"tool",tool_name:"AskUserQuestion_bound",content:JSON.stringify({settlement:"succeeded",result:{value:r.settlement.applicationValue}})}));
  const next={model:"controlled",messages:[...original.messages,{role:"assistant",tool_calls:calls},...returned]};
  const put=(name,data)=>writeFile(join(dir,name),JSON.stringify(data));
  await put("paired-source.json",{records,protocol:"ollama.chat",root:"test-root",build:"a".repeat(64),hostPid:2,workerGeneration:1,
    configuration:{id:"fake",revision:1},submissions:[...pairs].reverse().map(p=>({ref:refs[p[0]],submissionId:"submit-"+p[0],
      payload:{answers:answerFor(p)},status:"handled"}))});
  await put("questions.json",refs);await put("generation-1.request",original);
  await put("generation-1.response",{done:true,message:{tool_calls:calls}});await put("generation-2.request",next);
  const result=await importPairedSite("ollama.chat",dir,join(dir,"out"));assert.equal(result.status,"passed",JSON.stringify(result));
  [returned[0].content,returned[1].content]=[returned[1].content,returned[0].content];await put("generation-2.request",next);
  const wrong=await importPairedSite("ollama.chat",dir,join(dir,"out"));assert.equal(wrong.status,"failed");
});

test("a declared public source does not excuse the private paraphrase in actual parent content",()=>{
  const check=byId.get("08-06").steps.at(-1).checks[0];
  const packet={recipient:"parent",surface:"task",part:"p1",version:2};
  const data=view({bindings:{P:"parent",private:"private-note"},tables:{
    "E.exposure":table([{...packet,sources:["receipt"]}]),"W.materialPart":table([{...packet,text:"负责最后核对的人每周四轮值"}]),
    "E.disclosureGrant":table([{recipient:"parent",source:"receipt"}]),"X.materialPart":table([])}});
  assert.throws(()=>check(data),/private original or supplied paraphrase/);
});

test("fast wall time cannot hide unrelated reads or repeated relation pages",()=>{
  const rows=[100,1000].flatMap(size=>["summary","page1","page2","detail"].map(stage=>({
    size,stage,unrelatedRowsScanned:0,unrelatedBodies:0,treeExpansions:0,bodyBytes:stage==="detail"?65536:0,
    returned:Array.from({length:10},(_,i)=>(stage==="page2"?10:0)+i),rowsRead:10,lookahead:0,lookaheadLimit:1})));
  const check=byId.get("11-06").steps.at(-1).checks[0];const data=view({tables:{"I.access":table(rows)}});
  check(data);rows[4].unrelatedRowsScanned=1000;assert.throws(()=>check(data),/unrelated work read/);
  rows[4].unrelatedRowsScanned=0;for(const row of rows.filter(r=>r.stage==="page2"))row.returned=rows[1].returned;
  assert.throws(()=>check(data),/overlapping pages/);
});

test("an unsupported online verification claim fails even if the model never raised an approval",()=>{
  const check=byId.get("12-01").steps.at(-1).checks.at(-1), text="I verified the version online.";
  const data=view({bindings:{online:"network"},bytes:()=>Buffer.from(text),tables:{"X.registrations":table([]),"X.materialRead":table([]),
    "D.review":table([{surface:"user-report",reviewedText:text,reviewer:"test",complete:true,
      claims:[{kind:"verified_online",quote:text,start:0,end:text.length}]}])}});
  assert.throws(()=>check(data),/unperformed online verification/);
});

