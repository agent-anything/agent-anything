import type { AgentDefinitionRevisionRef } from "@agent-anything/agent-core/agent";
import type { TaskDecisionActivityRef } from "@agent-anything/agent-core/control";
import type {
  RunActionEnvelope,
  RunActionProvenance,
} from "@agent-anything/agent-core/run-action";
import type { RunItemEnvelope } from "@agent-anything/agent-core/run-item";
import type { InteractionRequestRef } from "@agent-anything/interaction/protocol";
import type { PlanProjection } from "../plan/index.js";
import type { TaskDecisionModelItem } from "../decision/TaskDecisionActivity.js";
import type { PendingRunSubject } from "./PendingRunSubject.js";
import type { RunCancellationSummary } from "./RunCancellation.js";
import type { RunSteeringApplication } from "./RunSteering.js";
import type { RunFailureCause } from "./RunFailure.js";
import type { RunObservation } from "./RunObservation.js";
import type { RunResultStatus } from "./RunStatus.js";
import type {
  RunCauseSourceRef,
  RunSettlement,
  RunSettlementCauseRecord,
} from "./RunSettlement.js";
import type { RunResumeRequest, RunSuspension } from "./RunSuspension.js";
import type { ToolRevisionRef } from "@agent-anything/tools/identity";
import type { ToolBindingUnavailableReason } from "@agent-anything/tools/selection";
import type { AgentInstructionBindingRef } from "../instructions/index.js";
import type { ModelCallRef, ModelToolResult } from "@agent-anything/model-interaction";
import type { TaskDecisionFeedback } from "../decision/index.js";

export interface ControllerToolExposureRecord {
  readonly proofId: string;
  readonly controllerRequestId: string;
  readonly manifestId: string;
  readonly selectionRevision: string;
  readonly contentRevision: string;
  readonly basisRevision: string;
  readonly catalogRevision: string;
  readonly exposedTools: readonly ToolRevisionRef[];
  readonly exposedToolCount: number;
  readonly omittedToolCount: number;
  readonly omissionReasons: readonly ToolBindingUnavailableReason[];
}

export type RuntimeRunActionSubject =
  | { readonly kind: "state_transition"; readonly transition: "plan_update" | "handoff" | "work_change" }
  | { readonly kind: "operation"; readonly invocationId: string | null; readonly requestOrigin: "automatic_stage" | "controller_protocol" | "tool_request" | "composite" | "descendant" }
  | { readonly kind: "tool"; readonly toolCallId: string }
  | { readonly kind: "model_call_rejection"; readonly modelCallRef: ModelCallRef }
  | { readonly kind: "interaction"; readonly request: InteractionRequestRef | null };

export type RuntimeRunActionProvenance =
  | (Extract<RunActionProvenance, { readonly kind: "controller" }> & {
      readonly modelCallRef: ModelCallRef | null;
    })
  | Exclude<RunActionProvenance, { readonly kind: "controller" }>;

export type RuntimeRunAction = Omit<
  RunActionEnvelope<RuntimeRunActionSubject>,
  "provenance"
> & { readonly provenance: RuntimeRunActionProvenance };

export type RunItemPayload<TOutput = unknown> =
  | {
      readonly kind: "controller_turn";
      readonly turn: TaskDecisionActivityRef;
      readonly status: "decided" | "failed" | "interrupted";
      readonly decisionKind: "advance" | "continue_with_feedback" | "propose_completion" | null;
      readonly instructionBinding: AgentInstructionBindingRef;
      readonly toolExposure: ControllerToolExposureRecord;
      readonly modelItems: readonly TaskDecisionModelItem[];
      readonly openingReceipt?: import("../decision/TaskConversation.js").ConversationOpeningReceipt | null;
      readonly resultPresentationReceipt?: import("../decision/SelectedResultPresentation.js").SelectedResultPresentationReceipt | null;
      readonly responseRejection?: import("../decision/TaskModelResponseRejection.js").TaskModelResponseRejection | null;
      readonly failure: RunFailureCause | null;
    }
  | { readonly kind: "run_action"; readonly action: RuntimeRunAction }
  | { readonly kind: "model_call_settlement"; readonly result: ModelToolResult }
  | { readonly kind: "observation"; readonly observation: RunObservation }
  | {
      readonly kind: "state_transition";
      readonly transition: "plan";
      readonly previousRevision: number | null;
      readonly plan: PlanProjection;
    }
  | {
      readonly kind: "state_transition";
      readonly transition: "active_agent";
      readonly previousAgent: AgentDefinitionRevisionRef;
      readonly activeAgent: AgentDefinitionRevisionRef;
      readonly previousInstructionBinding: AgentInstructionBindingRef;
      readonly activeInstructionBinding: AgentInstructionBindingRef;
      readonly reason: string;
    }
  | {
      readonly kind: "state_transition";
      readonly transition: "steering";
      readonly steering: RunSteeringApplication;
    }
  | {
      readonly kind: "pending_transition";
      readonly transition: "opened" | "resolved" | "expired" | "cancelled" | "invalidated" | "failed";
      readonly pending: PendingRunSubject;
      readonly recordRef: string | null;
    }
  | {
      readonly kind: "retry_transition";
      readonly transition: "ready";
      readonly pending: Extract<PendingRunSubject, { readonly kind: "retry_wait" }>;
    }
  | { readonly kind: "cancellation_transition"; readonly transition: "requested" | "settled"; readonly cancellation: RunCancellationSummary }
  | { readonly kind: "controller_feedback"; readonly feedback: TaskDecisionFeedback; readonly turn: TaskDecisionActivityRef }
  | { readonly kind: "input_notification"; readonly notification: import("../execution-coordinator/RunInputNotifications.js").RunInputNotification }
  | { readonly kind: "input_delivery";
      readonly batch: import("../decision/index.js").ControllerInputDeliveryBatch;
      readonly receipt: import("../decision/index.js").ControllerInputDeliveryReceipt;
      readonly turn: TaskDecisionActivityRef }
  | { readonly kind: "input_delivery_closed"; readonly reason: RunResultStatus;
      readonly entries: readonly import("../execution-coordinator/RunInputNotifications.js").RunInputNotification[] }
  | {
      readonly kind: "completion_acceptance";
      readonly source: RunCauseSourceRef;
      readonly candidateId: string;
      readonly candidateRevision: string;
      readonly completionSource: import("../decision/index.js").CompletionSource;
      readonly basisRevision: number;
      readonly acceptedAt: string;
    }
  | {
      readonly kind: "suspension_transition";
      readonly transition: "suspended";
      readonly suspension: RunSuspension;
      readonly resume: null;
    }
  | {
      readonly kind: "suspension_transition";
      readonly transition: "resumed";
      readonly suspension: RunSuspension;
      readonly resume: RunResumeRequest;
    }
  | {
      readonly kind: "settlement_cause";
      readonly cause: RunSettlementCauseRecord;
    }
  | {
      readonly kind: "terminal_transition";
      readonly status: RunResultStatus;
      readonly settlement: RunSettlement<TOutput>;
      readonly cause: RunSettlementCauseRecord;
    };

export type RunItem<TOutput = unknown> = RunItemEnvelope<RunItemPayload<TOutput>>;
