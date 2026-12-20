import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { InspectionRecorder } from "../../dist/recording/index.js";
import { InspectionQueryService } from "../../dist/query/index.js";
import { ExecutionFlowInspectionAdapter,RunExecutionInspectionAdapter } from "../../dist/adapters/index.js";
import { inspectionLink } from "../../dist/adapters/ProviderInspectionAdapter.js";
import { createExecutionFlowDefinition, ExecutionFlowPath } from "@agent-anything/observability/execution-flow";

const cleanups: (()=>Promise<void>)[]=[];
afterEach(async()=>{for(const cleanup of cleanups.splice(0).reverse()) await cleanup();});
async function fixture(name="Investigation") {
  const directory=mkdtempSync(join(tmpdir(),"inspection-investigation-"));
  cleanups.push(async()=>{if(!relative(tmpdir(),resolve(directory)).startsWith("inspection-investigation-"))throw new Error("Invalid cleanup target");rmSync(directory,{recursive:true,force:true});});
  const recorder=await InspectionRecorder.create({root:directory,application:"test",name,policy:{revision:"test",enabled:true,definition:true,agent:true,provider:true,execution:true}});
  const query=new InspectionQueryService(directory);cleanups.push(async()=>query.close());cleanups.push(async()=>recorder.flush(true));
  const snapshot=async()=>{await recorder.flush();return(await query.query({kind:"get_snapshot",sourceId:recorder.source.sourceId,datasetId:recorder.manifest.datasetId})).selection!;};
  return{recorder,query,snapshot};
}

