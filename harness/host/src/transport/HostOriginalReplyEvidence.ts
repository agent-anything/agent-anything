import {interactionRequestKey,snapshotInteractionRequestRef,type InteractionRequestRef} from "@agent-anything/interaction/protocol";
import {snapshotInteractionTransportReceipt,type InteractionTransportReceipt} from "@agent-anything/interaction/records";
import type {InteractionSubmissionInput} from "@agent-anything/interaction/coordination";
import type {HostOriginalSubmission,HostReplyScope} from "./HostInteractionReplyIngress.js";

export type HostOriginalReplyReceipt=InteractionTransportReceipt;
interface ReplyEntry {
  readonly request:{readonly ref:InteractionRequestRef};
  readonly submission:InteractionSubmissionInput|null;
  readonly execution:{readonly receipts:readonly InteractionTransportReceipt[]};
}

/** Compare original versions, not presentation, name or the current selection. */
export function matchesHostReplyRequest(target:InteractionRequestRef, retained:InteractionRequestRef):boolean {
  return interactionRequestKey(snapshotInteractionRequestRef(target))===interactionRequestKey(retained);
}

export function originalHostReplyReceipt(scope:HostReplyScope,target:HostOriginalSubmission,entries:readonly ReplyEntry[]):HostOriginalReplyReceipt|null {
  const matching=entries.filter(r=>matchesHostReplyRequest(target.request,r.request.ref));
  if(matching.length>1)throw new TypeError("Ambiguous original reply record.");
  const row=matching[0],s=row?.submission;
  if(!row||!s||s.submissionId!==target.submissionId||!s.origin||
    s.origin.actorId!==scope.actorId||s.origin.threadId!==scope.threadId||s.origin.ownerRunId!==target.runId)return null;
  if(!matchesHostReplyRequest(target.request,s.request))throw new TypeError("Original submission refers to a different item.");
  const receipts=row.execution.receipts.filter(r=>r.submissionId===s.submissionId&&r.status==="accepted_for_resolution");
  if(receipts.length!==1||!matchesHostReplyRequest(target.request,receipts[0]!.request))throw new TypeError("Original acceptance is inconsistent.");
  return snapshotInteractionTransportReceipt(receipts[0]!);
}
