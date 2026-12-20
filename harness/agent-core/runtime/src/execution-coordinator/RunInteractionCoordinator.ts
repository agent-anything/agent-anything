import { interactionRequestKey as requestKey, interactionLineageKey as logicalRequestKey, interactionProtocolKey as protocolKey } from "@agent-anything/interaction/protocol";
import type { RunActionRef } from "@agent-anything/agent-core/run-action";
import { snapshotWorkConditionUse, type WorkConditionUse } from "@agent-anything/agent-core/run";
import { RunCommitError } from "./RunCommitPort.js";
import {retainRunCheckpointValue} from "./RunCommitSnapshot.js";
import { canonicalEncode } from "@agent-anything/canonical-action/subject";
import {
  InteractionExecution,
  type CapturedInteractionProtocol,
  type InteractionAppliedOutcome,
  type InteractionProtocolRegistrySnapshot,
  type InteractionSubmissionInput,
  type InteractionSubmissionOutcome,
  type PendingInteractionRef,
  type InteractionExecutionSnapshot,
} from "@agent-anything/interaction/coordination";
import type {
  InteractionApplicationObservation,
  InteractionProtocolRef,
  InteractionRequest,
  InteractionRequestRef,
  SafeInteractionEnvelope,
  InteractionSubjectRef,
} from "@agent-anything/interaction/protocol";
import { snapshotSafeInteractionEnvelope, snapshotInteractionRequest, snapshotInteractionSubjectRef } from "@agent-anything/interaction/protocol";
import {
  snapshotInteractionApplicationRef, snapshotInteractionResolutionRef,
  type InteractionApplicationRef, type InteractionResolutionRef, type InteractionTerminalRecord,
} from "@agent-anything/interaction/records";
import type { OperationCorrelation } from "@agent-anything/operation-catalog/identity";
import { ExecutionFlowPath, type ExecutionFlowContext, type ExecutionFlowStep } from "@agent-anything/observability/execution-flow";
import { INTERACTION_EXECUTION_FLOW } from "./InteractionExecutionFlow.js";
import {systemInteractionScheduling, type InteractionScheduling} from "./InteractionScheduling.js";
import {assertReviewReferral,publicationReceipt,retainReview,type InteractionReviewRequest,type InteractionReviewState,
  type InteractionReviewReferral,type AcceptedInteractionReview} from "./InteractionReviewPort.js";
import {snapshotInteractionRequestRef} from "@agent-anything/interaction/protocol";
import {appliedAnswerSource,retainAnswerTerms,retainAnswerUse,retainAnswerDelivery,type AnswerFirstDelivery,type AnswerFirstDeliveryOwner} from "./AnswerFirstDeliveryPort.js";

export interface RetainedRunInteraction {
  readonly answerDelivery?:AnswerFirstDelivery;
  readonly reviewReferral?:InteractionReviewReferral;
  readonly review?:AcceptedInteractionReview;
  readonly origin?: WorkConditionUse;
  readonly request: InteractionRequest<string, unknown, unknown>;
  readonly execution: InteractionExecutionSnapshot;
  readonly submission: InteractionSubmissionInput | null;
  readonly resolution: null | {
    readonly ref: InteractionAppliedOutcome["resolution"];
    readonly value: unknown;
    readonly resolvedAt: string;
  };
  readonly applicationStarted: boolean;
  readonly application: InteractionAppliedOutcome["application"] | null;
  readonly outcome: InteractionAppliedOutcome | null;
  readonly settlement: RuntimeInteractionSettlement | null;
}

export interface RunInteractionCheckpoint {
  readonly runId: string;
  readonly revision: number;
  readonly nextReceipt: number;
  readonly nextResolution: number;
  readonly nextApplication: number;
  readonly closed: boolean;
  readonly records: readonly RetainedRunInteraction[];
}

export type RuntimeInteractionSettlement =
  | {
      readonly status: "resolved";
      readonly outcome: InteractionAppliedOutcome;
      readonly contentDigest: string;
      readonly resolutionValue: unknown;
      readonly applicationValue: unknown;
    }
  | {
      readonly status: "expired" | "cancelled" | "invalidated" | "failed";
      readonly request: InteractionRequestRef;
      readonly owner: string;
      readonly code: string;
    };

export interface OpenRuntimeInteractionInput {
  readonly origin?: WorkConditionUse;
  readonly executionFlow?: ExecutionFlowContext;
  readonly requestId: string;
  readonly protocol: InteractionProtocolRef;
  readonly subject: unknown;
  readonly subjectRef: InteractionSubjectRef;
  readonly correlation: OperationCorrelation;
  readonly parentRunAction: RunActionRef | null;
  readonly presentation: unknown;
  readonly requestVersion: number;
  readonly expiresAt: string | null;
  readonly blockingScope: PendingInteractionRef["blockingScope"];
  readonly createdAt: string;
}

export type OpenRuntimeInteractionResult =
  | {
      readonly status: "opened";
      readonly pending: PendingInteractionRef;
      readonly envelope: SafeInteractionEnvelope<unknown>;
      readonly completion: Promise<RuntimeInteractionSettlement>;
    }
  | {
      readonly status: "unavailable" | "invalid";
      readonly owner: string;
      readonly code: string;
      readonly message: string;
    };

interface ActiveInteraction {
  answerDelivery?:AnswerFirstDelivery;
  reviewReferral?:InteractionReviewReferral;
  review?:AcceptedInteractionReview;
  readonly origin?: WorkConditionUse;
  readonly flow: ExecutionFlowPath;
  readonly submissionStep: ExecutionFlowStep;
  readonly protocol: CapturedInteractionProtocol;
  readonly request: InteractionRequest<string, unknown, unknown>;
  readonly execution: InteractionExecution;
  readonly pending: PendingInteractionRef;
  readonly envelope: SafeInteractionEnvelope<unknown>;
  readonly resolveCompletion: (settlement: RuntimeInteractionSettlement) => void;
  readonly rejectCompletion: (error: unknown) => void;
  readonly completion: Promise<RuntimeInteractionSettlement>;
  disarmExpiry: (()=>void) | null;
  submissionObserved: boolean;
  submission: InteractionSubmissionInput | null;
  resolution: RetainedRunInteraction["resolution"];
  applicationStarted: boolean;
  application: InteractionAppliedOutcome["application"] | null;
  outcome: InteractionAppliedOutcome | null;
  settlement: RuntimeInteractionSettlement | null;
}

