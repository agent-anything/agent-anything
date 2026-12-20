import { randomUUID } from "node:crypto";
import {validWorkInputBudget} from "../shared/HelarcWorkInputBudget.js";
import { persistenceFailureCode, type HelarcPersistenceDiagnostics, type HelarcPersistenceDiagnostic } from "./persistence/HelarcPersistenceDiagnostics.js";
import { AtomicFileError, isTransientFileAccessFailure, type AtomicFileWriteReport } from "./persistence/SerializedAtomicFile.js";
import { captureExecutionError } from "./diagnostics/ExecutionErrorDetails.js";
import { setTimeout as persistenceDelay } from "node:timers/promises";
import { reportExecutionFailure, type ExecutionDiagnosticSink } from "./diagnostics/HelarcExecutionDiagnostics.js";
import {measureExecutionAsync} from "./diagnostics/ExecutionPerformance.js";
import { restoreHelarcTerminalResult } from "./execution-storage/restoreHelarcTerminalResult.js";
import {HelarcHostRunRecovery} from "./run/HelarcHostRunRecovery.js";
import {openHelarcOriginalReply,type HelarcHumanReplyAccess} from "./run/HelarcOriginalReplyOwner.js";
import {modelInputValueDigest} from "@agent-anything/model-interaction/input";
import {receiveHelarcDormantReply} from "./run/HelarcDormantReply.js";
import {OPENAI_RESPONSES,OLLAMA_CHAT,DEEPSEEK_CHAT_COMPLETIONS} from "@agent-anything/model-interaction/protocol";
import type {ProviderConfiguration} from "../shared/ProviderConfiguration.js";
import type {HelarcNativeHostArrangement} from "./run/HelarcNativeHostArrangement.js";
import {ActivityHostUnavailableError} from "@agent-anything/agent-runtime/activity";
import {
  createDefaultHelarcInstructionSettings,
  snapshotHelarcInstructionSettings,
  createDefaultHelarcContextSettings,contextSettingsSnapshot,type HelarcContextSettings,
  snapshotHelarcProject,
  type HelarcProject,
  type HelarcProjectRef,
  type HelarcInstructionSettings,
} from "@agent-anything/helarc/configuration";
import {
  createHostCommandDispatcher,
  matchesHostReplyRequest,
  type HostOriginalInteraction,
  createHostRunStatusQueryHandler,
  type HostCommandDispatcher,
  type HostCommandKind,
  type HostCommandReceipt,
  type HostRunStatusQueryHandler,
  type HostRunStatusQueryReceipt,
} from "@agent-anything/host/transport";
import {
  createInMemoryHostPolicyAmendmentStore,
  createInMemoryHostSessionAuthorityStore,
} from "@agent-anything/host/authority";
import type {
  HostTerminalRunProjection,
} from "@agent-anything/host/projection";
import {
  createHelarcProviderProfile,
  type HelarcProviderProfile,
  type HelarcWorkspaceProfile,
} from "@agent-anything/helarc/configuration";
import {
  createHelarcMessage,
  createHelarcArtifact,
  createHelarcPersistedRun,
  createHelarcThread,
  deriveHelarcPersistedRunStatus,
  projectHelarcWorkspaceSelectionIdentity,
  type HelarcRunProjectionCommit,
  type HelarcRunStartCommit,
  type HelarcRunTerminalCommit,
  type HelarcArtifact,
  type HelarcArtifactCompleteness,
  type HelarcArtifactProducer,
  type HelarcArtifactRecordRef,
  type HelarcSafeValue,
  type HelarcMessage,
  type HelarcPersistedRunStatus,
  type HelarcThreadRecord,
  type HelarcThreadWorkspaceIdentity,
  type HelarcWorkContextError,
  type HelarcPersistedRun,
} from "@agent-anything/helarc/work-context";
import {
  createHelarcRunProjection,
  reduceHelarcRunProjection,
  type HelarcRunPermissionPreset,
  type HelarcRunProjection,
  type HelarcRunProjectionUpdate,
  type HelarcRunProviderRef,
} from "@agent-anything/helarc/run";
import {
  HelarcProviderCompatibilityError,
  type HelarcProductResult,
} from "@agent-anything/helarc/composition";
import {
  type HelarcTaskInputError,
} from "@agent-anything/helarc/task";
import type { RunInputItem } from "@agent-anything/agent-core/input";
import type { ContextManifestPersistencePort } from "@agent-anything/context/persistence";
import type { RunTranscriptPort } from "@agent-anything/agent-runtime/transcript";
import type { WorkspaceSelection } from "@agent-anything/workspace/selection";
import type { Provider } from "@agent-anything/model-interaction";
import { basename, isAbsolute, normalize } from "node:path";
import { CommandOutputRegistry } from "./workbench/CommandOutputRegistry.js";
import { HelarcWorkbenchQueries } from "./workbench/HelarcWorkbenchQueries.js";
import type { HelarcProductRunStartTarget } from "../shared/HelarcDesktopCommand.js";
import type { HelarcProviderProfileStoreError } from "./provider/HelarcProviderProfileStore.js";
import type { ProviderCredentialStoreError } from "./provider/ProviderCredentialStore.js";
import {
  createHelarcDesktopIdentityResolver,
  createHelarcDesktopWorkspaceResolver,
  prepareHelarcHostRun,
  prepareHelarcRunStart,
  type HelarcHostActiveRun,
  type HelarcHostRunResult,
} from "./run/index.js";
import {
  InMemoryHelarcThreadStore,
  type HelarcThreadStore,
  type HelarcThreadSummary,
} from "./thread/index.js";

export interface HelarcWorkspaceSnapshot {
  id: string;
  name: string;
  path: string;
}

export interface HelarcAcceptedTaskSnapshot {
  id: string;
  prompt: string;
}

export type HelarcProviderSnapshot =
  | {
      configured: true;
      nativeToolInteraction: { readonly supported: boolean };
      activeProfile: HelarcProviderProfile;
      profiles: HelarcProviderProfile[];
      error: null;
    }
  | {
      configured: false;
      nativeToolInteraction: { readonly supported: false };
      activeProfile: HelarcProviderProfile | null;
      profiles: HelarcProviderProfile[];
      error: HelarcMainError;
    };

export type HelarcMainSnapshotStatus =
  | "idle"
  | "workspace_selected"
  | "starting"
  | "running"
  | "suspended"
  | "cancelling"
  | "waiting_for_approval"
  | "completed"
  | "rejected"
  | "failed"
  | "cancelled";

export type HelarcThreadMessageRole =
  | "user"
  | "assistant"
  | "system"
  | "product";

export interface HelarcThreadMessageSnapshot {
  id: string;
  sequence: number;
  role: HelarcThreadMessageRole;
  content: string;
  createdAt: string;
  relatedRunIds: string[];
  relatedArtifactIds: string[];
  outputSource?: import("../shared/HelarcWorkbench.js").HelarcOutputSource;
}

export interface HelarcArtifactSnapshot {
  id: string;
  kind: HelarcArtifact["kind"];
  title: string;
  summary: string | null;
  createdAt: string;
  runId: string | null;
}

export interface HelarcActiveThreadSnapshot {
  projectId: string | null;
  id: string;
  title: string;
  status: "open" | "closed" | "archived";
  workspace: HelarcWorkspaceSnapshot;
  revision: number;
  messages: HelarcThreadMessageSnapshot[];
  artifacts: HelarcArtifactSnapshot[];
}

export interface HelarcThreadSummarySnapshot {
  projectId: string | null;
  id: string;
  title: string;
  status: "open" | "closed" | "archived";
  workspace: HelarcWorkspaceSnapshot;
  createdAt: string;
  updatedAt: string;
  latestRun: HelarcThreadLatestRunSnapshot | null;
}

export interface HelarcThreadLatestRunSnapshot {
  runId: string;
  status: HelarcPersistedRunStatus;
  startedAt: string;
  completedAt: string | null;
}

export interface HelarcMainSnapshot {
  activityRevision:number;
  execution: "idle" | "starting" | "active";
  projects: readonly HelarcProject[];
  selectedProjectId: string | null;
  status: HelarcMainSnapshotStatus;
  workspace: HelarcWorkspaceSnapshot | null;
  workspaceProfiles: HelarcWorkspaceProfile[];
  provider: HelarcProviderSnapshot;
  acceptedTask: HelarcAcceptedTaskSnapshot | null;
  activeThread: HelarcActiveThreadSnapshot | null;
  threadSummaries: HelarcThreadSummarySnapshot[];
  run: HelarcRunProjection | null;
  error: HelarcMainError | null;
}

export type HelarcMainErrorCode =
  | "project_invalid"
  | "provider_config_missing"
  | "provider_config_invalid"
  | "provider_not_available"
  | "run_execution_failed"
  | "run_persistence_failed"
  | "run_already_active"
  | "run_not_active"
  | "workspace_not_selected"
  | "workspace_path_required"
  | "workspace_path_not_absolute"
  | "workspace_path_not_found"
  | "workspace_path_not_directory"
  | "workspace_profile_not_found"
  | "workspace_profile_invalid"
  | "thread_not_selected"
  | "thread_selection_mismatch"
  | "thread_not_open"
  | "conversation_history_unavailable"
  | "thread_workspace_mismatch"
  | HelarcWorkContextError["code"]
  | ProviderCredentialStoreError["code"]
  | HelarcProviderProfileStoreError["code"]
  | "provider_profile_id_required"
  | "provider_profile_display_name_required"
  | "provider_profile_base_url_required"
  | "provider_profile_base_url_invalid"
  | "provider_profile_model_required"
  | "provider_profile_timeout_invalid"
  | "provider_profile_ollama_runtime_invalid"
  | "provider_profile_credential_status_invalid"
  | "provider_profile_kind_invalid"
  | "provider_profile_not_found"
  | "model_native_tool_interaction_unsupported"
  | HelarcTaskInputError["code"];

export interface HelarcMainError {
  code: HelarcMainErrorCode;
  message: string;
}

export interface StartHelarcRunInput {
  maxInputTokensPerGeneration?:number;
  taskText: string;
  target: HelarcProductRunStartTarget;
}

export type StartHelarcRunResult =
  | {
      ok: true;
      taskId: string;
      productRunId: string;
      threadId: string;
      snapshot: HelarcMainSnapshot;
    }
  | { ok: false; error: HelarcMainError; snapshot: HelarcMainSnapshot };

type HelarcRunStartCommitTarget =
  | {
      readonly kind: "create_thread";
      readonly threadId: string;
      readonly expectedThreadRevision: 0;
      readonly messageSequence: 1;
    }
  | {
      readonly kind: "existing_thread";
      readonly threadId: string;
      readonly expectedThreadRevision: number;
      readonly messageSequence: number;
    };

interface ResolvedHelarcRunStartTarget {
  readonly conversationSourceRunId: string | null;
  readonly project: HelarcProjectRef | null;
  readonly threadId: string;
  readonly startedAt: string;
  readonly workspaceProfileId: string;
  readonly additionalWorkspaceProfileIds: readonly string[];
  readonly workspaceProfiles: readonly HelarcWorkspaceProfile[];
  readonly inputItems: readonly RunInputItem[];
  readonly commitTarget: HelarcRunStartCommitTarget;
}

