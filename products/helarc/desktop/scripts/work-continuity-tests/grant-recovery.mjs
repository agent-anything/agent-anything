import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {submissionPayload} from "./owner-rig.mjs";
import {MissingEvidence} from "./case-kit.mjs";

export function createGrantRecovery(){
  const processes=[],submissionId=randomUUID(),ok=witness=>({status:"performed",witness});
  return {cuts:["authorized","recovered","sent"],inputs:[["begin",["version-verification","approval"]],
    ["awaitPublished",["$R"]],["hold",["dispatch"]],["submit",["U","$R","$S1","allow"]],["awaitDurable",["grant"]],
    ["stopAtDurableCut",[]],["recoverOriginal",[]],["release",["dispatch"]],["drain",["eligible"]]],
    async perform(action,_args,{command,until,item,stop,recover,successor}){
      const runId=item.runId,actionId=item.request.subject.id,target={runId,request:item.request};
      if(action==="hold")return ok(await command("hold-before-preparation",{runId,actionId}));
      if(action==="submit")return ok(await command("submit",{command:{version:1,commandId:randomUUID(),kind:"interaction.submit",
        runId,payload:{submissionId,request:item.request,payload:submissionPayload(item,submissionId,"allow")}}}));
      if(action==="awaitDurable"){
        await until("original submitted approval",async()=>{const r=await command("schedule",{operation:"interpret",target});return r.ran;});
        return ok(await until("original action reached pre-effect fence",async()=>{
          const r=await command("action-evidence",{runId,actionId});return r.preparationReached;
        }));
      }
      if(action==="stopAtDurableCut"){processes.push({stage:"cut",...await stop()});return ok(processes.at(-1));}
      if(action==="recoverOriginal"){processes.push({stage:"restored",...await recover(true)});return ok(processes.at(-1));}
      if(action==="release")return ok(await command("release-dispatch"));
      assert.equal(action,"drain");return ok(await successor());
    },
    async capture(cut,command,item,peer){
      const tree=await command("tree",{includeAuthority:true}),snapshot=await command("snapshot");
      const member=tree.members.find(m=>m.run===item.runId),r=member?.records.find(r=>r.request.ref.id===item.request.id);
      if(!r)throw new MissingEvidence("Missing original approval record");
      const target=new URL("/registrations/verify",peer.origin),request=r.request.ref.id,ar=await command("action-evidence",{
        runId:item.runId,actionId:r.request.ref.subject.id}),x=peer.inspect();
      const src=(channel,boundary,values)=>({channel,scope:tree.root,boundary,complete:true,values});
      const table=(source,name)=>({source,path:"/values/"+name});
      return {sources:{execution:src("E",member.commit,{request,subject:r.request.ref.subject.id,record:r,grants:member.coverage.map(c=>({request:c.sourceRequestId,id:c.id})),
        action:ar,attempts:ar.attempts.map(a=>({work:target.pathname.split("/").at(-1),ref:a.id})),processes}),
        ui:src("D",cut,{pending:snapshot.pending.map(i=>({ref:i.request.id,subject:i.request.subject.id}))}),
        external:src("X",target.href,{work:target.pathname.split("/").at(-1),exchanges:x.exchanges,registrations:x.registrations,
          unattributed:Array.from({length:x.unattributed},(_,i)=>({i}))})},
        bindings:{R:{source:"execution",path:"/values/request"},originalSubject:{source:"execution",path:"/values/subject"},A:{source:"external",path:"/values/work"}},
        tables:{"E.process":table("execution","processes"),"E.grant":table("execution","grants"),"E.attempt":table("execution","attempts"),
          "D.pending":table("ui","pending"),"X.exchanges":table("external","exchanges"),"X.registrations":table("external","registrations"),
          "X.unattributed":table("external","unattributed")}};
    }};
}
