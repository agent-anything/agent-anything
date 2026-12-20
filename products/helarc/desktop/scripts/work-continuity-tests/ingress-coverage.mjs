import assert from "node:assert/strict";
import {isDeepStrictEqual as same} from "node:util";
import {randomUUID} from "node:crypto";
import {submissionPayload} from "./owner-rig.mjs";
import {MissingEvidence} from "./case-kit.mjs";

export function ingressCoverage(){
  let q,action,scope,observed;const ok=witness=>({status:"performed",witness});
  return {cuts:["recording-gap"],inputs:[["begin",["version-verification","approval"]],["rejectDiagnosticAtIngress",["target-attempt"]],
    ["submit",["U","$R","$S1","allow"]],["drain",["eligible"]],["inspectFrom",["attempt","coverage"]]],
    async perform(op,_args,{command,until,waitApproval}){
      if(op==="rejectDiagnosticAtIngress"){
        q=await waitApproval();action=q.request.subject.id;return ok(await command("damage-dispatch-diagnostic",{runId:q.runId,actionId:action}));
      }
      const target={runId:q.runId,request:q.request},submissionId=randomUUID();
      if(op==="submit")return ok(await command("submit",{command:{version:1,commandId:randomUUID(),kind:"interaction.submit",runId:q.runId,
        payload:{request:q.request,submissionId,payload:submissionPayload(q,submissionId,"allow")}}}));
      if(op==="drain"){
        await until("original approval interpretation",async()=>(await command("schedule",{operation:"interpret",target})).ran);
        scope=await until("settled original action",async()=>{
          const a=await command("action-evidence",{runId:q.runId,actionId:action,includeReconciliation:true});return a.settlement?a:null;
        });
        if(scope.attempts.length!==1)throw new MissingEvidence("Could not uniquely identify original attempted effect");
        return ok({settlement:scope.settlement,attempt:scope.attempts[0]});
      }
      assert.equal(op,"inspectFrom");
      observed=await command("inspect-attempt-coverage",{actionId:action,attempt:scope.attempts[0].id});
      if(!observed.fault||observed.fault.accepted!==false||!same(observed.fault.subject,observed.subject))
        throw new MissingEvidence("Original diagnostic did not reach the controlled ingress rejection");
      return ok({selection:observed.selection,flush:observed.flush,subject:observed.subject});
    },
    async capture(_cut,command,peer){
      const [attempt]=scope.attempts,tree=await command("tree"),s=observed;
      const ingress=s.coverage?.recording?.ingress;if(!ingress)throw new MissingEvidence("No recording ingress health at this boundary");
      const rejected=ingress.issues.flatMap(i=>i.samples.map((sample,index)=>({
        ref:[s.selection.sourceId,s.selection.datasetId,ingress.revision,i.reason,i.firstAt,index],status:"rejected",reason:i.reason,original:sample,
      }))).filter(r=>r.reason==="invalid_input"&&same(r.original.subject,s.subject));
      const src=(channel,boundary,values)=>({channel,boundary,scope:q.runId,complete:true,values}),t=(source,k)=>({source,path:"/values/"+k});
      const raw=peer.inspect(),target=new URL("/registrations/verify",peer.origin);
      return {sources:{execution:src("E",tree.commit,{attempt:attempt.id,attempts:scope.outcomes.map(a=>({ref:a.attempt,effect:a.result?.outcome?.effectState??null})),source:scope}),
        inspector:src("I",String(s.selection.watermark),{recording:s,rejected,coverage:[{scope:attempt.id,state:rejected.length?"incomplete":"unattributed",basis:rejected[0]?.ref??null}]}),
        external:src("X",target.href,{work:target.pathname.split("/").at(-1),...raw,unattributed:Array.from({length:raw.unattributed},(_,i)=>({i}))})},
        bindings:{original:t("execution","attempt"),A:t("external","work"),...(rejected.length?{rejection:t("inspector","rejected/0/ref")}:{})},
        tables:{"I.ingress":t("inspector","rejected"),"I.coverage":t("inspector","coverage"),"E.attempt":t("execution","attempts"),
          "X.exchanges":t("external","exchanges"),"X.registrations":t("external","registrations"),"X.unattributed":t("external","unattributed")}};
    }};
}
