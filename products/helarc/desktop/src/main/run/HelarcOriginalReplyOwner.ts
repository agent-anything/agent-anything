import {createHostInteractionReplyIngress,matchesHostReplyRequest,type HostReplyScope,type HostOriginalSubmission} from "@agent-anything/host/transport";
import type {HostActiveRun} from "@agent-anything/host/run";
import type {HelarcExecutionStore} from "../execution-storage/HelarcExecutionStore.js";
import type {HelarcHostActiveRun} from "./HelarcHostRunComposition.js";

/** A trusted session checks today's entitlement to this exact item, separately for receipt lookup and reply. */
export interface HelarcHumanReplyAccess {
  readonly actorId:string;
  permits(scope:HostReplyScope,target:import("@agent-anything/host/transport").HostOriginalInteraction | HostOriginalSubmission,
    use:"submit"|"read_original"|"remind"):boolean|Promise<boolean>;
}

/** Both Desktop command paths reach this check; an anonymous original has no profile successor. */
export async function submitHelarcActiveReply(host:Pick<HostActiveRun,"sessionId"|"getProjection"|"submitInteraction">,
  originalPrincipal:string|undefined,access:HelarcHumanReplyAccess|undefined,input:Parameters<HostActiveRun["submitInteraction"]>[0]){
  const denied={status:"rejected",code:"interaction_not_pending",receipt:null} as const;
  if(originalPrincipal===undefined)return access || input.origin ? denied : host.submitInteraction(input);
  if(!access || access.actorId!==originalPrincipal)return denied;
  const scope={actorId:access.actorId,threadId:host.sessionId};
  if(input.origin && (input.origin.actorId!==scope.actorId || input.origin.threadId!==scope.threadId))return denied;
  let ownerRunId=input.origin?.ownerRunId;
  if(!ownerRunId){
    const matching=host.getProjection().pendingInteractions.filter(item=>matchesHostReplyRequest(input.request,item.request));
    if(matching.length!==1)return denied;
    ownerRunId=matching[0]!.runId;
  }
  if(!await access.permits(scope,{runId:ownerRunId,request:input.request,submissionId:input.submissionId},"submit"))return denied;
  return host.submitInteraction({...input,origin:{...scope,ownerRunId}});
}

export function openHelarcOriginalReply(scope:HostReplyScope,access:HelarcHumanReplyAccess,
  store:Pick<HelarcExecutionStore,"readOriginalReply">,active:()=>HelarcHostActiveRun|null,
  receiveDormant?:(scope:HostReplyScope,target:HostOriginalSubmission,payload:unknown)=>
    Promise<Awaited<ReturnType<HostActiveRun["submitInteraction"]>>|null>){
  const permits=(s:HostReplyScope,t:HostOriginalSubmission,use:"submit"|"read_original")=>
    s.actorId===access.actorId&&access.permits(s,t,use);
  return createHostInteractionReplyIngress(scope,{
    async receive(s,cmd){
      const {request,submissionId,payload}=cmd.payload,target={runId:cmd.runId,request,submissionId};
      if(!await permits(s,target,"submit"))return {status:"not_available"};
      const handle=active();
      if(!handle || handle.sessionId!==s.threadId || !handle.getProjection().runTree.nodes.some(n=>n.runId===target.runId)){
        const result=await receiveDormant?.(s,target,payload);
        return result?{status:"recorded",result,target,scope:s}:{status:"not_available"};
      }
      const result=await handle.submitInteraction({request,submissionId,payload,origin:{...s,ownerRunId:target.runId}});
      return {status:"recorded",result,target,scope:s};
    },
    async readOriginal(s,target){
      if(!await permits(s,target,"read_original"))return {status:"not_available"};
      const receipt=await store.readOriginalReply(s,target);
      if(!receipt)return {status:"unconfirmed"};
      return {status:"recorded",scope:s,target,result:{status:"accepted_for_resolution",receipt}};
    }
  });
}