type NonResolvedInteractionTransition =
  | {
      readonly status: "expired";
      readonly code: "interaction_expired";
      readonly expiredAt: string;
    }
  | {
      readonly status: "cancelled";
      readonly code: "interaction_cancelled";
      readonly cancellationId: string;
    }
  | {
      readonly status: "invalidated";
      readonly code: string;
    };

export interface RunInteractionCoordinatorDependencies {
  readonly answerDeliveryOwner?:AnswerFirstDeliveryOwner;
  readonly onAnswerDelivered?:(state:AnswerFirstDelivery)=>void;
  readonly originalReviewOwner?:import("./RunExecutionCoordinatorDependencies.js").RunExecutionCoordinatorDependencies["originalReviewOwner"];
  readonly onReviewCommitted?:(review:AcceptedInteractionReview,origin:WorkConditionUse)=>void;
  readonly onConditionLinked?:(request:InteractionRequestRef,origin:WorkConditionUse,stage:"opened"|"awaiting_owner")=>void;
  readonly scheduling?: InteractionScheduling;
  readonly schedulingFor?: (request:InteractionRequestRef)=>InteractionScheduling|undefined;
  readonly runId: string;
  readonly registry: InteractionProtocolRegistrySnapshot;
  readonly localProtocols?: readonly CapturedInteractionProtocol[];
  readonly now: () => string;
  readonly createId: (kind: "interaction_submission_receipt" | "interaction_resolution" | "interaction_application", sequence: number) => string;
  readonly onOpened: (pending: PendingInteractionRef, parentRunAction: RunActionRef | null) => void | Promise<void>;
  readonly onSettled: (
    pending: PendingInteractionRef,
    terminal: InteractionTerminalRecord,
    settlement: RuntimeInteractionSettlement,
  ) => void;
  readonly onChanged?: () => Promise<void>;
  readonly onFailure?: (error: RunCommitError) => void;
}

export interface RunInteractionAvailabilitySnapshot {
  readonly registrySnapshotId: string;
  readonly revision: number;
  readonly activeCount: number;
  readonly maximumPending: number;
  readonly protocolAvailable: boolean;
  readonly hasCapacity: boolean;
  readonly settled: boolean;
}

/** Coordinates common Interaction lifecycle without owning semantic meaning or RunState. */
export class RunInteractionCoordinator {
  private readonly scheduling: InteractionScheduling;
  private disposed = false;
  private readonly active = new Map<string, ActiveInteraction>();
  private readonly records = new Map<string, ActiveInteraction>();
  private tail: Promise<unknown> = Promise.resolve();
  private failure: RunCommitError | null = null;
  private activated = true;
  private nextReceipt = 1;
  private nextResolution = 1;
  private nextApplication = 1;
  private settled = false;
  private revision = 0;

  constructor(private readonly dependencies: RunInteractionCoordinatorDependencies) {
    this.scheduling=dependencies.scheduling??systemInteractionScheduling(dependencies.now);
    const seen = new Set<string>();
    for (const protocol of dependencies.localProtocols ?? []) {
      const key = protocolKey(protocol.ref);
      if (seen.has(key) || dependencies.registry.find(protocol.ref) !== undefined) {
        throw new TypeError(`Interaction protocol '${key}' is registered more than once.`);
      }
      seen.add(key);
    }
  }

  async open(input: OpenRuntimeInteractionInput): Promise<OpenRuntimeInteractionResult> {
    return this.openBound(input);
  }

