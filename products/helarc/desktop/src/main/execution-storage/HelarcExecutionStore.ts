import { Worker } from "node:worker_threads";
import {activityCommandReceipt,isActivityDispatchWaitCode} from "@agent-anything/agent-runtime/activity";
import {CustodyMaterialAccess,type MaterialRecipient} from "@agent-anything/context/custody";
import {randomUUID} from "node:crypto";
import {CONTEXT_MATERIAL_LIMITS, ContextMaterialError, type ContextMaterialAccessPort, type ContextMaterialPage, type ContextMaterialSearchPage} from "@agent-anything/context/material";
import { restoreExecutionError } from "../diagnostics/ExecutionErrorDetails.js";
import { reportExecutionFailure, type ExecutionDiagnosticSink, type ExecutionDiagnosticContext } from "../diagnostics/HelarcExecutionDiagnostics.js";
import {beginExecutionTiming, measureExecutionSync,executionPerformanceClock, type ExecutionPerformanceEvent} from "../diagnostics/ExecutionPerformance.js";
import {safeExecutionPerformanceEvent} from "../diagnostics/HelarcPerformanceDiagnostics.js";
import {diagnosticInvocation} from "../diagnostics/IdentifiedWorkTiming.js";
import { FILE_MATERIAL_POLICY, snapshotFileMaterialPreparation, type FileMaterialRecordPort, type FileMaterialPreparation, type FileMaterialReservation,
  type FileMaterialRecord, type FileMaterialRead, type FileMaterialObserver, type FileMaterialObservation } from "@agent-anything/helarc-local-environment/filesystem";
import { snapshotExecutionEvidence, snapshotCompensationAssociation, type ExecutionEvidenceRecordPort, type ExecutionEvidenceRecord,
  type ExecutionEvidenceRef, type CompensationAssociation, type ExecutionEvidenceObserver, type ExecutionEvidenceObservation } from "@agent-anything/operation-catalog/evidence";
import {snapshotExecutionReferenceTransfer, type ExecutionReferenceTransfer, type ExecutionReferencePage} from "@agent-anything/operation-catalog/evidence";
import type { HelarcExecutionAdmission, HelarcExecutionDiscovery } from "./HelarcExecutionAdmission.js";
import {ExecutionEnvironmentProtection, type ExecutionEnvironmentCipher, type RetainedCommandEnvironment, type StoredProcessCheckpoint} from "./ExecutionEnvironmentProtection.js";
import type {CommandEnvironmentRecoverySnapshot} from "@agent-anything/helarc-local-environment/command";
import type { ProcessCheckpoint, ProcessRecordPort, ShellSessionRecordPort, ShellSessionCommit } from "@agent-anything/helarc-local-environment/command";
import {unpackExecutionContent, executionContentReferences, ExecutionContentCache, ExecutionContentEncoder, ExecutionContentStatistics, EXECUTION_CONTENT_LIMITS,
  type ExecutionContentBlock, type ExecutionContentRoot} from "./ExecutionContent.js";
import type { RunCommit, RunCommitPort, RunCommitReceipt, RunTreeCommit, RunTreeCommitPort, RunTreeCommitReceipt, RunTreeRecoveryRecords } from "@agent-anything/agent-runtime/execution-coordinator";
import type { CompositeCommit, CompositeCommitPort } from "@agent-anything/operation-composition/execution";
import type { AgentHookRecordPort, AgentHookInvocationCheckpoint } from "@agent-anything/agent-hooks/execution";
import type {
  ActionRecordPort, ActionRecoveryRecordPort, ActionRecoveryRecords,
} from "@agent-anything/action-execution/enforcement";
import {
  EXECUTION_STORE_LIMITS, ExecutionStoreError, type ActionOwnerRecord,
  type ExecutionStoreCommand, type ExecutionStoreWireCommand, type ExecutionStoreReply, type ExecutionStoreValue,
  type ExecutionRecordReceipt,
  type ExecutionOwnerCommit,
} from "./ExecutionStoreProtocol.js";

interface PendingRequest {
  readonly id: number;
  readonly bytes: number;
  readonly command: ExecutionStoreCommand | null;
  readonly sourceKind: ExecutionStoreCommand["kind"];
  /** Preserve the original operation even when content transfer replaces the inline command. */
  readonly activityDispatch: boolean;
  readonly context: ExecutionDiagnosticContext;
  readonly content: ExecutionContentRoot | null;
  readonly upload: readonly ExecutionContentBlock[];
  uploadOffset: number;
  uploaded: readonly string[];
  responseRoot: ExecutionContentRoot | null;
  readonly responseBlocks: Map<string, ExecutionContentBlock>;
  readonly responsePending: Set<string>;
  requestedBlocks: readonly string[];
  responseBytes: number;
  wireKind: ExecutionStoreWireCommand["kind"] | null;
  dispatchedAt: number | null;
  endRequest: ReturnType<typeof beginExecutionTiming>;
  endQueue: ReturnType<typeof beginExecutionTiming>;
  endWire: ReturnType<typeof beginExecutionTiming> | null;
  endWorkerWait: ReturnType<typeof beginExecutionTiming> | null;
  wireSequence: number;
  readonly resolve: (value: ExecutionStoreValue) => void;
  readonly reject: (error: unknown) => void;
}

/** Bounded acknowledgement-based writer; queue admission is not persistence. */
export class HelarcExecutionStore implements ActionRecordPort, ActionRecoveryRecordPort, RunCommitPort, CompositeCommitPort, RunTreeCommitPort, AgentHookRecordPort, ProcessRecordPort, ShellSessionRecordPort, ExecutionEvidenceRecordPort, FileMaterialRecordPort {
  private readonly activityListeners=new Set<{listener:()=>void;paths:ReadonlySet<string>|null}>();
  onActivityChange(listener:()=>void,interest?:import("@agent-anything/agent-runtime/activity").ActivityChangeInterest):()=>void {
    const entry={listener,paths:interest?new Set(interest.pathIds):null};
    this.activityListeners.add(entry);return ()=>{this.activityListeners.delete(entry);};
  }
  readonly hostSession = randomUUID();
  get activityJournal(): import("@agent-anything/agent-runtime/model-access").ModelActivityJournalSupport {
    return {port:this.activityHandoffs,executor:{hostSession:this.hostSession,worker:`model-access:main:${process.pid}`,generation:this.generation},scheduling:{pool:this.modelExecutionPool}};
  }
  /** Host-declared competition scope, not inferred from a model name or URL. */
  readonly modelExecutionPool={id:"helarc:model-execution",revision:"1",authority:"helarc-host",capacity:1} as const;
  /** Composition supplies the recipient; Tool arguments cannot choose authority. */
  createCustodyMaterialAccess(recipient:MaterialRecipient):ContextMaterialAccessPort {
    return new CustodyMaterialAccess(this.materialCustody,structuredClone(recipient));
  }
  async registerRecording(recording: import("./ExecutionRecording.js").ExecutionRecording): Promise<import("./ExecutionRecording.js").ExecutionRecordingRegistration> {
    return await this.request({kind: "register_recording", recording}) as import("./ExecutionRecording.js").ExecutionRecordingRegistration;
  }
  async recordingReplayBounds(rootRunId:string):Promise<import("./ExecutionRecording.js").RecordingReplayBounds>{
    return await this.request({kind:"recording_replay_bounds",rootRunId}) as import("./ExecutionRecording.js").RecordingReplayBounds;
  }
  private readonly queue: PendingRequest[] = [];
  private flight: PendingRequest | null = null;
  private bytes = 0;
  private nextId = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private failure: string | null = null;
  private failureCause: unknown;
  private closing: Promise<void> | null = null;
  private closed = false;
  private readonly activeRoots = new Set<string>();
  private readonly stagedContent = new Set<string>();
  private readonly contentCache = new ExecutionContentCache();
  private readonly contentEncoder: ExecutionContentEncoder;
  private readonly exited: Promise<void>;
  private readonly environments: ExecutionEnvironmentProtection;
  private readonly workerTimings = new Map<string, {event: ExecutionPerformanceEvent; receivedAt: number}>();

