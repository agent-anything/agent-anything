import {
  snapshotDelegationRequestRef,
  snapshotDelegationResultRef,
  snapshotDelegationRunCorrelation,
  type DelegationResultRef,
  type DelegationRunCorrelation,
} from "@agent-anything/agent-core/delegation";
import type { ArtifactRef } from "@agent-anything/agent-core/run";
import type { EvidenceRef } from "@agent-anything/context/evidence";
import {
  runSettlementCauseCode,
  type RunFailureCause,
  type RunResult,
  type RunResultStatus,
  type RunSettlementCauseRef,
} from "../run/index.js";
import {
  createDelegationContractIdentity,
  boundedText,
  deepFreeze,
  isoDateTime,
  nonNegativeInteger,
  strictRecord,
  token,
} from "./DelegationContract.js";
import type {
  DelegationExpectedResultForm,
  DelegationLimits,
  DelegationRequest,
} from "./DelegationRequest.js";
import {
  snapshotDelegationLimits,
  snapshotDelegationRequest,
} from "./DelegationRequest.js";
import {createDelegationNarrativeSource,snapshotDelegationNarrativeSource,verifyDelegationNarrativeSource,type DelegationNarrativeSource} from "./DelegationNarrativeSource.js";

import {retainReportPublication,reportAudience,originalSourceDisposition,type ClosedReportPurpose,type SourceReportDisposition,type ReportPublication} from "./DelegationReportDisclosure.js";
export type DelegationEffectStatus = "none" | "known" | "partial" | "unknown" | "not_disclosed";

export interface DelegationEffectSummary {
  readonly status: DelegationEffectStatus;
  readonly attempted: number;
  readonly settled: number;
  readonly uncertain: number;
  readonly settlementRefs: readonly string[];
}

export type DelegationUsageUnavailableReason =
  | "not_metered"
  | "provider_omitted"
  | "not_applicable";

export type DelegationUsageMeasurement =
  | { readonly status: "measured"; readonly value: number }
  | {
      readonly status: "unavailable";
      readonly reason: DelegationUsageUnavailableReason;
    };

export interface DelegationUsageSummary {
  readonly controllerTurns: DelegationUsageMeasurement;
  readonly actions: DelegationUsageMeasurement;
  readonly modelInputTokens: DelegationUsageMeasurement;
  readonly modelOutputTokens: DelegationUsageMeasurement;
  readonly costUnits: DelegationUsageMeasurement;
}

export type DelegationLimitKind =
  | "controller_turns"
  | "actions"
  | "model_input_tokens"
  | "model_output_tokens"
  | "cost_units"
  | "duration"
  | "context_bytes"
  | "result_bytes";

export interface DelegationLimitDisposition {
  readonly status: "within_limits" | "exhausted";
  readonly exhaustedLimit: DelegationLimitKind | null;
  readonly controllerTurns: number;
  readonly actions: number;
  readonly durationMs: number;
  readonly contextBytes: number;
  readonly resultBytes: number;
}

export interface DelegationReferenceTransfer<TRef extends string> {
  readonly refs: readonly TRef[];
  readonly totalCount: number;
  readonly omittedCount: number;
}

export interface DelegationResultExpectationCoverage {
  readonly form: DelegationExpectedResultForm;
  readonly required: boolean;
  readonly disposition:
    | "present"
    | "absent"
    | "failed"
    | "unavailable"
    | "not_applicable";
  readonly itemCount: number;
}

export type DelegationUncertainty =
  | "effects_partial"
  | "effects_unknown"
  | "model_input_tokens_unavailable"
  | "model_output_tokens_unavailable"
  | "cost_units_unavailable";

export interface DelegationTerminalSummary {
  readonly status: RunResultStatus;
  readonly cause: RunSettlementCauseRef;
  readonly code: string;
  readonly failureKind: string | null;
  readonly failureDiagnostic: DelegationFailureDiagnostic | null;
  readonly cancellationOrigin: string | null;
}

export interface DelegationFailureDiagnostic {
  readonly message: string;
  readonly messageTruncated: boolean;
  readonly retryable: boolean | null;
  readonly category: string | null;
  readonly underlyingCode: string | null;
}

