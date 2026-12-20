import assert from "node:assert/strict";
import {createServer} from "node:http";
import {productHost} from "./product-host-session.mjs";
import {openLoopbackModel} from "./loopback-model.mjs";
import {randomUUID} from "node:crypto";
import {mkdir,readFile,writeFile} from "node:fs/promises";
import {dirname,join} from "node:path";
import {isDeepStrictEqual} from "node:util";
import {launchQuestionHost} from "../fixtures/launch-question-host.mjs";
import {task,pairs,questionCalls} from "../fixtures/reverse-question-wire.mjs";
import {submissionPayload} from "./owner-rig.mjs";
import {Blocked,MissingEvidence,hash} from "./case-kit.mjs";
import {openRegistrationPeer} from "@agent-anything/test-support/registration-peer";
import {captureWriteBoundary} from "./write-boundary.mjs";
import {createDeadlinePath} from "./deadline-path.mjs";
import {createSubmissionPath} from "./submission-path.mjs";
import {createWindowRace} from "./window-race.mjs";
import {createReceiptRecovery} from "./received-recovery.mjs";
import {createGrantRecovery} from "./grant-recovery.mjs";
import {createEffectRecovery} from "./effect-recovery.mjs";
import {delegatedChange} from "./delegated-change-path.mjs";
import {questionGroup} from "./question-group-path.mjs";
import {completionGroup} from "./completion-group.mjs";
import {retainedInvestigation} from "./retained-investigation.mjs";
import {clarificationRevision} from "./clarification-revision.mjs";
import {renderedRace} from "./rendered-race.mjs";
import {renderedReceipt} from "./rendered-receipt.mjs";
import {ingressCoverage} from "./ingress-coverage.mjs";
import {coldView} from "./cold-view.mjs";
import {deadline,instant} from "./materials.mjs";

const paths={"openai.responses":"/v1/responses","ollama.chat":"/api/chat","deepseek.chat-completions":"/chat/completions"};
const performed=witness=>({status:"performed",witness});

