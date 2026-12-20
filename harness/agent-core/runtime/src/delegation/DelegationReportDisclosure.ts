import {createHash} from "node:crypto";
import {snapshotContextMaterialRefs,type ContextMaterialRef} from "@agent-anything/context/material";
import {strictRecord,token,deepFreeze,createDelegationContractIdentity} from "./DelegationContract.js";
import type {DelegationRequest} from "./DelegationRequest.js";
import type {DelegationNarrativeOrigin} from "./DelegationNarrativeSource.js";
import type {RunResult} from "../run/index.js";

type Fact=DelegationNarrativeOrigin;
export interface ReportReception {
  readonly id:string;
  readonly root:string;readonly child:string;readonly parent:string;readonly recipientId:string;
  readonly request:{readonly id:string;readonly revision:string};readonly relationId:string;
  readonly purpose:"task";readonly generation:1;
}
/** Identity of an obligation to issue the first purpose, not evidence of permission to disclose. */
export function reportReception(request:DelegationRequest,child:string,relationId:string,recipientId:string):ReportReception{
  if(!request.task.metadata.reportPublisher||request.task.metadata.reportDisclosureRule!=="authorized_parts_v2")
    throw new TypeError("report_reception_not_bound");
  const fields={root:request.origin.root.run.id,parent:request.origin.parent.run.id,child:token(child,"child"),
    recipientId:token(recipientId,"recipient"),request:{id:request.ref.id,revision:request.ref.revision},
    relationId:token(relationId,"relation"),purpose:"task" as const,generation:1 as const};
  return deepFreeze({id:createDelegationContractIdentity("report-reception.v1",fields),...fields});
}
export interface ReportAudience {
  readonly child:string;readonly parent:string;readonly requestId:string;readonly requestRevision:string;
  readonly terminalId:string;readonly terminalRevision:string;readonly purpose:"task";
}
type Part = {readonly source:Fact;readonly grant:Fact} & (
  | {readonly kind:"text";readonly digest:string}
  | {readonly kind:"material";readonly reference:ContextMaterialRef});
