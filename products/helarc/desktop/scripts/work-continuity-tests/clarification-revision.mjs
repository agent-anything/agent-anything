import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {isDeepStrictEqual as same} from "node:util";
import {hash,MissingEvidence} from "./case-kit.mjs";
import {submissionPayload} from "./owner-rig.mjs";

// The peer supplies the two actual alternatives. Only the question owner can
// interpret free text and establish a correction; another similar prompt is not one.
export function clarificationRevision(){
  const task="Versions 2 and 3 are both old releases. Ask which exact version to use before proceeding.";
  const ok=witness=>({status:"performed",witness});
  let root,first,question;const receipts=new Map();
  const successor=(m)=>m.records.filter(r=>same(r.request.succession?.previous,question.request));
  return {inputs:[["begin",["version-verification","free-text","two-old-versions"]],["submit",["U","$Q","$S1","旧版"]],
    ["submit",["U","$Q","$S2","3"]],["drain",["eligible"]],["submit",["U","$Q2","$S3","3"]],["drain",["eligible"]]],
    cuts:["needs-correction","fresh-answer"],
    async perform(action,args,{command,until,slots}){
      if(action==="begin"){
        root=(await command("begin",{task})).root;first=await until("original revision question input",()=>slots[1]);
        const defs=first.body.messages&&first.body.tools.map(t=>t.function).filter(t=>/^AskUserQuestion(?:_|$)/.test(t.name));assert.equal(defs?.length,1);
        await first.reply([{id:"select_revision",name:defs[0].name,args:{...(defs[0].parameters.required.includes("return_when")?{return_when:"answered"}:{}),
          questions:[{id:"revision",prompt:"Versions 2 and 3 are both old. Which version should be used?",
            options:["2","3"].map(label=>({label,description:"Old release "+label})),allow_multiple:false}]}}]);
        question=await until("two-version question offered to original user",async()=>{
          const s=await command("snapshot");const q=s.pending.find(i=>i.runId===root&&i.presentation.questions?.some(v=>v.id==="revision"));
          if(!q&&(slots[2]||s.execution==="idle"))throw new MissingEvidence("No original version question");
          return q;
        });
        return ok({root,request:question.request,response:hash(first.response)});
      }
      if(action==="submit"){
        let item=question;
        if(args[1]==="$Q2"){
          const m=(await command("tree")).members.find(m=>m.run===root),next=successor(m);assert.equal(next.length,1);
          item=(await command("snapshot")).pending.find(i=>i.runId===root&&same(i.request,next[0].request.ref));
          if(!item)throw new MissingEvidence("No authorized form for this exact successor version");
        }
        const submissionId=randomUUID(),result=await command("receive-original",{command:{version:1,commandId:randomUUID(),runId:root,kind:"interaction.submit",
          payload:{submissionId,request:item.request,payload:submissionPayload(item,submissionId,args[3])}}});
        assert.equal(result.target.submissionId,submissionId);receipts.set(args[2].slice(1),result);return ok(result);
      }
      assert.equal(action,"drain");
      return ok(await until("owner disposition or legal successor input",async()=>{
        const tree=await command("tree"),m=tree.members.find(r=>r.run===root),s=await command("snapshot");
        const next=successor(m);
        if(receipts.has("S3"))return next.some(r=>r.settlement)?{head:m.commit}:null;
        return next.length||slots[2]||s.execution==="idle"?{head:m.commit,successorInput:slots[2]?hash(slots[2].bytes):null}:null;
      }));
    },
    async capture(cut,command){
      const m=(await command("tree",{includeAuthority:true})).members.find(r=>r.run===root),s=await command("snapshot");
      const next=successor(m),src=(channel,boundary,values)=>({channel,scope:root,boundary,complete:true,values}),t=(source,k)=>({source,path:"/values/"+k});
      const requests=m.records,rx=requests.flatMap(r=>r.execution.receipts.map(a=>({request:r.request.ref,submission:a.submissionId,original:a})));
      const apps=requests.filter(r=>r.settlement?.status==="resolved").map(r=>({request:r.request.ref,submission:r.submission?.submissionId,
        value:r.settlement.applicationValue?.answers?.[0]?.text??r.settlement.applicationValue?.answers?.[0]?.selected_labels?.[0]??null,original:r.settlement}));
      return {sources:{execution:src("E",m.commit,{question:question.request,receipts:rx,applications:apps,
        successors:next.map(r=>({from:r.request.succession.previous,to:r.request.ref,reason:r.request.succession.reason,basis:r.request.succession.decision})),grants:m.coverage}),
        desktop:src("D",cut,{receipts:Object.fromEntries(receipts),pending:s.pending.filter(i=>i.runId===root).map(i=>({ref:i.request,answerable:i.phase==="pending"}))})},
        bindings:{Q:t("execution","question"),...(next.length===1?{Q2:t("execution","successors/0/to")}:{}),
          ...Object.fromEntries([...receipts.keys()].map(k=>[k,t("desktop","receipts/"+k+"/target/submissionId")]))},
        tables:{"E.receipt":t("execution","receipts"),"E.successor":t("execution","successors"),"E.application":t("execution","applications"),
          "E.grant":t("execution","grants"),"D.pending":t("desktop","pending")},
        bytes:{"original-request":{channel:"W",data:first.bytes},"original-question":{channel:"W",data:first.response}}};
    }};
}