  private constructor(private readonly worker: Worker, readonly generation: number, private readonly evidenceObserver?: ExecutionEvidenceObserver,
    private readonly fileMaterialObserver?: FileMaterialObserver, private readonly diagnostics?: ExecutionDiagnosticSink, environmentCipher?: ExecutionEnvironmentCipher,
    private readonly contextMaterialObserver?: import("./ContextMaterialObservation.js").ContextMaterialObserver,
    private readonly activityObserver?: import("@agent-anything/agent-runtime/activity").ActivityHandoffObserver,
    private readonly contextFoundationObserver?:import("./ContextFoundationRecords.js").ContextFoundationObserver,
    private readonly protocolObserver?:import("@agent-anything/agent-runtime/model-access").ProtocolJournalObserver) {
    this.contentEncoder = new ExecutionContentEncoder(undefined, new ExecutionContentStatistics(Boolean(diagnostics?.performance)));
    this.environments = new ExecutionEnvironmentProtection(environmentCipher);
    this.exited = new Promise(resolve => worker.once("exit", code => {
      this.contentCache.clear(); this.contentEncoder.clear();
      if (!this.closed) this.fail("execution_storage_acknowledgement_unknown", new Error(`Execution storage Worker exited with code ${code}.`), "storage_worker_exit");
      resolve();
    }));
    worker.on("error", error => this.fail("execution_storage_acknowledgement_unknown", error, "storage_worker_error"));
    worker.on("message", (reply: ExecutionStoreReply) => {
      if(reply.kind==="context_foundation_observation") {
        try{this.contextFoundationObserver?.observe(reply.fact);}catch{ /* Observation does not change execution acknowledgement. */ }
        return;
      }
      if(reply.kind==="protocol_journal_observation"||reply.kind==="material_delivery_observation"){
        try{this.protocolObserver?.observe(reply.fact);}catch{ /* Inspection is not recovery authority. */ }
        return;
      }
      if (reply.kind === "activity_observation") {
        try {this.activityObserver?.observe(reply.fact);} catch { /* Execution acknowledgement is independent of diagnostic projection. */ }
        for(const {listener,paths} of this.activityListeners)if(!paths||paths.has(reply.fact.pathId)){try{listener();}catch{/* Durable discovery remains authoritative. */}}
        return;
      }
      if (reply.kind === "context_material_observation") {
        try {this.contextMaterialObserver?.observe(reply.observation);} catch { /* Observation cannot invalidate a durable commit. */ }
        return;
      }
      if (reply.kind === "performance") {
        const event = reply.event;
        if (event.kind === "started") {
          if (this.workerTimings.size < 32) this.workerTimings.set(event.id, {event, receivedAt: performance.now()});
          if (event.stage === "storage.worker.command" && event.context.requestId === this.flight?.id) this.flight?.endWorkerWait?.();
        } else this.workerTimings.delete(event.id);
        try {this.diagnostics?.performance?.(event);} catch { /* Observation is independent. */ }
        return;
      }
      if (reply.kind === "ready" || reply.kind === "startup_failed") return;
      if (!this.flight || reply.id !== this.flight.id) {
        this.fail("execution_storage_protocol_invalid");
        return;
      }
      const request = this.flight;
      request.endWire?.(reply.kind === "rejected" ? "failed" : "ok");
      request.endWorkerWait?.();
      try {
        if (reply.kind !== "rejected" &&
            ((request.wireKind === "stage_content") !== (reply.kind === "content_staged") ||
             (request.wireKind === "read_content") !== (reply.kind === "content_blocks"))) throw new ExecutionStoreError("execution_storage_protocol_invalid");
        if (reply.kind === "content_staged") {
          if (!request.uploaded.length) throw new ExecutionStoreError("execution_storage_protocol_invalid");
          for (const id of request.uploaded) this.stagedContent.add(id);
          request.uploaded = [];
          if (this.stagedContent.size > EXECUTION_CONTENT_LIMITS.blocks) this.stagedContent.clear();
          this.sendNext(request); return;
        }
        if (reply.kind === "content_result") {
          if (request.responseRoot) throw new ExecutionStoreError("execution_storage_protocol_invalid");
          request.responseRoot = reply.root;
          request.responsePending.add(reply.root.root);
          if (this.readNext(request)) return;
          reply = {kind: "result", id: reply.id, value: this.expandResponse(request)};
        }
        if (reply.kind === "content_blocks") {
          if (!request.responseRoot || reply.blocks.length !== request.requestedBlocks.length ||
              reply.blocks.some((block, index) => block.id !== request.requestedBlocks[index])) throw new ExecutionStoreError("execution_storage_protocol_invalid");
          request.requestedBlocks = [];
          for (const block of reply.blocks) this.acceptResponseBlock(request, block);
          if (this.readNext(request)) return;
          reply = {kind: "result", id: reply.id, value: this.expandResponse(request)};
        }
      } catch (error) { this.fail("execution_storage_acknowledgement_unknown", error, "storage_content_transfer"); return; }
      this.flight = null;
      this.bytes -= request.bytes;
      if (this.timer) clearTimeout(this.timer);
      this.timer = null;
      if (reply.kind === "rejected") {
        request.endRequest("failed");
        const error = new ExecutionStoreError(reply.code, {cause: restoreExecutionError(reply.error)});
        const dispatchWait=request.activityDispatch&&(request.wireKind==="activity_handoff"||request.wireKind==="invoke_content")&&isActivityDispatchWaitCode(reply.code);
        if(!dispatchWait)this.recordFailure("storage_worker_rejected", error, request.command ?? undefined, request);
        request.reject(error);
      }
      else {
        request.endRequest();
        if (request.sourceKind === "close") this.closed = true;
        request.resolve(reply.value);
      }
      this.dispatch();
    });
  }

