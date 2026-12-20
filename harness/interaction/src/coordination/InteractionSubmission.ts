import type { InteractionRequestRef } from "../protocol/index.js";
import type {
  InteractionApplicationRef,
  InteractionResolutionRef,
  InteractionTransportReceipt,
} from "../records/index.js";

export interface InteractionSubmissionInput {
  /** Assigned by a scoped Host ingress, never taken from a form or its payload. */
  readonly origin?: {readonly actorId:string; readonly threadId:string; readonly ownerRunId:string};
  readonly request: InteractionRequestRef;
  readonly submissionId: string;
  readonly contentDigest: string;
  readonly payload: unknown;
  readonly receivedAt: string;
}

const rejectionCodes = [
  "interaction_not_pending", "interaction_version_stale", "interaction_submission_conflict",
  "interaction_submission_invalid", "run_settled", "interaction_answer_already_claimed", "interaction_receipt_deadline_elapsed",
] as const;
export type InteractionSubmissionRejectionCode = (typeof rejectionCodes)[number];
export function isInteractionSubmissionRejectionCode(code: unknown): code is InteractionSubmissionRejectionCode {
  return rejectionCodes.some(known => known === code);
}

export type InteractionSubmissionOutcome =
  | {
      readonly status: "accepted_for_resolution" | "duplicate_identical";
      readonly receipt: InteractionTransportReceipt;
    }
  | {
      readonly status: "rejected";
      readonly code: InteractionSubmissionRejectionCode;
      readonly receipt: InteractionTransportReceipt | null;
    };

export interface InteractionAppliedOutcome {
  readonly request: InteractionRequestRef;
  readonly resolution: InteractionResolutionRef;
  readonly application: InteractionApplicationRef | null;
  readonly value: unknown;
}
