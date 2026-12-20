const assert=require("node:assert/strict");
const {writeFile}=require("node:fs/promises");
const {join}=require("node:path");
const {randomUUID}=require("node:crypto");
const {setTimeout:delay}=require("node:timers/promises");

exports.run=async function({directory,protocol,endpoint,services,store,inspection,defaultProviderDraft,delegated}){
  const {pairs,task,answerFor}=await import("./reverse-question-wire.mjs");
  const api=services.providerConfigurations,c=services.controller,base=defaultProviderDraft(protocol);
  const draft={...base,name:"Controlled paired questions",model:"controlled",baseUrl:endpoint,native:protocol==="openai.responses"
    ?{...base.native,stream:false,background:false,continuity:"replay",store:false}:base.native};
  const setup=await api.save({configurationId:"provider-"+randomUUID(),updateId:randomUUID(),expectedRevision:null,draft,
    credential:protocol==="ollama.chat"?{kind:"none"}:{kind:"set",storage:"safe-storage",secret:"synthetic"}});
  assert(setup.ok,JSON.stringify(setup));const {id,revision}=setup.value.configuration;
  assert((await api.activate({id,revision})).ok);
  const childCase=delegated?await import("./delegated-question-wire.mjs"):null;
  const start=await services.startProtocolRun({taskText:childCase?.task??task,target:{kind:"new_thread"}},{id,revision});
  assert(start.ok,JSON.stringify(start));
  const deadline=Date.now()+60_000;
  if(delegated){
    let item,root;
    for(;;){
      const s=c.getSnapshot();item=s.run?.host.pendingInteractions[0];
      if(item){root=s.run.host.runTree.rootRunId;break;}
      assert(!s.error&&s.execution!=="idle"&&Date.now()<deadline,"Child question not published: "+JSON.stringify(s.error));await delay(20);
    }
    assert(item.runId && root!==item.runId);
    const submissionId=randomUUID(),ingress=c.openInteractionReplyIngress();
    const desktop=await c.submitOriginalInteraction({kind:"interaction.submit",version:1,commandId:randomUUID(),runId:item.runId,
      payload:{request:item.request,submissionId,payload:{answers:childCase.answers}}});
    assert.equal(desktop.status,"accepted_for_resolution",JSON.stringify(desktop));
    const reply=await ingress.readOriginal({runId:item.runId,request:item.request,submissionId});
    assert.equal(reply.result?.receipt.receiptId,desktop.receiptId);
    while(c.getSnapshot().execution!=="idle"){assert(Date.now()<deadline,"Delegated work did not settle");await delay(20);}
    const tree=await store.readRunTree(root);assert.equal(tree.members.length,2);
    const parent=tree.members.find(m=>m.head.state.run.id===root),child=tree.members.find(m=>m.head.state.run.id===item.runId);
    assert.equal(child.admission.lineage.parent.id,root);assert.equal(parent.head.control.interactions.records.length,0);
    const records=child.head.control.interactions.records;assert.equal(records.length,1);
    assert.equal(records[0].submission.origin.ownerRunId,item.runId);assert.deepEqual(records[0].execution.receipts,[reply.result.receipt]);
    assert.deepEqual(records[0].settlement.applicationValue.answers,childCase.answers);
    assert.equal(parent.head.state.finalOutput.summary,childCase.report);
    const transfers=parent.head.control.descendantTransfers.filter(t=>t.childRunId===item.runId && t.status==="settled");
    assert.equal(transfers.length,1);
    const {InspectionQueryService}=await import("@agent-anything/inspection/query"),queries=new InspectionQueryService(join(directory,"inspection"));
    try{
      const {selection}=await require("./inspection-settlement.cjs").settleInspection(inspection.recorder,queries);
      const sources=[];
      for(const run of [root,item.runId]){
        const ref=inspection.recorder.ref("runtime","run",run,run);
        const read=await queries.query({...selection,kind:"get_subject",subject:ref});assert(read.records.length>0,"Missing original Inspector Run");
        sources.push({ref,records:read.records.length});
      }
      const projected=transfers[0].result.ref;
      const ref=inspection.recorder.ref("agent-runtime","contribution",projected.id,root,projected.revision);
      const observed=await queries.query({...selection,kind:"get_subject",subject:ref});
      const projectedRows=observed.records.filter(r=>r.payload.operation==="delegation_result_projection");
      assert.equal(projectedRows.length,1);
      const row=projectedRows[0];
      assert.equal(row.payload.producerId,item.runId);assert.equal(row.payload.consumerId,root);
      assert(row.links.some(l=>l.kind==="transforms" && l.from.id===item.runId && l.to.id===projected.id));
      assert(row.links.some(l=>l.kind==="produces" && l.from.id===transfers[0].action.ref.id && l.to.id===projected.id));
      sources.push({ref,records:projectedRows.length});
      await writeFile(join(directory,"delegated-source.json"),JSON.stringify({root,child:item.runId,protocol,request:item.request,
        receipt:reply.result.receipt,sources,selection,workerGeneration:store.generation,pid:process.pid}),{flag:"wx"});
    }finally{await queries.close();}
    return;
  }
  let pending,root;
  for(;;){
    const s=c.getSnapshot();pending=s.run?.host.pendingInteractions??[];
    if(pending.length===2){root=s.run.host.runTree.rootRunId;break;}
    assert(pending.length<2&&!s.error&&s.execution!=="idle"&&Date.now()<deadline,
      "Did not observe two separately answerable questions: "+JSON.stringify(s.error));await delay(20);
  }
  const refs={};
  for(const p of pending){
    const q=p.presentation.questions;
    assert.equal(p.request.protocol.kind,"clarification");assert.equal(q?.length,1);
    assert(pairs.some(([id])=>id===q[0].id));refs[q[0].id]=p.request;
  }
  assert.equal(new Set(Object.values(refs).map(r=>r.id)).size,2);
  await writeFile(join(directory,"questions.json"),JSON.stringify(refs),{flag:"wx"});
  const submissions=[];
  for(const pair of [...pairs].reverse()){
    const id="submit-"+pair[0], ref=refs[pair[0]];
    const receipt=await c.dispatchHostCommand({version:1,commandId:id,runId:root,kind:"interaction.submit",
      payload:{request:ref,submissionId:id,payload:{answers:answerFor(pair)}}},"interaction.submit");
    assert.equal(receipt.status,"handled");
    submissions.push({ref,submissionId:id,payload:{answers:answerFor(pair)},status:receipt.status});
  }
  while(c.getSnapshot().execution!=="idle"){assert(Date.now()<deadline,"Paired work did not settle");await delay(20);}
  assert(!c.getSnapshot().error,JSON.stringify(c.getSnapshot().error));
  const tree=await store.readRunTree(root);assert.equal(tree.members.length,1);
  const {control,state}=tree.members[0].head;
  assert.equal(control.interactions.records.length,2);
  const resultReferences={};
  for(const pair of pairs){
    const row=control.interactions.records.find(r=>r.request.ref.id===refs[pair[0]].id);
    assert.deepEqual(row?.request.ref,refs[pair[0]]);assert.equal(row.settlement.status,"resolved");
    assert.equal(row.submission.submissionId,"submit-"+pair[0]);assert.deepEqual(row.settlement.applicationValue.answers,answerFor(pair));
    resultReferences[pair[0]]=row.settlement.applicationValue.request_ref;
  }
  assert.equal(state.finalOutput?.summary,"Revision 3; colour blue.");
  const flush=await inspection.flushRecording(true);assert.equal(flush.unconfirmed+flush.unpersisted,0);
  const {createHash}=require("node:crypto"),{readFile}=require("node:fs/promises");
  const build=createHash("sha256").update(await readFile(join(__dirname,"../../dist/main/HelarcApplicationServices.js"))).digest("hex");
  await writeFile(join(directory,"paired-source.json"),JSON.stringify({root,protocol,build,
    workerGeneration:store.generation,hostPid:process.pid,configuration:{id,revision},submissions,
    records:control.interactions.records},null,2),{flag:"wx"});
  await writeFile(join(directory,"result.json"),JSON.stringify({root,protocol,refs,resultReferences,flush,
    recording:inspection.recorder.ref("runtime","run",root,root)}),{flag:"wx"});
};
