const assert=require("node:assert/strict");
const {writeFile}=require("node:fs/promises");
const {join}=require("node:path");
const {randomUUID}=require("node:crypto");
const {setTimeout:delay}=require("node:timers/promises");

function exposeAcknowledgedAttempt(store,directory){
  const writeIntent=store.recordDispatchIntent.bind(store);
  store.recordDispatchIntent=async function(value){
    const receipt=await writeIntent(value),{action,id}=value.request.attempt;
    await writeFile(join(directory,"workspace","dispatch.json"),JSON.stringify({action:action.id,attempt:id}),{flag:"wx"});
    return receipt;
  };
}

exports.run=async function({directory,phase,endpoint,services,store,inspection,clock,load,defaultProviderDraft}){
  const mode=phase.slice("approval-boundary-".length);
  if(mode==="cold-apply"){
    const {readFile}=require("node:fs/promises"),seed=JSON.parse(await readFile(join(directory,"cold-seed.json"),"utf8"));
    const original=JSON.parse(await readFile(join(directory,"cold-received.json"),"utf8"));
    assert.notEqual(original.pid,process.pid);assert.deepEqual(await store.readRunControl(seed.cmd.runId),original.after);
    exposeAcknowledgedAttempt(store,directory);
    const owner=services.controller,entry=(await owner.listRecoverableWork()).find(e=>e.id===seed.cmd.runId);
    assert(entry);const recovered=await owner.recoverWork({id:entry.id,revision:entry.revision,intent:"continue"});
    assert(recovered.ok,JSON.stringify(recovered));const deadline=Date.now()+45000;
    while(!await clock.interpret({runId:seed.cmd.runId,request:seed.cmd.payload.request})){
      assert(owner.getSnapshot().execution!=="idle" && Date.now()<deadline,"Original submission not scheduled");await delay(20);
    }
    while(owner.getSnapshot().execution!=="idle"){assert(Date.now()<deadline);await delay(20);}
    const tree=await store.readRunTree(seed.cmd.runId),row=tree.members[0].head.control.interactions.records[0];
    assert.deepEqual(row.execution.receipts,[original.receipt.result.receipt]);assert.equal(row.settlement.status,"resolved");
    const entries=tree.commit.checkpoint.workArrangements;
    assert.deepEqual(entries.map(e=>e.kind),["entrusted","claim"]);assert.equal(entries[1].result.kind,"eligible");
    await writeFile(join(directory,"cold-applied.json"),JSON.stringify({claim:entries[1],receipt:row.execution.receipts[0],pid:process.pid}),{flag:"wx"});return;
  }
  if(mode==="cold-receive"){
    const seed=JSON.parse(await require("node:fs/promises").readFile(join(directory,"cold-seed.json"),"utf8"));
    assert.notEqual(seed.pid,process.pid);assert((await services.controller.openThread(seed.threadId)).ok);
    const ingress=services.controller.openInteractionReplyIngress(),cmd=seed.cmd;
    const before=await store.readRunControl(cmd.runId);
    clock.advance(seed.submitAt);
    const desktop=await services.controller.submitOriginalInteraction(cmd);
    assert.equal(desktop.status,"accepted_for_resolution",JSON.stringify(desktop));
    const {request,submissionId}=cmd.payload;
    const receipt=await ingress.readOriginal({runId:cmd.runId,request,submissionId});
    assert.equal(receipt.status,"recorded");assert.equal(receipt.result.receipt.receiptId,desktop.receiptId);
    const after=await store.readRunControl(cmd.runId);assert.equal(after.revision,before.revision+1);
    const duplicate=await ingress.submit({...cmd,commandId:randomUUID()});
    assert.equal(duplicate.result.status,"duplicate_identical");assert.deepEqual(duplicate.result.receipt,receipt.result.receipt);
    const conflict=await ingress.submit({...cmd,commandId:randomUUID(),payload:{...cmd.payload,payload:{changed:true}}});
    assert.equal(conflict.result.code,"interaction_submission_conflict");
    assert.deepEqual((await ingress.readOriginal({runId:cmd.runId,request,submissionId})).result.receipt,receipt.result.receipt);
    const row=(await store.readRunCommit(after.commitId)).control.interactions.records.find(r=>r.request.ref.id===request.id);
    assert.equal(row.submission.receivedAt,seed.submitAt);assert.equal(row.applicationStarted,false);assert.equal(row.resolution,null);
    assert.equal(row.settlement,null);assert.equal(row.execution.receipts.length,1);
    assert.deepEqual(await store.readRunControl(cmd.runId),after);assert.equal(services.controller.getSnapshot().execution,"idle");
    const {InspectionQueryService}=await import("@agent-anything/inspection/query"),queries=new InspectionQueryService(join(directory,"inspection"));
    try{
      const {selection}=await require("./inspection-settlement.cjs").settleInspection(inspection.recorder,queries);
      const ref=inspection.recorder.ref("interaction","event",receipt.result.receipt.receiptId,cmd.runId);
      const observed=await queries.query({...selection,kind:"get_subject",subject:ref});
      assert.equal(observed.records.filter(x=>x.payload.name==="interaction.submission.received").length,1);
      await writeFile(join(directory,"cold-received.json"),JSON.stringify({before,after,receipt,selection,ref,pid:process.pid}),{flag:"wx"});
    }finally{await queries.close();}return;
  }
  if(mode==="foreign"){
    const {originalCommit,actorId:originalActor,threadId,...target}=JSON.parse(
      await require("node:fs/promises").readFile(join(directory,"original-reference.json"),"utf8"));
    const {openHelarcLocalReplyIdentity}=await load("run/HelarcLocalReplyIdentity.js");
    const {ElectronSafeStorageCredentialCipher}=await load("provider/ElectronSafeStorageCredentialCipher.js");
    const actorId=await openHelarcLocalReplyIdentity(directory,new ElectronSafeStorageCredentialCipher());
    assert.notEqual(actorId,originalActor);
    const original=await store.readRunControl(target.runId);assert.equal(original.commitId,originalCommit);
    const permitted=await store.permitsOriginalReply({actorId,threadId},target);
    assert.equal(permitted,false);assert.equal(await store.readOriginalReply({actorId,threadId},target),null);
    assert.deepEqual(await store.readRunControl(target.runId),original);
    await writeFile(join(directory,"refused.json"),JSON.stringify({pid:process.pid,originalCommit,permitted}),{flag:"wx"});return;
  }
  if(mode==="lookup"){
    const site=JSON.parse(await require("node:fs/promises").readFile(join(directory,"approval-boundary.json"),"utf8"));
    const {threadId,root:runId,request,submissionId}=site, target={runId,request,submissionId};
    assert((await services.controller.openThread(threadId)).ok);
    const read=services.controller.openInteractionReplyIngress();
    const before=await store.readRunControl(runId), result=await read.readOriginal(target);
    assert.equal(result.status,"recorded");assert.deepEqual(result.result.receipt,site.afterReceipt.execution.receipts[0]);
    assert.equal((await read.readOriginal({...target,submissionId:randomUUID()})).status,"unconfirmed");
    assert.equal(await store.readOriginalReply({actorId:"different-user",threadId},target),null);
    const {openHelarcLocalReplyIdentity}=await load("run/HelarcLocalReplyIdentity.js");
    const {ElectronSafeStorageCredentialCipher}=await load("provider/ElectronSafeStorageCredentialCipher.js");
    const cipher=new ElectronSafeStorageCredentialCipher(),actorId=await openHelarcLocalReplyIdentity(directory,cipher);
    const other=await openHelarcLocalReplyIdentity(join(directory,"another-profile"),cipher);
    assert.notEqual(actorId,other);
    assert(await store.permitsOriginalReply({actorId,threadId},target));
    assert.equal(await store.permitsOriginalReply({actorId:other,threadId},target),false);
    assert.equal(await store.permitsOriginalReply({actorId,threadId:"another-thread"},target),false);
    assert.equal(await store.readOriginalReply({actorId,threadId:"another-thread"},target),null);
    assert.deepEqual(await store.readRunControl(runId),before);assert.equal(services.controller.getSnapshot().execution,"idle");
    await writeFile(join(directory,"cold-read.json"),JSON.stringify({pid:process.pid,receipt:result.result.receipt,original:before}),{flag:"wx"});return;
  }
  assert(["control","before","at","after","cold-seed"].includes(mode));
  const api=services.providerConfigurations,c=services.controller;
  const saved=await api.save({configurationId:"provider-"+randomUUID(),updateId:randomUUID(),expectedRevision:null,
    draft:{...defaultProviderDraft("ollama.chat"),model:"controlled",name:"Receipt boundary",baseUrl:endpoint},credential:{kind:"none"}});
  assert(saved.ok,JSON.stringify(saved)); const {id,revision}=saved.value.configuration;
  assert((await api.activate({id,revision})).ok);
  // Export only the identity of an acknowledged intent to the isolated command workspace.
  // There is no request to the effect peer here: only the dispatched command can create one.
  exposeAcknowledgedAttempt(store,directory);
  const start=await services.startProtocolRun({taskText:"Register this verification once, with human approval.",target:{kind:"new_thread"}},{id,revision});
  assert(start.ok,JSON.stringify(start));
  const end=performance.now()+45_000;
  const wait=async pred=>{
    for(;;){const snapshot=c.getSnapshot(),found=pred(snapshot);if(found)return found;
      assert(!snapshot.error&&snapshot.execution!=="idle"&&performance.now()<end,
        "Host did not reach boundary: "+JSON.stringify({status:snapshot.status,error:snapshot.error}));await delay(10);}
  };
  const item=await wait(s=>s.run?.host.pendingInteractions?.[0]);
  const root=c.getSnapshot().run.host.runTree.rootRunId,request=item.request,target={runId:root,request};
  assert.equal(request.protocol.revision,"2");
  const head=async()=>{const h=await store.readRunControl(root);assert(h);const v=await store.readRunCommit(h.commitId);assert(v);return v;};
  const record=h=>h.control.interactions.records.find(r=>r.request.ref.id===request.id);
  const opened=record(await head());assert(opened);assert.equal(opened.request.receiptTerms.deadline.clockId,clock.facility.id);
  const deadline=Date.parse(opened.request.expiresAt);assert(Number.isFinite(deadline));
  const delta=mode==="at"?0:mode==="after"?1:-1;
  const submitAt=new Date(deadline+delta).toISOString();clock.advance(submitAt);
  const submissionId=randomUUID(),{submissionPayload}=await import("../work-continuity-tests/owner-rig.mjs");
  const threadId=start.threadId;assert(threadId);
  if(mode==="cold-seed"){
    assert.equal(opened.submission,null);assert.equal(opened.origin.work.run.id,root);
    const cmd={version:1,commandId:randomUUID(),kind:"interaction.submit",runId:root,
      payload:{request,submissionId,payload:submissionPayload(item,submissionId,"allow")}};
    await writeFile(join(directory,"cold-seed.json"),JSON.stringify({pid:process.pid,threadId,cmd,submitAt}),{flag:"wx"});
    require("electron").app.exit(76);return;
  }
  const ingress=c.openInteractionReplyIngress();assert(ingress);
  const transport=await ingress.submit({version:1,commandId:randomUUID(),kind:"interaction.submit",runId:root,
    payload:{request,submissionId,payload:submissionPayload(item,submissionId,"allow")}});
  assert.equal(transport.status,"recorded");
  const afterReceipt=record(await head());
  assert.equal(afterReceipt.submission.receivedAt,submitAt);
  assert.equal(afterReceipt.submission.origin.threadId,threadId);
  if(mode==="before"){
    clock.advance(new Date(deadline+1).toISOString());await clock.expire(target);await clock.interpret(target);
  }else{
    await clock.interpret(target);if(mode!=="control")await clock.expire(target);
  }
  await wait(s=>s.execution==="idle");
  const settled=record(await head());assert(settled);
  const flush=await inspection.flushRecording(true);assert.equal(flush.unconfirmed+flush.unpersisted,0);
  await writeFile(join(directory,"approval-boundary.json"),JSON.stringify({mode,root,threadId,request,submissionId,submitAt,
    opened,afterReceipt,settled,transport:transport.status,pid:process.pid,workerGeneration:store.generation,
    inspection:inspection.recorder.ref("runtime","run",root,root)},null,2),{flag:"wx"});
};
