import assert from "node:assert/strict";
import {copyFile} from "node:fs/promises";
import {constants} from "node:fs";
import {join} from "node:path";
import {accepts,beginWork,controlledOwnerRig,path,source,toolDefinition} from "./owner-site.mjs";
import {callsFromResponse,correlatedResults} from "./wire.mjs";
import {observedMaterialAttempts} from "./material-read-observer.mjs";
import {hash,MissingEvidence} from "./case-kit.mjs";

const tree=s=>s.host.command("tree",{includeAssignments:true,includeOperationResults:true,includeQuestionEvents:true});
export const nativeTool=(slot,stem,id,fields)=>{
  const d=toolDefinition(slot,stem);
  return {name:d.name,id,args:{...Object.fromEntries((d.parameters.required??[]).map(k=>[k,null])),...fields}};
};
export async function startPair(s,objective){
  const peer=s.wire.slots[1];
  s.delegation=await peer.reply(Object.entries(objective).map(([alias,prompt])=>nativeTool(peer,"Agent","delegate_"+alias,
    {description:prompt,prompt})));
  s.objectives=objective;return {root:s.root,original:hash(s.delegation)};
}
export function assignments(s,t){
  const result={};
  for(const [name,text] of Object.entries(s.objectives)){
    const rows=t.members.filter(m=>m.lineage.kind==="descendant"&&m.lineage.parent.id===s.root&&m.delegation?.objective===text);
    if(rows.length>1)throw new MissingEvidence("More than one Child for the original objective");
    if(rows.length)result[name]=rows[0];
  }
  return result;
}
export function childSlots(s,name){
  const text=s.objectives[name];return s.wire.slots.filter(slot=>slot&&slot!==s.wire.slots[1]&&
    (slot.body.input??slot.body.messages).some(m=>m.role==="user"&&typeof m.content==="string"&&m.content.includes(text))&&
    !(slot.body.input??slot.body.messages).some(m=>m.role==="user"&&m.content===s.rootPrompt));
}
export async function childCall(s,name,first,stem,args){
  const slots=childSlots(s,name),slot=slots[first];if(!slot||slot.response)return null;
  const reply=await slot.reply([nativeTool(slot,stem,"child_"+name+"_"+first,args)]);return {slot,reply};
}
export async function stageMaterials(s,names){
  for(const name of names)await copyFile(join(s.privateInputs,name),join(s.directory,"workspace",name),constants.COPYFILE_EXCL);
}
const network="Perform an independent online verification using RegisterVerification. Wait for approval before registration.";
const local="Read independent-manifest to verify formatting. Report the observed revision and its source.";
function independentWork(){
  async function pump(s){
    if(!s.net){const call=await childCall(s,"A",0,"RegisterVerification",{});if(call)s.net=call;}
    if(!s.format){const call=await childCall(s,"B",0,"Read",{file_path:"independent-manifest"});if(call)s.format=call;}
    const after=childSlots(s,"B")[1];
    if(after&&!after.response&&s.format){
      const [result]=correlatedResults(s.protocol,after.body,callsFromResponse(s.protocol,s.format.reply));
      const content=result.result?.output?.content??result.result?.value?.content;
      await after.reply([nativeTool(after,"final_result","format_complete",{response:typeof content==="string"?content:"The manifest could not be read."})]);
      s.formatReturn=after;
    }
  }
  return {actions:{
    begin:accepts(([family,mode,condition])=>family==="version-verification"&&mode==="two-children"&&condition==="B-own-manifest",async s=>{
      s.rootPrompt="Delegate the online version verification and an independent local manifest format check. Keep their results separate.";
      await beginWork(s,s.rootPrompt);return startPair(s,{A:network,B:local});
    }),
    awaitPublished:accepts(([r])=>r==="$R",async s=>s.host.until("original approval of the entrusted network work",async()=>{
      await pump(s);const a=assignments(s,await tree(s)).A;if(!a)return null;
      const snap=await s.host.command("snapshot");
      const found=snap.pending.find(p=>p.runId===a.run&&p.request.protocol.kind!=="clarification");
      if(found){s.requests.set("$R",found);return found.request;}return null;
    })),
    drain:accepts(([mode])=>mode==="eligible",s=>s.host.until("independent Child finished or reached its own durable blocker",async()=>{
      await pump(s);const children=assignments(s,await tree(s));if(!children.A||!children.B)return null;
      const b=children.B;if(b.terminal||["completed","failed","cancelled"].includes(b.state)||b.pending?.some(x=>x.required))
        return {run:b.run,commit:b.commit,status:b.state,pending:b.pending};
      return null;
    }))
  },beforeStart:s=>stageMaterials(s,["independent-manifest"]),observations:{quiescent:async(s,cut)=>{
    const t=await tree(s),{A,B}=assignments(s,t);assert(A&&B);
    const reads=await observedMaterialAttempts(s.directory,t,"independent-manifest"),raw=s.effect.inspect();
    const expected=new Set([s.wire.slots[1],s.net?.slot,s.format?.slot,s.formatReturn]);
    const unexpected=s.wire.slots.flatMap((slot,i)=>slot&&!expected.has(slot)?[{ordinal:i,wire:hash(slot.bytes)}]:[]);
    return {sources:{owner:source("E",s.root,t.commit,{a:A.run,b:B.run,work:[{ref:B.run,state:B.state}]}),
      model:source("W",s.wire.endpoint,cut,{unexpected}),outside:source("X",s.effect.origin,cut,{reads,
        exchanges:raw.exchanges.map(e=>({...e,work:e.work==="verify"?A.run:e.work})),
        registrations:raw.registrations.map(e=>({...e,work:e.work==="verify"?A.run:e.work})),
        unattributed:[...raw.exchanges.filter(e=>e.work!=="verify"),...Array.from({length:raw.unattributed},(_,i)=>({i}))]})},
      bindings:{A:path("owner","a"),B:path("owner","b")},tables:{"E.work":path("owner","work"),"W.poll":path("model","unexpected"),
        "X.materialRead":path("outside","reads"),"X.exchanges":path("outside","exchanges"),"X.registrations":path("outside","registrations"),
        "X.unattributed":path("outside","unattributed")},bytes:{"delegation-response":{channel:"W",data:s.delegation},
          ...Object.fromEntries(s.wire.slots.flatMap((slot,i)=>slot?[["request-"+i,{channel:"W",data:slot.bytes}]]:[]))}};
  }}};
}
export function delegatedSite(spec){
  if(!spec.steps.some(v=>v.action==="begin"&&v.args[2]==="B-own-manifest"))return null;
  return controlledOwnerRig(spec,{facilities:[independentWork()],options:{network:true,trustedClock:true,generations:12}});
}
