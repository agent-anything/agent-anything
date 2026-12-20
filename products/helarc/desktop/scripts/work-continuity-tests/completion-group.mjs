import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {hash,MissingEvidence} from "./case-kit.mjs";
import {callsFromResponse} from "./wire.mjs";
import {submissionPayload} from "./owner-rig.mjs";

export function completionGroup(protocol){
  const task="Determine which revision the user means. The user's answer is required before completion.";
  let root,first,original,q,ask,final;const ok=witness=>({status:"performed",witness});
  return {inputs:[["begin",["version-verification",protocol,"must-await"]],["nativeReply",["A","ask-and-final"]],["awaitPublished",["$Q"]],
    ["submit",["U","$Q","$S1","3"]],["drain",["eligible"]]],cuts:["still-open","settled"],
    async perform(action,_args,{command,until,slots}){
      if(action==="begin"){root=(await command("begin",{task})).root;first=await until("original native request",()=>slots[1]);return ok({root,input:hash(first.bytes)});}
      if(action==="nativeReply"){
        const defs=first.body.tools.map(t=>t.function??t),question=defs.find(d=>/^AskUserQuestion(?:_|$)/.test(d.name)),end=defs.find(d=>d.name==="final_result");
        if(!question||!end)throw new MissingEvidence("Missing question or completion binding on original request");
        const args={questions:[{id:"revision",prompt:"Which revision?",options:[{label:"3",description:"Revision 3"}],allow_multiple:false}]};
        if(question.parameters.properties.return_when)args.return_when="answered";
        original=await first.reply([{name:question.name,id:"required_revision",args},{name:end.name,id:"ending",args:{
          ...Object.fromEntries((end.parameters.required??[]).map(k=>[k,null])),response:"Proposed completion."}}]);
        [ask,final]=callsFromResponse(protocol,original);return ok(hash(original));
      }
      if(action==="awaitPublished"){
        q=await until("published original question",async()=>{const s=await command("snapshot"),item=s.pending.find(i=>i.runId===root&&i.presentation.questions?.some(v=>v.id==="revision"));
          if(!item&&(slots[2]||s.execution==="idle"))throw new MissingEvidence("Original group ended before publishing its question");return item;});
        return ok(q.request);
      }
      if(action==="submit"){const submissionId=randomUUID();return ok(await command("submit",{command:{version:1,commandId:randomUUID(),kind:"interaction.submit",runId:root,
        payload:{submissionId,request:q.request,payload:submissionPayload(q,submissionId,"3")}}}));}
      assert.equal(action,"drain");
      return ok(await until("settled group or next decision",async()=>{const s=await command("snapshot");return slots[2]?hash(slots[2].bytes):s.execution==="idle"?s:null;}));
    },
    async capture(cut,command,slots){
      const tree=await command("tree",{includeQuestionEvents:true,includeOperationResults:true}),m=tree.members.find(v=>v.run===root);
      const snap=await command("snapshot"),rec=m.records.find(r=>r.request.ref.id===q.request.id);
      if(!rec)throw new MissingEvidence("Original question missing from owner checkpoint");
      const ref=k=>protocol==="ollama.chat"?k.modelCallRef.contentBlockOrdinal:k.providerCallRef?.id;
      const active=m.decision,source=active?.source;
      const held=source?.kind==="model_call"&&m.calls.some(c=>c.name===final.name&&ref(c)===final.id&&c.modelCallRef.id===source.modelCallRef.id);
      const questionCall=m.calls.find(c=>c.name===ask.name&&ref(c)===ask.id&&c.modelCallRef.providerRequestId===source?.modelCallRef?.providerRequestId);
      const openGroup=held&&questionCall&&active.status==="active"&&active.calls.some(({call,settlementItemId})=>
        call.id===questionCall.modelCallRef.id&&settlementItemId===null);
      const refused=m.settlements.find(s=>s.name===final.name&&ref(s)===final.id&&s.settlement!=="succeeded");
      const candidates=[];
      if(refused)candidates.push({call:final.id,state:"not_accepted",decision:refused.modelCallRef.id,unfulfilled:refused.sourceRefs?.find(r=>r.id===q.request.id)?.id??null,original:refused});
      else if(held&&openGroup)candidates.push({call:final.id,state:"undecided",group:active.turn.id,original:active});
      const results=slots.slice(2).filter(Boolean).flatMap(s=>(s.body.messages??s.body.input).filter(v=>
        v.type==="function_call_output"&&v.call_id===ask.id||v.role==="tool"&&(protocol==="ollama.chat"?v.tool_name===ask.name:v.tool_call_id===ask.id)).map(v=>({call:ask.id,original:v})));
      const questionResults=m.settlements.filter(s=>s.name===ask.name&&ref(s)===ask.id),questionSettlements=[];
      for(const x of questionResults){
        const isOriginal=x.sourceRefs?.some(r=>r.id===q.request.id)||x.content?.value?.request_ref===rec.settlement?.applicationValue?.request_ref&&
          typeof x.content?.value?.request_ref==="string"||x.content?.request?.id===q.request.id;
        questionSettlements.push({call:ask.id,request:isOriginal?q.request.id:null,original:x});
      }
      const src=(channel,boundary,values)=>({channel,scope:root,boundary,complete:true,values}),t=(source,k)=>({source,path:"/values/"+k});
      return {sources:{execution:src("E",m.commit,{root,request:q.request.id,candidates,active,groups:openGroup?[{ref:active.turn.id,state:"open"}]:[],
          endings:m.endings.map(r=>({work:m.run,original:r})),applications:rec.settlement?.status==="resolved"?[{request:q.request.id,original:rec.settlement}]:[],settlements:questionSettlements}),
        wire:src("W",hash(original),{ask:ask.id,final:final.id,results}),desktop:src("D",cut,{items:snap.pending.map(i=>({ref:i.request.id,answerable:i.phase==="pending"}))})},
        bindings:{Q:{source:"execution",path:"/values/request"},A:{source:"execution",path:"/values/root"},ask:{source:"wire",path:"/values/ask"},final:{source:"wire",path:"/values/final"}},
        tables:{"D.pending":t("desktop","items"),"E.group":t("execution","groups"),"E.candidate":t("execution","candidates"),"E.normalEnd":t("execution","endings"),
          "E.settlement":t("execution","settlements"),"E.application":t("execution","applications"),"W.result":t("wire","results")},
        bytes:{"original-request":{channel:"W",data:first.bytes},"original-response":{channel:"W",data:original},
          ...(slots[2]?{"successor-request":{channel:"W",data:slots[2].bytes}}:{})}};
    }};
}
