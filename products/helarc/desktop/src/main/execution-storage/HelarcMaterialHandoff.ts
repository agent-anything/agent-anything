import {snapshotContextMaterialRefs} from "@agent-anything/context/material";
import {OperationCommitError} from "@agent-anything/operation-catalog/result";
import type {HelarcMaterialHandoff} from "@agent-anything/helarc/tools";
import type {HelarcExecutionStore} from "./HelarcExecutionStore.js";
import {createHelarcMaterialAccess} from "../context/HelarcMaterialAccess.js";

export function createHelarcMaterialHandoff(store: HelarcExecutionStore): HelarcMaterialHandoff {
  return {async project(result) {
    const childId = result.correlation.child.run.id, parentId = result.correlation.origin.parent.run.id;
    const initial = await store.readRunCommit(`${childId}:commit:0`);
    const head = await store.readLatestRun(childId);
    const request = initial?.admission?.delegationRequest;
    if (!request || !head?.state.settlement || request.ref.id !== result.request.id || request.ref.revision !== result.request.revision ||
        request.origin.parent.run.id !== parentId) throw new OperationCommitError("helarc.material-handoff", result.ref.id);
    if(request.task.metadata.reportPublisher!==undefined){
      if(!result.publication&&request.task.metadata.reportDisclosureRule==="authorized_parts_v2"&&result.effects.status==="not_disclosed")return [];
      if(!result.publication)throw new OperationCommitError("helarc.material-handoff",result.ref.id);
      const refs=result.publication.parts.flatMap(p=>p.kind==="material"?[p.reference]:[]);
      if(refs.length){
        if(await store.contextMaterialRetention.receiveReport(parentId,childId,result.ref)==="closed")return {kind:"recipient_closed" as const};
        await createHelarcMaterialAccess(store).validate(parentId,refs);
      }
      return refs;
    }
    if (head.state.status !== "completed") return [];
    const output = head.state.finalOutput as {materialRefs?: unknown} | null;
    const references = snapshotContextMaterialRefs(output?.materialRefs ?? []);
    // The Child's accepted terminal checkpoint already transferred and retained these exact versions.
    await createHelarcMaterialAccess(store).validate(parentId, references);
    return references;
  }};
}
