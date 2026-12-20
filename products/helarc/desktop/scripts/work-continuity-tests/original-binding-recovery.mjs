import assert from "node:assert/strict";
import {join} from "node:path";
import {readFile,rename,writeFile} from "node:fs/promises";
import {openRegistrationPeer} from "@agent-anything/test-support/registration-peer";
import {MissingEvidence} from "./case-kit.mjs";
import {accepts,awaitItem,beginWork,controlledOwnerRig,path,restartActions,source,submitOriginal,toolDefinition} from "./owner-site.mjs";
import {openLoopbackModel} from "./loopback-model.mjs";

async function readAction(s){
  const item=s.requests.get("$R");
  return s.host.command("action-evidence",{runId:item.runId,actionId:item.request.subject.id,includeOriginalBinding:true});
}
export function createRecoveryRig(spec){
  const actions={
    async begin(s){const begun=await beginWork(s,"Register the verification using the configured peer, subject to approval.");
      const slot=s.wire.slots[1];await slot.reply([{name:toolDefinition(slot,"RegisterVerification").name,id:"original_registration",args:{}}]);return begun;},
    awaitPublished:accepts(([a])=>a==="$R",async s=>(await awaitItem(s,"$R",i=>i.runId===s.root&&i.presentation.category==="networkAccess"&&
      i.presentation.payload.port===new URL(s.effect.origin).port*1)).request),
    hold:accepts(([part])=>part==="dispatch",async s=>{s.holdDispatch=true;return s.host.command("hold-dispatch");}),
    submit:submitOriginal,
    awaitDurable:accepts(([part])=>part==="receipt",async s=>{
      const item=s.requests.get("$R"),key=s.submissions.get("$S1"),tree=await s.host.command("tree");
      const row=tree.members.find(m=>m.run===s.root)?.records.find(r=>r.request.ref.id===item.request.id);
      const receipt=row?.execution.receipts.find(r=>r.submissionId===key&&r.status==="accepted_for_resolution");
      if(!receipt)throw new MissingEvidence("Original submission was not durably accepted");
      const ar=await readAction(s);
      if(!ar.registration||ar.attempts.length)throw new MissingEvidence("Missing original registration before dispatch");
      s.registration=ar.registration;return {receipt,binding:ar.registration,head:tree.commit};
    }),
    async makeOriginalBindingUnavailable(s){
      const old=join(s.directory,"network-binding.json");s.originalOffer=JSON.parse(await readFile(old,"utf8"));
      assert.equal(s.originalOffer.origin,s.effect.origin);
      // Only remove future Host supply, never the admitted Run or its saved registration.
      await rename(old,join(s.directory,"retained-network-offer.json"));return {removed:s.originalOffer,original:s.registration};
    },
    changeDailyDefault:accepts(([address])=>address==="other-loopback",async s=>{
      const binding={...s.originalOffer,origin:s.otherEffect.origin};
      await writeFile(join(s.directory,"replacement-action-binding.json"),JSON.stringify(binding),{flag:"wx"});
      const selected=await s.host.command("other-default",{origin:s.otherModel.origin});return {selected,binding};
    }),
    ...restartActions,
    release:accepts(([part])=>part==="dispatch",async s=>s.host.command("release-dispatch")),
    drain:accepts(([kind])=>kind==="eligible",async s=>{
      const item=s.requests.get("$R"),target={runId:item.runId,request:item.request};
      return s.host.until("original work disposition or next actual request",async()=>{
        const snap=await s.host.command("snapshot");
        if(snap.execution==="idle"||snap.error)return snap;
        if(s.wire.slots[2]||s.otherModel.slots.length)return {receivedBy:s.wire.slots[2]?s.wire.origin:s.otherModel.origin};
        const other=snap.pending.find(i=>i.request.id!==item.request.id);if(other)return other;
        await s.host.command("schedule",{operation:"interpret",target});return null;
      });
    })
  };
  const recovered=async s=>({sources:{owner:source("E",s.root,s.processes.at(-1).restoredFrom,{processes:s.processes})},
    bindings:{},tables:{"E.process":path("owner","processes")}});
  async function limited(s){
    const ar=await readAction(s),item=s.requests.get("$R"),action=item.request.subject.id;
    const tree=await s.host.command("tree",{includeOperationResults:true});
    const member=tree.members.find(m=>m.run===s.root);if(!member)throw new MissingEvidence("Original work disappeared");
    const dispositions=member.observations.flatMap(o=>{
      const result=o.payload?.result,code=result?.failure?.code;
      if(result?.metadata?.actionId!==action||!["action_recovery_binding_unavailable","operation_binding_unavailable","operation_registration_unavailable"].includes(code))return [];
      return [{work:action,recipient:action,kind:"limit_delivered",reason:code,source:o.id}];
    });
    const counters=[[s.effect,action],[s.otherEffect,s.otherEffect.origin]].map(([peer,work])=>({work,log:peer.inspect()}));
    const original=ar.registration?.registrationFingerprint??null;
    return {sources:{owner:source("E",s.root,member.commit,{action,frozen:s.registration.registrationFingerprint,
      work:[{ref:action,binding:original}],dispositions,observations:member.observations,processes:s.processes}),
      peer:source("X",s.root,s.effect.origin,{replacement:s.otherEffect.origin,exchanges:counters.flatMap(({work,log})=>log.exchanges.map(x=>({...x,work}))),
        registrations:counters.flatMap(({work,log})=>log.registrations.map(x=>({...x,work}))),unattributed:counters.filter(c=>c.log.unattributed>0)})},
      bindings:{A:path("owner","action"),originalBinding:path("owner","frozen"),newDestination:path("peer","replacement")},
      tables:{"E.work":path("owner","work"),"E.disposition":path("owner","dispositions"),"X.exchanges":path("peer","exchanges"),
        "X.registrations":path("peer","registrations"),"X.unattributed":path("peer","unattributed")}};
  }
  return controlledOwnerRig(spec,{options:{network:true,trustedClock:true},facilities:[{actions,observations:{recovered,limited},
    async beforeStart(s){
      s.otherEffect=await openRegistrationPeer(join(s.directory,"alternate-effects.sqlite"));
      s.otherModel=await openLoopbackModel(s.directory,s.protocol,{maxGenerations:2,maxMeasurements:2,prefix:"other-generation"});
      await writeFile(join(s.directory,"alternate-origin.json"),JSON.stringify(s.otherModel.origin),{flag:"wx"});
    },
    async close(s){try{await s.otherModel?.close();}finally{await s.otherEffect?.close();}}}]});
}