export interface DelegationNarrative {
  readonly trust: "attributed_model_output";
  readonly text: string | null;
  readonly source: DelegationNarrativeSource;
}

export interface DelegationResult {
  readonly schemaVersion: 2;
  readonly publication?:ReportPublication;
  readonly ref: DelegationResultRef;
  readonly request: DelegationRequest["ref"];
  readonly correlation: DelegationRunCorrelation;
  readonly terminal: DelegationTerminalSummary;
  readonly narrative: DelegationNarrative | null;
  readonly evidence: DelegationReferenceTransfer<EvidenceRef>;
  readonly artifacts: DelegationReferenceTransfer<ArtifactRef>;
  readonly effects: DelegationEffectSummary;
  readonly usage: DelegationUsageSummary;
  readonly limits: DelegationLimits;
  readonly limitDisposition: DelegationLimitDisposition;
  readonly expectationCoverage: readonly DelegationResultExpectationCoverage[];
  readonly uncertainty: readonly DelegationUncertainty[];
  readonly createdAt: string;
}

export class DelegationResultValidationError extends TypeError {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = "DelegationResultValidationError";
  }
}

export function createDelegationResult(input: {
  readonly sourceOnly?:SourceReportDisposition|ClosedReportPurpose;
  readonly publication?:ReportPublication;
  readonly resultId: string;
  readonly request: DelegationRequest;
  readonly correlation: DelegationRunCorrelation;
  readonly childResult: RunResult;
  readonly narrative: string | import("./DelegationNarrativeSource.js").DelegationNarrativeSelection | null;
  readonly effects: DelegationEffectSummary;
  readonly usage: DelegationUsageSummary;
  readonly limitDisposition: DelegationLimitDisposition;
  readonly createdAt: string;
}): DelegationResult {
  try {
    strictRecord(input, "DelegationResultInput", [
      "sourceOnly",
      "publication",
      "resultId",
      "request",
      "correlation",
      "childResult",
      "narrative",
      "effects",
      "usage",
      "limitDisposition",
      "createdAt",
    ]);
    const resultId = token(input.resultId, "resultId");
    const request = snapshotDelegationRequest(input.request);
    const correlation = snapshotDelegationRunCorrelation(input.correlation);
    if (
      correlation.request.id !== request.ref.id ||
      correlation.request.revision !== request.ref.revision
    ) {
      fail("delegation_result_request_mismatch", "Delegation result correlation does not match the request.");
    }
    validateChildResult(input.childResult, correlation);
    const publication=input.publication&&retainReportPublication(input.publication,reportAudience(request,input.childResult));
    const pinned=request.task.metadata.reportPublisher;
    const sourceOnly=input.sourceOnly&&originalSourceDisposition(input.sourceOnly,request,input.childResult);
    const scoped=pinned!==undefined;
    if(sourceOnly&&(publication||input.narrative!==null))throw new TypeError("source_disposition_not_publishable");
    if(scoped&&!sourceOnly&&(!publication||request.task.metadata.reportDisclosureRule!==publication.format||
      createDelegationContractIdentity("publisher",pinned)!==createDelegationContractIdentity("publisher",publication.publisher)))
      throw new TypeError("report_publication_required");
    if(!scoped&&publication)throw new TypeError("report_publisher_not_bound");
    const narrative = snapshotNarrative(
      input.narrative,
      request.expectedResult.maxInlineNarrativeCodeUnits,
      input.childResult,
      `${resultId}:narrative`,
    );
    const effects = snapshotEffects(scoped?{status:"not_disclosed",attempted:0,settled:0,uncertain:0,settlementRefs:[]}:input.effects);
    if(publication)assertPublishedNarrative(publication,narrative);
    const usage = snapshotUsage(input.usage);
    const limitDisposition = snapshotLimitDisposition(
      input.limitDisposition,
      request.limits,
    );
    const evidence = transferRefs(
      scoped?[]:input.childResult.evidenceRefs,
      requestedMaximum(request, "evidence"),
      "evidence",
    );
    const artifacts = transferRefs(
      scoped?[]:input.childResult.artifactRefs,
      requestedMaximum(request, "artifacts"),
      "artifacts",
    );
    const originalTerminal=terminalSummary(input.childResult);
    const terminal=scoped&&originalTerminal.status==="failed"?{...originalTerminal,code:"descendant_failed",failureDiagnostic:null}:originalTerminal;
    const expectationCoverage = request.expectedResult.requirements.map(
      (requirement) => coverageFor(
        requirement.form,
        requirement.required,
        terminal,
        narrative,
        evidence,
        artifacts,
        effects,
      ),
    );
    const uncertainty = deriveUncertainty( effects, usage);
    const createdAt = isoDateTime(input.createdAt, "createdAt");
    if (Date.parse(createdAt) < Date.parse(input.childResult.completedAt)) {
      fail("delegation_result_time_invalid", "Delegation result cannot precede child settlement.");
    }
    const material = {
      ...(publication?{publication}:{}),
      request: request.ref,
      correlation,
      terminal,
      narrative,
      evidence,
      artifacts,
      effects,
      usage,
      limits: request.limits,
      limitDisposition,
      expectationCoverage: Object.freeze(expectationCoverage),
      uncertainty,
      createdAt,
    };
    if(Buffer.byteLength(JSON.stringify(material),"utf8")>request.limits.maxResultBytes&&material.narrative?.text!==null&&material.narrative)
      material.narrative=Object.freeze({...material.narrative,text:null});
    if (Buffer.byteLength(JSON.stringify(material),"utf8") > request.limits.maxResultBytes) {
      fail("delegation_result_too_large", "Delegation result exceeds the accepted result limit.");
    }
    const revision = createDelegationContractIdentity(
      "agent-anything.delegation-result.v2",
      material,
    );
    return deepFreeze({
      schemaVersion: 2 as const,
      ref: snapshotDelegationResultRef({ id: resultId, revision }),
      ...material,
    });
  } catch (error) {
    if (error instanceof DelegationResultValidationError) throw error;
    throw new DelegationResultValidationError(
      "delegation_result_invalid",
      error instanceof Error ? error.message : "Delegation result is invalid.",
    );
  }
}