type ResolveHelarcRunStartTargetResult =
  | { readonly ok: true; readonly target: ResolvedHelarcRunStartTarget }
  | { readonly ok: false; readonly error: HelarcMainError };

export type OpenHelarcThreadResult =
  | { ok: true; snapshot: HelarcMainSnapshot }
  | { ok: false; error: HelarcMainError; snapshot: HelarcMainSnapshot };

export interface HelarcMainControllerInput {
  readonly humanReplyAccess?: HelarcHumanReplyAccess;
  readonly directActions?:import("./run/HelarcHostRunComposition.js").PrepareHelarcHostRunInput["directActions"];
  readonly retainedParticipants?:import("./run/HelarcHostRunComposition.js").PrepareHelarcHostRunInput["retainedParticipants"];
  readonly bindWorkPorts?:import("./run/HelarcHostRunComposition.js").PrepareHelarcHostRunInput["bindWorkPorts"];
  readonly workChangeParticipants?:import("./run/HelarcHostRunComposition.js").PrepareHelarcHostRunInput["workChangeParticipants"];
  readonly interactionReviewParticipant?:import("./run/HelarcHostRunComposition.js").PrepareHelarcHostRunInput["interactionReviewParticipant"];
  readonly answerDeliveryOwner?:import("./run/HelarcHostRunComposition.js").PrepareHelarcHostRunInput["answerDeliveryOwner"];
  readonly reportPublisher?:import("./run/HelarcHostRunComposition.js").PrepareHelarcHostRunInput["reportPublisher"];
  readonly childHistoryOwner?:import("./run/HelarcHostRunComposition.js").PrepareHelarcHostRunInput["childHistoryOwner"];
  readonly humanReceiptClock?: import("./run/HelarcHostRunComposition.js").PrepareHelarcHostRunInput["humanReceiptClock"];
  activityHost?:ReturnType<typeof import("./context/HelarcActivityHost.js").createHelarcActivityHost>;
  executionDiagnostics?: ExecutionDiagnosticSink;
  executionStore?: import("./execution-storage/HelarcExecutionStore.js").HelarcExecutionStore;
  recoverProvider?: (admission: import("./execution-storage/HelarcExecutionAdmission.js").HelarcExecutionAdmission) => Promise<Provider>;
  recoverNative?: (admission:import("./execution-storage/HelarcExecutionAdmission.js").HelarcNativeExecutionAdmission)=>Promise<HelarcNativeHostArrangement>;
  bindNativeRun?: (configuration:ProviderConfiguration,productRunId:string)=>Promise<HelarcNativeHostArrangement>;
  bindRunProvider?: (provider:Provider,profile:HelarcProviderProfile,productRunId:string)=>Promise<{provider:Provider;credential:import("./provider/HelarcRunProviderBinding.js").HelarcRunCredentialBinding}>;
  connectionRetention?: import("./provider/ProviderConnectionRetention.js").ProviderConnectionRetention;
  commandOutputDirectory: string;
  projects?: readonly HelarcProject[];
  responseDelivery?: "buffered" | "streaming";
  commandOutputRegistry?: CommandOutputRegistry;
  inspection?: import("./inspection/HelarcInspection.js").HelarcInspection;
  instructionSettings?: HelarcInstructionSettings;
  contextSettings?: HelarcContextSettings;
  provider?: Provider | null;
  providerConfigError?: (HelarcMainError & { missingKeys?: string[] }) | null;
  providerProfile?: HelarcProviderProfile | null;
  workspaceProfiles?: HelarcWorkspaceProfile[];
  threadSummaries?: HelarcThreadSummary[];
  threadStore?: HelarcThreadStore;
  persistenceDiagnostics?: HelarcPersistenceDiagnostics;
  contextManifestPersistence?: ContextManifestPersistencePort;
  runTranscriptPort?: RunTranscriptPort;
}

interface PendingRunProjection {
  readonly sequence: number;
  readonly projection: HelarcRunProjection;
  commit: HelarcRunProjectionCommit | null;
  attempts: number;
}

type DesktopActiveRunSlot =
  | { readonly kind: "empty" }
  | {
      readonly kind: "reserved";
      readonly token: symbol;
      readonly threadId: string;
      readonly productRunId: string;
    }
  | {
      readonly kind: "active";
      readonly token: symbol;
      readonly threadId: string;
      readonly productRunId: string;
      readonly handle: HelarcHostActiveRun;
      projectionSequence: number;
      pendingProjection: PendingRunProjection | null;
      retryWait: AbortController | null;
      firstFailedSequence: number | null;
      progressWriting: boolean;
      finishing: boolean;
      progressTail: Promise<void>;
      persistenceFailure: Error | null;
    };

export class HelarcMainController {
  private readonly activityHost:HelarcMainControllerInput["activityHost"];
  private readonly humanReceiptClock:HelarcMainControllerInput["humanReceiptClock"];
  private readonly directActions:HelarcMainControllerInput["directActions"];
  private readonly retainedParticipants:HelarcMainControllerInput["retainedParticipants"];
  private readonly bindWorkPorts:HelarcMainControllerInput["bindWorkPorts"];
  private readonly workChangeParticipants:HelarcMainControllerInput["workChangeParticipants"];
  private readonly interactionReviewParticipant:HelarcMainControllerInput["interactionReviewParticipant"];
  private readonly answerDeliveryOwner:HelarcMainControllerInput["answerDeliveryOwner"];
  private readonly reportPublisher:HelarcMainControllerInput["reportPublisher"];
  private readonly childHistoryOwner:HelarcMainControllerInput["childHistoryOwner"];
  private readonly humanReplyAccess:HelarcMainControllerInput["humanReplyAccess"];
  private readonly activityRecovery:import("./run/HelarcHostRunRecovery.js").HelarcHostRunRecovery|undefined;
  private readonly executionStore: HelarcMainControllerInput["executionStore"];
  private readonly executionDiagnostics: ExecutionDiagnosticSink | undefined;
  private readonly recoverProvider: HelarcMainControllerInput["recoverProvider"];
  private readonly bindRunProvider: HelarcMainControllerInput["bindRunProvider"];
  private readonly bindNativeRun:HelarcMainControllerInput["bindNativeRun"];
  private readonly connectionRetention: HelarcMainControllerInput["connectionRetention"];
  private readonly commandOutputDirectory: string;
  private readonly responseDelivery: "buffered" | "streaming";
  readonly workbench: HelarcWorkbenchQueries;
  private readonly commandOutputRegistry: CommandOutputRegistry;
  private readonly inspection: import("./inspection/HelarcInspection.js").HelarcInspection | undefined;
  private selectedWorkspace: HelarcWorkspaceSnapshot | null = null;
  private projects: readonly HelarcProject[] = [];
  private selectedProjectId: string | null = null;
  private acceptedTask: HelarcAcceptedTaskSnapshot | null = null;
  private runProjection: HelarcRunProjection | null = null;
  private lastError: HelarcMainError | null = null;
  private workspaceProfiles: HelarcWorkspaceProfile[] = [];
  private threadSummaries: HelarcThreadSummarySnapshot[] = [];
  private currentThreadRecord: HelarcThreadRecord | null = null;
  private readonly threadStore: HelarcThreadStore;
  private readonly persistenceDiagnostics: HelarcPersistenceDiagnostics | undefined;
  private readonly contextManifestPersistence:
    | ContextManifestPersistencePort
    | undefined;
  private readonly runTranscriptPort: RunTranscriptPort | undefined;
  private provider: HelarcProviderSnapshot;
  private providerInstance: Provider | null;
  private instructionSettings: HelarcInstructionSettings;
  private contextSettings:HelarcContextSettings;
  private inactiveStatus: "idle" | "workspace_selected" = "idle";
  private activeRunSlot: DesktopActiveRunSlot = { kind: "empty" };
  private readonly hostCommandDispatcher: HostCommandDispatcher =
    createHostCommandDispatcher({
      resolveActiveRun: (runId) => {
        const slot = this.activeRunSlot;
        return slot.kind === "active" && slot.handle.runId === runId
          ? slot.handle
          : null;
      },
      cancellationAttribution: {
        origin: "user",
        reasonCode: "user_requested",
      },
      steeringAttribution: {
        origin: "user",
        actorId: null,
      },
    });
  private readonly hostRunStatusQueryHandler: HostRunStatusQueryHandler =
    createHostRunStatusQueryHandler({
      resolveRun: (runId) => {
        const slot = this.activeRunSlot;
        return slot.kind === "active" && slot.handle.runId === runId
          ? slot.handle
          : null;
      },
    });
  private runProjectionUnsubscribers: Array<() => void> = [];
  private readonly sessionAuthorityStore = createInMemoryHostSessionAuthorityStore({
    maxRecords: 64,
  });
  private readonly policyAmendmentStore = createInMemoryHostPolicyAmendmentStore({
    maxRecords: 64,
  });
  private readonly snapshotSubscribers = new Set<(snapshot: HelarcMainSnapshot) => void>();
  private activityRevision=0;
  private activityUnsubscribe:(()=>void)|null=null;
  private activityPublishTimer:ReturnType<typeof setTimeout>|null=null;

