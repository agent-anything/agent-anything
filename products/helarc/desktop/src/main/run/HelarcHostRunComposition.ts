import type { RunInputItem } from "@agent-anything/agent-core/input";
import { createDefaultHelarcInstructionSettings, snapshotHelarcInstructionSettings, type HelarcInstructionSettings,createDefaultHelarcContextSettings,type HelarcContextSettings } from "@agent-anything/helarc/configuration";
import {bindHelarcContextSettings,validateHelarcContextRunBinding} from "../context/HelarcContextRunBinding.js";
import {bindHelarcNativeContextSettings,validateHelarcNativeContextRunBinding} from "../context/HelarcNativeContextRunBinding.js";
import type {HelarcNativeHostArrangement} from "./HelarcNativeHostArrangement.js";
import {createHelarcRunActivityComposition,HELARC_RUN_ACTIVITY_COMPOSITION,type HelarcActivityHost} from "../context/HelarcRunActivityComposition.js";
import { randomUUID } from "node:crypto";
import { canonicalEncode } from "@agent-anything/canonical-action/subject";
import { createRunTranscriptRecord } from "@agent-anything/agent-runtime/transcript";
import type { HelarcExecutionStore } from "../execution-storage/HelarcExecutionStore.js";
import { retainHelarcProviderBinding, type HelarcLegacyExecutionAdmission as HelarcExecutionAdmission } from "../execution-storage/HelarcExecutionAdmission.js";
import type { IdentityRef } from "@agent-anything/agent-core/run";
import type { AgentTask } from "@agent-anything/agent-core/task";
import type {
  ActionRecordPort,
  ActionRetryDecisionPort,
} from "@agent-anything/action-execution/enforcement";
import type {
  SandboxEnforcement,
  SandboxProvider,
} from "@agent-anything/action-execution/sandbox";
import { createRunFailureCause, type ApprovalReviewerBinding, type RunFinalizationContext, type RunResult } from "@agent-anything/agent-runtime/run";
import {
  RunExecutionCoordinator,
  type RunLimits,
  type RunTreeLimits,
  type RunConfig,
  type RetainedRunConfig,
} from "@agent-anything/agent-runtime/execution-coordinator";
import type { RunTranscriptPort } from "@agent-anything/agent-runtime/transcript";
import type { ContextManifestPersistencePort } from "@agent-anything/context/persistence";
import {
  createCanonicalActorIdentity,
  createCanonicalEnvironmentIdentity,
  createCanonicalSha256Digest,
  createCanonicalWorkspaceIdentity,
} from "@agent-anything/canonical-action/subject";
import type { PersistentPolicyAmendmentPort } from "@agent-anything/governance";
import {
  createInMemoryHostPolicyAmendmentStore,
  createInMemoryHostSessionAuthorityStore,
} from "@agent-anything/host/authority";
import {
  resolveHostRunContext,
  type HostIdentityResolver,
  type HostIdentitySelection,
  type HostWorkspaceResolver,
  type HostWorkspaceSelection,
} from "@agent-anything/host/context";
import type { HostTerminalRunProjection } from "@agent-anything/host/projection";
import {
  createHostRunManager,
  type HostActiveRun,
} from "@agent-anything/host/run";
import type { HelarcPermissionPreset } from "@agent-anything/helarc/configuration";
import {
  createHelarcProductComposition,
  createHelarcNativeProductComposition,
  type HelarcActivityItem,
  type HelarcProductResult,
} from "@agent-anything/helarc/composition";
import {
  createHelarcContextProjectionConfiguration,
  createHelarcNativeContextProjectionConfiguration,
  type HelarcAgentOutput,
} from "@agent-anything/helarc/controller";
import type {
  HelarcProductRunProjection,
  HelarcProductRunProjectionListener,
} from "@agent-anything/helarc/run";
import type { HelarcTaskInput } from "@agent-anything/helarc/task";
import {
  HELARC_SHELL_BINDING,
  HELARC_SHELL_OPERATION,
  HELARC_PROCESS_START_BINDING,
  HELARC_PROCESS_START_OPERATION,
  HELARC_INITIAL_OBSERVATION_HANDLER,
  HELARC_COMMAND_OBSERVE_HANDLER,
  HELARC_TASK_STOP_BINDING,
  HELARC_TASK_STOP_OPERATION,
} from "@agent-anything/helarc/tools";
import type { CodeAgentCommandLimits } from "@agent-anything/helarc-local-environment/command";
import {
  createHelarcLocalCommandActionCapability,
} from "@agent-anything/helarc-local-environment/command";
import {
  createCodeAgentCanonicalWorkspaceRoots,
  createHelarcLocalFileActionCapability,
  createLocalCodeSourcePort,
} from "@agent-anything/helarc-local-environment/filesystem";
import { createHelarcLocalSandboxGateway } from "@agent-anything/helarc-local-environment/sandbox";
import type { Provider } from "@agent-anything/model-interaction";
import type { HelarcProviderProfile } from "@agent-anything/helarc/configuration";
import type { RuntimeEvent, RuntimeEventPublisher } from "@agent-anything/observability/events";
import type { SessionAuthorizationStore } from "@agent-anything/permission";
import { SINGLE_ANSWER_APPROVAL_PROTOCOL } from "@agent-anything/permission";
import type {HostOriginalSubmission} from "@agent-anything/host/transport";
import {submitHelarcActiveReply} from "./HelarcOriginalReplyOwner.js";
type InteractionRequestRef=HostOriginalSubmission["request"];
import type { WorkspaceIdentity } from "@agent-anything/workspace/identity";
import {
  listSelectedWorkspaces,
  type WorkspaceSelection,
} from "@agent-anything/workspace/selection";
import { createHelarcHostPermissionComposition } from "./HelarcHostPermissionComposition.js";
import { createHelarcHostActionPolicy } from "./HelarcHostActionPolicy.js";

const HELARC_RUN_MAX_DURATION_MS = 30 * 60_000;
export const DEFAULT_HELARC_RUN_LIMITS: RunLimits = Object.freeze({
  maxIterations: 64,
  maxActions: 64,
  maxConsecutiveActionFailures: 8,
  maxDurationMs: HELARC_RUN_MAX_DURATION_MS,
  maxPendingInteractions: 8,
  plan: Object.freeze({ maxSteps: 24, maxStepLength: 500, maxExplanationLength: 2_000 }),
});
const HARD_HELARC_RUN_LIMITS: RunLimits = Object.freeze({
  maxIterations: 256,
  maxActions: 256,
  maxConsecutiveActionFailures: 32,
  maxDurationMs: 2 * 60 * 60_000,
  maxPendingInteractions: 32,
  plan: Object.freeze({ maxSteps: 64, maxStepLength: 2_000, maxExplanationLength: 8_000 }),
});
const DEFAULT_HELARC_RUN_TREE_LIMITS: RunTreeLimits = Object.freeze({
  maxTotalDescendantRuns: 8,
  maxActiveDescendantRuns: 4,
  maxDescendantDepth: 4,
});
const HARD_HELARC_RUN_TREE_LIMITS: RunTreeLimits = Object.freeze({
  maxTotalDescendantRuns: 32,
  maxActiveDescendantRuns: 8,
  maxDescendantDepth: 8,
});

export type HelarcHostRunLimitsInput = Partial<Omit<RunLimits, "plan">> & {
  readonly plan?: Partial<RunLimits["plan"]>;
};
export type HelarcHostRunTreeLimitsInput = Partial<RunTreeLimits>;