  private async openBound(input:OpenRuntimeInteractionInput,review?:AcceptedInteractionReview):Promise<OpenRuntimeInteractionResult>{
    this.assertAvailable();
    if (!this.activated) throw new TypeError("Interaction coordinator must be activated before opening requests.");
    const flow = new ExecutionFlowPath(INTERACTION_EXECUTION_FLOW, input.executionFlow ?? {}, this.dependencies.runId,
      []);
    const step = flow.advance("open", {protocolOwner: input.protocol.owner, protocolKind: input.protocol.kind},
      [flow.material("Interaction opening input", "received", {requestId: input.requestId, protocol: input.protocol, subject: input.subject, subjectRef: input.subjectRef,
        correlation: input.correlation, presentation: input.presentation, requestVersion: input.requestVersion, expiresAt: input.expiresAt, blockingScope: input.blockingScope})]);
    const reject = (result: OpenRuntimeInteractionResult): OpenRuntimeInteractionResult => {
      const settlement = flow.advance("settle", {status: result.status});
      settlement.check("terminal_commit", "not_applicable", {reason: "request_not_opened"});
      settlement.output(flow.material("Interaction opening result", "rejected", result));
      flow.close("returned");
      return result;
    };
    step.check("run_open", this.settled ? "not_satisfied" : "passed");
    if (this.settled) {
      step.check("protocol", "not_evaluated", {reason: "run_settled"});
      step.check("unique_request", "not_evaluated", {reason: "run_settled"});
      return reject(unavailable("interaction_run_settled", "The Run no longer accepts interactions."));
    }
    const protocol = this.resolveProtocol(input.protocol);
    step.check("protocol", protocol === undefined ? "not_satisfied" : "passed");
    if (protocol === undefined) {
      step.check("unique_request", "not_evaluated", {reason: "protocol_unavailable"});
      return reject(unavailable("interaction_protocol_unavailable", "The Interaction protocol revision is not registered."));
    }
    let uniquenessChecked = false;
    try {
      const origin = snapshotOrigin(input.origin, this.dependencies.runId);
      const issued = protocol.createRequest({
        requestId: input.requestId,
        requestVersion: input.requestVersion,
        subject: input.subject,
        subjectRef: input.subjectRef,
        correlation: input.correlation,
        parentRunAction: input.parentRunAction,
        presentation: input.presentation,
        expiresAt: input.expiresAt,
        createdAt: input.createdAt,
      });
      if(review && (review.decision.route.kind!=="publish_successor"||
        requestKey(issued.ref)!==requestKey(review.decision.route.successor)))
        return reject(invalid("interaction_review_successor_mismatch","Issuer did not produce the accepted successor."));
      const request = review ? retainRunCheckpointValue(snapshotInteractionRequest({...issued,
        succession:{previous:review.request,reason:review.trigger.kind,decision:review.decision.custody}},
        snapshotUnknown,snapshotUnknown)):retainRunCheckpointValue(issued);
      const key = requestKey(request.ref);
      step.check("unique_request", this.records.has(key) ? "not_satisfied" : "passed");
      uniquenessChecked = true;
      if (this.records.has(key)) {
        return reject(invalid("interaction_request_duplicate", "The exact Interaction request already exists."));
      }
      const execution = InteractionExecution.create({
        request: request.ref,
        blockingScope: input.blockingScope,
      });
      let resolveCompletion!: (settlement: RuntimeInteractionSettlement) => void;
      let rejectCompletion!: (error: unknown) => void;
      const completion = new Promise<RuntimeInteractionSettlement>((resolve, reject) => {
        resolveCompletion = resolve;
        rejectCompletion = reject;
      });
      void completion.catch(() => {});
      const pending = execution.getSnapshot().pending;
      const envelope = snapshotSafeInteractionEnvelope({
        request: request.ref,
        presentation: request.presentation,
        disclosureClass: "internal",
        expiresAt: request.expiresAt,
      }, snapshotUnknown);
      const active: ActiveInteraction = {
        ...origin,
        ...(()=>{
          const t=this.dependencies.answerDeliveryOwner?.terms(structuredClone(request.ref),this.dependencies.runId);
          return t?{answerDelivery:{terms:retainAnswerTerms(request.ref,this.dependencies.runId,{...t,sourceRule:"applied_answer_v2"}),firstUse:null}}:{};
        })(),
        flow,
        submissionStep: flow.advance("wait", {blockingScope: input.blockingScope, expiresAt: input.expiresAt}, [flow.material("Opened Interaction request", "opened", request)]),
        protocol,
        request,
        execution,
        pending,
        envelope,
        resolveCompletion,
        rejectCompletion,
        completion,
        disarmExpiry: null,
        submissionObserved: false,
        submission: null, resolution: null, applicationStarted: false, application: null, outcome: null, settlement: null,
      };
      this.active.set(key, active);
      this.records.set(key, active);
      this.revision += 1;
      try { await this.dependencies.onOpened(pending, input.parentRunAction); }
      catch (error) { throw this.failPersistence(error); }
      if (origin.origin) active.submissionStep.output(flow.material("Originating work condition","opened",
        {request:request.ref,work:origin.origin.work,condition:origin.origin.condition}));
      if(active.answerDelivery)this.dependencies.onAnswerDelivered?.(structuredClone(active.answerDelivery));
      if(origin.origin)this.dependencies.onConditionLinked?.(request.ref,origin.origin,"opened");
      this.armExpiry(active);
      return Object.freeze({ status: "opened" as const, pending, envelope, completion });
    } catch (error) {
      if (error instanceof RunCommitError) throw error;
      if (!uniquenessChecked) step.check("unique_request", "not_evaluated", {reason: "request_creation_failed"});
      return reject(invalid(
        "interaction_request_invalid",
        error instanceof Error ? error.message : "The Interaction request is invalid.",
      ));
    }
  }

  submit(input: InteractionSubmissionInput): Promise<InteractionSubmissionOutcome> {
    return this.serialize(async () => {
      if (!this.activated) throw new TypeError("Interaction coordinator must be activated before accepting submissions.");
      const result = this.acceptSubmission(snapshotUnknown(input));
      if (result.receipt !== null) await this.save();
      if (result.status === "accepted_for_resolution") {
        const active = this.active.get(requestKey(input.request))!;
        this.scheduleInterpretation(active, active.submission!);
      }
      return result;
    });
  }

  private acceptSubmission(input: InteractionSubmissionInput): InteractionSubmissionOutcome {
    if(!validSubmissionOrigin(input.origin,this.dependencies.runId))
      return {status:"rejected",code:"interaction_submission_invalid",receipt:null};
    if (this.settled) {
      return Object.freeze({ status: "rejected", code: "run_settled", receipt: null });
    }
    const active = this.records.get(requestKey(input.request));
    if (active === undefined) {
      if ([...this.active.values()].some((candidate) =>
        logicalRequestKey(candidate.pending.request) === logicalRequestKey(input.request)
      )) {
        return Object.freeze({ status: "rejected", code: "interaction_version_stale", receipt: null });
      }
      return Object.freeze({ status: "rejected", code: "interaction_not_pending", receipt: null });
    }
    const result=receiveOriginalSubmission(active.execution,active.submission,input,
      ()=>this.dependencies.createId("interaction_submission_receipt",this.nextReceipt++));
    if(!active.submission && result.receipt){
      active.submissionStep.check("submission_receipt",result.status==="rejected"?"not_satisfied":"passed",{status:result.status,submissionId:input.submissionId});
      active.submissionObserved=true;
      active.submissionStep.output(active.flow.material("Interaction submission receipt","recorded",{submission:input,commit:result}));
    }
    if(result.status==="accepted_for_resolution")active.submission=input;
    return result;
  }

  async cancelAll(cancellationId: string): Promise<void> {
    for (const active of [...this.active.values()]) {
      await this.settleNonResolved(active, {
        status: "cancelled",
        code: "interaction_cancelled",
        cancellationId,
      });
    }
  }

  async fail(request: InteractionRequestRef, owner: string, failureRef: string): Promise<boolean> {
    const active = this.active.get(requestKey(request));
    if (active === undefined) return false;
    const settlement: RuntimeInteractionSettlement = Object.freeze({
      status: "failed" as const,
      request,
      owner,
      code: failureRef,
    });
    await this.commitTerminal(active, Object.freeze({
      kind: "failed" as const,
      request,
      owner,
      failureRef,
    }), settlement);
    return true;
  }

  async invalidate(request: InteractionRequestRef, reasonCode: string): Promise<boolean> {
    const active = this.active.get(requestKey(request));
    if (active === undefined) return false;
    await this.settleNonResolved(active, {
      status: "invalidated",
      code: reasonCode,
    });
    return true;
  }

  async invalidateAll(reasonCode: string): Promise<void> {
    for (const active of [...this.active.values()]) {
      await this.settleNonResolved(active, {
        status: "invalidated",
        code: reasonCode,
      });
    }
  }

