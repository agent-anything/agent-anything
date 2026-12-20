import assert from "node:assert/strict";
import {isDeepStrictEqual} from "node:util";
import {MissingEvidence} from "./case-kit.mjs";

export function coldView(){
  let original,interrupted,atStop,held=false,mode,view;
  return {cuts:["frozen","unauthorized","available"],inputs:[["begin",["version-verification","approval"]],["awaitPublished",["$R"]],
    ["stopTaskWorker",[]],["hold",["trusted-ingress"]],["desktop",["restart"]],["release",["trusted-ingress"]],
    ["desktop",["open-as","N"]],["desktop",["open-as","U"]]],
    async perform(action,args,io){
      let witness;
      if(action==="awaitPublished"){original=await io.waitApproval();witness=original.request;}
      else if(action==="stopTaskWorker"){atStop=io.generations();interrupted=await io.stop(original);witness=interrupted;}
      else if(["hold","release"].includes(action)){held=action==="hold";witness={trustedIngress:held?"withheld":"normal"};}
      else{
        assert.equal(action,"desktop");mode=args[0]==="restart"?"frozen":args[1]==="U"?"owner":"other";
        assert.equal(held,mode==="frozen");view=await io.openView(mode);witness=view;
      }
      return {status:"performed",witness};
    },
    async capture(cut,generations){
      assert.equal(view.scope.threadId,interrupted.threadId);
      const {dom,reader}=view,enabled=dom.buttons.filter(b=>b.enabled),single=view.pending.length===1&&dom.formCount===1;
      if(mode==="owner"&&dom.formCount&&!single)throw new MissingEvidence("Rendered form could not be correlated to exactly one original item");
      const pending=view.pending.map(ref=>({reader,ref,answerable:single&&isDeepStrictEqual(ref,original.request)&&enabled.length>0}));
      const src=(channel,boundary,values)=>({channel,scope:interrupted.root,boundary,complete:true,values}),p=(source,k)=>({source,path:"/values/"+k});
      return {sources:{renderer:src("D",cut,{view,pending,badges:[{reader,count:dom.badgeCount}],controls:enabled.map(b=>({kind:"answer",reader,button:b}))}),
        execution:src("E",view.commit,{request:original.request,starts:view.runs.filter(id=>!view.prior.includes(id)).map(id=>({id,stage:"after-restart"}))}),
        wire:src("W",String(generations().length),{requests:generations().slice(atStop.length).map(sha256=>({sha256,stage:"view-only"}))})},
        bindings:{R:p("execution","request"),...(mode==="other"?{N:p("renderer","view/reader")}:mode==="owner"?{U:p("renderer","view/reader")}:{})},
        tables:{"D.pending":p("renderer","pending"),"D.badge":p("renderer","badges"),"D.affordance":p("renderer","controls"),
          "E.runStart":p("execution","starts"),"W.request":p("wire","requests")}};
    }};
}