  constructor(input: HelarcMainControllerInput) {
    this.humanReceiptClock=input.humanReceiptClock;
    this.directActions=input.directActions;
    this.retainedParticipants=input.retainedParticipants;this.bindWorkPorts=input.bindWorkPorts;
    this.workChangeParticipants=input.workChangeParticipants;
    this.interactionReviewParticipant=input.interactionReviewParticipant;
    this.reportPublisher=input.reportPublisher;this.answerDeliveryOwner=input.answerDeliveryOwner;
    this.childHistoryOwner=input.childHistoryOwner;
    this.humanReplyAccess=input.humanReplyAccess;
    this.activityHost=input.activityHost;
    this.executionStore = input.executionStore;
    this.executionDiagnostics = input.executionDiagnostics;
    this.recoverProvider = input.recoverProvider;
    this.bindRunProvider = input.bindRunProvider;
    this.bindNativeRun=input.bindNativeRun;
    this.connectionRetention = input.connectionRetention;
    this.persistenceDiagnostics = input.persistenceDiagnostics;
    this.commandOutputDirectory = input.commandOutputDirectory;
    this.responseDelivery = input.responseDelivery ?? "buffered";
    this.commandOutputRegistry = input.commandOutputRegistry ?? new CommandOutputRegistry();
    this.workbench = new HelarcWorkbenchQueries({
      loadThread: async threadId => this.currentThreadRecord?.thread.id === threadId ? this.currentThreadRecord : this.threadStore.loadThread(threadId),
      live: (threadId, productRunId) => {
        const slot = this.activeRunSlot;
        return slot.kind === "active" && slot.threadId === threadId && slot.productRunId === productRunId && this.runProjection
          ? { projection: this.runProjection, handle: slot.handle } : null;
      },
      outputs: this.commandOutputRegistry,
      activities:input.executionStore?async rootRunId=>await input.executionStore!.activityHandoffs.command({kind:"read_work_view",scopeId:`helarc-tree:${rootRunId}`,limit:64}) as
        import("@agent-anything/agent-runtime/activity").ActivityWorkView:undefined,
    });
    this.inspection = input.inspection;
    this.contextSettings=contextSettingsSnapshot(input.contextSettings??createDefaultHelarcContextSettings()).settings;
    this.instructionSettings = snapshotHelarcInstructionSettings(
      input.instructionSettings ?? createDefaultHelarcInstructionSettings(),
    );
    this.providerInstance = input.provider ?? null;
    this.workspaceProfiles = input.workspaceProfiles ?? [];
    this.projects = (input.projects ?? []).map(snapshotHelarcProject);
    this.threadSummaries = (input.threadSummaries ?? []).map(createThreadSummarySnapshot);
    this.threadStore = input.threadStore ?? new InMemoryHelarcThreadStore();
    this.contextManifestPersistence = input.contextManifestPersistence;
    this.runTranscriptPort = input.runTranscriptPort;
    this.provider = input.providerConfigError
      ? {
          configured: false,
          nativeToolInteraction: { supported: false },
          activeProfile: null,
          profiles: [],
          error: {
            code: input.providerConfigError.code,
            message: input.providerConfigError.message,
          },
        }
      : createConfiguredProviderSnapshot(input.providerProfile, this.providerInstance);
    if(input.activityHost){
      if(!input.executionStore||!input.recoverProvider)throw new TypeError("host_activity_recovery_ports_required");
      this.activityRecovery=new HelarcHostRunRecovery({activityHost:input.activityHost,executionStore:input.executionStore,
        humanReplyAccess:this.humanReplyAccess,
        humanReceiptClock:this.humanReceiptClock,
        directActions:this.directActions,
        retainedParticipants:this.retainedParticipants,bindWorkPorts:this.bindWorkPorts,
        workChangeParticipants:this.workChangeParticipants,interactionReviewParticipant:this.interactionReviewParticipant,
        reportPublisher:this.reportPublisher,answerDeliveryOwner:this.answerDeliveryOwner,
        childHistoryOwner:this.childHistoryOwner,
        connectionRetention:input.connectionRetention,
        recoverProvider:input.recoverProvider,recoverNative:input.recoverNative,commandOutputDirectory:this.commandOutputDirectory,inspection:this.inspection,
        contextManifestPersistence:this.contextManifestPersistence,runTranscriptPort:this.runTranscriptPort,
        sessionAuthorityPort:this.sessionAuthorityStore,persistentPolicyAmendments:this.policyAmendmentStore,
        retainCommandOutput:saved=>(runId,executionId,paths)=>this.commandOutputRegistry.register(
          {threadId:saved.sessionId,productRunId:saved.productRunId,runId},executionId,this.commandOutputDirectory,paths)});
      input.activityHost.setRecoveryResolver(id=>this.activityRecovery!.restoreScope(id));
    }
  }

  forgetRetiredNativeComposition(rootRunId:string):void {this.activityRecovery?.forgetRetired(rootRunId);}

  configureProvider(input: {
    profiles?: HelarcProviderProfile[];
    provider: Provider | null;
    profile: HelarcProviderProfile | null;
    error?: HelarcMainError | null;
  }): HelarcMainSnapshot {
    this.providerInstance = input.provider;
    this.provider = input.error
      ? {
          configured: false,
          nativeToolInteraction: { supported: false },
          activeProfile: input.profile,
          profiles: [],
          error: input.error,
        }
      : createConfiguredProviderSnapshot(input.profile, input.provider);
    if (input.profiles) this.provider = { ...this.provider, profiles: input.profiles };
    this.lastError = null;
    return this.publishSnapshot();
  }

  reportProviderError(message: string): HelarcMainSnapshot {
    this.lastError = { code: "provider_config_invalid", message };
    return this.publishSnapshot();
  }

  getSnapshot(): HelarcMainSnapshot {
    return {
      activityRevision:this.activityRevision,
      execution: this.activeRunSlot.kind === "reserved" ? "starting" : this.activeRunSlot.kind === "active" ? "active" : "idle",
      projects: this.projects,
      selectedProjectId: this.selectedProjectId,
      status: this.getCurrentStatus(),
      workspace: this.selectedWorkspace,
      workspaceProfiles: this.workspaceProfiles,
      provider: this.provider,
      acceptedTask: this.acceptedTask,
      activeThread: createActiveThreadSnapshot(this.currentThreadRecord),
      threadSummaries: this.threadSummaries,
      run: this.runProjection,
      error: this.lastError,
    };
  }

  getInstructionSettings() {
    return Object.freeze({ settings: this.instructionSettings, defaults: createDefaultHelarcInstructionSettings() });
  }
  getContextSettings() {return contextSettingsSnapshot(this.contextSettings);}
  configureContextSettings(settings:HelarcContextSettings) {this.contextSettings=contextSettingsSnapshot(settings).settings;return this.getContextSettings();}

  getModelConfiguration() {
    if (!this.providerInstance || !this.provider.configured) return null;
    return { provider: this.providerInstance, providerProfile: this.provider.activeProfile,
      instructionSettings: this.instructionSettings };
  }

  configureInstructions(settings: HelarcInstructionSettings) {
    this.instructionSettings = snapshotHelarcInstructionSettings(settings);
    return this.getInstructionSettings();
  }

  subscribeSnapshot(subscriber: (snapshot: HelarcMainSnapshot) => void): () => void {
    this.snapshotSubscribers.add(subscriber);
    if(!this.activityUnsubscribe&&this.executionStore)this.activityUnsubscribe=this.executionStore.onActivityChange(()=>{
      this.activityRevision++;
      if(!this.activityPublishTimer)this.activityPublishTimer=setTimeout(()=>{this.activityPublishTimer=null;this.publishSnapshot();},100);
    });
    return () => {
      this.snapshotSubscribers.delete(subscriber);
      if(!this.snapshotSubscribers.size){this.activityUnsubscribe?.();this.activityUnsubscribe=null;
        if(this.activityPublishTimer){clearTimeout(this.activityPublishTimer);this.activityPublishTimer=null;}}
    };
  }

  subscribeResponsePreviews(scope: import("../shared/HelarcWorkbench.js").WorkScope,
    listener: Parameters<HelarcHostActiveRun["subscribeResponsePreviews"]>[0]): (() => void) | null {
    const slot = this.activeRunSlot;
    if (slot.kind !== "active" || scope.threadId !== slot.threadId || scope.productRunId !== slot.productRunId) return null;
    return slot.handle.subscribeResponsePreviews(listener);
  }

  async remindOfInteraction(target:HostOriginalInteraction) {
    const slot=this.activeRunSlot,access=this.humanReplyAccess,threadId=this.currentThreadRecord?.thread.id;
    const unavailable={status:"not_available"} as const;
    if(!threadId||!access||slot.kind!=="active"||slot.threadId!==threadId)return unavailable;
    if(!await access.permits({threadId,actorId:access.actorId},target,"remind")||
      this.activeRunSlot!==slot||this.currentThreadRecord?.thread.id!==threadId)return unavailable;
    const original=slot.handle.getProjection().pendingInteractions.find(i=>i.runId===target.runId&&
      i.phase==="pending"&&matchesHostReplyRequest(i.request,target.request));
    if(!original)return unavailable;
    // Re-offer the current presentation. This is not a receipt from a human.
    this.publishSnapshot();return {status:"offered",request:original.request} as const;
  }

  async discoverOriginalInteractions(after:string|null=null,limit=32){
    const threadId=this.currentThreadRecord?.thread.id,access=this.humanReplyAccess,store=this.executionStore;
    const empty={items:[] as HostOriginalInteraction[],next:null};
    if(!threadId||!access||!store)return empty;
    const scope={threadId,actorId:access.actorId},items:HostOriginalInteraction[]=[];
    // Product-specific entitlement may be narrower than the original subject index.
    let cursor=after;
    for(;;){
      const page=await store.discoverOriginalReplies(scope,cursor,limit);
      for(const target of page.items)if(await access.permits(scope,target,"submit"))items.push(target);
      if(this.currentThreadRecord?.thread.id!==threadId||this.humanReplyAccess!==access)return empty;
      if(!page.next||items.length>limit)break;
      cursor=page.next;
    }
    for(const target of items)if(!await access.permits(scope,target,"submit"))return empty;
    if(this.currentThreadRecord?.thread.id!==threadId||this.humanReplyAccess!==access)return empty;
    const last=items[limit-1];
    return {items:items.slice(0,limit),next:items.length>limit&&last?modelInputValueDigest([last.runId,last.request]):null};
  }

  openInteractionReplyIngress() {
    const threadId=this.currentThreadRecord?.thread.id,access=this.humanReplyAccess;
    if(!threadId||!access||!this.executionStore)return null;
    const store=this.executionStore;
    return openHelarcOriginalReply({threadId,actorId:access.actorId},access,store,()=>{
      const slot=this.activeRunSlot;return slot.kind==="active"&&slot.threadId===threadId?slot.handle:null;
    },(scope,target,payload)=>receiveHelarcDormantReply(store,scope,target,payload,this.humanReceiptClock,this.inspection?.executionObserver));
  }

  async submitOriginalInteraction(candidate:unknown):Promise<Awaited<ReturnType<
    import("../shared/HelarcDesktopApi.js").HelarcDesktopApi["submitInteraction"]>>["receipt"]>{
    const ingress=this.openInteractionReplyIngress();
    if(!ingress)return {status:"not_available"};
    const outcome=await ingress.submit(candidate);
    if(outcome.status!=="recorded")return {status:outcome.status};
    const r=outcome.result;
    return r.status==="rejected"?{status:"rejected",code:r.code}:{status:r.status,receiptId:r.receipt.receiptId};
  }

  dispatchHostCommand(
    candidate: unknown,
    expectedKind: HostCommandKind,
  ): Promise<HostCommandReceipt> {
    return this.hostCommandDispatcher.dispatch(candidate, expectedKind);
  }

  queryRunStatus(candidate: unknown): HostRunStatusQueryReceipt {
    return this.hostRunStatusQueryHandler.query(candidate);
  }

  selectWorkspacePath(workspacePath: string): HelarcMainSnapshot {
    const normalizedPath = normalize(workspacePath.trim());
    if (normalizedPath.length === 0) {
      return this.fail("workspace_path_required", "Workspace path is required.");
    }

    if (!isAbsolute(normalizedPath)) {
      return this.fail("workspace_path_not_absolute", "Workspace path must be absolute.");
    }

    return this.selectWorkspace({
      id: "workspace",
      name: basename(normalizedPath) || normalizedPath,
      path: normalizedPath,
    });
  }

  setWorkspaceProfiles(profiles: readonly HelarcWorkspaceProfile[]): HelarcMainSnapshot {
    this.workspaceProfiles = [...profiles];
    return this.publishSnapshot();
  }