  getPendingProjections(): readonly {
    readonly runId: string;
    readonly envelope: SafeInteractionEnvelope<unknown>;
    readonly blockingScope: PendingInteractionRef["blockingScope"];
  }[] {
    return Object.freeze([...this.active.values()].map((active) => Object.freeze({
      runId: this.dependencies.runId,
      envelope: active.envelope,
      blockingScope: active.pending.blockingScope,
    })));
  }

  getAvailabilitySnapshot(
    protocol: InteractionProtocolRef,
    maximumPending: number,
  ): RunInteractionAvailabilitySnapshot {
    if (!Number.isSafeInteger(maximumPending) || maximumPending < 0) {
      throw new TypeError("Interaction pending capacity must be a non-negative integer.");
    }
    const protocolAvailable = this.resolveProtocol(protocol) !== undefined;
    return Object.freeze({
      registrySnapshotId: this.dependencies.registry.snapshotId,
      revision: this.revision,
      activeCount: this.active.size,
      maximumPending,
      protocolAvailable,
      hasCapacity: this.active.size < maximumPending,
      settled: this.settled,
    });
  }

  async close(reasonCode = "run_settled"): Promise<void> {
    if (this.settled) return;
    for (const active of [...this.active.values()]) {
      await this.settleNonResolved(active, {
        status: "invalidated",
        code: reasonCode,
      });
    }
    this.settled = true;
    await this.save();
  }

  /** Releases local scheduling only; disposal is not a lifecycle transition. */
  dispose(): void {
    this.disposed=true;
    for (const record of this.records.values()) {
      record.disarmExpiry?.();
      record.disarmExpiry = null;
    }
  }

  settledRecords(): readonly RetainedRunInteraction[] {
    return this.checkpoint().records.filter(record => record.settlement !== null);
  }

  readReview(raw:InteractionRequestRef):Promise<InteractionReviewState|null>{
    const request=snapshotInteractionRequestRef(raw);
    return this.serialize(async()=>this.currentReview(request));
  }
  readAnswerDelivery(raw:InteractionRequestRef){
    const key=requestKey(snapshotInteractionRequestRef(raw));
    return this.serialize(async()=>structuredClone(this.records.get(key)?.answerDelivery??null));
  }
  reconcileAnswerDelivery(raw:InteractionRequestRef){
    const key=requestKey(snapshotInteractionRequestRef(raw));
    return this.serialize(async()=>{
      const a=this.records.get(key),state=a?.answerDelivery,owner=this.dependencies.answerDeliveryOwner;
      if(!a||!state||state.firstUse||!owner||!this.activated||this.settled||a.settlement?.status!=="resolved"||!a.submission||!a.application)
        return structuredClone(state??null);
      if(state.terms.sourceRule==="applied_answer_v2"&&!state.source)return structuredClone(state);
      const evidence=await owner.observe(structuredClone({terms:state.terms,application:a.application,submission:a.submission}));
      if(evidence){
        a.answerDelivery={...state,firstUse:retainAnswerUse(state.terms,a.submission,a.application,evidence,state.source)};
        this.revision++;await this.save();this.dependencies.onAnswerDelivered?.(structuredClone(a.answerDelivery));
      }
      return structuredClone(a.answerDelivery);
    });
  }
  private currentReview(original:InteractionRequestRef):InteractionReviewState|null{
    const a=this.records.get(requestKey(snapshotInteractionRequestRef(original)));
    if(!a?.origin||a.submission!==null||(a.settlement?.status!=="expired"&&a.settlement?.status!=="invalidated"))return null;
    return a.review?{status:"accepted",review:structuredClone(a.review)}:a.reviewReferral?
      {status:"awaiting_owner",original:structuredClone(a.request.ref),origin:structuredClone(a.origin)}:null;
  }

  acceptReview(raw:InteractionReviewRequest):Promise<InteractionReviewState|null>{
    const request=snapshotInteractionRequestRef(raw.request),trigger=snapshotInteractionSubjectRef(raw.trigger);
    return this.serialize(async()=>{
      const state=this.currentReview(request);
      if(state?.status==="accepted"){
        if(!samePayload(trigger,state.review.trigger))throw new TypeError("interaction_review_already_accepted");
        return state;
      }
      const a=this.records.get(requestKey(request));
      if(!a?.origin||a.submission!==null||(a.settlement!==null&&!state)||!this.activated)return state;
      const origin=structuredClone(a.origin),original=this.dependencies.originalReviewOwner?.(request,origin);
      const closure=a.settlement?.status??"open";
      if(!original||(closure!=="open"&&closure!=="expired"&&closure!=="invalidated"))return state;
      const decision=original.assess({request,trigger,origin,closure});
      if(!decision)return state;
      const accepted=retainReview(request,origin,{request,trigger,decision,receipt:null});
      if(closure==="open"){
        if(decision.route.kind!=="publish_successor")return state;
        const code="interaction_replacement_accepted";
        await this.commitTerminalLocked(a,{kind:"invalidated",request,reasonCode:code},
          {status:"invalidated",request,owner:request.protocol.owner,code},accepted);
      }else{a.review=accepted;this.revision++;await this.save();}
      if(a.review)this.dependencies.onReviewCommitted?.(structuredClone(a.review),origin);return this.currentReview(request);
    });
  }

  publishReview(raw:InteractionRequestRef):Promise<InteractionRequestRef|null>{
    const request=snapshotInteractionRequestRef(raw);
    return this.serialize(async()=>{
      const state=this.currentReview(request);
      if(state?.status!=="accepted"||state.review.decision.route.kind!=="publish_successor")return null;
      const review=state.review,successor=state.review.decision.route.successor;
      const existing=this.records.get(requestKey(successor))?.request;
      if(existing){
        if(!existing.succession||requestKey(existing.succession.previous)!==requestKey(request)||
          !samePayload(existing.succession.decision,review.decision.custody))throw new TypeError("interaction_review_publication_conflict");
        return structuredClone(existing.ref);
      }
      if(!this.activated||this.settled)return null;
      const origin=structuredClone(this.records.get(requestKey(request))!.origin!);
      const next=this.dependencies.originalReviewOwner?.(request,origin)?.prepareSuccessor?.({...review,origin});
      if(!next)return null;
      if(!next.origin||!samePayload(next.origin.work,origin.work)||next.origin.condition.owner!==origin.condition.owner||
        requestKey({protocol:next.protocol,id:next.requestId,subject:next.subjectRef,requestVersion:next.requestVersion})!==requestKey(successor))
        throw new TypeError("interaction_review_publication_scope_invalid");
      const outcome=await this.openBound(structuredClone(next),review);
      if(outcome.status!=="opened")throw new TypeError(outcome.code);
      return structuredClone(outcome.pending.request);
    });
  }

