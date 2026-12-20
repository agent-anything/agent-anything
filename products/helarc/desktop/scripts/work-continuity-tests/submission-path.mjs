import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {readFile} from "node:fs/promises";
import {join} from "node:path";
import {submissionPayload} from "./owner-rig.mjs";
import {MissingEvidence} from "./case-kit.mjs";

export function createSubmissionPath(id){
  const conflict=id==="01-04",first=randomUUID(),next=randomUUID(),observed=[];
  let drop=false,original,lost;
  return {cuts:[conflict?"replayed":"corrected"],inputs:[["begin",["version-verification","approval"]],
    ["hold",["dispatch"]],...(conflict?[["drop",["client-receipt"]],["submit",["U","$R","$S1","allow"]],
      ["resubmit",["$S1","allow"]],["resubmit",["$S1","deny"]]]:[
      ["submit",["U","$R","$S1","nonexistent"]],["submit",["U","$R","$S2","allow"]]]),["drain",["eligible"]]],
    async perform(action,args,{command,until,root,waitApproval}){
      const ok=witness=>({status:"performed",witness});
      original??=await waitApproval();
      if(action==="hold")return ok(await command("hold-dispatch"));
      if(action==="drop"){drop=true;return ok({boundary:"reply_after_original_ingress",request:original.request});}
      const target={runId:root,request:original.request};
      if(action==="drain"){
        const tree=await until("settlement of original submission",async()=>{
          await command("schedule",{operation:"interpret",target});
          const tree=await command("tree");const row=tree.members[0].records.find(r=>r.request.ref.id===original.request.id);
          return row?.settlement?tree:null;
        });return ok({root,commit:tree.members[0].commit});
      }
      assert(action==="submit"||action==="resubmit");
      const key=args.at(-2)==="$S1"?first:next,cmd={version:1,runId:root,kind:"interaction.submit",commandId:randomUUID(),
        payload:{request:original.request,submissionId:key,payload:submissionPayload(original,key,args.at(-1))}};
      const r=await command("receive-original",{command:cmd,loseAck:drop});
      if(drop){drop=false;lost=cmd.commandId;assert.equal(r.connection,"closed_without_reply");}
      else{
        if(r.status!=="recorded")throw new MissingEvidence("No authority response to original submission");
        observed.push({request:r.target.request.id,submission:r.target.submissionId,delivery:action==="resubmit"?
          (args.at(-1)==="allow"?"retry":"conflict"):"submitted",result:r.result});
      }
      return ok({submission:key,commandId:cmd.commandId,response:r});
    },
    async capture(_cut,tree,directory,peer){
      const member=tree.members.find(m=>m.run===tree.root),record=member.records.find(r=>r.request.ref.id===original.request.id);
      const list=[...observed];
      if(lost){
        const ack=JSON.parse(await readFile(join(directory,"lost-ack-"+lost+".json"),"utf8"));
        if(ack.status!=="recorded")throw new MissingEvidence("No server acknowledgement at disconnect");
        list.unshift({request:ack.target.request.id,submission:ack.target.submissionId,delivery:"submitted",result:ack.result});
      }
      const received=list.map(r=>({...r,original:r.result.receipt?.submissionId??null,kind:r.result.status==="rejected"?
        ({interaction_submission_invalid:"invalid",interaction_submission_conflict:"identity_conflict"}[r.result.code]??r.result.code):r.result.status}));
      const granted=member.coverage.map(c=>({request:c.sourceRequestId,id:c.id,record:c}));
      const applied=record.application?.ref??record.settlement?.outcome?.application;
      const applications=applied?[{request:record.request.ref.id,submission:record.submission.submissionId,ref:applied}]:[];
      const x=peer.inspect(),target=new URL("/registrations/verify",peer.origin);
      const src=(channel,boundary,values)=>({channel,scope:tree.root,boundary,complete:true,values});
      const table=(source,name)=>({source,path:"/values/"+name});
      const bindings={R:{source:"execution",path:"/values/row/request/ref/id"},A:{source:"external",path:"/values/work"}};
      for(const [key,id] of [["S1",first],["S2",next]]){
        const i=received.findIndex(r=>r.submission===id);
        if(i!==-1)bindings[key]={source:"receipts",path:"/values/received/"+i+"/submission"};
      }
      return {sources:{execution:src("E",member.commit,{row:record,granted,applications}),receipts:src("E",member.commit,{received}),
        external:src("X",target.href,{work:target.pathname.split("/").at(-1),exchanges:x.exchanges,registrations:x.registrations,
          unattributed:Array.from({length:x.unattributed},(_,index)=>({index}))})},bindings,
        tables:{"E.submissionResult":table("receipts","received"),"E.grant":table("execution","granted"),"E.application":table("execution","applications"),
          "X.exchanges":table("external","exchanges"),"X.registrations":table("external","registrations"),"X.unattributed":table("external","unattributed")}};
    }};
}