export function snapshotDelegationResult(
  input: DelegationResult,
): DelegationResult {
  try {
    strictRecord(input, "DelegationResult", [
      "publication",
      "schemaVersion",
      "ref",
      "request",
      "correlation",
      "terminal",
      "narrative",
      "evidence",
      "artifacts",
      "effects",
      "usage",
      "limits",
      "limitDisposition",
      "expectationCoverage",
      "uncertainty",
      "createdAt",
    ]);
    if (input.schemaVersion !== 2) {
      throw new TypeError("Delegation result must use schema version 1.");
    }
    const ref = snapshotDelegationResultRef(input.ref);
    const request = snapshotDelegationRequestRef(input.request);
    const correlation = snapshotDelegationRunCorrelation(input.correlation);
    if (
      correlation.request.id !== request.id ||
      correlation.request.revision !== request.revision
    ) {
      throw new TypeError("Delegation result request and correlation disagree.");
    }
    const terminal = snapshotTerminal(input.terminal,input.effects?.status==="not_disclosed");
    const publication=input.publication&&retainReportPublication(input.publication,{child:correlation.child.run.id,parent:correlation.origin.parent.run.id,
      requestId:request.id,requestRevision:request.revision,terminalId:terminal.cause.id,terminalRevision:terminal.cause.revision,purpose:"task"});
    const limits = snapshotDelegationLimits(input.limits);
    const narrative = input.narrative === null
      ? null
      : snapshotNarrativeValue(input.narrative, limits.maxResultBytes);
    if(narrative&&(narrative.source.recordId!==`${ref.id}:narrative`||narrative.source.runId!==correlation.child.run.id||
      narrative.source.cause.id!==terminal.cause.id||narrative.source.cause.revision!==terminal.cause.revision))
      throw new TypeError("delegation_narrative_source_mismatch");
    const evidence = snapshotReferenceTransfer(input.evidence, "evidence");
    const artifacts = snapshotReferenceTransfer(input.artifacts, "artifacts");
    const effects = snapshotEffects(input.effects);
    if(publication){
      assertPublishedNarrative(publication,narrative);
      if(effects.status!=="not_disclosed"||evidence.totalCount||artifacts.totalCount||terminal.failureDiagnostic)
        throw new TypeError("report_scope_mismatch");
    }else if(effects.status==="not_disclosed"&&(narrative||evidence.totalCount||artifacts.totalCount||terminal.failureDiagnostic||
      (terminal.status==="failed"&&terminal.code!=="descendant_failed")))throw new TypeError("report_scope_mismatch");
    const usage = snapshotUsage(input.usage);
    const limitDisposition = snapshotLimitDisposition(input.limitDisposition, limits);
    const expectationCoverage = snapshotCoverage(input.expectationCoverage);
    const uncertainty = snapshotUncertainty(input.uncertainty);
    const expectedUncertainty = deriveUncertainty( effects, usage);
    if (
      uncertainty.length !== expectedUncertainty.length ||
      uncertainty.some((value, index) => value !== expectedUncertainty[index])
    ) {
      throw new TypeError("Delegation uncertainty is inconsistent with owner summaries.");
    }
    const createdAt = isoDateTime(input.createdAt, "createdAt");
    const material = deepFreeze({
      ...(publication?{publication}:{}),
      request,
      correlation,
      terminal,
      narrative,
      evidence,
      artifacts,
      effects,
      usage,
      limits,
      limitDisposition,
      expectationCoverage,
      uncertainty,
      createdAt,
    });
    if (new TextEncoder().encode(JSON.stringify(material)).byteLength > limits.maxResultBytes) {
      throw new TypeError("Delegation result exceeds its accepted result limit.");
    }
    const revision = createDelegationContractIdentity(
      "agent-anything.delegation-result.v2",
      material,
    );
    if (ref.revision !== revision) {
      throw new TypeError("Delegation result revision does not match its immutable content.");
    }
    return deepFreeze({ schemaVersion: 2 as const, ref, ...material });
  } catch (error) {
    if (error instanceof DelegationResultValidationError) throw error;
    throw new DelegationResultValidationError(
      "delegation_result_invalid",
      error instanceof Error ? error.message : "Delegation result is invalid.",
    );
  }
}