describe("Investigation read projections",()=>{
  it("Inspector contract input only: follows the original model call, owner revision and entrusted executor without packing all relations in one event",async()=>{
    const {recorder:r,query,snapshot}=await fixture("Inspector contract input only");
    const adapter=new RunExecutionInspectionAdapter(r),parent="parent",child="child",works=Array.from({length:96},(_,i)=>({run:{id:parent},id:"work-"+i,revision:"1"}));
    const fact=(id:string)=>({owner:"evidence-owner",kind:"published",id,revision:"1"});
    const call={owner:"runtime",kind:"model_call",id:"original-call",revision:"original-binding"},first=works[0]!;
    adapter.observe({kind:"work_arrangement",runId:child,occurredAt:null,sequence:1,entry:{kind:"entrusted",
      origin:{work:first,condition:fact("condition")},actionId:"network-action",execution:{executorRunId:child,relationId:"delegated",parentRunActionId:"parent-action"}}});
    adapter.observe({kind:"work_arrangement",runId:parent,occurredAt:null,sequence:2,entry:{kind:"proposal",runId:parent,
      input:{ref:call,replacement:call,replace:[first,...works.slice(1)],preserve:[],constraints:[],evidence:[fact("read")]},
      assessment:null,result:{kind:"not_accepted",reason:"replacement_basis_unconfirmed",decision:fact("decision"),basis:[call]}}});
    const s=await snapshot(),execution=async(subject:ReturnType<typeof r.ref>)=>(await query.query({...s,kind:"get_execution",subject})).graph!.links;
    const p=r.ref("runtime","control",call.id,parent,call.revision);
    const projection=await query.query({...s,kind:"get_data_flow",subject:p});
    expect(projection.records.flatMap(record=>record.links)).toContainEqual(expect.objectContaining({kind:"trigger",from:r.ref("runtime","call",call.id,parent),to:p}));
    expect(projection.graph?.links).toEqual(expect.arrayContaining([expect.objectContaining({kind:"observes",from:p}),expect.objectContaining({kind:"produces",from:p})]));
    const work=(w:typeof first)=>r.ref("execution-coordination","event",w.id,parent,w.revision);
    expect(await execution(work(first))).toEqual(expect.arrayContaining([expect.objectContaining({from:r.ref("action-execution","action","network-action",child)}),
      expect.objectContaining({from:r.ref("runtime","action","parent-action",parent)})]));
    expect(await execution(work(works.at(-1)!))).toContainEqual(expect.objectContaining({kind:"binding",from:work(works.at(-1)!)}));
    expect(await execution(r.ref("execution-coordination","event",first.id,child,first.revision))).toEqual([]);
  });
  it("Inspector contract input only: a supporting read is not a proposal or an accepted work revision",async()=>{
    const {recorder:r,query,snapshot}=await fixture("Inspector contract input only");
    const run="contract-input-run";
    const read=r.ref("material","event","read",run);
    const proposal=r.ref("task-decision","control","propose-change",run);
    const revision=r.ref("execution-coordinator","event","work-A",run,"2");
    const later=r.ref("execution-coordinator","event","work-A",run,"3");
    const event=(name:string)=>({kind:"event" as const,name,sequence:null,code:null});
    r.offer({id:"read-1",subject:read,occurredAt:null,payload:event("material.read")});
    const onlyRead=await snapshot();
    const get=(selection:typeof onlyRead,subject:typeof read)=>query.query({...selection,kind:"get_data_flow",subject});
    expect((await get(onlyRead,read)).graph?.links).toEqual([]);
    r.offer({id:"proposal-1",subject:proposal,occurredAt:null,payload:event("work.change.proposed"),
      links:[inspectionLink("observes",proposal,read)]});
    const onlyProposed=await snapshot();
    expect((await get(onlyProposed,proposal)).graph?.nodes.map(n=>n.subject.id).sort()).toEqual([proposal.id,read.id].sort());
    expect((await query.query({...onlyProposed,kind:"get_subject",subject:revision})).limitations).toContain("not_observed");
    r.offer({id:"decision-1",subject:revision,occurredAt:null,payload:event("work.change.accepted"),
      links:[inspectionLink("produces",proposal,revision)]});
    const accepted=await snapshot();
    expect((await get(accepted,revision)).graph?.links).toMatchObject([{kind:"produces",from:proposal,to:revision}]);
    expect((await get(accepted,proposal)).graph?.links).toHaveLength(2);
    expect((await get(accepted,read)).graph?.links).toMatchObject([{kind:"observes",from:proposal,to:read}]);
    expect((await get(accepted,later)).graph?.links).toEqual([]);
    expect((await get(onlyProposed,proposal)).graph?.links).toHaveLength(1);
  });
  it("Inspector contract input only: a child report link identifies its recipient, not receipt or access to unpublished detail",async()=>{
    const {recorder:r,query,snapshot}=await fixture("Inspector contract input only");
    const report=r.ref("child","artifact","approved-report","child","1");
    const detail=r.ref("child","artifact","private-detail","child","1");
    const intended=r.ref("parent","event","report-reception","parent");
    const sibling=r.ref("sibling","event","report-reception","sibling");
    const event=(name:string)=>({kind:"event" as const,name,sequence:null,code:null});
    r.offer({id:"publication",subject:report,occurredAt:null,payload:event("publication"),
      links:[inspectionLink("delivers",report,intended)]});
    const before=await snapshot();
    const graph=async(scope:typeof before,subject:typeof report)=>(await query.query({...scope,kind:"get_data_flow",subject})).graph!;
    const first=await graph(before,report);
    expect(first.links).toMatchObject([{kind:"delivers",from:report,to:intended}]);
    expect(first.nodes.find(n=>n.subject.id===intended.id)).toMatchObject({record:null,availability:"not_observed"});
    expect((await graph(before,sibling)).links).toEqual([]);
    expect((await graph(before,detail)).nodes).toEqual([]);
    r.offer({id:"original-receipt",subject:intended,occurredAt:null,payload:event("acceptance")});
    const after=await snapshot();
    expect((await graph(after,report)).nodes.find(n=>n.subject.id===intended.id)).toMatchObject({availability:"present",record:{id:"original-receipt"}});
    expect((await graph(after,sibling)).nodes).toEqual([]);
    expect((await graph(before,report)).nodes.find(n=>n.subject.id===intended.id)?.availability).toBe("not_observed");
  });
  it("pages exact request context evidence without leaking another request or crossing its watermark", async () => {
    const {recorder:r,query,snapshot}=await fixture();
    const request=r.ref("model-interaction","request","q","root"), other=r.ref("model-interaction","request","other","child");
    for (const [index,target] of [request, request, other].entries()) {
      const subject=r.ref("model-interaction","contribution",`selection-${index}`,target.runId);
      r.offer({id:`context-${index}`,subject,occurredAt:null,payload:{kind:"working_selection",requestId:target.id,sectionId:`source-${index}`,position:index,digest:`digest-${index}`,
        representation:"exact",obligationCount:1,relationshipCount:0,protection:["first_delivery"]},links:[inspectionLink("includes",subject,target)]});
    }
    const scope=await snapshot();
    const first=await query.query({...scope,kind:"get_context_evidence",subject:request,limit:1});
    expect(first.records.map(record=>record.id)).toEqual(["context-0"]);
    const next=await query.query({...scope,kind:"get_context_evidence",subject:request,limit:1,after:String(first.next)});
    expect(next.records.map(record=>record.id)).toEqual(["context-1"]);
    expect(next.next).toBeNull();
    await expect(query.query({...scope,kind:"get_context_evidence",subject:other,after:String(first.next)})).rejects.toThrow("inspection_cursor_invalid");
    r.offer({id:"later",subject:request,occurredAt:null,payload:{kind:"event",name:"context_assessment.generation_bound",sequence:null,code:null},links:[inspectionLink("observes",other,request)]});
    await snapshot();
    expect((await query.query({...scope,kind:"get_context_evidence",subject:request})).records).toHaveLength(2);
  });
  it("retains transport material after dense bindings and follows explicit Call execution relationships",async()=>{
    const {recorder:r,query,snapshot}=await fixture();
    const request=r.ref("model-interaction","request","request","root");
    r.offer({subject:request,occurredAt:null,payload:{kind:"request",purpose:"controller",providerId:"test",model:"model",compositionId:null,messageCount:1,toolCount:70}});
    for(let i=0;i<70;i++)r.offer({subject:r.ref("tools","definition",`tool-${i}`,null,"1"),occurredAt:null,payload:{kind:"event",name:"binding",sequence:null,code:null},links:[inspectionLink("binding",r.ref("tools","definition",`tool-${i}`,null,"1"),request)]});
    const attempt=r.ref("provider","provider-attempt","http","root");
    for(const phase of ["started","settled"] as const)r.offer({subject:attempt,occurredAt:null,payload:{kind:"transport",phase,requestId:"request",providerId:"test",method:"POST",endpoint:"https://provider.test/chat",httpStatus:phase==="settled"?200:null,status:phase==="settled"?"succeeded":"started",code:null,encodedBytes:2},links:[inspectionLink("contains",request,attempt)],contents:[{name:phase==="started"?"Encoded request body":"Decoded response",class:"provider",stage:phase,mediaType:"application/json",value:{}}]});
    const call=r.ref("runtime","call","call","root");
    const action=r.ref("runtime","action","run-action","root");
    const prepared=r.ref("action-execution","action","prepared","root");
    r.offer({subject:call,occurredAt:null,payload:{kind:"event",name:"model.call",sequence:null,code:null},links:[inspectionLink("materializes",call,action)]});
    r.offer({subject:prepared,occurredAt:null,payload:{kind:"execution",phase:"settled",executionKind:"action",status:"failed",code:"command_failed",effectCertainty:null},links:[inspectionLink("materializes",action,prepared)]});
    const scope=await snapshot();
    const requests=(await query.query({...scope,kind:"get_model_request",runId:"root"})).summaries!;
    expect(requests[0]!.relatedRecords.flatMap(record=>record.contents.map(content=>content.name))).toEqual(expect.arrayContaining(["Encoded request body","Decoded response"]));
    const calls=(await query.query({...scope,kind:"get_execution",runId:"root"})).summaries!;
    expect(calls[0]!.relatedRecords.some(record=>record.subject.id==="prepared" && record.payload.kind==="execution" && record.payload.status==="failed")).toBe(true);
    expect(calls[0]!.links.some(link=>link.from.id==="run-action" && link.to.id==="prepared")).toBe(true);
  });
  it("keeps initial and latest Run material without burying input bindings in intermediate snapshots",async()=>{
    const {recorder:r,query,snapshot}=await fixture();
    const run=r.ref("runtime","run","root","root");
    for(let revision=0;revision<70;revision++) {
      r.offer({subject:run,occurredAt:null,payload:{kind:"snapshot",status:revision===69?"completed":"running",revision,agentId:"agent",parentRunId:null,taskId:"task"},
        contents:[{name:"Run snapshot",class:"agent",stage:"committed",mediaType:"application/json",value:{revision}}],
        links:[inspectionLink("contains",run,r.ref("runtime","turn",`turn-${revision}`,"root"))],
      });
      if(revision===35) r.offer({subject:run,occurredAt:null,payload:{kind:"event",name:"middle",sequence:null,code:null}});
    }
    const input=r.ref("runtime","contribution","input","root","1");
    r.offer({subject:input,occurredAt:null,payload:{kind:"event",name:"Run input",sequence:null,code:null},
      links:[inspectionLink("binding",input,run)],contents:[{name:"Run input",class:"agent",stage:"bound",mediaType:"application/json",value:{task:"task"}}]});
    const scope=await snapshot();
    const summary=(await query.query({...scope,kind:"list_runs"})).summaries![0]!;
    expect(summary.facts.filter(r=>r.payload.kind==="snapshot").map(r=>r.payload.kind==="snapshot"?r.payload.revision:null)).toEqual([0,69]);
    expect(summary.facts.some(r=>r.payload.kind==="event" && r.payload.name==="middle")).toBe(true);
    expect(summary.relatedRecords.some(r=>r.subject.id==="input" && r.contents[0]?.name==="Run input")).toBe(true);
    expect(summary.limited).toBe(true);
  });
  it("scopes summaries by recorded descendants and rejects cross-scope cursors",async()=>{
    const {recorder:r,query,snapshot}=await fixture();
    for(const [id,parent] of [["root",null],["child","root"],["nested","child"],["other",null]] as const) {
      r.offer({subject:r.ref("runtime","run",id,id),occurredAt:null,payload:{kind:"snapshot",status:"running",revision:1,agentId:"agent",parentRunId:parent,taskId:id}});
      const request=r.ref("model-interaction","request","request-"+id,id);
      r.offer({subject:request,occurredAt:null,payload:{kind:"request",purpose:"controller",providerId:"test",model:"model",compositionId:null,messageCount:1,toolCount:0},links:[inspectionLink("produces",r.ref("runtime","run",id,id),request)]});
    }
    const scope=await snapshot();
    const root=await query.query({...scope,kind:"get_model_request",runId:"root"});
    expect(root.summaries?.map(s=>s.subject.runId)).toEqual(["root"]);
    const graph=await query.query({...scope,kind:"get_data_flow",runId:"root",includeDescendants:true});
    expect(new Set(graph.graph!.nodes.map(node=>node.subject.runId))).toEqual(new Set(["root","child","nested"]));
    expect((await query.query({...scope,kind:"list_runs",runId:"child",includeDescendants:true})).records.map(record=>record.subject.id)).toEqual(["child","nested"]);
    const page=await query.query({...scope,kind:"get_model_request",runId:"root",includeDescendants:true,limit:1});
    const second=await query.query({...scope,kind:"get_model_request",runId:"root",includeDescendants:true,after:String(page.next),limit:10});
    expect(second.summaries?.map(s=>s.subject.runId)).toEqual(["child","nested"]);
    await expect(query.query({...scope,kind:"get_model_request",runId:"child",includeDescendants:true,after:String(page.next)})).rejects.toThrow("inspection_cursor_invalid");
    await expect(query.query({...scope,kind:"get_model_request",runId:"root",after:String(page.next)})).rejects.toThrow("inspection_cursor_invalid");
  });
  it("pairs interval endpoints across pages without treating settlement as success",async()=>{
    const {recorder:r,query,snapshot}=await fixture();
    const first=r.ref("provider","provider-attempt","a","root");const second=r.ref("provider","provider-attempt","b","root");
    const offer=(id:string,subject:typeof first,phase:"started"|"settled",time:string,status:string|null)=>r.offer({id,subject,occurredAt:time,payload:{kind:"interval",activity:"provider",clock:"one",phase,status}});
    offer("a-start",first,"started","2026-09-14T00:00:00Z",null);
    offer("b-start",second,"started","2026-09-14T00:00:01Z",null);
    const open=await snapshot();
    offer("a-end",first,"settled","2026-09-14T00:00:03Z","failed");offer("b-end",second,"settled","2026-09-14T00:00:04Z","succeeded");
    const scope=await snapshot();
    const page=await query.query({...scope,kind:"get_timeline",runId:"root",limit:1});
    expect(page.intervals).toMatchObject([{startRecordId:"a-start",endRecordId:"a-end",status:"failed"}]);
    expect((await query.query({...open,kind:"get_timeline",runId:"root",limit:1})).intervals[0]?.endRecordId).toBeNull();
    const rest=await query.query({...scope,kind:"get_timeline",runId:"root",limit:1,after:String(page.next)});
    expect(rest.intervals[0]?.startRecordId).toBe("b-start");
    const range=await query.query({...scope,kind:"get_timeline",runId:"root",from:"2026-09-14T00:00:02Z",to:"2026-09-14T00:00:02Z"});
    expect(range.intervals).toHaveLength(2);
  });
  it("summarizes closed occurrences on a one-entry page and resolves actual caller ancestry",async()=>{
    const {recorder,query,snapshot}=await fixture();
    const definition=createExecutionFlowDefinition({owner:"test",id:"flow",revision:"1",label:"Flow",description:"Test",steps:[{id:"step",label:"Step",kind:"entry",checks:["check"]}],transitions:[{id:"again",from:"step",to:"step",label:"Repeat"}],entryStepIds:["step"],exitStepIds:["step"]});
    const observer=new ExecutionFlowInspectionAdapter(recorder);
    const root=new ExecutionFlowPath(definition,{observer},"root");const first=root.advance("step");first.check("check","not_satisfied");
    const child=new ExecutionFlowPath(definition,root.callContext,"child");child.advance("step");child.close("returned");root.advance("step");root.close("returned");
    const scope=await snapshot();
    const page=await query.query({...scope,kind:"list_flow_occurrences",runId:"root",invocationId:root.ref.invocationId,limit:1});
    expect(page.flow?.occurrences).toMatchObject([{disposition:"returned",checkCount:1,issueCount:1,branch:"step"}]);
    const read=await query.query({...scope,kind:"get_execution_flow",runId:"child",invocationId:child.ref.invocationId});
    expect(read.flow?.ancestry?.[0]?.subject.id).toBe(first.ref.stepExecutionId);
  });
  it("seeks native categories before paging and returns the original binding independently",async()=>{
    const {recorder:r,query,snapshot}=await fixture();
    const subject=r.ref("protocol-execution","model-activity","native","root");
    r.offer({subject,occurredAt:null,payload:{kind:"native_interaction",protocol:"openai.responses",protocolRevision:"1",interpretation:"openai.responses.adapter",interpretationRevision:"1",purpose:"task",recipientId:"root",compositionDigest:"digest",model:"model"}});
    for(let i=0;i<130;i++)r.offer({subject,occurredAt:null,payload:{kind:"native_fact",category:i<128?"event":"purpose_accepted",nativeType:"fact",nativeId:null,operationId:null,position:null,status:null,origin:"import",limitation:null,details:[]}});
    const scope=await snapshot();
    const page=await query.query({...scope,kind:"get_native_interaction",subject,nativeCategories:["purpose_accepted"],limit:1});
    expect(page.records).toHaveLength(1);expect(page.records[0]?.payload).toMatchObject({category:"purpose_accepted"});
    expect(page.relatedRecords?.[0]?.payload.kind).toBe("native_interaction");expect(page.readWork?.bodyReads).toBe(0);expect(page.next).not.toBeNull();
    const second=await query.query({...scope,kind:"get_native_interaction",subject,nativeCategories:["purpose_accepted"],limit:1,after:String(page.next)});
    expect(second.records).toHaveLength(1);expect(second.next).toBeNull();
    await expect(query.query({...scope,kind:"get_native_interaction",subject,nativeCategories:["event"],after:String(page.next)})).rejects.toThrow("inspection_cursor_invalid");
  });
  it("uses structural call labels without reading protected bodies",async()=>{
    const {recorder:r,query,snapshot}=await fixture();
    const call=r.ref("runtime","call","call","root");
    r.offer({subject:call,occurredAt:null,payload:{kind:"call",name:"Read",ordinal:0,origin:"model"},contents:[{name:"Model call",stage:"decoded",class:"provider",mediaType:"application/json",value:{name:"Read",modelCallRef:{id:"call"}}}]});
    const scope=await snapshot();
    expect((await query.query({...scope,kind:"get_execution",runId:"root"})).summaries?.[0]?.label).toBe("Read");
    r.setPolicy({revision:"off",enabled:true,definition:true,agent:true,provider:false,execution:true});await r.flush();
    expect((await query.query({...scope,kind:"get_execution",runId:"root"})).summaries?.[0]?.label).toBe("Read");
  });
});
