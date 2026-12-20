const assert=require("node:assert/strict");
const {randomUUID}=require("node:crypto");
const {join}=require("node:path");
const {pathToFileURL}=require("node:url");

// A narrow work assignment made by the test task's owner. The public Child handle
// controls suspension; no test writer is given access to tree commits or decisions.
exports.open=async function(store,{revocableClaim=false}={}){
  const {ActiveRunHandle}=await import(pathToFileURL(join(__dirname,"../../node_modules/@agent-anything/agent-runtime/dist/execution-coordinator/RunHandle.js")));
  const handles=new Map(),original=ActiveRunHandle.prototype.bindSuspend;
  let entrusted,armed,pause,release;
  const beforeParentRequest=new Promise(ok=>{release=ok;});
  ActiveRunHandle.prototype.bindSuspend=function(callback){
    handles.set(this.runId,this);const result=original.call(this,callback);
    if(armed&&this.runId!==armed){
      const child=this;
      const unsub=child.subscribe(s=>{
        if(!pause && s.status==="running"){
          pause=child.suspend({id:randomUUID(),expectedRunRevision:s.runRevision,origin:"host",reason:"Await the original Parent resume."});
          pause.catch(()=>{});unsub();
        }
      });
    }
    return result;
  };
  return {
    participants:{binding:{id:"controlled.delegated-network-verification",revision:revocableClaim?"2":"1",
      ...(revocableClaim?{dispatchCustody:"retained_until_transfer"}:{})},
      readAssignment(input){
        if(!entrusted || input.ownerRunId!==entrusted.parent || input.execution.executorRunId!==entrusted.child ||
          input.execution.relationId!==entrusted.relation.id || input.execution.parentRunActionId!==entrusted.action)return null;
        return entrusted.work;
      },
      async visibleScope(runId,controllerRequestId){
        if(runId===armed)await beforeParentRequest;
        if(!entrusted || runId!==entrusted.parent)return null;
        const tree=await store.readRunTree(runId),work=tree.commit.checkpoint.workArrangements?.find(e=>e.kind==="entrusted"&&
          e.execution?.relationId===entrusted.relation.id && e.origin.work.id===entrusted.work.id);
        if(!work)return null;
        const parent=tree.members.find(m=>m.head.state.run.id===runId);
        const reads=parent.head.state.items.flatMap(i=>{
          const o=i.payload.observation;if(!o || o.payload.kind!=="operation" || o.payload.result.status!=="succeeded")return [];
          const lower=o.lowerRefs.find(ref=>ref.kind==="operation_result"&&ref.revision && ref.id===o.payload.result.ref.id);
          // Only this task's successful scoped file read, never a Child's private observation.
          const op=o.payload.result.binding.operation.operation;
          if(!lower || op.namespace!=="helarc.code-agent.file"||op.name!=="read"||o.payload.result.output?.file_path!=="manifest")return [];
          return [{label:"Local manifest read "+(i.sequence??i.id),ref:lower}];
        });
        return {runId,controllerRequestId,work:[{label:"Delegated network verification",ref:work.origin.work}],facts:reads};
      }},
    arm(root){assert(!armed&&handles.has(root));armed=root;return root;},
    async requestWithdrawal(root,ref){
      assert(entrusted?.parent===root);
      const port=handles.get(root)?.workChanges;assert(port);
      return port.requestWithdrawal({ref,work:entrusted.work});
    },
    async holdSendRight(root,runId,actionId){
      assert(revocableClaim&&entrusted?.parent===root&&entrusted.child===runId);
      const {RunExecution}=await import(pathToFileURL(join(__dirname,"../../node_modules/@agent-anything/agent-runtime/dist/execution-coordinator/RunExecution.js")));
      const original=RunExecution.prototype.transferEntrustedSendRight;
      const gate=new Promise(ok=>{this.releaseRight=ok;});
      assert.equal(typeof original,"function");
      RunExecution.prototype.transferEntrustedSendRight=async function(claim){
        if(this.runId===runId&&claim.attempt.action.id===actionId){
          RunExecution.prototype.transferEntrustedSendRight=original;
          await gate;
        }
        return original.call(this,claim);
      };
      return {runId,actionId,boundary:"after_claim_before_transfer"};
    },
    async reclaim(root,withdrawal,claim){
      assert(entrusted?.parent===root&&claim.work.id===entrusted.work.id&&claim.work.revision===entrusted.work.revision);
      return handles.get(root).workChanges.reclaimOriginalSendRight({withdrawal,claim});
    },
    async observeOriginal(root,ref,withdrawal,claim){
      assert(entrusted?.parent===root&&claim.work.id===entrusted.work.id&&claim.work.revision===entrusted.work.revision);
      const port=handles.get(root)?.workChanges;assert(port);
      return port.observeOriginalAttempt({ref,withdrawal,claim});
    },
    release(){release();return armed;},
    async suspend(root){
      const tree=await store.readRunTree(root),children=tree.members.filter(m=>m.admission.lineage.kind==="descendant"&&m.admission.lineage.parent.id===root);
      assert.equal(children.length,1);const {lineage,delegationRequest}=children[0].admission,child=children[0].head.state.run.id;
      assert(delegationRequest && lineage.relation.id && lineage.parentRunAction.id);
      const work={run:{id:root},id:lineage.parentRunAction.id,revision:delegationRequest.ref.revision};
      entrusted={parent:root,child,relation:lineage.relation,action:lineage.parentRunAction.id,work,request:delegationRequest.ref};
      assert.equal(armed,root);assert(pause,"Child has not reached its first running boundary");
      const receipt=await pause;
      assert.equal(receipt.status,"accepted",JSON.stringify(receipt));return {...entrusted,suspension:receipt.suspension.ref};
    },
    async resume(controller){
      const h=handles.get(entrusted.child),s=h.getSnapshot();assert.equal(s.status,"suspended");
      const receipt=await controller.dispatchHostCommand({version:1,commandId:randomUUID(),runId:entrusted.parent,kind:"descendant.resume",payload:{
        request:entrusted.request,relation:entrusted.relation,child:{id:entrusted.child},expectedRunRevision:s.runRevision,suspension:s.suspension.ref,
        reason:"Resume the original verification."}},"descendant.resume");
      assert.equal(receipt.result?.resume?.status,"accepted",JSON.stringify(receipt));return receipt;
    }};
};