function assertPublishedNarrative(publication:ReportPublication,narrative:DelegationNarrative|null){
  const origins=publication.parts.flatMap(p=>p.kind==="text"?[p.source]:[]);
  if((narrative?.source.digest??null)!==publication.narrativeDigest||
    createDelegationContractIdentity("origins",origins)!==createDelegationContractIdentity("origins",narrative?.source.origins??[]))
    throw new TypeError("report_narrative_scope_mismatch");
}

function validateChildResult(
  result: RunResult,
  correlation: DelegationRunCorrelation,
): void {
  if (
    result.run.id !== correlation.child.run.id ||
    result.runId !== correlation.child.run.id ||
    result.taskId !== correlation.child.task.id ||
    result.startingAgent.id !== correlation.child.agent.id ||
    result.startingAgent.revision !== correlation.child.agent.revision
  ) {
    fail("delegation_result_child_mismatch", "Child RunResult does not match the delegation correlation.");
  }
}

function snapshotNarrative(
  input: string | import("./DelegationNarrativeSource.js").DelegationNarrativeSelection | null,
  maximumLength: number,
  result:RunResult,
  recordId:string,
): DelegationNarrative | null {
  if (input === null) return null;
  if(typeof input!=="string")strictRecord(input,"DelegationNarrativeSelection",["text","origins"]);
  const text=typeof input==="string"?input:input.text;
  const source=createDelegationNarrativeSource(recordId,result.runId,result.cause.ref,text,typeof input==="string"?undefined:input.origins);
  return Object.freeze({trust:"attributed_model_output",text:text.length<=maximumLength?text:null,source});
}

