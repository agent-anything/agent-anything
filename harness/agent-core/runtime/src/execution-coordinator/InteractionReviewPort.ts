import type {WorkConditionUse} from "@agent-anything/agent-core/run";
import {createHash} from "node:crypto";
import {interactionRequestKey,snapshotInteractionRequestRef,snapshotInteractionSubjectRef,
  type InteractionRequestRef,type InteractionSubjectRef} from "@agent-anything/interaction/protocol";

type Fact=InteractionSubjectRef;
export interface InteractionReviewRequest {
  readonly request:InteractionRequestRef;
  /** Original event, not the text of a late answer and not authority to reopen. */
  readonly trigger:Fact;
}
export interface InteractionReviewReferral {
  readonly request:InteractionRequestRef;
  readonly origin:WorkConditionUse;
  readonly closure:"expired"|"invalidated";
}
export type InteractionReviewRoute=
  | {readonly kind:"publish_successor";readonly successor:InteractionRequestRef}
  | {readonly kind:"await_source";readonly wake:Fact}
  | {readonly kind:"transfer";readonly target:Fact}
  | {readonly kind:"deliver_limitation";readonly limitation:Fact};
export interface InteractionReviewDecision {
  readonly custody:Fact;
  readonly basis:Fact;
  readonly route:InteractionReviewRoute;
}
export interface AcceptedInteractionReview extends InteractionReviewRequest {
  readonly decision:InteractionReviewDecision;
  /** From the receiving boundary, distinct from custody or intent. */
  readonly receipt:Fact|null;
}
export type InteractionReviewState=
  | {readonly status:"awaiting_owner";readonly original:InteractionRequestRef;readonly origin:WorkConditionUse}
  | {readonly status:"accepted";readonly review:AcceptedInteractionReview};

export interface InteractionReviewPort {
  accept(input:InteractionReviewRequest):Promise<InteractionReviewState|null>;
  /** Only a previously accepted issuer route can open its exact successor. Not a reply. */
  publish(original:InteractionRequestRef):Promise<InteractionRequestRef|null>;
  read(original:InteractionRequestRef):Promise<InteractionReviewState|null>;
  /** Read an existing publication/transfer. Never publish or execute on a retry. */
  reconcile(original:InteractionRequestRef):Promise<InteractionReviewState|null>;
}

/** For a stopped Run. Read original, committed records without activating a protocol or reacquiring reply rights. */
export function retainedReviewState(checkpoint:import("./RunInteractionCoordinator.js").RunInteractionCheckpoint,
  original:InteractionRequestRef):InteractionReviewState|null{
  const key=interactionRequestKey(snapshotInteractionRequestRef(original));
  const record=checkpoint.records.find(r=>interactionRequestKey(r.request.ref)===key);
  if(!record?.origin||record.submission!==null||(record.settlement?.status!=="expired"&&record.settlement?.status!=="invalidated"))
    return null;
  const origin=record.origin;
  if(origin.work.run.id!==checkpoint.runId)throw new TypeError("interaction_review_owner_mismatch");
  if(!record.review){
    if(!record.reviewReferral)return null;
    assertReviewReferral(record.reviewReferral,original,origin,record.settlement.status);
    return {status:"awaiting_owner",original:structuredClone(record.request.ref),origin:structuredClone(origin)};
  }
  const review=retainReview(original,origin,record.review),route=review.decision.route;
  if(review.receipt && route.kind==="publish_successor"){
    const next=checkpoint.records.find(r=>interactionRequestKey(r.request.ref)===interactionRequestKey(route.successor));
    const link=next?.request.succession;
    if(!link||interactionRequestKey(link.previous)!==key||!sameFact(link.decision,review.decision.custody)||
      !sameFact(review.receipt,publicationReceipt(route.successor)))throw new TypeError("interaction_review_publication_receipt_invalid");
  }
  return {status:"accepted",review};
}
export function assertReviewReferral(ref:InteractionReviewReferral,request:InteractionRequestRef,origin:WorkConditionUse,closure:string){
  const a=ref.origin;
  if(interactionRequestKey(snapshotInteractionRequestRef(ref.request))!==interactionRequestKey(request)||ref.closure!==closure||
    a.work.run.id!==origin.work.run.id||a.work.id!==origin.work.id||a.work.revision!==origin.work.revision||
    a.condition.owner!==origin.condition.owner||a.condition.id!==origin.condition.id||a.condition.revision!==origin.condition.revision)
    throw new TypeError("interaction_review_referral_mismatch");
}
function sameFact(a:Fact,b:Fact){return a.id===b.id&&a.owner===b.owner&&a.kind===b.kind&&a.revision===b.revision;}
export function publicationReceipt(s:InteractionRequestRef):Fact{
  return {owner:s.protocol.owner,kind:"published_interaction",
    id:"sha256:"+createHash("sha256").update(interactionRequestKey(s)).digest("hex"),revision:String(s.requestVersion)};
}

export interface InteractionReviewOwner {
  /** Pure admission by the original semantic owner. Resolve trigger and scope from owner-held facts. */
  assess(input:InteractionReviewRequest & {readonly origin:WorkConditionUse;readonly closure:"open"|"expired"|"invalidated"}):InteractionReviewDecision|null;
  /** Supply a still-valid, answerable proposal from the issuer. Do not copy old consent or resurrect a settled attempt. */
  prepareSuccessor?(input:AcceptedInteractionReview & {readonly origin:WorkConditionUse}):
    Omit<import("./RunInteractionCoordinator.js").OpenRuntimeInteractionInput,"executionFlow">|null;
  /** Pure lookup of the original recipient's durable receipt, not an instruction to deliver. */
  readReceipt(input:AcceptedInteractionReview & {readonly origin:WorkConditionUse}):Fact|null;
}

export function retainReview(original:InteractionRequestRef,use:WorkConditionUse,r:AcceptedInteractionReview):AcceptedInteractionReview {
  const f=snapshotInteractionSubjectRef, request=snapshotInteractionRequestRef(r.request), custody=f(r.decision.custody);
  if(interactionRequestKey(original)!==interactionRequestKey(request)||custody.owner!==use.condition.owner)
    throw new TypeError("interaction_review_owner_mismatch");
  let route:InteractionReviewRoute;
  const v=r.decision.route;
  switch(v.kind){
    case "publish_successor":{
      const successor=snapshotInteractionRequestRef(v.successor);
      if(successor.protocol.owner!==original.protocol.owner||
        (successor.id===original.id && successor.requestVersion<=original.requestVersion))
        throw new TypeError("interaction_review_successor_invalid");
      route={kind:v.kind,successor};break;
    }
    case "await_source":route={kind:v.kind,wake:f(v.wake)};break;
    case "transfer":route={kind:v.kind,target:f(v.target)};break;
    case "deliver_limitation":route={kind:v.kind,limitation:f(v.limitation)};break;
    default:throw new TypeError("interaction_review_route_invalid");
  }
  return {request,trigger:f(r.trigger),decision:{custody,basis:f(r.decision.basis),route},receipt:r.receipt===null?null:f(r.receipt)};
}
