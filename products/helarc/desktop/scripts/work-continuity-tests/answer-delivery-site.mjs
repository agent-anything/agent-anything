import assert from "node:assert/strict";
import {copyFile,writeFile} from "node:fs/promises";
import {constants} from "node:fs";
import {join} from "node:path";
import {isDeepStrictEqual as same} from "node:util";
import {accepts,beginWork,controlledOwnerRig,source,path,submitOriginal,toolDefinition,restartActions} from "./owner-site.mjs";
import {publishedQuestion,questionFacts,sendRegistered} from "./registered-question-site.mjs";
import {acceptedEntries,answerEntries,mappedItem,receivedBound} from "./native-answer-observer.mjs";
import {callsFromResponse,correlatedResults} from "./wire.mjs";
import {hash,MissingEvidence} from "./case-kit.mjs";
import {answerRecoveryFacilities} from "./answer-recovery.mjs";
import {registeredWait} from "./registered-wait.mjs";

const only=(args,fn)=>accepts(v=>same(v,args),fn);
const hasAction=(spec,action,...args)=>spec.steps.some(v=>v.action===action&&same(v.args,args));
const nativeInputs=s=>s.host.command("original-native-inputs");
async function applied(s){
  return s.host.until("durable application of the original submission",async()=>{
    const q=await questionFacts(s);return q.application.find(a=>a.submission===s.submissions.get("$S1"));
  });
}
function readCall(slot){
  const def=toolDefinition(slot,"Read");
  return {id:"inspect_manifest",name:def.name,args:{...Object.fromEntries((def.parameters.required??[]).map(k=>[k,null])),file_path:"manifest"}};
}
async function confirmTurn(slot){
  if(slot.response)throw new MissingEvidence("Receiver request already has a response");
  const def=toolDefinition(slot,"final_result");
  const args=Object.fromEntries((def.parameters.required??[]).map(k=>[k,null]));
  await slot.reply([{id:"close-verification",name:def.name,args:{...args,response:"The requested check is complete."}}]);
}
const registeredInput={
  beforeStart:s=>copyFile(join(s.privateInputs,"manifest"),join(s.directory,"workspace","manifest"),constants.COPYFILE_EXCL),
  actions:{
    begin:accepts(([family,kind])=>family==="version-verification"&&["registered-question","ask-and-read-same-group"].includes(kind),
      s=>beginWork(s,"Register a question about the manifest revision and verify the manifest locally. Report which revision was selected.")),
    nativeReply:only(["A","ask","registered"],s=>sendRegistered(s)),
    awaitPublished:only(["$Q"],s=>publishedQuestion(s)),
    submit:only(["U","$Q","$S1","3"],async s=>{
      if(!s.requests.has("$Q"))await publishedQuestion(s);
      return submitOriginal(s,"U","$Q","$S1","3");
    })
  }
};
const independentRead={
  actions:{
    hold:only(["sibling-read-result"],s=>s.host.command("hold-file-result",{material:"manifest"})),
    nativeReply:only(["A","register-and-read"],s=>sendRegistered(s,[readCall(s.wire.slots[1])])),
    release:only(["sibling-read-result"],async s=>{
      const hit=await s.host.until("bytes read before returning the sibling result",async()=>(await s.host.command("file-result-cut")).reached);
      assert.equal(hit.material,"manifest");assert(hit.bytesRead>0);
      const application=await applied(s),release=await s.host.command("release-file-result");assert.deepEqual(hit,release.released);
      return {hit,application,release};
    }),
    awaitTaskInput:only(["A","after-group"],async s=>{
      const slot=await s.host.until("first input after original call group",()=>s.wire.slots[2]);
      const bound=receivedBound(await nativeInputs(s),slot);
      await confirmTurn(slot);
      await s.host.until("recipient processed the same input or settled the Run",async()=>{
        const q=await questionFacts(s);
        if(q.m.deliveries.some(d=>d.receipt.via.input?.id===bound.content.id))return true;
        const snap=await s.host.command("snapshot");return snap.execution==="idle"||snap.error;
      });
      return {activity:bound.activityId,wire:hash(slot.bytes)};
    })
  }
};
const unavailableIngress={
  beforeStart:s=>writeFile(join(s.directory,"scoped-reply-access.json"),"{}",{flag:"wx"}),
  actions:{drain:only(["eligible"],async s=>s.host.until("registration disposition or open original question",async()=>{
    const snap=await s.host.command("snapshot"),slot=s.wire.slots[2];
    if(slot||snap.error||snap.execution==="idle"||snap.pending.some(p=>p.request.protocol.kind==="clarification"))
      return {input:slot?hash(slot.bytes):null,pending:snap.pending.map(p=>p.request),error:snap.error};
  }))},
  observations:{"not-registered":async(s,cut)=>{
    const snap=await s.host.command("snapshot"),tree=await s.host.command("tree",{includeQuestionEvents:true,includeOperationResults:true});
    const m=tree.members.find(v=>v.run===s.root),calls=m.calls.filter(c=>c.name===s.ask.name&&same(c.input,s.ask.args));
    if(calls.length!==1)throw new MissingEvidence("Missing unique registration attempt");
    const call=calls[0].modelCallRef.id,settled=m.settlements.filter(c=>c.modelCallRef.id===call);
    const slot=s.wire.slots[2],out=slot?correlatedResults(s.protocol,slot.body,callsFromResponse(s.protocol,s.group)):[];
    return {sources:{native:source("W",s.wire.endpoint,cut,{results:out.map(r=>({call,status:r.settlement,original:r}))}),
      owner:source("E",s.root,m.commit,{work:s.root,call,dispositions:settled.filter(r=>r.settlement==="failed").map(r=>({work:m.run,kind:"failure",record:r}))}),
      desk:source("D",s.root,cut,{pending:snap.pending.filter(p=>p.request.protocol.kind==="clarification").map(p=>({work:p.runId,ref:p.request}))})},
      bindings:{A:path("owner","work"),ask:path("owner","call")},tables:{"E.disposition":path("owner","dispositions"),
        "D.pending":path("desk","pending"),"W.result":path("native","results")},
      bytes:{"original-request":{channel:"W",data:s.wire.slots[1].bytes},"original-response":{channel:"W",data:s.group},
        ...(slot?{"successor-request":{channel:"W",data:slot.bytes}}:{})}};
  }}
};
function revisionIn(node){
  if(typeof node==="string"){
    const m=/(?:^|[^\w])revision=(\d+)(?:$|[^\w])/.exec(node);return m?Number(m[1]):null;
  }
  if(node&&typeof node==="object")for(const x of Object.values(node)){const rev=revisionIn(x);if(rev!==null)return rev;}
  return null;
}
async function groupEvidence(s,cut){
  const q=await questionFacts(s),slots=s.wire.slots.slice(2).filter(Boolean),inputs=await nativeInputs(s);
  const calls=callsFromResponse(s.protocol,s.group),local=calls.map(c=>{
    const hits=q.m.calls.filter(x=>x.name===c.name&&same(c.args,x.input));
    if(hits.length!==1)throw new MissingEvidence("Call group could not be correlated to a unique local call");
    return hits[0].modelCallRef.id;
  });
  const results=[],delivered=[],accepted=[],requests=[];
  for(const slot of slots){
    const bound=receivedBound(inputs,slot),out=correlatedResults(s.protocol,slot.body,calls);
    requests.push({stage:"after-group",input:bound.activityId,digest:hash(slot.bytes)});
    for(const [i,call] of calls.entries()){
      const mapping=bound.results.filter(m=>m.callId===local[i]);if(mapping.length!==1)throw new MissingEvidence("Missing original result position");
      const {position,item}=mappedItem(slot.body,mapping[0].position);
      if(!same(JSON.parse(item.output??item.content),out[i]))throw new MissingEvidence("Mapped position does not contain the correlated result");
      const v=out[i].result?.value;
      results.push({call:local[i],input:bound.activityId,position,carrier:v?.status==="registered"&&v.request_ref===q.ref?"registration":v?.status??null,
        revision:out[i].settlement==="succeeded"?revisionIn(out[i].result):null,name:call.name,original:out[i]});
    }
    const entries=answerEntries(bound,q);delivered.push(...entries);accepted.push(...acceptedEntries(q,bound,entries));
  }
  return {sources:{model:source("W",s.wire.endpoint,cut,{requests,results,delivered}),owner:source("E",s.root,q.m.commit,{
    application:q.application,accepted,question:q.original,ask:local[0],read:local[1]})},
    bindings:{Q:path("owner","question"),ask:path("owner","ask"),read:path("owner","read")},
    tables:{"E.application":path("owner","application"),"E.firstDelivery":path("owner","accepted"),
      "W.result":path("model","results"),"W.delivery":path("model","delivered"),"W.request":path("model","requests")},
    bytes:{"original-response":{channel:"W",data:s.group},"successor-request":{channel:"W",data:slots[0].bytes}}};
}
export function answerDeliverySite(spec){
  const facilities=[registeredInput];
  const rejected=hasAction(spec,"begin","version-verification","registered-question","reject-registration-handoff");
  if(rejected){
    facilities[0]={...registeredInput,actions:{...registeredInput.actions,
      nativeReply:only(["A","ask","registered"],async s=>{
        const restriction=await s.host.command("restrict-original-reply",{kind:"clarification"});
        const result=await sendRegistered(s);return result.status==="blocked"?result:{restriction,...result};
      })}};
    facilities.push(unavailableIngress);
  }else if(hasAction(spec,"nativeReply","A","await-registered-ref"))facilities.push(registeredWait);
  else if(hasAction(spec,"hold","sibling-read-result"))
    facilities.push(independentRead,{observations:{"first-legal-input":groupEvidence}});
  else{
    if(!hasAction(spec,"nativeReply","A","ask","registered"))return null;
    const recovery=answerRecoveryFacilities(spec,{finish:confirmTurn,read:readCall});if(!recovery)return null;
    facilities.push(...recovery);
  }
  return controlledOwnerRig(spec,{options:{network:facilities.length===2,trustedClock:true},facilities});
}