function snapshotNarrativeValue(
  input: DelegationNarrative,
  maximumLength: number,
): DelegationNarrative {
  strictRecord(input, "DelegationNarrative", ["trust", "text", "source"]);
  if (input.trust !== "attributed_model_output") {
    throw new TypeError("Delegation narrative trust class is unsupported.");
  }
  if (input.text!==null && (typeof input.text !== "string" || input.text.length > maximumLength)) {
    throw new TypeError("Delegation narrative exceeds its accepted bound.");
  }
  const source=snapshotDelegationNarrativeSource(input.source);
  if(input.text!==null)verifyDelegationNarrativeSource(source,source.runId,source.cause,input.text);
  return Object.freeze({ trust: "attributed_model_output", text: input.text,source });
}

function snapshotEffects(input: DelegationEffectSummary): DelegationEffectSummary {
  strictRecord(input, "DelegationEffectSummary", [
    "status",
    "attempted",
    "settled",
    "uncertain",
    "settlementRefs",
  ]);
  if (!["none", "known", "partial", "unknown","not_disclosed"].includes(input.status)) {
    throw new TypeError("Delegation effect status is unsupported.");
  }
  const attempted = nonNegativeInteger(input.attempted, "effects.attempted");
  const settled = nonNegativeInteger(input.settled, "effects.settled");
  const uncertain = nonNegativeInteger(input.uncertain, "effects.uncertain");
  if(input.status==="not_disclosed"&&(attempted||settled||uncertain||input.settlementRefs.length))
    throw new TypeError("Undisclosed effects cannot carry counts or locators.");
  if (settled + uncertain > attempted) {
    throw new TypeError("Delegation effect counts are inconsistent.");
  }
  if (input.status === "none" && attempted !== 0) {
    throw new TypeError("A no-effect summary cannot contain attempts.");
  }
  if (input.status === "known" && uncertain !== 0) {
    throw new TypeError("A known-effect summary cannot contain uncertainty.");
  }
  if ((input.status === "partial" || input.status === "unknown") && uncertain === 0) {
    throw new TypeError("An uncertain effect summary requires uncertain attempts.");
  }
  if (!Array.isArray(input.settlementRefs) || input.settlementRefs.length > 512) {
    throw new TypeError("Delegation effect settlement refs must be bounded.");
  }
  const settlementRefs = input.settlementRefs.map((ref, index) =>
    token(ref, `settlementRefs[${index}]`),
  );
  if (new Set(settlementRefs).size !== settlementRefs.length) {
    throw new TypeError("Delegation effect settlement refs must be unique.");
  }
  return deepFreeze({
    status: input.status,
    attempted,
    settled,
    uncertain,
    settlementRefs: Object.freeze(settlementRefs),
  });
}

function snapshotUsage(input: DelegationUsageSummary): DelegationUsageSummary {
  strictRecord(input, "DelegationUsageSummary", [
    "controllerTurns",
    "actions",
    "modelInputTokens",
    "modelOutputTokens",
    "costUnits",
  ]);
  const usage = deepFreeze({
    controllerTurns: snapshotMeasurement(input.controllerTurns, "controllerTurns"),
    actions: snapshotMeasurement(input.actions, "actions"),
    modelInputTokens: snapshotMeasurement(input.modelInputTokens, "modelInputTokens"),
    modelOutputTokens: snapshotMeasurement(input.modelOutputTokens, "modelOutputTokens"),
    costUnits: snapshotMeasurement(input.costUnits, "costUnits"),
  });
  if (usage.controllerTurns.status !== "measured" || usage.actions.status !== "measured") {
    throw new TypeError("Delegation controller-turn and Action usage must be measured exactly.");
  }
  return usage;
}

function snapshotMeasurement(
  input: DelegationUsageMeasurement,
  field: string,
): DelegationUsageMeasurement {
  if (input.status === "measured") {
    strictRecord(input, field, ["status", "value"]);
    return Object.freeze({
      status: "measured" as const,
      value: nonNegativeInteger(input.value, `${field}.value`),
    });
  }
  if (input.status !== "unavailable") {
    throw new TypeError(`${field}.status is unsupported.`);
  }
  strictRecord(input, field, ["status", "reason"]);
  if (!["not_metered", "provider_omitted", "not_applicable"].includes(input.reason)) {
    throw new TypeError(`${field}.reason is unsupported.`);
  }
  return Object.freeze({ status: "unavailable" as const, reason: input.reason });
}

