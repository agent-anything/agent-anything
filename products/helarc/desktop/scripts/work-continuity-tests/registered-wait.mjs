import assert from "node:assert/strict";
import {isDeepStrictEqual as same} from "node:util";
import {accepts,source,path,restartActions,toolDefinition} from "./owner-site.mjs";
import {publishedQuestion,questionFacts,wireRequestKey} from "./registered-question-site.mjs";
import {answerEntries,receivedBound} from "./native-answer-observer.mjs";
import {callsFromResponse,correlatedResults} from "./wire.mjs";
import {hash,MissingEvidence} from "./case-kit.mjs";

const only=(args,fn)=>accepts(v=>same(v,args),fn);
const gates=["notification-binding","next-input-binding"];
const atGate=([id])=>gates.includes(id);
const arm=(s,hold)=>s.host.command("arm-input-selection",{hold});
export const registeredWait={
  actions:{
    awaitTaskInput:only(["A","registered"],async s=>{
      const ref=await publishedQuestion(s),slot=await s.host.until("registered response on the peer",()=>s.wire.slots[2]);
      const [r]=correlatedResults(s.protocol,slot.body,callsFromResponse(s.protocol,s.group));
      if(r.settlement!=="succeeded"||r.result?.value?.status!=="registered"||wireRequestKey(ref)!==r.result.value.request_ref)
        throw new MissingEvidence("Original registration did not supply a usable reference");
      s.registeredRef=r.result.value.request_ref;s.registrationSlot=slot;return {ref,request:hash(slot.bytes)};
    }),
    hold:accepts(atGate,arm),
    nativeReply:only(["A","await-registered-ref"],async s=>{
      const slot=s.registrationSlot,def=toolDefinition(slot,"AwaitUserAnswer");
      s.waitResponse=await slot.reply([{id:"wait_revision",name:def.name,args:{request_ref:s.registeredRef}}]);
      [s.waitCall]=callsFromResponse(s.protocol,s.waitResponse);return {response:hash(s.waitResponse),original:s.registeredRef};
    }),
    awaitDurable:only(["wait-settlement"],async s=>s.host.until("original wait settled before the next input selection",async()=>{
      const q=await questionFacts(s);
      const call=q.m.calls.find(c=>c.name===s.waitCall.name&&same(c.input,s.waitCall.args));
      if(!call||!q.m.settlements.some(r=>r.modelCallRef.id===call.modelCallRef.id))return null;
      const fence=await s.host.command("input-selection-cut");
      if(!fence.hit)return null;
      assert.deepEqual(fence.holds.sort(),[...gates].sort());s.waitId=call.modelCallRef.id;
      return {commit:q.m.commit,call:s.waitId,selection:fence.hit};
    })),
    stopAtDurableCut:restartActions.stopAtDurableCut,
    async recoverOriginal(s){
      s.host.launch("work-continuity-resume");for(const hold of gates)await arm(s,hold);
      const receipt=await s.host.command("resume-original",{observeRejection:true});
      s.processes.push({stage:"restored",...receipt});return receipt;
    },
    release:accepts(atGate,(s,hold)=>s.host.command("release-input-selection",{hold})),
    drain:only(["eligible"],async s=>{
      const slot=await s.host.until("legal successor to the original wait",()=>s.wire.slots[3]);
      return {request:hash(slot.bytes),call:s.waitId};
    })
  },
  observations:{"only-wait-carrier":async(s,cut)=>{
    const q=await questionFacts(s),inputs=await s.host.command("original-native-inputs");
    const results=[],notifications=[];
    for(const slot of s.wire.slots.slice(2).filter(Boolean)){
      const b=receivedBound(inputs,slot);notifications.push(...answerEntries(b,q));
      if(slot===s.registrationSlot)continue;
      const [r]=correlatedResults(s.protocol,slot.body,callsFromResponse(s.protocol,s.waitResponse)),v=r.result?.value;
      const a=v?.answers?.find(entry=>entry.question_id==="revision");
      results.push({call:s.waitId,request:v?.request_ref===q.ref?q.original:v?.request_ref,
        carrier:v?.status==="answered"&&r.settlement==="succeeded"?"answer":v?.status??null,
        value:a?.text??a?.selected_labels?.[0]??null,original:r});
    }
    return {sources:{owner:source("E",s.root,q.m.commit,{ref:q.original,registration:q.registration,application:q.application,
      notifications:inputs.flatMap(b=>answerEntries(b,q)),wait:s.waitId}),native:source("W",s.wire.origin,cut,{results,notifications})},
      bindings:{Q:path("owner","ref"),wait:path("owner","wait")},tables:{"E.registration":path("owner","registration"),
        "E.application":path("owner","application"),"E.notification":path("owner","notifications"),"W.result":path("native","results")},
      bytes:{"wait-response":{channel:"W",data:s.waitResponse},"after-wait":{channel:"W",data:s.wire.slots[3].bytes}}};
  }}
};
