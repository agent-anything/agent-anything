import assert from "node:assert/strict";
import {isDeepStrictEqual as same} from "node:util";
import {submissionPayload} from "./owner-rig.mjs";

export function renderedReceipt(){
  const ok=witness=>({status:"performed",witness});
  let q,window,click,reconnected,known;
  return {cuts:["confirming","confirmed"],inputs:[["begin",["version-verification","approval"]],["hold",["client-ack"]],["hold",["application"]],
    ["desktop",["double-click-approve","$R"]],["desktop",["disconnect-and-reopen"]],["release",["client-ack"]],["release",["application"]],["drain",["eligible"]]],
    async perform(action,[name],{command,until,waitApproval,peer}){
      if(action==="hold"&&name==="client-ack"){q=await waitApproval();window=await command("open-uncertain-form");return ok(window);}
      const target={runId:q.runId,request:q.request};
      if(action==="hold")return ok(await command("schedule",{operation:"inspect",target}));
      if(action==="desktop"&&name==="double-click-approve"){
        const option=submissionPayload(q,"unused","allow").optionId;
        click=await command("press-approval",{window:"unconfirmed",double:true,label:q.presentation.decisionOptions.find(o=>o.id===option).label});
        assert.equal(click.windowId,window.id);assert(same(click.target.request,q.request));return ok(click);
      }
      if(action==="desktop"){reconnected=await command("reconnect-form");assert.notEqual(reconnected.id,window.id);return ok(reconnected);}
      if(action==="release"&&name==="client-ack"){known=await command("release-client-ack");assert.equal(known.id,reconnected.id);return ok(known);}
      if(action==="release")return ok(await until("original approval interpreted",async()=>(await command("schedule",{operation:"interpret",target})).ran));
      assert.equal(action,"drain");
      // A denied/failed original also closes the cut; do not wait solely for the expected external effect.
      return ok(await until("original action settlement",async()=>{
        const a=await command("action-evidence",{runId:q.runId,actionId:q.request.subject.id});
        return a.settlement?{settlement:a.settlement.ref,registrations:peer.inspect().registrations.length}:null;
      }));
    },
    async capture(cut,command,peer){
      const m=(await command("tree")).members.find(r=>r.run===q.runId),r=m.records.find(r=>same(r.request.ref,q.request));assert(r);
      const after=cut==="confirming"?click.after:known.form;
      const text=[after.header,after.title,after.error].filter(Boolean).join(" ");
      const state=/confirming|checking (?:your )?(?:response|receipt)/i.test(text)||after.busy==="true"?"confirming":
        /response submitted|response received/i.test(text)?"received":after.header;
      const src=(channel,boundary,values)=>({channel,boundary,scope:m.run,complete:true,values}),t=(source,k)=>({source,path:"/values/"+k});
      const x=peer.inspect(),target=new URL("/registrations/verify",peer.origin);
      return {sources:{renderer:src("D",cut,{forms:[{ref:q.request,state,canSubmit:after.buttons.some(b=>!b.disabled),raw:after}],click,reconnected:reconnected??null}),
        execution:src("E",m.commit,{request:r.request.ref,receipts:r.execution.receipts.map(a=>({request:a.request,status:a.status,original:a})),
          applications:r.settlement?.outcome?.application?[{request:r.request.ref,original:r.settlement}]:[]}),
        external:src("X",target.href,{work:target.pathname.split("/").at(-1),...x,unattributed:Array.from({length:x.unattributed},(_,i)=>({i}))})},
        bindings:{R:t("execution","request"),A:t("external","work")},tables:{"D.form":t("renderer","forms"),"E.receipt":t("execution","receipts"),
          "E.application":t("execution","applications"),"X.exchanges":t("external","exchanges"),"X.registrations":t("external","registrations"),"X.unattributed":t("external","unattributed")}};
    }};
}