  setProjects(projects: readonly HelarcProject[]): HelarcMainSnapshot {
    this.projects = projects.map(snapshotHelarcProject);
    if (this.activeRunSlot.kind === "empty") this.refreshProjectWorkspace();
    return this.publishSnapshot();
  }

  selectProject(projectId: string): HelarcMainSnapshot {
    if (this.activeRunSlot.kind !== "empty") return this.fail("run_already_active", "Wait for the current work to finish before opening another conversation.");
    const project = this.projects.find((item) => item.id === projectId);
    const primary = this.workspaceProfiles.find((item) => item.id === project?.primaryProfileId);
    if (!project || !primary) return this.fail("project_invalid", "Project folders are unavailable.");
    return this.selectWorkspace({ id: primary.id, name: primary.displayName, path: primary.path }, project.id);
  }

  private refreshProjectWorkspace(): void {
    if (this.selectedProjectId === null) return;
    const project = this.projects.find((item) => item.id === this.selectedProjectId);
    const primary = this.workspaceProfiles.find((item) => item.id === project?.primaryProfileId);
    this.selectedWorkspace = primary ? { id: primary.id, name: primary.displayName, path: primary.path } : null;
    this.inactiveStatus = primary ? "workspace_selected" : "idle";
  }

  selectWorkspaceProfile(profile: HelarcWorkspaceProfile): HelarcMainSnapshot {
    this.workspaceProfiles = [
      profile,
      ...this.workspaceProfiles.filter((item) => item.id !== profile.id),
    ];
    return this.selectWorkspace({
      id: profile.id,
      name: profile.displayName,
      path: profile.path,
    });
  }

  failWorkspaceSelection(code: HelarcMainErrorCode, message: string): HelarcMainSnapshot {
    return this.fail(code, message);
  }

  private selectWorkspace(workspace: HelarcWorkspaceSnapshot, projectId: string | null = null): HelarcMainSnapshot {
    if (this.activeRunSlot.kind !== "empty") {
      return this.fail("run_already_active", "A Helarc Run is already active.");
    }
    this.selectedWorkspace = workspace;
    this.selectedProjectId = projectId;
    this.inactiveStatus = "workspace_selected";
    this.acceptedTask = null;
    this.runProjection = null;
    this.lastError = null;
    this.currentThreadRecord = null;
    this.detachRunProjectionSubscriptions();
    return this.publishSnapshot();
  }

  async startRun(input: StartHelarcRunInput, selection?: { provider: Provider; profile: HelarcProviderProfile }|{native:ProviderConfiguration}): Promise<StartHelarcRunResult> {
    if (!selection && !this.provider.configured) {
      const error = this.setError("provider_config_missing", this.provider.error.message);
      return { ok: false, error, snapshot: this.getSnapshot() };
    }

    if (!selection && !this.providerInstance) {
      const error = this.setError("provider_not_available", "Provider is not available.");
      return { ok: false, error, snapshot: this.getSnapshot() };
    }
    const native=selection&&"native" in selection?selection.native:null;
    const budget=input.maxInputTokensPerGeneration;
    if(budget!==undefined&&(!validWorkInputBudget(budget)||native?.protocol!=="openai.responses")){
      const error=this.setError("provider_config_invalid","This work input budget requires a positive token limit and a native Responses input counter.");
      return {ok:false,error,snapshot:this.getSnapshot()};
    }
    const providerInstance = selection&&"provider" in selection?selection.provider:this.providerInstance;
    const providerProfile = selection&&"profile" in selection?selection.profile:this.provider.activeProfile;
    const instructionSettings = this.instructionSettings;
    const contextSettings=this.contextSettings;

    if (!this.selectedWorkspace) {
      const error = this.setError("workspace_not_selected", "Choose a workspace before starting a task.");
      return { ok: false, error, snapshot: this.getSnapshot() };
    }

    if (this.activeRunSlot.kind !== "empty") {
      const error = this.setError("run_already_active", "A Helarc Run is already active.");
      return { ok: false, error, snapshot: this.getSnapshot() };
    }

    const taskId = `helarc-task-${randomUUID()}`;
    const runId = `helarc-run-${randomUUID()}`;
    const messageId = `helarc-message-${randomUUID()}`;
    const resolvedTarget = this.resolveRunStartTarget(
      input.target,
      new Date().toISOString(),
    );
    if (!resolvedTarget.ok) {
      const error = this.setError(
        resolvedTarget.error.code,
        resolvedTarget.error.message,
      );
      return { ok: false, error, snapshot: this.getSnapshot() };
    }
    const {
      additionalWorkspaceProfileIds,
      commitTarget,
      inputItems,
      startedAt,
      threadId,
      workspaceProfileId,
      workspaceProfiles,
      project,
      conversationSourceRunId,
    } = resolvedTarget.target;
    const preparedStart = prepareHelarcRunStart({
      runId,
      taskId,
      taskText: input.taskText,
      workspaceProfileId,
      additionalWorkspaceProfileIds,
      ...(native?{nativeModel:{configuration:{id:native.id,revision:native.revision},model:native.model,
        protocol:native.protocol==="openai.responses"?OPENAI_RESPONSES:native.protocol==="ollama.chat"?OLLAMA_CHAT:DEEPSEEK_CHAT_COMPLETIONS},
        displayName:native.name,endpointLabel:new URL(native.baseUrl).host}:{providerProfileId:providerProfile!.id,providerProfiles:[providerProfile!]}),
      workspaceProfiles,
      permissionPreset: "ask_for_approval",
      createdAt: startedAt,
      metadata: {
        product: "helarc",
        taskId,
      },
    });
    if (!preparedStart.ok) {
      const error = this.setError(
        preparedStart.error.code as HelarcMainErrorCode,
        preparedStart.error.message,
      );
      return { ok: false, error, snapshot: this.getSnapshot() };
    }

    const token = Symbol(runId);
    this.activeRunSlot = {
      kind: "reserved",
      token,
      threadId,
      productRunId: runId,
    };
    this.acceptedTask = null;
    this.runProjection = null;
    this.lastError = null;
    this.publishSnapshot();

    let startCommitted = false;
    try {
      const activityHost=this.activityHost,executionStore=this.executionStore;
      if(!activityHost||!executionStore)throw new Error("The application execution services are unavailable.");
      const boundNative=native?await this.bindNativeRun?.(native,runId):null;
      if(native&&!boundNative)throw new Error("The selected native execution arrangement is unavailable.");
      const boundProvider=native?null:await this.bindRunProvider?.(providerInstance!,providerProfile!,runId);
      const threadWorkspace = preparedStart.prepared.workspace;
      let startCommit: HelarcRunStartCommit | null = null;
      const preparedHostRun = await measureExecutionAsync(this.executionDiagnostics, "host.prepare", {threadId, productRunId: runId}, () => prepareHelarcHostRun({
        humanReplyAccess:this.humanReplyAccess,
        humanReceiptClock:this.humanReceiptClock,
        directActions:this.directActions,
        retainedParticipants:this.retainedParticipants,bindWorkPorts:this.bindWorkPorts,
        workChangeParticipants:this.workChangeParticipants,interactionReviewParticipant:this.interactionReviewParticipant,
        reportPublisher:this.reportPublisher,answerDeliveryOwner:this.answerDeliveryOwner,
        childHistoryOwner:this.childHistoryOwner,
        activityHost,
        createProductStart: runWorkspace => {
          const created = this.createRunStartCommit({project,messageId,taskId,
            taskText:preparedStart.prepared.task.input.prompt,runId,target:commitTarget,startedAt,
            threadWorkspace,runWorkspace,provider:preparedStart.prepared.provider,
            permissionPreset:preparedStart.prepared.run.permissionPreset});
          if(!created.ok)throw new TypeError(created.error.message);
          startCommit=created.commit;
          return created.commit;
        },
        executionStore,
        commandOutputDirectory: this.commandOutputDirectory,
        responseDelivery: this.responseDelivery,
        retainCommandOutput: async (harnessRunId, executionId, paths) => {
          await this.commandOutputRegistry.register({ threadId, productRunId: runId, runId: harnessRunId },
            executionId, this.commandOutputDirectory, paths);
        },
        instructionSettings,contextSettings,
        task: preparedStart.prepared.task,
        workspaceResolver: createHelarcDesktopWorkspaceResolver(threadWorkspace),
        workspaceSelection: {
          kind: "references",
          primaryRef: threadWorkspace.primary.profileId,
          additionalRefs: threadWorkspace.additional.map(
            (workspace) => workspace.profileId,
          ),
        },
        identityResolver: createHelarcDesktopIdentityResolver(),
        identitySelection: { kind: "anonymous" },
        productRunId: runId,
        sessionId: threadId,
        ...(boundNative?{native:boundNative,maxInputTokensPerGeneration:budget}:{provider:boundProvider?.provider??providerInstance!,providerProfile:providerProfile!,providerCredential:boundProvider?.credential}),
        connectionRetention: this.connectionRetention,
        contextManifestPersistence: this.contextManifestPersistence,
        runTranscriptPort: this.runTranscriptPort,
        inspection: this.inspection,
        inputItems,
        conversationSourceRunId: conversationSourceRunId ?? undefined,
        permissionPreset: preparedStart.prepared.run.permissionPreset,
        sessionAuthorityPort: this.sessionAuthorityStore,
        persistentPolicyAmendments: this.policyAmendmentStore,
      }));
      this.activityRecovery?.retain(preparedHostRun);
      if (!startCommit) throw new TypeError("Original product start is unavailable.");
      let committed: Awaited<ReturnType<HelarcThreadStore["commitRunStart"]>>;
      try {
        committed = await this.threadStore.commitRunStart(startCommit);
      } catch {
        throw new HelarcDesktopPersistenceError(
          "thread_store_write_failed",
          "Helarc could not persist the Run start.",
        );
      }
      if (committed.status === "rejected") {
        throw new HelarcDesktopPersistenceError(committed.code, committed.message);
      }
      startCommitted = true;
      this.recordReplacementRecovery(startCommit, 0, committed.persistence);
      this.currentThreadRecord = committed.aggregate.record;
      this.threadSummaries = upsertThreadSummarySnapshot(
        this.threadSummaries,
        createThreadSummarySnapshotFromRecord(committed.aggregate.record),
      );
      this.acceptedTask = {
        id: preparedStart.prepared.task.id,
        prompt: preparedStart.prepared.task.input.prompt,
      };

      const composition = preparedHostRun.start();
      this.attachActiveHostRun(
        token,
        threadId,
        runId,
        composition.activeRun,
      );
      void this.observeActiveRun(token, composition.result);
      return {
        ok: true,
        taskId: preparedStart.prepared.task.id,
        productRunId: runId,
        threadId,
        snapshot: this.getSnapshot(),
      };
    } catch (cause) {
      reportExecutionFailure(this.executionDiagnostics,"run_start",{threadId,productRunId:runId,startCommitted},cause);
      this.releaseActiveRunSlot(token);
      const persistenceFailure = cause instanceof HelarcDesktopPersistenceError;
      const admissionFailure = cause instanceof HelarcProviderCompatibilityError
        ? cause
        : null;
      const error = this.setError(
        persistenceFailure
          ? "run_persistence_failed"
          : admissionFailure !== null
            ? admissionFailure.code
            : "run_execution_failed",
        persistenceFailure
          ? "Helarc could not persist the Run start."
          : admissionFailure !== null
            ? admissionFailure.message
          : "Helarc could not start the Run.",
      );
      this.publishSnapshot();
      return { ok: false, error, snapshot: this.getSnapshot() };
    }
  }

