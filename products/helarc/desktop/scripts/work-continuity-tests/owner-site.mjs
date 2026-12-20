import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {mkdir,readFile,writeFile} from "node:fs/promises";
import {dirname,join} from "node:path";
import {openRegistrationPeer} from "@agent-anything/test-support/registration-peer";
import {Blocked,MissingEvidence,hash} from "./case-kit.mjs";
import {productHost} from "./product-host-session.mjs";
import {openLoopbackModel} from "./loopback-model.mjs";
import {deadline,instant} from "./materials.mjs";
import {submissionPayload} from "./owner-rig.mjs";

// No facility can advance an assertion or create an execution receipt. Its
// result is the owner's reply or a snapshot with an explicit observation boundary.
export function controlledOwnerRig(spec,{protocol="ollama.chat",facilities=[],options={}}){
  const handlers=new Map(),observations=new Map(),siteId=randomUUID();
  const state={spec,protocol,processes:[],requests:new Map(),submissions:new Map(),recordings:new Map()};
  const actionFor=(action,args)=>{
    const matches=(handlers.get(action)??[]).filter(fn=>fn.accepts?.(args)!==false);
    if(matches.length!==1)throw new Blocked((matches.length?"Ambiguous":"No")+" facility for "+JSON.stringify({action,args}));
    return matches[0];
  };
  for(const facility of facilities){
    for(const [name,fn] of Object.entries(facility.actions??{})){
      if(!handlers.has(name))handlers.set(name,[]);
      handlers.get(name).push(fn);
    }
    for(const [cut,fn] of Object.entries(facility.observations??{})){
      if(!observations.has(cut))observations.set(cut,[]);
      observations.get(cut).push(fn);
    }
  }
  if(handlers.has("recoverOriginal")&&!observations.has("recovered"))observations.set("recovered",[s=>{
    const pair=s.processes.slice(-2);
    if(pair.length!==2||pair[0].stage!=="cut"||pair[1].stage!=="restored")
      throw new MissingEvidence("Missing original and restored process pair");
    return {sources:{process:source("E",s.root,pair[0].durableHead,{pair,history:[...s.processes]})},
      tables:{"E.process":path("process","pair")},bindings:{}};
  }]);
  return {
    async preflight(plan){
      if(plan.case!==spec.id)throw new Blocked("Wrong site composition");
      for(const op of plan.operations)actionFor(op.action,op.args);
      for(const cut of plan.cuts)if(!observations.has(cut))throw new Blocked("No source reader for "+cut);
      return {case:spec.id,site:siteId,build:hash(await readFile(new URL("../../dist/main/HelarcApplicationServices.js",import.meta.url))),
        transport:"loopback",protocol,isolated:true,actions:[...handlers.keys()],cuts:[...observations.keys()]};
    },
    async open(_,inputs){
      state.directory=join(dirname(inputs.privateInputs),"product");state.privateInputs=inputs.privateInputs;
      await mkdir(state.directory);await mkdir(join(state.directory,"workspace"));
      if(options.network){
        state.effect=await openRegistrationPeer(join(state.directory,"effects.sqlite"));
        await writeFile(join(state.directory,"network-binding.json"),JSON.stringify({origin:state.effect.origin,deadlineAt:deadline}),{flag:"wx"});
      }
      if(options.trustedClock)await writeFile(join(state.directory,"receipt-clock.json"),JSON.stringify({initial:instant("T-10s")}),{flag:"wx"});
      state.wire=await openLoopbackModel(state.directory,protocol,{maxGenerations:options.generations??6,maxMeasurements:options.measurements??8});
      state.host=productHost(state.directory,state.wire.endpoint,protocol,state.wire.failure);
      for(const f of facilities)await f.beforeStart?.(state);
      state.host.launch("work-continuity-driver");
    },
    async perform(action,args){const fn=actionFor(action,args);
      const result=await fn(state,...args);if(result==null)throw new MissingEvidence("No owner witness for "+action);
      return result.status==="blocked"&&result.wireRequirement?result:{status:"performed",witness:result};},
    async capture(cut){
      const observation={sources:{},bindings:{},tables:{},bytes:{}};
      for(const observe of observations.get(cut)){
        const part=await observe(state,cut);
        for(const [field,entries] of Object.entries(part)){
          if(!Object.hasOwn(observation,field))throw new MissingEvidence("Unknown evidence section "+field);
          for(const [key,v] of Object.entries(entries)){
            if(Object.hasOwn(observation[field],key))throw new MissingEvidence("Two sources claimed "+field+"."+key);
            observation[field][key]=v;
          }
        }
      }
      if(spec.steps.some(step=>step.cut===cut&&step.checks.some(check=>check.sourceFact))){
        const epoch=await originalRecordingCut(state);
        observation.sources.retainedRecording=source("I",state.root,epoch.head,{root:state.root,
          selections:[...state.recordings.values()].map(v=>v.selection),epochs:[...state.recordings.values()]});
        observation.bindings.sourceRoot=path("retainedRecording","root");
        observation.bindings.sourceRecordings=path("retainedRecording","selections");
        observation.tables["I.recordingEpoch"]=path("retainedRecording","epochs");
      }
      return observation;
    },
    async close(){
      const failures=[];for(const fn of [()=>state.host?.close(),...facilities.map(f=>()=>f.close?.(state)).reverse(),
        ()=>state.wire?.close(),()=>state.effect?.close()]){
        try{await fn();}catch(e){failures.push(e);}
      }
      if(failures.length)throw new AggregateError(failures,"Controlled work site did not close cleanly");
    }};
}
export const accepts=(predicate,fn)=>Object.assign(fn,{accepts:predicate});
export async function beginWork(s,text){
  s.started=await s.host.command("begin",{task:text});s.root=s.started.root;
  const slot=await s.host.until("original model request",()=>s.wire.slots[1]);
  assert((slot.body.input??slot.body.messages).some(m=>m.role==="user"&&m.content===text));
  return {root:s.root,request:hash(slot.bytes)};
}
export function toolDefinition(slot,stem){
  const defs=slot.body.tools.map(t=>t.function??t).filter(t=>t.name===stem||t.name.startsWith(stem+"_"));
  if(defs.length!==1)throw new MissingEvidence("No unique original "+stem+" definition");return defs[0];
}
export async function awaitItem(s,alias,predicate){
  const item=await s.host.until("publication of "+alias,async()=>{
    const snap=await s.host.command("snapshot"),matches=snap.pending.filter(predicate);
    if(matches.length>1)throw new MissingEvidence("Ambiguous published item "+alias);
    if(!matches.length&&(snap.error||snap.execution==="idle"))throw new MissingEvidence("Work ended before publication of "+alias);
    return matches[0];
  });
  s.requests.set(alias,item);return item;
}
export async function submitOriginal(s,user,alias,key,answer){
  assert.equal(user,"U");const item=s.requests.get(alias);assert(item);
  assert(!s.submissions.has(key));const submissionId=randomUUID();s.submissions.set(key,submissionId);
  const receipt=await s.host.command("submit",{command:{version:1,commandId:randomUUID(),kind:"interaction.submit",runId:item.runId,
    payload:{request:item.request,submissionId,payload:submissionPayload(item,submissionId,answer)}}});
  return {receipt,submissionId,request:item.request};
}
export const restartActions={
  async stopAtDurableCut(s){
    if(s.spec.steps.some(step=>step.checks?.some(c=>c.sourceFact)))await originalRecordingCut(s);
    const receipt=await s.host.interrupt();s.processes.push({stage:"cut",...receipt});return receipt;
  },
  async recoverOriginal(s){s.host.launch("work-continuity-resume");
    if(s.holdNextNativeTask)await s.host.command("native-task-fence");
    const receipt=await s.host.command("resume-original",{holdDispatch:s.holdDispatch===true,observeRejection:true});
    s.processes.push({stage:"restored",...receipt});return receipt;}
};
async function originalRecordingCut(s){
  const cut=await s.host.command("recording-cut");
  if(cut.root!==s.root||!cut.selection?.datasetId||!Number.isSafeInteger(cut.selection.watermark))
    throw new MissingEvidence("Original process did not supply a recording boundary");
  s.recordings.set(cut.selection.datasetId,cut);return cut;
}
export const source=(channel,scope,boundary,values)=>({channel,scope,boundary,complete:true,values});
export const path=(source,key)=>({source,path:"/values/"+key});
