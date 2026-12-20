import { HelarcProtocolRecoveryController } from "../controller/HelarcProtocolRecoveryController.js";
import { createHelarcTaskModelBinding, type HelarcTaskExecutionFactory, type HelarcNativeTaskExecutionFactory } from "./HelarcTaskModelBinding.js";
import {snapshotModelProtocolConfiguration,snapshotModelAgentCompositionBinding,assertChildModelComposition,type ModelProtocolConfigurationBinding} from "@agent-anything/model-interaction/protocol";
import {modelInputValueDigest as digest} from "@agent-anything/model-interaction/input";
import type { TaskDecisionActivity } from "@agent-anything/agent-runtime/decision";
import type { RunResult } from "@agent-anything/agent-runtime/run";
import type { RunTranscriptRecord } from "@agent-anything/agent-runtime/transcript";
import type { RunLineage } from "@agent-anything/agent-core/run-tree";
import { appendHelarcRunPresentation, appendHelarcPresentationGap, associateHelarcOperationPresentation, labelHelarcRunPresentation, receiveHelarcRunInputPresentation } from "../run/presentation/HelarcRunPresentation.js";
import type { RunInput } from "@agent-anything/agent-core/input";
import { HelarcResponsePreviewStore, type HelarcResponsePreview, type HelarcResponsePreviews } from "../run/presentation/HelarcResponsePreviews.js";
import type { RunnerDelegationComposition } from "@agent-anything/agent-runtime/execution-coordinator";
import {
  createDefaultHelarcInstructionSettings,
  snapshotHelarcInstructionSettings,
  type HelarcInstructionSettings,
} from "../instructions/index.js";
import {
  AgentHookExtensions,
  type AgentHookExecutionStore,
  type AgentHookRecordPort,
} from "@agent-anything/agent-hooks/execution";
import type { RuntimeEvent } from "@agent-anything/observability/events";
import { ExecutionFlowPath, type ExecutionFlowContext } from "@agent-anything/observability/execution-flow";
import { HELARC_RESULT_EXECUTION_FLOW } from "./HelarcResultExecutionFlow.js";
import type { AgentDefinition } from "@agent-anything/agent-core/agent";
import type { AgentTask } from "@agent-anything/agent-core/task";
import type { WorkspaceSelection } from "@agent-anything/workspace/selection";
import type { CodeSourcePort } from "@agent-anything/helarc-code-agent/source";
import type {
  SandboxEnforcement,
} from "@agent-anything/action-execution/sandbox";
import type { HelarcAgentOutput } from "../controller/HelarcController.js";
import {
  createHelarcBaselineControllerProtocolComposition,
  type HelarcControllerProtocolComposition,
} from "../controller/HelarcControllerProtocolComposition.js";
import {
  createHelarcAgent,
  createHelarcDelegatedWorkerAgent,
} from "../agent/HelarcAgent.js";
import type { HelarcMainInstructionTarget } from "../instructions/index.js";
import { createHelarcDescendantAgentContribution } from "../agent/HelarcDescendantAgent.js";
import type { HelarcMaterialHandoff } from "../tools/HelarcMaterialHandoff.js";
import {
  HelarcTracingController,
  projectHelarcControllerTraceForEvent,
  type HelarcControllerTraceProjection,
} from "../observability/index.js";
import type { HelarcTaskInput } from "../task/HelarcTaskInput.js";
import type { HelarcProviderProfile } from "../configuration/index.js";
import { assertHelarcProviderCompatibility } from "./HelarcProviderCompatibility.js";
import type { Provider } from "@agent-anything/model-interaction";
import {
  createInteractionProtocolRegistrySnapshot,
  type InteractionProtocolRegistrySnapshot,
} from "@agent-anything/interaction/coordination";
import { createHelarcClarificationContribution } from "../interaction/index.js";
import {
  createHelarcActionComposition,
  type HelarcCommandActionContribution,
  type HelarcFileActionContribution,
} from "./HelarcActionComposition.js";
import {
  projectHelarcProductResult,
  mapRuntimeEventToHelarcActivity,
  type HelarcActivityItem,
  type HelarcProductResult,
} from "./HelarcProductResult.js";
import {
  createHelarcProductRunProjection,
  reduceHelarcProductRunProjection,
  type HelarcProductRunProjection,
  type HelarcProductRunProjectionListener,
  type HelarcProductRunProjectionUpdate,
} from "../run/HelarcRunProjection.js";
import {
  createHelarcTaskFulfillmentHookComposition,
  type HelarcTaskFulfillmentHook,
} from "../task-fulfillment/index.js";

