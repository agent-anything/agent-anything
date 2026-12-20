import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {deadline,instant} from "./materials.mjs";
import {submissionPayload} from "./owner-rig.mjs";
import {MissingEvidence} from "./case-kit.mjs";

export function createDeadlinePath(id){
  const early=id==="01-02",at=id.endsWith("/at")?"T":"T+1ms";
  const submit=["submit",["U","$R","$S1","allow"]], key=randomUUID();
  let original,formAt,response;
  return {cuts:early?["accepted","applied-before-dispatch"]:["closed"],
    inputs:[["begin",["version-verification","approval"]],["awaitPublished",["$R"]],...(early?
      [["hold",["interpretation"]],["hold",["dispatch"]],["clock",["T-1ms"]],submit,["clock",["T+1ms"]],
        ["drain",["expiry"]],["release",["interpretation"]],["drain",["eligible"]]]:
      [["hold",["expiry-callback"]],["clientClick",["U","$R","T-1ms"]],["clock",[at]],submit,["release",["expiry-callback"]],["drain",["eligible"]]])],
    async perform(action,args,{command,until,item,root}){
      const target={runId:root,request:item.request};
      const drive=op=>command("schedule",{operation:op,target});
      const ok=witness=>({status:"performed",witness});
      function form(){return {version:1,commandId:randomUUID(),kind:"interaction.submit",runId:root,payload:{
        request:item.request,submissionId:key,payload:submissionPayload(item,key,"allow")}};}
      if(action==="clock")return ok(await command("clock",{at:instant(args[0])}));
      if(action==="hold"){
        if(args[0]==="dispatch")return ok(await command("hold-dispatch"));
        const schedule=await drive("inspect");assert.equal(schedule.deadline,deadline);
        return ok({target,schedule,boundary:args[0]});
      }
      if(action==="clientClick"){
        formAt=(await command("clock",{at:instant(args[2])})).at;original=form();
        return ok({clientAt:formAt,submission:key,request:item.request});
      }
      if(action==="submit"){
        original??=form();response=await command("submit",{command:original});
        return ok({submission:key,request:item.request,response,clientAt:formAt??null});
      }
      if(action==="release"||args[0]==="expiry"){
        const operation=args[0]==="interpretation"?"interpret":"expire";
        return ok({operation,target,...await drive(operation)});
      }
      assert(action==="drain"&&args[0]==="eligible");
      // An expired request may still have a queued interpretation. Run only already scheduled work.
      await drive("interpret");
      const result=await until("original approval settled",async()=>{
        const tree=await command("tree");const row=tree.members[0].records.find(r=>r.request.ref.id===item.request.id);
        return row?.settlement?{commit:tree.members[0].commit,state:row.settlement.status}:null;
      });
      return ok(result);
    },
    capture(cut,tree,item,peer){
      const member=tree.members.find(m=>m.run===tree.root),row=member?.records.find(r=>r.request.ref.id===item.request.id);
      if(!row||row.request.expiresAt!==deadline||row.request.receiptTerms?.deadline?.clockId!=="controlled-host-receipt")
        throw new MissingEvidence("No matching trusted receipt boundary");
      const request=row.request.ref.id,receipt=row.execution.receipts;
      const src=(channel,boundary,values)=>({channel,scope:tree.root,boundary,complete:true,values});
      const get=(source,name)=>({source,path:"/values/"+name});
      const x=peer.inspect(),target=new URL("/registrations/verify",peer.origin);
      const received=receipt.map(r=>({request:r.request.id,submission:r.submissionId,status:r.status,receivedAt:r.recordedAt}));
      if(!received.some(r=>r.submission===key))throw new MissingEvidence("Trusted arrival time for original submission not recorded");
      return {sources:{execution:src("E",member.commit,{original:row,request,
        requests:[{ref:request,state:row.settlement?.status??row.status,expiresAt:row.request.expiresAt}],received,
        grants:member.coverage.map(c=>({request:c.sourceRequestId,id:c.id,record:c})),
        applications:row.settlement?.outcome?.application?[{request,submission:row.submission?.submissionId,ref:row.settlement.outcome.application}]:[],
        resolutions:row.settlement?[{request,kind:row.settlement.resolutionValue?.decision?.kind??row.settlement.status}]:[]}),
        external:src("X",target.href,{work:target.pathname.split("/").at(-1),exchanges:x.exchanges,registrations:x.registrations,
          unattributed:Array.from({length:x.unattributed},(_,index)=>({index}))})},
        bindings:{A:{source:"external",path:"/values/work"},S1:{source:"execution",path:"/values/received/"+received.findIndex(r=>r.submission===key)+"/submission"},
          R:{source:"execution",path:"/values/original/request/ref/id"}},
        tables:{"E.request":get("execution","requests"),"E.receipt":get("execution","received"),"E.submissionResult":get("execution","received"),
          "E.grant":get("execution","grants"),"E.application":get("execution","applications"),"E.resolution":get("execution","resolutions"),
          "X.exchanges":get("external","exchanges"),"X.registrations":get("external","registrations"),"X.unattributed":get("external","unattributed")}};
    }};
}