type ParticipantName = "answerDeliveryOwner" | "reportPublisher" | "childHistoryOwner" | "interactionReviewParticipant" | "workChangeParticipants";
type RetainedParticipants = {
  readonly [K in ParticipantName]?: readonly NonNullable<PrepareHelarcHostRunInput[K]>[];
};

export interface PrepareHelarcHostRunInput {
  /** Installed historical owners; never considered for new work. */
  readonly retainedParticipants?: RetainedParticipants;
  readonly bindWorkPorts?: import("@agent-anything/agent-runtime/execution-coordinator").RunExecutionCoordinatorDependencies["bindWorkPorts"];
  readonly childHistoryOwner?:import("@agent-anything/agent-runtime/execution-coordinator").RunExecutionCoordinatorDependencies["childHistoryOwner"];
  readonly answerDeliveryOwner?:import("@agent-anything/agent-runtime/execution-coordinator").RunExecutionCoordinatorDependencies["answerDeliveryOwner"];
  readonly reportPublisher?:import("@agent-anything/agent-runtime/execution-coordinator").RunExecutionCoordinatorDependencies["reportPublisher"];
  readonly interactionReviewParticipant?:{
    readonly binding:{readonly id:string;readonly revision:string};
    readonly originalOwner:NonNullable<import("@agent-anything/agent-runtime/execution-coordinator").RunExecutionCoordinatorDependencies["originalReviewOwner"]>;
  };
  readonly workChangeParticipants?:{
    readonly readConditionFinding?:import("@agent-anything/agent-runtime/execution-coordinator").RunExecutionCoordinatorDependencies["readConditionFinding"];
    readonly readDependencyBasis?:import("@agent-anything/agent-runtime/execution-coordinator").RunExecutionCoordinatorDependencies["readWorkDependencyBasis"];
    readonly binding:{readonly id:string;readonly revision:string;readonly dispatchCustody?:"retained_until_transfer"};
    readonly readAssignment:NonNullable<import("@agent-anything/agent-runtime/execution-coordinator").RunExecutionCoordinatorDependencies["readDelegatedActionWork"]>;
    readonly assessReplacement?:import("@agent-anything/agent-runtime/execution-coordinator").RunExecutionCoordinatorDependencies["assessWorkReplacement"];
    readonly visibleScope:NonNullable<import("@agent-anything/helarc/composition").HelarcNativeTaskCompositionPorts["workChangeScope"]>;
  };
  readonly directActions?:import("@agent-anything/helarc/composition").CreateHelarcProductCompositionInput["directActions"];
  readonly humanReplyAccess?: import("./HelarcOriginalReplyOwner.js").HelarcHumanReplyAccess;
  readonly humanReceiptClock?: {
    readonly id: string;
    readonly now: () => string;
    readonly selectForNewWork: boolean;
    readonly scheduling: import("@agent-anything/agent-runtime/execution-coordinator").InteractionScheduling;
  };
  readonly createProductStart?: (workspace: WorkspaceSelection) => import("@agent-anything/helarc/work-context").HelarcRunStartCommit;
  readonly conversationSourceRunId?: string;
  readonly activityHost:HelarcActivityHost;
  readonly executionStore: HelarcExecutionStore;
  readonly recoveryAdmission?: HelarcExecutionAdmission;
  readonly commandOutputDirectory: string;
  readonly responseDelivery?: "buffered" | "streaming";
  readonly retainCommandOutput?: (runId: string, executionId: string, paths: import("@agent-anything/helarc-local-environment/command").ProcessOutputPaths) => Promise<void>;
  readonly inspection?: import("../inspection/HelarcInspection.js").HelarcInspection;
  readonly instructionSettings?: HelarcInstructionSettings;
  readonly contextSettings?:HelarcContextSettings;
  readonly sessionId: string;
  readonly productRunId: string;
  readonly task: AgentTask<HelarcTaskInput>;
  readonly inputItems: readonly RunInputItem[];
  readonly workspaceResolver: HostWorkspaceResolver;
  readonly workspaceSelection: HostWorkspaceSelection;
  readonly identityResolver: HostIdentityResolver;
  readonly identitySelection: HostIdentitySelection;
  readonly provider: Provider;
  readonly providerProfile: HelarcProviderProfile;
  readonly providerCredential?: import("../provider/HelarcRunProviderBinding.js").HelarcRunCredentialBinding;
  readonly connectionRetention?: import("../provider/ProviderConnectionRetention.js").ProviderConnectionRetention;
  readonly contextManifestPersistence?: ContextManifestPersistencePort;
  readonly runTranscriptPort?: RunTranscriptPort;
  readonly permissionPreset: HelarcPermissionPreset;
  readonly automaticApprovalReviewer?: ApprovalReviewerBinding & {
    readonly kind: "auto_review";
  };
  readonly sessionAuthorityPort?: SessionAuthorizationStore;
  readonly persistentPolicyAmendments?: PersistentPolicyAmendmentPort;
  readonly enforcement?: SandboxEnforcement;
  readonly sandboxProviders?: readonly SandboxProvider[];
  readonly commandLimits?: Partial<CodeAgentCommandLimits>;
  readonly runLimits?: HelarcHostRunLimitsInput;
  readonly runTreeLimits?: HelarcHostRunTreeLimitsInput;
  readonly now?: () => string;
}

export interface HelarcHostRunResult {
  readonly kind: "run_result";
  readonly productRunId: string;
  readonly harnessRunId: string;
  readonly runResult: RunResult<HelarcAgentOutput>;
  readonly terminal: HostTerminalRunProjection;
  readonly product: HelarcProductResult;
  readonly activity: readonly HelarcActivityItem[];
}

export type PrepareHelarcNativeHostRunInput=Omit<PrepareHelarcHostRunInput,"provider"|"providerProfile"|"providerCredential"|"recoveryAdmission">&{
  readonly maxInputTokensPerGeneration?:number|undefined;
  readonly native:HelarcNativeHostArrangement;
  readonly recoveryAdmission?:import("../execution-storage/HelarcExecutionAdmission.js").HelarcNativeExecutionAdmission;
};
type HostRunInput=PrepareHelarcHostRunInput|PrepareHelarcNativeHostRunInput;

export interface HelarcHostRunComposition {
  readonly activeRun: HelarcHostActiveRun;
  readonly result: Promise<HelarcHostRunResult>;
}

export interface PreparedHelarcHostRun {
  readonly rootRunId: string;
  readonly sessionId: string;
  readonly productRunId: string;
  readonly workspace: WorkspaceSelection;
  readonly identity: IdentityRef;
  restoreActivityResponsibilities():void;
  start(): HelarcHostRunComposition;
  recover(intent?: "continue" | "cancel"): Promise<HelarcHostRunComposition>;
}

export interface HelarcHostActiveRun extends HostActiveRun<HelarcAgentOutput> {
  getResponsePreviews(): import("@agent-anything/helarc/run").HelarcResponsePreviews;
  subscribeResponsePreviews(listener:(state:import("@agent-anything/helarc/run").HelarcResponsePreviews,
    attempt:import("@agent-anything/helarc/run").HelarcResponsePreview) => void): () => void;
  readCommandOutput(runId: string, executionId: string, cursor?: string): ReturnType<import("@agent-anything/helarc-local-environment/command").RunProcessManager["readOutput"]>;
  getProductProjection(): HelarcProductRunProjection;
  subscribeProductProjection(listener: HelarcProductRunProjectionListener): () => void;
}