type HelarcProductProjectionUpdatePayload =
  HelarcProductRunProjectionUpdate extends infer TUpdate
    ? TUpdate extends HelarcProductRunProjectionUpdate
      ? Omit<TUpdate, "runId" | "sequence">
      : never
    : never;

export interface CreateHelarcProductCompositionInput {
  readonly resourceContributions?:import("@agent-anything/agent-runtime/execution-coordinator").RunResourceContributionSource;
  readonly taskExecution: HelarcTaskExecutionFactory;
  readonly stopExecution?: import("../task-fulfillment/index.js").HelarcStopExecution;
  readonly contextMaterials?: import("@agent-anything/context/material").ContextMaterialAccessPort;
  readonly materialHandoff?: HelarcMaterialHandoff;
  readonly reportHandoff?: import("../tools/HelarcReportHandoff.js").HelarcReportHandoff;
  readonly nativeNarratives?:import("../controller/native/HelarcNativeNarrative.js").HelarcNativeNarrativeReader;
  readonly nativePresentation?:import("../run/presentation/HelarcNativePresentation.js").HelarcNativePresentationReader;
  readonly executionEvidenceAccess?: import("@agent-anything/operation-catalog/evidence").ExecutionEvidenceAccessPort;
  readonly executionHandoff?: import("../tools/HelarcExecutionHandoff.js").HelarcExecutionHandoff;
  readonly executionMaterials?: import("../tools/HelarcExecutionDetails.js").HelarcExecutionMaterialReader;
  readonly executionCollections?: import("../tools/HelarcExecutionDetails.js").HelarcExecutionCollectionReader;
  readonly executionEvidence?: import("@agent-anything/operation-catalog/evidence").ExecutionEvidenceRecordPort;
  readonly hookInvocationRecords?: AgentHookRecordPort;
  readonly responseDelivery?: "buffered" | "streaming";
  readonly executionFlow?: ExecutionFlowContext;
  readonly runId: string;
  readonly task: AgentTask<HelarcTaskInput>;
  readonly workspace: WorkspaceSelection;
  readonly provider: Provider;
  readonly providerProfile: HelarcProviderProfile;
  readonly instructionTarget: HelarcMainInstructionTarget;
  readonly instructionSettings?: HelarcInstructionSettings;
  readonly codeSource: CodeSourcePort;
  readonly fileActions: HelarcFileActionContribution;
  readonly directActions?:(admittedAt:string)=>readonly import("./HelarcActionComposition.js").HelarcDirectActionContribution[];
  readonly commandActions: HelarcCommandActionContribution;
  readonly now?: () => string;
}

export interface HelarcProductComposition {
  readonly resourceContributions?:import("@agent-anything/agent-runtime/execution-coordinator").RunResourceContributionSource;
  readonly agent: AgentDefinition<HelarcAgentOutput>;
  readonly delegatedAgent: AgentDefinition<HelarcAgentOutput>;
  readonly taskDecisions: TaskDecisionActivity<HelarcAgentOutput>;
  readonly extensions: import("@agent-anything/agent-runtime/execution-coordinator").AgentExecutionExtensions<HelarcAgentOutput>;
  readonly preparations: import("@agent-anything/agent-runtime/context-representation").ContextPreparationLifecycle;
  readonly controllerProtocol: HelarcControllerProtocolComposition;
  readonly actions: Awaited<ReturnType<typeof createHelarcActionComposition>>;
  readonly interactions: InteractionProtocolRegistrySnapshot;
  readonly delegation: RunnerDelegationComposition;
  readonly agentHooks: AgentHookExecutionStore;
  readonly hookRegistrations: readonly import("@agent-anything/agent-hooks/composition").AgentHookRegistration[];
  readonly taskFulfillment: HelarcTaskFulfillmentHook;
  readonly runMetadata: Readonly<Record<string, unknown>>;
  getProductProjection(): HelarcProductRunProjection;
  getResponsePreviews(): HelarcResponsePreviews;
  subscribeResponsePreviews(listener: (value: HelarcResponsePreviews, attempt: HelarcResponsePreview) => void): () => void;
  recordTranscript(record: RunTranscriptRecord): void;
  flushPresentation():Promise<void>;
  recordRunLineage(runId: string, lineage: RunLineage): void;
  recordRunInput(runId: string, input: RunInput, receivedAt: string): void;
  recordCommandProgress(command:Omit<import("../run/HelarcRunProjection.js").HelarcCommandProgress, "origin">):void;
  subscribeProductProjection(listener: HelarcProductRunProjectionListener): () => void;
  recordRuntimeEvent(event: RuntimeEvent): {
    readonly event: RuntimeEvent;
    readonly activity: HelarcActivityItem;
  };
  projectResult(
    runResult: RunResult<HelarcAgentOutput>,
    selectedEnforcement: SandboxEnforcement,
  ): HelarcProductResult;
}