  static async open(directory: string, workerUrl = new URL("./ExecutionStoreWorker.js", import.meta.url), evidenceObserver?: ExecutionEvidenceObserver,
    fileMaterialObserver?: FileMaterialObserver, diagnostics?: ExecutionDiagnosticSink, environmentCipher?: ExecutionEnvironmentCipher,
    contextMaterialObserver?: import("./ContextMaterialObservation.js").ContextMaterialObserver,
    activityObserver?: import("@agent-anything/agent-runtime/activity").ActivityHandoffObserver,
    contextFoundationObserver?:import("./ContextFoundationRecords.js").ContextFoundationObserver,
    protocolObserver?:import("@agent-anything/agent-runtime/model-access").ProtocolJournalObserver): Promise<HelarcExecutionStore> {
    const startupId=randomUUID();
    const endStartup = beginExecutionTiming(diagnostics, "storage.host.startup",{startupId});
    let worker: Worker;
    try {worker = new Worker(workerUrl, { workerData: { directory, performanceDiagnostics: Boolean(diagnostics?.performance),
      startup:{id:startupId,processId:process.pid,timeOrigin:performance.timeOrigin,monotonicMs:performance.now()} } });}
    catch (error) {endStartup("failed"); throw error;}
    const store = await new Promise<HelarcExecutionStore>((resolve, reject) => {
      const timer = setTimeout(() => failed(new ExecutionStoreError("execution_storage_start_timeout")), EXECUTION_STORE_LIMITS.acknowledgementMs);
      const cleanup = () => { clearTimeout(timer); worker.off("error", failed); worker.off("exit", prematureExit); worker.off("message", message); };
      const failed = (error: unknown) => {
        endStartup("failed");
        reportExecutionFailure(diagnostics, "storage_startup", {}, error);
        cleanup();
        void worker.terminate().then(() => reject(error), () => reject(error));
      };
      const prematureExit = () => failed(new ExecutionStoreError("execution_storage_start_failed"));
      const message = (reply: ExecutionStoreReply) => {
        if (reply.kind === "performance") {try {diagnostics?.performance?.(reply.event);} catch {} return;}
        if (reply.kind === "startup_failed") { failed(new ExecutionStoreError(reply.code, {cause: restoreExecutionError(reply.error)})); return; }
        if (reply.kind !== "ready") { failed(new ExecutionStoreError("execution_storage_protocol_invalid")); return; }
        const store = new HelarcExecutionStore(worker, reply.generation, evidenceObserver, fileMaterialObserver, diagnostics, environmentCipher, contextMaterialObserver,activityObserver,contextFoundationObserver,protocolObserver);
        endStartup();
        cleanup();
        resolve(store);
      };
      worker.once("error", failed);
      worker.once("exit", prematureExit);
      worker.on("message", message);
    });
    try {
      // Product delivery and bounded material release can be interrupted separately.
      for (const entry of await store.discoverProductWork("file_cleanup")) {
        await store.finalizeFileMaterials(entry.rootRunId);
      }
      return store;
    } catch (error) {
      await store.close().catch(() => undefined);
      throw error;
    }
  }

  recordPreparedAction(value: Parameters<ActionRecordPort["recordPreparedAction"]>[0]): Promise<ExecutionRecordReceipt> {
    return this.record({kind: "prepared_action", value});
  }

