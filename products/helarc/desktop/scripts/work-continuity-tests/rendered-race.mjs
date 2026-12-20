import assert from "node:assert/strict";
import {isDeepStrictEqual} from "node:util";
import {submissionPayload} from "./owner-rig.mjs";

export function renderedRace(){
  let original;const readings=[],ok=witness=>({status:"performed",witness});
  return {cuts:["per-window"],inputs:[["begin",["version-verification","approval","two-windows"]],
    ["desktop",["approve","first"]],["desktop",["deny","old-window"]]],
    async perform(action,[choice,name],{command,until,waitApproval}){
      assert.equal(action,"desktop");
      if(!original){
        original=await waitApproval();const both=await command("open-approval-forms");assert.equal(new Set(both.map(w=>w.id)).size,2);
      }
      const optionId=submissionPayload(original,"unused",choice==="approve"?"allow":"deny").optionId,
        option=original.presentation.decisionOptions.find(o=>o.id===optionId);
      const result=await command("press-approval",{window:name,label:option.label});
      assert(isDeepStrictEqual(result.target.request,original.request));readings.push({name,...result});
      if(name==="old-window"){
        await until("interpretation of the original competition",async()=>{
          const target={runId:original.runId,request:original.request};
          const result=await command("schedule",{operation:"interpret",target});
          return result.ran||(await command("tree")).members.find(m=>m.run===target.runId)?.records.find(r=>r.request.ref.id===target.request.id)?.settlement;
        });
      }
      return ok(readings.at(-1));
    },
    async capture(cut,command){
      const m=(await command("tree")).members.find(r=>r.run===original.runId);
      const r=m.records.find(r=>isDeepStrictEqual(r.request.ref,original.request));assert(r);
      const rows=readings.map(v=>{
        const extra=Object.keys(v.receipt).filter(k=>!["status","code","receiptId"].includes(k));
        const ui=v.after,reason=ui.error;
        return {window:v.name,submission:v.target.submissionId,
          status:reason?(ui.header==="Response submitted"?"conflicting_feedback":reason==="interaction_answer_already_claimed"?"lost_competition":reason):
            ui.header==="Response submitted"?"received":ui.header??"form_removed",
          disclosedAnswer:extra.length?Object.fromEntries(extra.map(k=>[k,v.receipt[k]])):null,raw:v};
      });
      const src=(channel,boundary,values)=>({channel,boundary,scope:m.run,complete:true,values}),t=(source,k)=>({source,path:"/values/"+k});
      return {sources:{renderer:src("D",cut,{rows}),execution:src("E",m.commit,{request:r.request.ref,record:r,
        applications:r.settlement?.outcome?.application?[{request:r.request.ref,submission:r.submission.submissionId}]:[]})},
        bindings:{R:t("execution","request"),S1:t("renderer","rows/0/submission")},tables:{"D.receipt":t("renderer","rows"),"E.application":t("execution","applications")}};
    }};
}
