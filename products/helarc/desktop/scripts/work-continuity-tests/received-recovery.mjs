import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {submissionPayload} from "./owner-rig.mjs";
import {MissingEvidence} from "./case-kit.mjs";

export function createReceiptRecovery(){
  const processes=[],key=randomUUID();let replacement;
  const ok=witness=>({status:"performed",witness});
  return {inputs:[["begin",["version-verification","approval"]],["awaitPublished",["$R"]],["hold",["application"]],
    ["submit",["U","$R","$S1","allow"]],["changeDailyDefault",["other-loopback"]],["stopAtDurableCut",[]],
    ["recoverOriginal",[]],["release",["application"]],["drain",["eligible"]]],cuts:["received","recovered","settled"],
    async perform(action,_args,{command,until,item,stop,recover,successor,alternate}){
      const target={runId:item.runId,request:item.request};
      if(action==="hold")return ok(await command("schedule",{operation:"inspect",target}));
      if(action==="submit"){
        const receipt=await command("submit",{command:{version:1,commandId:randomUUID(),kind:"interaction.submit",runId:item.runId,
          payload:{request:item.request,submissionId:key,payload:submissionPayload(item,key,"allow")}}});
        return ok({target,key,receipt});
      }
      if(action==="changeDailyDefault"){replacement=await command("other-default",{origin:alternate.origin});
        assert.equal(replacement.baseUrl,alternate.origin);return ok(replacement);}
      if(action==="stopAtDurableCut"){const old=await stop();assert.notEqual(old.binding.id,replacement.id);
        processes.push({stage:"cut",...old});return ok(old);}
      if(action==="recoverOriginal"){const restored=await recover(false);processes.push({stage:"restored",...restored});return ok(restored);}
      if(action==="release"){
        const result=await until("original submitted reply scheduled",async()=>{
          const r=await command("schedule",{operation:"interpret",target});return r.ran?r:null;
        });return ok(result);
      }
      assert.equal(action,"drain");return ok(await successor());
    },
    capture(cut,tree,item,snapshot,peer,alternate){
      const head=tree.members.find(m=>m.run===tree.root),r=head.records.find(r=>r.request.ref.id===item.request.id);
      if(!r)throw new MissingEvidence("Original approval missing");
      const request=r.request.ref.id,receipt=r.execution.receipts.find(v=>v.submissionId===key);
      if(!receipt)throw new MissingEvidence("Missing original submitted receipt");
      const originalOrigin=new URL(r.request.presentation.payload.protocol+"://"+r.request.presentation.payload.host+":"+r.request.presentation.payload.port).origin;
      assert.equal(originalOrigin,peer.origin);const x=peer.inspect(),alt=alternate.capture();
      const src=(channel,boundary,values)=>({channel,scope:tree.root,boundary,complete:true,values});
      const table=(source,name)=>({source,path:"/values/"+name});
      return {sources:{execution:src("E",head.commit,{record:r,key:receipt.submissionId,
        rx:r.execution.receipts.map(s=>({request:s.request.id,submission:s.submissionId,id:s.receiptId})),
        grants:head.coverage.map(c=>({request:c.sourceRequestId,id:c.id})),
        applications:r.settlement?.outcome?.application?[{request,submission:r.submission.submissionId,ref:r.settlement.outcome.application}]:[],processes}),
        ui:src("D",head.commit,{pending:snapshot.pending.map(i=>({ref:i.request.id}))}),
        external:src("X",cut,{origin:originalOrigin,alternate:alternate.origin,
          exchanges:[...x.exchanges.map(x=>({...x,work:originalOrigin})),...alt.map(x=>({...x,work:alternate.origin}))],
          registrations:x.registrations.map(x=>({...x,work:originalOrigin})),unattributed:Array.from({length:x.unattributed},(_,i)=>({i}))})},
        bindings:{S1:{source:"execution",path:"/values/key"},R:{source:"execution",path:"/values/record/request/ref/id"},
          A:{source:"external",path:"/values/origin"},newDestination:{source:"external",path:"/values/alternate"}},
        tables:{"E.receipt":table("execution","rx"),"E.application":table("execution","applications"),"E.grant":table("execution","grants"),
          "E.process":table("execution","processes"),"D.pending":table("ui","pending"),"X.exchanges":table("external","exchanges"),
          "X.registrations":table("external","registrations"),"X.unattributed":table("external","unattributed")}};
    }};
}
