import type Database from "better-sqlite3";
import type {ReportReception} from "@agent-anything/agent-runtime/delegation";
import {modelInputValueDigest as digest} from "@agent-anything/model-interaction/input";
import type {RunExecutionControl} from "./RunExecutionControl.js";

export const REPORT_PURPOSE_SCHEMA=`
CREATE TABLE report_receptions(id TEXT PRIMARY KEY,root TEXT NOT NULL,parent TEXT NOT NULL,child TEXT NOT NULL UNIQUE,value TEXT NOT NULL,digest TEXT NOT NULL,confirmed INTEGER NOT NULL DEFAULT 0);
CREATE INDEX report_reception_due ON report_receptions(root,confirmed,id);
CREATE TABLE report_purpose_events(id TEXT NOT NULL,kind TEXT NOT NULL,value TEXT NOT NULL,digest TEXT NOT NULL,PRIMARY KEY(id,kind));
CREATE TABLE report_selections(child TEXT PRIMARY KEY,value TEXT NOT NULL,digest TEXT NOT NULL);
CREATE TABLE report_source_decisions(child TEXT PRIMARY KEY,value TEXT NOT NULL,digest TEXT NOT NULL);
`;
type Basis=Pick<RunExecutionControl,"commitId"|"revision">;
export interface ReportPurposeReceipt {readonly id:string;readonly kind:"issued"|"closed";readonly basis:Basis;readonly authority?:string;}

function decode<T>(row:unknown):T|null {
  if(row===undefined)return null;
  const {value,digest:original}=row as {value:string;digest:string},parsed=JSON.parse(value);
  if(digest(parsed)!==original)throw new TypeError("report_purpose_record_corrupt");
  return parsed as T;
}

/** The source admission and the recipient decision have independent acknowledgements. */
export class ReportPurposeDatabase {
  constructor(private readonly db:Database.Database,private readonly control:(parent:string)=>RunExecutionControl|null,
    private readonly originalReceptionAuthority:(h:ReportReception)=>string){}
  register(h:ReportReception){
    const original=this.get(h.id);
    if(original){if(digest(h)!==digest(original))throw new TypeError("report_reception_identity_conflict");return;}
    this.db.prepare("INSERT INTO report_receptions(id,root,parent,child,value,digest) VALUES (?,?,?,?,?,?)")
      .run(h.id,h.root,h.parent,h.child,JSON.stringify(h),digest(h));
  }
  get(id:string){const h=decode<ReportReception>(this.db.prepare("SELECT value,digest FROM report_receptions WHERE id=?").get(id));
    if(h&&h.id!==id)throw new TypeError("report_reception_identity_conflict");return h;}
  forChild(child:string){
    const h=decode<ReportReception>(this.db.prepare("SELECT value,digest FROM report_receptions WHERE child=?").get(child));
    if(h&&h.child!==child)throw new TypeError("report_reception_identity_conflict");return h;
  }
  due(root:string,after:string|null,limit:number){
    if(!Number.isSafeInteger(limit)||limit<1||limit>64)throw new TypeError("report_reception_page_invalid");
    return this.db.prepare("SELECT id,value,digest FROM report_receptions WHERE root=? AND confirmed=0 AND id>? ORDER BY id LIMIT ?")
      .all(root,after??"",limit).map(row=>{
        const h=decode<ReportReception>(row)!;
        if(h.root!==root||h.id!==(row as {id:string}).id)throw new TypeError("report_reception_identity_conflict");return h;
      });
  }
  event(id:string,kind:ReportPurposeReceipt["kind"]){
    const r=decode<ReportPurposeReceipt>(this.db.prepare("SELECT value,digest FROM report_purpose_events WHERE id=? AND kind=?").get(id,kind));
    if(r&&(r.id!==id||r.kind!==kind))throw new TypeError("report_purpose_receipt_mismatch");return r;
  }
  private append(r:ReportPurposeReceipt){this.db.prepare("INSERT INTO report_purpose_events VALUES (?,?,?,?)").run(r.id,r.kind,JSON.stringify(r),digest(r));return r;}
  issue(h:ReportReception){
    if(digest(this.get(h.id))!==digest(h))throw new TypeError("original_report_reception_unavailable");
    const saved=this.event(h.id,"issued")??this.event(h.id,"closed");if(saved)return saved;
    const authority=this.originalReceptionAuthority(h),current=this.control(h.parent);if(!current)throw new TypeError("report_recipient_control_unavailable");
    return this.append({id:h.id,authority,kind:current.terminal||current.cancelled?"closed":"issued",basis:{commitId:current.commitId,revision:current.revision}});
  }
  /** Only called from acceptance of the Parent's own close instruction. */
  close(parent:string,id:string,basis:Basis){
    const h=this.get(id);if(!h||h.parent!==parent)throw new TypeError("report_purpose_close_scope_invalid");
    const saved=this.event(id,"closed");return saved??this.append({id,kind:"closed",basis});
  }
  confirm(h:ReportReception,r:ReportPurposeReceipt){
    if(digest(this.get(h.id))!==digest(h)||digest(this.event(h.id,r.kind))!==digest(r))throw new TypeError("report_reception_ack_mismatch");
    this.db.prepare("UPDATE report_receptions SET confirmed=1 WHERE id=?").run(h.id);
  }
  open(h:ReportReception){
    const current=this.control(h.parent);
    return !!current&&!current.cancelled&&!current.terminal&&!!this.event(h.id,"issued")&&!this.event(h.id,"closed");
  }
  selection(child:string){
    return decode<{publication:string;disposition:Awaited<ReturnType<import("@agent-anything/agent-runtime/delegation").ReportSelectionOwner>>}>(
      this.db.prepare("SELECT value,digest FROM report_selections WHERE child=?").get(child));
  }
  select(publication:import("@agent-anything/agent-runtime/delegation").ReportPublication){
    const child=publication.audience.child,h=this.forChild(child),hash=digest(publication),prior=this.selection(child);
    const source=this.source<import("@agent-anything/agent-runtime/delegation").RetainedReportDecision>(child);
    if(!h||h.parent!==publication.audience.parent||source?.kind!=="publishable"||digest(source.publication)!==hash)
      throw new TypeError("report_selection_source_mismatch");
    if(prior){if(prior.publication!==hash)throw new TypeError("report_selection_source_mismatch");return prior.disposition;}
    const closed=this.event(h.id,"closed"),control=this.control(h.parent);
    if(!control)throw new TypeError("report_recipient_control_unavailable");
    const basis=closed?.basis??(control.cancelled||control.terminal?{commitId:control.commitId,revision:control.revision}:null);
    if(!basis&&!this.open(h))throw new TypeError("report_purpose_not_issued");
    const disposition=basis?{kind:"recipient_closed" as const,publisher:publication.publisher,audience:publication.audience,
      receipt:{owner:"report-recipient",kind:"closed_purpose",id:basis.commitId,revision:String(basis.revision)}}:{kind:"selected" as const};
    const value={publication:hash,disposition};
    this.db.prepare("INSERT INTO report_selections VALUES (?,?,?)").run(child,JSON.stringify(value),digest(value));
    return disposition;
  }
  source<T>(child:string):T|null{
    return decode<T>(this.db.prepare("SELECT value,digest FROM report_source_decisions WHERE child=?").get(child));
  }
  retainSource(child:string,decision:unknown){
    const saved=this.source(child);
    if(saved!==null){if(digest(saved)!==digest(decision))throw new TypeError("report_source_decision_changed");return;}
    this.db.prepare("INSERT INTO report_source_decisions VALUES (?,?,?)").run(child,JSON.stringify(decision),digest(decision));
  }
}
