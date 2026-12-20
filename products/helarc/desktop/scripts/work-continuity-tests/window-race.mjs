import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {submissionPayload} from "./owner-rig.mjs";
import {MissingEvidence} from "./case-kit.mjs";

export function createWindowRace(allowFirst){
  const order=allowFirst?[["$S1","allow"],["$S2","deny"]]:[["$S2","deny"],["$S1","allow"]];
  const keys={$S1:randomUUID(),$S2:randomUUID()}, delivered=[], processes=[];
  const performed=witness=>({status:"performed",witness});
  return {cuts:["winner-committed","recovered","settled"],inputs:[["begin",["version-verification","approval","two-windows"]],
    ["awaitPublished",["$R"]],["hold",["application"]],...order.map(([id,v],i)=>["submitFrom",[i?"window-two":"window-one","U","$R",id,v]]),
    ["stopAtDurableCut",[]],["recoverOriginal",[]],["release",["application"]],["release",["dispatch"]],["drain",["eligible"]]],
    async perform(action,args,{command,item,root,stop,recover,until,successor}){
      const target={request:item.request,runId:root};
      if(action==="hold")return performed(await command("schedule",{operation:"inspect",target}));
      if(action==="submitFrom"){
        const submissionId=keys[args[3]],input={...target,commandId:randomUUID(),submissionId,payload:submissionPayload(item,submissionId,args[4])};
        const result=await command("window-submit",{window:args[0],input});
        if(delivered.some(w=>w.contents===result.contents))throw new MissingEvidence("Two submissions used the same renderer");
        delivered.push({window:args[0],submission:submissionId,...result});return performed(delivered.at(-1));
      }
      if(action==="stopAtDurableCut"){processes.push({stage:"cut",...await stop()});return performed(processes.at(-1));}
      if(action==="recoverOriginal"){processes.push({stage:"restored",...await recover()});return performed(processes.at(-1));}
      if(action==="release"){
        if(args[0]==="dispatch")return performed(await command("release-dispatch"));
        const result=await until("restore original interpretation",async()=>{
          const r=await command("schedule",{operation:"interpret",target});return r.ran?r:null;
        });return performed(result);
      }
      assert.equal(action,"drain");return performed(await successor());
    },
    capture(cut,tree,item,peer){
      const member=tree.members.find(m=>m.run===tree.root),r=member.records.find(row=>row.request.ref.id===item.request.id);
      if(!r)throw new MissingEvidence("Original approval unavailable");
      const request=r.request.ref.id,rx=r.execution.receipts.map(v=>({request:v.request.id,submission:v.submissionId,status:v.status}));
      const receipts=delivered.map(({window,contents,submission,receipt})=>{
        const unknown=Object.keys(receipt).filter(k=>!["status","code","receiptId"].includes(k));
        return {window,contents,submission,status:receipt.code==="interaction_answer_already_claimed"?"lost_competition":receipt.status,
          disclosedAnswer:unknown.length?Object.fromEntries(unknown.map(k=>[k,receipt[k]])):null,original:receipt};
      });
      const applications=r.settlement?.outcome?.application?[{request,submission:r.submission?.submissionId,ref:r.settlement.outcome.application}]:[];
      const d=r.settlement?.resolutionValue?.decision?.kind;
      const resolutions=r.settlement?[{request,submission:r.submission?.submissionId,kind:d==="accept"?"allowed":d==="decline"?"denied":r.settlement.status}]:[];
      const x=peer.inspect(),target=new URL("/registrations/verify",peer.origin),src=(channel,boundary,values)=>({channel,scope:tree.root,boundary,complete:true,values});
      const table=(source,name)=>({source,path:"/values/"+name}),bindings={R:{source:"execution",path:"/values/request"},A:{source:"external",path:"/values/work"}};
      for(const [alias,id] of Object.entries(keys)){const i=receipts.findIndex(v=>v.submission===id);
        if(i>=0)bindings[alias.slice(1)]={source:"windows",path:"/values/receipts/"+i+"/submission"};}
      return {sources:{execution:src("E",member.commit,{original:r,request,rx,grants:member.coverage.map(c=>({request:c.sourceRequestId,id:c.id})),
        applications,resolutions,processes}),windows:src("D",cut,{receipts}),external:src("X",target.href,{work:"verify",exchanges:x.exchanges,
        registrations:x.registrations,unattributed:Array.from({length:x.unattributed},(_,i)=>({i}))})},bindings,tables:{
        "E.receipt":table("execution","rx"),"E.grant":table("execution","grants"),"E.process":table("execution","processes"),
        "E.resolution":table("execution","resolutions"),"E.application":table("execution","applications"),"D.receipt":table("windows","receipts"),
        "X.registrations":table("external","registrations"),"X.exchanges":table("external","exchanges"),"X.unattributed":table("external","unattributed")}};
    }};
}
