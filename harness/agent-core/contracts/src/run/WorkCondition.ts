import {assertNonEmpty, assertRecord} from "../validation.js";
import type {RunRef} from "./RunRef.js";

/** The accepted arrangement within one Run, not the revision of that Run or its Plan. */
export interface WorkRevisionRef {
  readonly run: RunRef;
  readonly id: string;
  readonly revision: string;
}

/** The authority interpreting this condition can be different from the work coordinator. */
export interface WorkConditionRef {
  readonly owner: string;
  readonly id: string;
  readonly revision: string;
}

/** The original dependency that caused a request. Other consumers are separate relationships. */
export interface WorkConditionUse {
  readonly work: WorkRevisionRef;
  readonly condition: WorkConditionRef;
}

export function snapshotWorkConditionUse(input: WorkConditionUse): WorkConditionUse {
  assertRecord(input, "WorkConditionUse");
  assertRecord(input.work, "WorkConditionUse.work");
  assertRecord(input.work.run, "WorkRevisionRef.run");
  assertRecord(input.condition, "WorkConditionUse.condition");
  const {work, condition} = input;
  assertNonEmpty(work.run.id, "WorkRevisionRef.run.id");
  assertNonEmpty(work.id, "WorkRevisionRef.id");
  assertNonEmpty(work.revision, "WorkRevisionRef.revision");
  assertNonEmpty(condition.owner, "WorkConditionRef.owner");
  assertNonEmpty(condition.id, "WorkConditionRef.id");
  assertNonEmpty(condition.revision, "WorkConditionRef.revision");
  return Object.freeze({
    work: Object.freeze({run: Object.freeze({id: work.run.id}), id: work.id, revision: work.revision}),
    condition: Object.freeze({owner: condition.owner, id: condition.id, revision: condition.revision}),
  });
}
