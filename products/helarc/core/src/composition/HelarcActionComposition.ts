import type { ActionAdapterImplementation } from "@agent-anything/action-execution/registration";
import type { ActionExecutor } from "@agent-anything/action-execution/execution";
import {
  createActionRegistrationSnapshot,
  type ActionRegistration,
  type ActionRegistrationInput,
  type ActionRegistrationSnapshot,
} from "@agent-anything/canonical-action/registration";
import {
  createOperationBindingResolverSnapshot,
  type OperationBindingResolverSnapshot,
} from "@agent-anything/operation-catalog/binding";
import {
  createOperationDefinitionCatalog,
  type OperationDefinitionCatalog,
} from "@agent-anything/operation-catalog/catalog";
import {
  createCodeFileOperationContribution,
  operationRefForCodeFileTool,
  type CodeFileActionAdapterIds,
} from "@agent-anything/helarc-code-agent/file-operation";
import {
  createToolRegistrationSnapshot,
  type ToolRegistrationInput,
} from "@agent-anything/tools/registration";
import {
  createFixedLocalToolSelection,
  type ToolSelectionRevision,
} from "@agent-anything/tools/selection";
import { createHelarcCommandOperationContribution, HELARC_COMMAND_OBSERVE_BINDING, HELARC_SHELL_OPERATION, HELARC_TASK_STOP_OPERATION } from "../tools/HelarcCommandOperation.js";
import type {
  HelarcShellRuntimeProfile,
  HelarcShellToolName,
} from "../tools/HelarcBaselineToolContracts.js";
import type { OperationBindingRevisionRef } from "@agent-anything/operation-catalog/identity";
import { operationDefinitionRevisionKey } from "@agent-anything/operation-catalog/identity";
import { commandInputValidator, type HelarcCommandInputContract } from "../tools/HelarcCommandInputContract.js";
import type { OperationToolAvailabilityParticipant, InternalOperationHandler, CompositeOperationResolverPort } from "@agent-anything/agent-runtime/execution-coordinator";
import { createOperationResultContracts, type OperationResultContracts } from "@agent-anything/operation-catalog/result";
import { commandResultContract } from "../tools/HelarcCommandResultContract.js";
import { createHelarcToolResultPresenters, type HelarcCommandResultDelivery } from "../tools/HelarcToolResultPresenters.js";
import { withHelarcCompensationInput, withoutHelarcCompensationInput } from "../tools/HelarcCompensationInput.js";
import { createHelarcCompensationBindings } from "../tools/HelarcCompensationBindings.js";
import { createHelarcExecutionDetailsContribution, createHelarcExecutionDetailsHandler, type HelarcExecutionMaterialReader } from "../tools/HelarcExecutionDetails.js";
import { createHelarcFileRestorationContribution } from "../tools/HelarcFileRestoration.js";
import {createHelarcContextAccess} from "../tools/HelarcContextAccess.js";
import type {ContextMaterialAccessPort} from "@agent-anything/context/material";

export interface HelarcPhysicalActionContribution {
  readonly registrations: ActionRegistrationSnapshot;
  readonly adapters: readonly ActionAdapterImplementation[];
  readonly executors: readonly ActionExecutor[];
  /** Read-only recovery of this contribution's original attempts, never a new dispatch. */
  readonly observeAttempt?: import("@agent-anything/action-execution/enforcement").ActionAttemptReconciliationPort;
}

/** A trusted host composes the definition, binding and physical implementation together.
 * A callable name from a provider or a setting is never such a contribution. */
export interface HelarcDirectActionContribution extends HelarcPhysicalActionContribution {
  readonly guidance:import("../tools/guidance/index.js").HelarcToolGuidanceSource;
  readonly operation:import("@agent-anything/operation-catalog/catalog").RegisteredOperationDefinition;
  readonly resolver:import("@agent-anything/operation-catalog/binding").OperationBindingResolverRegistration;
  readonly contract:import("@agent-anything/operation-catalog/result").OperationResultContract;
  readonly tool:ToolRegistrationInput;
}

export interface HelarcFileActionContribution extends HelarcPhysicalActionContribution {
  readonly limits?: import("@agent-anything/helarc-code-agent/source").CodeAgentFileLimits;
  readonly actionAdapterIds: CodeFileActionAdapterIds;
}