export async function createRig(id,context){
  if(id==="10-02")return retainedInvestigation(context);
  const [family,variant]=id.split("/"),timed=["01-02","01-03/at","01-03/after"].includes(id);
  const submission=["01-04","01-07"].includes(id)?createSubmissionPath(id):null;
  const race=["01-05","01-06"].includes(id)?createWindowRace(id==="01-05"):null,restart=id==="04-01"?createReceiptRecovery():null;
  const grantRecovery=id==="04-02"?createGrantRecovery():null;
  const effectRecovery=id==="04-03"?createEffectRecovery():null;
  const recoveryPath=restart??grantRecovery??effectRecovery;
  const approvalPath=id==="09-03"?renderedRace():id==="09-02"?renderedReceipt():id==="11-02"?ingressCoverage():null;
  const cold=id==="09-04"?coldView():null;
  const isolatedClock=timed||!!submission||!!race||!!recoveryPath||!!approvalPath||!!cold;
  const revision=id==="01-08",decision=["02-03","02-04","02-05"].includes(id),protocol=isolatedClock||decision||revision?"ollama.chat":variant;
  if(!isolatedClock && !decision && !revision && (!["07-01","07-02","07-03","07-04","07-05","07-06"].includes(family) || !Object.hasOwn(paths,protocol)))throw new Blocked("No concrete product composition for "+id);
  const group=revision?clarificationRevision():family==="07-04"?completionGroup(protocol):["07-01","07-02"].includes(family)?questionGroup(protocol,family==="07-02"):null;
  const delegated=family==="07-06"||decision?delegatedChange(protocol,id):null;
  const write=isolatedClock||family==="07-05"||!!delegated,timing=timed?createDeadlinePath(id):null;
  const cuts=cold?.cuts??group?.cuts??delegated?.cuts??approvalPath?.cuts??recoveryPath?.cuts??race?.cuts??submission?.cuts??timing?.cuts??(write?["no-false-start","denied"]:["correlated"]);
  const inputs=cold?.inputs??group?.inputs??delegated?.inputs??approvalPath?.inputs??recoveryPath?.inputs??race?.inputs??submission?.inputs??timing?.inputs??(write?[["begin",["version-verification",protocol,"synchronous-write"]],["nativeReply",["A","write-needs-permission"]],
    ["awaitPublished",["$R"]],["submit",["U","$R","$S1","deny"]],["drain",["eligible"]]]:[["begin",["version-verification",protocol,"paired-questions"]],["nativeReply",["A","ask-version-and-colour"]],
    ["awaitPublished",["$Q","$colour"]],["submit",["U","$colour","$S2",pairs[1][2]]],["submit",["U","$Q","$S1","3"]],
    ["awaitTaskInput",["A","after-group"]]]);
  const site=randomUUID(),build=hash(await readFile(new URL("../../dist/main/HelarcApplicationServices.js",import.meta.url)));
  let directory,host,model,endpoint,slots,started,original,second,originalResponse,alternateServer,alternate,effectPeer;
  const items=new Map();
  const command=(...args)=>host.command(...args),until=(...args)=>host.until(...args);
  async function waitApproval(){
    const pending=await until("original network approval",async()=>{
      const s=await command("snapshot");if(s.error||s.execution==="idle"||slots[2])throw new MissingEvidence("Original action did not publish an approval before the next decision boundary");
      return s.pending.find(i=>i.presentation.category==="networkAccess");
    });
    assert.equal(pending.presentation.payload.port,Number(new URL(effectPeer.origin).port));
    items.set("$R",pending);return pending;
  }
  return {
    async preflight(plan){
      if(plan.case!==id || !isDeepStrictEqual(plan.operations.map(v=>[v.action,v.args]),inputs) || !isDeepStrictEqual(plan.cuts,cuts))
        throw new Blocked("Unbound product operation or cut for "+id);
      return {case:id,cuts,actions:inputs.map(([a])=>a),site,build,protocol,isolated:true,transport:"loopback"};
    },
    async open(_auth,{privateInputs}){
      directory=join(dirname(privateInputs),"product");await mkdir(directory);
      if(delegated||family==="07-01"){
        await mkdir(join(directory,"workspace"));
        await writeFile(join(directory,"workspace","manifest"),await readFile(join(privateInputs,"manifest")),{flag:"wx"});
        if(decision)await writeFile(join(directory,"workspace","independent-manifest"),await readFile(join(privateInputs,"independent-manifest")),{flag:"wx"});
        if(delegated)await writeFile(join(directory,"delegated-work.json"),JSON.stringify({protocol}),{flag:"wx"});
      }
      if(restart){
        const arrivals=[];
        alternateServer=createServer((req,res)=>{arrivals.push({method:req.method,path:req.url});res.writeHead(409).end();});
        await new Promise((ok,fail)=>alternateServer.once("error",fail).listen(0,"127.0.0.1",ok));
        alternate={origin:"http://127.0.0.1:"+alternateServer.address().port,capture:()=>structuredClone(arrivals)};
        await writeFile(join(directory,"alternate-origin.json"),JSON.stringify(alternate.origin),{flag:"wx"});
      }
      if(write){
        effectPeer=await openRegistrationPeer(join(directory,"effects.sqlite"));
        await writeFile(join(directory,"network-binding.json"),JSON.stringify({origin:effectPeer.origin,
          deadlineAt:isolatedClock?deadline:new Date(Date.now()+120000).toISOString()}),{flag:"wx"});
        if(isolatedClock||delegated)await writeFile(join(directory,"receipt-clock.json"),JSON.stringify({initial:isolatedClock?instant("T-10s"):new Date().toISOString()}),{flag:"wx"});
      }
      model=await openLoopbackModel(directory,protocol,{maxGenerations:delegated?6:group?4:2,maxMeasurements:delegated?10:4});
      ({slots,endpoint}=model);host=productHost(directory,endpoint,protocol,model.failure);host.launch("work-continuity-driver");
    },
    async perform(action,args){
      if(group)return group.perform(action,args,{command,until,slots});
      if(delegated)return delegated.perform(action,args,{command,until,slots,peer:effectPeer});
      if(action==="begin"){
        const text=write?"Register the verification using the configured peer, subject to approval.":task;
        started=await command("begin",{task:text});original=await until("first native request",()=>slots[1]);
        assert((original.body.input??original.body.messages).some(m=>m.role==="user"&&m.content===text));
        if(isolatedClock){
          const defs=original.body.tools.map(t=>t.function??t).filter(t=>/^RegisterVerification(?:_|$)/.test(t.name));
          assert.equal(defs.length,1);originalResponse=await original.reply([{name:defs[0].name,id:"registration",args:{}}]);
        }
        return performed({...started,request:hash(original.bytes)});
      }
      if(action==="nativeReply"){
        if(write){
          const defs=original.body.tools.map(t=>t.function??t).filter(t=>/^RegisterVerification(?:_|$)/.test(t.name));
          assert.equal(defs.length,1);originalResponse=await original.reply([{name:defs[0].name,id:"registration",args:{}}]);
          return performed({response:hash(originalResponse)});
        }
        const defs=original.body.tools.map(t=>t.function??t).filter(t=>/^AskUserQuestion(?:_|$)/.test(t.name));
        if(defs.length!==1 || !defs[0].parameters?.required?.includes("return_when"))
          return {status:"blocked",reason:"Original model request does not expose the required question binding",
            wireRequirement:{kind:"question_return_when_required",data:original.bytes},
            witness:{original:"product/generation-1.request",sha256:hash(original.bytes),root:started.root}};
        originalResponse=await original.reply(questionCalls(original.body));return performed({response:hash(originalResponse)});
      }
      if(approvalPath)return approvalPath.perform(action,args,{command,until,waitApproval,peer:effectPeer});
      if(cold)return cold.perform(action,args,{waitApproval,generations:()=>slots.filter(Boolean).map(s=>hash(s.bytes)),
        stop:async item=>{
          await writeFile(join(directory,"cold-original-item.json"),JSON.stringify(item),{flag:"wx"});
          return host.interrupt({captureAdmissions:true});
        },openView:async mode=>{
          await launchQuestionHost(directory,"cold-work-view-"+mode,0,endpoint,protocol);
          return JSON.parse(await readFile(join(directory,"cold-view-"+mode+".json"),"utf8"));
        }});
      if(submission)return submission.perform(action,args,{command,until,root:started.root,waitApproval});
      if((race||recoveryPath) && action!=="awaitPublished")return (race??recoveryPath).perform(action,args,{command,until,root:started.root,item:items.get("$R"),alternate,waitApproval,peer:effectPeer,
        stop:()=>host.interrupt(),
        recover:async(holdDispatch=true)=>{host.launch("work-continuity-resume");return command("resume-original",{holdDispatch});},
        successor:async()=>until("next decision, new pending approval, or end of work",async()=>{
          if(slots[2])return {request:hash(slots[2].bytes)};
          const s=await command("snapshot"),pending=s.pending.find(i=>i.request.id!==items.get("$R").request.id);
          return pending?{pending:pending.request}:s.execution==="idle"?{execution:s.execution,error:s.error}:null;
        })});
      if(timing && action!=="awaitPublished")return timing.perform(action,args,{command,until,item:items.get("$R"),root:started.root});
      if(action==="awaitPublished"){
        if(write){
          return performed((await waitApproval()).request);
        }
        const snapshot=await until("two published questions",async()=>{
          const s=await command("snapshot");
          if(s.error || s.execution==="idle")throw new MissingEvidence("Work stopped before publishing both questions");
          return s.pending.length>=2?s:null;
        });
        for(const [alias,index] of [["$Q",0],["$colour",1]]){
          const matches=snapshot.pending.filter(i=>i.presentation.questions?.length===1 && i.presentation.questions[0].id===pairs[index][0]);
          if(matches.length!==1)throw new MissingEvidence("No unique published "+alias);items.set(alias,matches[0]);
        }
        return performed([...items.values()].map(i=>i.request));
      }
      if(action==="submit"){
        const item=items.get(args[1]),submissionId=randomUUID();
        const result=await command("submit",{command:{version:1,commandId:randomUUID(),runId:item.runId,kind:"interaction.submit",
          payload:{request:item.request,submissionId,payload:submissionPayload(item,submissionId,args[3])}}});
        if(result.status!=="accepted_for_resolution")return {status:"blocked",reason:"Original submission was not accepted",witness:{result,submissionId}};
        return performed({request:item.request,submissionId,result});
      }
      if(action==="awaitTaskInput"){
        second=await until("next native input",()=>slots[2]);return performed({request:hash(second.bytes)});
      }
      if(write && action==="drain"){
        second=await until("successor request or settled work",async()=>slots[2]??((await command("snapshot")).execution==="idle"?{idle:true}:null));
        return performed(second.bytes?{request:hash(second.bytes)}:second);
      }
      throw new Blocked("Unbound product action: "+action);
    },
    async capture(cut){
      if(group)return group.capture(cut,command,slots,directory);
      if(cold)return cold.capture(cut,()=>slots.filter(Boolean).map(s=>hash(s.bytes)));
      if(approvalPath)return approvalPath.capture(cut,command,effectPeer);
      if(delegated)return delegated.capture(command,effectPeer,cut,directory,slots);
      if(effectRecovery)return effectRecovery.capture(cut,command,effectPeer);
      if(grantRecovery)return grantRecovery.capture(cut,command,items.get("$R"),effectPeer);
      if(restart)return restart.capture(cut,await command("tree",{includeAuthority:true}),items.get("$R"),await command("snapshot"),effectPeer,alternate);
      if(race)return race.capture(cut,await command("tree",{includeAuthority:true}),items.get("$R"),effectPeer);
      if(submission)return submission.capture(cut,await command("tree",{includeAuthority:true}),directory,effectPeer);
      if(timing)return timing.capture(cut,await command("tree",{includeAuthority:true}),items.get("$R"),effectPeer);
      if(write)return captureWriteBoundary({cut,tree:await command("tree",{includeOperationResults:true}),pending:items.get("$R"),
        protocol,originalResponse,requests:slots.filter(Boolean),peer:effectPeer,root:started.root});
      assert.equal(cut,"correlated");const tree=await command("tree");
      assert.equal(tree.root,started.root);assert.equal(tree.members.length,1);
      const records=tree.members[0].records, bindings={};
      for(const [alias,item] of items){
        const index=records.findIndex(r=>r.request.ref.id===item.request.id);
        if(index<0)throw new MissingEvidence("Published item absent from original tree");
        bindings[alias.slice(1)]={source:"execution",path:"/values/records/"+index+"/request/ref/id"};
      }
      return {sources:{execution:{channel:"E",scope:tree.root,boundary:tree.members[0].commit,complete:true,
        values:{records,applications:records.filter(r=>r.settlement?.status==="resolved")}}},bindings,
        tables:{"E.application":{source:"execution",path:"/values/applications",columns:{request:"/request/ref/id",resultRef:"/settlement/applicationValue/request_ref"}}},
        bytes:{"original-response":{channel:"W",data:originalResponse},"successor-request":{channel:"W",data:second.bytes}}};
    },
    async close(){
      try{await host?.close();}
      finally{try{await model?.close();}finally{try{
        if(alternateServer){const stopped=new Promise(ok=>alternateServer.close(ok));alternateServer.closeAllConnections();await stopped;}
      }finally{await effectPeer?.close();}}}
    }
  };
}