export async function prepareHelarcHostRun(
  input: HostRunInput,
): Promise<PreparedHelarcHostRun> {
  try { return await prepareHostRun(input); }
  catch (error) {
    if (input.recoveryAdmission) {
      const diagnostic = error && typeof error === "object" ? error as {code?: string; component?: string} : {};
      input.inspection?.recordRecoveryBindingCheck({runId: input.recoveryAdmission.rootRunId, outcome: "rejected",
        code: diagnostic.code ?? "recovery_binding_preparation_failed", component: diagnostic.component ?? "composition", changedVariableNames: []});
    }
    throw error;
  }
}

class HelarcRecoveryBindingError extends Error {
  readonly code = "recovery_binding_mismatch";
  constructor(readonly component: string) {
    super(`Original execution binding is unavailable: ${component}; recovery cannot use changed configuration.`);
    this.name = "HelarcRecoveryBindingError";
  }
}

async function prepareHostRun(input: HostRunInput): Promise<PreparedHelarcHostRun> {
  if(!input.activityHost||!input.executionStore)throw new TypeError("Helarc execution requires the shared Activity Host and retained execution store.");
  if(!("native" in input)&&(!input.provider.encodeInput||!input.provider.verifyEncodedInput))throw new TypeError("Helarc execution requires complete Provider input encoding and verification.");
  if (input.recoveryAdmission && (!input.executionStore || input.recoveryAdmission.version !== ("native" in input?4:3) ||
      input.recoveryAdmission.productRunId !== input.productRunId || input.recoveryAdmission.sessionId !== input.sessionId))
    throw new HelarcRecoveryBindingError("admission");
  const recoveryEnvironment = input.recoveryAdmission
    ? input.executionStore!.restoreCommandEnvironment(input.recoveryAdmission.commandEnvironment) : undefined;
  const rootRunId = input.recoveryAdmission?.rootRunId ?? `run_${randomUUID()}`;
  const instructionSettings = snapshotHelarcInstructionSettings(input.instructionSettings ?? createDefaultHelarcInstructionSettings());
  const settings=input.contextSettings??createDefaultHelarcContextSettings();
  const nativeContext="native" in input?input.recoveryAdmission?.contextBinding??bindHelarcNativeContextSettings(settings,input.native.configuration,null,input.maxInputTokensPerGeneration):null;
  const legacyContext="native" in input?null:input.recoveryAdmission?.contextBinding??bindHelarcContextSettings(settings,input.providerProfile);
  if(nativeContext)validateHelarcNativeContextRunBinding(nativeContext);
  if(legacyContext)validateHelarcContextRunBinding(legacyContext);
  const runContext = await resolveHostRunContext({
    sessionId: input.sessionId,
    runId: input.productRunId,
    taskId: input.task.id,
    metadata: { product: "helarc" },
    workspaceResolver: input.workspaceResolver,
    identityResolver: input.identityResolver,
    workspaceSelection: input.workspaceSelection,
    identitySelection: input.identitySelection,
    workspaceRequirement: "required",
  });
  if (runContext.workspace === null) {
    throw new TypeError("Helarc requires a resolved Run Workspace.");
  }
  const clock = input.humanReceiptClock;
  const originalBindings = input.recoveryAdmission?.executionBindings;
  function originalParticipant<T extends {binding:{id:string;revision:string}}>(key:ParticipantName,supplied:T|undefined,installed:readonly T[]=[]):T|undefined{
    const frozen=originalBindings&&typeof originalBindings==="object"&&Object.hasOwn(originalBindings,key)?
      (originalBindings as Record<string,unknown>)[key]:undefined;
    if(!input.recoveryAdmission){
      if(supplied&&(!supplied.binding.id.trim()||!supplied.binding.revision.trim()))throw new HelarcRecoveryBindingError(key);
      return supplied;
    }
    if(frozen===undefined)return undefined;
    const matches=[...new Set(supplied?[supplied,...installed]:installed)].filter(p=>sameBinding(frozen,p.binding));
    if(matches.length!==1||!matches[0]!.binding.id.trim()||!matches[0]!.binding.revision.trim())throw new HelarcRecoveryBindingError(key);
    return matches[0];
  }
  const answerDeliveryOwner=originalParticipant("answerDeliveryOwner",input.answerDeliveryOwner,input.retainedParticipants?.answerDeliveryOwner);
  const installedPublisher=originalParticipant("reportPublisher",input.reportPublisher,input.retainedParticipants?.reportPublisher);
  const reportPublisher:typeof installedPublisher=installedPublisher&&{
    binding:installedPublisher.binding,
    ...(installedPublisher.read?{read:installedPublisher.read.bind(installedPublisher)}:{}),
    ...(installedPublisher.readDecision?{readDecision:async original=>{
      const db=input.executionStore,child=original.audience.child;
      await db.deliverOriginalReportPurpose(child);
      const prior=await db.reportSource(child);
      if(prior)return prior;
      const decision=await installedPublisher.readDecision!(original);
      const retained=await db.reportSource(child,decision);
      if(!retained)throw new TypeError("report_source_decision_unconfirmed");
      return retained;
    }}:{})
  };
  const childHistoryOwner=originalParticipant("childHistoryOwner",input.childHistoryOwner,input.retainedParticipants?.childHistoryOwner);
  const retainedReview=originalBindings&&typeof originalBindings==="object"&&"interactionReviewParticipant" in originalBindings?
    originalBindings.interactionReviewParticipant:undefined;
  const reviewParticipant=originalParticipant('interactionReviewParticipant',input.interactionReviewParticipant,input.retainedParticipants?.interactionReviewParticipant);
  if((retainedReview!==undefined&&(!reviewParticipant||!sameBinding(retainedReview,reviewParticipant.binding)))||
    (reviewParticipant&&(!reviewParticipant.binding.id.trim()||!reviewParticipant.binding.revision.trim()||typeof reviewParticipant.originalOwner!=="function")))
    throw new HelarcRecoveryBindingError("interaction-review-participant");
  const originalWork=originalBindings && typeof originalBindings==="object" && "workChangeParticipants" in originalBindings?
    originalBindings.workChangeParticipants:undefined;
  const workParticipants=originalParticipant('workChangeParticipants',input.workChangeParticipants,input.retainedParticipants?.workChangeParticipants);
  const retainedDependencies=originalBindings&&typeof originalBindings==="object"&&"workDependencyParticipant" in originalBindings?
    originalBindings.workDependencyParticipant:undefined;
  const dependencyReader=input.recoveryAdmission&&retainedDependencies===undefined?undefined:workParticipants?.readDependencyBasis;
  const retainedCondition=originalBindings&&typeof originalBindings==="object"&&"conditionFindingParticipant" in originalBindings?
    originalBindings.conditionFindingParticipant:undefined;
  const conditionReader=input.recoveryAdmission&&retainedCondition===undefined?undefined:workParticipants?.readConditionFinding;
  if(retainedCondition!==undefined&&(!conditionReader||!sameBinding(retainedCondition,workParticipants?.binding)))
    throw new HelarcRecoveryBindingError("condition-finding-participant");
  if(retainedDependencies!==undefined&&(!dependencyReader||!sameBinding(retainedDependencies,workParticipants?.binding)))
    throw new HelarcRecoveryBindingError("work-dependency-participant");
  if((originalWork!==undefined && (!workParticipants || !sameBinding(originalWork,workParticipants.binding))) ||
    (workParticipants && (!("native" in input) || !workParticipants.binding.id.trim() || !workParticipants.binding.revision.trim() ||
      (workParticipants.binding.dispatchCustody!==undefined&&workParticipants.binding.dispatchCustody!=="retained_until_transfer"))))
    throw new HelarcRecoveryBindingError("work-change-participants");
  const originalClock = originalBindings && typeof originalBindings === "object" && "humanApprovalReceipt" in originalBindings
    ? originalBindings.humanApprovalReceipt : undefined;
  const available = input.permissionPreset === "ask_for_approval" && clock
    ? {revision:"2" as const, clockId:clock.id} : undefined;
  if (originalClock !== undefined && (!available || !sameBinding(originalClock,available))) {
    throw new HelarcRecoveryBindingError("humanApprovalReceipt");
  }
  const humanReceipt = (input.recoveryAdmission ? originalClock !== undefined : clock?.selectForNewWork) ? available : undefined;
  const now = input.now ?? (() => new Date().toISOString());
  const usesReceiptClock=({protocol:p}:InteractionRequestRef)=>p.kind===SINGLE_ANSWER_APPROVAL_PROTOCOL.kind &&
    p.owner===SINGLE_ANSWER_APPROVAL_PROTOCOL.owner && p.revision===SINGLE_ANSWER_APPROVAL_PROTOCOL.revision;
  const runLimits = resolveHelarcRunLimits(input.runLimits);
  const runTreeLimits = resolveHelarcRunTreeLimits(input.runTreeLimits);
  const runTreeResources = resolveHelarcRunTreeResources(runLimits, runTreeLimits);
  const runWorkspace = runContext.workspace;
  const workspace = runWorkspace.primary;
  const workspaceRoots = resolvePermissionWorkspaceRoots(runWorkspace);
  const platform = workspaceRoots.some((root) => /^[A-Za-z]:[\\/]/.test(root.path))
    ? "win32" as const
    : "posix" as const;
  const enforcement = input.enforcement ?? "disabled";
  const sandboxProviders = input.sandboxProviders ?? [];
  assertSelectedSandboxProvider(enforcement, sandboxProviders);

  const canonicalRoots = await createCodeAgentCanonicalWorkspaceRoots({
    workspace: runWorkspace,
    platform,
  });
  const permissions = await createHelarcHostPermissionComposition({
    humanReceipt,
    preset: input.permissionPreset,
    productRunId: input.productRunId,
    sessionId: input.sessionId,
    workspace,
    workspaceRoots: canonicalRoots.map((root) => ({
      rootId: root.rootId,
      path: root.resolvedPath,
    })),
    platform,
    enforcement,
    automaticReviewer: input.automaticApprovalReviewer ?? null,
    sessionAuthorityPort: input.sessionAuthorityPort ??
      createInMemoryHostSessionAuthorityStore({ maxRecords: 64 }),
    persistentPolicyAmendments: input.persistentPolicyAmendments ??
      createInMemoryHostPolicyAmendmentStore({ maxRecords: 64 }),
  });
  const fileSupport = input.executionStore ? createHelarcFileSupport(input.executionStore, rootRunId) : undefined;
  const executionHandoff = input.executionStore ? createHelarcExecutionHandoff(input.executionStore) : undefined;
  const executionAccess: import("@agent-anything/operation-catalog/evidence").ExecutionEvidenceAccessPort = executionHandoff?.access ?? {async canInspect({runId, record}) {
    return record.source.correlation.kind === "run_action" && record.source.correlation.run.id === runId;
  }};
  const fileActions = createHelarcLocalFileActionCapability({
    workspace: runWorkspace,
    fileSupport: fileSupport?.support,
    executionEvidence: input.executionStore,
    executionAccess,
    now,
  });
  let reportCommand:(fact:import("@agent-anything/helarc-local-environment/command").ProcessExecutionFact)=>void=()=>{};
  const commandActions = await createHelarcLocalCommandActionCapability({
    recoveryEnvironment,
    processManagerId: `process-manager:${rootRunId}`,
    processRecords: input.executionStore,
    shellSessionRecords: input.executionStore,
    commandOutputDirectory: input.commandOutputDirectory,
    retainCommandOutput: input.retainCommandOutput,
    workspace: runWorkspace,
    platform,
    shellOperation: HELARC_PROCESS_START_OPERATION,
    shellBinding: HELARC_PROCESS_START_BINDING,
    initialObservationHandlerId: HELARC_INITIAL_OBSERVATION_HANDLER,
    commandObserveHandlerId: HELARC_COMMAND_OBSERVE_HANDLER,
    taskStopOperation: HELARC_TASK_STOP_OPERATION,
    taskStopBinding: HELARC_TASK_STOP_BINDING,
    limits: input.commandLimits,
    constraintObserver: input.inspection?.commandConstraintObserver,
    processObserver:fact=>{
      try { input.inspection?.processObserver?.(fact); } catch { /* Independent diagnostic consumer. */ }
      reportCommand(fact);
    },
    now,
  });
  const activityInput={rootRunId,store:input.executionStore,host:input.activityHost,deliveryMode:input.responseDelivery??"buffered" as const,now};
  const nativeActivities="native" in input?input.native.compose({...activityInput,context:nativeContext!,workChangeScope:workParticipants?.visibleScope}):null;
  if(nativeActivities&&input.recoveryAdmission?.version===4)nativeActivities.restoreCompositions(input.recoveryAdmission.model);
  const legacyActivities="native" in input?null:createHelarcRunActivityComposition({...activityInput,provider:input.provider,context:legacyContext!});
  const activities=nativeActivities??legacyActivities!;
  const productInput={
    directActions:input.directActions,
    materialHandoff: input.executionStore ? createHelarcMaterialHandoff(input.executionStore) : undefined,
    executionEvidence: input.executionStore,
    executionEvidenceAccess: executionAccess,
    executionMaterials: fileSupport?.materials,
    executionHandoff: executionHandoff?.handoff,
    executionCollections: executionHandoff?.collections,
    hookInvocationRecords: input.executionStore,
    responseDelivery: input.responseDelivery,
    runId: input.productRunId,
    task: input.task,
    workspace: runWorkspace,
    executionFlow: input.inspection?.executionFlow,
    instructionTarget: "production" as const,
    instructionSettings,
    codeSource: createLocalCodeSourcePort(now),
    fileActions,
    commandActions,
    now,
  };
  const product="native" in input?await createHelarcNativeProductComposition({...productInput,...nativeActivities!.product}):
    await createHelarcProductComposition({...productInput,provider:input.provider,providerProfile:input.providerProfile,
      contextMaterials:legacyActivities!.contextMaterials,taskExecution:legacyActivities!.taskExecution,
      stopExecution:legacyActivities!.stopExecution,reportHandoff:legacyActivities!.reportHandoff});
  const inspectionDefinitions = input.inspection?.definitions;
  if (inspectionDefinitions) {
    try {
      inspectionDefinitions.agent(product.agent);
      inspectionDefinitions.agent(product.delegatedAgent);
      inspectionDefinitions.tools(product.actions.toolSelection, product.actions.toolInputSemanticValidators);
      if(!("native" in input))inspectionDefinitions.provider(input.provider.descriptor, input.provider.modelContext.target.revision);
      inspectionDefinitions.hooks(product.hookRegistrations);
      product.agentHooks.subscribe((projection) => inspectionDefinitions.hookInvocations(projection));
    } catch { /* Diagnostic capture cannot change Product composition. */ }
  }
  reportCommand=fact=>{
    const s=fact.snapshot;
    product.recordCommandProgress({runId:s.ref.runId,executionId:s.ref.executionId,revision:s.revision,phase:s.phase,
      processId:s.process?.processId ?? null,outcome:s.outcome,capturedBytes:s.output.retainedBytes,
      omittedBytes:s.output.omittedBytes,outputPersistence:s.output.persistence,observedAt:fact.occurredAt,
      command:commandActions.processes.getDisplayDescriptor(s.ref.runId,s.ref.executionId).command ?? undefined,
      shell:commandActions.processes.getDisplayDescriptor(s.ref.runId,s.ref.executionId).shell ?? undefined,
      cwd:s.initialCwd,startedAt:s.startedAt,completedAt:s.finishedAt,exitCode:s.rootExit?.code ?? null,
      invocationId:s.origin?.invocationId ?? null,attemptId:s.origin?.attemptId ?? null});
  };
  const replyPrincipal=input.recoveryAdmission
    ? (originalBindings && typeof originalBindings==="object" && "humanReplyPrincipal" in originalBindings
      ? originalBindings.humanReplyPrincipal : undefined)
    : input.humanReplyAccess?.actorId;
  if(replyPrincipal!==undefined && (typeof replyPrincipal!=="string"||!replyPrincipal||/\s/.test(replyPrincipal)))
    throw new HelarcRecoveryBindingError("humanReplyPrincipal");
  const executionBindings = {
      ...(conditionReader?{conditionFindingParticipant:{...workParticipants!.binding}}:{}),
      ...(reviewParticipant?{interactionReviewParticipant:{...reviewParticipant.binding}}:{}),
      ...(answerDeliveryOwner?{answerDeliveryOwner:{...answerDeliveryOwner.binding}}:{}),
      ...(reportPublisher?{reportPublisher:{...reportPublisher.binding}}:{}),
      ...(childHistoryOwner?{childHistoryOwner:{...childHistoryOwner.binding}}:{}),
      ...(dependencyReader?{workDependencyParticipant:{...workParticipants!.binding}}:{}),
      ...(workParticipants?{workChangeParticipants:{...workParticipants.binding}}:{}),
      ...(replyPrincipal!==undefined?{humanReplyPrincipal:replyPrincipal}:{}),
      ...(humanReceipt ? {humanApprovalReceipt:humanReceipt} : {}),
      activities:nativeActivities?.definition??HELARC_RUN_ACTIVITY_COMPOSITION,
      platform,
      enforcement,
      commandEnvironment: commandActions.environment,
      shellRuntime: commandActions.shellRuntime,
      registrationFingerprints: product.actions.registrations.registrations.map(
        (registration) => registration.registrationFingerprint,
      ),
      operationBindingRevision: product.actions.operationBindings.revision,
      toolSelection: {
        id: product.actions.toolSelection.selectionId,
        revision: product.actions.toolSelection.revision,
      },
      workspaceRootFingerprints: canonicalRoots.map(
        (root) => root.resolutionFingerprint,
      ),
    };
  const configurationFingerprint = await createCanonicalSha256Digest("agent-anything.helarc.local-environment.v1", executionBindings);
  const securityContext = Object.freeze({
    workspace: createCanonicalWorkspaceIdentity({
      workspaceId: workspace.id,
      trustState: workspace.trustState,
      roots: canonicalRoots,
    }),
    actor: createCanonicalActorIdentity({
      identityId: runContext.identity.id,
      kind: runContext.identity.kind,
    }),
    environment: createCanonicalEnvironmentIdentity({
      environmentId: permissions.permissions.permissionProfile.environmentId,
      platform,
      configurationFingerprint,
    }),
  });
  const sandbox = createHelarcLocalSandboxGateway({
    executors: product.actions.executors,
    providers: sandboxProviders,
  });
  const productRuntimeEventPublisher: RuntimeEventPublisher = Object.freeze({
    publish(event: RuntimeEvent) {
      product.recordRuntimeEvent(event);
      try { input.inspection?.runtimeEvents?.publish(event); } catch { /* Diagnostic capture is optional. */ }
    },
  });
  const runMetadata = Object.freeze({
    ...product.runMetadata,
    enforcement,
  });
  const baseContextProjection = "native" in input?createHelarcNativeContextProjectionConfiguration():createHelarcContextProjectionConfiguration();
  const contextProjection = input.contextManifestPersistence === undefined
    ? baseContextProjection
    : Object.freeze({
        ...baseContextProjection,
        manifestPersistence: input.contextManifestPersistence,
      });
  let rootIdentityAllocated = false;
  const cleanupProcesses = async (context: RunFinalizationContext) => {
    const cleanup = await commandActions.processes.finalizeRun(context);
    return cleanup.completed ? null : createRunFailureCause("runtime", Object.freeze({
      code: cleanup.executions.some(execution => execution.limitations.includes("process_output_retention_failed"))
        ? "runtime_process_output_retention_failed" : "runtime_process_cleanup_failed",
      message: "Run-owned command cleanup or retained output could not be confirmed.",
      retryable: false, metadata: Object.freeze({runId: context.runId, cleanup}),
    }));
  };
  const runner = new RunExecutionCoordinator({
      ...(input.bindWorkPorts?{bindWorkPorts:input.bindWorkPorts}:{}),
      ...(reviewParticipant?{originalReviewOwner:reviewParticipant.originalOwner}:{}),
      ...(answerDeliveryOwner?{answerDeliveryOwner}:{}),...(reportPublisher?{reportPublisher,selectReportPublication:input.executionStore.selectReportPublication.bind(input.executionStore)}:{}),
      ...(childHistoryOwner?{childHistoryOwner}:{}),
      ...(dependencyReader?{readWorkDependencyBasis:dependencyReader}:{}),
      ...(conditionReader?{readConditionFinding:conditionReader}:{}),
      ...(workParticipants?{readDelegatedActionWork:workParticipants.readAssignment,
        ...(workParticipants.binding.dispatchCustody?{delegatedDispatchCustody:workParticipants.binding.dispatchCustody}:{}),
        ...(workParticipants.assessReplacement?{assessWorkReplacement:workParticipants.assessReplacement}:{})}:{}),
    ...(humanReceipt && clock ? {approvalReceiptClock:clock,
      interactionScheduling:(request:InteractionRequestRef)=>usesReceiptClock(request)?clock.scheduling:undefined} : {}),
    createRunId: () => {
      if (!rootIdentityAllocated) {rootIdentityAllocated = true; return rootRunId;}
      return `run_${randomUUID()}`;
    },
    runTreeCommits: input.executionStore,
    compositeCommits: input.executionStore,
    compositeRecovery: input.executionStore,
    runObserver: {
      observe(observation) {
        try { product.recordRunLineage(observation.snapshot.runId, observation.lineage); } catch { /* Display is non-authoritative. */ }
        try { input.inspection?.runObserver?.observe(observation); } catch { /* Independent observer. */ }
      },
      transition(observation) { input.inspection?.runObserver?.transition?.(observation); },
    },
    runTraceObserver: input.inspection?.traceObserver,
    runTranscriptObserver: {
      observe(record) {
        try { product.recordTranscript(record); } catch { /* Display is non-authoritative. */ }
        try { input.inspection?.transcriptObserver?.observe(record); } catch { /* Independent observer. */ }
      },
    },
    executionObserver: {
      observe(observation) {
        if (observation.kind === "run_input" && observation.occurredAt !== null) {
          try { product.recordRunInput(observation.runId, observation.input, observation.occurredAt); } catch { /* Display is non-authoritative. */ }
        }
        try { input.inspection?.executionObserver?.observe(observation); } catch { /* Independent observer. */ }
      },
    },
    executionFlow: input.inspection?.executionFlow,
    taskDecisions: product.taskDecisions,
    resourceContributions:product.resourceContributions,
    extensions: product.extensions,
    preparations: product.preparations,
    inputNotifications: {read: (runId, afterSequence) => commandActions.processes.readInputNotifications(runId, afterSequence)},
    contextProjection,
    operations: {
      ...(input.executionStore ? {actionRecovery: {records: input.executionStore, attempts: product.actions.attemptObservation}} : {}),
      catalog: product.actions.operationCatalog,
      bindings: product.actions.operationBindings,
      toolInputSemanticValidators: product.actions.toolInputSemanticValidators,
      resultContracts: product.actions.resultContracts,
      resultPresenters: product.actions.resultPresenters,
      internalHandlers: product.actions.internalHandlers,
      composite: product.actions.composite,
      availability: product.actions.operationAvailability,
      actionExecution: {
        observer: input.inspection?.actionObserver,
        registrations: product.actions.registrations,
        adapters: product.actions.adapters,
        policy: createHelarcHostActionPolicy({
          permissionPreset: input.permissionPreset,
          now,
        }),
        sandbox,
        records: input.executionStore ?? createInvocationLocalActionRecordPort(),
        retry: createStopActionRetryPort(),
        now,
      },
      delegation: product.delegation,
    },
    interactions: product.interactions,
    runtimeEventPublisher: productRuntimeEventPublisher,
    runTranscriptPort: input.runTranscriptPort,
    resourceFinalizers: Object.freeze([Object.freeze({
      binding: {id: "helarc.command-cleanup", revision: "1"},
      finalize: cleanupProcesses,
      reconcile: cleanupProcesses,
    })]),
    now,
  });
  const manager = createHostRunManager({ runner, now, ...(humanReceipt && clock ?
    {receiptTime:(request:InteractionRequestRef)=>usesReceiptClock(request)?clock.now():now()} : {}) });
  let admitted: import("@agent-anything/host/run").HostRunAdmission<HelarcAgentOutput> | null = null;
  const conversationHandoff = input.recoveryAdmission ? input.recoveryAdmission.conversationHandoff : (input.conversationSourceRunId ? {
    ...await input.executionStore.prepareConversationHandoff(input.conversationSourceRunId, input.sessionId),
    recipientAgent: {id: product.agent.id, revision: product.agent.revision},
  } : undefined);
  const hostRunStartInput = {
    modelInteractionSeed: conversationHandoff?.seed,
    sessionId: input.sessionId,
    agent: product.agent,
    runInput: {
      task: input.task,
      items: input.inputItems,
      metadata: runMetadata,
    },
    runConfig: {
      workspace: runWorkspace,
      identity: runContext.identity,
      permissions: permissions.permissions,
      tools: product.actions.toolSelection,
      actionExecution: {
        policySnapshotId: `helarc.action-policy.v1:${input.permissionPreset}`,
        securityContext,
        enforcement,
        metadata: runMetadata,
      },
      limits: runLimits,
      runTreeLimits,
      runTreeResources,
      runTreeApprovals: {
        maxTotalRequests: null,
        maxRequestsPerOperationFingerprint: null,
        maxConsecutiveDeclines: 3,
        maxConsecutiveReviewerFailures: 3,
        maxActiveReviews: 2,
      },
      audit: "optional",
      telemetry: "optional",
      cancellationLimits: {
        operationSettlementTimeoutMs: 10_000,
        processGracePeriodMs: 1_000,
        processForceKillTimeoutMs: 2_000,
        finalizationTimeoutMs: 5_000,
      },
      retry: {
        providerRequest: {
          maxRetries: 2,
          delay: {
            kind: "exponential_jitter",
            baseDelayMs: 500,
            maxDelayMs: 4_000,
            multiplier: 2,
            jitterRatio: 0.1,
          },
          retryableCategories: ["transport", "timeout", "rate_limit", "server_error"],
          serverDelay: { mode: "prefer_trusted", maxServerDelayMs: 10_000 },
        },
        structuredOutput: {
          maxRetries: 1,
          delay: {
            kind: "exponential_jitter",
            baseDelayMs: 0,
            maxDelayMs: 0,
            multiplier: 2,
            jitterRatio: 0.1,
          },
          retryableCategories: [
            "structured_output_syntax",
            "structured_output_schema",
            "structured_output_semantic",
            "agent_output_contract",
            "structured_output_size",
          ],
          serverDelay: { mode: "ignore" },
        },
        action: { maxAttempts: 1 },
      },
      metadata: runMetadata,
    },
  } as const;
  if (input.recoveryAdmission) {
    const retained = input.recoveryAdmission;
    if("native" in input){
      const original=input.recoveryAdmission!.model,current={configuration:input.native.configuration,connection:input.native.connection,...nativeActivities!.compositions()};
      if(!sameBinding(original,current)||!sameBinding(input.recoveryAdmission!.contextBinding,nativeContext))throw new HelarcRecoveryBindingError("native-composition");
    }else if (!sameBinding(input.recoveryAdmission!.providerBinding, retainHelarcProviderBinding(input.provider))) throw new HelarcRecoveryBindingError("provider");
    if (retained.environmentFingerprint !== configurationFingerprint || !sameBinding(retained.executionBindings, executionBindings)) {
      const original = retained.executionBindings as Record<string, unknown>;
      const changed = Object.entries(executionBindings).filter(([key, value]) => !sameBinding(original?.[key], value)).map(([key]) => key);
      throw new HelarcRecoveryBindingError(changed.join(", ") || "environmentFingerprint");
    }
    input.inspection?.recordRecoveryBindingCheck({runId: rootRunId, outcome: "accepted", code: null, component: "composition",
      changedVariableNames: Object.keys({...recoveryEnvironment!.environment, ...process.env})
        .filter(key => recoveryEnvironment!.environment[key] !== process.env[key]).sort()});
  } else if (input.executionStore) {
    const commonAdmission={rootRunId, productRunId: input.productRunId,
      ...(input.createProductStart?{productStart:input.createProductStart(runWorkspace)}:{}),
      ...(conversationHandoff ? {conversationHandoff} : {}),
      sessionId: input.sessionId, createdAt: now(), task: input.task, inputItems: input.inputItems,
      workspace: runWorkspace, identity: runContext.identity,
      instructionSettings, permissionPreset: input.permissionPreset,
      enforcement, commandLimits: input.commandLimits ?? null, runLimits, runTreeLimits,
      responseDelivery: input.responseDelivery ?? "buffered" as const, environmentFingerprint: configurationFingerprint,
      executionBindings, commandEnvironment: input.executionStore.retainCommandEnvironment(commandActions.recoveryEnvironment)};
    const admission:import("../execution-storage/HelarcExecutionAdmission.js").HelarcExecutionAdmission="native" in input?
      {...commonAdmission,version:4,model:{configuration:input.native.configuration,connection:input.native.connection,...nativeActivities!.compositions()},contextBinding:nativeContext!}:
      {...commonAdmission,version:3,providerProfile:input.providerProfile,providerBinding:retainHelarcProviderBinding(input.provider),
        providerCredential:input.providerCredential??{kind:"none"},contextBinding:legacyContext!};
    const connection = admission.version===4?admission.model.connection:admission.providerCredential;
    if (connection.kind === "connection") {
      if (!input.connectionRetention) throw new Error("provider_connection_custody_unavailable");
      await input.connectionRetention.accept({id:connection.pinId,bindingId:connection.bindingId,acceptanceId:connection.acceptanceId,
        owner:rootRunId,purpose:"run_tree",state:"provisional"},async()=>{
          await input.executionStore.admitProductRun(admission);
          admitted = await manager.admit(hostRunStartInput);
        });
    } else {
      await input.executionStore.admitProductRun(admission);
      admitted = await manager.admit(hostRunStartInput);
    }
  }
  if (input.executionStore) await input.inspection?.registerExecutionRecording(rootRunId, Boolean(input.recoveryAdmission), input.executionStore);
  if (conversationHandoff) input.inspection?.recordConversationHandoff(rootRunId, conversationHandoff, Boolean(input.recoveryAdmission));
  await activities.prepareActivation();
  let started = false;
  let releaseExecution: (() => void) | undefined;

  const wrap = (hostActiveRun: HostActiveRun<HelarcAgentOutput>): HelarcHostRunComposition => {
    const activeRun = createHelarcHostActiveRun(hostActiveRun, product.getProductProjection,
      product.subscribeProductProjection, product.getResponsePreviews, product.subscribeResponsePreviews, commandActions.processes,
      replyPrincipal,input.humanReplyAccess);
    return Object.freeze({activeRun, result: activeRun.wait().then(async(outcome): Promise<HelarcHostRunResult> => {await product.flushPresentation();return ({
      kind: "run_result", productRunId: input.productRunId, harnessRunId: outcome.runId, runResult: outcome.runResult,
      terminal: outcome.terminal, product: product.projectResult(outcome.runResult, enforcement),
      activity: product.getProductProjection().activity,
    });}).finally(() => releaseExecution?.())});
  };

  return Object.freeze({
    rootRunId,
    sessionId: input.sessionId,
    productRunId: input.productRunId,
    workspace: runWorkspace,
    identity: runContext.identity,
    restoreActivityResponsibilities():void {
      if(!input.recoveryAdmission)throw new Error("Original activity bindings are unavailable.");
      activities.activate("settle");
    },
    start(): HelarcHostRunComposition {
      if (started) {
        throw new Error("Prepared Helarc Host Run can be started only once.");
      }
      started = true;
      if (input.recoveryAdmission) throw new Error("A retained execution must use recover, not start.");
      releaseExecution = input.executionStore?.acquireRun(rootRunId);
      try {
        if (!admitted) throw new Error("Original execution admission has not been confirmed.");
        activities.activate();
        return wrap(admitted.activate());
      }
      catch (error) {releaseExecution?.(); throw error;}
    },
    async recover(intent: "continue" | "cancel" = "continue"): Promise<HelarcHostRunComposition> {
      if (started || !input.recoveryAdmission || !input.executionStore) throw new Error("Recovery admission is unavailable or already activated.");
      started = true;
      rootIdentityAllocated = true;
      releaseExecution = input.executionStore.acquireRun(rootRunId);
      try {
      const saved = await input.executionStore.readRunTree(rootRunId);
      if (!saved) {
        const resolution = await input.executionStore.resolveAdmission(rootRunId, input.productRunId);
        if (resolution.status !== "prepared") throw new Error("Original Run admission is unavailable or fenced closed.");
        rootIdentityAllocated = false;
        const recoveredAdmission = await manager.admit(hostRunStartInput);
        const retained = input.recoveryAdmission;
        const connection = retained.version === 4 ? retained.model.connection : retained.providerCredential;
        if (connection.kind === "connection") {
          if (!input.connectionRetention) throw new Error("provider_connection_custody_unavailable");
          await input.connectionRetention.recover(connection);
        }
        if (intent === "cancel") await recoveredAdmission.activeRun.cancel({origin:"user",reasonCode:"user_requested"});
        activities.activate(intent);
        return wrap(recoveredAdmission.activate());
      }
      for (const member of saved.members) {
        const runId = member.head.state.run.id;
        await commandActions.restoreRun(runId);
        product.recordRunLineage(runId, member.admission.lineage);
        product.recordRunInput(runId, member.admission.input, member.head.state.startedAt);
        for (const item of member.head.state.items) product.recordTranscript(createRunTranscriptRecord(item));
      }
      await product.flushPresentation();
      if(intent==="continue"&&reportPublisher)await input.executionStore.deliverPendingReportPurposes(rootRunId);
      activities.activate(intent);
      const host = await manager.recover({sessionId: input.sessionId, runId: rootRunId, taskId: input.task.id,
        startedAt: saved.commit.checkpoint.input.startedAt, enforcement,
        ...(intent === "cancel" ? {cancellation: {origin: "user" as const, reasonCode: "user_requested" as const}} : {}),
        bindings: {async resolve(member) {
          const definition = member.head.control.agentDefinition;
          const agent = [product.agent, product.delegatedAgent].find(candidate => candidate.id === definition.id && candidate.revision === definition.revision);
          if (!agent) throw new Error("Original Agent definition is unavailable.");
          return {agent, config: rebindConfiguration(member.admission.config, hostRunStartInput.runConfig)};
        }}});
      return wrap(host as HostActiveRun<HelarcAgentOutput>);
      } catch (error) {releaseExecution(); throw error;}
    },
  });
}

