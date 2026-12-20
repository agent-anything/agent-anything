import type {
  ActionPreparationRecord, PreparedActionRecord, ActionDispatchIntent, ActionAttemptResultRecord,
  ActionSettlementRecord, ActionRetryRecord, ActionRecoveryRecords,
} from "@agent-anything/action-execution/enforcement";
import type { RunCommit, RunCommitReceipt, RunTreeCommit, RunTreeCommitReceipt, RunTreeRecoveryRecords } from "@agent-anything/agent-runtime/execution-coordinator";
import type { CompositeCommit } from "@agent-anything/operation-composition/execution";
import type { AgentHookInvocationCheckpoint } from "@agent-anything/agent-hooks/execution";
import type { ShellSessionCommit } from "@agent-anything/helarc-local-environment/command";
import type {StoredProcessCheckpoint as ProcessCheckpoint} from "./ExecutionEnvironmentProtection.js";
import type { HelarcExecutionAdmission, HelarcExecutionDiscovery } from "./HelarcExecutionAdmission.js";
import type { ExecutionEvidenceRecord, ExecutionEvidenceRef, CompensationAssociation } from "@agent-anything/operation-catalog/evidence";
import type {ExecutionReferenceTransfer, ExecutionReferencePage} from "@agent-anything/operation-catalog/evidence";
import type { FileMaterialPreparation, FileMaterialRecord, FileMaterialReservation, FileMaterialRead } from "@agent-anything/helarc-local-environment/filesystem";
import type { ExecutionErrorDetails } from "../diagnostics/ExecutionErrorDetails.js";
import type {ExecutionContentBlock, ExecutionContentRoot} from "./ExecutionContent.js";
import type {ExecutionPerformanceEvent} from "../diagnostics/ExecutionPerformance.js";
import type {ContextMaterialCommand, ContextMaterialValue} from "./ContextMaterialDatabase.js";

export type ExecutionOwnerCommit =
  | {readonly kind: "run"; readonly value: RunCommit}
  | {readonly kind: "composite"; readonly value: CompositeCommit};

export type ActionOwnerRecord =
  | { readonly kind: "prepared_action"; readonly value: PreparedActionRecord }
  | { readonly kind: "preparation"; readonly value: ActionPreparationRecord }
  | { readonly kind: "dispatch_intent"; readonly value: ActionDispatchIntent }
  | { readonly kind: "attempt_result"; readonly value: ActionAttemptResultRecord }
  | { readonly kind: "retry"; readonly value: ActionRetryRecord }
  | { readonly kind: "settlement"; readonly value: ActionSettlementRecord };

export interface ExecutionRecordReceipt {
  readonly recordId: string;
  readonly generation: number;
  readonly sequence: number;
  readonly digest: string;
}

export interface ExecutionRetentionPin {
  readonly ownerId: string;
  readonly reason: "unfinished_run" | "undelivered_result" | "unsettled_process" | "file_material" | "context_material" | "activity_handoff" | "protocol_evidence";
}

export type FileMaterialStoreCommand =
  | {readonly kind: "reserve"; readonly preparation: FileMaterialPreparation}
  | {readonly kind: "append"; readonly reference: ExecutionEvidenceRef<"material">; readonly offset: number; readonly base64: string}
  | {readonly kind: "publish"; readonly reference: ExecutionEvidenceRef<"material">; readonly digest: string; readonly at: string}
  | {readonly kind: "read"; readonly reference: ExecutionEvidenceRef<"material">}
  | {readonly kind: "read_range"; readonly reference: ExecutionEvidenceRef<"material">; readonly offset: number; readonly length: number}
  | {readonly kind: "abort"; readonly reference: ExecutionEvidenceRef<"material">; readonly reason: string; readonly at: string}
  | {readonly kind: "pin"; readonly reference: ExecutionEvidenceRef<"material">; readonly ownerId: string}
  | {readonly kind: "release"; readonly reference: ExecutionEvidenceRef<"material">; readonly ownerId: string; readonly at: string}
  | {readonly kind: "expire"; readonly at: string};

export type FileMaterialStoreValue = FileMaterialRecord | readonly FileMaterialRecord[] | FileMaterialReservation | FileMaterialRead | null;