  reconcileReview(raw:InteractionRequestRef):Promise<InteractionReviewState|null>{
    const request=snapshotInteractionRequestRef(raw);
    return this.serialize(async()=>{
      const state=this.currentReview(request);
      if(state?.status!=="accepted"||state.review.receipt)return state;
      const a=this.records.get(requestKey(request))!,origin=a.origin!,review=state.review,route=review.decision.route;
      let receipt:InteractionSubjectRef|null=null;
      if(route.kind==="publish_successor"){
        const next=this.records.get(requestKey(route.successor));
        const link=next?.request.succession;
        if(link&&requestKey(link.previous)===requestKey(request)&&samePayload(link.decision,review.decision.custody))
          receipt=publicationReceipt(route.successor);
      }else{
        receipt=this.dependencies.originalReviewOwner?.(request,structuredClone(origin))?.readReceipt({...review,origin:structuredClone(origin)})??null;
      }
      if(!receipt)return state;
      a.review=retainReview(request,origin,{...review,receipt});
      this.revision++;await this.save();this.dependencies.onReviewCommitted?.(structuredClone(a.review),structuredClone(origin));
      return this.currentReview(request);
    });
  }

  checkpoint(): RunInteractionCheckpoint {
    return retainRunCheckpointValue({runId: this.dependencies.runId, revision: this.revision,
      nextReceipt: this.nextReceipt, nextResolution: this.nextResolution, nextApplication: this.nextApplication,
      closed: this.settled, records: [...this.records.values()].map(active => ({
        ...(active.answerDelivery?{answerDelivery:active.answerDelivery}:{}),
        ...(active.reviewReferral?{reviewReferral:active.reviewReferral}:{}),
        ...(active.review?{review:active.review}:{}),
        ...(active.origin === undefined ? {} : {origin: active.origin}),
        request: active.request, execution: active.execution.getSnapshot(), submission: active.submission,
        resolution: active.resolution, applicationStarted: active.applicationStarted, application: active.application,
        outcome: active.outcome, settlement: active.settlement,
      }))});
  }

  /** Loading reconstructs promises and bindings; activation is an explicit later operation. */
  static restore(dependencies: RunInteractionCoordinatorDependencies, checkpoint: RunInteractionCheckpoint): RunInteractionCoordinator {
    if (checkpoint.runId !== dependencies.runId || !Number.isSafeInteger(checkpoint.revision) || checkpoint.revision < 0 ||
        [checkpoint.nextReceipt, checkpoint.nextResolution, checkpoint.nextApplication].some(value => !Number.isSafeInteger(value) || value < 1)) {
      throw new TypeError("Interaction coordinator checkpoint is invalid.");
    }
    const coordinator = new RunInteractionCoordinator(dependencies);
    coordinator.activated = false;
    coordinator.revision = checkpoint.revision;
    coordinator.nextReceipt = checkpoint.nextReceipt;
    coordinator.nextResolution = checkpoint.nextResolution;
    coordinator.nextApplication = checkpoint.nextApplication;
    coordinator.settled = checkpoint.closed;
    for (const saved of checkpoint.records) {
      const origin = snapshotOrigin(saved.origin, checkpoint.runId);
      const request = snapshotInteractionRequest(saved.request, snapshotUnknown, snapshotUnknown);
      const key = requestKey(request.ref);
      const protocol = coordinator.resolveProtocol(request.ref.protocol);
      if (!protocol || coordinator.records.has(key)) throw new TypeError("Retained Interaction protocol or identity is unavailable.");
      const execution = InteractionExecution.restore(saved.execution);
      if (requestKey(saved.execution.pending.request) !== key ||
          (saved.submission !== null && (!validSubmissionOrigin(saved.submission.origin,checkpoint.runId) || requestKey(saved.submission.request) !== key ||
            !saved.execution.submissions.some(value => value.submissionId === saved.submission!.submissionId && value.contentDigest === saved.submission!.contentDigest))) ||
          (saved.resolution !== null && (!saved.submission || requestKey(saved.resolution.ref.request) !== key)) ||
          saved.applicationStarted !== (saved.application !== null) ||
          (saved.application !== null && (!saved.resolution || saved.application.owner !== request.ref.protocol.owner ||
            !sameResolution(saved.application.resolution, saved.resolution.ref))) ||
          (saved.outcome !== null && (!saved.application || !saved.outcome.application ||
            requestKey(saved.outcome.request) !== key || !sameResolution(saved.outcome.resolution, saved.application.resolution) ||
            !sameApplication(saved.outcome.application, saved.application))) ||
          (saved.execution.terminal?.kind === "resolved" && (!saved.outcome ||
            !sameResolution(saved.execution.terminal.resolution, saved.outcome.resolution))) ||
          (saved.settlement !== null && saved.settlement.status !== saved.execution.terminal?.kind) ||
          (saved.settlement?.status === "resolved" && (!saved.application || !saved.settlement.outcome.application ||
            requestKey(saved.settlement.outcome.request) !== key ||
            !sameResolution(saved.settlement.outcome.resolution, saved.application.resolution) ||
            !sameApplication(saved.settlement.outcome.application, saved.application))) ||
          (saved.settlement === null) !== (saved.execution.terminal === null) ||
          (checkpoint.closed && saved.execution.terminal === null)) {
        throw new TypeError("Interaction checkpoint relationships are inconsistent.");
      }
      let resolveCompletion!: ActiveInteraction["resolveCompletion"];
      let rejectCompletion!: ActiveInteraction["rejectCompletion"];
      const completion = new Promise<RuntimeInteractionSettlement>((resolve, reject) => {resolveCompletion = resolve; rejectCompletion = reject;});
      void completion.catch(() => {});
      const flow = new ExecutionFlowPath(INTERACTION_EXECUTION_FLOW, {}, dependencies.runId);
      flow.advance("open", {recovered: true, requestId: request.ref.id});
      if((saved.review||saved.reviewReferral) && (!origin.origin || saved.submission!==null ||
          (saved.settlement?.status!=="expired"&&saved.settlement?.status!=="invalidated")))
        throw new TypeError("interaction_review_original_not_closed");
      if(saved.reviewReferral)assertReviewReferral(saved.reviewReferral,request.ref,origin.origin!,saved.settlement!.status);
      const active: ActiveInteraction = {
        ...structuredClone(saved), ...origin, request, execution, protocol, flow,
        ...(saved.answerDelivery?{answerDelivery:retainAnswerDelivery(checkpoint.runId,saved)!}:{}),
        ...(saved.review?{review:retainReview(request.ref,origin.origin!,saved.review)}:{}),
        submissionStep: flow.advance("wait", {recovered: true}),
        pending: execution.getSnapshot().pending,
        envelope: snapshotSafeInteractionEnvelope({request: request.ref, presentation: request.presentation,
          disclosureClass: "internal", expiresAt: request.expiresAt}, snapshotUnknown),
        resolveCompletion, rejectCompletion, completion, disarmExpiry: null, submissionObserved: saved.submission !== null,
      };
      coordinator.records.set(key, active);
      if (saved.settlement === null) coordinator.active.set(key, active);
      else resolveCompletion(saved.settlement);
    }
    for(const a of coordinator.records.values()){
      const v=a.review;
      if(v?.receipt && v.decision.route.kind==="publish_successor"){
        const s=v.decision.route.successor,link=coordinator.records.get(requestKey(s))?.request.succession;
        if(!link||requestKey(link.previous)!==requestKey(a.request.ref)||!samePayload(link.decision,v.decision.custody)||
          !samePayload(v.receipt,publicationReceipt(s)))
          throw new TypeError("interaction_review_publication_receipt_invalid");
      }
    }
    return coordinator;
  }