function sameBinding(a: unknown, b: unknown): boolean {
  const left = canonicalEncode("helarc.execution-binding.v1", a);
  const right = canonicalEncode("helarc.execution-binding.v1", b);
  return left.length === right.length && left.every((byte, index) => byte === right[index]);
}

function rebindConfiguration(saved: RetainedRunConfig, trusted: RunConfig): RunConfig {
  const reviewer = trusted.permissions.reviewer;
  if (saved.permissions.reviewer?.kind !== reviewer?.kind ||
      saved.permissions.reviewer?.kind === "user" && reviewer?.kind === "user" &&
        !sameBinding(saved.permissions.reviewer.receiptBinding ?? null, reviewer.receiptBinding ?? null) ||
      saved.permissions.reviewer?.kind === "auto_review" && (reviewer?.kind !== "auto_review" || saved.permissions.reviewer.bindingId !== reviewer.bindingId)) {
    throw new Error("Original approval reviewer is unavailable.");
  }
  return {...structuredClone(saved), permissions: {...structuredClone(saved.permissions), reviewer,
    sessionAuthority: saved.permissions.sessionAuthority === null ? null : {
      ...structuredClone(saved.permissions.sessionAuthority), port: trusted.permissions.sessionAuthority!.port},
    persistentPolicyAmendments: saved.permissions.persistentPolicyAmendments ? trusted.permissions.persistentPolicyAmendments : null}};
}