export interface HelarcCommandActionContribution extends HelarcPhysicalActionContribution {
  readonly taskDelivery: HelarcCommandResultDelivery;
  readonly inputContract: HelarcCommandInputContract;
  readonly processManagerId: string;
  readonly internalHandlers: readonly InternalOperationHandler[];
  readonly shellTool: HelarcShellToolName;
  readonly shellRuntime: HelarcShellRuntimeProfile;
  readonly shellSession?: (runId: string) => {readonly canonicalPath: string};
  readonly shellActionAdapterId: string;
  readonly taskStopActionAdapterId: string;
  readonly environment: {
    readonly id: string;
    readonly revision: string;
  };
  readonly taskStopBinding: OperationBindingRevisionRef;
  readonly taskState: {
  };
  readonly taskAvailability: {
    getRunAvailability(runId: string): {
      readonly revision: number;
      readonly activeTaskCount: number;
      readonly retainedTaskCount: number;
    };
  };
}

export interface CreateHelarcActionCompositionInput {
  readonly direct?:readonly HelarcDirectActionContribution[];
  readonly contextMaterials?: ContextMaterialAccessPort;
  readonly executionEvidenceAccess?: import("@agent-anything/operation-catalog/evidence").ExecutionEvidenceAccessPort;
  readonly executionMaterials?: HelarcExecutionMaterialReader;
  readonly executionCollections?: import("../tools/HelarcExecutionDetails.js").HelarcExecutionCollectionReader;
  readonly executionCallable?: (runId: string, binding: import("@agent-anything/operation-catalog/identity").OperationBindingRevisionRef) => string | null;
  readonly executionEvidence?: import("@agent-anything/operation-catalog/evidence").ExecutionEvidenceRecordPort;
  readonly admittedAt: string;
  readonly file: HelarcFileActionContribution;
  readonly command: HelarcCommandActionContribution;
  readonly semanticTools: readonly ToolRegistrationInput[];
}

export interface HelarcActionComposition {
  readonly attemptObservation: import("@agent-anything/action-execution/enforcement").ActionAttemptReconciliationPort | null;
  readonly resultPresenters: readonly import("@agent-anything/agent-runtime/execution-coordinator").ToolResultPresenter[];
  readonly resultContracts: OperationResultContracts;
  readonly toolInputSemanticValidators: readonly import("@agent-anything/tools/validation").ToolInputSemanticValidator[];
  readonly internalHandlers: readonly InternalOperationHandler[];
  readonly composite: CompositeOperationResolverPort;
  readonly operationCatalog: OperationDefinitionCatalog;
  readonly operationBindings: OperationBindingResolverSnapshot;
  readonly toolSelection: ToolSelectionRevision;
  readonly registrations: ActionRegistrationSnapshot;
  readonly adapters: readonly ActionAdapterImplementation[];
  readonly executors: readonly ActionExecutor[];
  readonly operationAvailability: readonly OperationToolAvailabilityParticipant[];
}

export function createHelarcActionComposition(
  input: CreateHelarcActionCompositionInput,
): HelarcActionComposition {
  const { command, operationCatalog, operationBindings, toolSelection, toolInputSemanticValidators, resultContracts, toolRegistrations } = createHelarcToolProfile(input);
  const physical = [input.file, input.command, ...(input.direct ?? [])];
  const registrations = createActionRegistrationSnapshot(
    physical.flatMap((contribution) =>
      contribution.registrations.registrations.map(actionRegistrationInput)
    ),
  );
  assertActionRegistrationsBelongToCatalog(registrations, operationCatalog);
  const observers=new Map<string,NonNullable<HelarcPhysicalActionContribution["observeAttempt"]>>();
  for(const owner of physical)if(owner.observeAttempt)for(const registration of owner.registrations.registrations){
    observers.set(registration.registrationFingerprint,owner.observeAttempt);
  }
  const attemptObservation:HelarcActionComposition["attemptObservation"]=observers.size?{async reconcile(original){
    const owner=observers.get(original.preparation.registration.registrationFingerprint);
    return owner?owner.reconcile(original):null;
  }}:null;
  const operationAvailability = createOperationAvailability(operationCatalog, input.command);
  return Object.freeze({
    operationCatalog, operationBindings: createHelarcCompensationBindings({bindings: operationBindings,
      tools: toolRegistrations.registrations, records: input.executionEvidence, access: input.executionEvidenceAccess}), toolSelection, registrations, resultContracts,
    resultPresenters: createHelarcToolResultPresenters(toolRegistrations.registrations, input.command.taskDelivery, input.executionEvidence),
    toolInputSemanticValidators: Object.freeze(toolInputSemanticValidators.map(validator => Object.freeze({...validator,
      scope: Object.freeze({owner: "helarc-command", kind: "contribution", id: input.command.processManagerId, revision: "1"})}))),
    adapters: Object.freeze(physical.flatMap((contribution) => contribution.adapters)),
    executors: Object.freeze(physical.flatMap((contribution) => contribution.executors)),
    operationAvailability,attemptObservation,
    internalHandlers: Object.freeze([...input.command.internalHandlers, ...createHelarcContextAccess(input.admittedAt, input.contextMaterials).map(value => value.handler), createHelarcExecutionDetailsHandler({records: input.executionEvidence,
      access: input.executionEvidenceAccess, materials: input.executionMaterials, collections: input.executionCollections, callable: input.executionCallable})]),
    composite: command.composite,
  });
}

