import type { RunActionRef } from "@agent-anything/agent-core/run-action";
import type { InteractionApplicationRef } from "../records/InteractionRecords.js";
import {snapshotInteractionReceiptTerms, type InteractionReceiptTerms} from "./InteractionReceiptTerms.js";
import {
  snapshotOperationCorrelation,
  type OperationCorrelation,
} from "@agent-anything/operation-catalog/identity";
import {
  dateTime,
  fail,
  positiveInteger,
  strictRecord,
  token,
} from "../contract/InteractionContractValidation.js";

export interface InteractionProtocolRef<TKind extends string = string> {
  readonly owner: string;
  readonly kind: TKind;
  readonly revision: string;
}

export interface InteractionSubjectRef<TKind extends string = string> {
  readonly owner: string;
  readonly kind: TKind;
  readonly id: string;
  readonly revision: string;
}

export interface InteractionRequestRef<TKind extends string = string> {
  readonly id: string;
  readonly protocol: InteractionProtocolRef<TKind>;
  readonly requestVersion: number;
  readonly subject: InteractionSubjectRef;
}

export interface InteractionCreateInput<TSubject, TPresentation> {
  readonly requestId: string;
  readonly requestVersion: number;
  readonly subject: TSubject;
  readonly subjectRef: InteractionSubjectRef;
  readonly correlation: OperationCorrelation;
  readonly parentRunAction: RunActionRef | null;
  readonly presentation: TPresentation;
  readonly expiresAt: string | null;
  readonly createdAt: string;
}

export interface InteractionRequest<
  TKind extends string,
  TSubject,
  TPresentation,
> {
  readonly ref: InteractionRequestRef<TKind>;
  /** The issuer's decision linking two published versions. Not an answer or inherited consent. */
  readonly succession?: {
    readonly previous: InteractionRequestRef;
    readonly reason: string;
    readonly decision: InteractionSubjectRef;
  };
  /** Absent on original protocol bindings; never infer new rules during restoration. */
  readonly receiptTerms?: InteractionReceiptTerms;
  readonly subject: TSubject;
  readonly correlation: OperationCorrelation;
  readonly parentRunAction: RunActionRef | null;
  readonly presentation: TPresentation;
  readonly expiresAt: string | null;
  readonly createdAt: string;
}

export interface InteractionResolveInput<
  TKind extends string,
  TSubmission,
  TSubject = unknown,
  TPresentation = unknown,
> {
  readonly request: InteractionRequest<TKind, TSubject, TPresentation>;
  readonly submissionId: string;
  readonly submission: TSubmission;
  readonly receivedAt: string;
}

export interface InteractionApplyInput<
  TKind extends string,
  TResolution,
  TSubject = unknown,
  TPresentation = unknown,
> {
  readonly request: InteractionRequest<TKind, TSubject, TPresentation>;
  readonly resolution: TResolution;
  /** Identity committed by the coordinator before the owner is called; not proof of an effect. */
  readonly application: InteractionApplicationRef;
  readonly resolvedAt: string;
}

/** Owner observation about the original application; never permission to call apply again. */
export type InteractionApplicationObservation<TApplication> =
  | {readonly status: "confirmed"; readonly application: InteractionApplicationRef;
      readonly basis: InteractionSubjectRef; readonly value: TApplication}
  | {readonly status: "confirmed_not_applied"; readonly application: InteractionApplicationRef;
      readonly basis: InteractionSubjectRef}
  | {readonly status: "unknown"; readonly application: InteractionApplicationRef; readonly reason: string};

export interface InteractionProtocol<
  TKind extends string,
  TSubject,
  TPresentation,
  TSubmission,
  TResolution,
  TApplication,
> {
  readonly ref: InteractionProtocolRef<TKind>;
  createRequest(
    input: InteractionCreateInput<TSubject, TPresentation>,
  ): InteractionRequest<TKind, TSubject, TPresentation>;
  /** Canonical delivered answer of this application, or null when the protocol cannot attest one. */
  originalAnswerBytes?(submission:unknown,applied:TApplication):Uint8Array|null;
  validateSubmission(
    request: InteractionRequest<TKind, TSubject, TPresentation>,
    candidate: unknown,
  ): TSubmission;
  resolve(
    input: InteractionResolveInput<TKind, TSubmission, TSubject, TPresentation>,
  ): TResolution;
  apply(
    input: InteractionApplyInput<TKind, TResolution, TSubject, TPresentation>,
  ): TApplication | Promise<TApplication>;
  observeApplication?(input: InteractionApplyInput<TKind, TResolution, TSubject, TPresentation>):
    Promise<InteractionApplicationObservation<TApplication>>;
}

export interface SafeInteractionEnvelope<TPresentation> {
  readonly request: InteractionRequestRef;
  readonly presentation: TPresentation;
  readonly disclosureClass: "public" | "internal" | "sensitive";
  readonly expiresAt: string | null;
}

export function snapshotInteractionProtocolRef<TKind extends string>(
  input: InteractionProtocolRef<TKind>,
  path = "InteractionProtocolRef",
): InteractionProtocolRef<TKind> {
  strictRecord(input, path, ["owner", "kind", "revision"]);
  return Object.freeze({
    owner: token(input.owner, `${path}.owner`),
    kind: token(input.kind, `${path}.kind`) as TKind,
    revision: token(input.revision, `${path}.revision`),
  });
}

export function snapshotInteractionSubjectRef<TKind extends string>(
  input: InteractionSubjectRef<TKind>,
  path = "InteractionSubjectRef",
): InteractionSubjectRef<TKind> {
  strictRecord(input, path, ["owner", "kind", "id", "revision"]);
  return Object.freeze({
    owner: token(input.owner, `${path}.owner`),
    kind: token(input.kind, `${path}.kind`) as TKind,
    id: token(input.id, `${path}.id`),
    revision: token(input.revision, `${path}.revision`),
  });
}

