import {snapshotWorkConditionUse, type WorkConditionUse} from "@agent-anything/agent-core/run";
import {sameRunCommitValue as same} from "./RunCommitValue.js";
import {snapshotWorkChangeProposal, type DelegatedWorkExecution, type WorkChangeProposal, type WorkChangeDisposition, type WorkDispatchClaim, type WorkDispatchDisposition} from "./WorkArrangementPort.js";

type Ref = WorkChangeProposal["ref"];
type Dependency = import("./WorkDependencyPort.js").RegisteredWorkDependency;
type DependencyBasis = import("./WorkDependencyPort.js").WorkDependencyBasis;
type ConditionFinding = import("./WorkDependencyPort.js").WorkConditionFinding;
type ConditionObservation = import("./WorkDependencyPort.js").WorkConditionObservation;
type Withdrawal = import("./WorkArrangementPort.js").WorkWithdrawalRequest;
type WithdrawalReceipt = import("./WorkArrangementPort.js").WorkWithdrawalReceipt;
type Observe=import("./WorkArrangementPort.js").WorkAttemptObservationRequest;
type ObservationReceipt=import("./WorkArrangementPort.js").WorkAttemptObservationReceipt;
type Finding=import("./WorkArrangementPort.js").WorkAttemptFinding;
type Preparation = import("./WorkArrangementPort.js").WorkActionPreparation;
type Authority = Preparation["authority"];
type Readiness = {
  readonly rule:"owner_evidence_v2";
  readonly preparation:Preparation;
  readonly authority:Authority;
  readonly conditions:readonly {readonly registration:Dependency;readonly finding:ConditionFinding|null}[];
  readonly blockers:readonly Ref[];
};
type SendReceipt=import("./WorkArrangementPort.js").WorkSendRightReceipt;
/** Only the entrusted task owner can attest suitability. This is not part of a proposal. */
export type WorkReplacementAssessment = {
  readonly basis: readonly [Ref, ...Ref[]];
  readonly successors: readonly [WorkConditionUse["work"],...WorkConditionUse["work"][]];
  readonly remaining: readonly WorkConditionUse[];
};
type Entry =
  | {readonly kind:"condition_observed";readonly runId:string;readonly finding:ConditionFinding}
  | {readonly kind:"dependency_registered";readonly runId:string;readonly registration:Dependency}
  | {readonly kind:"send_right";readonly runId:string;readonly executorRunId:string;readonly claim:WorkDispatchClaim;
      readonly withdrawal:Ref|null;readonly readiness?:Readiness;readonly result:SendReceipt}
  | {readonly kind:"observation";readonly runId:string;readonly executorRunId:string;readonly input:Observe;readonly result:ObservationReceipt}
  | {readonly kind:"withdrawal";readonly runId:string;readonly input:Withdrawal;readonly result:WithdrawalReceipt}
  | {readonly kind:"entrusted"; readonly origin:WorkConditionUse; readonly actionId:string; readonly execution?:DelegatedWorkExecution}
  | {readonly kind:"proposal"; readonly runId:string; readonly input:WorkChangeProposal;
     readonly assessment:WorkReplacementAssessment|null; readonly result:WorkChangeDisposition}
  | {readonly kind:"claim"; readonly input:WorkDispatchClaim; readonly readiness?:Readiness; readonly result:WorkDispatchDisposition};
export type WorkArrangementCheckpoint = readonly Entry[];

function token(value:unknown):asserts value is string {
  if(typeof value!=="string" || !value.trim())throw new TypeError("work_arrangement_identity_invalid");
}
function fact(ref:Ref){token(ref.owner);token(ref.kind);token(ref.id);token(ref.revision);}
function factCopy(value:Ref):Ref{
  fact(value);
  if(Object.keys(value).some(k=>!["owner","kind","id","revision"].includes(k)))throw new TypeError("work_fact_reference_invalid");
  return {owner:value.owner,kind:value.kind,id:value.id,revision:value.revision};
}
function ref(kind:string,id:string):Ref{return {owner:"execution-coordination",kind,id,revision:"1"};}
const copy=structuredClone;

