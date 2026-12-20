import {createHash} from "node:crypto";
import {interactionRequestKey,snapshotInteractionRequestRef,snapshotInteractionSubjectRef,
  type InteractionRequestRef,type InteractionSubjectRef as Fact} from "@agent-anything/interaction/protocol";
import type {InteractionSubmissionInput} from "@agent-anything/interaction/coordination";
import {snapshotInteractionApplicationRef,type InteractionApplicationRef} from "@agent-anything/interaction/records";
import {sameRunCommitValue} from "./RunCommitValue.js";
import type {RetainedRunInteraction,RunInteractionCheckpoint} from "./RunInteractionCoordinator.js";

export interface AnswerDeliveryTerms {
  readonly sourceRule?:"applied_answer_v2";
  readonly request:InteractionRequestRef;readonly recipientRunId:string;readonly purpose:"task";
  readonly mode:"reference"|"verbatim";readonly basis:Fact;
}
export type AnswerRepresentationEvidence=
  | {kind:"verbatim";deliveredDigest:string}
  | {kind:"reference";material:Fact;detailDigest:string;access:Fact;protection:Fact;meaningReceipt:Fact};
export interface AnswerFirstUse {
  readonly request:InteractionRequestRef;readonly recipientRunId:string;readonly purpose:"task";
  readonly submissionId:string;readonly submissionDigest:string;readonly application:InteractionApplicationRef;
  /** Digest of the answer body, not of the submission envelope. */
  readonly answerDigest:string;readonly input:Fact;readonly part:Fact;readonly acceptance:Fact;
  readonly position:string;readonly representation:AnswerRepresentationEvidence;
}
export interface AppliedAnswerSource {
  readonly submissionId:string;readonly submissionDigest:string;readonly application:InteractionApplicationRef;readonly digest:string;
}
export function appliedAnswerSource(submission:InteractionSubmissionInput,application:InteractionApplicationRef,bytes:Uint8Array):AppliedAnswerSource{
  return {submissionId:submission.submissionId,submissionDigest:submission.contentDigest,application:snapshotInteractionApplicationRef(application),
    digest:"sha256:"+createHash("sha256").update(bytes).digest("hex")};
}
export interface AnswerFirstDelivery {readonly source?:AppliedAnswerSource;readonly terms:AnswerDeliveryTerms;readonly firstUse:AnswerFirstUse|null}
export interface AnswerFirstDeliveryOwner {
  readonly binding:{readonly id:string;readonly revision:string};
  terms(request:InteractionRequestRef,runId:string):AnswerDeliveryTerms|null;
  /** Consult the first accepted task input and its exact part. Not a send, model call or hold acquisition.
   * In reference mode the semantic owner attests to applicability and exceptions; material owner attests to readable original bytes. */
  observe(input:{terms:AnswerDeliveryTerms;submission:InteractionSubmissionInput;application:InteractionApplicationRef}):Promise<AnswerFirstUse|null>;
}
export interface AnswerFirstDeliveryPort {
  read(request:InteractionRequestRef):Promise<AnswerFirstDelivery|null>;
  reconcile(request:InteractionRequestRef):Promise<AnswerFirstDelivery|null>;
}
export function retainAnswerTerms(request:InteractionRequestRef,runId:string,t:AnswerDeliveryTerms):AnswerDeliveryTerms{
  if(interactionRequestKey(request)!==interactionRequestKey(snapshotInteractionRequestRef(t.request))||t.recipientRunId!==runId||
    t.purpose!=="task"||(t.mode!=="reference"&&t.mode!=="verbatim"))throw new TypeError("answer_terms_scope_invalid");
  if(t.sourceRule!==undefined&&t.sourceRule!=="applied_answer_v2")throw new TypeError("answer_source_rule_unknown");
  return {...(t.sourceRule?{sourceRule:t.sourceRule}:{}),request:snapshotInteractionRequestRef(request),recipientRunId:runId,purpose:"task",mode:t.mode,basis:snapshotInteractionSubjectRef(t.basis)};
}
export function retainAnswerUse(t:AnswerDeliveryTerms,submission:InteractionSubmissionInput,app:InteractionApplicationRef,r:AnswerFirstUse,original?:AppliedAnswerSource):AnswerFirstUse {
  if(t.sourceRule==="applied_answer_v2"&&(!original||original.submissionId!==submission.submissionId||
    original.submissionDigest!==submission.contentDigest||!sameRunCommitValue(original.application,app)||
    original.digest!==r.answerDigest))throw new TypeError("answer_use_original_body_mismatch");
  const application=snapshotInteractionApplicationRef(r.application);
  if(typeof r.position!=="string"||!r.position.trim()||r.position.length>512||
    interactionRequestKey(snapshotInteractionRequestRef(r.request))!==interactionRequestKey(t.request)||r.purpose!=="task"||
    r.recipientRunId!==t.recipientRunId||r.submissionId!==submission.submissionId||r.submissionDigest!==submission.contentDigest||
    !sameRunCommitValue(application,app)||!/^sha256:[a-f0-9]{64}$/.test(r.answerDigest))throw new TypeError("answer_use_source_mismatch");
  const p=r.representation,f=snapshotInteractionSubjectRef;
  let representation:AnswerRepresentationEvidence;
  if(p.kind==="verbatim"&&p.deliveredDigest===r.answerDigest)representation={kind:p.kind,deliveredDigest:p.deliveredDigest};
  else if(t.mode==="reference"&&p.kind==="reference"&&p.detailDigest===r.answerDigest)
    representation={kind:p.kind,material:f(p.material),detailDigest:p.detailDigest,access:f(p.access),protection:f(p.protection),meaningReceipt:f(p.meaningReceipt)};
  else throw new TypeError("answer_first_representation_invalid");
  return {request:t.request,recipientRunId:t.recipientRunId,purpose:"task",submissionId:r.submissionId,submissionDigest:r.submissionDigest,
    application,answerDigest:r.answerDigest,input:f(r.input),part:f(r.part),acceptance:f(r.acceptance),position:r.position,representation};
}
export function retainAnswerDelivery(runId:string,row:Pick<RetainedRunInteraction,"request"|"answerDelivery"|"submission"|"application"|"settlement">){
  if(!row.answerDelivery)return null;
  const terms=retainAnswerTerms(row.request.ref,runId,row.answerDelivery.terms),use=row.answerDelivery.firstUse;
  if(use&&(!row.submission||!row.application||row.settlement?.status!=="resolved"))throw new TypeError("answer_use_without_original_answer");
  const source=row.answerDelivery.source;
  if(source&&(!row.submission||!row.application||terms.sourceRule!=="applied_answer_v2"||!/^sha256:[a-f0-9]{64}$/.test(source.digest)||
    source.submissionId!==row.submission.submissionId||source.submissionDigest!==row.submission.contentDigest||
    !sameRunCommitValue(source.application,row.application)))throw new TypeError("answer_source_binding_invalid");
  return {terms,...(source?{source:structuredClone(source)}:{}),firstUse:use?retainAnswerUse(terms,row.submission!,row.application!,use,source):null};
}
export function retainedAnswerDelivery(c:RunInteractionCheckpoint,q:InteractionRequestRef){
  const key=interactionRequestKey(snapshotInteractionRequestRef(q)),row=c.records.find(x=>interactionRequestKey(x.request.ref)===key);
  return row?retainAnswerDelivery(c.runId,row):null;
}