  getRecoveryIssues(): readonly {readonly request: InteractionRequestRef; readonly application: InteractionApplicationRef;
    readonly code: "interaction_application_unconfirmed"}[] {
    return [...this.active.values()].flatMap(record => record.application !== null && record.outcome === null
      ? [{request: record.request.ref, application: snapshotInteractionApplicationRef(record.application), code: "interaction_application_unconfirmed" as const}] : []);
  }

  /** Read through the retained protocol. Does not activate the Run, accept a receipt or retry application. */
  async observeUnconfirmedApplication(ref: InteractionApplicationRef): Promise<InteractionApplicationObservation<unknown>> {
    const application = snapshotInteractionApplicationRef(ref);
    const record = this.records.get(requestKey(application.resolution.request));
    if (this.activated || !record?.application || !record.resolution || record.outcome !== null ||
      !sameApplication(application,record.application)) throw new TypeError("Expected the original unconfirmed application on a restored coordinator.");
    if (!record.protocol.observeApplication) return {status:"unknown", application, reason:"original_protocol_has_no_observation"};
    const result = await record.protocol.observeApplication({
      request: record.request, resolution: record.resolution.value, resolvedAt: record.resolution.resolvedAt, application,
    });
    if (!sameApplication(application,result.application)) throw new TypeError("Application observation refers to a different original attempt.");
    switch(result.status){
      case "confirmed": return {status:result.status,application,basis:snapshotInteractionSubjectRef(result.basis),value:snapshotUnknown(result.value)};
      case "confirmed_not_applied": return {status:result.status,application,basis:snapshotInteractionSubjectRef(result.basis)};
      case "unknown":
        if(typeof result.reason === "string" && result.reason.trim()) return {status:result.status,application,reason:result.reason};
    }
    throw new TypeError("Invalid original application observation.");
  }

  async activateRestored(): Promise<void> {
    this.assertAvailable();
    if (this.activated) throw new TypeError("Interaction coordinator is already activated.");
    if (this.getRecoveryIssues().length) throw new TypeError("Interaction application outcome must be reconciled before activation.");
    this.activated = true;
    for (const active of this.active.values()) {
      this.armExpiry(active);
      if (active.submission !== null) {
        this.scheduleInterpretation(active,active.submission);
      }
    }
  }

  completion(request: InteractionRequestRef): Promise<RuntimeInteractionSettlement> | null {
    return this.records.get(requestKey(request))?.completion ?? null;
  }

  private armExpiry(active: ActiveInteraction): void {
    const expiresAt = active.request.expiresAt;
    if (expiresAt === null || active.disarmExpiry !== null) return;
    const scheduler=this.dependencies.schedulingFor?.(active.request.ref)??this.scheduling;
    active.disarmExpiry = scheduler.armDeadline({runId: this.dependencies.runId, request: active.request.ref}, expiresAt, async () => {
      if (this.disposed || this.failure || this.active.get(requestKey(active.request.ref)) !== active) return;
      try { await this.settleNonResolved(active, {status: "expired", code: "interaction_expired", expiredAt: expiresAt}); }
      catch (error) { this.failPersistence(error); }
    });
  }

  private scheduleInterpretation(active: ActiveInteraction, submission: InteractionSubmissionInput): void {
    const scheduler=this.dependencies.schedulingFor?.(active.request.ref)??this.scheduling;
    scheduler.enqueueInterpretation({runId: this.dependencies.runId, request: active.request.ref}, async () => {
      if (this.disposed || this.failure || this.active.get(requestKey(active.request.ref)) !== active) return;
      try { await this.resolveSubmission(active, submission); }
      catch (error) { this.failPersistence(error); }
    });
  }

  private resolveProtocol(ref: InteractionProtocolRef): CapturedInteractionProtocol | undefined {
    const key = protocolKey(ref);
    return (this.dependencies.localProtocols ?? []).find(
      (protocol) => protocolKey(protocol.ref) === key,
    ) ?? this.dependencies.registry.find(ref);
  }

