const assert = require("node:assert/strict");
const {readFile,writeFile} = require("node:fs/promises");
const {join} = require("node:path");
const {randomUUID} = require("node:crypto");
const {setTimeout: delay} = require("node:timers/promises");

async function waitForQuestion(controller) {
  const end = Date.now()+60_000;
  for (;;) {
    const s = controller.getSnapshot(), pending = s.run?.host.pendingInteractions ?? [];
    assert(pending.length <= 1);
    if (pending.length) {
      assert.equal(pending[0].request.protocol.kind,"clarification");
      return {root:s.run.host.runTree.rootRunId,ref:pending[0].request};
    }
    assert(!s.error && Date.now()<end,"Did not observe original question: "+JSON.stringify(s.error));
    await delay(20);
  }
}

async function waitForIdle(c) {
  const end=Date.now()+60_000;
  while(c.getSnapshot().execution!=="idle"){assert(Date.now()<end,"Task did not settle");await delay(20);}
  assert(!c.getSnapshot().error,JSON.stringify(c.getSnapshot().error));
}
async function flushEvidence(inspection) {
  const flush=await inspection.flushRecording(true), coverage=inspection.recorder.health().coverage.recording;
  assert.equal(flush.native,"settled");
  assert.equal(flush.unconfirmed+flush.unpersisted+coverage.ingress.rejected+coverage.ingress.dropped+coverage.native.rejected,0);
  return flush;
}
exports.run = async function({directory,phase,endpoint,services,store,inspection,app,defaultProviderDraft}) {
  const {assignment,probe,answers,questions} = await import("./question-continuity-peer.mjs");
  const api=services.providerConfigurations, c=services.controller, cutPath=join(directory,"question-cut.json");
  if (phase!=="question-restore") {
    const draft={...defaultProviderDraft("ollama.chat"),name:"Local question fixture",baseUrl:endpoint,model:"controlled"};
    const saved=await api.save({configurationId:"provider-"+randomUUID(),updateId:randomUUID(),expectedRevision:null,draft,credential:{kind:"none"}});
    assert(saved.ok,JSON.stringify(saved));
    const {id,revision}=saved.value.configuration;
    assert((await api.activate({id,revision})).ok);
    const start=await services.startProtocolRun({taskText:phase==="question-probe"?probe:assignment,target:{kind:"new_thread"}},{id,revision});
    assert(start.ok,JSON.stringify(start));
    if (phase==="question-probe") {await waitForIdle(c);return;}
    const {root,ref}=await waitForQuestion(c);
    const deadline=Date.now()+30_000;
    let row;
    do {
      const tree=await store.readRunTree(root);
      row=tree?.members.find(m=>m.head.state.run.id===root)?.head.control.interactions.records.find(r=>r.request.ref.id===ref.id);
      if (!row) { assert(Date.now()<deadline,"Visible question was not durably opened"); await delay(20); }
    } while (!row);
    assert.deepEqual(row.request.ref,ref);assert.deepEqual(row.request.subject,{questions});
    assert.equal(row.submission,null);assert.equal(row.settlement,null);assert.equal(row.request.expiresAt,null);
    const flush=await flushEvidence(inspection);
    const head=await store.readRunControl(root);assert(head&&!head.terminal&&head.commitId);
    const {InspectionQueryService}=await import("@agent-anything/inspection/query");
    const queries=new InspectionQueryService(join(directory,"inspection"));let selection;
    try{
      ({selection}=await queries.query({kind:"get_snapshot",sourceId:inspection.recorder.source.sourceId,
        datasetId:inspection.recorder.manifest.datasetId}));
      assert(Number.isSafeInteger(selection.watermark)&&selection.watermark>0);
    }finally{await queries.close();}
    const admission=await store.readProductRun(root);
    assert.equal(admission.rootRunId,root);
    const principal=admission.executionBindings?.humanReplyPrincipal;
    assert.equal(typeof principal,"string","Use a real answer-only producer with an originally bound local reply identity");
    assert(principal.length>0);
    assert(await store.permitsOriginalReply({actorId:principal,threadId:admission.sessionId},{runId:root,request:ref}),
      "The original local profile is not entitled to answer the retained item");
    await writeFile(cutPath,JSON.stringify({root,ref,action:row.request.parentRunAction,binding:admission.model,durableHead:head.commitId,selection,
      replyOwner:{actorId:principal,threadId:admission.sessionId},
      recording:inspection.recorder.ref("runtime","run",root,root),pid:process.pid,generation:store.generation,
      electron:process.versions.electron,endpoint,flush},null,2),{flag:"wx"});
    // Do not cancel or settle the unanswered Run when retaining its checkpoint.
    app.exit(73);return new Promise(()=>{});
  }
  const cut=JSON.parse(await readFile(cutPath,"utf8"));
  assert.equal(endpoint,cut.endpoint);assert.notEqual(process.pid,cut.pid);assert(store.generation>cut.generation);
  const retained=(await c.listRecoverableWork()).find(w=>w.id===cut.root);
  assert(retained,"Original Run is not recoverable");
  const resumed=await c.recoverWork({id:retained.id,revision:retained.revision,intent:"continue"});
  assert(resumed.ok,JSON.stringify(resumed));
  const {root,ref}=await waitForQuestion(c);assert.equal(root,cut.root);assert.deepEqual(ref,cut.ref);
  const id="answer-original-version";
  const receipt=await c.dispatchHostCommand({version:1,kind:"interaction.submit",commandId:id,runId:root,
    payload:{request:ref,submissionId:id,payload:{answers}}},"interaction.submit");
  assert.equal(receipt.status,"handled");
  // Do not use a generic wait helper that automatically approves new requests.
  await waitForIdle(c);
  const entries=await store.listProductRuns();
  assert.equal(entries.length,1);assert(entries[0].delivered);assert.deepEqual(entries[0].admission.model,cut.binding);
  const tree=await store.readRunTree(root);assert.equal(tree.members.length,1);
  const {control,state}=tree.members[0].head;
  assert.equal(state.finalOutput.summary,"The selected revision is 3.");
  assert.equal(control.interactions.records.length,1);
  const [row]=control.interactions.records;
  assert.deepEqual(row.request.ref,ref);assert.deepEqual(row.request.parentRunAction,cut.action);
  assert.equal(row.settlement.status,"resolved");assert.equal(row.submission.submissionId,id);
  assert.equal(row.execution.receipts.filter(v=>v.status==="accepted_for_resolution").length,1);
  const calls=state.items.filter(i=>i.payload.kind==="model_call_settlement").map(i=>i.payload.result);
  assert.deepEqual(calls.map(r=>r.name.replace(/_[0-9a-f]{12}$/,"")),["AskUserQuestion","final_result"]);
  assert(!state.items.some(i=>i.payload.kind==="observation" && i.payload.observation.payload.kind==="operation"),
    "Unexpected business operation alongside the historical question");
  const flush=await flushEvidence(inspection);
  await writeFile(join(directory,"restored-question.json"),JSON.stringify({root,ref,generation:store.generation,pid:process.pid,
    answerReceipt:row.execution.receipts,action:cut.action,recording:cut.recording,flush},null,2),{flag:"wx"});
};
