import type {WorkConditionUse, WorkRevisionRef} from "@agent-anything/agent-core/run";
import type {ActionAttemptRef, ActionSubjectRevisionRef} from "@agent-anything/canonical-action/subject";
import type {ActivityPublishedFact} from "../activity/index.js";

type FactRef = ActivityPublishedFact["ref"];

/** An explicit owner-to-executor assignment, not authority inferred from ancestry. */
export interface DelegatedWorkExecution {
  readonly executorRunId: string;
  readonly relationId: string;
  readonly parentRunActionId: string;
}

export interface WorkChangeProposal {
  readonly ref: FactRef;
  readonly replace: readonly [WorkRevisionRef, ...WorkRevisionRef[]];
  readonly preserve: readonly WorkRevisionRef[];
  readonly replacement: FactRef;
  readonly rationale?: { readonly arrangement:string; readonly tradeoffs:string };
  readonly evidence: readonly FactRef[];
  readonly constraints: readonly FactRef[];
}

export function snapshotWorkChangeProposal(value:unknown):WorkChangeProposal {
  const object=(v:unknown):Record<string,unknown>=>{
    if(!v || typeof v!=="object" || Array.isArray(v))throw new TypeError("work_proposal_object_invalid");
    return v as Record<string,unknown>;
  };
  const text=(s:unknown)=>{if(typeof s!=="string"||!s.trim())throw new TypeError("work_proposal_value_invalid");return s;};
  const list=<T>(v:unknown,read:(value:unknown)=>T)=>{if(!Array.isArray(v))throw new TypeError("work_proposal_list_invalid");return v.map(read);};
  const fact=(v:unknown):FactRef=>{const r=object(v);return {owner:text(r.owner),kind:text(r.kind),id:text(r.id),revision:text(r.revision)};};
  const work=(v:unknown):WorkRevisionRef=>{const w=object(v);return {run:{id:text(object(w.run).id)},id:text(w.id),revision:text(w.revision)};};
  const p=object(value),replace=list(p.replace,work),[first,...rest]=replace;
  if(!first)throw new TypeError("work_proposal_scope_invalid");
  const rationale=p.rationale===undefined?undefined:object(p.rationale);
  return {ref:fact(p.ref),replace:[first,...rest],preserve:list(p.preserve,work),replacement:fact(p.replacement),
    evidence:list(p.evidence,fact),constraints:list(p.constraints,fact),...(rationale?{rationale:{
      arrangement:text(rationale.arrangement),tradeoffs:text(rationale.tradeoffs)}}:{})};
}

export type WorkChangeDisposition =
  | {readonly kind:"accepted"; readonly decision:FactRef; readonly revisions:readonly [WorkRevisionRef, ...WorkRevisionRef[]];
      readonly remaining:readonly WorkConditionUse[]}
  | {readonly kind:"not_accepted"; readonly decision:FactRef; readonly reason:string; readonly basis:readonly FactRef[]}
  | {readonly kind:"pending_decision"; readonly custody:FactRef; readonly successorOwner:string;
      readonly deliveryCommitment:FactRef};

export interface WorkDispatchAuthority {
  readonly authorityRevision: string;
  readonly resourceRevision: number;
}

/** Supplied by the action owner after the exact subject passed its pre-effect checks. */
export interface WorkActionPreparation {
  readonly recordId: string;
  readonly fingerprint: string;
  readonly authority: WorkDispatchAuthority;
}

export interface WorkDispatchClaim {
  readonly work: WorkRevisionRef;
  readonly custody?:"retained_until_transfer";
  readonly subject: ActionSubjectRevisionRef;
  readonly attempt: ActionAttemptRef;
}
export interface WorkSendRightReceipt {
  readonly kind:"transferred"|"definitely_unsent"|"return_unconfirmed";
  readonly decision:FactRef;
}

export type WorkDispatchDisposition =
  | {readonly kind:"eligible"; readonly claim:WorkDispatchClaim; readonly decision:FactRef}
  | {readonly kind:"withheld"; readonly decision:FactRef; readonly basis:readonly FactRef[]};

export interface WorkWithdrawalRequest {
  readonly ref:FactRef;
  readonly work:WorkRevisionRef;
}
/** An explicit observation of a claimed attempt; never authority to repeat its effect. */
export interface WorkAttemptObservationRequest {
  readonly ref:FactRef;
  readonly withdrawal:FactRef;
  readonly claim:WorkDispatchClaim;
}
export interface WorkAttemptFinding {
  readonly source:"original_observer"|"no_observation";
  readonly status:"unknown"|"observed_effect"|"settled";
  readonly code:string|null;
  readonly evidenceRefs:readonly string[];
}
export type WorkAttemptObservationReceipt =
  | {readonly kind:"observation_unconfirmed";readonly decision:FactRef}
  | {readonly kind:"observation_recorded";readonly decision:FactRef;readonly finding:WorkAttemptFinding};
/** A receipt for this request, never evidence that a send right has been reclaimed. */
export interface WorkWithdrawalReceipt {
  readonly kind:"withdrawal_received";
  readonly decision:FactRef;
}

/**
 * Local to the execution authority for the affected arrangements. Admission and claim
 * must be ordered against the same work revision. Eligibility is not permission or an effect.
 */
export interface WorkArrangementPort {
  reclaimOriginalSendRight(input:{readonly withdrawal:FactRef;readonly claim:WorkDispatchClaim}):Promise<WorkSendRightReceipt>;
  observeOriginalAttempt(input:WorkAttemptObservationRequest):Promise<WorkAttemptObservationReceipt>;
  requestWithdrawal(input:WorkWithdrawalRequest):Promise<WorkWithdrawalReceipt>;
  readWithdrawal(request:FactRef):Promise<WorkWithdrawalReceipt|null>;
  propose(input:WorkChangeProposal):Promise<WorkChangeDisposition>;
  claim(input:WorkDispatchClaim):Promise<WorkDispatchDisposition>;
  /** Read original decisions only; missing evidence must not submit a second proposal or attempt. */
  readChange(proposal:FactRef):Promise<WorkChangeDisposition|null>;
  readClaim(claim:WorkDispatchClaim):Promise<WorkDispatchDisposition|null>;
}
