import type {
  InteractionApplyInput,
  InteractionCreateInput,
  InteractionProtocol,
  InteractionProtocolRef,
  InteractionRequest,
  InteractionRequestRef,
  InteractionResolveInput,
} from "@agent-anything/interaction/protocol";
import type { InteractionApplicationRef } from "@agent-anything/interaction/records";
import {
  snapshotInteractionProtocolRef,
  snapshotInteractionRequest,
} from "@agent-anything/interaction/protocol";
import type {
  ApprovalApplicationOutcome,
  ApprovalDecisionSubmission,
  ApprovalRequirement,
  ApprovalReviewRequest,
  ValidatedApprovalDecision,
} from "./ApprovalContracts.js";
import { projectApprovalReviewRequest } from "./projectApprovalReviewRequest.js";
import { snapshotApprovalDecisionSubmission } from "./ApprovalSnapshots.js";

export const APPROVAL_INTERACTION_PROTOCOL: InteractionProtocolRef<"approval"> =
  Object.freeze({ owner: "permission", kind: "approval", revision: "1" });

export const SINGLE_ANSWER_APPROVAL_PROTOCOL: InteractionProtocolRef<"approval"> =
  Object.freeze({ owner: "permission", kind: "approval", revision: "2" });

export interface ApprovalInteractionSubject {
  readonly requirement: ApprovalRequirement;
  readonly pendingVersion: number;
  readonly createdAt: string;
}

export interface ApprovalInteractionResolution {
  readonly resolutionId: string;
  readonly decision: ValidatedApprovalDecision;
}

export interface ApprovalInteractionHandlers {
  validateDecision(
    subject: ApprovalInteractionSubject,
    submission: ApprovalDecisionSubmission,
    request: InteractionRequestRef<"approval">,
  ): ValidatedApprovalDecision;
  applyDecision(
    subject: ApprovalInteractionSubject,
    resolution: ApprovalInteractionResolution,
    request: InteractionRequestRef<"approval">,
    application: InteractionApplicationRef,
  ): ApprovalApplicationOutcome | Promise<ApprovalApplicationOutcome>;
  /** Read the original attempt. Absence of an owner reader does not prove non-application. */
  readonly observeDecision?: NonNullable<ApprovalInteractionProtocol["observeApplication"]>;
}

export type ApprovalInteractionProtocol = InteractionProtocol<
  "approval",
  ApprovalInteractionSubject,
  ApprovalReviewRequest,
  ApprovalDecisionSubmission,
  ApprovalInteractionResolution,
  ApprovalApplicationOutcome
>;

export function createApprovalInteractionProtocol(
  handlers: ApprovalInteractionHandlers,
): ApprovalInteractionProtocol {
  return approvalProtocol(handlers, APPROVAL_INTERACTION_PROTOCOL, null);
}

/** Explicit opt-in for a combination that supports a trusted clock and version-scoped admission. */
export function createSingleAnswerApprovalProtocol(
  handlers: ApprovalInteractionHandlers, clockId: string,
): ApprovalInteractionProtocol {
  if (!clockId) throw new TypeError("A single-answer approval binding requires its original trusted clock.");
  return approvalProtocol(handlers,SINGLE_ANSWER_APPROVAL_PROTOCOL,clockId);
}

function approvalProtocol(handlers: ApprovalInteractionHandlers, ref: InteractionProtocolRef<"approval">,
  clockId: string | null): ApprovalInteractionProtocol {
  return Object.freeze({
    ref: snapshotInteractionProtocolRef(ref),
    createRequest(input: InteractionCreateInput<
      ApprovalInteractionSubject,
      ApprovalReviewRequest
    >) {
      if (input.subject.pendingVersion !== input.requestVersion) {
        throw new TypeError(
          "Approval pending version must equal Interaction request version.",
        );
      }
      if (
        input.subjectRef.owner !== "permission" ||
        input.subjectRef.kind !== "approval" ||
        input.subjectRef.id !== input.subject.requirement.subject.actionId ||
        input.subjectRef.revision !==
          input.subject.requirement.subject.actionFingerprint
      ) {
        throw new TypeError(
          "Approval Interaction must bind the exact canonical Action subject revision.",
        );
      }
      return snapshotInteractionRequest({
        ref: {
          id: input.requestId,
          protocol: ref,
          requestVersion: input.requestVersion,
          subject: input.subjectRef,
        },
        subject: input.subject,
        ...(clockId === null ? {} : {receiptTerms: {
          answers: "single" as const, deadline: input.expiresAt === null
            ? {kind: "none" as const} : {kind: "trusted_receipt_before" as const, clockId},
        }}),
        correlation: input.correlation,
        parentRunAction: input.parentRunAction,
        presentation: input.presentation,
        expiresAt: input.expiresAt,
        createdAt: input.createdAt,
      }, snapshotApprovalSubject, (presentation) => presentation);
    },
    validateSubmission(
      request: InteractionRequest<
        "approval",
        ApprovalInteractionSubject,
        ApprovalReviewRequest
      >,
      candidate: unknown,
    ) {
      const subject = request.subject;
      const submission = snapshotApprovalDecisionSubmission(
        candidate as ApprovalDecisionSubmission,
      );
      if (
        submission.requestId !== request.ref.id ||
        submission.pendingVersion !== subject.pendingVersion ||
        submission.runId !== subject.requirement.subject.runId
      ) {
        throw new TypeError("Approval submission does not match the pending Interaction.");
      }
      return submission;
    },
    resolve(input: InteractionResolveInput<
      "approval",
      ApprovalDecisionSubmission,
      ApprovalInteractionSubject,
      ApprovalReviewRequest
    >) {
      const subject = input.request.subject;
      const decision = handlers.validateDecision(
        subject,
        input.submission,
        input.request.ref,
      );
      return Object.freeze({
        resolutionId: `approval-resolution:${input.submissionId}`,
        decision,
      });
    },
    ...(handlers.observeDecision ? {observeApplication: handlers.observeDecision.bind(handlers)} : {}),
    apply(input: InteractionApplyInput<
      "approval",
      ApprovalInteractionResolution,
      ApprovalInteractionSubject,
      ApprovalReviewRequest
    >) {
      return handlers.applyDecision(
        input.request.subject,
        input.resolution,
        input.request.ref,
        input.application,
      );
    },
  });
}

export function createApprovalInteractionPresentation(input: {
  readonly requestId: string;
  readonly requirement: ApprovalRequirement;
  readonly createdAt: string;
}): ApprovalReviewRequest {
  return projectApprovalReviewRequest({
    ...input.requirement,
    id: input.requestId,
    runId: input.requirement.subject.runId,
    actionId: input.requirement.subject.actionId,
    actionFingerprint: input.requirement.subject.actionFingerprint,
    createdAt: input.createdAt,
  } as import("./ApprovalContracts.js").ApprovalRequest);
}

function snapshotApprovalSubject(
  input: ApprovalInteractionSubject,
): ApprovalInteractionSubject {
  if (!Number.isSafeInteger(input.pendingVersion) || input.pendingVersion < 1) {
    throw new TypeError("Approval Interaction pending version must be positive.");
  }
  return Object.freeze({
    requirement: input.requirement,
    pendingVersion: input.pendingVersion,
    createdAt: input.createdAt,
  });
}