  private async resolveSubmission(active: ActiveInteraction, input: InteractionSubmissionInput): Promise<void> {
    if (!this.active.has(requestKey(input.request))) return;
    const step = active.flow.advance("resolve", {submissionId: input.submissionId}, [active.flow.material("Accepted Interaction submission", "received", input)]);
    let submissionValidated = false;
    try {
      const submission = active.resolution === null ? active.protocol.validateSubmission(active.request, input.payload) : null;
      step.check("submission_contract", "passed");
      submissionValidated = true;
      const resolutionValue = active.resolution !== null ? active.resolution.value : active.protocol.resolve({
        request: active.request,
        submissionId: input.submissionId,
        submission,
        receivedAt: input.receivedAt,
      });
      const resolvedAt = active.resolution?.resolvedAt ?? this.dependencies.now();
      const resolution = active.resolution?.ref ?? Object.freeze({
        request: input.request,
        resolutionId: this.dependencies.createId("interaction_resolution", this.nextResolution++),
        resolutionRevision: String(input.request.requestVersion),
      });
      const resolutionRef = active.flow.material("Interaction resolution", "resolved", {resolution, value: resolutionValue});
      step.output(resolutionRef);
      active.flow.advance("apply", {resolutionId: resolution.resolutionId}, [resolutionRef]);
      active.resolution = {ref: resolution, value: resolutionValue, resolvedAt};
      await this.save();
      if (!this.active.has(requestKey(input.request))) return;
      if (active.applicationStarted && active.outcome === null) throw new TypeError("Unconfirmed Interaction application cannot be repeated.");
      const application = active.application ?? Object.freeze({
        resolution, owner: input.request.protocol.owner,
        applicationId: this.dependencies.createId("interaction_application", this.nextApplication++),
      });
      if (!active.applicationStarted) {
        active.applicationStarted = true;
        active.application = application;
        await this.save();
        active.flow.current?.output(active.flow.material("Interaction application attempt","recorded",
          {request:active.request.ref,submissionId:input.submissionId,application}));
      }
      const applicationValue = active.outcome !== null ? active.outcome.value : await active.protocol.apply({
        request: active.request,
        resolution: resolutionValue,
        application,
        resolvedAt,
      });
      const outcome: InteractionAppliedOutcome = Object.freeze({
        request: input.request,
        resolution,
        application,
        value: applicationValue,
      });
      if(active.answerDelivery?.terms.sourceRule==="applied_answer_v2"&&active.submission){
        const bytes=active.protocol.originalAnswerBytes?.(active.submission.payload,applicationValue);
        if(bytes!=null)active.answerDelivery={...active.answerDelivery,source:appliedAnswerSource(active.submission,application,bytes)};
      }
      active.outcome = outcome;
      await this.save();
      const settlement: RuntimeInteractionSettlement = Object.freeze({
        status: "resolved" as const,
        outcome,
        contentDigest: input.contentDigest,
        resolutionValue,
        applicationValue,
      });
      active.flow.current?.output(active.flow.material("Interaction application", "applied", outcome));
      await this.commitTerminal(active, Object.freeze({
        kind: "resolved" as const,
        request: input.request,
        resolution,
      }), settlement);
    } catch (error) {
      if (error instanceof RunCommitError) throw error;
      if (!submissionValidated) step.check("submission_contract", "error", {reason: "submission_invalid"});
      const failureId = this.dependencies.createId("interaction_resolution", this.nextResolution++);
      const settlement: RuntimeInteractionSettlement = Object.freeze({
        status: "failed" as const,
        request: input.request,
        owner: input.request.protocol.owner,
        code: "interaction_submission_invalid",
      });
      await this.commitTerminal(active, Object.freeze({
        kind: "failed" as const,
        request: input.request,
        owner: input.request.protocol.owner,
        failureRef: failureId,
      }), settlement);
    }
  }

  private async settleNonResolved(
    active: ActiveInteraction,
    transition: NonResolvedInteractionTransition,
  ): Promise<void> {
    if (!this.active.has(requestKey(active.pending.request))) return;
    const request = active.pending.request;
    const terminal: InteractionTerminalRecord = transition.status === "expired"
      ? Object.freeze({ kind: "expired", request, expiredAt: transition.expiredAt })
      : transition.status === "cancelled"
        ? Object.freeze({ kind: "cancelled", request, cancellationId: transition.cancellationId })
        : Object.freeze({ kind: "invalidated", request, reasonCode: transition.code });
    await this.commitTerminal(active, terminal, Object.freeze({
      status: transition.status,
      request,
      owner: request.protocol.owner,
      code: transition.code,
    }));
  }

  private async commitTerminal(
    active: ActiveInteraction,
    terminal: InteractionTerminalRecord,
    settlement: RuntimeInteractionSettlement,
  ): Promise<void> {
    return this.serialize(()=>this.commitTerminalLocked(active,terminal,settlement));
  }

  private async commitTerminalLocked(active:ActiveInteraction,terminal:InteractionTerminalRecord,
    settlement:RuntimeInteractionSettlement,review?:AcceptedInteractionReview):Promise<void>{
    const referral:InteractionReviewReferral|undefined=!review && active.origin && !active.submission &&
      (settlement.status==="expired"||settlement.status==="invalidated") &&
      this.dependencies.originalReviewOwner?
      {request:active.request.ref,origin:active.origin,closure:settlement.status}:undefined;
    const commit = active.execution.settle({
      expectedRevision: active.execution.getSnapshot().revision,
      terminal,
    });
    if (commit.status === "rejected") return;
    if (commit.status === "duplicate_identical") return;
    active.settlement = settlement;
    if(review)active.review=review;
    if(referral)active.reviewReferral=referral;
    this.active.delete(requestKey(active.pending.request));
    this.revision += 1;
    active.disarmExpiry?.();
    active.disarmExpiry=null;
    await this.save();
    if(referral)this.dependencies.onConditionLinked?.(referral.request,referral.origin,"awaiting_owner");
    if (!active.submissionObserved) active.submissionStep.check("submission_receipt", "not_evaluated", {reason: settlement.status});
    active.flow.advance("settle", {status: settlement.status, owner: active.request.ref.protocol.owner})
      .check("terminal_commit", "passed");
    active.flow.current?.output(active.flow.material("Interaction settlement", "committed", {terminal, settlement}));
    active.flow.close(settlement.status === "failed" ? "failed" : settlement.status === "cancelled" ? "cancelled" : "returned");
    this.dependencies.onSettled(active.pending, terminal, settlement);
    active.resolveCompletion(settlement);
  }