export function snapshotInteractionRequestRef<TKind extends string>(
  input: InteractionRequestRef<TKind>,
  path = "InteractionRequestRef",
): InteractionRequestRef<TKind> {
  strictRecord(input, path, ["id", "protocol", "requestVersion", "subject"]);
  return Object.freeze({
    id: token(input.id, `${path}.id`),
    protocol: snapshotInteractionProtocolRef(input.protocol, `${path}.protocol`),
    requestVersion: positiveInteger(input.requestVersion, `${path}.requestVersion`),
    subject: snapshotInteractionSubjectRef(input.subject, `${path}.subject`),
  });
}

export function snapshotInteractionRequest<
  TKind extends string,
  TSubject,
  TPresentation,
>(
  input: InteractionRequest<TKind, TSubject, TPresentation>,
  snapshotSubject: (subject: TSubject) => TSubject,
  snapshotPresentation: (presentation: TPresentation) => TPresentation,
): InteractionRequest<TKind, TSubject, TPresentation> {
  strictRecord(input, "InteractionRequest", [
    "ref",
    "receiptTerms",
    "succession",
    "subject",
    "correlation",
    "parentRunAction",
    "presentation",
    "expiresAt",
    "createdAt",
  ]);
  const createdAt = dateTime(input.createdAt, "InteractionRequest.createdAt");
  const expiresAt =
    input.expiresAt === null
      ? null
      : dateTime(input.expiresAt, "InteractionRequest.expiresAt");
  if (expiresAt !== null && Date.parse(expiresAt) <= Date.parse(createdAt)) {
    fail(
      "interaction_contract_invalid",
      "Interaction expiry must be later than its creation time.",
      "InteractionRequest.expiresAt",
    );
  }
  const correlation = snapshotOperationCorrelation(input.correlation);
  const parentRunAction =
    input.parentRunAction === null
      ? null
      : snapshotRunActionRef(
          input.parentRunAction,
          "InteractionRequest.parentRunAction",
        );
  if (correlation.kind === "run_action") {
    if (
      parentRunAction === null ||
      parentRunAction.run.id !== correlation.runAction.run.id ||
      parentRunAction.sequence !== correlation.runAction.sequence ||
      parentRunAction.id !== correlation.runAction.id
    ) {
      fail(
        "interaction_contract_invalid",
        "Run Action interaction correlation requires the exact parent Run Action.",
        "InteractionRequest.parentRunAction",
      );
    }
  } else if (parentRunAction !== null) {
    fail(
      "interaction_contract_invalid",
      "Only Run Action correlation may carry a parent Run Action.",
      "InteractionRequest.parentRunAction",
    );
  }
  const ref = snapshotInteractionRequestRef(input.ref, "InteractionRequest.ref");
  let succession: InteractionRequest<TKind,TSubject,TPresentation>["succession"];
  if (Object.hasOwn(input, "succession")) {
    const value = input.succession!;
    strictRecord(value, "InteractionRequest.succession", ["previous", "reason", "decision"]);
    const previous = snapshotInteractionRequestRef(value.previous, "InteractionRequest.succession.previous");
    if (previous.id === ref.id && previous.requestVersion >= ref.requestVersion) {
      fail("interaction_contract_invalid", "A successor cannot reuse an earlier or identical version.", "InteractionRequest.succession");
    }
    succession = Object.freeze({previous, reason: token(value.reason, "InteractionRequest.succession.reason"),
      decision: snapshotInteractionSubjectRef(value.decision, "InteractionRequest.succession.decision")});
  }
  return Object.freeze({
    ref,
    ...(succession ? {succession} : {}),
    ...(Object.hasOwn(input,"receiptTerms") ? {receiptTerms: snapshotInteractionReceiptTerms(input.receiptTerms!,expiresAt)} : {}),
    subject: snapshotSubject(input.subject),
    correlation,
    parentRunAction,
    presentation: snapshotPresentation(input.presentation),
    expiresAt,
    createdAt,
  });
}

export function snapshotSafeInteractionEnvelope<TPresentation>(
  input: SafeInteractionEnvelope<TPresentation>,
  snapshotPresentation: (presentation: TPresentation) => TPresentation,
): SafeInteractionEnvelope<TPresentation> {
  strictRecord(input, "SafeInteractionEnvelope", [
    "request",
    "presentation",
    "disclosureClass",
    "expiresAt",
  ]);
  if (!["public", "internal", "sensitive"].includes(input.disclosureClass)) {
    fail(
      "interaction_contract_invalid",
      "Unsupported Interaction disclosure class.",
      "SafeInteractionEnvelope.disclosureClass",
    );
  }
  return Object.freeze({
    request: snapshotInteractionRequestRef(
      input.request,
      "SafeInteractionEnvelope.request",
    ),
    presentation: snapshotPresentation(input.presentation),
    disclosureClass: input.disclosureClass,
    expiresAt:
      input.expiresAt === null
        ? null
        : dateTime(input.expiresAt, "SafeInteractionEnvelope.expiresAt"),
  });
}

function snapshotRunActionRef(input: RunActionRef, path: string): RunActionRef {
  strictRecord(input, path, ["run", "id", "sequence"]);
  strictRecord(input.run, `${path}.run`, ["id"]);
  return Object.freeze({
    run: Object.freeze({ id: token(input.run.id, `${path}.run.id`) }),
    id: token(input.id, `${path}.id`),
    sequence: positiveInteger(input.sequence, `${path}.sequence`),
  });
}