/** Definitions only: resolving a Tool profile grants no execution authority. */
export function createHelarcToolProfile(input: {
  readonly direct?:readonly Pick<HelarcDirectActionContribution,"operation"|"resolver"|"contract"|"tool">[];
  readonly admittedAt: string;
  readonly file: Pick<HelarcFileActionContribution, "actionAdapterIds" | "limits">;
  readonly command: Pick<HelarcCommandActionContribution, "shellTool" | "shellActionAdapterId" | "taskStopActionAdapterId" | "inputContract">;
  readonly semanticTools: readonly ToolRegistrationInput[];
}) {
  requireIsoDate(input.admittedAt);
  const details = createHelarcExecutionDetailsContribution(input.admittedAt);
  const contextAccess = createHelarcContextAccess(input.admittedAt);
  const restoration = createHelarcFileRestorationContribution(input.admittedAt);
  const file = createCodeFileOperationContribution({
    actionAdapterIds: input.file.actionAdapterIds,
    ...(input.file.limits ? {limits: input.file.limits} : {}),
    admittedAt: input.admittedAt,
  });
  const command = createHelarcCommandOperationContribution({
    shellTool: input.command.shellTool,
    inputContract: input.command.inputContract,
    shellActionAdapterId: input.command.shellActionAdapterId,
    taskStopActionAdapterId: input.command.taskStopActionAdapterId,
    admittedAt: input.admittedAt,
  });
  const operationEntries = [
    ...contextAccess.map(value => value.operation),
    details.operation,
    restoration.operation,
    ...file.operations,
    ...command.operations,
    ...(input.direct??[]).map(d=>d.operation),
  ];
  const operationCatalog = createOperationDefinitionCatalog({
    id: "helarc.operations",
    revision: "1",
    entries: operationEntries,
  });
  const operationBindings = createOperationBindingResolverSnapshot(
    "helarc.operation-bindings.v1",
    [...file.bindings, ...command.bindings, details.resolver, restoration.resolver, ...contextAccess.map(value => value.resolver),...(input.direct??[]).map(d=>d.resolver)],
  );
  const resultContracts = createOperationResultContracts(operationCatalog, [
    ...file.resultContracts, ...command.operations.map(commandResultContract), details.contract, restoration.contract, ...contextAccess.map(value => value.contract),
    ...(input.direct??[]).map(d=>d.contract),
  ]);
  const toolRegistrations = createToolRegistrationSnapshot(
    operationCatalog,
    [
      ...file.tools,
      ...command.tools,
      ...(input.direct??[]).map(d=>d.tool),
      ...input.semanticTools,
      details.tool,
      restoration.tool,
      ...contextAccess.map(value => value.tool),
    ].map(tool => {
      const participant = tool.descriptor.binding.kind === "operation" && [
        operationRefForCodeFileTool("Edit"), operationRefForCodeFileTool("Write"),
        HELARC_SHELL_OPERATION, HELARC_TASK_STOP_OPERATION,
      ].some(operation => tool.descriptor.binding.kind === "operation" &&
        operationDefinitionRevisionKey(operation) === operationDefinitionRevisionKey(tool.descriptor.binding.operation));
      return participant ? withHelarcCompensationInput(tool) : tool;
    }),
  );
  const toolSelection = createFixedLocalToolSelection(
    toolRegistrations,
    operationCatalog,
    toolRegistrations.registrations.map((registration) => ({
      tool: registration.descriptor.ref,
      origins: registration.allowedOrigins,
    })),
  );
  const shell = toolRegistrations.registrations.find(registration => registration.descriptor.name === input.command.shellTool)!;
  const commandValidator = commandInputValidator(input.command.inputContract, shell.descriptor.ref);
  const toolInputSemanticValidators = Object.freeze([{...commandValidator,
    validate(value: unknown) { return commandValidator.validate(withoutHelarcCompensationInput(value)); },
  }]);
  return Object.freeze({ command, operationCatalog, operationBindings, toolSelection, toolRegistrations, toolInputSemanticValidators, resultContracts });
}

