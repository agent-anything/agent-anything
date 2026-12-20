import {interactionRequestKey, snapshotInteractionRequestRef, type InteractionRequestRef} from "@agent-anything/interaction/protocol";
import {snapshotInteractionTransportReceipt} from "@agent-anything/interaction/records";
import {isInteractionSubmissionRejectionCode, type InteractionSubmissionOutcome} from "@agent-anything/interaction/coordination";
import {snapshotHostCommand, type HostInteractionSubmissionCommand} from "./HostCommand.js";

/** Supplied by the trusted session, never by the submitted form. */
export interface HostReplyScope {
  readonly actorId: string;
  readonly threadId: string;
}

export interface HostOriginalInteraction {
  readonly runId: string;
  readonly request: InteractionRequestRef;
}

export interface HostOriginalSubmission extends HostOriginalInteraction {
  readonly submissionId: string;
}

export type HostReplyDisposition =
  | {readonly status: "recorded"; readonly result: InteractionSubmissionOutcome}
  | {readonly status: "not_available"}
  | {readonly status: "unconfirmed"};

type OwnerReplyDisposition =
  | Exclude<HostReplyDisposition, {status:"recorded"}>
  | (Extract<HostReplyDisposition, {status:"recorded"}> & {readonly scope:HostReplyScope; readonly target:HostOriginalSubmission});

/** The owner checks eligibility at receipt. A query neither wakes work nor submits it again. */
export interface HostInteractionReplyOwner {
  receive(scope: HostReplyScope, command: HostInteractionSubmissionCommand): Promise<OwnerReplyDisposition>;
  readOriginal(scope: HostReplyScope, target: HostOriginalSubmission): Promise<OwnerReplyDisposition>;
}

const unavailable = Object.freeze({status: "not_available"} as const);
const unconfirmed = Object.freeze({status: "unconfirmed"} as const);

function checked(result: OwnerReplyDisposition, scope: HostReplyScope, target: HostOriginalSubmission): HostReplyDisposition {
  if (result.status === "not_available") return unavailable;
  if (result.status !== "recorded") return unconfirmed;
  if (result.scope.actorId !== scope.actorId || result.scope.threadId !== scope.threadId ||
      result.target.runId !== target.runId || result.target.submissionId !== target.submissionId ||
      interactionRequestKey(result.target.request) !== interactionRequestKey(target.request)) return unconfirmed;
  const outcome = result.result;
  const receipt = outcome.receipt === null ? null : snapshotInteractionTransportReceipt(outcome.receipt);
  if (receipt && (receipt.submissionId !== target.submissionId ||
      interactionRequestKey(receipt.request) !== interactionRequestKey(target.request))) return unconfirmed;
  if (outcome.status === "rejected") {
    if (!isInteractionSubmissionRejectionCode(outcome.code)) return unconfirmed;
    // A conflict may cite the prior acceptance. It is not a rejection receipt for this payload.
    return {status:"recorded", result:{status:outcome.status, code:outcome.code, receipt:receipt?.status === "rejected" ? receipt : null}};
  }
  if (!receipt || (outcome.status !== "accepted_for_resolution" && outcome.status !== "duplicate_identical") ||
      receipt.status !== outcome.status && !(outcome.status === "duplicate_identical" && receipt.status === "accepted_for_resolution")) return unconfirmed;
  return {status:"recorded", result:{status:outcome.status, receipt}};
}

function token(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && !/\s/.test(value);
}

export function createHostInteractionReplyIngress(session: HostReplyScope, owner: HostInteractionReplyOwner) {
  if (!token(session.actorId) || !token(session.threadId)) throw new TypeError("Missing trusted reply scope.");
  const scope = Object.freeze({actorId:session.actorId, threadId:session.threadId});
  return Object.freeze({
    async submit(candidate: unknown): Promise<HostReplyDisposition> {
      let parsed;
      try { parsed = snapshotHostCommand(candidate); } catch { return unavailable; }
      if (parsed.kind !== "interaction.submit") return unavailable;
      const target = {runId:parsed.runId, request:parsed.payload.request, submissionId:parsed.payload.submissionId};
      try { return checked(await owner.receive(scope, parsed), scope, target); }
      catch { return unconfirmed; }
    },
    async readOriginal(input: HostOriginalSubmission): Promise<HostReplyDisposition> {
      let target: HostOriginalSubmission;
      try {
        if (!input || !token(input.runId) || !token(input.submissionId)) return unavailable;
        target = Object.freeze({runId:input.runId, request:snapshotInteractionRequestRef(input.request), submissionId:input.submissionId});
      } catch { return unavailable; }
      try { return checked(await owner.readOriginal(scope, target), scope, target); }
      catch { return unconfirmed; }
    },
  });
}
