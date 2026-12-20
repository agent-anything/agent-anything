import assert from "node:assert/strict";
import {MissingEvidence} from "./case-kit.mjs";
import {accepts,awaitItem,beginWork,controlledOwnerRig,path,source,submitOriginal,toolDefinition} from "./owner-site.mjs";
import {openCounterReader} from "./investigation-counters.mjs";

export function createAttemptInvestigation(spec){
  const schedule=(s,enabled)=>s.host.command("schedule-attempt-projection",{enabled});
  const read=s=>s.host.command("read-attempt-projection",{selection:s.native.selection,actionId:s.original.action.id,attempt:s.original.id});
  const actions={
    async begin(s){
      const start=await beginWork(s,"Register the verification with the configured peer after my approval.");
      const slot=s.wire.slots[1],def=toolDefinition(slot,"RegisterVerification");
      await slot.reply([{name:def.name,id:"original_registration",args:{}}]);
      await awaitItem(s,"$R",i=>i.runId===s.root&&i.presentation.category==="networkAccess"&&
        i.presentation.payload.port===Number(new URL(s.effect.origin).port));return start;
    },
    hold:accepts(([what])=>what==="inspector-projection",s=>schedule(s,false)),
    release:accepts(([what])=>what==="inspector-projection",s=>schedule(s,true)),
    submit:submitOriginal,
    async flushRecording(s){
      const {runId,request}=s.requests.get("$R");
      await s.host.until("original submission interpretation or post-call request",async()=>{
        const result=await s.host.command("schedule",{operation:"interpret",target:{runId,request}});
        return result.ran||s.wire.slots[2];
      });
      await s.host.until("original business work waiting at its next decision boundary",()=>s.wire.slots[2]);
      const state=await s.host.command("action-evidence",{runId,actionId:request.subject.id,includeReconciliation:true});
      if(state.attempts.length!==1)throw new MissingEvidence("No unique original dispatched attempt");
      s.original=state.attempts[0];
      s.native=await s.host.command("inspect-attempt-coverage",{actionId:request.subject.id,attempt:s.original.id});
      const rows=s.native.records.filter(r=>r.payload.executionKind==="dispatch_claim"&&r.subject.id===s.native.subject.id);
      if(rows.length!==1)throw new MissingEvidence("Could not identify the original dispatch record in the recording");
      s.dispatch=rows[0];s.counters=openCounterReader(s.directory,s.root);
      return {head:state.settlement,record:s.dispatch.id,sequence:s.dispatch.commitSequence,selection:s.native.selection,flush:s.native.flush};
    },
    async awaitProjectionCursor(s){
      const result=await s.host.until("attempt projection reaches the original dispatch",async()=>{
        const result=await read(s),p=result.projection;
        if(!p||p.status==="unavailable"||p.status==="failed")throw new MissingEvidence("Attempt projection cannot reach original record");
        return p.status==="caught_up"?result:null;
      });return result;
    },
    inspectFrom:accepts(([what])=>what==="attempt",async s=>{
      s.before=await s.counters.read();s.page=await read(s);s.after=await s.counters.read();
      return {selection:s.page.selection,projection:s.page.projection,subject:s.page.subject};
    }),
  };
  async function capture(s){
    const o=s.native,f=o.flush,r=o.coverage.recording,p=s.page.projection;
    assert.deepEqual(s.page.selection,o.selection);assert.deepEqual(s.page.subject,o.subject);
    if(!p)throw new MissingEvidence("The investigation entry did not return its attempt-specific progress");
    const scope=s.original.id,record=s.dispatch.id;
    const rows=p.entries.filter(x=>x.recordId===record&&x.sequence===s.dispatch.commitSequence)
      .map(x=>({ref:scope,record:x.recordId,sequence:x.sequence}));
    const complete=r&&f.native==="settled"&&f.unpersisted===0&&f.unconfirmed===0&&
      r.ingress.rejected===0&&r.ingress.dropped===0&&r.native.rejected===0&&p.recorded>=s.dispatch.commitSequence;
    const counters=[{at:"before",...s.before},{at:"after",...s.after}];
    return {sources:{inspection:source("I",scope,o.selection.watermark,{scope,record,native:{subject:o.subject,record:s.dispatch,coverage:o.coverage,flush:f},
      result:s.page,cursors:[{scope,projected:p.projected,recorded:p.recorded}],coverage:[{scope,state:complete?"complete":"incomplete"}],attempts:rows}),
      execution:source("E",s.root,s.after.head,{investigation:counters.map(({at,head,wakes,acceptances})=>({at,head,wakes,acceptances}))}),
      wire:source("W",s.root,s.native.selection.watermark,{tally:counters.map(({at,requests})=>({at,count:requests}))}),
      effect:source("X",s.root,s.native.selection.watermark,{tally:counters.map(({at,exchanges})=>({at,count:exchanges}))})},
      bindings:{original:path("inspection","scope"),originalRecord:path("inspection","record")},
      tables:{"I.cursor":path("inspection","cursors"),"I.coverage":path("inspection","coverage"),"I.attempt":path("inspection","attempts"),
        "E.investigation":path("execution","investigation"),"W.tally":path("wire","tally"),"X.tally":path("effect","tally")}};
  }
  return controlledOwnerRig(spec,{options:{network:true,trustedClock:true},facilities:[{actions,observations:{lagging:capture,"caught-up":capture},
    close(s){s.counters?.close();}}]});
}
