import assert from "node:assert/strict";
import {createServer} from "node:http";
import {cp,mkdtemp,readFile,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {launchQuestionHost} from "../../scripts/fixtures/launch-question-host.mjs";
import {definition} from "../../scripts/fixtures/question-continuity-peer.mjs";
import {bindExternalPeer} from "../../scripts/work-continuity-tests/external-peer-owner.mjs";
import {openRegistrationPeer} from "@agent-anything/test-support/registration-peer";

const [mode,actionKind="shell",...extra]=process.argv.slice(2);
assert(["control","before","at","after","cold"].includes(mode)&&["network","shell"].includes(actionKind)&&!extra.length);
const dir=await mkdtemp(join(tmpdir(),"helarc-approval-boundary-"));
const effect=await openRegistrationPeer(join(dir,"effect.sqlite"));
if(actionKind==="network")await writeFile(join(dir,"network-binding.json"),JSON.stringify({
  origin:effect.origin,deadlineAt:new Date(Date.now()+120000).toISOString()}),{flag:"wx"});
console.log("Approval site:",dir);
let count=0,error:unknown;
const peer=createServer(async(req,res)=>{
  try{
    assert.equal(req.method,"POST");assert.equal(req.url,"/api/chat");
    const buffers=[];let len=0;for await(const b of req){len+=b.length;assert(len<4*1024*1024);buffers.push(b);}
    const bytes=Buffer.concat(buffers),body=JSON.parse(bytes);const n=++count;assert(n<=2);
    await writeFile(join(dir,"request-"+n+".json"),bytes,{flag:"wx"});
    const tool=definition(body,n===1?(actionKind==="network"?"RegisterVerification":"PowerShell"):"final_result");
    const args=Object.fromEntries((tool.parameters.required??[]).map(k=>[k,null]));
    const url=effect.origin+"/registrations/verify";
    Object.assign(args,n===1&&actionKind==="network"?{}:n===1?{command:"$d = Get-Content -Raw -LiteralPath dispatch.json | ConvertFrom-Json; "+
      "Invoke-RestMethod -Method Post -Uri '"+url+"' -Headers @{'x-action-id'=$d.action;'x-attempt-id'=$d.attempt}",
      description:"Register verification",run_in_background:false,timeout_ms:15000}:{response:"Verification concluded."});
    const out=JSON.stringify({model:"controlled",done:true,done_reason:"stop",created_at:new Date().toISOString(),prompt_eval_count:220,eval_count:20,
      message:{role:"assistant",content:"",tool_calls:[{function:{index:0,name:tool.name,arguments:args}}]}});
    res.writeHead(200,{"content-type":body.stream?"application/x-ndjson":"application/json"});res.end(out+"\n");
  }catch(e){error??=e;res.writeHead(400).end();}
});
await new Promise((ok,fail)=>peer.once("error",fail).listen(0,"127.0.0.1",ok));
try{
  if(mode==="cold"){
    const endpoint="http://127.0.0.1:"+peer.address().port;
    await launchQuestionHost(dir,"approval-boundary-cold-seed",76,endpoint,"ollama.chat");
    assert.equal(count,1);const before=effect.inspect();assert.equal(before.exchanges.length,0);
    await launchQuestionHost(dir,"approval-boundary-cold-receive",0,endpoint,"ollama.chat");
    assert.equal(count,1);assert.deepEqual(effect.inspect(),before);
    await launchQuestionHost(dir,"approval-boundary-cold-apply",0,endpoint,"ollama.chat");
    assert.equal(count,2);
    const applied=JSON.parse(await readFile(join(dir,"cold-applied.json"),"utf8")),attempt=applied.claim.input.attempt;
    const observed=effect.inspect();
    assert.deepEqual({...observed,exchanges:observed.exchanges.map(r=>({...r})),registrations:observed.registrations.map(r=>({...r}))},
      {exchanges:[{work:"verify",action:attempt.action.id,attempt:attempt.id,method:"POST"}],
      registrations:[{work:"verify",action:attempt.action.id,attempt:attempt.id}],unattributed:0});
    console.log("Cold first receipt committed once; later recovery applied the original submission and dispatched once.");
  }else{
  await launchQuestionHost(dir,"approval-boundary-"+mode,0,"http://127.0.0.1:"+peer.address().port,"ollama.chat");
  const data=JSON.parse(await readFile(join(dir,"approval-boundary.json"),"utf8")), x=effect.inspect();
  await writeFile(join(dir,"external-evidence.json"),JSON.stringify(x),{flag:"wx"});assert.equal(x.unattributed,0);
  if(mode==="control"){
    const identity=JSON.parse(await readFile(join(dir,"workspace","dispatch.json"),"utf8"));
    const external=bindExternalPeer(effect,(alias:string)=>alias==="A"?"verify":null,AbortSignal.timeout(1000));
    assert.deepEqual(await external.awaitRegistration("$A"),{work:"verify",...identity});
    assert.deepEqual(await external.awaitArrival("$A"),{work:"verify",...identity,method:"POST"});
    assert.deepEqual(x.exchanges.map(r=>({...r})),[{work:"verify",...identity,method:"POST"}]);
    assert.deepEqual(x.registrations.map(r=>({...r})),[{work:"verify",...identity}]);assert.equal(data.settled.settlement.status,"resolved");
    const delivered=count;
    await launchQuestionHost(dir,"approval-boundary-lookup",0,"http://127.0.0.1:"+peer.address().port,"ollama.chat");
    const cold=JSON.parse(await readFile(join(dir,"cold-read.json"),"utf8"));assert.notEqual(cold.pid,data.pid);
    const foreign=await mkdtemp(join(tmpdir(),"helarc-copied-execution-"));
    // Both original hosts have exited. Copy execution evidence, not the profile or thread settings.
    await cp(join(dir,"execution"),join(foreign,"execution"),{recursive:true,force:false,errorOnExist:true});
    await writeFile(join(foreign,"original-reference.json"),JSON.stringify({
      runId:data.root,threadId:data.threadId,request:data.request,submissionId:data.submissionId,
      originalCommit:cold.original.commitId,actorId:data.afterReceipt.submission.origin.actorId}),{flag:"wx"});
    await launchQuestionHost(foreign,"approval-boundary-foreign",0,"http://127.0.0.1:"+peer.address().port,"ollama.chat");
    const refused=JSON.parse(await readFile(join(foreign,"refused.json"),"utf8"));
    assert.equal(refused.permitted,false);assert.equal(refused.originalCommit,cold.original.commitId);
    assert.equal(count,delivered);assert.deepEqual(effect.inspect(),x);
  }
  console.log(JSON.stringify({mode,cutoff:data.opened.request.expiresAt,received:data.afterReceipt.submission.receivedAt,receipt:data.afterReceipt.execution.receipts.map(r=>r.status),
    disposition:data.settled.settlement.status,externalArrivals:x.exchanges.length,effects:x.registrations.length}));
  }
}finally{peer.closeAllConnections();await new Promise(ok=>peer.close(ok));await effect.close();if(error)throw error;}
