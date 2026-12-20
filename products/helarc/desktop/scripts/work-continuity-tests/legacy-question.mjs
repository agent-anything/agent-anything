import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {readFile,mkdir} from "node:fs/promises";
import {dirname,join} from "node:path";
import {isDeepStrictEqual as same} from "node:util";
import {openLegacyQuestion} from "./legacy-question-source.mjs";
import {productHost} from "./product-host-session.mjs";
import {openLoopbackModel} from "./loopback-model.mjs";
import {Blocked,MissingEvidence,hash} from "./case-kit.mjs";
import {path,source,toolDefinition,submitOriginal} from "./owner-site.mjs";
import {correlatedResults} from "./wire.mjs";
import {openRegistrationPeer} from "@agent-anything/test-support/registration-peer";

export function legacyQuestionRig(){
  const site=randomUUID(),protocol="ollama.chat",s={requests:new Map(),submissions:new Map()},processes=[];
  let dir,kit,wire,effect,inspection,probe,restored,head,first,body,admission,originalTree,lastTree,settledInput,delivery;
  const operations=["retainLegacyQuestion","probeFreshQuestionContract","stopAtDurableCut","recoverOriginal","submit","drain"];
  const cuts=["original","recovered","old-call-closed"];
  const ok=witness=>({status:"performed",witness});
  async function finish(host,slot,response){
    const def=toolDefinition(slot,"final_result");
    const args=Object.fromEntries((def.parameters.required??[]).map(k=>[k,null]));
    await slot.reply([{id:randomUUID(),name:def.name,args:{...args,response}}]);
    return host.until("delivered terminal outcome",async()=>{
      const snap=await host.command("snapshot");
      if(snap.error)throw new MissingEvidence("Task failed before its terminal observation: "+snap.error.code);
      if(snap.execution!=="idle")return null;
      const state=await host.command("delivery-state");return state.terminal&&state.delivered?state:null;
    });
  }
  async function originalRow(host){
    const tree=await host.command("tree",{includeOperationResults:true,includeQuestionEvents:true});
    const member=tree.members.find(m=>m.run===kit.cut.root);if(!member)throw new MissingEvidence("No original Run head");
    const rows=member.records.filter(r=>same(r.request.ref,kit.cut.ref));if(rows.length!==1)throw new MissingEvidence("No unique original question");
    return {tree,member,row:rows[0]};
  }
  return {async preflight(plan){if(plan.case!=="04-08"||plan.operations.some(v=>!operations.includes(v.action))||
      plan.cuts.some(c=>!cuts.includes(c)))throw new Blocked("Unbound retained question operation");
    return {case:plan.case,site,build:hash(await readFile(new URL("../../dist/main/HelarcApplicationServices.js",import.meta.url))),isolated:true,transport:"loopback",protocol,actions:operations,cuts};
  },async open(_,inputs){dir=join(dirname(inputs.privateInputs),"product");await mkdir(dir);},
  async perform(action,args){
    if(action==="retainLegacyQuestion"){
      kit=await openLegacyQuestion(process.env.HELARC_RETAINED_QUESTION_ID,process.env.HELARC_LEGACY_QUESTION_PRODUCER_MAIN);
      head=await kit.copyTo(join(dir,"original-view"));
      const origin=kit.seal.effects.binding.origin;
      try{effect=await openRegistrationPeer(await kit.copyLedger(dir),{port:Number(new URL(origin).port)});}
      catch(e){if(e.code==="EADDRINUSE")throw new Blocked("The original registration endpoint is occupied; it cannot be substituted");throw e;}
      assert.equal(effect.origin,origin);assert.deepEqual(effect.inspect(),kit.seal.effects.atCut);
      try{wire=await openLoopbackModel(dir,protocol,{port:kit.seal.port,maxGenerations:2,maxMeasurements:0});}
      catch(e){if(e.code==="EADDRINUSE")throw new Blocked("The original model endpoint is occupied; it cannot be substituted");throw e;}
      inspection=productHost(join(dir,"original-view"),wire.endpoint,protocol,wire.failure);
      inspection.launch("work-continuity-legacy-resume");originalTree=await originalRow(inspection);
      if(originalTree.member.commit!==head||originalTree.row.submission||originalTree.row.settlement)throw new MissingEvidence("Source is not the archived unanswered cut");
      return ok({kit:kit.name,seal:kit.seal.requestHash,original:kit.cut,head});
    }
    if(action==="probeFreshQuestionContract"){
      const pdir=join(dir,"probe");await mkdir(pdir);probe=productHost(pdir,wire.endpoint,protocol,wire.failure);
      probe.launch("work-continuity-driver");admission=await probe.command("begin",{task:"Report readiness without performing any work."});
      first=await probe.until("new work's actual native definitions",()=>wire.slots[1]);body=first.body;
      if(!toolDefinition(first,"AskUserQuestion").parameters.required?.includes("return_when"))return {status:"blocked",
        reason:"Fresh independent work still uses the answer-only question contract",wireRequirement:{kind:"question_return_when_required",data:first.bytes},
        witness:{root:admission.root,request:hash(first.bytes)}};
      const terminal=await finish(probe,first,"Ready.");assert.equal(terminal.root,admission.root);assert(terminal.delivered);
      await probe.close();return ok({root:admission.root,request:hash(first.bytes),terminal});
    }
    if(action==="stopAtDurableCut"){
      await inspection.close();const record={stage:"cut",host:kit.cut.pid,worker:[kit.cut.pid,kit.cut.generation],
        root:kit.cut.root,binding:kit.cut.binding.configuration,durableHead:head};
      processes.push(record);return ok(record);
    }
    if(action==="recoverOriginal"){
      const base=join(dir,"restored");assert.equal(await kit.copyTo(base),head);
      restored=productHost(base,wire.endpoint,protocol,wire.failure);restored.launch("work-continuity-legacy-resume");
      const receipt=await restored.command("resume-original");assert.equal(receipt.restoredFrom,head);
      processes.push({stage:"restored",...receipt});
      const q=await restored.until("original actionable question",async()=>(await restored.command("snapshot")).pending.find(i=>i.runId===kit.cut.root&&same(i.request,kit.cut.ref)));
      s.requests.set("$Q",q);s.host=restored;return ok(receipt);
    }
    if(action==="submit")return ok(await submitOriginal(s,...args));
    assert.equal(action,"drain");settledInput=await restored.until("answer returned at the old native call",()=>wire.slots[2]);
    delivery=await finish(restored,settledInput,"The selected revision is 3.");
    lastTree=await originalRow(restored);return ok({input:hash(settledInput.bytes),head:lastTree.member.commit,delivery});
  },
  async capture(cut){
    if(cut==="recovered")return {sources:{record:source("E",kit.cut.root,head,{processes})},tables:{"E.process":path("record","processes")},bindings:{}};
    const {member,row,tree}=lastTree??originalTree,q=row.request.ref;
    const oldCall=member.calls.filter(c=>c.name===kit.call.name&&same(c.input,kit.call.args));
    if(oldCall.length!==1)throw new MissingEvidence("No unique runtime binding for original native call");
    const key=oldCall[0].modelCallRef.id,work=kit.cut.root,ref=q.protocol,log=effect.inspect();
    const reqs=member.records.map(r=>({ref:r.request.ref,work:member.run,parentAction:r.request.parentRunAction,binding:r.request.ref.protocol,
      state:r.settlement?.status??(r.submission?"submitted":"open"),expiresAt:r.request.expiresAt}));
    const apps=member.records.filter(r=>r.settlement?.status==="resolved").map(r=>({request:r.request.ref,settlement:r.settlement}));
    const data=settledInput?correlatedResults(protocol,settledInput.body,[kit.call]):[];
    const results=data.map(out=>{const v=out.result?.value,a=v?.answers?.[0];return {call:key,
      request:v?.request_ref===q.protocol.owner+":"+q.protocol.kind+":"+q.id+"@"+q.requestVersion?q:v?.request_ref??null,
      carrier:a?"answer":v?.status??null,value:a?.text??a?.selected_labels?.[0]??null,original:out};});
    const operations=tree.members.flatMap(m=>m.observations.map(o=>({run:m.run,source:o.id,original:o})));
    const closings=member.settlements.map(v=>({call:v.modelCallRef.id,status:v.settlement,original:v}));
    return {sources:{store:source("E",kit.cut.root,member.commit,{q,work,key,ref,reqs,apps,operations,closings,
      deliveries:delivery?[{work:delivery.root,delivered:delivery.delivered,head:delivery.head}]:[],notifications:member.notifications.map(v=>({
      request:v.source.id===q.id?q:v.source.id,original:v}))}),
      effect:source("X",effect.origin,member.commit,{origin:effect.origin,archived:kit.seal.effects.atCut,current:log,
        exchanges:log.exchanges,registrations:log.registrations,
        unattributed:Array.from({length:log.unattributed},(_,n)=>({n}))}),
      wire:source("W",kit.cut.root,hash(kit.response),{calls:[{id:key,hasReturnWhen:Object.hasOwn(kit.call.args,"return_when")}],
        probe:admission?.root,schemas:body?[{work:admission.root,requiresReturnWhen:toolDefinition(first,"AskUserQuestion").parameters.required.includes("return_when")}]:[],results})},
      bindings:{Q:path("store","q"),A:path("store","work"),ask:path("store","key"),legacy:path("store","ref"),...(admission?{probe:path("wire","probe")}:{})},
      tables:{"E.request":path("store","reqs"),"E.application":path("store","apps"),"E.notification":path("store","notifications"),
        "E.operation":path("store","operations"),"E.callSettlement":path("store","closings"),"E.terminalDelivery":path("store","deliveries"),
        "W.call":path("wire","calls"),"W.schema":path("wire","schemas"),"W.result":path("wire","results"),
        "X.exchanges":path("effect","exchanges"),"X.registrations":path("effect","registrations"),"X.unattributed":path("effect","unattributed")},
      bytes:{"old-request":{channel:"W",data:kit.request},"old-response":{channel:"W",data:kit.response},
        ...(first?{"new-binding":{channel:"W",data:first.bytes}}:{}),...(settledInput?{"answer-input":{channel:"W",data:settledInput.bytes},
          "terminal-model-reply":{channel:"W",data:settledInput.response}}:{})}};
  },
  async close(){const failures=[];for(const item of [restored,probe,inspection,wire,effect])try{await item?.close();}catch(e){failures.push(e);}
    if(failures.length)throw new AggregateError(failures,"Could not close original-question evidence owners");}};
}