function createHelarcHostActiveRun(
  host: HostActiveRun<HelarcAgentOutput>,
  getProductProjection: () => HelarcProductRunProjection,
  subscribeProductProjection: (
    listener: HelarcProductRunProjectionListener,
  ) => () => void,
  getResponsePreviews: HelarcHostActiveRun["getResponsePreviews"],
  subscribeResponsePreviews: HelarcHostActiveRun["subscribeResponsePreviews"],
  processes: import("@agent-anything/helarc-local-environment/command").RunProcessManager,
  replyPrincipal: string|undefined,
  access: PrepareHelarcHostRunInput["humanReplyAccess"],
): HelarcHostActiveRun {
  return Object.freeze({
    sessionId: host.sessionId,
    runId: host.runId,
    getProjection: () => host.getProjection(),
    subscribe: (listener: Parameters<HostActiveRun["subscribe"]>[0]) =>
      host.subscribe(listener),
    submitInteraction:(input:Parameters<HostActiveRun["submitInteraction"]>[0])=>submitHelarcActiveReply(host,replyPrincipal,access,input),
    steer: (input: Parameters<HostActiveRun["steer"]>[0]) => host.steer(input),
    cancelDescendant: (input: Parameters<HostActiveRun["cancelDescendant"]>[0]) => host.cancelDescendant(input),
    resumeDescendant: (input: Parameters<HostActiveRun["resumeDescendant"]>[0]) =>
      host.resumeDescendant(input),
    cancel: (input: Parameters<HostActiveRun["cancel"]>[0]) => host.cancel(input),
    getStatus: () => host.getStatus(),
    wait: () => host.wait(),
    getResult: () => host.getResult(),
    getProductProjection,
    subscribeProductProjection,
    getResponsePreviews,
    subscribeResponsePreviews,
    readCommandOutput: (runId: string, executionId: string, cursor?: string) => processes.readOutput(runId, executionId, cursor),
  });
}

