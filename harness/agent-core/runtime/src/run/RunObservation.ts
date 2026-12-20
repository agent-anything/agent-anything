import type { ObservationEnvelope, RunActionRef } from "@agent-anything/agent-core/run-action";
import type { OperationFailure, OperationResult } from "@agent-anything/operation-catalog/result";
import type { ToolCallAttempt } from "@agent-anything/tools/invocation";
import type { FailedToolResult, ToolResult } from "@agent-anything/tools/result";
import type { PlanUpdateOutcome } from "../plan/PlanObservation.js";
import type { DelegationResult, DescendantProgress } from "../delegation/index.js";

export interface RunObservationLowerRef {
  readonly owner: string;
  readonly kind: string;
  readonly id: string;
  readonly revision: string | null;
}

export type RunObservationPayload =
  | { readonly kind:"work_change";readonly disposition:import("../execution-coordinator/WorkArrangementPort.js").WorkChangeDisposition }
  | { readonly kind: "plan_update"; readonly result: PlanUpdateOutcome }
  | { readonly kind: "handoff"; readonly status: "applied" | "rejected"; readonly code: string | null }
  | { readonly kind: "operation"; readonly result: OperationResult; readonly toolResult: ToolResult | null }
  | { readonly kind: "operation_rejected"; readonly owner: string; readonly code: string; readonly message: string }
  | {
      readonly kind: "tool_rejected";
      readonly attempt: ToolCallAttempt;
      readonly code: string;
      readonly message: string;
      readonly toolResult: FailedToolResult;
    }
  | { readonly kind: "model_call_rejected"; readonly code: string; readonly message: string }
  | { readonly kind: "interaction"; readonly owner: string; readonly status: "resolved" | "expired" | "cancelled" | "invalidated" | "failed"; readonly contentDigest: string | null; readonly value: unknown; readonly toolResult: ToolResult | null }
  | { readonly kind: "descendant_run"; readonly childRunId: string | null; readonly status: "succeeded" | "partial" | "failed" | "unavailable" | "denied" | "cancelled" | "timed_out" | "invalid" | "unknown_effect"; readonly output: unknown; readonly failure: OperationFailure | null; readonly toolResult: ToolResult; readonly result: DelegationResult | null }
  | { readonly kind: "descendant_progress"; readonly progress: DescendantProgress; readonly output: unknown; readonly toolResult: ToolResult | null }
  | { readonly kind: "descendant_result_transfer"; readonly childRunId: string; readonly result: DelegationResult | null; readonly status: "succeeded" | "partial" | "failed" | "unavailable" | "denied" | "cancelled" | "timed_out" | "invalid" | "unknown_effect"; readonly output: unknown; readonly failure: OperationFailure | null };

export interface RunObservation {
  readonly id: string;
  readonly runId: string;
  readonly actionId: string;
  readonly kind: string;
  readonly createdAt: string;
  readonly metadata: Readonly<Record<string, unknown>>;
  readonly owner: string;
  readonly runAction: RunActionRef;
  readonly lowerRefs: readonly RunObservationLowerRef[];
  readonly payload: RunObservationPayload;
}

export type RunObservationEnvelope = ObservationEnvelope<RunObservationPayload>;

export function createRunObservation(input: RunObservation): RunObservation {
  return deepFreeze({
    ...input,
    lowerRefs: [...input.lowerRefs],
    metadata: { ...input.metadata },
  });
}

function deepFreeze<T>(value: T, seen = new WeakSet<object>()): T {
  if (value === null || typeof value !== "object" || seen.has(value)) return value;
  seen.add(value);
  for (const child of Object.values(value)) deepFreeze(child, seen);
  return Object.freeze(value);
}
