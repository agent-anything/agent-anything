import type Database from "better-sqlite3";
import {modelInputValueDigest as digest} from "@agent-anything/model-interaction/input";
import type {HostOriginalInteraction,HostReplyScope} from "@agent-anything/host/transport";
import type {RunCommit} from "@agent-anything/agent-runtime/execution-coordinator";

export const ORIGINAL_REPLY_INDEX_SCHEMA=`
CREATE TABLE reply_candidates(actor TEXT NOT NULL,thread TEXT NOT NULL,run TEXT NOT NULL,key TEXT NOT NULL,request TEXT NOT NULL,
 PRIMARY KEY(actor,thread,key));
CREATE INDEX reply_candidate_run ON reply_candidates(run);
`;

export class OriginalReplyIndex {
  constructor(private readonly db:Database.Database){}
  update(head:RunCommit,scope:HostReplyScope|null){
    const run=head.state.run.id;
    this.db.prepare("DELETE FROM reply_candidates WHERE run=?").run(run);
    if(!scope||head.state.settlement||head.state.cancellationRequest||head.control.cancellation)return;
    const insert=this.db.prepare("INSERT INTO reply_candidates VALUES (?,?,?,?,?)");
    for(const row of head.control.interactions.records){
      if(row.submission||row.settlement)continue;
      const r=row.request.ref;
      insert.run(scope.actorId,scope.threadId,run,digest([run,r]),JSON.stringify(r));
    }
  }
  page(scope:HostReplyScope,after:string|null,limit:number,eligible:(t:HostOriginalInteraction)=>boolean){
    if(!Number.isSafeInteger(limit)||limit<1||limit>64)throw new TypeError("reply_discovery_page_invalid");
    const items:HostOriginalInteraction[]=[];
    const rows=this.db.prepare("SELECT run,key,request FROM reply_candidates WHERE actor=? AND thread=? AND key>? ORDER BY key");
    let last:string|null=null;
    for(const row of rows.iterate(scope.actorId,scope.threadId,after??"") as Iterable<{run:string;key:string;request:string}>){
      const request=JSON.parse(row.request) as HostOriginalInteraction["request"];
      if(row.key!==digest([row.run,request]))throw new TypeError("reply_candidate_corrupt");
      const t={runId:row.run,request};
      if(!eligible(t))continue;
      if(items.length===limit)return {items,next:last};
      items.push(t);last=row.key;
    }
    return {items,next:null};
  }
}
