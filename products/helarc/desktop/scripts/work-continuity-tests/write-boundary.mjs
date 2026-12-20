import assert from "node:assert/strict";
import {callsFromResponse} from "./wire.mjs";
import {MissingEvidence,hash} from "./case-kit.mjs";

export function captureWriteBoundary({cut,tree,pending,protocol,originalResponse,requests,peer,root}){
  const calls=callsFromResponse(protocol,originalResponse);
  assert.equal(calls.length,1);const [call]=calls;
  const member=tree.members.find(m=>m.run===root);
  const item=member?.records.find(r=>r.request.ref.id===pending.request.id);
  if(!item)throw new MissingEvidence("No original approval in durable root");
  const nativeResults=[];
  for(const {body} of requests.slice(1)){
    for(const m of body.input??body.messages){
      if(protocol==="openai.responses" && m.type==="function_call_output")nativeResults.push({call:m.call_id,output:m.output});
      if(protocol==="deepseek.chat-completions" && m.role==="tool")nativeResults.push({call:m.tool_call_id,output:m.content});
      if(protocol==="ollama.chat" && m.role==="tool" && m.tool_name===call.name)nativeResults.push({call:call.id,output:m.content});
    }
  }
  const settlements=member.settlements.filter(r=>r.name===call.name).map(r=>{
    if(protocol!=="ollama.chat" && r.providerCallRef?.id!==call.id)throw new MissingEvidence("Product settlement names another original call");
    const observations=member.observations.map(o=>o.payload.result).filter(o=>r.sourceRefs.some(s=>s.id===o.ref.id));
    if(observations.length!==1 || typeof observations[0].metadata.completionExtent!=="string")
      throw new MissingEvidence("No attributable operation completion extent");
    return {call:call.id,status:r.settlement,completion:observations[0].metadata.completionExtent,result:r,operation:observations[0].ref};
  });
  const x=peer.inspect(),after=cut==="denied";
  const ep=new URL("/registrations/verify",peer.origin);
  const source=(channel,boundary,values)=>({channel,scope:root,boundary,complete:true,values});
  const table=(source,name)=>({source,path:"/values/"+name});
  return {sources:{
    execution:source("E",member.commit,{settlements,original:item.request.ref}),
    exchange:source("W",hash(requests.at(-1).bytes),{calls,results:nativeResults,requests:requests.slice(1).map(r=>({
      stage:after?"after-denial":"after-write-call",digest:hash(r.bytes)}))}),
    external:source("X",ep.href,{work:ep.pathname.split("/").at(-1),exchanges:x.exchanges,registrations:x.registrations,
      unattributed:Array.from({length:x.unattributed},(_,index)=>({index}))})},
    tables:{"W.request":table("exchange","requests"),"W.result":table("exchange","results"),"E.settlement":table("execution","settlements"),
      "X.registrations":table("external","registrations"),"X.exchanges":table("external","exchanges"),"X.unattributed":table("external","unattributed")},
    bindings:{write:{source:"exchange",path:"/values/calls/0/id"},A:{source:"external",path:"/values/work"}},
    bytes:{"original-response":{channel:"W",data:originalResponse},...(requests[1]?{"successor-request":{channel:"W",data:requests[1].bytes}}:{})}};
}