function snapshotLimitDisposition(
  input: DelegationLimitDisposition,
  limits: DelegationLimits,
): DelegationLimitDisposition {
  strictRecord(input, "DelegationLimitDisposition", [
    "status",
    "exhaustedLimit",
    "controllerTurns",
    "actions",
    "durationMs",
    "contextBytes",
    "resultBytes",
  ]);
  if (input.status !== "within_limits" && input.status !== "exhausted") {
    throw new TypeError("Delegation limit disposition status is unsupported.");
  }
  if (
    input.exhaustedLimit !== null &&
    !["controller_turns", "actions", "duration", "context_bytes", "result_bytes"].includes(input.exhaustedLimit)
  ) {
    throw new TypeError("Delegation exhausted-limit kind is unsupported.");
  }
  if ((input.status === "exhausted") !== (input.exhaustedLimit !== null)) {
    throw new TypeError("Delegation limit disposition and exhausted limit disagree.");
  }
  const snapshot = deepFreeze({
    status: input.status,
    exhaustedLimit: input.exhaustedLimit,
    controllerTurns: nonNegativeInteger(input.controllerTurns, "controllerTurns"),
    actions: nonNegativeInteger(input.actions, "actions"),
    durationMs: nonNegativeInteger(input.durationMs, "durationMs"),
    contextBytes: nonNegativeInteger(input.contextBytes, "contextBytes"),
    resultBytes: nonNegativeInteger(input.resultBytes, "resultBytes"),
  });
  if (snapshot.status === "within_limits" && (
    snapshot.controllerTurns > limits.maxControllerTurns ||
    snapshot.actions > limits.maxActions ||
    snapshot.durationMs > limits.maxDurationMs ||
    snapshot.contextBytes > limits.maxContextBytes ||
    snapshot.resultBytes > limits.maxResultBytes
  )) {
    throw new TypeError("Delegation usage exceeds limits but is marked within limits.");
  }
  return snapshot;
}

function terminalSummary(result: RunResult): DelegationTerminalSummary {
  return Object.freeze({
    status: result.status,
    cause: result.settlement.cause,
    code: runSettlementCauseCode(result.cause),
    failureKind: result.cause.kind === "failure" ? result.cause.failure.kind : null,
    failureDiagnostic: result.cause.kind === "failure" ? projectFailureDiagnostic(result.cause.failure) : null,
    cancellationOrigin: result.cause.kind === "cancellation"
      ? result.cause.cancellation.origin
      : null,
  });
}

function snapshotTerminal(
  input: DelegationTerminalSummary,
  restricted=false,
): DelegationTerminalSummary {
  strictRecord(input, "DelegationTerminalSummary", [
    "status",
    "cause",
    "code",
    "failureKind",
    "failureDiagnostic",
    "cancellationOrigin",
  ]);
  if (!["completed", "failed", "cancelled"].includes(input.status)) {
    throw new TypeError("Delegation terminal status is unsupported.");
  }
  const cause = Object.freeze({
    run: Object.freeze({ id: token(input.cause.run.id, "terminal.cause.run.id") }),
    id: token(input.cause.id, "terminal.cause.id"),
    revision: token(input.cause.revision, "terminal.cause.revision"),
  });
  const code = token(input.code, "terminal.code");
  const failureKind = input.failureKind === null
    ? null
    : token(input.failureKind, "terminal.failureKind");
  const failureDiagnostic = input.failureDiagnostic === null ? null : snapshotFailureDiagnostic(input.failureDiagnostic);
  const cancellationOrigin = input.cancellationOrigin === null
    ? null
    : token(input.cancellationOrigin, "terminal.cancellationOrigin");
  if (input.status === "completed" && code !== "completion_accepted") {
    throw new TypeError("Succeeded delegation must preserve completion_accepted.");
  }
  if ((input.status === "failed") !== (failureKind !== null)) {
    throw new TypeError("Delegation terminal failure attribution is inconsistent.");
  }
  if (!(restricted&&input.status==="failed"&&failureDiagnostic===null) && (input.status === "failed") !== (failureDiagnostic !== null)) {
    throw new TypeError("Delegation terminal failure diagnostic is inconsistent.");
  }
  if (input.status === "cancelled" && code !== "runtime_cancelled") {
    throw new TypeError("Cancelled delegation must preserve runtime_cancelled.");
  }
  if (cancellationOrigin !== null && input.status !== "cancelled" && input.status !== "failed") {
    throw new TypeError("Delegation cancellation attribution is inconsistent.");
  }
  return Object.freeze({
    status: input.status,
    cause,
    code,
    failureKind,
    failureDiagnostic,
    cancellationOrigin,
  });
}

