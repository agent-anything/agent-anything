import assert from "node:assert/strict";
import {isDeepStrictEqual as same} from "node:util";
import {awaitItem,beginWork,controlledOwnerRig,path,source,toolDefinition,restartActions,accepts} from "./owner-site.mjs";
import {callsFromResponse,correlatedResults} from "./wire.mjs";
import {questionCalls} from "../fixtures/reverse-question-wire.mjs";
import {hash,MissingEvidence} from "./case-kit.mjs";

// Both registration and waiting use the original request reference, never the display title.
export const wireRequestKey=r=>r.protocol.owner+":"+r.protocol.kind+":"+r.id+"@"+r.requestVersion;
export async function sendRegistered(s,extra=[]){
  const slot=s.wire.slots[1],def=toolDefinition(slot,"AskUserQuestion");
  if(!def.parameters.required?.includes("return_when"))return {status:"blocked",
    reason:"The case requires a registered return, but the original native request does not require return_when",
    wireRequirement:{kind:"question_return_when_required",data:slot.bytes},witness:{root:s.root,digest:hash(slot.bytes)}};
  const [q]=questionCalls(slot.body);
  s.group=await slot.reply([{...q,args:{...q.args,return_when:"registered"}},...extra]);s.ask=callsFromResponse(s.protocol,s.group)[0];
  return {response:hash(s.group),name:s.ask.name};
}
export async function publishedQuestion(s){
  return (await awaitItem(s,"$Q",i=>i.runId===s.root&&i.request.protocol.kind==="clarification"&&
    i.presentation.questions?.some(q=>q.id==="revision"))).request;
}
export async function questionFacts(s){
  const original=s.requests.get("$Q").request,ref=wireRequestKey(original);
  const tree=await s.host.command("tree",{includeOperationResults:true,includeQuestionEvents:true});
  const m=tree.members.find(v=>v.run===s.root),rows=m.records.filter(r=>same(r.request.ref,original));
  if(rows.length!==1)throw new MissingEvidence("The retained question is not uniquely identifiable");
  const calls=m.calls.filter(c=>c.name===s.ask.name&&same(c.input,s.ask.args));
  if(calls.length!==1)throw new MissingEvidence("The native registration and its local call are not uniquely associated");
  const call=calls[0].modelCallRef.id;
  const returned=m.settlements.filter(c=>c.modelCallRef.id===call);
  const registration=returned.filter(c=>c.settlement==="succeeded"&&c.content?.value?.status==="registered"&&c.content.value.request_ref===ref)
    .map(c=>({request:original,call,item:c}));
  const application=rows.filter(r=>r.application&&r.settlement?.status==="resolved")
    .map(r=>({request:original,ref:r.application,submission:r.submission?.submissionId,result:r.settlement.applicationValue}));
  return {original,ref,tree,m,call,registration,application};
}
export function registrationReturnRig(spec){
  const actions={
    ...restartActions,
    begin:accepts(([k,mode])=>k==="version-verification"&&mode==="registered-question",s=>beginWork(s,"Register a question about the manifest revision. Wait for an answer before making a verification.")),
    hold:accepts(([g])=>g==="registration-return",async s=>{s.holdNextNativeTask=true;return s.host.command("native-task-fence");}),
    nativeReply:accepts(([a,r,mode])=>a==="A"&&r==="ask"&&mode==="registered",sendRegisteredAction),
    awaitPublished:async s=>{
      const request=await publishedQuestion(s);
      const hit=await s.host.until("successor input before its native dispatch",async()=>(await s.host.command("native-task-cut")).reached);
      const original=await s.host.command("original-native-input",{activityId:hit.activityId});
      const [out]=correlatedResults(s.protocol,JSON.parse(Buffer.from(original.wire,"base64")),callsFromResponse(s.protocol,s.group));
      if(out.result?.value?.request_ref!==wireRequestKey(request)||original.dispatch!==null)
        throw new MissingEvidence("Original dispatch barrier did not retain the question's registered return");
      s.returnInput=original;return {request,held:original.activityId};
    },
    release:accepts(([g])=>g==="registration-return",s=>s.host.command("release-native-task")),
    awaitTaskInput:accepts(([who,stage])=>who==="A"&&stage==="registered",async s=>{
      const slot=await s.host.until("first successor on the model wire",()=>s.wire.slots[2]);return {digest:hash(slot.bytes)};
    })
  };
  async function sendRegisteredAction(s){return sendRegistered(s);}
  async function capture(s,cut){
    const q=await questionFacts(s),snap=await s.host.command("snapshot"),results=[];
    for(const slot of s.wire.slots.slice(2).filter(Boolean)){
      const [out]=correlatedResults(s.protocol,slot.body,callsFromResponse(s.protocol,s.group)),v=out.result?.value;
      results.push({call:q.call,request:v?.request_ref===q.ref?q.original:v?.request_ref??null,
        carrier:v?.status==="registered"?"registration":v?.status??null,original:out,input:hash(slot.bytes)});
    }
    return {sources:{execution:source("E",s.root,q.m.commit,{call:q.call,ref:q.original,registration:q.registration,applications:q.application}),
      native:source("W",s.wire.endpoint,cut,{results}),desktop:source("D",s.root,cut,{items:snap.pending.map(p=>({ref:p.request,answerable:p.phase==="pending"}))})},
      bindings:{Q:path("execution","ref"),ask:path("execution","call")},tables:{"E.registration":path("execution","registration"),
        "E.application":path("execution","applications"),"D.pending":path("desktop","items"),"W.result":path("native","results")},
      bytes:{"original-request":{channel:"W",data:s.wire.slots[1].bytes},"original-response":{channel:"W",data:s.group},
        ...(s.wire.slots[2]?{"successor-request":{channel:"W",data:s.wire.slots[2].bytes}}:{})}};
  }
  return controlledOwnerRig(spec,{facilities:[{actions,observations:{"before-return":capture,returned:capture}}]});
}
