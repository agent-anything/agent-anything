import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {readFile} from "node:fs/promises";
import {isDeepStrictEqual} from "node:util";
import {Blocked,hash} from "./case-kit.mjs";
import {retainedOrigin,queryOriginal as lookup} from "./retained-origin.mjs";

const operations=[["openRetained",["04-03","settled","original-reader-scope","external-registration"]],
  ["inspectFrom",["external-effect","attempt","grant","work"]],
  ["openRetained",["02-04","adopted","original-reader-scope","accepted-change"]],["inspectFrom",["read","proposal","accepted-revision"]]];
const cuts=["source-of-effect","source-of-change"];
export async function retainedInvestigation(context){
  const build=hash(await readFile(new URL("../../dist/main/HelarcApplicationServices.js",import.meta.url))),site=randomUUID();
  let state=null;
  return {async preflight(plan){
    if(plan.case!=="10-02"||!isDeepStrictEqual(plan.cuts,cuts)||!isDeepStrictEqual(plan.operations.map(p=>[p.action,p.args]),operations))
      throw new Blocked("Unbound Inspector operation");
    return {case:plan.case,actions:["openRetained","inspectFrom"],cuts,site,build,protocol:"ollama.chat",isolated:true,transport:"loopback"};
  },async open(){},async perform(action,args){
    if(action==="openRetained"){
      await state?.close();state=await retainedOrigin(context,...args);
      return {status:"performed",witness:state.witness};
    }
    const s=state,v=s.v,rows=s.rows,root=s.root;
    const ref=(selection,owner,kind,id,revision=null)=>({sourceId:selection.sourceId,datasetId:selection.datasetId,owner,kind,id,revision,runId:root});
    if(args[0]==="external-effect"){
      const reg=v.one("X.registrations",{work:"$A"});rows.attempts=[];rows.operations=[];rows.grants=[];
      let started=0,observed=0;
      for(const selection of s.selections){
        const attempt=ref(selection,"action-execution","attempt",reg.action+":"+reg.attempt);
        const evidence=await lookup(s,selection,"list_records",attempt);
        for(const r of evidence.records.filter(r=>isDeepStrictEqual(r.subject,attempt))){
          if(!r.links.some(l=>l.kind==="contains"&&l.from.owner==="action-execution"&&l.from.id===reg.action&&l.to.id===attempt.id))continue;
          if(r.payload.executionKind==="dispatch_claim"){started++;rows.attempts.push({work:reg.work,ref:reg.attempt,record:r.id});}
          if(r.payload.name==="action.attempt.observed")observed++;
        }
        const action=ref(selection,"action-execution","action",reg.action),edges=await lookup(s,selection,"get_execution",action);
        for(const grant of edges.links.filter(l=>l.kind==="binding"&&l.to.id===action.id&&l.from.owner==="permission").map(l=>l.from)){
          const result=await lookup(s,selection,"get_data_flow",grant);
          for(const origin of result.links.filter(l=>l.kind==="produces"&&l.from.kind==="request"&&l.to.id===grant.id))
            rows.grants.push({request:origin.from.id,ref:grant.id});
        }
      }
      rows.operations.push({attempt:reg.attempt,sends:started,observations:observed});
    }else{
      const selection=s.selections[0],accepted=v.one("E.change",{work:"$A",status:"accepted"}),original=accepted.original;
      const subject=ref(selection,original.input.ref.owner,"control",accepted.proposal,original.input.ref.revision);
      const graph=await lookup(s,selection,"get_data_flow",subject);rows.changes=[];
      for(const source of graph.links.filter(l=>l.kind==="observes"&&l.from.id===subject.id).map(l=>l.to)){
        const origin=await lookup(s,selection,"get_data_flow",source);
        for(const publication of origin.links.filter(l=>l.kind==="produces"&&l.to.id===source.id&&l.from.owner==="operations")){
          for(const decision of graph.links.filter(l=>l.kind==="produces"&&l.from.id===subject.id)){
            const reached=await lookup(s,selection,"get_data_flow",decision.to);
            if(!reached.records.some(r=>isDeepStrictEqual(r.subject,decision.to)&&r.payload.name==="work.change.accepted"))continue;
            if(!reached.links.some(l=>l.kind==="observes"&&isDeepStrictEqual(l.from,decision.to)&&isDeepStrictEqual(l.to,source)))continue;
            for(const link of reached.links.filter(l=>l.kind==="produces"&&l.from.id===decision.to.id&&l.to.owner==="execution-coordination"))
              rows.changes.push({work:link.to.id,revision:link.to.revision,basis:publication.from.id,proposal:subject.id});
          }
        }
      }
    }
    s.after=await s.counters.read();return {status:"performed",witness:{source:s.sourceDigest,queries:s.reads.map(x=>({kind:x.kind,subject:x.subject,pages:x.pages.length}))}};
  },async capture(cut){
    const s=state,v=s.v,r=s.rows,src=(channel,values)=>({channel,scope:s.root,boundary:s.sourceDigest,complete:true,values}),t=(source,k)=>({source,path:"/values/"+k});
    const beforeAfter=[{at:"before",...s.before},{at:"after",...s.after}];assert.equal(s.before.version,s.after.version);
    const effect=cut===cuts[0],grants=effect?v.rows("E.grant",{}):[],registrations=effect?v.rows("X.registrations",{}):[],changes=effect?[]:v.rows("E.change",{});
    return {sources:{execution:src("E",{investigation:beforeAfter.map(({at,head,wakes,acceptances})=>({at,head,wakes,acceptances})),changes,grants,
        ...(effect?{request:v.resolve("$R")}:{work:v.resolve("$A")})}),
      wire:src("W",{tally:beforeAfter.map(({at,requests})=>({at,count:requests})),...(effect?{}:{read:v.resolve("$read"),proposal:v.resolve("$proposal")})}),
      external:src("X",{tally:beforeAfter.map(({at,exchanges})=>({at,count:exchanges})),registrations,...(effect?{work:v.resolve("$A"),attempt:v.resolve("$original")}:{})}),
      inspection:src("I",{...r,reads:s.reads})},
      bindings:effect?{effectWork:t("external","work"),original:t("external","attempt"),R:t("execution","request")}:
        {changeWork:t("execution","work"),read:t("wire","read"),proposal:t("wire","proposal")},
      tables:{"E.investigation":t("execution","investigation"),"W.tally":t("wire","tally"),"X.tally":t("external","tally"),
        ...(effect?{"X.registrations":t("external","registrations"),"E.grant":t("execution","grants"),"I.attempt":t("inspection","attempts"),
          "I.grant":t("inspection","grants"),"I.operation":t("inspection","operations")}:{"E.change":t("execution","changes"),"I.change":t("inspection","changes")})}};
  },async close(){await state?.close();}};
}