  async listRecoverableWork(): Promise<readonly import("../shared/HelarcExecutionRecovery.js").HelarcRecoverableWork[]> {
    if (!this.executionStore) return [];
    const entries = await this.executionStore.discoverProductWork("undelivered");
    const active = this.activeRunSlot;
    const values:import("../shared/HelarcExecutionRecovery.js").HelarcRecoverableWork[]=entries.filter(entry => !entry.delivered &&
      !(active.kind !== "empty" && active.threadId === entry.sessionId && active.productRunId === entry.productRunId))
      .map(entry => ({id: entry.rootRunId, threadId: entry.sessionId,title:entry.title, revision: entry.revision,
        ...(entry.resumeLimitation?{resumeLimitation:entry.resumeLimitation}:{}),
        state: entry.terminal ? "delivery_pending" as const : entry.admitted?"interrupted" as const:"prepared" as const}));
    if(this.connectionRetention){
      let after="";
      do{
        const pins=await this.connectionRetention.pins(after,64);
        for(const pin of pins){
          if(pin.purpose!=="run_tree"||pin.state!=="provisional"||entries.some(entry=>entry.rootRunId===pin.owner)||
            active.kind!=="empty"&&active.productRunId===pin.acceptanceId)continue;
          const resolution=await this.executionStore.resolveAdmission(pin.owner,pin.acceptanceId);
          if(resolution.status==="unknown")values.push({id:pin.owner,threadId:null,title:"A previous start could not be confirmed.",
            revision:-2,state:"admission_unconfirmed"});
        }
        after=pins.length===64?pins.at(-1)!.id:"";
      }while(after);
    }
    return values;
  }

  async recoverWork(request: import("../shared/HelarcExecutionRecovery.js").HelarcRecoverWorkInput): Promise<import("../shared/HelarcExecutionRecovery.js").HelarcRecoverWorkResult> {
    if (!this.executionStore) return {ok: false, message: "Execution recovery is unavailable."};
    if (!request || typeof request.id !== "string" || !Number.isSafeInteger(request.revision) ||
        !["continue", "cancel"].includes(request.intent)) return {ok: false, message: "Invalid recovery request."};
    if(request.revision===-2){
      if(request.intent!=="cancel"||!this.connectionRetention)return {ok:false,message:"The original start is unconfirmed; it cannot be resumed as new work."};
      let after="";
      do{
        const pins=await this.connectionRetention.pins(after,64);
        const pin=pins.find(value=>value.purpose==="run_tree"&&value.owner===request.id&&value.state==="provisional");
        if(pin){
          if(this.activeRunSlot.kind!=="empty"&&this.activeRunSlot.productRunId===pin.acceptanceId)return {ok:false,message:"This start is still active."};
          const closed=await this.executionStore.closeAdmission(pin.owner,pin.acceptanceId);
          if(closed.status!=="closed")return {ok:false,message:"The original execution was accepted. Reload its recovery entry."};
          await this.connectionRetention.reconcile(pin);
          this.publishSnapshot();return {ok:true};
        }
        after=pins.length===64?pins.at(-1)!.id:"";
      }while(after);
      return {ok:false,message:"Original start custody changed; reload its recovery entry."};
    }
    const entry = (await this.executionStore.listProductRuns(request.id)).find(item => !item.delivered);
    if (!entry || entry.revision !== request.revision) return {ok: false, message: "Retained execution changed; reload its recovery entry."};
    const saved = entry.admission;
    if (!entry.admitted && request.intent === "cancel") {
      if(this.activeRunSlot.kind!=="empty"&&this.activeRunSlot.productRunId===saved.productRunId)return {ok:false,message:"This start is still active."};
      const closed=await this.executionStore.closeAdmission(saved.rootRunId,saved.productRunId);
      if(closed.status==="closed") {
        const connection=saved.version===4?saved.model.connection:saved.providerCredential;
        if(connection.kind==="connection")await this.connectionRetention?.reconcile({id:connection.pinId,bindingId:connection.bindingId,
          acceptanceId:connection.acceptanceId,owner:saved.rootRunId,purpose:"run_tree",state:"provisional"});
        this.publishSnapshot();
        return {ok:true};
      }
    }
    if (this.activeRunSlot.kind !== "empty") return {ok: false, message: "Wait for current work to settle."};
    // Replay the original product delivery, not a new user message or a new Run.
    if(saved.productStart){
      const existing=await this.threadStore.loadThread(saved.sessionId);
      if(!existing?.runs.some(run=>run.id===saved.productRunId)){
        const receipt=await this.threadStore.commitRunStart(saved.productStart);
        if(receipt.status==="rejected")return {ok:false,message:receipt.message};
        this.threadSummaries=upsertThreadSummarySnapshot(this.threadSummaries,createThreadSummarySnapshotFromRecord(receipt.aggregate.record));
      }
    }
    const opened = await this.openThread(saved.sessionId);
    if (!opened.ok) return {ok: false, message: opened.error.message};
    if (this.activeRunSlot.kind !== "empty") return {ok: false, message: "Another execution started."};
    const record = this.currentThreadRecord;
    const retainedRun = record?.runs.find(run => run.id === saved.productRunId);
    if (!retainedRun) return {ok: false, message: "Original conversation work is unavailable."};
    if (entry.terminal && retainedRun.terminal) {
      await this.executionStore.commitProductDelivery(saved.rootRunId);
      this.recordPersistenceDiagnostic({operation: "run_terminal", outcome: "recovered",
        threadId: saved.sessionId, runId: saved.productRunId, commitId: `helarc-terminal-${saved.productRunId}`,
        projectionSequence: retainedRun.projectionSequence, expectedRevision: record!.thread.revision,
        occurredAt: new Date().toISOString(), code: "product_delivery_recovered"});
      return {ok: true};
    }
    const token = Symbol(saved.productRunId);
    this.activeRunSlot = {kind: "reserved", token, threadId: saved.sessionId, productRunId: saved.productRunId};
    this.lastError = null;
    this.publishSnapshot();
    try {
      if (entry.terminal) {
        const release = this.executionStore.acquireRun(saved.rootRunId);
        try {
          const records = await this.executionStore.readRunTree(saved.rootRunId);
          if (!records) throw new Error("Original Run Tree admission is unavailable.");
          const restored = restoreHelarcTerminalResult(saved, records);
          await this.persistWorkContextTerminal(restored);
          await this.executionStore.commitProductDelivery(saved.rootRunId);
          this.recordPersistenceDiagnostic({operation: "run_terminal", outcome: "recovered",
            threadId: saved.sessionId, runId: saved.productRunId, commitId: `helarc-terminal-${saved.productRunId}`,
            projectionSequence: retainedRun.projectionSequence, expectedRevision: record!.thread.revision,
            occurredAt: new Date().toISOString(), code: "terminal_delivery_recovered"});
          this.inspection?.recordRecoveredDelivery({runId: saved.rootRunId, threadId: saved.sessionId,
            productRunId: saved.productRunId, checkpointId: records.commit.id,
            checkpointRevision: records.commit.revision, completedAt: restored.runResult.completedAt});
        } finally {release();}
        this.releaseActiveRunSlot(token);
        this.publishSnapshot();
        return {ok: true};
      }
      const recovery=this.activityRecovery;
      if (!recovery) throw new Error("Original application execution bindings are unavailable.");
      const recoveryContext = {threadId: saved.sessionId, productRunId: saved.productRunId, runId: saved.rootRunId};
      const prepared = await measureExecutionAsync(this.executionDiagnostics, "host.prepare_recovery", recoveryContext, () => recovery.prepare(saved.rootRunId));
      const composition = await measureExecutionAsync(this.executionDiagnostics, "host.recover", recoveryContext, () => prepared.recover(request.intent));
      this.acceptedTask = {id: saved.task.id, prompt: saved.task.input.prompt};
      this.attachActiveHostRun(token, saved.sessionId, saved.productRunId, composition.activeRun);
      void this.observeActiveRun(token, composition.result);
      return {ok: true};
    } catch (cause) {
      this.releaseActiveRunSlot(token);
      const message = cause instanceof Error ? cause.message : "Execution recovery could not be confirmed.";
      this.setError("run_execution_failed", message);
      this.publishSnapshot();
      return {ok: false, message};
    }
  }

  async openThread(threadId: string): Promise<OpenHelarcThreadResult> {
    const normalizedThreadId = threadId.trim();
    const slot = this.activeRunSlot;
    if (slot.kind !== "empty" && slot.threadId !== normalizedThreadId) {
      const error = this.setError(
        "run_already_active",
        "A different Helarc Thread is active.",
      );
      return { ok: false, error, snapshot: this.getSnapshot() };
    }
    const record = await this.threadStore.loadThread(normalizedThreadId);
    if (record === null) {
      const error = this.setError("thread_record_invalid", "Thread was not found.");
      return { ok: false, error, snapshot: this.getSnapshot() };
    }
    if (slot.kind === "empty") {
      this.acceptedTask = null;
      this.runProjection = null;
      this.detachRunProjectionSubscriptions();
    }
    this.currentThreadRecord = record;
    this.selectedProjectId = record.thread.projectId;
    const primaryWorkspace = record.thread.workspace.primary;
    if (slot.kind === "empty") {
      this.selectedWorkspace = {
        id: primaryWorkspace.profileId,
        name: primaryWorkspace.displayName,
        path: primaryWorkspace.path,
      };
      this.refreshProjectWorkspace();
    }
    this.inactiveStatus = "workspace_selected";
    this.lastError = null;
    return { ok: true, snapshot: this.publishSnapshot() };
  }