export type ExecutionStoreCommand =
  | {readonly kind:"protocol_journal";readonly command:import("@agent-anything/agent-runtime/model-access").ProtocolJournalCommand}
  | {readonly kind:"material_delivery";readonly query:import("@agent-anything/context/custody").MaterialDeliveryQuery}
  | {readonly kind:"material_delivery_facts";readonly runId:string;readonly after:number;readonly limit:number}
  | {readonly kind: "prepare_conversation_handoff"; readonly sourceRunId: string; readonly sessionId: string}
  | {readonly kind:"model_input_usage";readonly query:import("@agent-anything/model-interaction/input").InputUsageQuery}
  | {readonly kind:"acquire_dispatch";readonly proposal:import("@agent-anything/agent-runtime/activity").SharedAcceptanceProposal}
  | {readonly kind:"accept_shared";readonly proposal:import("@agent-anything/agent-runtime/activity").SharedAcceptanceProposal}
  | {readonly kind:"material_custody";readonly command:import("@agent-anything/context/custody").MaterialCustodyCommand}
  | {readonly kind:"representation";readonly command:import("@agent-anything/context/representation").RepresentationCommand}
  | {readonly kind:"context_selection";readonly command:import("@agent-anything/context/selection").ContextSelectionCommand}
  | {readonly kind:"context_policy";readonly query:import("@agent-anything/agent-runtime/context-representation").ContextPreparationDecisionQuery}
  | {readonly kind:"input_supply";readonly query:import("@agent-anything/agent-runtime/context-representation").InputSupplyResponsibilityQuery}
  | {readonly kind:"context_policy_investments";readonly input:{readonly scopeId:string;readonly afterWorkId:string|null;readonly limit:number}}
  | {readonly kind:"context_foundation_facts";readonly runId:string;readonly after:number;readonly limit:number}
  | {readonly kind: "query_acceptance"; readonly id: string}
  | {readonly kind: "activity_handoff"; readonly command: import("@agent-anything/agent-runtime/activity").ActivityHandoffCommand;readonly returnKind?:"receipt"}
  | {readonly kind: "register_recording"; readonly recording: import("./ExecutionRecording.js").ExecutionRecording}
  | {readonly kind:"recording_replay_bounds";readonly rootRunId:string}
  | {readonly kind: "context_preparation"; readonly command: import("./ContextPreparationDatabase.js").ContextPreparationCommand}
  | {readonly kind: "context_material"; readonly command: ContextMaterialCommand}
  | {readonly kind: "commit_reference_transfer"; readonly transfer: ExecutionReferenceTransfer}
  | {readonly kind: "read_reference_transfers"; readonly runId: string}
  | {readonly kind: "read_run_execution_refs"; readonly runId: string; readonly after: string | null; readonly limit: number}
  | {readonly kind: "finalize_file_materials"; readonly rootRunId: string; readonly after: string | null; readonly at: string}
  | {readonly kind: "file_material"; readonly command: FileMaterialStoreCommand}
  | {readonly kind: "commit_execution_evidence"; readonly record: ExecutionEvidenceRecord}
  | {readonly kind: "read_execution_evidence"; readonly reference: ExecutionEvidenceRef}
  | {readonly kind: "commit_compensation_association"; readonly association: CompensationAssociation}
  | {readonly kind: "read_compensation_association"; readonly invocationId: string}
  | {readonly kind: "admit_product_run"; readonly admission: HelarcExecutionAdmission}
  | {readonly kind: "resolve_admission"; readonly rootRunId:string; readonly intentId:string}
  | {readonly kind: "read_run_control"; readonly runId:string}
  | {readonly kind:"discover_replies";readonly scope:import("@agent-anything/host/transport").HostReplyScope;readonly after:string|null;readonly limit:number}
  | {readonly kind:"report_source";readonly child:string;readonly decision?:import("@agent-anything/agent-runtime/delegation").RetainedReportDecision}
  | {readonly kind:"select_report_parts";readonly publication:import("@agent-anything/agent-runtime/delegation").ReportPublication}
  | {readonly kind:"issue_report_purpose";readonly h:import("@agent-anything/agent-runtime/delegation").ReportReception}
  | {readonly kind:"ack_report_purpose";readonly h:import("@agent-anything/agent-runtime/delegation").ReportReception;readonly receipt:import("./ReportPurposeDatabase.js").ReportPurposeReceipt}
  | {readonly kind:"pending_report_purposes";readonly root:string;readonly after:string|null}
  | {readonly kind:"read_original_reply"; readonly scope:import("@agent-anything/host/transport").HostReplyScope;
      readonly target:import("@agent-anything/host/transport").HostOriginalSubmission}
  | {readonly kind:"check_reply_scope"; readonly scope:import("@agent-anything/host/transport").HostReplyScope;
      readonly target:import("@agent-anything/host/transport").HostOriginalInteraction}
  | {readonly kind: "read_tree_control"; readonly rootRunId:string}
  | {readonly kind: "close_admission"; readonly rootRunId:string; readonly intentId:string}
  | {readonly kind: "read_product_run"; readonly rootRunId: string}
  | {readonly kind: "list_product_runs";readonly rootRunId?:string}
  | {readonly kind:"discover_product_work";readonly delivery:"file_cleanup"|"undelivered"}
  | {readonly kind: "list_retention_pins"}
  | {readonly kind: "commit_product_delivery"; readonly rootRunId: string}
  | {readonly kind: "commit_shell_session"; readonly commit: ShellSessionCommit}
  | {readonly kind: "read_shell_session"; readonly runId: string}
  | {readonly kind: "commit_process"; readonly checkpoint: ProcessCheckpoint}
  | {readonly kind: "read_processes"; readonly runId: string}
  | {readonly kind: "commit_hook"; readonly checkpoint: AgentHookInvocationCheckpoint}
  | {readonly kind: "read_hook"; readonly id: string}
  | {readonly kind: "list_unsettled_hooks"}
  | {readonly kind: "commit_run_tree"; readonly commit: RunTreeCommit}
  | {readonly kind: "read_run_tree_commit"; readonly recordId: string}
  | {readonly kind: "read_run_tree_latest"; readonly rootRunId: string}
  | {readonly kind: "read_run_tree"; readonly rootRunId: string}
  | {readonly kind: "read_run_tree_members"; readonly rootRunId: string; readonly cursor: import("./RunTreeMembership.js").RunTreeMembershipCursor | null; readonly limit: number}
  | {readonly kind: "commit_owner"; readonly commit: ExecutionOwnerCommit}
  | {readonly kind: "read_owner_commit"; readonly recordId: string}
  | {readonly kind: "read_owner_latest"; readonly owner: "run" | "composite"; readonly ownerId: string}
  | { readonly kind: "record_action"; readonly record: ActionOwnerRecord }
  | { readonly kind: "read_action"; readonly runId: string; readonly actionId: string }
  | { readonly kind: "read_receipt"; readonly recordId: string }
  | { readonly kind: "close" };