  private async save(): Promise<void> {
    if (this.failure) throw this.failure;
    try { await this.dependencies.onChanged?.(); }
    catch (error) { throw this.failPersistence(error); }
  }

  private failPersistence(cause: unknown): RunCommitError {
    this.failure ??= cause instanceof RunCommitError ? cause : new RunCommitError(`${this.dependencies.runId}:interaction`, {cause});
    for (const record of this.records.values()) {
      record.disarmExpiry?.();
      record.disarmExpiry=null;
      record.rejectCompletion(this.failure);
    }
    this.dependencies.onFailure?.(this.failure);
    return this.failure;
  }

  private serialize<T>(action: () => Promise<T>): Promise<T> {
    const result = this.tail.then(() => {
      this.assertAvailable();
      return action();
    });
    this.tail = result.catch(() => {});
    return result;
  }

  private assertAvailable(): void {
    if (this.failure) throw this.failure;
  }
}

function receiveOriginalSubmission(execution:InteractionExecution,previous:InteractionSubmissionInput|null,input:InteractionSubmissionInput,
  allocate:()=>string):InteractionSubmissionOutcome{
  const snapshot=execution.getSnapshot();
  if(previous){
    if(previous.submissionId!==input.submissionId || previous.origin?.actorId!==input.origin?.actorId ||
      previous.origin?.threadId!==input.origin?.threadId || previous.origin?.ownerRunId!==input.origin?.ownerRunId)
      return {status:"rejected",code:"interaction_not_pending",receipt:null};
    const receipt=snapshot.receipts.find(r=>r.submissionId===input.submissionId && r.status==="accepted_for_resolution");
    if(!receipt)throw new TypeError("Original submission receipt missing.");
    return previous.contentDigest===input.contentDigest && samePayload(previous.payload,input.payload)
      ? {status:"duplicate_identical",receipt}:{status:"rejected",code:"interaction_submission_conflict",receipt};
  }
  if(snapshot.terminal!==null)return {status:"rejected",code:"interaction_not_pending",receipt:null};
  const commit=execution.recordSubmission({expectedRevision:snapshot.revision,submissionId:input.submissionId,
    contentDigest:input.contentDigest,receiptId:allocate(),recordedAt:input.receivedAt});
  if(commit.status==="rejected")return {status:"rejected",receipt:commit.receipt,
    code:commit.code==="stale_revision"?"interaction_version_stale":commit.code==="duplicate_conflict"?"interaction_submission_conflict":"interaction_not_pending"};
  return {status:commit.status==="accepted"?"accepted_for_resolution":"duplicate_identical",receipt:commit.receipt};
}

/** Receipt-only transition. Does not restore protocol handlers, arm expiry, apply permissions or activate a Run. */
export function receiveDormantInteraction(checkpoint:RunInteractionCheckpoint,input:InteractionSubmissionInput,
  allocate:(sequence:number)=>string):{result:InteractionSubmissionOutcome;checkpoint:RunInteractionCheckpoint|null}{
  if(!input.origin || !validSubmissionOrigin(input.origin,checkpoint.runId))throw new TypeError("Original receipt owner required.");
  const i=checkpoint.records.findIndex(row=>requestKey(row.request.ref)===requestKey(input.request));
  if(i<0 || checkpoint.closed)return {result:{status:"rejected",code:checkpoint.closed?"run_settled":"interaction_not_pending",receipt:null},checkpoint:null};
  const row=checkpoint.records[i]!,execution=InteractionExecution.restore(row.execution);
  if(requestKey(execution.getSnapshot().pending.request)!==requestKey(input.request))throw new TypeError("Original request mismatch.");
  let next=checkpoint.nextReceipt;
  const result=receiveOriginalSubmission(execution,row.submission,input,()=>allocate(next++));
  if(next===checkpoint.nextReceipt)return {result,checkpoint:null};
  const records=checkpoint.records.slice();
  records[i]={...row,execution:execution.getSnapshot(),submission:result.status==="accepted_for_resolution"?input:row.submission};
  return {result,checkpoint:retainRunCheckpointValue({...checkpoint,records,nextReceipt:next})};
}

function samePayload(left: unknown, right: unknown): boolean {
  try {
    const a = canonicalEncode("interaction-submission.v1", left);
    const b = canonicalEncode("interaction-submission.v1", right);
    return a.length === b.length && a.every((value, index) => value === b[index]);
  } catch { return false; }
}




function snapshotUnknown<T>(input: T): T {
  return retainRunCheckpointValue(input);
}

function validSubmissionOrigin(origin:InteractionSubmissionInput["origin"],runId:string):boolean {
  return origin===undefined || Boolean(origin && typeof origin==="object" && Object.keys(origin).length===3 &&
    origin.ownerRunId===runId && [origin.actorId,origin.threadId].every(id=>typeof id==="string" && id.length>0 && !/\s/.test(id)));
}

function snapshotOrigin(origin: WorkConditionUse | undefined, runId: string): {readonly origin?: WorkConditionUse} {
  if (origin === undefined) return {};
  const snapshot = snapshotWorkConditionUse(origin);
  if (snapshot.work.run.id !== runId) throw new TypeError("Interaction origin belongs to another Run.");
  return {origin: snapshot};
}

function sameResolution(left: InteractionResolutionRef, right: InteractionResolutionRef): boolean {
  const a = snapshotInteractionResolutionRef(left), b = snapshotInteractionResolutionRef(right);
  return a.resolutionId === b.resolutionId && a.resolutionRevision === b.resolutionRevision &&
    requestKey(a.request) === requestKey(b.request);
}

function sameApplication(left: InteractionApplicationRef, right: InteractionApplicationRef): boolean {
  const a = snapshotInteractionApplicationRef(left), b = snapshotInteractionApplicationRef(right);
  return a.owner === b.owner && a.applicationId === b.applicationId && sameResolution(a.resolution, b.resolution);
}

function unavailable(code: string, message: string): OpenRuntimeInteractionResult {
  return Object.freeze({ status: "unavailable", owner: "interaction", code, message });
}

function invalid(code: string, message: string): OpenRuntimeInteractionResult {
  return Object.freeze({ status: "invalid", owner: "interaction", code, message });
}