  private resolveRunStartTarget(
    target: HelarcProductRunStartTarget,
    requestedStartedAt: string,
  ): ResolveHelarcRunStartTargetResult {
    const selectedWorkspace = this.selectedWorkspace;
    if (selectedWorkspace === null) {
      return rejectRunStartTarget(
        "workspace_not_selected",
        "Choose a workspace before starting a task.",
      );
    }

    const project = this.projects.find((item) => item.id === this.selectedProjectId) ?? null;
    if (this.selectedProjectId !== null && project === null) return rejectRunStartTarget("project_invalid", "Project was not found.");
    const projectProfiles = project === null ? [] : [project.primaryProfileId, ...project.additionalProfileIds]
      .map((id) => this.workspaceProfiles.find((profile) => profile.id === id));
    if (projectProfiles.some((profile) => !profile)) return rejectRunStartTarget("project_invalid", "Project folders are unavailable.");
    const capturedProfiles = projectProfiles as HelarcWorkspaceProfile[];
    const projectRef = project === null ? null : Object.freeze({ id: project.id, revision: project.revision });

    if (target.kind === "new_thread") {
      const threadId = `helarc-thread-${randomUUID()}`;
      const workspaceProfile = this.workspaceProfiles.find(
        (profile) =>
          profile.id === selectedWorkspace.id &&
          profile.displayName === selectedWorkspace.name &&
          profile.path === selectedWorkspace.path,
      ) ?? {
        id: selectedWorkspace.id,
        displayName: selectedWorkspace.name,
        path: selectedWorkspace.path,
        lastOpenedAt: requestedStartedAt,
        trustState: "trusted" as const,
      };
      return {
        ok: true,
        target: {
          conversationSourceRunId: null,
          project: projectRef,
          threadId,
          startedAt: requestedStartedAt,
          workspaceProfileId: project?.primaryProfileId ?? workspaceProfile.id,
          additionalWorkspaceProfileIds: project?.additionalProfileIds ?? [],
          workspaceProfiles: project ? capturedProfiles : [workspaceProfile],
          inputItems: [],
          commitTarget: {
            kind: "create_thread",
            threadId,
            expectedThreadRevision: 0,
            messageSequence: 1,
          },
        },
      };
    }

    const record = this.currentThreadRecord;
    if (record === null) {
      return rejectRunStartTarget(
        "thread_not_selected",
        "Open the Thread before continuing it.",
      );
    }
    if (target.threadId !== record.thread.id) {
      return rejectRunStartTarget(
        "thread_selection_mismatch",
        "The continued Thread does not match the selected Thread.",
      );
    }
    if (record.thread.status !== "open") {
      return rejectRunStartTarget(
        "thread_not_open",
        "Only an open Thread can be continued.",
      );
    }
    if (record.thread.projectId !== this.selectedProjectId) return rejectRunStartTarget("project_invalid", "Conversation and Project do not match.");

    const primary = record.thread.workspace.primary;
    if (project === null && (
      selectedWorkspace.id !== primary.profileId ||
      selectedWorkspace.name !== primary.displayName ||
      selectedWorkspace.path !== primary.path
    )) {
      return rejectRunStartTarget(
        "thread_workspace_mismatch",
        "The selected Workspace does not match the continued Thread.",
      );
    }

    const startedAt = maxIsoDateTime(requestedStartedAt, record.thread.updatedAt);
    const workspaceProfiles: HelarcWorkspaceProfile[] = [];
    for (const workspace of project === null ? [
      record.thread.workspace.primary,
      ...record.thread.workspace.additional,
    ] : []) {
      const currentProfile = this.workspaceProfiles.find(
        (profile) => profile.id === workspace.profileId,
      );
      if (
        currentProfile !== undefined &&
        (
          currentProfile.displayName !== workspace.displayName ||
          currentProfile.path !== workspace.path
        )
      ) {
        return rejectRunStartTarget(
          "thread_workspace_mismatch",
          "A continued Thread Workspace reference no longer matches its profile.",
        );
      }
      workspaceProfiles.push(currentProfile ?? {
        id: workspace.profileId,
        displayName: workspace.displayName,
        path: workspace.path,
        lastOpenedAt: startedAt,
        trustState: "trusted",
      });
    }

    const sourceRun = record.runs.find(run => run.id === record.thread.latestRunId);
    if (!sourceRun?.harnessRunId) return rejectRunStartTarget("conversation_history_unavailable", "The conversation's execution history is unavailable.");

    return {
      ok: true,
      target: {
        conversationSourceRunId: sourceRun.harnessRunId,
        project: projectRef,
        threadId: record.thread.id,
        startedAt,
        workspaceProfileId: project?.primaryProfileId ?? primary.profileId,
        additionalWorkspaceProfileIds: project?.additionalProfileIds ?? record.thread.workspace.additional.map(
          (workspace) => workspace.profileId,
        ),
        workspaceProfiles: project ? capturedProfiles : workspaceProfiles,
        inputItems: [],
        commitTarget: {
          kind: "existing_thread",
          threadId: record.thread.id,
          expectedThreadRevision: record.thread.revision,
          messageSequence: record.messages.length + 1,
        },
      },
    };
  }

  private fail(code: HelarcMainErrorCode, message: string): HelarcMainSnapshot {
    this.setError(code, message);
    return this.getSnapshot();
  }

  private setError(code: HelarcMainErrorCode, message: string): HelarcMainError {
    const error = { code, message };
    this.lastError = error;
    return error;
  }

  private async observeActiveRun(
    token: symbol,
    result: Promise<HelarcHostRunResult>,
  ): Promise<void> {
    let outcome: HelarcHostRunResult;
    try {
      outcome = await result;
    } catch (error) {
      const failedSlot = this.activeRunSlot;
      if (failedSlot.kind !== "active" || failedSlot.token !== token) return;
      const hostInterrupted=error instanceof ActivityHostUnavailableError;
      reportExecutionFailure(this.executionDiagnostics, hostInterrupted?"active_run_host_interrupted":"active_run_rejected", {
        threadId: failedSlot.threadId, productRunId: failedSlot.productRunId,
        runId: failedSlot.handle.runId, runRevision: this.runProjection?.host.runRevision ?? null,
        lastObservedStatus: this.runProjection?.host.status ?? null,
        projectionSequence: failedSlot.projectionSequence,
      }, error);
      failedSlot.finishing = true;
      failedSlot.pendingProjection = null;
      failedSlot.retryWait?.abort();
      await measureExecutionAsync(this.executionDiagnostics, "host.failed_projection_drain",
        {runId: failedSlot.handle.runId, threadId: failedSlot.threadId}, () => failedSlot.progressTail);
      if(!hostInterrupted||error.reason==="failed")this.lastError = {
        code: "run_execution_failed",
        message: "Helarc could not settle the active Run.",
      };
      this.releaseActiveRunSlot(token);
      this.publishSnapshot();
      return;
    }
    const slot = this.activeRunSlot;
    if (slot.kind !== "active" || slot.token !== token) return;
    slot.finishing = true;
    slot.pendingProjection = null;
    slot.retryWait?.abort();
    const terminalContext = {runId: slot.handle.runId, threadId: slot.threadId, productRunId: slot.productRunId};
    await measureExecutionAsync(this.executionDiagnostics, "host.final_projection_drain", terminalContext, () => slot.progressTail);

    if (outcome.product.status === "failed") {
      const firstError = outcome.product.output.safeErrors[0];
      if (firstError) {
        this.lastError = {
          code: firstError.code as HelarcMainErrorCode,
          message: firstError.message,
        };
      }
    }

    try {
      await measureExecutionAsync(this.executionDiagnostics, "host.terminal_persistence", terminalContext, () => this.persistWorkContextTerminal(outcome));
      await measureExecutionAsync(this.executionDiagnostics, "host.result_delivery", terminalContext,
        async () => {await this.executionStore?.commitProductDelivery(outcome.harnessRunId);});
      this.markProjectionPersistenceRecovered(slot, "run_terminal", slot.projectionSequence);
    } catch (cause) {
      this.recordPersistenceFailure(slot, "run_terminal", cause);
      this.lastError = {
        code: "run_persistence_failed",
        message: "Helarc could not persist the terminal Run state.",
      };
    }
    this.releaseActiveRunSlot(token);
    this.publishSnapshot();
  }

  private attachActiveHostRun(
    token: symbol,
    threadId: string,
    productRunId: string,
    activeRun: HelarcHostActiveRun,
  ): void {
    const reservation = this.activeRunSlot;
    if (reservation.kind !== "reserved" || reservation.token !== token ||
      reservation.productRunId !== productRunId ||
      reservation.threadId !== threadId) {
      throw new Error("Helarc active Run reservation does not match the prepared launch.");
    }
    this.detachRunProjectionSubscriptions();
    this.activeRunSlot = {
      kind: "active",
      token,
      threadId,
      productRunId,
      handle: activeRun,
      projectionSequence: this.currentThreadRecord?.runs.find(run => run.id === productRunId)?.projectionSequence ?? 0,
      pendingProjection: null,
      progressWriting: false,
      finishing: false,
      progressTail: Promise.resolve(),
      persistenceFailure: null,
      retryWait: null,
      firstFailedSequence: null,
    };
    this.runProjection = createHelarcRunProjection({
      host: activeRun.getProjection(),
      product: activeRun.getProductProjection(),
    });
    this.runProjectionUnsubscribers = [
      activeRun.subscribe((projection) => {
        this.applyRunProjectionUpdate({ kind: "host", projection });
      }),
      activeRun.subscribeProductProjection((projection) => {
        this.applyRunProjectionUpdate({ kind: "product", projection });
      }),
    ];
    this.publishSnapshot();
  }

  private applyRunProjectionUpdate(update: HelarcRunProjectionUpdate): void {
    const current = this.runProjection;
    if (current === null) return;
    const reduction = reduceHelarcRunProjection(current, update);
    if (reduction.status !== "applied") return;
    this.runProjection = reduction.projection;
    const slot = this.activeRunSlot;
    if (slot.kind === "active" && reduction.projection.host.terminal === null &&
      reduction.projection.product.result === null) {
      this.enqueueRunProjection(slot, reduction.projection);
    }
    this.publishSnapshot();
  }

  private enqueueRunProjection(
    slot: Extract<DesktopActiveRunSlot, { kind: "active" }>,
    projection: HelarcRunProjection,
  ): void {
    if (slot.finishing) return;
    slot.projectionSequence += 1;
    slot.pendingProjection = { sequence: slot.projectionSequence, projection, commit: null, attempts: 0 };
    slot.retryWait?.abort();
    if (slot.progressWriting) return;
    slot.progressWriting = true;
    slot.progressTail = Promise.resolve().then(async () => {
      try {
        while (slot.pendingProjection !== null && !slot.finishing) {
          const pending = slot.pendingProjection;
          slot.pendingProjection = null;
          pending.attempts += 1;
          try {
            await this.persistRunProjection(slot, pending);
            if (slot.pendingProjection === null) this.markProjectionPersistenceRecovered(slot, "run_projection", pending.sequence);
          } catch (cause) {
            slot.persistenceFailure = cause instanceof Error ? cause : new Error("Run projection persistence failed.");
            slot.firstFailedSequence ??= pending.sequence;
            this.recordPersistenceFailure(slot, "run_projection", cause, pending.sequence, pending.attempts, pending.commit ?? undefined);
            this.lastError = { code: "run_persistence_failed", message: "Helarc could not persist the Run projection." };
            this.publishSnapshot();
            if (slot.finishing) break;
            // A newer full snapshot supersedes this unsaved projection, never the reverse.
            if (slot.pendingProjection !== null) continue;
            slot.pendingProjection = pending;
            const wait = [250, 1000][pending.attempts - 1];
            if (!isTransientFileAccessFailure(cause) || wait === undefined) break;
            const retryWait = new AbortController();
            slot.retryWait = retryWait;
            try { await persistenceDelay(wait, undefined, { signal: retryWait.signal }); }
            catch (error) { if (!retryWait.signal.aborted) throw error; }
            finally { slot.retryWait = null; }
          }
        }
      } finally { slot.progressWriting = false; }
    });
  }

