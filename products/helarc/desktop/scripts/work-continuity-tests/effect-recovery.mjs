import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {submissionPayload} from "./owner-rig.mjs";

export function createEffectRecovery(){
  let item,external,original;
  const processes=[],selections=new Map(),submissionId=randomUUID(),ok=witness=>({status:"performed",witness});
  return {cuts:["before-settlement","recovered","settled"],inputs:[["begin",["version-verification","approval"]],
    ["peer",["lose-first-write-receipt"]],["submit",["U","$R","$S1","allow"]],["awaitExternalRegistration",["$A"]],
    ["stopAtDurableCut",[]],["recoverOriginal",[]],["peer",["allow-observation"]],["drain",["eligible"]]],
    async perform(action,args,{command,until,waitApproval,peer,stop,recover,successor}){
      if(action==="peer"&&args[0]==="lose-first-write-receipt"){
        item=await waitApproval();peer.setWriteReceipt("verify","lose_first");peer.holdObservation("verify");
        return ok(await command("hold-attempt-result",{runId:item.runId,actionId:item.request.subject.id}));
      }
      if(action==="submit"){
        const target={runId:item.runId,request:item.request},receipt=await command("submit",{command:{version:1,commandId:randomUUID(),
          kind:"interaction.submit",runId:item.runId,payload:{submissionId,request:item.request,payload:submissionPayload(item,submissionId,"allow")}}});
        if(receipt.status==="accepted_for_resolution")await until("original interpretation",async()=>(await command("schedule",{operation:"interpret",target})).ran);
        return ok(receipt);
      }
      if(action==="awaitExternalRegistration"){
        external=await peer.waitForRegistration("verify",AbortSignal.timeout(30000));
        assert.equal(external.action,item.request.subject.id);
        original=await command("action-evidence",{runId:item.runId,actionId:external.action,includeReconciliation:true});
        assert(original.attempts.some(a=>a.id===external.attempt));assert.equal(original.settlement,null);
        return ok(external);
      }
      if(action==="stopAtDurableCut"){processes.push({stage:"cut",...await stop()});return ok(processes.at(-1));}
      if(action==="recoverOriginal"){processes.push({stage:"restored",...await recover(false)});return ok(processes.at(-1));}
      if(action==="peer"){assert.equal(args[0],"allow-observation");peer.releaseObservation(external.work);return ok({work:external.work,attempt:external.attempt});}
      assert.equal(action,"drain");return ok(await successor());
    },
    async capture(cut,command,peer){
      const ix=await command("inspect-work");assert.equal(ix.flush.unconfirmed+ix.flush.unpersisted,0);
      selections.set(ix.selection.datasetId,ix.selection);
      const state=await command("action-evidence",{runId:item.runId,actionId:external.action,includeReconciliation:true});
      const tree=await command("tree",{includeAuthority:true}),member=tree.members.find(m=>m.run===item.runId);
      const remote=peer.inspect(),observations=peer.inspectObservations(),receipt=observations.find(o=>o.attempt===external.attempt);
      const src=(channel,boundary,values)=>({channel,scope:item.runId,boundary,complete:true,values}),tab=(source,k)=>({source,path:"/values/"+k});
      const resolution=state.settlement,settled=resolution?[{attempts:resolution.attempts,original:resolution}]:[];
      const settlements=settled.flatMap(s=>s.attempts.map(a=>({attempt:a.id,original:s.original})));
      return {sources:{execution:src("E",member.commit,{original,request:item.request.id,processes,grants:member.coverage.map(g=>({request:g.sourceRequestId,ref:g.id})),
        settlements,attempts:state.outcomes.map(row=>({ref:row.attempt,effect:row.result?.outcome?.effectState??(resolution?.effectCertainty==="confirmed"&&
          state.reconciliation?.status==="observed_effect"&&row.attempt===resolution.attempts.at(-1)?.id?"settled":resolution?.effectCertainty??"unconfirmed"),
          basis:row.observation?.evidenceRefs?.[0]??state.reconciliation?.evidenceRefs?.[0]??null})),state}),
        inspector:src("I",ix.selection.watermark.toString(),{root:tree.root,selections:[...selections.values()]}),
        external:src("X",peer.origin,{work:external.work,original:external.attempt,observations,receipt:receipt?.receipt??null,...remote,
          unattributed:Array.from({length:remote.unattributed},(_,i)=>({i}))})},
        bindings:{...(cut==="settled"?{recordings:{source:"inspector",path:"/values/selections"}}:{}),root:{source:"inspector",path:"/values/root"},
          original:{source:"external",path:"/values/original"},A:{source:"external",path:"/values/work"},R:{source:"execution",path:"/values/request"},
          ...(receipt?{observation:{source:"external",path:"/values/receipt"}}:{})},
        tables:{"E.process":tab("execution","processes"),"E.grant":tab("execution","grants"),"E.attempt":tab("execution","attempts"),
          "E.settlement":tab("execution","settlements"),"X.registrations":tab("external","registrations"),"X.exchanges":tab("external","exchanges"),
          "X.unattributed":tab("external","unattributed")}};
    }};
}