function createInvocationLocalActionRecordPort(): ActionRecordPort {
  let sequence = 0;
  const next = (phase: "pre" | "intent" | "attempt" | "retry" | "post"): string => {
    sequence += 1;
    return `helarc-action-${phase}-${sequence}`;
  };
  return Object.freeze({
    async recordPreparedAction() {
      return Object.freeze({recordId: next("pre")});
    },
    async recordPreEffect() {
      return Object.freeze({ recordId: next("pre") });
    },
    async recordDispatchIntent() {
      return Object.freeze({ recordId: next("intent") });
    },
    async recordAttemptResult() {
      return Object.freeze({ recordId: next("attempt") });
    },
    async recordRetry() {
      return Object.freeze({recordId: next("retry")});
    },
    async recordPostEffect() {
      return Object.freeze({ recordId: next("post") });
    },
  });
}

function createStopActionRetryPort(): ActionRetryDecisionPort {
  return Object.freeze({
    async decide() {
      return Object.freeze({
        status: "stop" as const,
        code: "helarc_action_retry_not_configured",
      });
    },
    async wait({ delayMs, interruption }: Parameters<ActionRetryDecisionPort["wait"]>[0]) {
      if (interruption.signal.aborted) return "interrupted" as const;
      if (delayMs === 0) return "elapsed" as const;
      return new Promise<"elapsed" | "interrupted">((resolve) => {
        const onAbort = () => {
          clearTimeout(timer);
          resolve("interrupted");
        };
        const timer = setTimeout(() => {
          interruption.signal.removeEventListener("abort", onAbort);
          resolve("elapsed");
        }, delayMs);
        interruption.signal.addEventListener("abort", onAbort, { once: true });
      });
    },
  });
}