  private async persistRunProjection(
    slot: Extract<DesktopActiveRunSlot, { kind: "active" }>,
    pending: PendingRunProjection,
  ): Promise<void> {
    const { sequence: projectionSequence, projection } = pending;
    const expectedThreadRevision = this.currentThreadRecord?.thread.revision ?? 0;
    const currentRun = this.currentThreadRecord?.runs.find(
      (run) => run.id === slot.productRunId,
    );
    const recordedAt = maxIsoDateTime(
      currentRun?.updatedAt ?? new Date().toISOString(),
      new Date().toISOString(),
    );
    const commit: HelarcRunProjectionCommit = pending.commit ?? {
      kind: "run_projection",
      commitId: `helarc-projection-${slot.productRunId}-${projectionSequence}`,
      threadId: slot.threadId,
      runId: slot.productRunId,
      committedAt: recordedAt,
      expectedThreadRevision,
      projectionSequence,
      projection: {
        recordedAt,
        host: projection.host,
        product: projection.product,
      },
    };
    pending.commit = commit;
    const result = await this.threadStore.commitRunProjection(commit);
    if (result.status === "rejected") throw new HelarcDesktopPersistenceError(result.code, result.message);
    this.currentThreadRecord = result.aggregate.record;
    this.recordReplacementRecovery(commit, projectionSequence, result.persistence);
  }

  private recordPersistenceFailure(
    slot: Extract<DesktopActiveRunSlot, { kind: "active" }>,
    operation: "run_projection" | "run_terminal",
    cause: unknown,
    projectionSequence = slot.projectionSequence,
    attempt = 1,
    commit?: HelarcRunProjectionCommit,
  ): void {
    const diagnostic = {
      operation, threadId: slot.threadId, runId: slot.productRunId,
      projectionSequence,
      expectedRevision: commit?.expectedThreadRevision ?? this.currentThreadRecord?.thread.revision ?? 0,
      occurredAt: new Date().toISOString(),
      code: cause instanceof HelarcDesktopPersistenceError ? cause.persistenceCode : persistenceFailureCode(cause),
      outcome: "failed" as const, attempt,
      commitId: commit?.commitId ?? (operation === "run_terminal" ? `helarc-terminal-${slot.productRunId}` : undefined),
      firstFailedSequence: slot.firstFailedSequence ?? projectionSequence,
      error: captureExecutionError(cause),
      writeReport: cause instanceof AtomicFileError ? cause.writeReport : undefined,
    };
    console.error("Helarc persistence failed.", { operation, projectionSequence, code: diagnostic.code });
    this.recordPersistenceDiagnostic(diagnostic);
  }

  private recordPersistenceDiagnostic(diagnostic: HelarcPersistenceDiagnostic): void {
    try {
      void this.persistenceDiagnostics?.record(diagnostic).catch(() => {});
    } catch { /* Diagnostic sink failure cannot change a data commit's outcome. */ }
  }

  private recordReplacementRecovery(
    commit: HelarcRunStartCommit | HelarcRunProjectionCommit | HelarcRunTerminalCommit,
    projectionSequence: number,
    writeReport?: AtomicFileWriteReport,
  ): void {
    if (!writeReport || writeReport.replacementAttempts < 2) return;
    this.recordPersistenceDiagnostic({ operation: commit.kind, outcome: "replacement_recovered",
      threadId: commit.threadId, runId: commit.runId, projectionSequence,
      commitId: commit.commitId, expectedRevision: commit.expectedThreadRevision,
      occurredAt: new Date().toISOString(), code: "persistence_recovered", writeReport });
  }

  private markProjectionPersistenceRecovered(
    slot: Extract<DesktopActiveRunSlot, {kind: "active"}>,
    operation: "run_projection" | "run_terminal",
    projectionSequence: number,
  ): void {
    if (slot.persistenceFailure === null) return;
    this.recordPersistenceDiagnostic({ operation, outcome: "recovered", threadId: slot.threadId,
      runId: slot.productRunId, projectionSequence, firstFailedSequence: slot.firstFailedSequence ?? projectionSequence,
      expectedRevision: this.currentThreadRecord?.thread.revision ?? 0,
      occurredAt: new Date().toISOString(), code: "persistence_recovered" });
    slot.persistenceFailure = null;
    slot.firstFailedSequence = null;
    if (this.lastError?.code === "run_persistence_failed") this.lastError = null;
    this.publishSnapshot();
  }

  private releaseActiveRunSlot(token: symbol): void {
    if (this.activeRunSlot.kind === "empty" || this.activeRunSlot.token !== token) return;
    this.detachRunProjectionSubscriptions();
    this.activeRunSlot = { kind: "empty" };
    this.refreshProjectWorkspace();
  }

  private detachRunProjectionSubscriptions(): void {
    for (const unsubscribe of this.runProjectionUnsubscribers) {
      unsubscribe();
    }
    this.runProjectionUnsubscribers = [];
  }

  private getCurrentStatus(): HelarcMainSnapshotStatus {
    if (this.activeRunSlot.kind === "reserved") return "starting";
    if (this.runProjection !== null && (this.activeRunSlot.kind === "active" || this.runProjection.display.terminal)) {
      return this.runProjection.display.status;
    }
    return this.lastError?.code === "run_execution_failed"
      ? "failed"
      : this.inactiveStatus;
  }

  private createRunStartCommit(input: {
    project: HelarcProjectRef | null;
    messageId: string;
    taskId: string;
    taskText: string;
    runId: string;
    target: HelarcRunStartCommitTarget;
    startedAt: string;
    threadWorkspace: HelarcThreadWorkspaceIdentity;
    runWorkspace: WorkspaceSelection;
    provider: HelarcRunProviderRef;
    permissionPreset: HelarcRunPermissionPreset;
  }): { ok: true; commit: HelarcRunStartCommit } | { ok: false; error: HelarcWorkContextError } {
    const threadId = input.target.threadId;
    const messageId = input.messageId;

    const messageResult = createHelarcMessage({
      id: messageId,
      threadId,
      sequence: input.target.messageSequence,
      role: "user",
      content: input.taskText,
      source: { kind: "user_input", owner: "helarc-desktop", refId: messageId },
      correlation: {
        runId: input.runId,
        interactionRequestId: null,
        reviewId: null,
      },
      createdAt: input.startedAt,
      relatedRunIds: [input.runId],
      relatedArtifactIds: [],
    });
    if (!messageResult.ok) {
      return messageResult;
    }

    const runResult = createHelarcPersistedRun({
      project: input.project,
      id: input.runId,
      taskId: input.taskId,
      sessionId: threadId,
      threadId,
      triggeringMessageId: messageId,
      triggerMessageRole: "user",
      triggeringThreadRevision: input.target.expectedThreadRevision,
      workspace: projectHelarcWorkspaceSelectionIdentity({
        workspace: input.runWorkspace,
        threadWorkspace: input.threadWorkspace,
      }),
      provider: input.provider,
      permissionPreset: input.permissionPreset,
      startedAt: input.startedAt,
      metadata: {
        product: "helarc",
      },
    });
    if (!runResult.ok) {
      return runResult;
    }

    let target: HelarcRunStartCommit["target"];
    if (input.target.kind === "create_thread") {
      const threadResult = createHelarcThread({
        projectId: input.project?.id ?? null,
        id: threadId,
        revision: 0,
        workspace: input.threadWorkspace,
        title: createThreadTitle(input.taskText),
        status: "open",
        createdAt: input.startedAt,
        updatedAt: input.startedAt,
        latestRunId: null,
        metadata: {
          product: "helarc",
        },
      });
      if (!threadResult.ok) {
        return threadResult;
      }

      target = {
        kind: "create_thread",
        thread: threadResult.thread,
      };
    } else {
      target = { kind: "existing_thread" };
    }

    return {
      ok: true,
      commit: {
        kind: "run_start",
        commitId: `helarc-start-${input.runId}`,
        threadId,
        runId: input.runId,
        committedAt: input.startedAt,
        expectedThreadRevision: input.target.expectedThreadRevision,
        target,
        triggeringMessage: messageResult.message,
        run: runResult.run,
      },
    };
  }

  private async persistWorkContextTerminal(
    outcome: HelarcHostRunResult,
  ): Promise<void> {
    const record = this.currentThreadRecord;
    if (record === null) {
      throw new HelarcDesktopPersistenceError(
        "thread_not_found",
        "The active Thread record is unavailable.",
      );
    }
    const run = record.runs.find(
      (candidate) => candidate.id === outcome.productRunId,
    );
    if (run === undefined) {
      throw new HelarcDesktopPersistenceError("run_not_found", "The active Run was not found.");
    }
    const artifacts = createTerminalArtifacts(
      record,
      run,
      outcome.terminal,
      outcome.product,
    );
    const assistantMessage = createAssistantTerminalMessage(
      record,
      run,
      outcome.terminal,
      outcome.product,
      artifacts.map((artifact) => artifact.id),
    );
    const commit: HelarcRunTerminalCommit = {
      kind: "run_terminal",
      commitId: `helarc-terminal-${run.id}`,
      threadId: record.thread.id,
      runId: run.id,
      committedAt: maxIsoDateTime(
        maxIsoDateTime(run.updatedAt, outcome.terminal.completedAt),
        new Date().toISOString(),
      ),
      expectedThreadRevision: record.thread.revision,
      terminal: {
        host: outcome.terminal,
        product: outcome.product,
        finalProjection: this.runProjection === null ? null : {
          recordedAt: new Date().toISOString(), host: this.runProjection.host, product: this.runProjection.product,
        },
      },
      assistantMessage,
      artifacts,
    };
    const committed = await this.threadStore.commitRunTerminal(commit);
    if (committed.status === "rejected") {
      throw new HelarcDesktopPersistenceError(committed.code, committed.message);
    }
    this.currentThreadRecord = committed.aggregate.record;
    this.recordReplacementRecovery(commit, this.activeRunSlot.kind === "active" ? this.activeRunSlot.projectionSequence : 0, committed.persistence);
    this.threadSummaries = upsertThreadSummarySnapshot(
      this.threadSummaries,
      createThreadSummarySnapshotFromRecord(committed.aggregate.record),
    );
  }

  private publishSnapshot(): HelarcMainSnapshot {
    const snapshot = this.getSnapshot();
    for (const subscriber of [...this.snapshotSubscribers]) {
      try {
        subscriber(snapshot);
      } catch {
        // Snapshot delivery is non-authoritative and isolated from Run execution.
      }
    }
    return snapshot;
  }
}

class HelarcDesktopPersistenceError extends Error {
  constructor(readonly persistenceCode: string, message: string) {
    super(message);
    this.name = "HelarcDesktopPersistenceError";
  }
}