export type CreateHelarcNativeProductCompositionInput = Omit<CreateHelarcProductCompositionInput,
  "provider"|"providerProfile"|"taskExecution"|"stopExecution"|"nativeNarratives"> & {
  readonly nativeModel: ModelProtocolConfigurationBinding;
  readonly taskExecution: HelarcNativeTaskExecutionFactory;
  readonly stopEvaluation: import("../task-fulfillment/index.js").HelarcStopEvaluation;
  readonly nativeNarratives: import("../controller/native/HelarcNativeNarrative.js").HelarcNativeNarrativeReader;
  readonly nativePresentation: import("../run/presentation/HelarcNativePresentation.js").HelarcNativePresentationReader;
};

export function createHelarcNativeProductComposition(input: CreateHelarcNativeProductCompositionInput): Promise<HelarcProductComposition> {
  return composeProduct(input);
}

export async function createHelarcProductComposition(
  input: CreateHelarcProductCompositionInput,
): Promise<HelarcProductComposition> {
  return composeProduct(input);
}

async function composeProduct(input: CreateHelarcProductCompositionInput | CreateHelarcNativeProductCompositionInput): Promise<HelarcProductComposition> {
  if(typeof input.taskExecution!=="function")throw new TypeError("helarc_task_execution_required");
  const instructionSettings = input.instructionSettings === undefined
    ? undefined : snapshotHelarcInstructionSettings(input.instructionSettings);
  const now = input.now ?? (() => new Date().toISOString());
  const admittedAt = now();
  const nativeModel = "nativeModel" in input ? snapshotModelProtocolConfiguration(input.nativeModel) : null;
  const providerId = "nativeModel" in input ? nativeModel!.protocol.providerId : input.provider.descriptor.id;
  const modelId = "nativeModel" in input ? nativeModel!.model : input.provider.modelContext.target.model;
  if (!("nativeModel" in input) && providerId !== input.provider.modelContext.target.providerId) {
    throw new TypeError("Helarc Provider descriptor and Model Input Accounting identities differ.");
  }
  const agent = createHelarcAgent({
    instructionSettings,
    target: input.instructionTarget,
    providerId,
    modelId,
  });
  const delegatedAgent = createHelarcDelegatedWorkerAgent({ providerId, modelId, instructionSettings });
  const clarification = createHelarcClarificationContribution(admittedAt);
  const descendant = createHelarcDescendantAgentContribution(delegatedAgent, admittedAt, input.executionHandoff, input.contextMaterials, input.materialHandoff,input.reportHandoff,input.nativeNarratives);
  const taskFulfillment = createHelarcTaskFulfillmentHookComposition(
    "nativeModel" in input ? input.stopEvaluation : input.provider,
    (instructionSettings ?? createDefaultHelarcInstructionSettings()).stop,
    "nativeModel" in input ? undefined : input.stopExecution,
  );
  const executionCallables = new Map<string, Pick<import("../controller/HelarcModelCallableCatalog.js").HelarcModelCallableCatalog,"bindings">>();
  const directActions=input.directActions?.(admittedAt)??[];
  const actions = createHelarcActionComposition({
    contextMaterials: input.contextMaterials,
    executionEvidence: input.executionEvidence,
    executionEvidenceAccess: input.executionEvidenceAccess,
    executionMaterials: input.executionMaterials,
    executionCollections: input.executionCollections,
    executionCallable(runId, binding) {
      const matches = executionCallables.get(runId)?.bindings.filter(entry => entry.kind === "tool" && entry.binding.kind === "operation" &&
        entry.binding.revision === binding.revision && entry.binding.operation.revision === binding.operation.revision &&
        entry.binding.operation.operation.namespace === binding.operation.operation.namespace &&
        entry.binding.operation.operation.name === binding.operation.operation.name) ?? [];
      return matches.length === 1 ? matches[0]!.callableName : null;
    },
    admittedAt,
    file: input.fileActions,
    direct: directActions,
    command: input.commandActions,
    semanticTools: Object.freeze([clarification.tool, ...descendant.tools]),
  });
  const controllerProtocol = createHelarcBaselineControllerProtocolComposition({
    instructionSettings,
    providerId,
    modelId,
    toolSelectionRevision: actions.toolSelection.revision,
    tools: actions.toolSelection.tools.map(({ registration }) => registration),
    shellRuntime: input.commandActions.shellRuntime,
    additionalToolGuidance:directActions.map(d=>d.guidance),
  });
  const rootToolGuidanceBinding = controllerProtocol.bindRun(input.runId);
  if (!("nativeModel" in input)) assertHelarcProviderCompatibility(input.provider, input.providerProfile);
  const interactions = createInteractionProtocolRegistrySnapshot(
    "helarc.interactions.v3",
    [clarification.protocol],
  );
  const controllerTraceByOperationId = new Map<
    string,
    HelarcControllerTraceProjection
  >();
  let productProjection = createHelarcProductRunProjection(
    input.runId,
  );
  let productSequence = 0;
  let activitySequence = 0;
  let activityRootRunId: string | null = null;
  const productListeners = new Set<HelarcProductRunProjectionListener>();
  const publishProductUpdate = (
    update: HelarcProductProjectionUpdatePayload,
  ): void => {
    productSequence += 1;
    const reduction = reduceHelarcProductRunProjection(productProjection, {
      ...update,
      runId: input.runId,
      sequence: productSequence,
    } as Parameters<typeof reduceHelarcProductRunProjection>[1]);
    if (reduction.status === "rejected") {
      throw new Error(`Helarc product projection update was rejected: ${reduction.code}.`);
    }
    productProjection = reduction.projection;
    for (const listener of [...productListeners]) {
      try {
        listener(productProjection);
      } catch {
        // Product projection delivery is non-authoritative.
      }
    }
  };
  let presentationPending:Promise<void>=Promise.resolve();
  let presentationQueued=0;
  let presentationDropped:{record:RunTranscriptRecord;count:number}|null=null;
  const projectTranscript=(record:RunTranscriptRecord,native?:import("../run/presentation/HelarcNativePresentation.js").HelarcNativePresentation)=>{
    const presentation=appendHelarcRunPresentation(productProjection.presentation,record,native);
    if(presentation!==productProjection.presentation)publishProductUpdate({kind:"presentation_observed",presentation});
    if(native)previews.commitNative(native);
    previews.committed(record);
  };
  const previews = new HelarcResponsePreviewStore(responses => {
    if (!productProjection.result) publishProductUpdate({kind:"responses_observed", responses});
  });
  const taskRules = {
    agents: [agent, delegatedAgent], protocol: controllerProtocol, materials: input.contextMaterials,
    environment: (runId: string) => ({shell: input.commandActions.shellRuntime, cwd: input.commandActions.shellSession?.(runId).canonicalPath ?? null}),
    requestBound(runId: string, requestId: string, catalog: Pick<import("../controller/HelarcModelCallableCatalog.js").HelarcModelCallableCatalog,"bindings">) {
      executionCallables.set(runId, catalog);
      previews.bindRequest(runId, requestId, catalog);
    },
  };
  const taskExecution = "nativeModel" in input
    ? await input.taskExecution({model:nativeModel!,agents:taskRules.agents,controller:controllerProtocol,
        environment:taskRules.environment,materials:input.contextMaterials,requestBound:taskRules.requestBound,preview:event=>previews.observeNative(event)})
    : await input.taskExecution(createHelarcTaskModelBinding({...taskRules,
        delivery:{mode:input.responseDelivery??"buffered",observer:{observe:event=>previews.observe(event)}}}));
  if (nativeModel) {
    if (!("compositions" in taskExecution) || !Array.isArray(taskExecution.compositions) || taskExecution.compositions.length!==2 ||
      taskExecution.taskDecisions.historyKind!=="native_evidence") throw new TypeError("helarc_native_product_participants_required");
    const compositions=taskExecution.compositions.map(snapshotModelAgentCompositionBinding);
    for (const expected of taskRules.agents) {
      const selected=compositions.filter(c=>c.composition.agent.id===expected.id&&c.composition.agent.revision===expected.revision);
      if(selected.length!==1||digest(selected[0]!.composition.configuration)!==digest(nativeModel))
        throw new TypeError("helarc_native_product_original_binding_changed");
    }
    assertChildModelComposition(compositions[0]!,compositions[1]!);
  }
  const tracedController = new HelarcTracingController(
    nativeModel ? taskExecution.taskDecisions : new HelarcProtocolRecoveryController(taskExecution.taskDecisions),
    controllerTraceByOperationId,
  );
  const providerController = new AgentHookExtensions<HelarcAgentOutput>({
    invocationRecords: input.hookInvocationRecords,
    composition: taskFulfillment.composition,
    rootRunId: input.runId,
    maxConsecutiveContinuations: 2,
    now,
  });
  const runMetadata = Object.freeze({
    product: "helarc",
    instructionTarget: input.instructionTarget,
    controllerProtocolRevision: controllerProtocol.revision,
    toolGuidanceBindingId: rootToolGuidanceBinding.id,
    toolGuidanceReleaseId: rootToolGuidanceBinding.release.id,
    toolGuidanceReleaseRevision: rootToolGuidanceBinding.release.revision,
    toolGuidanceProfileRevision: rootToolGuidanceBinding.guidanceProfileRevision,
    toolGuidanceContentDigest: rootToolGuidanceBinding.contentDigest,
    controllerControlGuidanceRevision: controllerProtocol.controlGuidance.revision,
  });

  return Object.freeze({
    agent,
    delegatedAgent,
    taskDecisions: tracedController,
    resourceContributions:input.resourceContributions,
    extensions: providerController,
    preparations: taskExecution.preparations,
    controllerProtocol,
    actions,
    interactions,
    delegation: descendant.delegation,
    agentHooks: providerController.store,
    hookRegistrations: taskFulfillment.composition.registrations,
    taskFulfillment: taskFulfillment.hook,
    runMetadata,
    getProductProjection(): HelarcProductRunProjection {
      return productProjection;
    },
    getResponsePreviews: () => previews.snapshot(),
    subscribeResponsePreviews: (listener: (value: HelarcResponsePreviews, attempt: HelarcResponsePreview) => void) => previews.subscribe(listener),
    recordTranscript(record: RunTranscriptRecord): void {
      if (productProjection.result) return;
      const payload=record.item.payload;
      const native=payload.kind==="controller_turn"?payload.modelItems.find(i=>i.kind==="native_purpose_evidence"):undefined;
      if(!native&&presentationQueued===0){projectTranscript(record);return;}
      if(presentationDropped||presentationQueued>=256){
        if(presentationDropped)presentationDropped.count++;
        else presentationDropped={record,count:1};
        return;
      }
      presentationQueued++;
      presentationPending=presentationPending.then(async()=>{
        if(native?.kind==="native_purpose_evidence"){
          if(!input.nativePresentation)throw new TypeError("native_presentation_reader_unavailable");
          projectTranscript(record,await input.nativePresentation.read(native.evidence));
        }else projectTranscript(record);
      }).catch(error=>{
        // A display gap cannot invalidate accepted work, and must not silently disappear.
        publishProductUpdate({kind:"presentation_observed",presentation:appendHelarcPresentationGap(productProjection.presentation,record,
          error instanceof TypeError?error.message:"native_presentation_read_failed")});
      }).finally(()=>{
        presentationQueued--;
        if(presentationQueued===0&&presentationDropped){
          const dropped=presentationDropped;presentationDropped=null;
          publishProductUpdate({kind:"presentation_observed",presentation:appendHelarcPresentationGap(productProjection.presentation,dropped.record,
            "native_presentation_queue_full",dropped.count)});
        }
      });
    },
    async flushPresentation(){await presentationPending;},
    recordRunLineage(runId: string, lineage: RunLineage): void {
      if (productProjection.result) return;
      const presentation = labelHelarcRunPresentation(productProjection.presentation, runId, lineage, input.task.input.prompt);
      if (presentation !== productProjection.presentation) publishProductUpdate({ kind: "presentation_observed", presentation });
    },
    recordRunInput(runId: string, received: RunInput, receivedAt: string): void {
      if (productProjection.result) return;
      const presentation = receiveHelarcRunInputPresentation(productProjection.presentation, runId, received, receivedAt);
      if (presentation !== productProjection.presentation) publishProductUpdate({kind: "presentation_observed", presentation});
    },
    recordCommandProgress(command:Omit<import("../run/HelarcRunProjection.js").HelarcCommandProgress, "origin">):void {
      if(productProjection.result!==null||productProjection.commands.some(item=>item.executionId===command.executionId&&item.revision>=command.revision))return;
      publishProductUpdate({kind:"command_observed",command});
    },
    subscribeProductProjection(listener: HelarcProductRunProjectionListener): () => void {
      if (typeof listener !== "function") {
        throw new TypeError("Helarc product projection listener must be a function.");
      }
      productListeners.add(listener);
      return () => {
        productListeners.delete(listener);
      };
    },
    recordRuntimeEvent(event: RuntimeEvent) {
      const eventRootRunId = event.lineage.root.id;
      if (activityRootRunId === null && event.lineage.kind !== "root") {
        throw new TypeError("The first Helarc activity Event must establish root Run lineage.");
      }
      if (activityRootRunId !== null && eventRootRunId !== activityRootRunId) {
        throw new TypeError("Helarc activity cannot combine different Run Tree roots.");
      }
      if (event.name === "operation.started" && !productProjection.result) {
        const presentation = associateHelarcOperationPresentation(productProjection.presentation, event);
        if (presentation !== productProjection.presentation) publishProductUpdate({kind: "presentation_observed", presentation});
      }
      const controllerTrace = projectHelarcControllerTraceForEvent(
        event,
        controllerTraceByOperationId,
      );
      const nextActivitySequence = activitySequence + 1;
      const activity = mapRuntimeEventToHelarcActivity(
        event,
        nextActivitySequence,
        controllerTrace,
      );
      publishProductUpdate({ kind: "activity_appended", activity });
      activityRootRunId ??= eventRootRunId;
      activitySequence = nextActivitySequence;
      return Object.freeze({ event, activity });
    },
    projectResult(
      runResult: RunResult<HelarcAgentOutput>,
      selectedEnforcement: SandboxEnforcement,
    ): HelarcProductResult {
      previews.close();
      const flow = new ExecutionFlowPath(HELARC_RESULT_EXECUTION_FLOW, input.executionFlow ?? {}, runResult.runId, [{owner:"runtime",kind:"run",id:runResult.runId,revision:null}]);
      const inputRef = flow.material("Run result for Product projection", "received", runResult);
      flow.advance("result", {status:runResult.status}, [inputRef]);
      try {
      const projectionStep = flow.advance("project", {}, [inputRef]);
      const result = projectHelarcProductResult(
        input.task,
        input.workspace,
        runResult,
        selectedEnforcement,
      );
      const resultRef = flow.material("Helarc Product result", "projected", result);
      projectionStep.output(resultRef);
      const deliveryStep = flow.advance("deliver", {productStatus:result.status}, [resultRef]);
      publishProductUpdate({ kind: "result_settled", result });
      deliveryStep.output(resultRef);
      flow.close("returned");
      return result;
      } catch (error) {flow.close("failed");throw error;}
    },
  });
}