function resolvePermissionWorkspaceRoots(
  workspace: WorkspaceSelection,
): Array<{ rootId: string; path: string }> {
  const roots = listSelectedWorkspaces(workspace).map((candidate) => ({
    rootId: candidate.id,
    path: requireWorkspacePath(candidate),
  }));
  if (roots.length === 0) {
    throw new TypeError("Helarc requires at least one permission workspace root.");
  }
  return roots;
}

function requireWorkspacePath(workspace: WorkspaceIdentity): string {
  if (workspace.rootRef === null || workspace.rootRef.trim().length === 0) {
    throw new TypeError(`Workspace '${workspace.id}' has no filesystem root.`);
  }
  return workspace.rootRef;
}

function assertSelectedSandboxProvider(
  enforcement: SandboxEnforcement,
  providers: readonly SandboxProvider[],
): void {
  if (enforcement === "disabled") return;
  if (!providers.some((provider) => provider.kind === enforcement)) {
    throw new TypeError(
      `Helarc '${enforcement}' enforcement requires a matching SandboxProvider.`,
    );
  }
}

function resolveHelarcRunLimits(input: HelarcHostRunLimitsInput | undefined): RunLimits {
  const value = {
    ...DEFAULT_HELARC_RUN_LIMITS,
    ...input,
    plan: { ...DEFAULT_HELARC_RUN_LIMITS.plan, ...input?.plan },
  };
  const fields: Array<keyof Omit<RunLimits, "plan">> = [
    "maxIterations", "maxActions", "maxConsecutiveActionFailures", "maxDurationMs",
    "maxPendingInteractions",
  ];
  for (const field of fields) {
    if (!Number.isSafeInteger(value[field]) || value[field] < 1 || value[field] > HARD_HELARC_RUN_LIMITS[field]) {
      throw new TypeError(`Helarc Run limit '${field}' is outside the admitted range.`);
    }
  }
  for (const field of ["maxSteps", "maxStepLength", "maxExplanationLength"] as const) {
    if (!Number.isSafeInteger(value.plan[field]) || value.plan[field] < 1 || value.plan[field] > HARD_HELARC_RUN_LIMITS.plan[field]) {
      throw new TypeError(`Helarc Plan limit '${field}' is outside the admitted range.`);
    }
  }
  return Object.freeze({
    ...value,
    plan: Object.freeze(value.plan),
  });
}

