import assert from "node:assert/strict";
import {readFile,readdir} from "node:fs/promises";
import {join} from "node:path";
import {questionCalls,task,answerFor,pairs} from "../fixtures/reverse-question-wire.mjs";
import {byId} from "./catalog.mjs";
import {recordCase} from "./record.mjs";
import {callsFromResponse} from "./wire.mjs";
import {MissingEvidence,runCase,hash,required} from "./case-kit.mjs";

// Imports a real formal driver's preserved site. Nothing here submits an answer or runs a model.
export async function importPairedSite(protocol,directory,output){
  const c=required(byId.get("07-03/"+protocol),"unknown paired protocol");
  const generations=(await readdir(directory)).filter(s=>/^generation-\d+\.request$/.test(s)).sort();
  assert.deepEqual(generations,["generation-1.request","generation-2.request"],"unexpected additional task request or missing capture");
  const load=async name=>{try{return await readFile(join(directory,name));}catch(e){throw new MissingEvidence(name+": "+e.message);}};
  const [sourceBytes,questions,request,response,successor]=await Promise.all([
    "paired-source.json","questions.json","generation-1.request","generation-1.response","generation-2.request",
  ].map(load));
  const s=JSON.parse(sourceBytes),refs=JSON.parse(questions),body=JSON.parse(request);
  assert.equal(s.protocol,protocol);assert(s.root&&s.configuration?.id&&s.configuration.revision);
  assert.match(s.build,/^[0-9a-f]{64}$/);assert(s.hostPid>0&&Number.isInteger(s.workerGeneration));
  const input=body.messages??body.input;
  const wireCalls=callsFromResponse(protocol,response);
  const keys=new Map([["$Q","revision"],["$colour","colour"]]);
  const digest=hash(sourceBytes);let submitted=0;
  const driver={
    async preflight(){return {case:c.id,cuts:["correlated"],actions:["begin","nativeReply","awaitPublished","submit","awaitTaskInput"],
      isolated:true,transport:"loopback",protocol,site:s.root,build:s.build};},async open(){},async close(){},
    async perform(action,args){
      let witness;
      if(action==="begin"){assert.equal(body.model,"controlled");assert(input.some(x=>x.role==="user"&&x.content===task));witness={request:hash(request),configuration:s.configuration};}
      else if(action==="nativeReply"){const original=questionCalls(body).map((c,i)=>({...c,id:protocol==="ollama.chat"?i:c.id}));
        assert.deepEqual(wireCalls,original);witness=hash(response);}
      else if(action==="awaitPublished"){assert.equal(Object.keys(refs).length,2);assert.notEqual(refs.revision.id,refs.colour.id);
        for(const ref of Object.values(refs))assert(s.records.some(r=>r.request.ref.id===ref.id));
        witness={refs,source:digest};}
      else if(action==="submit"){const key=keys.get(args[1]),r=s.submissions[submitted++];
        assert.deepEqual(r.ref,refs[key]);assert.equal(r.status,"handled");const p=pairs.find(([id])=>id===key);
        assert.equal(args[3],p[2]);assert.deepEqual(r.payload.answers,answerFor(p));
        const matches=s.records.filter(x=>x.request.ref.id===r.ref.id);assert.equal(matches.length,1);
        assert.equal(matches[0].submission.submissionId,r.submissionId);witness={ref:r.ref,submissionId:r.submissionId,source:digest};}
      else if(action==="awaitTaskInput"){assert.equal(submitted,2);assert.equal(JSON.parse(successor).model,"controlled");witness=hash(successor);}
      else throw Error("unimplemented paired operation "+action);
      return {status:"performed",witness};
    },
    async capture(){
      assert.equal(s.records.length,2);
      for(const r of s.records){assert.equal(r.settlement.status,"resolved");
        assert.equal(r.execution.receipts.filter(e=>e.status==="accepted_for_resolution").length,1);}
      const i=key=>s.records.findIndex(r=>r.request.ref.id===refs[key].id);
      return {sources:{sqlite:{channel:"E",scope:s.root,boundary:"settled tree, host "+s.hostPid+", worker "+s.workerGeneration,
        complete:true,values:s.records}},bindings:Object.fromEntries([...keys].map(([alias,key])=>[alias.slice(1),{source:"sqlite",path:"/values/"+i(key)+"/request/ref/id"}])),
        tables:{"E.application":{source:"sqlite",path:"/values",columns:{request:"/request/ref/id",resultRef:"/settlement/applicationValue/request_ref"}}},
        bytes:{"original-response":{channel:"W",data:response},"successor-request":{channel:"W",data:successor},
          "first-request":{channel:"W",data:request},"original-host-records":{channel:"E",data:sourceBytes}}};
    }
  };
  const recorder=await recordCase(c,driver,output);
  return {...await runCase(c,recorder),recording:recorder.dir};
}