export interface ExecutionStoreRequest {
  /** Non-authoritative correlation only; excluded from retained command content. */
  readonly diagnosticContext?:import("../diagnostics/ExecutionPerformance.js").PerformanceContext;
  readonly id: number;
  readonly generation: number;
  readonly command: ExecutionStoreWireCommand;
}

export type ExecutionStoreWireCommand = ExecutionStoreCommand
  | {readonly kind: "stage_content"; readonly blocks: readonly ExecutionContentBlock[]}
  | {readonly kind: "invoke_content"; readonly root: ExecutionContentRoot}
  | {readonly kind: "read_content"; readonly ids: readonly string[]};

export type FileMaterialFinalizationPage = {readonly records: readonly FileMaterialRecord[]; readonly next: string | null};
export type ExecutionStoreValue =
  {readonly replyCandidates:{items:import("@agent-anything/host/transport").HostOriginalInteraction[];next:string|null}} |
  {readonly reportSource:import("@agent-anything/agent-runtime/delegation").RetainedReportDecision|null} |
  {readonly reportSelection:Awaited<ReturnType<import("@agent-anything/agent-runtime/delegation").ReportSelectionOwner>>} |
  {readonly reportReceipt:import("./ReportPurposeDatabase.js").ReportPurposeReceipt} |
  {readonly pendingReportPurposes:readonly import("@agent-anything/agent-runtime/delegation").ReportReception[]} |
  {readonly replyScopePermitted:boolean} |
  import("@agent-anything/host/transport").HostOriginalReplyReceipt |
  readonly import("./HelarcExecutionAdmission.js").ProductWorkSummary[] |
  import("./ExecutionRecording.js").RecordingReplayBounds |
  import("./RunExecutionControl.js").RunExecutionControl |
  readonly import("./RunExecutionControl.js").RunExecutionControl[] |
  import("./ExecutionAdmissionResolution.js").ExecutionAdmissionResolution |
  import("./RunTreeMembership.js").RunTreeMembershipPage |
  {protocolJournalValue:import("@agent-anything/agent-runtime/model-access").ProtocolJournalValue} |
  {materialDeliveryValue:import("@agent-anything/context/custody").MaterialDeliveryValue} |
  {materialDeliveryFacts:readonly import("./MaterialDeliveryDatabase.js").MaterialDeliveryFact[]} |
  import("../run/HelarcConversationHandoff.js").HelarcConversationHandoff |
  {custodyValue:import("@agent-anything/context/custody").MaterialCustodyValue} |
  {representationValue:import("@agent-anything/context/representation").RepresentationValue} |
  {selectionValue:import("@agent-anything/context/selection").ContextSelectionValue} |
  {contextPolicyValue:import("@agent-anything/agent-runtime/context-representation").ContextPreparationDecisionRecord|null} |
  {inputUsageValue:import("@agent-anything/model-interaction/input").AcceptedInputUsage|null} |
  {inputSupplyValue:import("@agent-anything/agent-runtime/context-representation").InputSupplyResponsibilityValue} |
  {contextPolicyInvestments:readonly import("@agent-anything/agent-runtime/context-representation").ContextPreparationDecisionRecord[]} |
  {contextFacts:readonly import("./ContextFoundationRecords.js").ContextFoundationFact[]} |
  {dispatchAcquisition: import("@agent-anything/agent-runtime/activity").SharedDispatchAcquisition} | {acceptanceValue: import("@agent-anything/agent-runtime/activity").SharedAcceptanceReceipt | null} | {activityValue: import("@agent-anything/agent-runtime/activity").ActivityHandoffValue} | import("./ExecutionRecording.js").ExecutionRecordingRegistration | {preparationValue: unknown} | ContextMaterialValue | readonly ExecutionReferenceTransfer[] | ExecutionReferencePage | FileMaterialFinalizationPage | FileMaterialStoreValue | ExecutionEvidenceRecord | CompensationAssociation | ExecutionRecordReceipt | ActionRecoveryRecords | ExecutionOwnerCommit | RunCommitReceipt | RunTreeCommit | RunTreeCommitReceipt | RunTreeRecoveryRecords | AgentHookInvocationCheckpoint | readonly AgentHookInvocationCheckpoint[] | readonly ProcessCheckpoint[] | ShellSessionCommit | HelarcExecutionAdmission | readonly HelarcExecutionDiscovery[] | readonly ExecutionRetentionPin[] | null;