function createOperationAvailability(
  operationCatalog: OperationDefinitionCatalog,
  command: HelarcCommandActionContribution,
): readonly OperationToolAvailabilityParticipant[] {
  const operationAvailability = Object.freeze(operationCatalog.entries.map(
    (entry): OperationToolAvailabilityParticipant => {
      if (sameOperationBinding(entry.binding.ref, command.taskStopBinding) || sameOperationBinding(entry.binding.ref, HELARC_COMMAND_OBSERVE_BINDING)) {
        return Object.freeze({
          binding: entry.binding.ref,
          assess({ run }: { readonly run: import("@agent-anything/agent-core/run").RunRef }) {
            const current = command.taskAvailability.getRunAvailability(run.id);
            const available = sameOperationBinding(entry.binding.ref,HELARC_COMMAND_OBSERVE_BINDING) ? current.retainedTaskCount > 0 : current.activeTaskCount > 0;
            return Object.freeze({
              basisRefs: Object.freeze([Object.freeze({
                owner: "helarc-command",
                kind: "run_process_tasks",
                id: run.id,
                revision: String(current.revision),
              })]),
              disposition: available
                ? "available" as const
                : "unavailable" as const,
              reason: available
                ? null
                : "no_eligible_subject" as const,
            });
          },
        });
      }
      return Object.freeze({
        binding: entry.binding.ref,
        assess() {
          return Object.freeze({
            basisRefs: Object.freeze([Object.freeze({
              owner: entry.operation.semanticOwner,
              kind: "static_operation_path",
              id: `${entry.operation.ref.operation.namespace}.${entry.operation.ref.operation.name}@${entry.operation.ref.revision}`,
              revision: entry.binding.ref.revision,
            })]),
            disposition: "available" as const,
            reason: null,
          });
        },
      });
    },
  ));
  return operationAvailability;
}

function sameOperationBinding(
  left: OperationBindingRevisionRef,
  right: OperationBindingRevisionRef,
): boolean {
  return left.operation.operation.namespace === right.operation.operation.namespace &&
    left.operation.operation.name === right.operation.operation.name &&
    left.operation.revision === right.operation.revision &&
    left.revision === right.revision;
}

function actionRegistrationInput(
  registration: ActionRegistration,
): ActionRegistrationInput {
  const { registrationFingerprint: _fingerprint, ...input } = registration;
  return input;
}

function assertActionRegistrationsBelongToCatalog(
  registrations: ActionRegistrationSnapshot,
  catalog: OperationDefinitionCatalog,
): void {
  const admitted = new Set(catalog.entries.map((entry) =>
    `${entry.operation.ref.operation.namespace}:${entry.operation.ref.operation.name}@${entry.operation.ref.revision}:${entry.binding.ref.revision}`
  ));
  for (const registration of registrations.registrations) {
    const key = `${registration.operation.operation.namespace}:${registration.operation.operation.name}@${registration.operation.revision}:${registration.binding.revision}`;
    if (!admitted.has(key)) {
      throw new TypeError(`Action registration '${registration.registrationId}' has no admitted Operation binding.`);
    }
  }
}

function requireIsoDate(value: unknown): asserts value is string {
  if (
    typeof value !== "string" ||
    Number.isNaN(Date.parse(value)) ||
    new Date(value).toISOString() !== value
  ) {
    throw new TypeError("Helarc action composition admission time must be an ISO date-time.");
  }
}
