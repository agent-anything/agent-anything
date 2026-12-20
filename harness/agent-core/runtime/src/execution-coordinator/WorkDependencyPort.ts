import type {WorkConditionUse, WorkRevisionRef, WorkConditionRef} from "@agent-anything/agent-core/run";
import type {WorkChangeProposal} from "./WorkArrangementPort.js";

type Fact = WorkChangeProposal["ref"];

/** Evidence returned by the entrusted owner, not fields supplied by the caller. */
export interface WorkDependencyBasis {
  readonly arrangement: Fact;
  readonly requirement: Fact;
}

export interface RegisteredWorkDependency {
  readonly use: WorkConditionUse;
  readonly basis: WorkDependencyBasis;
}
export interface WorkConditionFinding {
  readonly condition:WorkConditionRef;
  readonly fact:Fact;
  readonly previous:Fact|null;
  readonly status:"unmet"|"met"|"invalidated";
}
export interface WorkConditionObservation {
  readonly condition:WorkConditionRef;
  readonly fact:Fact;
}

export type WorkDependencyQuery =
  | {readonly by:"work";readonly work:WorkRevisionRef}
  | {readonly by:"condition";readonly condition:WorkConditionRef};

export interface WorkDependencyPort {
  /** Import an existing condition-owner finding; never interpret a reply or inspect the file here. */
  observe(input:WorkConditionObservation):Promise<WorkConditionFinding|null>;
  readCondition(condition:WorkConditionRef):Promise<WorkConditionFinding|null>;
  /** Registers one immutable use. A new work/condition revision is a different relationship. */
  register(use:WorkConditionUse):Promise<RegisteredWorkDependency>;
  /** Original registrations in this owner's scope, not the present readiness of any work. */
  read(query:WorkDependencyQuery, page?:{readonly offset:number;readonly limit:number}):
    Promise<{readonly uses:readonly RegisteredWorkDependency[];readonly next:number|null}>;
}