  async materialSearchScopes(runId:string):Promise<import("./ContextMaterialDatabase.js").MaterialSearchScopes> {
    const value=await this.contextMaterialRequest({kind:"search_scope",runId});
    if(!value||!("legacy" in value)||!("custody" in value))throw new ExecutionStoreError("material_search_scope_invalid");
    return value;
  }
  readonly contextMaterials: ContextMaterialAccessPort = {
    read: async (runId, input, signal, invocationId) => {
      signal.throwIfAborted();
      const value = await this.contextMaterialRequest({kind: "read", runId, input, invocationId});
      signal.throwIfAborted();
      return value as ContextMaterialPage;
    },
    search: async (runId, input, signal, invocationId, deadlineAt) => {
      const deadline=Math.min(Date.now()+CONTEXT_MATERIAL_LIMITS.searchMs,deadlineAt===undefined ? Infinity : Date.parse(deadlineAt));
      if (!Number.isFinite(deadline)) throw new ContextMaterialError("context_deadline_invalid","Search requires a valid execution deadline.");
      for (;;) {
        signal.throwIfAborted();
        const value=await this.contextMaterialRequest({kind:"search",runId,input,invocationId,finish:Date.now()>=deadline});
        signal.throwIfAborted();
        if (!value || !("kind" in value)) return value as ContextMaterialSearchPage;
        // Each scan is a separate durable Worker transaction; cancellation never kills the shared Worker.
        await new Promise<void>(resolve=>setImmediate(resolve));
      }
    },
    validate: async (runId, references) => {await this.contextMaterialRequest({kind: "validate", runId, references});},
  };
  readonly contextPreparations: import("@agent-anything/context/preparation").ContextPreparationStore = {
    open: async intent => await this.contextPreparationRequest({kind: "open", intent}) as import("@agent-anything/context/preparation").ContextPreparationHead,
    read: (id, stage) => this.contextPreparationRequest({kind: "read", id, stage}),
    write: async (id, stage, value) => {await this.contextPreparationRequest({kind: "write", id, stage, value});},
    retire: async (id, reason) => {await this.contextPreparationRequest({kind: "retire", id, reason});},
  };
  readonly observeActivityTiming=(event:import("@agent-anything/agent-runtime/activity").ActivityTimingObservation):void=>{
    try{this.activityObserver?.observeTiming?.(event);}catch{/* Optional observation cannot alter work. */}
    const common={id:event.id,stage:`activity.${event.phase}`,occurredAt:event.occurredAt,
      context:{runId:event.scope.runId,pathId:event.scope.pathId,stageId:event.scope.stageId,attemptId:event.scope.attemptId,
        workId:event.scope.workId,purposeDigest:event.scope.purposeDigest,clockDomain:event.clock.domain,monotonicMs:event.clock.monotonicMs}};
    try{if(event.kind==="started")this.diagnostics?.performance?.({...common,kind:"started"});
      else if(event.durationMs!==null)this.diagnostics?.performance?.({...common,kind:"finished",durationMs:event.durationMs,outcome:event.outcome==="returned"?"ok":"failed"});
    }catch{/* Diagnostics remain optional. */}
  };
  readonly activityHandoffs: import("@agent-anything/agent-runtime/activity").ActivityHandoffPort = {
    command: async (command,options) => {
      if(options?.returnKind&&!["admit","save_raw","claim_processing","accept","settle"].includes(command.kind))throw new TypeError("activity_command_receipt_unsupported");
      const observation=options?.observation;
      // Inspection is an explicit full-content consumer, not an automatic read after every ACK.
      const inspect=Boolean(this.activityObserver?.observeStage&&["submit","save_raw","accept","settle","stop_professional_path","record_authorization_restriction"].includes(command.kind));
      const returnKind=inspect?undefined:options?.returnKind;
      const result = await this.request({kind: "activity_handoff", command,...(returnKind?{returnKind}:{})},false,observation?{
        callerOwner:observation.owner,callerPurpose:observation.purpose,operationId:observation.operationId??null,
      }:{});
      if (!result || typeof result !== "object" || !("activityValue" in result)) throw new ExecutionStoreError("activity_handoff_reply_invalid");
      const state=result.activityValue;
      if(this.activityObserver?.observeStage && ["submit","save_raw","accept","settle","stop_professional_path","record_authorization_restriction"].includes(command.kind) && state && "request" in state) {
        try {
          const pathReply=await this.request({kind:"activity_handoff",command:{kind:"read_path",pathId:state.request.pathId}});
          if(pathReply && "activityValue" in pathReply && pathReply.activityValue && "intent" in pathReply.activityValue)
            this.activityObserver.observeStage(pathReply.activityValue as import("@agent-anything/agent-runtime/activity").ActivityPathState,state);
        } catch { /* Durable facts permit replay; observation cannot alter acceptance. */ }
      }
      return options?.returnKind&&inspect?activityCommandReceipt(command,state as import("@agent-anything/agent-runtime/activity").ActivityStageState):result.activityValue;
    },
  };
  async querySharedAcceptance(id: string): Promise<import("@agent-anything/agent-runtime/activity").SharedAcceptanceReceipt | null> {
    const result = await this.request({kind:"query_acceptance",id});
    if (!result || typeof result !== "object" || !("acceptanceValue" in result)) throw new ExecutionStoreError("acceptance_reply_invalid");
    return result.acceptanceValue;
  }
  readonly sharedAcceptance:import("@agent-anything/agent-runtime/activity").SharedAcceptancePort={
    acquireDispatch:async proposal=>{
      const result=await this.request({kind:"acquire_dispatch",proposal});
      if(!result||!("dispatchAcquisition" in result)||typeof result.dispatchAcquisition?.acquired!=="boolean"||
        result.dispatchAcquisition.receipt?.id!==proposal.id)throw new ExecutionStoreError("dispatch_acquisition_reply_invalid");
      return result.dispatchAcquisition;
    },
    accept:async proposal=>{
      const result=await this.request({kind:"accept_shared",proposal});
      if(!result || !("acceptanceValue" in result) || !result.acceptanceValue)throw new ExecutionStoreError("acceptance_reply_invalid");
      return result.acceptanceValue;
    },
    query:id=>this.querySharedAcceptance(id),
  };
  readonly protocolJournal:import("@agent-anything/agent-runtime/model-access").ProtocolExecutionJournal={command:async command=>{
    const result=await this.request({kind:"protocol_journal",command});
    if(!result||!("protocolJournalValue" in result))throw new ExecutionStoreError("execution_storage_protocol_invalid");
    return result.protocolJournalValue;
  }};
  readonly materialDeliveries:import("@agent-anything/context/custody").MaterialDeliveryJournal={query:async query=>{
    const result=await this.request({kind:"material_delivery",query});
    if(!result||!("materialDeliveryValue" in result))throw new ExecutionStoreError("execution_storage_protocol_invalid");
    return result.materialDeliveryValue;
  }};
  async materialDeliveryFacts(runId:string,after:number,limit:number){
    const result=await this.request({kind:"material_delivery_facts",runId,after,limit});
    if(!result||!("materialDeliveryFacts" in result))throw new ExecutionStoreError("execution_storage_protocol_invalid");
    return result.materialDeliveryFacts;
  }
  readonly materialCustody:import("@agent-anything/context/custody").MaterialCustodyPort={command:async command=>{
    const result=await this.request({kind:"material_custody",command});
    if(!result || !("custodyValue" in result))throw new ExecutionStoreError("custody_reply_invalid");return result.custodyValue;
  }};
  readonly representations:import("@agent-anything/context/representation").RepresentationCatalogPort={command:async command=>{
    const result=await this.request({kind:"representation",command});
    if(!result || !("representationValue" in result))throw new ExecutionStoreError("representation_reply_invalid");return result.representationValue;
  }};
  readonly contextSelections:import("@agent-anything/context/selection").ContextSelectionPort={command:async command=>{
    const result=await this.request({kind:"context_selection",command});
    if(!result || !("selectionValue" in result))throw new ExecutionStoreError("selection_reply_invalid");return result.selectionValue;
  }};
  readonly inputUsage:import("@agent-anything/model-interaction/input").InputUsageEvidencePort={latest:async query=>{
    const result=await this.request({kind:"model_input_usage",query});
    if(!result||!("inputUsageValue" in result))throw new ExecutionStoreError("input_usage_reply_invalid");return result.inputUsageValue;
  }};
  readonly contextPolicy:import("@agent-anything/agent-runtime/context-representation").ContextPreparationDecisionStore={query:async query=>{
    const result=await this.request({kind:"context_policy",query});
    if(!result||!("contextPolicyValue" in result))throw new ExecutionStoreError("context_policy_reply_invalid");return result.contextPolicyValue;
  },investments:async input=>{
    const result=await this.request({kind:"context_policy_investments",input});
    if(!result||!("contextPolicyInvestments" in result))throw new ExecutionStoreError("context_policy_reply_invalid");return result.contextPolicyInvestments;
  }};
  readonly inputSupplies:import("@agent-anything/agent-runtime/context-representation").InputSupplyResponsibilityStore={query:async query=>{
    const result=await this.request({kind:"input_supply",query});
    if(!result||!("inputSupplyValue" in result))throw new ExecutionStoreError("input_supply_reply_invalid");return result.inputSupplyValue;
  }};
  async contextFoundationFacts(runId:string,after:number,limit:number):Promise<readonly import("./ContextFoundationRecords.js").ContextFoundationFact[]> {
    const result=await this.request({kind:"context_foundation_facts",runId,after,limit});
    if(!result || !("contextFacts" in result))throw new ExecutionStoreError("context_facts_reply_invalid");return result.contextFacts;
  }
  private async contextPreparationRequest(command: import("./ContextPreparationDatabase.js").ContextPreparationCommand): Promise<unknown> {
    const result = await this.request({kind: "context_preparation", command});
    if (!result || !("preparationValue" in result)) throw new ExecutionStoreError("execution_storage_protocol_invalid");
    return result.preparationValue;
  }
  readonly contextMaterialRetention = {
    receiveReport:async(parent:string,child:string,result:{id:string;revision:string})=>{
      const v=await this.contextMaterialRequest({kind:"receive_published_report",parent,child,result});
      if(!v||!("kind" in v)||v.kind!=="report_reception")throw new ExecutionStoreError("execution_storage_protocol_invalid");
      return v.status;
    },
    prepare: async (transfer: import("./ContextMaterialDatabase.js").ContextMaterialTransfer) => {await this.contextMaterialRequest({kind:"prepare",transfer});},
    accept: async (transfer: import("./ContextMaterialDatabase.js").ContextMaterialTransfer) => {await this.contextMaterialRequest({kind:"accept",transfer});},
    release: async (consumerId: string) => {await this.contextMaterialRequest({kind:"release",consumerId});},
  };
  private async contextMaterialRequest(command: import("./ContextMaterialDatabase.js").ContextMaterialCommand) {
    try {return await this.request({kind: "context_material", command});}
    catch (error) {
      if (error instanceof ExecutionStoreError && error.code.startsWith("context_")) throw new ContextMaterialError(error.code, error.cause instanceof Error ? error.cause.message : error.code);
      throw error;
    }
  }
  recordPreEffect(value: Parameters<ActionRecordPort["recordPreEffect"]>[0]): Promise<ExecutionRecordReceipt> {
    return this.record({ kind: "preparation", value });
  }
  async reserveFileMaterial(preparation: FileMaterialPreparation): Promise<FileMaterialReservation> {
    await this.expireFileMaterials(new Date().toISOString());
    const result = await this.request({kind: "file_material", command: {kind: "reserve", preparation: snapshotFileMaterialPreparation(preparation)}}) as FileMaterialReservation;
    if (result.status === "reserved") this.observeMaterial({kind: "reserved", record: result.record, occurredAt: new Date().toISOString()});
    return result;
  }
  async appendFileMaterial(reference: ExecutionEvidenceRef<"material">, offset: number, base64: string): Promise<void> {
    await this.request({kind: "file_material", command: {kind: "append", reference, offset, base64}});
  }
  async publishFileMaterial(reference: ExecutionEvidenceRef<"material">, digest: string, at: string): Promise<FileMaterialRecord> {
    const record = await this.request({kind: "file_material", command: {kind: "publish", reference, digest, at}}) as FileMaterialRecord;
    this.observeMaterial({kind: "published", record, occurredAt: at}); return record;
  }
  async readFileMaterialRecord(reference: ExecutionEvidenceRef<"material">): Promise<FileMaterialRecord | null> {
    return await this.request({kind: "file_material", command: {kind: "read", reference}}) as FileMaterialRecord | null;
  }
  async readFileMaterialRange(reference: ExecutionEvidenceRef<"material">, offset: number, length: number): Promise<FileMaterialRead> {
    return await this.request({kind: "file_material", command: {kind: "read_range", reference, offset, length}}) as FileMaterialRead;
  }
  async abortFileMaterial(reference: ExecutionEvidenceRef<"material">, reason: string, at: string): Promise<void> {
    const record = await this.request({kind: "file_material", command: {kind: "abort", reference, reason, at}}) as FileMaterialRecord;
    this.observeMaterial({kind: "aborted", record, occurredAt: at});
  }
  async pinFileMaterial(reference: ExecutionEvidenceRef<"material">, ownerId: string): Promise<void> {
    const record = await this.request({kind: "file_material", command: {kind: "pin", reference, ownerId}}) as FileMaterialRecord;
    this.observeMaterial({kind: "pinned", record, occurredAt: new Date().toISOString()});
  }
  async releaseFileMaterial(reference: ExecutionEvidenceRef<"material">, ownerId: string, at: string): Promise<void> {
    const record = await this.request({kind: "file_material", command: {kind: "release", reference, ownerId, at}}) as FileMaterialRecord;
    this.observeMaterial({kind: "released", record, occurredAt: at});
  }
  async expireFileMaterials(at: string): Promise<number> {
    let expired = 0;
    for (let batch = 0; batch < Math.ceil(FILE_MATERIAL_POLICY.maxManifests / FILE_MATERIAL_POLICY.expiryBatchSize); batch++) {
      const records = await this.request({kind: "file_material", command: {kind: "expire", at}}) as readonly FileMaterialRecord[];
      for (const record of records) this.observeMaterial({kind: "expired", record, occurredAt: at});
      expired += records.length;
      if (records.length < FILE_MATERIAL_POLICY.expiryBatchSize) break;
    }
    return expired;
  }
  private observeMaterial(value: FileMaterialObservation): void {
    try {this.fileMaterialObserver?.observe(value);} catch { /* Independent observation never revokes durable material. */ }
  }
  async commitExecutionEvidence(record: ExecutionEvidenceRecord): Promise<void> {
    const saved = snapshotExecutionEvidence(record);
    await this.request({kind: "commit_execution_evidence", record: saved});
    this.observeEvidence({kind: "evidence_committed", record: saved});
  }
  async commitExecutionReferenceTransfer(input: ExecutionReferenceTransfer): Promise<void> {
    const transfer = snapshotExecutionReferenceTransfer(input);
    await this.request({kind: "commit_reference_transfer", transfer});
    try {this.evidenceObserver?.observe({kind: "references_transferred", transfer});} catch { /* Observation is independent. */ }
  }
  async readExecutionReferenceTransfers(runId: string): Promise<readonly ExecutionReferenceTransfer[]> {
    return await this.request({kind: "read_reference_transfers", runId}) as readonly ExecutionReferenceTransfer[];
  }
  async readRunExecutionReferences(runId: string, after: string | null, limit: number): Promise<ExecutionReferencePage> {
    return await this.request({kind: "read_run_execution_refs", runId, after, limit}) as ExecutionReferencePage;
  }
  async readExecutionEvidence(reference: ExecutionEvidenceRef): Promise<ExecutionEvidenceRecord | null> {
    return await this.request({kind: "read_execution_evidence", reference}) as ExecutionEvidenceRecord | null;
  }
  async commitCompensationAssociation(association: CompensationAssociation): Promise<void> {
    const saved = snapshotCompensationAssociation(association);
    await this.request({kind: "commit_compensation_association", association: saved});
    this.observeEvidence({kind: "compensation_intent_committed", association: saved});
  }
  async readCompensationAssociation(invocationId: string): Promise<CompensationAssociation | null> {
    return await this.request({kind: "read_compensation_association", invocationId}) as CompensationAssociation | null;
  }
  private observeEvidence(value: ExecutionEvidenceObservation): void {
    try { this.evidenceObserver?.observe(value); } catch { /* Observation does not revoke an acknowledged owner commit. */ }
  }
  acquireRun(rootRunId: string): () => void {
    if (this.failure || this.closed || this.closing) throw new ExecutionStoreError("execution_store_closed");
    if (this.activeRoots.has(rootRunId)) throw new ExecutionStoreError("execution_run_already_active");
    this.activeRoots.add(rootRunId);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.activeRoots.delete(rootRunId);
    };
  }
  retainCommandEnvironment(snapshot: CommandEnvironmentRecoverySnapshot): RetainedCommandEnvironment {
    return this.environments.retainSnapshot(snapshot);
  }
  restoreCommandEnvironment(snapshot: RetainedCommandEnvironment): CommandEnvironmentRecoverySnapshot {
    return this.environments.restoreSnapshot(snapshot);
  }
  async admitProductRun(admission: HelarcExecutionAdmission): Promise<void> {
    await this.request({kind: "admit_product_run", admission});
  }
  async resolveAdmission(rootRunId:string,intentId:string):Promise<import("./ExecutionAdmissionResolution.js").ExecutionAdmissionResolution> {
    return await this.request({kind:"resolve_admission",rootRunId,intentId}) as import("./ExecutionAdmissionResolution.js").ExecutionAdmissionResolution;
  }
  async readRunControl(runId:string):Promise<import("./RunExecutionControl.js").RunExecutionControl|null> {
    return await this.request({kind:"read_run_control",runId}) as import("./RunExecutionControl.js").RunExecutionControl|null;
  }
  async discoverOriginalReplies(scope:import("@agent-anything/host/transport").HostReplyScope,after:string|null,limit:number){
    const r=await this.request({kind:"discover_replies",scope,after,limit});
    if(!r||!("replyCandidates" in r))throw new ExecutionStoreError("reply_discovery_unconfirmed");
    return r.replyCandidates;
  }
  async reportSource(child:string,decision?:import("@agent-anything/agent-runtime/delegation").RetainedReportDecision){
    const r=await this.request({kind:"report_source",child,...(decision?{decision}:{})});
    if(!r||!("reportSource" in r))throw new ExecutionStoreError("report_source_unconfirmed");return r.reportSource;
  }
  async selectReportPublication(publication:import("@agent-anything/agent-runtime/delegation").ReportPublication){
    const r=await this.request({kind:"select_report_parts",publication});
    if(!r||!("reportSelection" in r))throw new ExecutionStoreError("report_selection_unconfirmed");return r.reportSelection;
  }
  private async issueReportPurpose(h:import("@agent-anything/agent-runtime/delegation").ReportReception){
    const r=await this.request({kind:"issue_report_purpose",h});
    if(!r||!("reportReceipt" in r)||r.reportReceipt.id!==h.id)throw new ExecutionStoreError("report_purpose_unconfirmed");
    await this.request({kind:"ack_report_purpose",h,receipt:r.reportReceipt});
  }
  async deliverOriginalReportPurpose(child:string){
    const original=await this.readRunCommit(child+":commit:0"),h=original?.admission?.reportReception;
    if(!h||h.child!==child)throw new ExecutionStoreError("original_report_reception_unavailable");
    await this.issueReportPurpose(h);
  }
  private async notifyReportPurpose(h:import("@agent-anything/agent-runtime/delegation").ReportReception){
    const finish=beginExecutionTiming(this.diagnostics,"storage.report_purpose.issue",{runId:h.parent,operationId:h.id});
    try{await this.issueReportPurpose(h);finish();}
    catch{finish("failed");} // H stays pending; the consumer still requires its own confirmed receipt.
  }
  async deliverPendingReportPurposes(root:string){
    let after:string|null=null;
    for(;;){
      const r=await this.request({kind:"pending_report_purposes",root,after});
      if(!r||!("pendingReportPurposes" in r))throw new ExecutionStoreError("report_purpose_unconfirmed");
      if(!r.pendingReportPurposes.length)return;
      for(const h of r.pendingReportPurposes){await this.notifyReportPurpose(h);after=h.id;}
    }
  }
  async permitsOriginalReply(scope:import("@agent-anything/host/transport").HostReplyScope,
    target:import("@agent-anything/host/transport").HostOriginalInteraction):Promise<boolean> {
    const value=await this.request({kind:"check_reply_scope",scope,target});
    if(!value || !("replyScopePermitted" in value) || typeof value.replyScopePermitted!=="boolean")
      throw new ExecutionStoreError("execution_store_reply_invalid");
    return value.replyScopePermitted;
  }
  async readOriginalReply(scope:import("@agent-anything/host/transport").HostReplyScope,
    target:import("@agent-anything/host/transport").HostOriginalSubmission):Promise<import("@agent-anything/host/transport").HostOriginalReplyReceipt|null> {
    return await this.request({kind:"read_original_reply",scope,target}) as import("@agent-anything/host/transport").HostOriginalReplyReceipt|null;
  }
  async readTreeControl(rootRunId:string):Promise<readonly import("./RunExecutionControl.js").RunExecutionControl[]> {
    return await this.request({kind:"read_tree_control",rootRunId}) as readonly import("./RunExecutionControl.js").RunExecutionControl[];
  }
  async closeAdmission(rootRunId:string,intentId:string):Promise<import("./ExecutionAdmissionResolution.js").ExecutionAdmissionResolution> {
    return await this.request({kind:"close_admission",rootRunId,intentId}) as import("./ExecutionAdmissionResolution.js").ExecutionAdmissionResolution;
  }
  async readProductRun(rootRunId: string): Promise<HelarcExecutionAdmission | null> {
    return await this.request({kind: "read_product_run", rootRunId}) as HelarcExecutionAdmission | null;
  }
  async listProductRuns(rootRunId?:string): Promise<readonly HelarcExecutionDiscovery[]> {
    return await this.request({kind: "list_product_runs",...(rootRunId===undefined?{}:{rootRunId})}) as readonly HelarcExecutionDiscovery[];
  }
  async discoverProductWork(delivery:"file_cleanup"|"undelivered") {
    return await this.request({kind:"discover_product_work",delivery}) as readonly import("./HelarcExecutionAdmission.js").ProductWorkSummary[];
  }
  async listRetentionPins(): Promise<readonly import("./ExecutionStoreProtocol.js").ExecutionRetentionPin[]> {
    return await this.request({kind: "list_retention_pins"}) as readonly import("./ExecutionStoreProtocol.js").ExecutionRetentionPin[];
  }
  async commitProductDelivery(rootRunId: string): Promise<void> {
    await this.request({kind: "commit_product_delivery", rootRunId});
    await this.finalizeFileMaterials(rootRunId);
  }
  async finalizeFileMaterials(rootRunId: string): Promise<void> {
    const at = new Date().toISOString();
    let after: string | null = null;
    do {
      const page = await this.request({kind: "finalize_file_materials", rootRunId, after, at}) as import("./ExecutionStoreProtocol.js").FileMaterialFinalizationPage;
      for (const record of page.records) this.observeMaterial({kind: record.state === "aborted" ? "aborted" : "released", record, occurredAt: at});
      after = page.next;
    } while (after !== null);
  }
  async commitProcess(checkpoint: ProcessCheckpoint): Promise<void> {
    await this.request({kind: "commit_process", checkpoint: {...checkpoint,
      input: {...checkpoint.input, environment: this.environments.protect(checkpoint.input.environment)}}});
  }
  async commitShellSession(commit: ShellSessionCommit): Promise<void> {
    await this.request({kind: "commit_shell_session", commit});
  }
  async readShellSession(runId: string): Promise<ShellSessionCommit | null> {
    return await this.request({kind: "read_shell_session", runId}) as ShellSessionCommit | null;
  }
  async readProcesses(runId: string): Promise<readonly ProcessCheckpoint[]> {
    const records = await this.request({kind: "read_processes", runId}) as readonly StoredProcessCheckpoint[];
    return records.map(record => ({...record, input: {...record.input, environment: this.environments.restore(record.input.environment)}}));
  }
  async readHookInvocation(id: string): Promise<AgentHookInvocationCheckpoint | null> {
    return await this.request({kind: "read_hook", id}) as AgentHookInvocationCheckpoint | null;
  }
  async commitHookInvocation(checkpoint: AgentHookInvocationCheckpoint): Promise<void> {
    await this.request({kind: "commit_hook", checkpoint});
  }
  async listUnsettledHooks(): Promise<readonly AgentHookInvocationCheckpoint[]> {
    return await this.request({kind: "list_unsettled_hooks"}) as readonly AgentHookInvocationCheckpoint[];
  }
  recordDispatchIntent(value: Parameters<ActionRecordPort["recordDispatchIntent"]>[0]): Promise<ExecutionRecordReceipt> {
    return this.record({ kind: "dispatch_intent", value });
  }
  recordAttemptResult(value: Parameters<ActionRecordPort["recordAttemptResult"]>[0]): Promise<ExecutionRecordReceipt> {
    return this.record({ kind: "attempt_result", value });
  }
  recordPostEffect(value: Parameters<ActionRecordPort["recordPostEffect"]>[0]): Promise<ExecutionRecordReceipt> {
    return this.record({ kind: "settlement", value });
  }
  recordRetry(value: Parameters<ActionRecordPort["recordRetry"]>[0]): Promise<ExecutionRecordReceipt> {
    return this.record({kind: "retry", value});
  }
  async readAction(input: Parameters<ActionRecoveryRecordPort["readAction"]>[0]): Promise<ActionRecoveryRecords> {
    return await this.request({ kind: "read_action", runId: input.runId, actionId: input.action.id }) as ActionRecoveryRecords;
  }
  async readReceipt(recordId: string): Promise<ExecutionRecordReceipt | null> {
    return await this.request({ kind: "read_receipt", recordId }) as ExecutionRecordReceipt | null;
  }

  async commitRun(value: RunCommit): Promise<RunCommitReceipt> {
    return await this.request({kind: "commit_owner", commit: {kind: "run", value}}) as RunCommitReceipt;
  }
  async commitRunTree(commit: RunTreeCommit): Promise<RunTreeCommitReceipt> {
    const receipt=await this.request({kind:"commit_run_tree",commit}) as RunTreeCommitReceipt;
    for(const run of commit.runs)if(run.admission?.reportReception)void this.notifyReportPurpose(run.admission.reportReception);
    return receipt;
  }
  async readRunTreeCommit(recordId: string): Promise<RunTreeCommit | null> {
    return await this.request({kind: "read_run_tree_commit", recordId}) as RunTreeCommit | null;
  }
  async readLatestRunTree(rootRunId: string): Promise<RunTreeCommit | null> {
    return await this.request({kind: "read_run_tree_latest", rootRunId}) as RunTreeCommit | null;
  }
  async readRunTree(rootRunId: string): Promise<RunTreeRecoveryRecords | null> {
    return await this.request({kind: "read_run_tree", rootRunId}) as RunTreeRecoveryRecords | null;
  }
  async readRunTreeMembers(rootRunId: string, cursor: import("./RunTreeMembership.js").RunTreeMembershipCursor | null = null,
    limit = 128): Promise<import("./RunTreeMembership.js").RunTreeMembershipPage> {
    return await this.request({kind: "read_run_tree_members", rootRunId, cursor, limit}) as import("./RunTreeMembership.js").RunTreeMembershipPage;
  }
  async prepareConversationHandoff(sourceRunId: string, sessionId: string): Promise<import("../run/HelarcConversationHandoff.js").HelarcConversationHandoff> {
    return await this.request({kind: "prepare_conversation_handoff", sourceRunId, sessionId}) as import("../run/HelarcConversationHandoff.js").HelarcConversationHandoff;
  }
  async readRunCommit(recordId: string): Promise<RunCommit | null> {
    const result = await this.request({kind: "read_owner_commit", recordId}) as ExecutionOwnerCommit | null;
    if (result && result.kind !== "run") throw new ExecutionStoreError("execution_commit_owner_mismatch");
    return result?.value ?? null;
  }
  async readLatestRun(runId: string): Promise<RunCommit | null> {
    const result = await this.request({kind: "read_owner_latest", owner: "run", ownerId: runId}) as Extract<ExecutionOwnerCommit, {kind: "run"}> | null;
    return result?.value ?? null;
  }
  async commitComposite(value: CompositeCommit): Promise<RunCommitReceipt> {
    return await this.request({kind: "commit_owner", commit: {kind: "composite", value}}) as RunCommitReceipt;
  }
  async readCompositeCommit(recordId: string): Promise<CompositeCommit | null> {
    const result = await this.request({kind: "read_owner_commit", recordId}) as ExecutionOwnerCommit | null;
    if (result && result.kind !== "composite") throw new ExecutionStoreError("execution_commit_owner_mismatch");
    return result?.value ?? null;
  }
  async readLatestComposite(compositeId: string): Promise<CompositeCommit | null> {
    const result = await this.request({kind: "read_owner_latest", owner: "composite", ownerId: compositeId}) as ExecutionOwnerCommit | null;
    if (result && result.kind !== "composite") throw new ExecutionStoreError("execution_commit_owner_mismatch");
    return result?.value ?? null;
  }

  close(): Promise<void> {
    if (this.closing) return this.closing;
    // Close joins the same queue, after all already accepted records.
    const end = beginExecutionTiming(this.diagnostics, "storage.host.close", {generation: this.generation});
    this.closing = this.request({ kind: "close" }, true).then(async () => {
      await this.exited;
      end();
    }, async error => {
      await this.worker.terminate();
      await this.exited;
      end("failed");
      throw error;
    });
    for(const {listener} of this.activityListeners){try{listener();}catch{}}
    return this.closing;
  }

  private async record(record: ActionOwnerRecord): Promise<ExecutionRecordReceipt> {
    return await this.request({ kind: "record_action", record }) as ExecutionRecordReceipt;
  }
  get workTiming(){return this.diagnostics?.workTiming;}
  private request(command: ExecutionStoreCommand, closing = false, observation:ExecutionDiagnosticContext={}): Promise<ExecutionStoreValue> {
    if (this.failure || this.closed || this.closing) return Promise.reject(new ExecutionStoreError(this.failure ?? "execution_store_closed", {cause: this.failureCause}));
    let packed: ReturnType<ExecutionContentEncoder["pack"]>;
    const id = ++this.nextId;
    const context = {callerOwner:"unknown",callerPurpose:"unknown",...observation,...commandContext(command),workInvocation:diagnosticInvocation()??null,storageInstanceId:this.hostSession,
      generation: this.generation, requestId: id, workerThreadId: this.worker.threadId,queuedBehindRequestId:this.queue.at(-1)?.id??this.flight?.id??null};
    const endRequest = beginExecutionTiming(this.diagnostics, "storage.host.request", context);
    const endEncoding = beginExecutionTiming(this.diagnostics, "storage.host.encode", context);
    try { packed = this.contentEncoder.pack(command); endEncoding("ok", this.contentEncoder.statistics.take()); }
    catch (error) { endEncoding("failed", this.contentEncoder.statistics.take()); endRequest("failed"); this.recordFailure("storage_request_encoding", error, command); throw error; }
    // Logical accounting conservatively admits small wire messages. Large requests
    // already have an owned content representation; do not clone their full history.
    const large = packed.bytes > EXECUTION_CONTENT_LIMITS.blockBytes / 2;
    const bytes = packed.bytes + (large ? packed.blocks.reduce((sum, block) => sum + Buffer.byteLength(block.text), 0) : 0);
    const reject = (code: string) => {
      const error = new ExecutionStoreError(code);
      endRequest("failed");
      this.recordFailure("storage_request_admission", error, command, null, bytes);
      return Promise.reject(error);
    };
    if (!closing && (this.queue.length + Number(this.flight !== null) >= EXECUTION_STORE_LIMITS.pendingRequests || this.bytes + bytes > EXECUTION_STORE_LIMITS.pendingBytes)) {
      return reject("execution_storage_capacity_exceeded");
    }
    let wireCommand: ExecutionStoreCommand | null;
    try {wireCommand = large ? null : measureExecutionSync(this.diagnostics, "storage.host.clone_wire", context,
      () => JSON.parse(JSON.stringify(command)) as ExecutionStoreCommand);}
    catch (error) {endRequest("failed"); throw error;}
    return new Promise((resolve, reject) => {
      this.bytes += bytes;
      this.queue.push({ id, bytes, command: wireCommand,
        sourceKind: command.kind, activityDispatch:command.kind==="activity_handoff"&&command.command.kind==="dispatch", context,
        content: large ? {format: 1, root: packed.root} : null, upload: large ? packed.blocks : [],
        uploadOffset: 0, uploaded: [], responseRoot: null, responseBlocks: new Map(), responsePending: new Set(), requestedBlocks: [], responseBytes: 0, wireKind: null,
        dispatchedAt: null, endRequest, endQueue: beginExecutionTiming(this.diagnostics, "storage.host.queue", {...context, pendingRequests: this.queue.length, pendingBytes: this.bytes}),
        endWire: null, endWorkerWait: null, wireSequence: 0, resolve, reject });
      this.dispatch();
    });
  }
  private dispatch(): void {
    if (this.flight || this.failure || this.closed) return;
    const request = this.queue.shift();
    if (!request) return;
    this.flight = request;
    request.endQueue();
    request.dispatchedAt = performance.now();
    this.sendNext(request);
  }
  private sendNext(request: PendingRequest): void {
    const batch: ExecutionContentBlock[] = [];
    let bytes = 0;
    while (request.uploadOffset < request.upload.length) {
      const block = request.upload[request.uploadOffset]!;
      if (this.stagedContent.has(block.id)) { request.uploadOffset++; continue; }
      const size = Buffer.byteLength(JSON.stringify(block));
      if (bytes + size > EXECUTION_CONTENT_LIMITS.transferBytes) break;
      batch.push(block); bytes += size; request.uploadOffset++;
    }
    if (batch.length) {
      request.uploaded = batch.map(block => block.id);
      this.sendWire(request, {kind: "stage_content", blocks: batch});
    } else this.sendWire(request, request.content ? {kind: "invoke_content", root: request.content} : request.command!);
  }
  private acceptResponseBlock(request: PendingRequest, block: ExecutionContentBlock): void {
    request.responseBytes += Buffer.byteLength(block.text);
    if (request.responseBytes > EXECUTION_CONTENT_LIMITS.hydratedBytes || request.responseBlocks.size >= EXECUTION_CONTENT_LIMITS.blocks) throw new ExecutionStoreError("execution_content_capacity_exceeded");
    const refs = executionContentReferences(block, this.contentCache);
    request.responseBlocks.set(block.id, block);
    request.responsePending.delete(block.id);
    for (const id of refs) if (!request.responseBlocks.has(id)) request.responsePending.add(id);
  }
  private expandResponse(request: PendingRequest): ExecutionStoreValue {
    return measureExecutionSync(this.diagnostics, "storage.host.expand_response", request.context,
      () => unpackExecutionContent(request.responseRoot!, id => request.responseBlocks.get(id)!, this.contentCache, true)) as ExecutionStoreValue;
  }
  private readNext(request: PendingRequest): boolean {
    // The current command has already been checked by the Worker. Reuse only
    // verified bytes in this fresh response's content-addressed closure.
    for (const id of request.responsePending) {
      const block = this.contentCache.verifiedBlock(id);
      if (block) this.acceptResponseBlock(request, block);
    }
    if (!request.responsePending.size) return false;
    request.requestedBlocks = [...request.responsePending].slice(0, 16);
    this.sendWire(request, {kind: "read_content", ids: request.requestedBlocks});
    return true;
  }
  private sendWire(request: PendingRequest, command: ExecutionStoreWireCommand): void {
    request.wireKind = command.kind;
    const context = {...request.context, wireKind: command.kind, wireSequence: ++request.wireSequence, requestBytes: request.bytes, contentBlocks: request.upload.length};
    request.endWire = beginExecutionTiming(this.diagnostics, "storage.host.round_trip", context);
    request.endWorkerWait = beginExecutionTiming(this.diagnostics, "storage.host.worker_start_wait", context);
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => this.fail("execution_storage_acknowledgement_unknown", undefined, "storage_acknowledgement_timeout"), EXECUTION_STORE_LIMITS.acknowledgementMs);
    const diagnosticContext=this.diagnostics?.performance?safeExecutionPerformanceEvent({id:"wire",stage:"wire",kind:"started",occurredAt:"",context}).context:undefined;
    try { this.worker.postMessage({ id: request.id, generation: this.generation, command, diagnosticContext }); }
    catch (error) { this.fail("execution_storage_acknowledgement_unknown", error, "storage_dispatch"); }
  }
  private fail(code: string, cause?: unknown, stage = "storage_protocol"): void {
    if (this.failure) return;
    this.failure = code;
    const error = new ExecutionStoreError(code, cause === undefined ? undefined : {cause});
    this.failureCause = error;
    for(const {listener} of this.activityListeners){try{listener();}catch{}}
    this.recordFailure(stage, error, this.flight?.command ?? undefined, this.flight);
    for (const {event, receivedAt} of this.workerTimings.values()) {
      try {this.diagnostics?.performance?.({...event, kind: "finished", durationMs: performance.now() - receivedAt,
        context: {...event.context,...executionPerformanceClock(), timingBasis: "host_elapsed_since_worker_start_received",originalClockDomain:event.context.clockDomain??null},
        occurredAt: new Date().toISOString(), outcome: "unknown"});} catch { /* Observation is independent. */ }
    }
    this.workerTimings.clear();
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.flight?.endWire?.("unknown"); this.flight?.endWorkerWait?.("unknown"); this.flight?.endRequest("unknown");
    this.flight?.reject(error);
    this.flight = null;
    for (const pending of this.queue.splice(0)) {
      pending.endQueue("failed"); pending.endRequest("failed");
      pending.reject(new ExecutionStoreError("execution_storage_not_dispatched", {cause: error}));
    }
    this.bytes = 0;
    void this.worker.terminate();
  }

  private recordFailure(stage: string, error: unknown, command?: ExecutionStoreCommand, request: PendingRequest | null = null, bytes?: number): void {
    try {
      reportExecutionFailure(this.diagnostics, stage, {
        ...(request?.context ?? commandContext(command)), generation: this.generation, requestId: request?.id ?? null,
        requestBytes: request?.bytes ?? bytes ?? null, pendingRequests: this.queue.length,
        pendingBytes: this.bytes, acknowledgementMs: EXECUTION_STORE_LIMITS.acknowledgementMs,
        elapsedMs: request?.dispatchedAt == null ? null : Math.round(performance.now() - request.dispatchedAt),
        contentRoot: request?.content?.root ?? null, contentBlocks: request?.upload.length ?? null,
        uploadedBlocks: request?.uploadOffset ?? null, responseContentRoot: request?.responseRoot?.root ?? null,
        receivedContentBlocks: request?.responseBlocks.size ?? null,
        transferOperation: request?.wireKind ?? null,
      }, error);
    } catch { /* A malformed request must retain its original failure. */ }
  }
}