/** Only recipient-safe source and grant handles belong here. Private deliberations remain at the publisher. */
export interface ReportPublication {
  readonly format?:"authorized_parts_v2";
  readonly audience:ReportAudience;readonly publisher:{readonly id:string;readonly revision:string};
  /** Relative to the promised deliverable, not a count of withheld sources. */
  readonly outcome:"report"|"partial"|"limitation";
  readonly narrativeDigest:string|null;
  readonly receipt:Fact;readonly parts:readonly Part[];
}
export interface SourceReportDisposition {
  readonly kind:"source_only";
  readonly audience:ReportAudience;
  readonly publisher:{readonly id:string;readonly revision:string};
  /** Owned by the Child. Never serialize this reference into a Parent result. */
  readonly receipt:Fact;
}
export interface ClosedReportPurpose {
  readonly kind:"recipient_closed";readonly audience:ReportAudience;readonly receipt:Fact;readonly publisher:ReportPublication["publisher"];
}
export type ReportSelectionOwner=(publication:ReportPublication)=>Promise<{readonly kind:"selected"}|ClosedReportPurpose>;
export type RetainedReportDecision = SourceReportDisposition | {
  readonly kind:"publishable"; readonly publication:ReportPublication; readonly texts:readonly string[];
};
type ReportRequest={request:DelegationRequest;result:RunResult;audience:ReportAudience};
export interface DelegationReportPublisher {
  readonly binding:{readonly id:string;readonly revision:string};
  /** Read only decisions retained by this publisher for the exact original terminal revision. */
  readDecision?(input:ReportRequest):Promise<RetainedReportDecision>;
  /** Decoder for work originally admitted under the legacy publication contract. */
  read?(input:ReportRequest):
    Promise<{publication:ReportPublication;texts:readonly string[]}>;
}
export function reportAudience(req:DelegationRequest,result:RunResult):ReportAudience {
  return {parent:req.origin.parent.run.id,child:result.runId,requestId:req.ref.id,requestRevision:req.ref.revision,
    terminalId:result.settlement.cause.id,terminalRevision:result.settlement.cause.revision,purpose:"task"};
}
export function reportTextDigest(text:string){return "sha256:"+createHash("sha256").update(text,"utf8").digest("hex");}
function fact(f:Fact):Fact{
  strictRecord(f,"report fact",["owner","kind","id","revision"]);
  return {owner:token(f.owner,"owner"),kind:token(f.kind,"kind"),id:token(f.id,"id"),revision:token(f.revision,"revision")};
}
export function retainReportPublication(value:ReportPublication,a:ReportAudience):ReportPublication {
  strictRecord(value,"report publication",["format","audience","publisher","outcome","receipt","parts","narrativeDigest"]);
  strictRecord(value.audience,"report audience",Object.keys(a));strictRecord(value.publisher,"report publisher",["id","revision"]);
  for(const key of Object.keys(a) as (keyof ReportAudience)[])if(value.audience[key]!==a[key])throw new Error("report_audience_mismatch");
  if(!Array.isArray(value.parts)||value.parts.length>128)throw new Error("report_parts_invalid");
  if(value.format!==undefined&&value.format!=="authorized_parts_v2")throw new Error("report_publication_format_invalid");
  if(!["report","partial","limitation"].includes(value.outcome)||(value.format==="authorized_parts_v2"
      ?value.parts.length===0:(value.outcome==="limitation")!==(value.parts.length===0)))
    throw new Error("report_publication_outcome_invalid");
  const parts=value.parts.map((p:Part):Part=>{
    strictRecord(p,"report part",["kind","source","grant",p.kind==="text"?"digest":"reference"]);
    const proof={source:fact(p.source),grant:fact(p.grant)};
    if(p.kind==="text"&&/^sha256:[0-9a-f]{64}$/.test(p.digest))return {...proof,kind:"text",digest:p.digest};
    if(p.kind==="material")return {...proof,kind:"material",reference:snapshotContextMaterialRefs([p.reference])[0]!};
    throw new Error("report_part_invalid");
  });
  if(parts.some(p=>p.kind==="text")?typeof value.narrativeDigest!=="string"||!/^sha256:[0-9a-f]{64}$/.test(value.narrativeDigest):value.narrativeDigest!==null)
    throw new Error("report_publication_digest_invalid");
  return deepFreeze({...(value.format?{format:value.format}:{}),audience:{...a},publisher:{id:token(value.publisher.id,"publisher"),revision:token(value.publisher.revision,"revision")},
    outcome:value.outcome,narrativeDigest:value.narrativeDigest,receipt:fact(value.receipt),parts});
}
export function originalSourceDisposition<T extends SourceReportDisposition|ClosedReportPurpose>(decision:T,request:DelegationRequest,result:RunResult){
  strictRecord(decision,"source report disposition",["kind","audience","publisher","receipt"]);
  const a=reportAudience(request,result),pinned=request.task.metadata.reportPublisher as DelegationReportPublisher["binding"]|undefined;
  strictRecord(decision.audience,"report audience",Object.keys(a));
  strictRecord(decision.publisher,"report publisher",["id","revision"]);
  if((decision.kind!=="source_only"&&decision.kind!=="recipient_closed")||request.task.metadata.reportDisclosureRule!=="authorized_parts_v2"||!pinned||
    decision.publisher.id!==pinned.id||decision.publisher.revision!==pinned.revision||
    (Object.keys(a) as (keyof ReportAudience)[]).some(k=>decision.audience[k]!==a[k]))throw new Error("source_report_disposition_scope_invalid");
  return deepFreeze({kind:decision.kind,audience:a,publisher:{...decision.publisher},receipt:fact(decision.receipt)});
}
export async function readDisclosedReport(owner:DelegationReportPublisher,request:DelegationRequest,result:RunResult,select?:ReportSelectionOwner){
  const audience=reportAudience(request,result),input={request,result,audience:{...audience}},rule=request.task.metadata.reportDisclosureRule;
  let selection:{publication:ReportPublication;texts:readonly string[]};
  if(rule==="authorized_parts_v2"){
    if(!owner.readDecision)throw new Error("original_report_decision_reader_unavailable");
    const decision=await owner.readDecision(input);
    if(decision.kind==="source_only")return {sourceOnly:originalSourceDisposition(decision,request,result),publication:null,narrative:null};
    if(decision.kind!=="publishable"||decision.publication.format!==rule)throw new Error("report_publication_format_invalid");
    selection=decision;
  }else{
    if(rule!==undefined||!owner.read)throw new Error("original_report_decision_reader_unavailable");
    selection=await owner.read(input);
    if(selection.publication.format!==undefined)throw new Error("report_publication_format_invalid");
  }
  const publication=retainReportPublication(selection.publication,audience);
  if(publication.publisher.id!==owner.binding.id||publication.publisher.revision!==owner.binding.revision)
    throw new Error("report_publisher_mismatch");
  const text=publication.parts.filter(p=>p.kind==="text");
  if(!Array.isArray(selection.texts)||selection.texts.length!==text.length||
    text.some((p,i)=>typeof selection.texts[i]!=="string"||reportTextDigest(selection.texts[i]!)!==p.digest))
    throw new Error("report_published_bytes_mismatch");
  const narrative=text.length?{text:selection.texts.join("\n"),origins:text.map(p=>p.source)}:null;
  if((narrative?reportTextDigest(narrative.text):null)!==publication.narrativeDigest)throw new Error("report_published_bytes_mismatch");
  if(rule==="authorized_parts_v2"){
    if(!select)throw new Error("report_selection_owner_unavailable");
    const use=await select(publication);
    if(use.kind==="recipient_closed")return {publication:null,narrative:null,sourceOnly:originalSourceDisposition(use,request,result)};
    if(use.kind!=="selected")throw new Error("report_selection_unconfirmed");
  }
  return {publication,narrative,sourceOnly:null};
}
