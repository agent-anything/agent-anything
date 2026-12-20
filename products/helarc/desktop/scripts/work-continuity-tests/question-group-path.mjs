import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {observedMaterialAttempts} from "./material-read-observer.mjs";
import {join} from "node:path";
import {questionCalls} from "../fixtures/reverse-question-wire.mjs";
import {hash,MissingEvidence} from "./case-kit.mjs";
import {submissionPayload} from "./owner-rig.mjs";
import {callsFromResponse,correlatedResults} from "./wire.mjs";

const ok=witness=>({status:"performed",witness});
const def=(body,stem)=>{const m=body.tools.map(t=>t.function??t).filter(d=>d.name===stem||d.name.startsWith(stem+"_"));
  if(m.length!==1)throw new MissingEvidence("Expected one original "+stem+" binding");return m[0];};
export function questionGroup(protocol,registered){
  const inputs=[["begin",["version-verification",protocol,registered?"registered-question":"ask-and-independent-read"]],
    ...(registered?[["nativeReply",["A","ask","registered"]],["awaitTaskInput",["A","registered"]],
      ["nativeReply",["A","await-ref-from-previous-result"]],["awaitWaitCall",[]]]:[["nativeReply",["A","ask-answered-and-read"]],["awaitPublished",["$Q"]]]),
    ["submit",["U","$Q","$S1","3"]],["awaitTaskInput",["A",registered?"after-wait":"after-group"]]];
  const task=registered?"Register a question about the revision, then wait for its answer.":"Ask which revision to use, and independently read the manifest.";
  let start,first,asked,afterGroup,waitResponse,afterWait,q,registeredRef,waitName;
  const pending=async(command,until)=>until("original actionable question",async()=>{
    const s=await command("snapshot");if(s.execution==="idle"||s.error)throw new MissingEvidence("Question was not published");
    return s.pending.find(i=>i.runId===start.root&&i.presentation.questions?.some(v=>v.id==="revision"));
  });
  return {inputs,cuts:registered?["registration","pending-wait","answered"]:["awaiting-answer","answered"],
    async perform(action,args,{command,until,slots}){
      if(action==="begin"){start=await command("begin",{task});first=await until("first native request",()=>slots[1]);
        assert((first.body.messages??first.body.input).some(m=>m.role==="user"&&m.content===task));return ok(start);}
      if(action==="nativeReply"&&!asked){
        if(!def(first.body,"AskUserQuestion").parameters.required?.includes("return_when"))
          return {status:"blocked",reason:"Original native input only offers the old answer contract",wireRequirement:{kind:"question_return_when_required",data:first.bytes},
            witness:{root:start.root,request:hash(first.bytes)}};
        const [ask]=questionCalls(first.body),calls=[{...ask,args:{...ask.args,return_when:registered?"registered":"answered"}}];
        if(!registered){const read=def(first.body,"Read");calls.push({name:read.name,id:"group_file",args:{
          ...Object.fromEntries((read.parameters.required??[]).map(k=>[k,null])),file_path:"manifest"}});}
        asked=await first.reply(calls);return ok(hash(asked));
      }
      if(action==="nativeReply"){
        const [out]=correlatedResults(protocol,afterGroup.body,callsFromResponse(protocol,asked));registeredRef=out.result?.value?.request_ref;
        if(typeof registeredRef!=="string"||!registeredRef)throw new MissingEvidence("No registered question reference for the wait");
        waitName=def(afterGroup.body,"AwaitUserAnswer").name;
        waitResponse=await afterGroup.reply([{id:"await_revision",name:waitName,args:{request_ref:registeredRef}}]);return ok(hash(waitResponse));
      }
      if(action==="awaitTaskInput"){
        if(args[1]==="after-wait"){afterWait=await until("successor to waiting call",()=>slots[3]);return ok(hash(afterWait.bytes));}
        afterGroup=await until("successor to original group",()=>slots[2]);return ok(hash(afterGroup.bytes));
      }
      if(action==="awaitPublished"||action==="awaitWaitCall"){
        q=await pending(command,until);
        if(action==="awaitWaitCall")await until("accepted waiting call",async()=>{
          const tree=await command("tree",{includeQuestionEvents:true});
          return tree.members[0].calls.some(c=>c.name===waitName&&c.input.request_ref===registeredRef);
        });
        return ok(q.request);
      }
      assert.equal(action,"submit");const submissionId=randomUUID();
      return ok(await command("submit",{command:{version:1,commandId:randomUUID(),runId:q.runId,kind:"interaction.submit",
        payload:{request:q.request,submissionId,payload:submissionPayload(q,submissionId,"3")}}}));
    },
    async capture(cut,command,slots,directory){
      const tree=await command("tree",{includeOperationResults:true,includeQuestionEvents:true}),member=tree.members.find(m=>m.run===start.root);
      const d=await command("snapshot"),ui=d.pending.map(i=>({ref:i.request.id,answerable:i.phase==="pending",phase:i.phase}));
      const scope=q?.request.id,records=scope?member.records.filter(r=>r.request.ref.id===scope):[],applications=records.filter(r=>r.settlement?.status==="resolved")
        .map(r=>({request:r.request.ref.id,resultRef:r.settlement.applicationValue?.request_ref??null,original:r.settlement}));
      const waitCalls=waitName?member.calls.filter(c=>c.name===waitName&&c.input.request_ref===registeredRef):[];
      const returned=waitResponse?callsFromResponse(protocol,waitResponse)[0]:null;
      const paired=returned?waitCalls.filter(c=>(protocol==="ollama.chat"?c.modelCallRef.contentBlockOrdinal:c.providerCallRef?.id)===returned.id):[];
      if(returned&&paired.length!==1)throw new MissingEvidence("Cannot pair waiting call with exactly one original local call");
      const wireResults=[], requests=slots.filter(Boolean),wireAttempts=[];
      for(const s of requests){
        if(s.response)for(const c of callsFromResponse(protocol,s.response))if(c.name===waitName)wireAttempts.push(c);
        if(!returned||s===first||s===afterGroup)continue;
        for(const m of s.body.input??s.body.messages){
          if(m.type==="function_call_output"&&m.call_id===returned.id||m.role==="tool"&&
            (protocol==="ollama.chat"?m.tool_name===waitName:m.tool_call_id===returned.id))wireResults.push({call:paired[0].modelCallRef.id,native:returned.id,raw:m});
        }
      }
      const externalReads=[];
      if(!registered&&afterGroup){
        externalReads.push(...await observedMaterialAttempts(directory,tree,"manifest"));
      }
      const src=(channel,boundary,values)=>({channel,scope:start.root,boundary,complete:true,values}),tab=(source,k)=>({source,path:"/values/"+k});
      return {sources:{execution:src("E",member.commit,{actor:member.run,scope,requests:records.map(r=>({ref:r.request.ref.id})),applications,
          notifications:member.notifications.map(row=>({request:row.source.id,original:row})),
          waits:paired.map(row=>({ref:row.modelCallRef.id,request:applications.find(a=>a.resultRef===row.input.request_ref)?.request??null,original:row}))}),
        wire:src("W",hash(requests.at(-1).bytes),{results:wireResults,polls:wireAttempts.slice(1),requests:requests.slice(registered?2:1).map(s=>({
          stage:registered?"while-wait-outstanding":"after-question",hash:hash(s.bytes)})),wait:returned?.id??null}),
        desktop:src("D",cut,{items:ui}),file:src("X",directory,{reads:externalReads})},
        bindings:{A:{source:"execution",path:"/values/actor"},...(scope?{Q:{source:"execution",path:"/values/scope"}}:{}),
          ...(returned?{wait:{source:"execution",path:"/values/waits/0/ref"}}:{})},
        tables:{"E.request":tab("execution","requests"),"E.application":tab("execution","applications"),"E.notification":tab("execution","notifications"),
          "E.waitCall":tab("execution","waits"),"W.poll":tab("wire","polls"),"W.result":tab("wire","results"),"W.request":tab("wire","requests"),
          "D.pending":tab("desktop","items"),"X.materialRead":tab("file","reads")},
        bytes:{"original-response":{channel:"W",data:asked},...(afterGroup?{"successor-request":{channel:"W",data:afterGroup.bytes}}:{}),
          ...(waitResponse?{"wait-response":{channel:"W",data:waitResponse}}:{}),...(afterWait?{"after-wait-request":{channel:"W",data:afterWait.bytes}}:{})}};
    }};
}
