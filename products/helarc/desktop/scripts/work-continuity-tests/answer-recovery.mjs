import assert from "node:assert/strict";
import {isDeepStrictEqual as same} from "node:util";
import {accepts,source,path,restartActions} from "./owner-site.mjs";
import {questionFacts} from "./registered-question-site.mjs";
import {answerEntries,acceptedEntries,receivedBound} from "./native-answer-observer.mjs";
import {hash,MissingEvidence} from "./case-kit.mjs";

const only=(args,fn)=>accepts(x=>same(x,args),fn);
const modes=[
  {point:"before_dispatch",hold:"send-right",ready:"input-binding",cuts:["unsent","exact-replay"]},
  {point:"peer_arrival",hold:"no-retrieval",ready:"$input",cuts:["in-flight","limit-not-resend"]},
  {point:"after_purpose_acceptance",hold:"acceptance-ack",ready:"input-acceptance",cuts:["accepted","receipt-only"]}
];
const externalProof=(s,cut)=>{
  const p=s.effect.inspect();
  return {sources:{peer:source("X",s.effect.origin,cut,{exchanges:p.exchanges,registrations:p.registrations,
    unattributed:[...p.exchanges.filter(x=>x.work!=="verify"),...Array.from({length:p.unattributed},(_,i)=>({i}))]})},
    tables:{"X.exchanges":path("peer","exchanges"),"X.registrations":path("peer","registrations"),"X.unattributed":path("peer","unattributed")}};
};
function originalLimitation(item,q){
  const receipt=item.limitation;
  if(receipt?.limitation.activityId!==item.activityId)return [];
  const terminal=q.m.settlementCause;
  const own=terminal?.failure?.failure??terminal?.failure;
  if(own?.code!=="model_response_unavailable"||own.metadata?.activityId!==item.activityId||
    !same(own.metadata?.basis,receipt.limitation.basis))return [];
  return [{binding:item.activityId,kind:"limit_delivered",original:own,receipt}];
}
export function answerRecoveryFacilities(spec,{finish,read}){
  const mode=modes.find(m=>spec.steps.some(st=>(st.action==="hold"||st.action==="holdNativeResponse")&&st.args[0]===m.hold));
  if(!mode)return null;
  const input=(s,id,extra=false)=>s.host.command("original-native-input",{activityId:id,includeDisposition:extra});
  const gate=s=>s.host.command("native-task-fence",{point:mode.point,withDelivery:true});
  const hold=async s=>mode.point==="peer_arrival"?{origin:s.wire.origin,retrieval:"unsupported",protocol:s.protocol}:gate(s);
  async function ready(s){
    const result=await s.host.until("original answer-bearing "+mode.point,async()=>{
      const q=await questionFacts(s),boundInputs=await s.host.command("original-native-inputs");
      for(const slot of s.wire.slots.slice(2).filter(Boolean)){
        const bound=receivedBound(boundInputs,slot);
        const entries=answerEntries(bound,q);
        if(!entries.length){
          // Registration can reach the model before the human answers. Continue the
          // already requested local check once, never synthesize an answer notification.
          if(!slot.response&&!s.followupRead){s.followupRead={ordinal:s.wire.slots.indexOf(slot),digest:hash(slot.bytes)};
            await slot.reply([read(slot)]);}
          continue;
        }
        if(mode.point==="peer_arrival")return {item:await input(s,bound.activityId),wire:hash(slot.bytes),entry:entries[0]};
        if(mode.point==="after_purpose_acceptance"&&!slot.response)await finish(slot);
      }
      if(mode.point==="peer_arrival")return null;
      const reached=(await s.host.command("native-task-cut")).reached;
      if(!reached)return null;
      assert.equal(reached.run,s.root);
      const item=await input(s,reached.activityId,true),entries=answerEntries(item,q);
      if(entries.length!==1)throw new MissingEvidence("Frozen activity does not address exactly the submitted original question");
      return {item,reached,entry:entries[0]};
    });
    s.answerCut=result;return {activity:result.item.activityId,content:result.item.content,position:result.entry.position,
      dispatch:result.item.dispatch,receiver:result.item.accepted??null,origin:result.wire??result.reached};
  }
  async function reopen(s){
    // The old process and its gates are dead. An accepted purpose is never held
    // a second time. Only a still-unsent dispatch can be fenced again.
    s.host.launch("work-continuity-resume");
    if(mode.point==="before_dispatch")await gate(s);
    const receipt=await s.host.command("resume-original",{observeRejection:true});
    s.processes.push({stage:"restored",...receipt});return receipt;
  }
  async function release(s){
    if(mode.point==="before_dispatch")return s.host.command("release-native-task");
    const before=s.answerCut.item,now=await input(s,before.activityId,true);
    assert.deepEqual(now.accepted,before.accepted);assert.deepEqual(now.receipt,before.receipt);
    return {restoredFrom:s.processes.at(-1).restoredFrom,acceptance:now.accepted};
  }
  async function settle(s){
    return s.host.until("restored owner disposition",async()=>{
      const snapshot=await s.host.command("snapshot");
      if(snapshot.execution==="idle"||snapshot.error)return {execution:snapshot.execution,error:snapshot.error};
      if(mode.point==="before_dispatch"){
        const bytes=Buffer.from(s.answerCut.item.wire,"base64");
        const slot=s.wire.slots.find(x=>x&&!x.response&&x.bytes.equals(bytes));
        if(slot)await finish(slot);
      }
      if(mode.point==="after_purpose_acceptance"){
        const q=await questionFacts(s),item=s.answerCut.item;
        if(q.m.deliveries.some(d=>d.receipt.via.input?.id===item.content.id))return {commit:q.m.commit,activity:item.activityId};
      }
      return null;
    });
  }
  async function capture(s,cut){
    const q=await questionFacts(s),item=await input(s,s.answerCut.item.activityId,true);
    const bindings=await s.host.command("original-native-inputs"),requests=[],entries=answerEntries(item,q);
    const accepted=entries.flatMap(e=>item.receipt?.via.kind==="protocol"&&item.receipt.via.input.id===item.content.id&&
      item.receipt.via.input.digest===item.content.digest&&item.receipt.via.mapping.some(m=>same(m,e.mapping))?
      [{...e,delivery:e.source,ref:item.accepted,receipt:item.receipt}]:[]);
    const receipts=acceptedEntries(q,item,entries).map(e=>({...e,delivery:e.source}));
    for(const [ordinal,slot] of s.wire.slots.entries()){
      if(!slot)continue;
      const original=receivedBound(bindings,slot);if(!answerEntries(original,q).length)continue;
      requests.push({ordinal,binding:original.activityId,wire:hash(slot.bytes),stage:s.restartArrivals!=null&&ordinal>s.restartArrivals?"recovery-redelivery":"first-send"});
    }
    const receiverBindings=bindings.flatMap(b=>answerEntries(b,q).map(e=>({ref:b.activityId,delivery:e.source,
      send:b.activityId===item.activityId?(item.dispatch?"possibly_sent":"definitely_unsent"):"other_binding",original:b.content})));
    const peer=externalProof(s,cut),actual=s.wire.slots.find(slot=>slot&&slot.bytes.equals(Buffer.from(item.wire,"base64")));
    return {sources:{...peer.sources,owner:source("E",s.root,q.m.commit,{q:q.original,work:"verify",input:item.activityId,
      delivery:s.answerCut.entry.source,accepted:item.accepted??null,bindings:receiverBindings,acceptances:accepted,receipts,
      first:receipts,dispositions:originalLimitation(item,q),results:item.result?[{binding:item.activityId,ref:item.result}]:[]}),
      native:source("W",s.wire.origin,cut,{requests})},
      bindings:{Q:path("owner","q"),A:path("owner","work"),input:path("owner","input"),delivery:path("owner","delivery"),
        ...(item.accepted?{accepted:path("owner","accepted")}:{})},tables:{...peer.tables,"E.binding":path("owner","bindings"),
        "E.acceptance":path("owner","acceptances"),"E.firstDelivery":path("owner","first"),"E.deliveryReceipt":path("owner","receipts"),
        "E.disposition":path("owner","dispositions"),"E.modelResult":path("owner","results"),"W.request":path("native","requests")},
      bytes:{"adopted-input":{channel:"E",data:Buffer.from(s.answerCut.item.wire,"base64")},
        ...(actual?{"received-input":{channel:"W",data:actual.bytes}}:{})}};
  }
  return [{actions:{[mode.point==="peer_arrival"?"holdNativeResponse":"hold"]:only([mode.hold],hold),
    [mode.point==="peer_arrival"?"awaitNativeArrival":"awaitDurable"]:only([mode.ready],ready),
    ...(mode.point==="peer_arrival"?{}:{release:only([mode.hold],release)}),
    async stopAtDurableCut(s){s.restartArrivals=s.wire.slots.length-1;return restartActions.stopAtDurableCut(s);},
    recoverOriginal:reopen,drain:only(["eligible"],settle)},observations:Object.fromEntries(mode.cuts.map(c=>[c,capture]))}];
}