export type ExecutionStoreReply =
  | {readonly kind:"protocol_journal_observation";readonly fact:import("@agent-anything/agent-runtime/model-access").ProtocolJournalFact}
  | {readonly kind:"material_delivery_observation";readonly fact:import("./MaterialDeliveryDatabase.js").MaterialDeliveryFact}
  | {readonly kind:"context_foundation_observation";readonly fact:import("./ContextFoundationRecords.js").ContextFoundationFact}
  | {readonly kind: "activity_observation"; readonly fact: import("@agent-anything/agent-runtime/activity").ActivityHandoffFact}
  | {readonly kind: "context_material_observation"; readonly observation: import("./ContextMaterialObservation.js").ContextMaterialObservation}
  | {readonly kind: "performance"; readonly event: ExecutionPerformanceEvent}
  | {readonly kind: "content_staged"; readonly id: number}
  | {readonly kind: "content_result"; readonly id: number; readonly root: ExecutionContentRoot}
  | {readonly kind: "content_blocks"; readonly id: number; readonly blocks: readonly ExecutionContentBlock[]}
  | { readonly kind: "ready"; readonly generation: number }
  | { readonly kind: "startup_failed"; readonly code: string; readonly error: ExecutionErrorDetails }
  | { readonly kind: "result"; readonly id: number; readonly value: ExecutionStoreValue }
  | { readonly kind: "rejected"; readonly id: number; readonly code: string; readonly error: ExecutionErrorDetails };

export class ExecutionStoreError extends Error {
  constructor(readonly code: string, options?: ErrorOptions) { super(code, options); this.name = "ExecutionStoreError"; }
}

export const EXECUTION_STORE_LIMITS = Object.freeze({
  recordBytes: 32 * 1024 * 1024,
  pendingBytes: 128 * 1024 * 1024,
  pendingRequests: 128,
  acknowledgementMs: 30_000,
});