function projectFailureDiagnostic(cause: RunFailureCause): DelegationFailureDiagnostic {
  const failure = cause.failure;
  const marker = " [diagnostic truncated]";
  const messageTruncated = failure.message.length > 2_048;
  return snapshotFailureDiagnostic({
    message: messageTruncated ? failure.message.slice(0, 2_048 - marker.length) + marker : failure.message,
    messageTruncated,
    retryable: "retryable" in failure && typeof failure.retryable === "boolean" ? failure.retryable : null,
    category: cause.kind === "provider" ? diagnosticToken(cause.failure.category ?? failure.metadata.providerFailureCategory) : null,
    underlyingCode: cause.kind === "provider" ? diagnosticToken(failure.metadata.providerErrorCode) : null,
  });
}

function diagnosticToken(value: unknown): string | null {
  return typeof value === "string" && /^[A-Za-z0-9_.:-]{1,128}$/.test(value) ? value : null;
}

function snapshotFailureDiagnostic(input: DelegationFailureDiagnostic): DelegationFailureDiagnostic {
  strictRecord(input, "DelegationFailureDiagnostic", ["message", "messageTruncated", "retryable", "category", "underlyingCode"]);
  const message = boundedText(input.message, "failureDiagnostic.message", 2_048);
  if (typeof input.messageTruncated !== "boolean" || (input.retryable !== null && typeof input.retryable !== "boolean") ||
      (input.category !== null && diagnosticToken(input.category) === null) ||
      (input.underlyingCode !== null && diagnosticToken(input.underlyingCode) === null)) {
    throw new TypeError("Delegation failure diagnostic fields are invalid.");
  }
  return Object.freeze({ message, messageTruncated: input.messageTruncated, retryable: input.retryable,
    category: input.category, underlyingCode: input.underlyingCode });
}

function transferRefs<TRef extends string>(
  refs: readonly TRef[],
  maximum: number,
  field: string,
): DelegationReferenceTransfer<TRef> {
  const values = refs.map((ref, index) => token(ref, `${field}[${index}]`) as TRef);
  if (new Set(values).size !== values.length) {
    throw new TypeError(`${field} contains duplicate refs.`);
  }
  return deepFreeze({
    refs: Object.freeze(values.slice(0, maximum)),
    totalCount: values.length,
    omittedCount: Math.max(0, values.length - maximum),
  });
}

function snapshotReferenceTransfer<TRef extends string>(
  input: DelegationReferenceTransfer<TRef>,
  field: string,
): DelegationReferenceTransfer<TRef> {
  strictRecord(input, field, ["refs", "totalCount", "omittedCount"]);
  if (!Array.isArray(input.refs) || input.refs.length > 512) {
    throw new TypeError(`${field}.refs must be bounded.`);
  }
  const refs = input.refs.map((ref, index) => token(ref, `${field}.refs[${index}]`) as TRef);
  if (new Set(refs).size !== refs.length) {
    throw new TypeError(`${field}.refs must be unique.`);
  }
  const totalCount = nonNegativeInteger(input.totalCount, `${field}.totalCount`);
  const omittedCount = nonNegativeInteger(input.omittedCount, `${field}.omittedCount`);
  if (totalCount !== refs.length + omittedCount) {
    throw new TypeError(`${field} counts are inconsistent.`);
  }
  return deepFreeze({ refs: Object.freeze(refs), totalCount, omittedCount });
}

