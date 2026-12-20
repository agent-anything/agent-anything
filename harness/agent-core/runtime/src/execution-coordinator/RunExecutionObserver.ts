import type { ModelCallRef } from "@agent-anything/model-interaction";
import type { ContextProjection, ProjectionManifest } from "@agent-anything/context/projection";
import type { ActiveContext } from "@agent-anything/context/active-context";
import type { CompositeDefinitionRevision } from "@agent-anything/operation-composition/definition";
import type { CompositeExecutionSnapshot } from "@agent-anything/operation-composition/execution";
import type { DelegationResult } from "../delegation/index.js";
import type { RunResult } from "../run/index.js";
import type { CurrentTurnToolExposure, ToolExposureProof } from "@agent-anything/tools/selection";
import type { ToolRevisionRef } from "@agent-anything/tools/identity";
import type { TaskDecisionProposal } from "../decision/TaskDecisionActivity.js";

export type RunExecutionObservation = {
  readonly runId: string;
  readonly occurredAt: string | null;
} & (
  | {readonly kind:"answer_first_delivery";readonly delivery:import("./AnswerFirstDeliveryPort.js").AnswerFirstDelivery}
  | {readonly kind:"interaction_review";readonly review:import("./InteractionReviewPort.js").AcceptedInteractionReview;
      readonly origin:import("@agent-anything/agent-core/run").WorkConditionUse}
  | {readonly kind:"interaction_condition";readonly request:import("@agent-anything/interaction/protocol").InteractionRequestRef;
      readonly origin:import("@agent-anything/agent-core/run").WorkConditionUse;readonly stage:"opened"|"awaiting_owner"}
  | {readonly kind:"action_approval_applied";readonly request:import("@agent-anything/interaction/protocol").InteractionRequestRef;
      readonly actionId:string;readonly coverageId:string;readonly application:import("@agent-anything/interaction/records").InteractionApplicationRef}
  | {readonly kind:"work_arrangement";readonly entry:import("./WorkArrangementLedger.js").WorkArrangementCheckpoint[number];readonly sequence:number}
  | {readonly kind:"dormant_interaction_receipt";readonly request:import("@agent-anything/interaction/protocol").InteractionRequestRef;
      readonly receiptId:string; readonly submissionId:string; readonly commitId:string}
  | {readonly kind: "execution_recovery"; readonly recoveryId: string; readonly stage: "requested" | "activated" | "unavailable";
      readonly checkpointId: string | null; readonly revision: number | null; readonly code: string | null}
  | { readonly kind: "scheduling"; readonly call: ModelCallRef; readonly position: number;
      readonly disposition: "admitted" | "rejected" | "queued" | "dispatched"; readonly rule: string; readonly groupId: string | null; readonly reason: string | null }
  | { readonly kind: "context_projection"; readonly projection: ContextProjection | null; readonly manifest: ProjectionManifest }
  | { readonly kind: "context_committed"; readonly context: ActiveContext }
  | { readonly kind: "context_source"; readonly source: import("@agent-anything/context/contribution").ContextContribution["source"]; readonly value: unknown;
      readonly inputs?: readonly {readonly owner: string; readonly kind: string; readonly id: string; readonly revision: string}[] }
  | { readonly kind: "descendant_result"; readonly parentRunActionId: string; readonly raw: RunResult|null; readonly projected: DelegationResult;readonly narrative:import("../delegation/index.js").RetainedDelegationNarrative|null }
  | { readonly kind: "composite"; readonly parentRunActionId: string; readonly definition: CompositeDefinitionRevision; readonly snapshot: CompositeExecutionSnapshot }
  | { readonly kind: "tool_exposure"; readonly turnId: string; readonly exposure: CurrentTurnToolExposure; readonly proof: ToolExposureProof; readonly selected: readonly ToolRevisionRef[] }
  | { readonly kind: "controller_decision"; readonly turnId: string; readonly basisRevision: number; readonly decision: TaskDecisionProposal }
  | { readonly kind: "input_delivery_prepared"; readonly turnId: string;
      readonly batch: import("../decision/index.js").ControllerInputDeliveryBatch }
  | { readonly kind: "retry_event"; readonly event: import("../retry/index.js").RetryEvent }
  | { readonly kind: "run_input"; readonly input: import("@agent-anything/agent-core/input").RunInput;
      readonly delegationRequest?: import("../delegation/DelegationRequest.js").DelegationRequest | null;
      readonly configuration: Pick<import("./RunConfig.js").RunConfig, "limits" | "cancellationLimits" | "audit" | "telemetry"> }
  | { readonly kind: "operation_result"; readonly invocationId: string; readonly result: import("@agent-anything/operation-catalog/result").OperationResult }
  | { readonly kind: "operation_result_validation"; readonly invocationId: string;
      readonly validation: import("@agent-anything/operation-catalog/result").OperationResultValidation;
      readonly acceptedResult: import("@agent-anything/operation-catalog/result").OperationResultRef }
  | { readonly kind: "operation_request"; readonly invocationId: string; readonly parentRunActionId: string;
      readonly operation: import("@agent-anything/operation-catalog/identity").OperationDefinitionRevisionRef; readonly request: unknown; readonly requestOrigin: string }
  | { readonly kind: "operation_binding"; readonly invocationId: string; readonly resolution: import("@agent-anything/operation-catalog/binding").OperationBindingResolution }
);
export interface RunExecutionObserver { observe(observation: RunExecutionObservation): void }
export function publishRunExecutionObservation(observer: RunExecutionObserver | undefined, observation: RunExecutionObservation): void {
  if (!observer) return;
  try {
    const timed = observation.occurredAt === null && (observation.kind === "scheduling" || observation.kind === "tool_exposure")
      ? {...observation, occurredAt: new Date().toISOString()} : observation;
    void Promise.resolve(observer.observe(Object.freeze(timed))).catch(() => {});
  } catch { /* Observation has no execution authority. */ }
}
