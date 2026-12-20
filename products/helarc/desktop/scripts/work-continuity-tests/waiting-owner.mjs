import assert from "node:assert/strict";
import {isDeepStrictEqual as same} from "node:util";
import {accepts,awaitItem,beginWork,controlledOwnerRig,path,source,submitOriginal,toolDefinition} from "./owner-site.mjs";
import {Blocked,hash,MissingEvidence} from "./case-kit.mjs";
import {instant} from "./materials.mjs";

export function createWaitingRig(spec){
  const actions={
    begin:accepts(([kind,mode])=>kind==="version-verification"&&["clarification","only-synchronous-write"].includes(mode),async(s,_,mode)=>{
      s.question=mode==="clarification";
      const start=await beginWork(s,s.question?"Ask which revision to verify. Wait for my choice.":"Register the verification at the configured peer; obtain approval before writing.");
      const slot=s.wire.slots[1],def=toolDefinition(slot,s.question?"AskUserQuestion":"RegisterVerification");
      s.call=def.name;
      await slot.reply([{name:def.name,id:"initial_work",args:s.question?{
        ...(def.parameters.required?.includes("return_when")?{return_when:"answered"}:{}),
        questions:[{id:"revision",prompt:"Which revision should be verified?",options:["2","3"].map(label=>({label,description:"Revision "+label})),allow_multiple:false}]
      }:{}}]);return start;
    }),
    awaitPublished:async(s,alias)=>(await awaitItem(s,alias,i=>i.runId===s.root&&(s.question?
      i.presentation.questions?.some(q=>q.id==="revision"):i.presentation.category==="networkAccess"&&i.presentation.payload.port===Number(new URL(s.effect.origin).port)))).request,
    remind:async(s,alias)=>{
      const {runId,request}=s.requests.get(alias),receipt=await s.host.command("remind",{target:{runId,request}});
      if(receipt.status!=="offered"||!same(receipt.request,request))throw new Blocked("Original reminder was not offered: "+receipt.status);
      return receipt;
    },
    clock:async(s,when)=>{const result=await s.host.command("clock",{at:instant(when)});s.now=result.at;return result;},
    submit:submitOriginal,
    drain:accepts(([kind])=>kind==="eligible",async s=>{
      const {runId,request}=[...s.requests.values()][0],target={runId,request};
      return s.host.until("owner has considered eligible work",async()=>{
        const schedule=await s.host.command("schedule",{operation:"inspect",target});
        if(schedule.deadline&&Date.parse(schedule.deadline)<=Date.parse(s.now??instant("T-10s")))await s.host.command("schedule",{operation:"expire",target});
        if(schedule.interpretation)await s.host.command("schedule",{operation:"interpret",target});
        const tree=await s.host.command("tree"),row=tree.members.find(m=>m.run===runId)?.records.find(r=>same(r.request.ref,request));
        return row&&(!s.submissions.size||row.settlement||s.wire.slots[2])?{schedule,head:tree.commit}:null;
      });
    })
  };
  async function observe(s){
    const tree=await s.host.command("tree",{includeAuthority:true,includeQuestionEvents:true}),snap=await s.host.command("snapshot");
    const m=tree.members.find(m=>m.run===s.root);if(!m)throw new MissingEvidence("Missing original execution head");
    const item=[...s.requests.values()][0],log=s.effect.inspect(),alias=s.question?"Q":"R";
    const rows=m.records.map(r=>({ref:r.request.ref,expiresAt:r.request.expiresAt,state:snap.pending.some(p=>p.phase==="pending"&&same(p.request,r.request.ref))?"answerable":r.settlement?.status??r.status}));
    const applied=m.records.filter(r=>r.settlement?.status==="resolved").map(r=>({request:r.request.ref,submission:r.submission?.submissionId,
      value:r.settlement.applicationValue?.answers?.[0]?.text??r.settlement.applicationValue?.answers?.[0]?.selected_labels?.[0]??null,original:r.settlement}));
    const after=s.wire.slots.slice(2).filter(Boolean);
    const actualCall=JSON.parse(s.wire.slots[1].response).message.tool_calls[0].function;assert.equal(actualCall.name,s.call);
    const key={response:hash(s.wire.slots[1].response),index:actualCall.index};
    const resultRows=after.flatMap(slot=>slot.body.messages.filter(msg=>msg.role==="tool").map(msg=>({
      call:msg.tool_name===s.call?key:msg.tool_name??null,original:msg})));
    const target=item.request.subject.id;
    return {sources:{execution:source("E",s.root,m.commit,{ref:item.request,action:target,requests:rows,
      resolutions:m.records.filter(r=>r.settlement).map(r=>({request:r.request.ref,original:r.settlement})),applications:applied,
      grants:m.coverage,delegations:tree.members.filter(v=>v.run!==s.root).map(v=>({run:v.run,commit:v.commit}))}),
      desktop:source("D",s.root,m.commit,{pending:snap.pending.map(p=>({ref:p.request,answerable:p.phase==="pending"})),submissions:Object.fromEntries(s.submissions)}),
      wire:source("W",s.root,hash(s.wire.slots[1].response),{key,results:resultRows,requests:after.map(slot=>({stage:"after-write-call",hash:hash(slot.bytes)}))}),
      external:source("X",s.effect.origin,m.commit,{exchanges:log.exchanges.map(v=>({...v,work:target})),registrations:log.registrations.map(v=>({...v,work:target})),
        unattributed:Array.from({length:log.unattributed},(_,i)=>({i}))})},
      bindings:{[alias]:path("execution","ref"),A:path("execution","action"),write:path("wire","key"),
        ...Object.fromEntries([...s.submissions.keys()].map(k=>[k.slice(1),path("desktop","submissions/"+k)]))},
      tables:{"E.request":path("execution","requests"),"E.resolution":path("execution","resolutions"),"E.application":path("execution","applications"),
        "E.grant":path("execution","grants"),"E.delegation":path("execution","delegations"),"W.request":path("wire","requests"),"W.result":path("wire","results"),
        "D.pending":path("desktop","pending"),"X.exchanges":path("external","exchanges"),"X.registrations":path("external","registrations"),"X.unattributed":path("external","unattributed")},
      bytes:{"original-request":{channel:"W",data:s.wire.slots[1].bytes},"original-response":{channel:"W",data:s.wire.slots[1].response},
        ...Object.fromEntries(after.map((slot,i)=>["next-request-"+i,{channel:"W",data:slot.bytes}]))}};
  }
  return controlledOwnerRig(spec,{options:{trustedClock:true,network:true},facilities:[{actions,observations:{"still-open":observe,answered:observe,"blocked-call":observe}}]});
}
