const { contextBridge, ipcRenderer } = require("electron");

const COMMAND_VERSION = 1;
let responseSubscriptionNumber = 0;
const workScope = (input) => ({ threadId: input?.threadId, productRunId: input?.productRunId });
const taskScope = (input) => ({ ...workScope(input), runId: input?.runId });

const channels = Object.freeze({
  saveProject: "helarc:save-project",
  selectProject: "helarc:select-project",
  chooseProjectFolder: "helarc:choose-project-folder",
  getInspectionSettings: "helarc:get-inspection-settings",
  getStorage: "helarc:get-storage",
  cleanupStorage: "helarc:cleanup-storage",
  saveInspectionSettings: "helarc:save-inspection-settings",
  getInstructionSettings: "helarc:get-instruction-settings",
  getContextSettings: "helarc:get-context-settings",
  saveContextSettings: "helarc:save-context-settings",
  saveInstructionSettings: "helarc:save-instruction-settings",
  cancelRun: "helarc:cancel-run",
  chooseWorkspace: "helarc:choose-workspace",
  getRunStatus: "helarc:get-run-status",
  getSnapshot: "helarc:get-snapshot",
  openThread: "helarc:open-thread",
  resumeDescendant: "helarc:resume-descendant",
  cancelDescendant: "helarc:cancel-descendant",
  saveProviderConfig: "helarc:save-provider-config",
  discoverModels: "helarc:discover-models",
  getProviderCredentialSettings: "helarc:get-provider-credential-settings",
  selectProvider: "helarc:select-provider",
  deleteProvider: "helarc:delete-provider",
  selectWorkspaceProfile: "helarc:select-workspace-profile",
  snapshotUpdated: "helarc:snapshot-updated",
  startRun: "helarc:start-run",
  steerRun: "helarc:steer-run",
  submitInteraction: "helarc:submit-interaction",
  discoverOriginalInteractions:"helarc:discover-original-interactions",
  readOriginalReply: "helarc:read-original-reply",
});

