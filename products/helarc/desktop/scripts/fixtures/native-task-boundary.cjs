const assert=require("node:assert/strict");
const {createHash}=require("node:crypto");
const hash=bytes=>createHash("sha256").update(bytes).digest("hex");

// Observe the original task only. Count/quality requests and other Runs cannot trip its gate.
exports.bind=function(store){
  const journal=store.protocolJournal,shared=store.sharedAcceptance,accept=shared.accept.bind(shared);
  let gate,release,hit,boundRun,point,withDelivery;
  async function original(activityId){
    const state=await journal.command({kind:"state",activityId});if(!state)return null;
    const {HELARC_CONTROLLER_CAPABILITY}=await import("@agent-anything/helarc/controller");
    if(state.activity.scope.purpose.id!==HELARC_CONTROLLER_CAPABILITY)return null;
    const content=state.input;if(content.bytes>8*1024*1024)throw Error("Original test input exceeds the observation budget");
    const {readProtocolContent}=await import("@agent-anything/agent-runtime/model-access");
    const bytes=await readProtocolContent(journal,content,activityId,8*1024*1024);
    const req=JSON.parse(bytes);assert.equal(req?.format,"helarc.native-prepared-task.v1","Unrecognized retained task input");
    const wire=Buffer.from(req.wire.body);return {content,run:state.activity.scope.runId,activityId,operationId:req.binding.operationId,
      wireDigest:hash(wire),wire:wire.toString("base64"),cancelled:state.cancelled,accepted:state.accepted,
      delivery:req.delivery,results:req.results,contextInput:state.contextInput??null,
      inputUseSettlement:state.inputUseSettlement??null,retentionBasis:state.retentionBasis??null};
  }
  shared.accept=async proposal=>{
    if(!gate||hit)return accept(proposal);
    const after=point==="after_purpose_acceptance";
    let result;
    if(after)result=await accept(proposal);
    if(gate&&!hit&&(!after||result.outcome==="accepted")){
      for(const p of proposal.parts){
        if(p.owner!=="protocol_execution")continue;
        const dispatch=p.kind==="record"&&p.proposal.record.kind==="dispatch_intent"?p.proposal.record:null;
        const purpose=p.kind==="purpose"?p.proposal.acceptance:null;
        if(after?!purpose:!dispatch)continue;
        const input=await original(after?purpose.evidence.scope.activityId:dispatch.activityId);
        if(!input||(!after&&input.operationId!==dispatch.operationId)||(boundRun&&input.run!==boundRun)||
          (withDelivery&&!input.delivery.length))continue;
        if(hit)break;
        hit={activityId:input.activityId,operationId:input.operationId,run:input.run,point,
          ref:after?purpose.evidence.acceptance:dispatch.ref,wireDigest:input.wireDigest};
        await gate;break;
      }
    }
    return after?result:accept(proposal);
  };
  return {
    arm(run,at="before_dispatch",delivery=false){assert(!gate);assert(["before_dispatch","after_purpose_acceptance"].includes(at));
      hit=null;boundRun=run;point=at;withDelivery=delivery;gate=new Promise(ok=>{release=ok;});return {armed:true,run,at,delivery};},
    peek(){return {reached:hit??null};},
    release(){assert(gate&&release);release();gate=null;return {released:hit};},
    async input(run,id,includeDisposition=false){
      const item=await original(id);assert(item&&item.run===run);
      const dispatch=await journal.command({kind:"record",activityId:id,ref:{id:item.operationId+":dispatch",revision:"1"}});
      const state=await journal.command({kind:"state",activityId:id});
      const proof=state.retentionBasis&&await journal.command({kind:"record",activityId:id,ref:state.retentionBasis});
      const {readProtocolContent}=await import("@agent-anything/agent-runtime/model-access");
      const disposition=proof&&JSON.parse((await readProtocolContent(journal,proof.content,id,65536)).toString("utf8"));
      const snapshot={...item,dispatch:dispatch?.ref??null,disposition:disposition??null};
      if(!includeDisposition)return snapshot;
      const accepted=await journal.command({kind:"acceptance",activityId:id});
      let receipt=null;
      if(accepted){
        const bytes=await readProtocolContent(journal,accepted.result,id,8*1024*1024);
        const task=JSON.parse(bytes);assert.equal(task.format,"helarc.native-task-decision.v1");
        receipt=task.decision.inputDeliveryReceipt??null;
      }
      const status=await journal.command({kind:"retention_status",activityId:id});
      return {...snapshot,receipt,
        result:accepted?.result??null,limitation:status?.unavailableObservation??null};
    },
    async taskInputs(run){
      const ids=new Set();let after=0;
      for(let p=0;;p++){
        assert(p<64,"Original Run exceeded the test investigation budget");
        const facts=await journal.command({kind:"facts",runId:run,after,limit:64});
        for(const f of facts){assert.equal(f.runId,run);assert(f.sequence>after);after=f.sequence;ids.add(f.activityId);}
        if(facts.length<64)break;
      }
      const rows=[];for(const id of ids){const x=await original(id);if(x)rows.push(x);}
      return rows;
    },
    close(){release?.();shared.accept=accept;}
  };
};
