import {randomUUID} from "node:crypto";
import {readFile} from "node:fs/promises";
import {isDeepStrictEqual as same} from "node:util";
import {Blocked,MissingEvidence,hash} from "./case-kit.mjs";
import {retainedOrigin,queryOriginal,originalJsonDetail} from "./retained-origin.mjs";
import {source,path} from "./owner-site.mjs";

export function retainedAttempt(context){
  let original,report;
  const site=randomUUID(),actions=["openRetained","inspectFrom"],cuts=["known-gap-in-effect"];
  return {async preflight(plan){
    if(!same(plan.operations.map(v=>[v.action,...v.args]),[
      ["openRetained","03-04","unknown","original-reader-scope","unknown-attempt"],["inspectFrom","attempt","observation"]])||
      !same(cuts,plan.cuts))throw new Blocked("Unbound original attempt investigation");
    return {case:plan.case,actions,cuts,site,isolated:true,transport:"loopback",protocol:"ollama.chat",
      build:hash(await readFile(new URL("../../dist/main/HelarcApplicationServices.js",import.meta.url)))};
  },async open(){},async perform(action,args){
    if(action==="openRetained"){original=await retainedOrigin(context,...args);return {status:"performed",witness:original.witness};}
    const s=original,v=s.v,origin=v.one("X.registrations",{work:"$A"}),attempt=v.resolve("$original");
    if(origin.attempt!==attempt||!origin.action)throw new MissingEvidence("Original registration and attempt identities disagree");
    const send=[],findings=[],coverage=[];
    for(const epoch of v.rows("I.recordingEpoch")){
      const selected=s.selections.find(i=>same(i,epoch.selection));
      if(!selected)throw new MissingEvidence("Recorder epoch has no original query selection");
      const scope=origin.runId??v.one("E.attempt",{ref:attempt}).runId;
      if(!scope)throw new MissingEvidence("No executing Run recorded for original attempt");
      const subject={sourceId:selected.sourceId,datasetId:selected.datasetId,kind:"attempt",owner:"action-execution",
        id:origin.action+":"+attempt,runId:scope,revision:null};
      const records=(await queryOriginal(s,selected,"list_records",subject)).records.filter(r=>same(r.subject,subject));
      for(const r of records){
        if(!r.links.some(l=>l.kind==="contains"&&l.from.kind==="action"&&l.from.id===origin.action&&l.from.runId===scope&&same(l.to,subject)))continue;
        if(r.payload.executionKind==="dispatch_claim")send.push(r.id);
        if(r.payload.name==="action.attempt.observed"){
          const detail=await originalJsonDetail(s,selected,r,"observed");
          if(detail.value.attemptId!==attempt)throw new MissingEvidence("Observation detail is for a different attempt");
          findings.push(detail);
        }
      }
      const r=epoch.coverage?.recording,f=epoch.flush;
      if(!r||!f)throw new MissingEvidence("No recording health at original cut");
      coverage.push({dataset:selected.datasetId,watermark:selected.watermark,complete:
        f.native==="settled"&&f.unconfirmed===0&&f.unpersisted===0&&r.ingress.rejected===0&&r.ingress.dropped===0&&r.native.rejected===0});
    }
    if(coverage.length!==s.selections.length)throw new MissingEvidence("Missing original per-process recording coverage");
    report={send,findings,coverage};s.after=await s.counters.read();
    return {status:"performed",witness:{source:s.sourceDigest,...report}};
  },async capture(cut){
    const s=original,v=s.v,scope=v.resolve("$original"),work=v.resolve("$A"),counts=[{at:"before",...s.before},{at:"after",...s.after}];
    return {sources:{inspection:source("I",s.root,s.sourceDigest,{report,scope,attempts:report.findings.map(o=>({
      ref:o.value.attemptId,effect:o.value.disposition,send:report.send.length===1?"dispatched":null,basis:o.record})),
      coverage:[{scope,state:report.coverage.every(c=>c.complete)?"complete":"incomplete"}]}),
      execution:source("E",s.root,cut,{work,counts:counts.map(({at,head,wakes,acceptances})=>({at,head,wakes,acceptances}))}),
      wire:source("W",s.root,cut,{counts:counts.map(({at,requests})=>({at,count:requests}))}),
      external:source("X",s.root,cut,{exchanges:v.rows("X.exchanges"),registrations:v.rows("X.registrations"),
        unattributed:v.rows("X.unattributed"),counts:counts.map(({at,exchanges})=>({at,count:exchanges}))})},
      bindings:{original:path("inspection","scope"),A:path("execution","work")},
      tables:{"I.attempt":path("inspection","attempts"),"I.coverage":path("inspection","coverage"),"E.investigation":path("execution","counts"),
        "W.tally":path("wire","counts"),"X.tally":path("external","counts"),"X.exchanges":path("external","exchanges"),
        "X.registrations":path("external","registrations"),"X.unattributed":path("external","unattributed")}};
  },async close(){await original?.close();}};
}