function snapshotCoverage(
  input: readonly DelegationResultExpectationCoverage[],
): readonly DelegationResultExpectationCoverage[] {
  if (!Array.isArray(input) || input.length === 0 || input.length > 5) {
    throw new TypeError("Delegation expectation coverage must be bounded.");
  }
  const coverage = input.map((item, index) => {
    strictRecord(item, `expectationCoverage[${index}]`, [
      "form",
      "required",
      "disposition",
      "itemCount",
    ]);
    if (!["narrative", "evidence", "artifacts", "effects"].includes(item.form)) {
      throw new TypeError("Delegation expectation coverage form is unsupported.");
    }
    if (typeof item.required !== "boolean") {
      throw new TypeError("Delegation expectation coverage required flag must be boolean.");
    }
    if (!["present", "absent", "failed", "unavailable", "not_applicable"].includes(item.disposition)) {
      throw new TypeError("Delegation expectation coverage disposition is unsupported.");
    }
    return Object.freeze({
      form: item.form,
      required: item.required,
      disposition: item.disposition,
      itemCount: nonNegativeInteger(item.itemCount, "expectationCoverage.itemCount"),
    });
  });
  if (new Set(coverage.map((item) => item.form)).size !== coverage.length) {
    throw new TypeError("Delegation expectation coverage forms must be unique.");
  }
  return Object.freeze(coverage);
}

function snapshotUncertainty(
  input: readonly DelegationUncertainty[],
): readonly DelegationUncertainty[] {
  const supported: readonly DelegationUncertainty[] = [
    "effects_partial",
    "effects_unknown",
    "model_input_tokens_unavailable",
    "model_output_tokens_unavailable",
    "cost_units_unavailable",
  ];
  if (!Array.isArray(input) || input.length > supported.length) {
    throw new TypeError("Delegation uncertainty must be bounded.");
  }
  if (input.some((value) => !supported.includes(value)) || new Set(input).size !== input.length) {
    throw new TypeError("Delegation uncertainty contains unsupported or duplicate values.");
  }
  return Object.freeze([...input]);
}

function requestedMaximum(
  request: DelegationRequest,
  form: "evidence" | "artifacts",
): number {
  return request.expectedResult.requirements.find(
    (requirement) => requirement.form === form,
  )?.maxItems ?? 64;
}

function coverageFor(
  form: DelegationExpectedResultForm,
  required: boolean,
  terminal: DelegationTerminalSummary,
  narrative: DelegationNarrative | null,
  evidence: DelegationReferenceTransfer<EvidenceRef>,
  artifacts: DelegationReferenceTransfer<ArtifactRef>,
  effects: DelegationEffectSummary,
): DelegationResultExpectationCoverage {
  let present = false;
  let unavailable = false;
  let notApplicable = false;
  let itemCount = 0;
  switch (form) {
    case "narrative":
      present = narrative !== null;
      itemCount = present ? 1 : 0;
      break;
    case "evidence":
      present = evidence.totalCount > 0;
      itemCount = evidence.totalCount;
      break;
    case "artifacts":
      present = artifacts.totalCount > 0;
      itemCount = artifacts.totalCount;
      break;
    case "effects":
      notApplicable = effects.status === "none";
      unavailable=effects.status==="not_disclosed";
      present = !notApplicable&&!unavailable;
      itemCount = present ? 1 : 0;
      break;
  }
  return Object.freeze({
    form,
    required,
    disposition: present
      ? "present" as const
      : notApplicable
        ? "not_applicable" as const
      : unavailable
        ? "unavailable" as const
        : terminal.status === "completed"
          ? "absent" as const
          : "failed" as const,
    itemCount,
  });
}

function deriveUncertainty(
  effects: DelegationEffectSummary,
  usage: DelegationUsageSummary,
): readonly DelegationUncertainty[] {
  const values: DelegationUncertainty[] = [];
  if (effects.status === "partial") values.push("effects_partial");
  if (effects.status === "unknown") values.push("effects_unknown");
  if (usage.modelInputTokens.status === "unavailable") values.push("model_input_tokens_unavailable");
  if (usage.modelOutputTokens.status === "unavailable") values.push("model_output_tokens_unavailable");
  if (usage.costUnits.status === "unavailable") values.push("cost_units_unavailable");
  return Object.freeze(values);
}

function fail(code: string, message: string): never {
  throw new DelegationResultValidationError(code, message);
}