contextBridge.exposeInMainWorld("helarc", Object.freeze({
  providerConfigurations: Object.freeze(Object.fromEntries([
    "list", "save", "receipt", "previewPolicy", "credentialSettings", "discover", "eligibility", "activate", "archive", "dependencies", "revoke", "repair", "destroyCredential",
  ].map(operation => [operation, input => ipcRenderer.invoke("helarc:provider-configurations", { operation, input })]))),
  saveProject: (input) => ipcRenderer.invoke(channels.saveProject, productCommand("project.save", input?.commandId, {
    id: input?.id, expectedRevision: input?.expectedRevision, name: input?.name,
    primaryProfileId: input?.primaryProfileId, additionalProfileIds: input?.additionalProfileIds,
  })),
  selectProject: (input) => ipcRenderer.invoke(channels.selectProject, productCommand("project.select", input?.commandId, { projectId: input?.projectId })),
  chooseProjectFolder: (input) => ipcRenderer.invoke(channels.chooseProjectFolder, productCommand("project.chooseFolder", input?.commandId, {})),
  readConversation: (input) => ipcRenderer.invoke("helarc:read-conversation", {threadId:input?.threadId,
    ...(input?.scope ? {scope:taskScope(input.scope)} : {}),
    position:input?.position?.kind === "before" ? {kind:"before",cursor:input.position.cursor}
      : input?.position?.kind === "window" ? {kind:"window",first:input.position.first,last:input.position.last,cursor:input.position.cursor}
        : {kind:input?.position?.kind}}),
  readConversationResponseGroup: (input) => ipcRenderer.invoke("helarc:read-conversation-response-group", {...taskScope(input),turnId:input?.turnId,cursor:input?.cursor}),
  readCurrentWork: (input) => ipcRenderer.invoke("helarc:read-current-work", {...workScope(input),collection:input?.collection,cursor:input?.cursor}),
  readExecutionActivities: (input) => ipcRenderer.invoke("helarc:read-execution-activities", {...taskScope(input),includeDescendants:input?.includeDescendants}),
  readTaskDetails: (input) => ipcRenderer.invoke("helarc:read-task-details", taskScope(input)),
  readWorkHistory: (input) => ipcRenderer.invoke("helarc:read-work-history", {...taskScope(input),collection:input?.collection,cursor:input?.cursor}),
  readArtifactContent: (input) => ipcRenderer.invoke("helarc:read-artifact-content", {threadId:input?.threadId,artifactId:input?.artifactId,cursor:input?.cursor}),
  readResponsePreview: (input) => ipcRenderer.invoke("helarc:read-response-preview", {...taskScope(input),invocationId:input?.invocationId,cursor:input?.cursor}),
  subscribeResponseProgress: async (input, listener) => {
    const scope = workScope(input);
    const subscriptionId = `response-${++responseSubscriptionNumber}`;
    let disposed = false;
    const safeListener = (_event, frame) => {
      if (!disposed && frame?.subscriptionId === subscriptionId && frame?.scope?.threadId === scope.threadId &&
        frame?.scope?.productRunId === scope.productRunId && typeof listener === "function") listener(frame);
    };
    ipcRenderer.on("helarc:response-progress", safeListener);
    const remove = () => {disposed = true;ipcRenderer.removeListener("helarc:response-progress",safeListener);};
    try {
      const receipt = await ipcRenderer.invoke("helarc:subscribe-response-progress", {...scope,subscriptionId});
      if (receipt.status !== "subscribed") {remove();return receipt;}
      return {status:"subscribed",dispose:() => {
        if (disposed) return;
        remove();
        void ipcRenderer.invoke("helarc:unsubscribe-response-progress",{subscriptionId}).catch(() => {});
      }};
    } catch { remove();return {status:"rejected",code:"read_failed"}; }
  },
  listThreadRuns: (input) => ipcRenderer.invoke("helarc:list-thread-runs", { threadId: input?.threadId }),
  readCommandDetails: (input) => ipcRenderer.invoke("helarc:read-command-details", { threadId: input?.threadId, productRunId: input?.productRunId, runId: input?.runId, executionId: input?.executionId }),
  readWorkbenchItem: (input) => ipcRenderer.invoke("helarc:read-workbench-item", { threadId: input?.threadId, productRunId: input?.productRunId, runId: input?.runId, itemId: input?.itemId, offset: input?.offset, section: input?.section }),
  readCommandOutput: (input) => ipcRenderer.invoke("helarc:read-command-output", { threadId: input?.threadId, productRunId: input?.productRunId, runId: input?.runId, executionId: input?.executionId, cursor: input?.cursor }),
  openExternalLink: (input) => ipcRenderer.invoke("helarc:open-external-link", { url: input?.url }),
  getInspectionSettings: () => ipcRenderer.invoke(channels.getInspectionSettings),
  getStorage: () => ipcRenderer.invoke(channels.getStorage),
  cleanupStorage: (input) => ipcRenderer.invoke(channels.cleanupStorage, productCommand("storage.cleanup", input?.commandId, { recordingIds: input?.recordingIds })),
  saveInspectionSettings: (input) => ipcRenderer.invoke(channels.saveInspectionSettings, productCommand("inspection.save", input?.commandId, { settings: input?.settings })),
  getInstructionSettings: () => ipcRenderer.invoke(channels.getInstructionSettings),
  getContextSettings:()=>ipcRenderer.invoke(channels.getContextSettings),
  saveContextSettings:input=>ipcRenderer.invoke(channels.saveContextSettings,productCommand("context.save",input?.commandId,{settings:input?.settings,expectedRevision:input?.expectedRevision})),
  saveInstructionSettings: (input) => ipcRenderer.invoke(
    channels.saveInstructionSettings,
    productCommand("instructions.save", input?.commandId, { settings: input?.settings }),
  ),
  bridgeVersion: 11,
  productId: "helarc",
  chooseWorkspace: (input) => ipcRenderer.invoke(
    channels.chooseWorkspace,
    productCommand("workspace.choose", input?.commandId, {}),
  ),
  getSnapshot: () => ipcRenderer.invoke(channels.getSnapshot),
  openThread: (input) => ipcRenderer.invoke(
    channels.openThread,
    productCommand("thread.open", input?.commandId, {
      threadId: input?.threadId,
    }),
  ),
  saveProviderConfig: (input) => ipcRenderer.invoke(
    channels.saveProviderConfig,
    productCommand("provider.save", input?.commandId, {
      ...(input?.profileId === undefined ? {} : { profileId: input.profileId }),
      ...(input?.expectedRevision === undefined ? {} : { expectedRevision: input.expectedRevision }),
      ...(input?.modelSettings === undefined ? {} : { modelSettings: input.modelSettings }),
        ...(input?.credential === undefined ? {} : { credential: input.credential }),
      providerKind: input?.providerKind,
      displayName: input?.displayName,
      baseUrl: input?.baseUrl,
      model: input?.model,
      timeoutMs: input?.timeoutMs,
      ollamaRuntime: input?.ollamaRuntime == null
        ? input?.ollamaRuntime
        : {
            contextWindowTokens: input.ollamaRuntime.contextWindowTokens,
          },
      apiKeyUpdate: input?.apiKeyUpdate,
      apiKey: input?.apiKey,
    }),
  ),
  selectWorkspaceProfile: (input) => ipcRenderer.invoke(
    channels.selectWorkspaceProfile,
    productCommand("workspace.select", input?.commandId, {
      profileId: input?.profileId,
    }),
  ),
  getProviderCredentialSettings: (input) => ipcRenderer.invoke(channels.getProviderCredentialSettings, {
    profileId: input?.profileId, profileRevision: input?.profileRevision,
  }),
  discoverModels: (input) => ipcRenderer.invoke(channels.discoverModels, {
    profileId: input?.profileId, profileRevision: input?.profileRevision, model: input?.model, refresh: input?.refresh,
  }),
  selectProvider: (input) => ipcRenderer.invoke(channels.selectProvider,
    productCommand("provider.select", input?.commandId, { profileId: input?.profileId })),
  deleteProvider: (input) => ipcRenderer.invoke(channels.deleteProvider,
    productCommand("provider.delete", input?.commandId, { profileId: input?.profileId, expectedRevision: input?.expectedRevision })),
  startRun: (input) => ipcRenderer.invoke(
    channels.startRun,
    productCommand("run.start", input?.commandId, {
      ...(input?.providerConfiguration === undefined ? {} : { providerConfiguration: input.providerConfiguration }),
      ...(input?.modelSelection === undefined ? {} : { modelSelection: input.modelSelection }),
      taskText: input?.taskText,
      target: input?.target?.kind === "continue_thread"
        ? {
            kind: input.target.kind,
            threadId: input.target.threadId,
          }
        : {
            kind: input?.target?.kind,
          },
    }),
  ),
  listRecoverableWork: () => ipcRenderer.invoke("helarc:list-recoverable-work"),
  recoverWork: (input) => ipcRenderer.invoke("helarc:recover-work", {id: input.id, revision: input.revision, intent: input.intent}),
  cancelRun: (input) => ipcRenderer.invoke(channels.cancelRun, {
    version: COMMAND_VERSION,
    commandId: input?.commandId,
    runId: input?.runId,
    kind: "run.cancel",
    payload: {
      reason: input?.reason,
    },
  }),
  steerRun: (input) => ipcRenderer.invoke(channels.steerRun, {
    version: COMMAND_VERSION,
    commandId: input?.commandId,
    runId: input?.runId,
    kind: "run.steer",
    payload: {
      expectedRunRevision: input?.expectedRunRevision,
      instruction: input?.instruction,
    },
  }),
  cancelDescendant: (input) => ipcRenderer.invoke(channels.cancelDescendant,{
    version:COMMAND_VERSION,kind:"descendant.cancel",commandId:input?.commandId,runId:input?.runId,
    payload:{parentRunId:input?.parentRunId,requestId:input?.requestId,requestRevision:input?.requestRevision,
      relationId:input?.relationId,childRunId:input?.childRunId,reason:input?.reason}
  }),
  resumeDescendant: (input) => ipcRenderer.invoke(channels.resumeDescendant, {
    version: COMMAND_VERSION,
    commandId: input?.commandId,
    runId: input?.runId,
    kind: "descendant.resume",
    payload: {
      request: input?.request,
      relation: input?.relation,
      child: input?.child,
      expectedRunRevision: input?.expectedRunRevision,
      suspension: {
        run: input?.child,
        id: input?.suspension?.id,
        revision: input?.suspension?.revision,
      },
      reason: input?.reason,
    },
  }),
  submitInteraction: (input) => ipcRenderer.invoke(channels.submitInteraction, {
    version: COMMAND_VERSION,
    commandId: input?.commandId,
    runId: input?.runId,
    kind: "interaction.submit",
    payload: {
      request: input?.request,
      submissionId: input?.submissionId,
      payload: input?.payload,
    },
  }),
  discoverOriginalInteractions:(after=null,limit=32)=>ipcRenderer.invoke(channels.discoverOriginalInteractions,after,limit),
  readOriginalReply: (input) => ipcRenderer.invoke(channels.readOriginalReply, {
    runId:input?.runId,request:input?.request,submissionId:input?.submissionId,
  }),
  getRunStatus: (input) => ipcRenderer.invoke(channels.getRunStatus, {
    version: COMMAND_VERSION,
    queryId: input?.queryId,
    runId: input?.runId,
    kind: "run.status",
    payload: {},
  }),
  subscribeSnapshot: (listener) => {
    const safeListener = (_event, snapshot) => {
      if (typeof listener === "function") {
        listener(snapshot);
      }
    };
    ipcRenderer.on(channels.snapshotUpdated, safeListener);
    return () => {
      ipcRenderer.removeListener(channels.snapshotUpdated, safeListener);
    };
  },
}));

function productCommand(kind, commandId, payload) {
  return {
    version: COMMAND_VERSION,
    commandId,
    kind,
    payload,
  };
}