/** Mutated only in the same tree-owner transaction as its competitors. No provider or execution callbacks here. */
export class WorkArrangementLedger {
  constructor(private readonly rule:"owner_evidence_v2"|undefined=undefined){
    if(rule!==undefined&&rule!=="owner_evidence_v2")throw new TypeError("work_readiness_rule_unknown");
  }
  private readonly entries:Entry[]=[];
  private readonly bound=new Map<string,Extract<Entry,{kind:"entrusted"}>>();
  private readonly dependencies=new Map<string,Dependency>();
  private readonly usesByWork=new Map<string,Dependency[]>();
  private readonly usesByCondition=new Map<string,Dependency[]>();
  private readonly conditionFindings=new Map<string,ConditionFinding>();
  private readonly originalFindings=new Map<string,ConditionFinding>();
  private readonly byAction=new Map<string,Extract<Entry,{kind:"entrusted"}>>();
  private readonly superseded=new Map<string,Ref>();
  private readonly occupied=new Map<string,Ref>();
  private readonly withdrawals=new Map<string,Extract<Entry,{kind:"withdrawal"}>>();
  private readonly observations=new Map<string,Extract<Entry,{kind:"observation"}>>();
  private readonly transferDecisions=new Map<string,SendReceipt>();
  private readonly returns=new Map<string,Extract<Entry,{kind:"send_right"}>>();
  private readonly recalled=new Map<string,Ref>();
  private readonly proposals=new Map<string,Extract<Entry,{kind:"proposal"}>>();
  private readonly claims=new Map<string,Extract<Entry,{kind:"claim"}>>();
  private workKey(w:WorkConditionUse["work"]){return JSON.stringify([w.run.id,w.id,w.revision]);}
  private changeKey(runId:string,r:Ref){return JSON.stringify([runId,r.owner,r.kind,r.id,r.revision]);}
  get size(){return this.entries.length;}
  after(offset:number){return copy(this.entries.slice(offset));}
  checkpoint():WorkArrangementCheckpoint{return copy(this.entries);}
  static restore(entries:WorkArrangementCheckpoint,hasRun:(id:string)=>boolean,
    matchesDelegation?:(owner:string,execution:DelegatedWorkExecution)=>boolean,rule?:"owner_evidence_v2"){
    const ledger=new WorkArrangementLedger(rule);
    for(const e of entries){
      const id=e.kind==="entrusted"?e.origin.work.run.id:e.kind==="claim"?e.input.work.run.id:e.runId;
      if(!hasRun(id))throw new TypeError("work_arrangement_foreign_run");
      if(e.kind==="entrusted"){
        if(e.execution && (!hasRun(e.execution.executorRunId)||!matchesDelegation?.(id,e.execution)))
          throw new TypeError("work_execution_assignment_mismatch");
        ledger.entrust(e.origin,e.actionId,e.execution);
      }
      else if(e.kind==="dependency_registered")ledger.registerDependency(id,e.registration.use,()=>e.registration.basis);
      else if(e.kind==="condition_observed")ledger.observeCondition(id,{condition:e.finding.condition,fact:e.finding.fact},()=>e.finding);
      else if(e.kind==="proposal")ledger.propose(id,e.input,()=>e.assessment);
      else if(e.kind==="claim")ledger.claim(e.input,e.readiness?.preparation,e.readiness?.authority);
      else if(e.kind==="send_right")ledger.sendRight(e.runId,e.claim,e.withdrawal,e.readiness?.authority);
      else if(e.kind==="withdrawal")ledger.requestWithdrawal(id,e.input);
      else if(e.kind==="observation"){
        if(e.result.kind==="observation_unconfirmed")ledger.beginObservation(id,e.input);
        else ledger.finishObservation(id,e.input,e.result.finding);
      }
      else throw new TypeError("work_arrangement_entry_invalid");
      if(!same(e,ledger.entries.at(-1)))throw new TypeError("work_arrangement_recovery_mismatch");
    }
    if(ledger.entries.length!==entries.length)throw new TypeError("work_arrangement_duplicate_entry");
    return ledger;
  }
  entrust(origin:WorkConditionUse,actionId:string,execution?:DelegatedWorkExecution){
    if(execution){
      token(execution.executorRunId);token(execution.relationId);token(execution.parentRunActionId);
      if(execution.executorRunId===origin.work.run.id)throw new TypeError("work_execution_assignment_mismatch");
    }
    const entry={kind:"entrusted" as const,origin:snapshotWorkConditionUse(origin),actionId,...(execution?{execution:copy(execution)}:{})};
    token(actionId);
    const k=this.workKey(origin.work),a=JSON.stringify([execution?.executorRunId??origin.work.run.id,actionId]);
    const prior=this.bound.get(k)??this.byAction.get(a);
    if(prior){if(!same(prior,entry))throw new TypeError("work_arrangement_binding_conflict");return;}
    this.entries.push(entry);this.bound.set(k,entry);this.byAction.set(a,entry);
    this.indexDependency(entry.origin,{arrangement:ref("entrusted_action",a),
      requirement:{...entry.origin.condition,kind:"original_condition"}});
  }
  actionOrigin(runId:string,actionId:string){return copy(this.byAction.get(JSON.stringify([runId,actionId]))?.origin??null);}
  private conditionKey(runId:string,c:WorkConditionUse["condition"]){
    token(c.owner);token(c.id);token(c.revision);return JSON.stringify([runId,c.owner,c.id,c.revision]);
  }
  readCondition(runId:string,c:WorkConditionUse["condition"]){
    return copy(this.conditionFindings.get(this.conditionKey(runId,c))??null);
  }
  observeCondition(runId:string,input:ConditionObservation,read:()=>ConditionFinding|null){
    fact(input.fact);
    const key=this.conditionKey(runId,input.condition),identity=this.changeKey(runId,input.fact);
    const existing=this.originalFindings.get(identity);
    if(existing){
      if(!same(existing.condition,input.condition))throw new TypeError("condition_observation_identity_conflict");
      return copy(existing);
    }
    if(!this.usesByCondition.has(key))throw new TypeError("condition_not_registered_in_scope");
    const finding=read();if(!finding)return null;
    if(!same(finding.condition,input.condition)||!same(finding.fact,input.fact)||
      !["unmet","met","invalidated"].includes(finding.status))throw new TypeError("condition_observation_invalid");
    if(finding.previous!==null)fact(finding.previous);
    if(!same(finding.previous,this.conditionFindings.get(key)?.fact??null))throw new TypeError("condition_observation_predecessor_missing");
    const {owner,id,revision}=input.condition;
    const retained={condition:{owner,id,revision},fact:factCopy(input.fact),previous:finding.previous===null?null:factCopy(finding.previous),status:finding.status};
    this.entries.push({kind:"condition_observed",runId,finding:retained});
    this.conditionFindings.set(key,retained);this.originalFindings.set(identity,retained);return copy(retained);
  }
  registerDependency(runId:string,raw:WorkConditionUse,attest:()=>DependencyBasis|null){
    const use=snapshotWorkConditionUse(raw);
    if(runId!==use.work.run.id)throw new TypeError("work_dependency_scope_invalid");
    const w=this.workKey(use.work),c=this.conditionKey(runId,use.condition),key=JSON.stringify([w,c]);
    const prior=this.dependencies.get(key);
    if(prior)return copy(prior);
    if(this.superseded.has(w))throw new TypeError("work_revision_not_current");
    const basis=attest();
    if(!basis)throw new TypeError("work_dependency_owner_basis_unavailable");
    const registration=this.indexDependency(use,{arrangement:factCopy(basis.arrangement),requirement:factCopy(basis.requirement)});
    this.entries.push({kind:"dependency_registered",runId,registration});return copy(registration);
  }
  private indexDependency(use:WorkConditionUse,basis:DependencyBasis){
    const w=this.workKey(use.work),c=this.conditionKey(use.work.run.id,use.condition),key=JSON.stringify([w,c]);
    const prior=this.dependencies.get(key);if(prior)return prior;
    const registration={use:copy(use),basis:copy(basis)};
    this.dependencies.set(key,registration);
    for(const [index,id] of [[this.usesByWork,w],[this.usesByCondition,c]] as const){
      const uses=index.get(id);if(uses)uses.push(registration);else index.set(id,[registration]);
    }
    return registration;
  }
  readDependencies(runId:string,q:import("./WorkDependencyPort.js").WorkDependencyQuery,
    {offset,limit}={offset:0,limit:32}){
    if(!Number.isSafeInteger(offset)||offset<0||!Number.isSafeInteger(limit)||limit<1||limit>100)
      throw new TypeError("work_dependency_page_invalid");
    if(q.by!=="condition" && (q.by!=="work"||q.work.run.id!==runId))throw new TypeError("work_dependency_scope_invalid");
    const values=(q.by==="work"?this.usesByWork.get(this.workKey(q.work)):this.usesByCondition.get(this.conditionKey(runId,q.condition)))??[];
    return {uses:copy(values.slice(offset,offset+limit)),next:offset+limit<values.length?offset+limit:null};
  }
  originalExecutor(work:WorkConditionUse["work"]){
    const e=this.bound.get(this.workKey(work));
    if(!e)throw new TypeError("work_observation_assignment_missing");
    return e.execution?.executorRunId??work.run.id;
  }
  readChange(runId:string,r:Ref){return copy(this.proposals.get(this.changeKey(runId,r))?.result??null);}
  readWithdrawal(runId:string,r:Ref){fact(r);return copy(this.withdrawals.get(this.changeKey(runId,r))?.result??null);}
  beginObservation(runId:string,input:Observe):{fresh:boolean;receipt:ObservationReceipt}{
    fact(input.ref);fact(input.withdrawal);
    const c=input.claim,withdrawal=this.withdrawals.get(this.changeKey(runId,input.withdrawal));
    if(c.work.run.id!==runId||!withdrawal||!same(c.work,withdrawal.input.work)||this.readClaim(c)?.kind!=="eligible")
      throw new TypeError("work_observation_scope_invalid");
    if(!same(this.actionOrigin(this.originalExecutor(c.work),c.attempt.action.id)?.work,c.work))
      throw new TypeError("work_observation_not_entrusted");
    const key=this.changeKey(runId,input.ref),prior=this.observations.get(key);
    if(prior){
      if(!same(prior.input,input))throw new TypeError("work_observation_identity_conflict");
      return {fresh:false,receipt:copy(prior.result)};
    }
    const result={kind:"observation_unconfirmed" as const,decision:ref("attempt_observation_started",key)};
    const entry={kind:"observation" as const,runId,executorRunId:this.originalExecutor(c.work),input:copy(input),result};
    this.entries.push(entry);this.observations.set(key,entry);return {fresh:true,receipt:copy(result)};
  }
  finishObservation(runId:string,input:Observe,finding:Finding):ObservationReceipt{
    const key=this.changeKey(runId,input.ref),prior=this.observations.get(key);
    if(!prior||!same(prior.input,input)||!["unknown","observed_effect","settled"].includes(finding.status)||
      !["original_observer","no_observation"].includes(finding.source)||
      finding.source==="no_observation"&&(finding.status!=="unknown"||finding.evidenceRefs.length!==0)||
      !Array.isArray(finding.evidenceRefs)||new Set(finding.evidenceRefs).size!==finding.evidenceRefs.length||
      (finding.status!=="unknown"&&!finding.evidenceRefs.length))throw new TypeError("work_observation_basis_invalid");
    finding.evidenceRefs.forEach(token);
    if(finding.status==="settled"){if(finding.code!==null)throw new TypeError("work_observation_code_invalid");}
    else token(finding.code);
    const result={kind:"observation_recorded" as const,decision:ref("attempt_observation",key),finding:copy(finding)};
    if(prior.result.kind==="observation_recorded"){
      if(!same(prior.result,result))throw new TypeError("work_observation_result_conflict");return copy(prior.result);
    }
    const entry={kind:"observation" as const,runId,executorRunId:prior.executorRunId,input:copy(input),result};
    this.entries.push(entry);this.observations.set(key,entry);return copy(result);
  }
  requestWithdrawal(runId:string,input:Withdrawal):WithdrawalReceipt{
    input=copy(input);fact(input.ref);
    if(input.work.run.id!==runId||!this.bound.has(this.workKey(input.work)))throw new TypeError("work_withdrawal_scope_invalid");
    const key=this.changeKey(runId,input.ref),prior=this.withdrawals.get(key);
    if(prior){
      if(!same(prior.input,input))throw new TypeError("work_withdrawal_identity_conflict");
      return copy(prior.result);
    }
    const result={kind:"withdrawal_received" as const,decision:ref("work_withdrawal_receipt",key)};
    const entry={kind:"withdrawal" as const,runId,input,result};
    this.entries.push(entry);this.withdrawals.set(key,entry);return copy(result);
  }
  propose(runId:string,input:WorkChangeProposal,assess:()=>WorkReplacementAssessment|null):WorkChangeDisposition {
    input=snapshotWorkChangeProposal(input);
    const k=this.changeKey(runId,input.ref), prior=this.proposals.get(k);
    if(prior){if(!same(input,prior.input))throw new TypeError("work_proposal_identity_conflict");return copy(prior.result);}
    const works=[...input.replace,...input.preserve],keys=works.map(w=>this.workKey(w));
    if(!input.replace.length || works.some(w=>w.run.id!==runId) || new Set(keys).size!==keys.length)
      throw new TypeError("work_proposal_scope_invalid");
    const decision=ref("work_change_decision",k);
    const obstacle=input.replace.map(w=>this.occupied.get(this.workKey(w))).find(Boolean);
    const stale=keys.some(key=>!this.bound.has(key)||this.superseded.has(key));
    const assessment=stale||obstacle?null:copy(assess());
    if(assessment){
      if(!assessment.basis.length)throw new TypeError("work_assessment_basis_missing");
      assessment.basis.forEach(fact);
      const successors=assessment.successors.map(w=>{
        token(w.id);token(w.revision);
        if(w.run.id!==runId)throw new TypeError("work_assessment_scope_invalid");
        return this.workKey(w);
      });
      if(!successors.length || new Set(successors).size!==successors.length || successors.some(k=>keys.includes(k)||this.superseded.has(k)))
        throw new TypeError("work_replacement_revision_invalid");
      for(const condition of assessment.remaining){
        snapshotWorkConditionUse(condition);
        if(!successors.includes(this.workKey(condition.work)) && !input.preserve.some(w=>same(w,condition.work)))throw new TypeError("work_assessment_scope_invalid");
      }
    }
    const result:WorkChangeDisposition=assessment
      ? {kind:"accepted",decision,revisions:assessment.successors,remaining:assessment.remaining}
      : {kind:"not_accepted",decision,reason:stale?"work_revision_not_current":obstacle?"original_dispatch_claimed":"replacement_basis_unconfirmed",
          basis:obstacle?[obstacle]:[input.ref]};
    const entry={kind:"proposal" as const,runId,input,assessment,result};
    this.entries.push(entry);this.proposals.set(k,entry);
    if(assessment){
      for(const w of input.replace)this.superseded.set(this.workKey(w),decision);
      for(const use of assessment.remaining)this.indexDependency(use,{arrangement:decision,requirement:decision});
    }
    return copy(result);
  }
  readClaim(input:WorkDispatchClaim){
    const entry=this.claims.get(JSON.stringify([input.work.run.id,input.attempt.id]));
    if(entry&&!same(entry.input,input))throw new TypeError("work_claim_identity_conflict");
    return copy(entry?.result??null);
  }
  private ready(input:WorkDispatchClaim,preparation:Preparation|undefined,current:Authority|undefined):Readiness|undefined{
    if(!this.rule)return undefined;
    if(!preparation||!current)throw new TypeError("work_dispatch_evidence_missing");
    token(preparation.recordId);token(preparation.fingerprint);
    for(const a of [preparation.authority,current]){
      token(a.authorityRevision);
      if(!Number.isSafeInteger(a.resourceRevision)||a.resourceRevision<0)throw new TypeError("work_dispatch_authority_invalid");
    }
    const key=this.workKey(input.work),binding=this.bound.get(key);
    if(!binding||binding.origin.condition.revision!==preparation.fingerprint)throw new TypeError("work_dispatch_preparation_mismatch");
    const conditions=(this.usesByWork.get(key)??[]).map(registration=>({registration,
      finding:this.readCondition(input.work.run.id,registration.use.condition)}));
    const blockers:Ref[]=[];
    if(!same(preparation.authority,current))blockers.push(ref("stale_preparation",preparation.recordId));
    for(const {registration,finding} of conditions){
      // Only the entrusted action's own permission is attested by its pre-effect record.
      if(finding ? finding.status!=="met" : !same(registration.use.condition,binding.origin.condition))
        blockers.push(finding?.fact??registration.basis.requirement);
    }
    return copy({rule:this.rule,preparation,authority:current,conditions,blockers});
  }
  sendRight(runId:string,input:WorkDispatchClaim,withdrawal:Ref|null,currentAuthority?:Authority):{fresh:boolean;receipt:SendReceipt}{
    const w=input.work,executor=this.originalExecutor(w);
    if((withdrawal?w.run.id:executor)!==runId||this.readClaim(input)?.kind!=="eligible")
      throw new TypeError("work_send_right_scope_invalid");
    const k=this.changeKey(w.run.id,ref("attempt",input.attempt.id));
    let outcome:SendReceipt["kind"],readiness:Readiness|undefined;
    if(withdrawal){
      fact(withdrawal);const wr=this.withdrawals.get(this.changeKey(runId,withdrawal));
      if(!wr||!same(wr.input.work,w))throw new TypeError("work_withdrawal_not_received");
      const prior=this.returns.get(this.changeKey(runId,withdrawal));
      if(prior){
        if(!same(prior.claim,input))throw new TypeError("work_return_attempt_changed");
        return {fresh:false,receipt:copy(prior.result)};
      }
      const priorTransfer=this.transferDecisions.get(k);
      const current=this.occupied.get(this.workKey(w));
      const original=this.readClaim(input);
      // Returning attempt N cannot establish that attempts 1..N-1 had no effect.
      outcome=input.custody==="retained_until_transfer"&&input.attempt.ordinal===1&&priorTransfer?.kind!=="transferred"&&
        (this.recalled.has(this.workKey(w))||same(current,original?.decision))?"definitely_unsent":"return_unconfirmed";
    }else{
      const prior=this.transferDecisions.get(k);
      if(prior)return {fresh:false,receipt:copy(prior)};
      if(input.custody!=="retained_until_transfer")throw new TypeError("work_send_right_not_retained");
      const claim=this.claims.get(JSON.stringify([w.run.id,input.attempt.id]))!;
      readiness=this.ready(input,claim.readiness?.preparation,currentAuthority);
      const invalid=readiness && (readiness.blockers.length>0||!same(readiness,claim.readiness)||
        !same(this.occupied.get(this.workKey(w)),claim.result.decision)||this.superseded.has(this.workKey(w)));
      outcome=this.recalled.has(this.workKey(w))||invalid?"definitely_unsent":"transferred";
    }
    const decision=ref("send_right_"+outcome,withdrawal?this.changeKey(runId,withdrawal):k);
    const result={kind:outcome,decision};
    const entry={kind:"send_right" as const,runId,executorRunId:executor,claim:copy(input),withdrawal:copy(withdrawal),...(readiness?{readiness}:{}),result};
    if(withdrawal){
      this.returns.set(this.changeKey(runId,withdrawal),entry);
      if(outcome==="definitely_unsent"){
        this.recalled.set(this.workKey(w),decision);this.occupied.delete(this.workKey(w));
      }
    }else{
      this.transferDecisions.set(k,result);
      if(readiness&&outcome==="definitely_unsent"&&input.attempt.ordinal===1&&
        same(this.occupied.get(this.workKey(w)),this.readClaim(input)?.decision))this.occupied.delete(this.workKey(w));
    }
    this.entries.push(entry);return {fresh:true,receipt:copy(result)};
  }
  claim(input:WorkDispatchClaim,preparation?:Preparation,currentAuthority?:Authority):WorkDispatchDisposition{
    input=copy(input);
    const prior=this.readClaim(input);if(prior)return prior;
    const key=this.workKey(input.work),binding=this.bound.get(key);
    const {attempt,subject}=input;
    token(attempt.id);
    if(!binding || binding.actionId!==subject.action.id || subject.action.id!==attempt.action.id ||
      !Number.isSafeInteger(subject.revision)||subject.revision<1 || !Number.isSafeInteger(attempt.ordinal)||attempt.ordinal<1)
      throw new TypeError("work_claim_subject_invalid");
    const k=JSON.stringify([input.work.run.id,attempt.id]),decision=ref("work_dispatch_decision",k);
    if(input.custody!==undefined&&input.custody!=="retained_until_transfer")throw new TypeError("work_dispatch_custody_unknown");
    const held=this.occupied.get(key);
    const superseded=this.superseded.get(key)??this.recalled.get(key)??
      (input.custody==="retained_until_transfer"&&attempt.ordinal===1?held:undefined);
    const readiness=this.ready(input,preparation,currentAuthority);
    const blockers=[...(superseded?[superseded]:[]),...(readiness?.blockers??[])];
    const result:WorkDispatchDisposition=blockers.length?{kind:"withheld",decision,basis:blockers}:{kind:"eligible",decision,claim:input};
    const entry={kind:"claim" as const,input,...(readiness?{readiness}:{}),result};
    this.entries.push(entry);this.claims.set(k,entry);
    if(result.kind==="eligible")this.occupied.set(key,decision);
    return copy(result);
  }
}
