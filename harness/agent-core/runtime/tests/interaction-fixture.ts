import { createInteractionProtocolRegistrySnapshot } from "@agent-anything/interaction/coordination";
import {
  snapshotInteractionRequest,
  type InteractionApplyInput,
  type InteractionReceiptTerms,
  type InteractionProtocolRef,
  type InteractionRequestRef,
} from "@agent-anything/interaction/protocol";
import {RunInteractionCoordinator, type OpenRuntimeInteractionInput, type RunInteractionCoordinatorDependencies} from "../src/execution-coordinator/RunInteractionCoordinator.js";

export const NOW = "2026-08-14T00:00:00.000Z";

export function createFixture(overrides: Partial<RunInteractionCoordinatorDependencies> = {}, apply?: (input: InteractionApplyInput<string,unknown>) => unknown,
  receiptTerms?: InteractionReceiptTerms) {
  const ref: InteractionProtocolRef<"question"> = {
    owner: "test-owner",
    kind: "question",
    revision: receiptTerms ? "2" : "1",
  };
  const protocol = {
    ref,
    createRequest(input: any) {
      return snapshotInteractionRequest({
        ref: {
          id: input.requestId,
          protocol: ref,
          requestVersion: input.requestVersion,
          subject: input.subjectRef,
        },
        subject: input.subject,
        ...(receiptTerms ? {receiptTerms} : {}),
        correlation: input.correlation,
        parentRunAction: input.parentRunAction,
        presentation: input.presentation,
        expiresAt: input.expiresAt,
        createdAt: input.createdAt,
      }, snapshot, snapshot);
    },
    validateSubmission(_request: unknown, candidate: unknown) {
      if (
        typeof candidate !== "object" ||
        candidate === null ||
        !("actorId" in candidate) ||
        candidate.actorId !== "eligible"
      ) {
        throw new TypeError("The responder is not eligible.");
      }
      return snapshot(candidate);
    },
    resolve({ submission }: any) {
      return submission;
    },
    apply(input: InteractionApplyInput<string,unknown>) {
      return apply ? apply(input) : input.resolution;
    },
  };
  const dependencies: RunInteractionCoordinatorDependencies = {
    runId: "run-1",
    registry: createInteractionProtocolRegistrySnapshot("runner-interactions", [{
      ref,
      protocol,
    }]),
    now: () => NOW,
    createId: (kind, index) => `${kind}-${index}`,
    onOpened: () => undefined,
    onSettled: () => undefined,
    ...overrides,
  };
  const coordinator = new RunInteractionCoordinator(dependencies);
  return { coordinator, dependencies, protocol:ref };
}

export function openInput(
  overrides: Partial<OpenRuntimeInteractionInput> = {},
): OpenRuntimeInteractionInput {
  return {
    requestId: "request-1",
    protocol: { owner: "test-owner", kind: "question", revision: "1" },
    subject: { question: "Continue?" },
    subjectRef: {
      owner: "test-owner",
      kind: "question-subject",
      id: "subject-1",
      revision: "1",
    },
    correlation: {
      kind: "owner_operation",
      owner: "test-owner",
      operationId: "question-1",
      operationRevision: "1",
    },
    parentRunAction: null,
    presentation: { title: "Question" },
    requestVersion: 1,
    expiresAt: null,
    blockingScope: "branch",
    createdAt: NOW,
    ...overrides,
  };
}

export function submission(input: {
  readonly request: InteractionRequestRef;
  readonly submissionId: string;
  readonly contentDigest?: string;
  readonly payload?: unknown;
}) {
  return {
    request: input.request,
    submissionId: input.submissionId,
    contentDigest: input.contentDigest ?? "sha256:answer",
    payload: input.payload ?? { actorId: "eligible", answer: "yes" },
    receivedAt: NOW,
  };
}

function snapshot<T>(input: T): T {
  return Object.freeze(structuredClone(input));
}