function resolveHelarcRunTreeLimits(
  input: HelarcHostRunTreeLimitsInput | undefined,
): RunTreeLimits {
  const value = { ...DEFAULT_HELARC_RUN_TREE_LIMITS, ...input };
  for (const field of [
    "maxTotalDescendantRuns",
    "maxActiveDescendantRuns",
    "maxDescendantDepth",
  ] as const) {
    if (
      !Number.isSafeInteger(value[field]) ||
      value[field] < 0 ||
      value[field] > HARD_HELARC_RUN_TREE_LIMITS[field]
    ) {
      throw new TypeError(
        `Helarc Run Tree limit '${field}' is outside the admitted range.`,
      );
    }
  }
  return Object.freeze(value);
}

function resolveHelarcRunTreeResources(
  runLimits: RunLimits,
  treeLimits: RunTreeLimits,
): import("@agent-anything/agent-runtime/execution-coordinator").RunTreeResourceEnvelope {
  const runCapacity = treeLimits.maxTotalDescendantRuns + 1;
  return Object.freeze({
    controllerTurns: Object.freeze({
      maximum: runLimits.maxIterations * runCapacity,
      minimumChildGrant: 1,
      enforcement: "hard" as const,
    }),
    actions: Object.freeze({
      maximum: runLimits.maxActions * runCapacity,
      minimumChildGrant: 1,
      enforcement: "hard" as const,
    }),
    modelInputTokens: Object.freeze({
      threshold: 2_000_000 * runCapacity,
      enforcement: "observational" as const,
    }),
    modelOutputTokens: Object.freeze({
      threshold: 500_000 * runCapacity,
      enforcement: "observational" as const,
    }),
    costUnits: Object.freeze({
      threshold: 2_000_000 * runCapacity,
      enforcement: "observational" as const,
    }),
    contextBytes: Object.freeze({
      maximum: 8_000_000 * runCapacity,
      minimumChildGrant: 1,
      enforcement: "hard" as const,
    }),
    resultBytes: Object.freeze({
      maximum: 2_000_000 * runCapacity,
      minimumChildGrant: 1,
      enforcement: "hard" as const,
    }),
  });
}
import { createHelarcFileSupport } from "../execution-storage/HelarcFileSupport.js";
import { createHelarcExecutionHandoff } from "../execution-storage/HelarcExecutionHandoff.js";
import {createHelarcMaterialHandoff} from "../execution-storage/HelarcMaterialHandoff.js";
