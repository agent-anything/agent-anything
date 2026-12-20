import type { RunExecutionObserver, RunExecutionObservation } from "@agent-anything/agent-runtime/execution-coordinator";
import type { InspectionContentInput, InspectionJson, InspectionRecordInput } from "../records/index.js";
import type { InspectionRecorder } from "../recording/index.js";
import { inspectionContentId, inspectionLink } from "./ProviderInspectionAdapter.js";
import { ProtocolEvidenceInspectionAdapter } from "./ProtocolEvidenceInspectionAdapter.js";
import { ActionExecutionInspectionAdapter } from "./ActionExecutionInspectionAdapter.js";
import { nativeModelSourceKey } from "@agent-anything/model-interaction/protocol";
import {createHash} from "node:crypto";

function publishedRef(r:InspectionRecorder,runId:string,f:{owner:string;kind:string;id:string;revision:string}){
  return r.ref(f.owner,"event",f.kind+":"+createHash("sha256").update(f.id).digest("hex"),runId,f.revision);
}
export class RunExecutionInspectionAdapter implements RunExecutionObserver {
  constructor(private readonly recorder: InspectionRecorder) {}
  observe(value: RunExecutionObservation): void {
    const r = this.recorder;
    const ref = (owner: string, kind: Parameters<InspectionRecorder["ref"]>[1], id: string, revision: string | null = null) => r.ref(owner, kind, id, value.runId, revision);
    const run = ref("runtime", "run", value.runId);
    const content = (name: string, data: unknown, stage: string): InspectionContentInput[] => [{ name, class: "agent", stage, mediaType: "application/json", value: data as InspectionJson }];
    if(value.kind==="answer_first_delivery"){
      const {terms,firstUse}=value.delivery,request=ref(terms.request.protocol.owner,"request",terms.request.id,String(terms.request.requestVersion));
      const source=(f:Parameters<typeof publishedRef>[2])=>publishedRef(r,value.runId,f);
      r.offer({subject:request,occurredAt:value.occurredAt,payload:{kind:"event",sequence:null,code:terms.mode,
        name:firstUse?"interaction.answer.first_use":"interaction.answer.first_use_promised"},
        links:[inspectionLink("binding",request,source(terms.basis)),...(firstUse?[inspectionLink("delivers",request,source(firstUse.input)),
          inspectionLink("includes",source(firstUse.input),source(firstUse.part)),inspectionLink("settles",source(firstUse.acceptance),request)]:[])],
        contents:content("Original answer delivery",value.delivery,"committed")});
    }else if(value.kind==="interaction_condition"||value.kind==="interaction_review"){
      const v=value,original=v.kind==="interaction_review"?v.review.request:v.request,w=v.origin.work;
      const request=ref(original.protocol.owner,"request",original.id,String(original.requestVersion));
      const work=r.ref("execution-coordination","event",w.id,w.run.id,w.revision);
      const src=(f:Parameters<typeof publishedRef>[2])=>publishedRef(r,w.run.id,f);
      const condition=src({...v.origin.condition,kind:"work_condition"});
      if(v.kind==="interaction_condition"){
        r.offer({subject:request,occurredAt:v.occurredAt,payload:{kind:"event",sequence:null,code:null,name:"interaction.condition."+v.stage},
          links:[inspectionLink("binding",request,condition),inspectionLink("binding",condition,work)]});
      }else{
        const {decision,receipt,trigger}=v.review,custody=src(decision.custody),route=decision.route;
        const target=route.kind==="publish_successor"?ref(route.successor.protocol.owner,"request",route.successor.id,String(route.successor.requestVersion)):
          src(route.kind==="await_source"?route.wake:route.kind==="transfer"?route.target:route.limitation);
        r.offer({subject:custody,occurredAt:v.occurredAt,payload:{kind:"event",sequence:null,code:route.kind,
          name:receipt?"interaction.review.receipt":"interaction.review.accepted"},
          links:[inspectionLink("binding",request,custody),inspectionLink("observes",custody,src(trigger)),
            inspectionLink("observes",custody,src(decision.basis)),inspectionLink("binding",custody,target),
            ...(receipt?[inspectionLink("settles",src(receipt),custody)]:[])]});
      }
    }else if(value.kind==="dormant_interaction_receipt"){
      const receipt=ref("interaction","event",value.receiptId),request=ref(value.request.protocol.owner,"request",value.request.id,String(value.request.requestVersion));
      r.offer({subject:receipt,occurredAt:value.occurredAt,payload:{kind:"event",name:"interaction.submission.received",sequence:null,code:null},
        links:[inspectionLink("contains",run,receipt),inspectionLink("binding",request,receipt),
          inspectionLink("includes",ref("execution-store","contribution",value.commitId),receipt)],
        contents:content("Original submission receipt",{submissionId:value.submissionId,request:value.request,commitId:value.commitId},"received")});
    } else if(value.kind==="action_approval_applied"){
      const grant=ref("permission","event",value.coverageId),request=ref(value.request.protocol.owner,"request",value.request.id,String(value.request.requestVersion));
      r.offer({subject:grant,occurredAt:value.occurredAt,payload:{kind:"event",name:"approval.action_coverage.applied",sequence:null,code:null},
        links:[inspectionLink("produces",request,grant),inspectionLink("binding",grant,ref("action-execution","action",value.actionId)),
          inspectionLink("produces",ref(value.application.owner,"event",value.application.applicationId),grant)]});
    } else if(value.kind==="work_arrangement"){
      const e=value.entry;
      const workRef=(w:{run:{id:string};id:string;revision:string})=>r.ref("execution-coordination","event",w.id,w.run.id,w.revision);
      const owner=e.kind==="entrusted"?e.origin.work.run.id:e.kind==="claim"?e.input.work.run.id:e.runId;
      const decisionRef=(d:Parameters<typeof publishedRef>[2])=>publishedRef(r,owner,d);
      if(e.kind==="condition_observed"){
        const v=e.finding,subject=decisionRef(v.fact),condition=decisionRef({...v.condition,kind:"work_condition"});
        r.offer({subject,occurredAt:value.occurredAt,payload:{kind:"event",sequence:value.sequence,name:"work.condition."+v.status,code:null},
          links:[inspectionLink("observes",subject,condition),...(v.previous?[inspectionLink("binding",decisionRef(v.previous),subject)]:[])]});return;
      }
      if(e.kind==="dependency_registered"){
        const {use,basis}=e.registration,work=workRef(use.work);
        const condition=decisionRef({...use.condition,kind:"work_condition"});
        const registration=decisionRef({owner:"execution-coordination",kind:"condition_use",revision:"1",
          id:JSON.stringify([use.work.id,use.work.revision,use.condition.owner,use.condition.id,use.condition.revision])});
        r.offer({subject:registration,occurredAt:value.occurredAt,
          payload:{kind:"event",name:"work.dependency.registered",sequence:value.sequence,code:null},
          links:[inspectionLink("binding",work,registration),inspectionLink("binding",registration,condition),
            inspectionLink("observes",registration,decisionRef(basis.arrangement)),inspectionLink("observes",registration,decisionRef(basis.requirement))],
          contents:content("Registered work dependency",e.registration,"committed")});return;
      }
      const subject=e.kind==="entrusted"?workRef(e.origin.work):decisionRef(
        e.result.kind==="pending_decision"?e.result.custody:e.result.decision);
      const links=[inspectionLink("contains",run,subject)];
      // One relation per observation: increasing the affected scope must not make
      // the original decision exceed the recorder's per-record admission limit.
      const relation=(at:typeof subject,name:string,link:ReturnType<typeof inspectionLink>,original?:unknown)=>
        r.offer({subject:at,occurredAt:value.occurredAt,payload:{kind:"event",name:"work.relation."+name,sequence:value.sequence,code:null},
          links:[link],...(original?{contents:content("Original source reference",original,"bound")}:{})});
      if(e.kind==="entrusted"){
        relation(subject,"original_condition",inspectionLink("binding",subject,decisionRef({...e.origin.condition,kind:"work_condition"})),e.origin);
        links.push(inspectionLink("binding",r.ref("action-execution","action",e.actionId,e.execution?.executorRunId??owner,null),subject));
        if(e.execution)links.push(inspectionLink("binding",r.ref("runtime","action",e.execution.parentRunActionId,owner,null),subject));
      }
      if(e.kind==="claim")links.push(inspectionLink("binding",workRef(e.input.work),subject),
        inspectionLink("binding",ref("action-execution","attempt",e.input.subject.action.id+":"+e.input.attempt.id),subject));
      if(e.kind==="claim" && e.result.kind==="withheld")
        for(const basis of e.result.basis)relation(subject,"withheld_by",inspectionLink("binding",decisionRef(basis),subject),basis);
      if(e.kind==="withdrawal"){
        links.push(inspectionLink("binding",workRef(e.input.work),subject),inspectionLink("produces",decisionRef(e.input.ref),subject));
      }
      if(e.kind==="send_right"){
        const c=e.claim;
        links.push(inspectionLink("binding",workRef(c.work),subject),
          inspectionLink("binding",r.ref("action-execution","attempt",c.subject.action.id+":"+c.attempt.id,e.executorRunId),subject));
        if(e.withdrawal)links.push(inspectionLink("observes",subject,decisionRef(e.withdrawal)));
      }
      if(e.kind==="observation"){
        const original=e.input.claim,work=workRef(original.work);
        const attempt=r.ref("action-execution","attempt",original.subject.action.id+":"+original.attempt.id,e.executorRunId);
        links.push(inspectionLink("binding",work,subject),inspectionLink("produces",decisionRef(e.input.ref),subject),
          inspectionLink("observes",subject,attempt));
        relation(subject,"observation_withdrawal",inspectionLink("observes",subject,decisionRef(e.input.withdrawal)));
        if(e.result.kind==="observation_recorded"&&e.result.finding.source==="original_observer"){
          new ActionExecutionInspectionAdapter(r).observe({kind:"attempt_observed",runId:e.executorRunId,
            actionId:original.subject.action.id,attemptId:original.attempt.id,occurredAt:value.occurredAt,
            status:e.result.finding.status,evidenceRefs:e.result.finding.evidenceRefs,code:e.result.finding.code});
        }
        if(e.result.kind==="observation_recorded")for(const id of e.result.finding.evidenceRefs){
          const basis=r.ref("action-execution","event","observation:"+createHash("sha256").update(id).digest("hex"),e.executorRunId);
          relation(subject,"original_observation",inspectionLink("observes",subject,basis));
        }
      }
      if(e.kind==="proposal"){
        const p=ref(e.input.ref.owner,"control",e.input.ref.id,e.input.ref.revision);
        r.offer({subject:p,occurredAt:value.occurredAt,payload:{kind:"event",name:"work.change.proposed",sequence:value.sequence,code:null},
          links:e.input.ref.owner==="runtime" && e.input.ref.kind==="model_call"?[inspectionLink("trigger",ref("runtime","call",e.input.ref.id),p)]:[],
          contents:content("Original work proposal",{ref:e.input.ref,replacement:e.input.replacement,rationale:e.input.rationale??null},"proposed")});
        links.push(inspectionLink("produces",p,subject));
        for(const work of e.input.replace)relation(subject,"replaces",inspectionLink("binding",workRef(work),subject));
        for(const work of e.input.preserve)relation(p,"preserves",inspectionLink("binding",workRef(work),p));
        for(const name of ["evidence","constraints"] as const)for(const source of e.input[name])
          relation(p,name,inspectionLink("observes",p,decisionRef(source)),source);
        if(e.assessment)for(const basis of e.assessment.basis)
          relation(subject,"assessed_basis",inspectionLink("observes",subject,decisionRef(basis)),basis);
        if(e.result.kind==="accepted"){
          for(const work of e.result.revisions)relation(subject,"successor",inspectionLink("produces",subject,workRef(work)));
          for(const use of e.result.remaining){
            relation(subject,"remaining_condition",inspectionLink("binding",subject,workRef(use.work)),use);
            relation(workRef(use.work),"required_condition",inspectionLink("binding",workRef(use.work),decisionRef({...use.condition,kind:"work_condition"})));
          }
        }
        if(e.result.kind==="not_accepted" && e.result.reason==="original_dispatch_claimed")
          for(const basis of e.result.basis)relation(subject,"occupied_by",inspectionLink("binding",decisionRef(basis),subject),basis);
      }
      r.offer({subject,occurredAt:value.occurredAt,payload:{kind:"event",sequence:value.sequence,
        name:e.kind==="entrusted"?"work.entrusted":e.kind==="withdrawal"?"work.withdrawal.received":e.kind==="send_right"?"work.send_right."+e.result.kind:e.kind==="observation"?"work.attempt."+e.result.kind:(e.kind==="claim"?"work.dispatch.":"work.change.")+e.result.kind,
        code:e.kind==="proposal"&&e.result.kind==="not_accepted"?e.result.reason:null},links,contents:content("Work decision record",
          e.kind==="proposal"?{proposal:e.input.ref,outcome:e.result.kind,
            decision:e.result.kind==="pending_decision"?e.result.custody:e.result.decision,
            ...(e.result.kind==="pending_decision"?{successorOwner:e.result.successorOwner,deliveryCommitment:e.result.deliveryCommitment}:{}),
            ...(e.result.kind==="not_accepted"?{reason:e.result.reason}:{})}:e,"committed")});
    } else if (value.kind === "execution_recovery") {
      const recovery = ref("runtime", "operation", value.recoveryId);
      const checkpoint = value.checkpointId ? ref("execution-store", "contribution", value.checkpointId, String(value.revision)) : null;
      r.offer({subject: recovery, occurredAt: value.occurredAt,
        payload: {kind: "event", name: `execution.recovery.${value.stage}`, sequence: null, code: value.code},
        links: [inspectionLink("contains", run, recovery), ...(checkpoint ? [inspectionLink("includes", checkpoint, recovery)] : [])],
        contents: content("Execution recovery", value, value.stage)});
    } else if (value.kind === "run_input") {
      const input = ref("runtime", "contribution", `${value.runId}:input`, "1");
      const configuration = ref("runtime", "contribution", `${value.runId}:configuration`, "1");
      const task = ref("agent-core", "contribution", value.input.task.id, "1");
      for (const [subject, name, data] of [[input, "Run input", value.input], [configuration, "Run configuration", value.configuration], [task, "Task", value.input.task]] as const) {
        r.offer({subject, occurredAt: value.occurredAt, payload: {kind: "event", name, sequence: null, code: null},
          links: [inspectionLink("binding", subject, run)], contents: content(name, data, "bound")});
      }
      for (const item of value.input.items) {
        const subject = ref("agent-core", "contribution", item.id, "1");
        r.offer({subject, occurredAt: value.occurredAt,
          payload: {kind: "event", name: "run_input_item.bound", sequence: null, code: null},
          links: [inspectionLink("contains", input, subject)], contents: content("Bound input item", item, "bound")});
      }
      if (value.delegationRequest) {
        const request = value.delegationRequest;
        const subject = r.ref("agent-runtime", "contribution", request.ref.id, request.origin.parent.run.id, request.ref.revision);
        r.offer({subject, occurredAt: value.occurredAt,
          payload: {kind: "event", name: "delegation_request.bound", sequence: null, code: null},
          links: [inspectionLink("produces", r.ref("runtime", "action", request.origin.parent.action.id, request.origin.parent.run.id), subject),
            inspectionLink("binding", subject, run)], contents: content("Accepted delegation request", request, "bound")});
      }
    } else if (value.kind === "operation_request") {
      const request = ref("operations", "contribution", `${value.invocationId}:request`, "1");
      const operation = ref("operations", "operation", value.invocationId);
      r.offer({subject: request, occurredAt: value.occurredAt,
        payload: {kind: "event", name: "operation.request", sequence: null, code: null},
        links: [inspectionLink("produces", ref("runtime", "action", value.parentRunActionId), request), inspectionLink("includes", request, operation)],
        contents: content("Operation request", {operation: value.operation, requestOrigin: value.requestOrigin, request: value.request}, "received")});
    } else if (value.kind === "operation_binding") {
      const binding = ref("operations", "contribution", `${value.invocationId}:binding`, "1");
      r.offer({subject: binding, occurredAt: value.occurredAt,
        payload: {kind: "event", name: "operation.binding", sequence: null, code: value.resolution.status === "resolved" ? null : value.resolution.code},
        links: [inspectionLink("transforms", ref("operations", "contribution", `${value.invocationId}:request`, "1"), binding), inspectionLink("binding", binding, ref("operations", "operation", value.invocationId))],
        contents: content("Operation binding resolution", value.resolution, "resolved")});
    } else if (value.kind === "operation_result") {
      const result = ref("operations", "contribution", value.result.ref.id);
      const publication=publishedRef(r,value.runId,{owner:value.result.semanticOwner,kind:"operation_result",id:value.result.ref.id,revision:value.result.binding.revision});
      r.offer({subject:publication,occurredAt:value.occurredAt,payload:{kind:"event",name:"operation.result.source",sequence:null,code:null},
        links:[inspectionLink("produces",result,publication)]});
      r.offer({subject: result, occurredAt: value.occurredAt, payload: {kind: "event", name: "operation.result", sequence: null, code: value.result.failure?.code ?? null},
        links: [inspectionLink("produces", ref("operations", "operation", value.invocationId), result),
          ...value.result.lowerRefs.filter(lower=>lower.kind === "process_observation").map(lower=>
            inspectionLink("produces",ref(lower.owner,"process-observation",lower.id,lower.revision),result)),
          ...value.result.lowerRefs.filter(lower=>lower.kind === "process_output_search").map(lower=>
            inspectionLink("produces",ref(lower.owner,"contribution",lower.id,lower.revision),result))],
        contents: content("Operation result", value.result, "settled")});
    } else if (value.kind === "operation_result_validation") {
      const result = ref("operations", "contribution", value.validation.result.id);
      const validation = ref("operations", "contribution", `${value.validation.result.id}:validation`, "1");
      const accepted = ref("operations", "contribution", value.acceptedResult.id);
      r.offer({subject: validation, occurredAt: value.occurredAt,
        payload: {kind: "event", name: "operation.result.validated", sequence: null, code: value.validation.code},
        links: [inspectionLink("includes", result, validation, {operation: "result_contract.validate"}),
          ...(value.acceptedResult.id === value.validation.result.id ? [] : [
            inspectionLink("produces", validation, accepted, {operation: "result_contract.rejected_output"})])],
        contents: content("Operation result validation", value.validation, "validated")});
    } else if (value.kind === "scheduling") {
      const call = ref("runtime", "call", value.call.id);
      if (value.call.turnId === null) {
        const source = value.call.nativeSource;
        new ProtocolEvidenceInspectionAdapter(r).source(source);
        r.offer({ subject: call, occurredAt: value.occurredAt,
          payload: { kind: "scheduling", position: value.position, disposition: value.disposition, rule: value.rule, groupId: value.groupId, reason: value.reason },
          links: [inspectionLink("binding", r.ref(source.protocol.id, "event", nativeModelSourceKey(source), source.scope.runId, source.record.revision), call),
            inspectionLink("produces", ref("runtime", "event", value.call.purposeAcceptance.id, value.call.purposeAcceptance.revision), call)],
          contents: content("Candidate admission", value, "admission") });
        return;
      }
      const turn = ref("runtime", "turn", value.call.turnId);
      r.offer({ subject: turn, occurredAt: value.occurredAt,
        payload: { kind: "event", name: "model_turn.observed", sequence: null, code: null },
        links: [inspectionLink("contains", run, turn),
          inspectionLink("materializes", ref("runtime", "request", value.call.controllerRequestId), turn),
          inspectionLink("produces", ref("model-interaction", "request", value.call.providerRequestId), turn)],
      });
      r.offer({ subject: call, occurredAt: value.occurredAt,
        payload: { kind: "scheduling", position: value.position, disposition: value.disposition, rule: value.rule, groupId: value.groupId, reason: value.reason },
        links: [inspectionLink("contains", turn, call)],
        contents: content("Candidate admission", value, "admission"),
      });
    } else if (value.kind === "retry_event") {
      const event = value.event;
      const operation = ref("retry", "operation", event.operationId);
      const attemptId = "attemptId" in event ? event.attemptId : "afterAttemptId" in event ? event.afterAttemptId : null;
      const subject = attemptId ? ref("retry", "attempt", attemptId) : operation;
      if (attemptId) r.offer({subject: operation, occurredAt: value.occurredAt,
        payload: {kind: "event", name: "retry.operation.observed", sequence: null, code: null},
        links: [inspectionLink("contains", run, operation)],
        contents: content("Retry operation identity", {runId: event.runId, operationId: event.operationId, owner: event.owner}, "published")});
      r.offer({subject, occurredAt: value.occurredAt,
        payload: {kind: "event", name: event.type, sequence: null, code: "failureCode" in event ? event.failureCode ?? null : null},
        links: [inspectionLink("contains", run, operation), ...(attemptId ? [inspectionLink("contains", operation, subject)] : [])],
        contents: content("Retry event", event, "published"),
      });
    } else if (value.kind === "input_delivery_prepared") {
      const batch = ref("agent-runtime", "contribution", value.batch.id, value.batch.revision);
      r.offer({subject: batch, occurredAt: value.occurredAt,
        payload: {kind: "event", name: "input_delivery.prepared", sequence: null, code: null},
        links: [inspectionLink("binding", batch, ref("runtime", "turn", value.turnId)),
          ...value.batch.entries.map(entry => inspectionLink("includes",
            ref(entry.source.owner, "contribution", entry.source.id, entry.source.revision), batch))],
        contents: content("Prepared input delivery", value.batch, "prepared")});
    } else if (value.kind === "controller_decision") {
      const turn = ref("runtime", "turn", value.turnId);
      const decision = ref("runtime", "contribution", `${value.turnId}:decision`, String(value.basisRevision));
      r.offer({subject: decision, occurredAt: value.occurredAt,
        payload: {kind: "event", name: "controller.decision", sequence: null, code: null},
        links: [inspectionLink("produces", turn, decision)],
        contents: content("Typed Controller decision", value.decision, "validated"),
      });
    } else if (value.kind === "context_source") {
      r.offer({subject: ref(value.source.owner, "contribution", contextSourceId(value.source), value.source.revision), occurredAt: value.occurredAt,
        payload: {kind: "event", name: `context.source.${value.source.kind}`, sequence: null, code: null},
        links: [inspectionLink("contains", run, ref(value.source.owner, "contribution", contextSourceId(value.source), value.source.revision)),
          ...(value.inputs ?? []).map(input => inspectionLink("includes", ref(input.owner, "contribution", contextSourceId(input), input.revision),
            ref(value.source.owner, "contribution", contextSourceId(value.source), value.source.revision), {operation: "context_source_assembly"}))],
        contents: content("Context source material", {source: value.source, value: value.value}, "source")});
    } else if (value.kind === "context_committed") {
      const context = ref("context", "context", value.context.ref.id, String(value.context.ref.version));
      r.offer({ subject: context, occurredAt: value.occurredAt, payload: { kind: "event", name: "context.committed", sequence: value.context.ref.version, code: null }, links: [inspectionLink("contains", run, context)], contents: content("Active Context", value.context, "committed") });
      for (const item of value.context.items) {
        const contributionRef = "contribution" in item ? item.contribution.ref : item.contributionRef;
        const source = "contribution" in item ? item.contribution.source : item.source;
        const contribution = ref("context", "contribution", contributionRef.id, contributionRef.revision);
        const sourceRef = ref(source.owner, "contribution", contextSourceId(source), source.revision);
        const included = item.lifecycle.kind === "active";
        r.offer({ subject: contribution, occurredAt: value.occurredAt,
          payload: { kind: "transfer", stage: included ? "included" : "omitted", producerId: source.id, consumerId: context.id, operation: item.lifecycle.kind },
          links: [inspectionLink("produces", sourceRef, contribution, { operation: source.kind }), inspectionLink(included ? "includes" : "omits", contribution, context)],
          contents: content("Context item", item, "admitted"),
        });
      }
    } else if (value.kind === "context_projection") {
      const manifest = value.manifest;
      const context = ref("context", "context", manifest.activeContext.id, String(manifest.activeContext.version));
      const projected = ref("context", "contribution", manifest.projectionId, String(manifest.activeContext.version));
      const manifestRef = ref("context", "context", manifest.id);
      const recordId = `${value.runId}:projection:${manifest.id}`;
      r.offer({ id: recordId, subject: projected, occurredAt: value.occurredAt, payload: { kind: "event", name: "context.projected", sequence: null, code: value.projection ? null : "projection_blocked" },
        links: [inspectionLink("transforms", context, projected), inspectionLink("binding", manifestRef, projected)],
        contents: [...content("Context projection", value.projection, "projected"), ...content("Projection Manifest", manifest, "manifest")],
      });
      r.offer({ id: `${recordId}:manifest`, subject: manifestRef, occurredAt: value.occurredAt,
        payload: { kind: "event", name: "projection_manifest.recorded", sequence: null, code: null },
        links: [inspectionLink("binding", manifestRef, projected, {
          sourceLocation: { contentId: inspectionContentId(recordId, 1), partId: null, jsonPointer: "", stage: "manifest" },
        })],
      });
      for (const [index, item] of manifest.records.entries()) {
        const contribution = ref("context", "contribution", item.contribution.id, item.contribution.revision);
        const included = ["included", "transformed", "referenced"].includes(item.disposition);
        const blockIndex = value.projection?.blocks.findIndex((block) => block.item.id === item.item.id) ?? -1;
        r.offer({ subject: contribution, occurredAt: value.occurredAt,
          payload: { kind: "transfer", stage: included ? item.disposition === "included" ? "included" : "transformed" : "omitted", producerId: contribution.id, consumerId: projected.id, operation: item.reason },
          links: [inspectionLink(included ? item.transformation ? "transforms" : "includes" : "omits", contribution, projected, {
            operation: item.reason,
            sourceLocation: { contentId: inspectionContentId(recordId, 1), partId: item.item.id, jsonPointer: `/records/${index}`, stage: "manifest" },
            targetLocation: blockIndex < 0 ? null : { contentId: inspectionContentId(recordId), partId: item.item.id, jsonPointer: `/blocks/${blockIndex}`, stage: "projected" },
          })],
        });
      }
    } else if (value.kind === "descendant_result") {
      const child=value.raw?.runId??value.projected.correlation.child.run.id;
      const raw = r.ref("runtime", "run", child, child);
      const result = ref("agent-runtime", "contribution", value.projected.ref.id, value.projected.ref.revision);
      if(value.narrative) {
        const source=value.narrative.source;
        const narrative=r.ref("agent-runtime","contribution",source.recordId,source.runId,source.digest);
        r.offer({id:`${source.recordId}:retained`,subject:narrative,occurredAt:value.occurredAt,
          payload:{kind:"event",name:"descendant.report.retained",sequence:null,code:null},
          links:[inspectionLink("produces",raw,narrative),inspectionLink("includes",result,narrative)],
          contents:content("Retained Child report",value.narrative,"retained_report")});
      }
      const relation = value.projected.correlation.relation;
      r.offer({subject: ref("runtime", "contribution", relation.ref.id), occurredAt: value.occurredAt,
        payload: {kind: "event", name: "descendant.relation", sequence: null, code: null},
        links: [inspectionLink("binding", ref("runtime", "contribution", relation.ref.id), raw)],
        contents: content("Descendant relation", relation, "recorded")});
      const id = `${value.runId}:descendant-result:${value.projected.ref.id}`;
      r.offer({ id, subject: result, occurredAt: value.occurredAt,
        payload: { kind: "transfer", stage: "transformed", producerId: child, consumerId: value.runId, operation: "delegation_result_projection" },
        links: [inspectionLink("transforms", raw, result, {
          operation: "delegation_result_projection",
          sourceLocation: value.raw?{ contentId: inspectionContentId(id), partId: null, jsonPointer: "", stage: "raw_result" }:null,
          targetLocation: { contentId: inspectionContentId(id, value.raw?1:0), partId: null, jsonPointer: "", stage: "delegation_result" },
        }), inspectionLink("produces", ref("runtime", "action", value.parentRunActionId), result)],
        contents: [...(value.raw?content("Child RunResult", value.raw, "raw_result"):[]), ...content("Delegation Result", value.projected, "delegation_result")],
      });
    } else if (value.kind === "tool_exposure") {
      const name = (tool: typeof value.selected[number]) => `${tool.tool.namespace}.${tool.tool.name}`;
      const turn = ref("runtime", "turn", value.turnId);
      const request = ref("runtime", "request", value.proof.controllerRequestId);
      r.offer({ subject: request, occurredAt: value.occurredAt,
        payload: { kind: "event", name: "controller_request.exposure_resolved", sequence: null, code: null },
        links: [inspectionLink("materializes", turn, request)],
      });
      r.offer({ subject: turn, occurredAt: value.occurredAt, payload: { kind: "exposure", requestId: value.proof.controllerRequestId,
        selected: value.selected.map(name), exposed: value.exposure.exposedTools.map(name),
        omitted: value.exposure.omissions.map((omission) => ({ id: name(omission.tool), reason: omission.reason })) },
        links: [inspectionLink("materializes", turn, ref("runtime", "request", value.proof.controllerRequestId)), ...value.exposure.exposedTools.map((tool) => inspectionLink("binding", r.ref("tools", "definition", name(tool), null, tool.revision), turn))],
        contents: [{ name: "Exposure proof and Catalog", class: "definition", stage: "exposed", mediaType: "application/json", value: { exposure: value.exposure, proof: value.proof } as unknown as InspectionJson }],
      });
    } else if (value.kind === "composite") {
      const composite = ref("operation-composition", "operation", value.snapshot.compositeId);
      r.offer({ subject: composite, occurredAt: value.occurredAt, payload: { kind: "event", name: "composite.snapshot", sequence: value.snapshot.revision, code: null },
        links: [inspectionLink("contains", ref("runtime", "action", value.parentRunActionId), composite)],
        contents: [...content("Composite definition", value.definition, "definition"), ...content("Composite snapshot", value.snapshot, "committed")],
      });
      for (const node of value.definition.nodes) {
        const state = value.snapshot.nodes.find((candidate) => candidate.nodeId === node.id)!;
        const nodeRef = ref("operation-composition", "operation", `${composite.id}:${node.id}`);
        const links: NonNullable<InspectionRecordInput["links"]>[number][] = [inspectionLink("contains", composite, nodeRef)];
        if (state.runAction) links.push(inspectionLink("materializes", nodeRef, ref("runtime", "action", state.runAction.id)));
        r.offer({ subject: nodeRef, occurredAt: value.occurredAt, payload: { kind: "event", name: `composite.node.${state.lifecycle}`, sequence: value.snapshot.revision, code: state.settlement?.failure?.code ?? null }, links, contents: content("Composite node", { definition: node, state }, "committed") });
        if (value.snapshot.revision === 0) for (const dependency of node.dependencies) {
          const prerequisite = ref("operation-composition", "operation", `${composite.id}:${dependency.nodeId}`);
          r.offer({ subject: nodeRef, occurredAt: null, payload: { kind: "dependency", condition: dependency.requirement, status: "registered", prerequisiteId: prerequisite.id, dependentId: nodeRef.id }, links: [inspectionLink("prerequisite", prerequisite, nodeRef, { condition: dependency.requirement })] });
        }
      }
    }
  }
}

function contextSourceId(source: {readonly kind: string; readonly id: string}): string {
  return ["run_state", "run_plan", "controller_feedback"].includes(source.kind) ? `${source.kind}:${source.id}` : source.id;
}