function commandContext(command?: ExecutionStoreCommand): ExecutionDiagnosticContext {
  if (!command) return {};
  const base = {command: command.kind};
  if(command.kind==="accept_shared"||command.kind==="acquire_dispatch")return {...base,runId:command.proposal.scope,recordId:command.proposal.id,
    callerOwner:command.proposal.actor,callerPurpose:"shared-acceptance",operationId:command.proposal.id};
  if(command.kind==="activity_handoff")return {...base,...activityCommandObservation(command.command),returnKind:command.returnKind??"content"};
  const run = command.kind === "commit_run_tree" ? command.commit.runs[0]
    : command.kind === "commit_owner" && command.commit.kind === "run" ? command.commit.value : null;
  if (run) return {...base, runId: run.state.run.id, commitId: run.id, revision: run.state.revision,
    expectedRevision: run.expectedRevision, controllerTurnId: run.control.controllerInvocation?.turn.id ?? null,
    controllerStatus: run.control.controllerInvocation?.status ?? null,
    treeCommitId: command.kind === "commit_run_tree" ? command.commit.id : null};
  if (command.kind === "commit_run_tree") return {...base, treeCommitId: command.commit.id, runId: command.commit.checkpoint.input.rootRunId};
  if ("runId" in command) return {...base, runId: command.runId};
  if ("rootRunId" in command && command.rootRunId!==undefined) return {...base, runId: command.rootRunId};
  if ("recordId" in command) return {...base, recordId: command.recordId};
  if (command.kind === "file_material") return {...base, materialOperation: command.command.kind};
  return base;
}
import {activityCommandObservation} from "./ActivityCommandObservation.js";
