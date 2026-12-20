import {captureHostReply} from "@agent-anything/host/run";
import type {HostOriginalSubmission,HostReplyScope} from "@agent-anything/host/transport";
import {RunTreeCommitWriter,receiveDormantInteraction} from "@agent-anything/agent-runtime/execution-coordinator";
import {SINGLE_ANSWER_APPROVAL_PROTOCOL} from "@agent-anything/permission";
import type {HelarcExecutionStore} from "../execution-storage/HelarcExecutionStore.js";

export interface OriginalReceiptClock {readonly id:string;now():string}

/** Same writer lease, validated original heads and commit barrier as normal execution, without activation. */
export async function receiveHelarcDormantReply(store:HelarcExecutionStore,scope:HostReplyScope,
  target:HostOriginalSubmission,payload:unknown,clock?:OriginalReceiptClock,
  observer?:import("@agent-anything/agent-runtime/execution-coordinator").RunExecutionObserver){
  const initial=await store.readRunCommit(target.runId+":commit:0");
  if(!initial?.admission || initial.state.run.id!==target.runId)return null;
  const rootId=initial.admission.lineage.root.id;
  const release=store.acquireRun(rootId);
  try{
    if(!await store.permitsOriginalReply(scope,target))return null;
    const systemNow=()=>new Date().toISOString(),writer=await RunTreeCommitWriter.recover(rootId,store,systemNow);
    if(!writer)return null;
    const original=writer.getSnapshot()!.members.find(m=>m.head.state.run.id===target.runId);
    if(!original)return null;
    const head=original.head,tree=writer.tree.getSnapshot();
    let node=tree.nodes.find(n=>n.runId===target.runId);
    while(node){
      if(node.cancellation || node.terminal)return null;
      node=node.parentRunId?tree.nodes.find(n=>n.runId===node!.parentRunId):undefined;
    }
    const proto=target.request.protocol,reviewer=original.admission.config.permissions.reviewer;
    const needsClock=proto.owner===SINGLE_ANSWER_APPROVAL_PROTOCOL.owner && proto.kind===SINGLE_ANSWER_APPROVAL_PROTOCOL.kind &&
      proto.revision===SINGLE_ANSWER_APPROVAL_PROTOCOL.revision;
    if(needsClock && (!clock || reviewer?.kind!=="user" || reviewer.receiptBinding?.clockId!==clock.id))return null;
    const input=captureHostReply(scope.threadId,{request:target.request,submissionId:target.submissionId,payload,
      origin:{...scope,ownerRunId:target.runId}},needsClock?()=>clock!.now():systemNow);
    const transition=receiveDormantInteraction(head.control.interactions,input,i=>target.runId+":interaction_submission_receipt:"+i);
    const interactions=transition.checkpoint;
    if(interactions){
      const revision=head.state.revision+1;
      await writer.transaction(()=>({value:null,runs:[{id:target.runId+":commit:"+revision,expectedRevision:head.state.revision,admission:null,
        state:{...head.state,revision},control:{...head.control,interactions}}]}));
      if(transition.result.status==="accepted_for_resolution"){
        const receipt=transition.result.receipt;
        try{void Promise.resolve(observer?.observe({kind:"dormant_interaction_receipt",runId:target.runId,occurredAt:receipt.recordedAt,
          request:target.request,submissionId:target.submissionId,receiptId:receipt.receiptId,commitId:target.runId+":commit:"+revision})).catch(()=>{});}
        catch{/* Recording cannot change an acknowledged receipt. */}
      }
    }
    return transition.result;
  }finally{release();}
}