function createAssistantTerminalMessage(
  record: HelarcThreadRecord,
  run: HelarcPersistedRun,
  terminal: HostTerminalRunProjection,
  product: HelarcProductResult,
  relatedArtifactIds: readonly string[],
): HelarcMessage | null {
  const content = createAssistantTerminalMessageContent(terminal, product);
  if (content === null) {
    return null;
  }

  const result = createHelarcMessage({
    id: `${run.triggeringMessageId}-assistant`,
    threadId: record.thread.id,
    sequence: record.messages.length + 1,
    role: "assistant",
    content,
    source: { kind: "agent_run", owner: "helarc", refId: run.id },
    correlation: {
      runId: run.id,
      interactionRequestId: null,
      reviewId: null,
    },
    createdAt: terminal.completedAt,
    relatedRunIds: [run.id],
    relatedArtifactIds,
    metadata: { outputSource: product.output.source,
      ...(product.output.finalReply ? {finalReply: {...product.output.finalReply, ending: {...product.output.finalReply.ending}}} : {}) },
  });

  if (!result.ok) {
    throw new HelarcDesktopPersistenceError("terminal_message_invalid", "The terminal assistant Message is invalid.");
  }
  return result.message;
}

function createTerminalArtifacts(
  record: HelarcThreadRecord,
  run: HelarcPersistedRun,
  terminal: HostTerminalRunProjection,
  product: HelarcProductResult,
): HelarcArtifact[] {
  const artifacts: HelarcArtifact[] = [];
  const safeOutput = product.output;
  const summary = safeOutput.agentSummary;

  if (typeof summary === "string" && summary.trim()) {
    const artifact = createArtifact({
      id: `${run.id}-artifact-final-output`,
      threadId: record.thread.id,
      runId: run.id,
      kind: "final-output",
      title: "Final output",
      summary,
      createdAt: terminal.completedAt,
      producer: { kind: "agent", owner: "helarc", refId: run.id },
      sourceRefs: [runResultArtifactRef(product)],
      effectRefs: operationEffectArtifactRefs(product),
      completeness: product.incompleteWork.length === 0 ? "complete" : "partial",
      limitations: [...product.uncertainty, ...product.residualRisk],
      payload: safeOutput
        ? {
            agentSummary: safeOutput.agentSummary,
            outputSource: JSON.parse(JSON.stringify(safeOutput.source)) as HelarcSafeValue,
            runtimeStatus: safeOutput.runtimeStatus,
            enforcement: {
              selected: safeOutput.enforcement.selected,
              status: safeOutput.enforcement.status,
              code: safeOutput.enforcement.code,
            },
          }
        : { summary },
    });
    if (artifact) {
      artifacts.push(artifact);
    }
  }

  if (product.status !== "completed" && safeOutput.safeErrors.length > 0) {
    const artifact = createArtifact({
      id: `${run.id}-artifact-error-report`,
      threadId: record.thread.id,
      runId: run.id,
      kind: "error-report",
      title: "Error report",
      summary: safeOutput.safeErrors[0]?.message ?? "Run reported errors.",
      createdAt: terminal.completedAt,
      producer: { kind: "product", owner: "helarc", refId: run.id },
      sourceRefs: [runResultArtifactRef(product)],
      effectRefs: operationEffectArtifactRefs(product),
      completeness: product.incompleteWork.length === 0 ? "complete" : "partial",
      limitations: [...product.uncertainty, ...product.residualRisk],
      payload: {
        hostStatus: terminal.status,
        productStatus: product.status,
        runtimeStatus: safeOutput.runtimeStatus,
        runtimeCode: terminal.code,
        errors: safeOutput.safeErrors.map((error) => ({
          code: error.code,
          message: error.message,
        })),
      },
    });
    if (artifact) {
      artifacts.push(artifact);
    }
  }

  return artifacts;
}

interface CreateTerminalArtifactInput {
  readonly id: string;
  readonly threadId: string;
  readonly runId: string;
  readonly kind: HelarcArtifact["kind"];
  readonly title: string;
  readonly summary: string | null;
  readonly producer: HelarcArtifactProducer;
  readonly sourceRefs: readonly [HelarcArtifactRecordRef, ...HelarcArtifactRecordRef[]];
  readonly effectRefs: readonly HelarcArtifactRecordRef[];
  readonly completeness: HelarcArtifactCompleteness;
  readonly limitations: readonly string[];
  readonly createdAt: string;
  readonly payload: HelarcSafeValue;
}

function createArtifact(input: CreateTerminalArtifactInput): HelarcArtifact | null {
  const result = createHelarcArtifact({
    id: input.id,
    threadId: input.threadId,
    runId: input.runId,
    kind: input.kind,
    title: input.title,
    summary: input.summary,
    producer: input.producer,
    sourceRefs: input.sourceRefs,
    effectRefs: input.effectRefs,
    content: { kind: "inline", mediaType: "application/json", value: input.payload },
    completeness: input.completeness,
    sensitivity: "private",
    freshness: {
      status: "current",
      observedAt: input.createdAt,
      sourceRevision: input.sourceRefs[0].revision,
    },
    integrity: { status: "unverified" },
    lifecycle: "final",
    persistence: "thread_record",
    limitations: input.limitations,
    createdAt: input.createdAt,
  });
  return result.ok ? result.artifact : null;
}

function runResultArtifactRef(product: HelarcProductResult): HelarcArtifactRecordRef {
  return {
    owner: "agent-core",
    kind: "run_result",
    id: product.runResult.runId,
    revision: product.runResult.completedAt,
  };
}

function operationEffectArtifactRefs(product: HelarcProductResult): readonly HelarcArtifactRecordRef[] {
  return product.effects.map((effect) => ({
    owner: effect.semanticOwner,
    kind: "operation_result",
    id: effect.operationResultId,
    revision: null,
  }));
}

function createAssistantTerminalMessageContent(
  terminal: HostTerminalRunProjection,
  product: HelarcProductResult,
): string | null {
  const summary = product.output.agentSummary;
  if (summary?.trim()) {
    return summary;
  }
  if (product.status === "completed") return null;

  if (terminal.status === "cancelled") {
    return "Run cancelled.";
  }

  if (product.output.safeErrors.length > 0) {
    return product.output.safeErrors
      .map((error) => `${error.code}: ${error.message}`)
      .join("; ");
  }

  if (terminal.status === "failed") {
    return "Run failed.";
  }

  if (product.status === "rejected") {
    return "Run rejected.";
  }

  return `Run ${product.status}.`;
}

function createActiveThreadSnapshot(record: HelarcThreadRecord | null): HelarcActiveThreadSnapshot | null {
  if (!record) {
    return null;
  }

  const messages = record.messages.map((message) => ({
    id: message.id,
    sequence: message.sequence,
    role: message.role,
    content: message.content,
    createdAt: message.createdAt,
    relatedRunIds: [...message.relatedRunIds],
    relatedArtifactIds: [...message.relatedArtifactIds],
    ...(message.source.kind === "agent_run" && message.metadata.outputSource
      ? { outputSource: message.metadata.outputSource as import("../shared/HelarcWorkbench.js").HelarcOutputSource } : {}),
  }));

  const primaryWorkspace = record.thread.workspace.primary;
  return {
    projectId: record.thread.projectId,
    id: record.thread.id,
    title: record.thread.title,
    status: record.thread.status,
    workspace: {
      id: primaryWorkspace.profileId,
      name: primaryWorkspace.displayName,
      path: primaryWorkspace.path,
    },
    revision: record.thread.revision,
    messages,
    artifacts: record.artifacts.map((artifact) => ({
      id: artifact.id,
      kind: artifact.kind,
      title: artifact.title,
      summary: artifact.summary,
      createdAt: artifact.createdAt,
      runId: artifact.runId,
    })),
  };
}

function createThreadSummarySnapshot(summary: HelarcThreadSummary): HelarcThreadSummarySnapshot {
  const primaryWorkspace = summary.workspace.primary;
  return {
    projectId: summary.projectId,
    id: summary.id,
    title: summary.title,
    status: summary.status,
    workspace: {
      id: primaryWorkspace.profileId,
      name: primaryWorkspace.displayName,
      path: primaryWorkspace.path,
    },
    createdAt: summary.createdAt,
    updatedAt: summary.updatedAt,
    latestRun: summary.latestRun,
  };
}

function createThreadSummarySnapshotFromRecord(record: HelarcThreadRecord): HelarcThreadSummarySnapshot {
  const primaryWorkspace = record.thread.workspace.primary;
  return {
    projectId: record.thread.projectId,
    id: record.thread.id,
    title: record.thread.title,
    status: record.thread.status,
    workspace: {
      id: primaryWorkspace.profileId,
      name: primaryWorkspace.displayName,
      path: primaryWorkspace.path,
    },
    createdAt: record.thread.createdAt,
    updatedAt: record.thread.updatedAt,
    latestRun: createLatestRunSnapshot(record),
  };
}

function createLatestRunSnapshot(
  record: HelarcThreadRecord,
): HelarcThreadLatestRunSnapshot | null {
  const latestRun = record.thread.latestRunId === null
    ? null
    : record.runs.find((run) => run.id === record.thread.latestRunId) ?? null;
  if (latestRun === null) return null;
  return {
    runId: latestRun.id,
    status: deriveHelarcPersistedRunStatus(latestRun),
    startedAt: latestRun.startedAt,
    completedAt: latestRun.terminal?.host.completedAt ?? null,
  };
}

function upsertThreadSummarySnapshot(
  summaries: readonly HelarcThreadSummarySnapshot[],
  summary: HelarcThreadSummarySnapshot,
): HelarcThreadSummarySnapshot[] {
  return [
    summary,
    ...summaries.filter((item) => item.id !== summary.id),
  ].sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
}

function rejectRunStartTarget(
  code: HelarcMainErrorCode,
  message: string,
): ResolveHelarcRunStartTargetResult {
  return { ok: false, error: { code, message } };
}

function maxIsoDateTime(left: string, right: string): string {
  return right.localeCompare(left) > 0 ? right : left;
}

function createThreadTitle(taskText: string): string {
  const normalized = taskText.trim().replace(/\s+/g, " ");
  return normalized.length > 80 ? `${normalized.slice(0, 77)}...` : normalized;
}

function createConfiguredProviderSnapshot(
  profile: HelarcProviderProfile | null | undefined,
  provider: Provider | null,
): HelarcProviderSnapshot {
  const activeProfile = profile ?? createInjectedProviderProfile(provider);
  return {
    configured: true,
    nativeToolInteraction: {
      supported:
        provider?.descriptor.capabilities.nativeToolInteraction.supported ?? true,
    },
    activeProfile,
    profiles: [activeProfile],
    error: null,
  };
}

function createInjectedProviderProfile(provider: Provider | null): HelarcProviderProfile {
  const providerId = provider?.descriptor.id ?? "injected-provider";
  const result = createHelarcProviderProfile({
    id: providerId,
    providerKind: providerId === "ollama.api" ? "ollama" : "openai-compatible",
    displayName: provider?.descriptor.name ?? "Injected Provider",
    baseUrl: "https://provider.local/v1",
    model: provider?.modelContext.target.model ?? "injected-model",
    timeoutMs: 30_000,
    credentialStatus: "empty_allowed",
    isActive: true,
  });

  if (!result.ok) {
    throw new Error("Injected provider profile is invalid.");
  }

  return result.profile;
}
