const assert=require("node:assert/strict");
const {isDeepStrictEqual:same}=require("node:util");


// Observe the handles the product actually binds, including read-only recovered handles.
// An investigation does not create a Run or attach a substitute semantic owner.
exports.open=store=>{
  const handles=new Map();
  return {bind(ports){handles.set(ports.runId,ports);},close(){handles.clear();},
    async operate(root,cmd){
      const {operation,runId,input}=cmd,t=await store.readRunTree(root);
      const m=t?.members.find(m=>m.head.state.run.id===runId);assert(m,"Scope is outside the original Run tree");
      const h=handles.get(runId),r=h?.retainedWork;
      const originalRequest=q=>{const row=m.head.control.interactions.records.find(v=>same(v.request.ref,q));
        assert(row,"The exact requested Interaction is not present in the original owner commit");return row;};
      let evidence;
      switch(operation){
        case "publication":{
          const transfers=m.head.control.descendantTransfers.filter(v=>v.childRunId===input.child);
          assert(transfers.length<=1);
          evidence=transfers[0]?.result?.publication??null;break;}
        case "answer":originalRequest(input);evidence=r?await r.answerDelivery(input):originalRequest(input).answerDelivery??null;break;
        case "reconcile-answer":originalRequest(input);assert(h?.answerDeliveries);evidence=await h.answerDeliveries.reconcile(input);break;
        case "review":originalRequest(input);assert(r);evidence=await r.review(input);break;
        case "request-review":originalRequest(input.request);assert(h?.interactionReviews);evidence=await h.interactionReviews.accept(input);break;
        case "publish-review":originalRequest(input);assert(h?.interactionReviews);evidence=await h.interactionReviews.publish(input);break;
        case "reconcile-review":originalRequest(input);assert(h?.interactionReviews);evidence=await h.interactionReviews.reconcile(input);break;
        case "register-dependency":assert(h?.workDependencies);evidence=await h.workDependencies.register(input);break;
        case "observe-condition":assert(h?.workDependencies);evidence=await h.workDependencies.observe(input);break;
        case "dependencies":assert(r);evidence=await r.dependencies(input.query,input.page);break;
        case "condition":assert(r);evidence=await r.condition(input);break;
        default:throw Error("Unknown original-owner operation: "+operation);
      }
      const head=await store.readRunControl(runId);
      return {runId,observedFrom:m.head.id,head:head.commitId,operation,evidence};
    }};
};
