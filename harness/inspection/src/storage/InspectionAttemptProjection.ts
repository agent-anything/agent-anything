import type Database from "better-sqlite3";

export const ATTEMPT_PROJECTION_SCHEMA = `
CREATE TABLE attempt_projection_progress (
  id INTEGER PRIMARY KEY CHECK(id=1), version INTEGER NOT NULL, cursor INTEGER NOT NULL CHECK(cursor>=0), failure TEXT);
INSERT INTO attempt_projection_progress VALUES (1,1,0,NULL);
CREATE TABLE attempt_projection_sources (
  subject_key TEXT NOT NULL, sequence INTEGER NOT NULL, record_id TEXT NOT NULL,
  PRIMARY KEY(subject_key,sequence), UNIQUE(record_id));
`;

export interface AttemptProjectionPage {
  readonly version:1|null;
  readonly recorded:number;
  readonly projected:number|null;
  readonly status:"unavailable"|"lagging"|"caught_up"|"failed";
  readonly entries:readonly {readonly sequence:number;readonly recordId:string}[];
}

/** Derived references only. Source capture never calls advance(). */
export class InspectionAttemptProjection {
  constructor(private readonly db:Database.Database){}
  failed():boolean {
    return !!this.db.prepare("SELECT 1 FROM attempt_projection_progress WHERE id=1 AND failure IS NOT NULL").get();
  }
  markFailed(){this.db.prepare("UPDATE attempt_projection_progress SET failure='attempt_projection_failed' WHERE id=1").run();}
  cursor():number|null {
    if(!this.db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='attempt_projection_progress'").get())return null;
    const p=this.db.prepare("SELECT version,cursor FROM attempt_projection_progress WHERE id=1").get() as {version:number;cursor:number}|undefined;
    if(p?.version!==1||!Number.isSafeInteger(p.cursor)||p.cursor<0)throw Error("inspection_attempt_projection_invalid");
    return p.cursor;
  }
  advance(recorded:number,limit=100):number {
    if(!Number.isSafeInteger(recorded)||recorded<0||!Number.isSafeInteger(limit)||limit<1||limit>100)
      throw Error("inspection_attempt_projection_bounds_invalid");
    return this.db.transaction(()=>{
      const before=this.cursor();
      if(before===null)throw Error("inspection_attempt_projection_unavailable");
      if(this.failed())throw Error("inspection_attempt_projection_failed");
      if(before>=recorded)return before;
      const head=this.db.prepare("SELECT watermark FROM dataset WHERE id=1").get() as {watermark:number};
      if(recorded>head.watermark)throw Error("inspection_cursor_invalid");
      // The source sequence includes non-attempt records and gaps. Read metadata,
      // never bodies; only cross gaps after exhausting the bounded source range.
      const rows=this.db.prepare("SELECT sequence,id,subject_key,subject_kind,owner FROM records WHERE sequence>? AND sequence<=? ORDER BY sequence LIMIT ?")
        .all(before,recorded,limit) as {sequence:number;id:string;subject_key:string;subject_kind:string;owner:string}[];
      const put=this.db.prepare("INSERT INTO attempt_projection_sources VALUES (?,?,?)");
      for(const r of rows)if(r.subject_kind==="attempt"&&r.owner==="action-execution")put.run(r.subject_key,r.sequence,r.id);
      const after=rows.length===limit?rows[rows.length-1]!.sequence:recorded;
      this.db.prepare("UPDATE attempt_projection_progress SET cursor=? WHERE id=1").run(after);return after;
    }).immediate();
  }
  read(subject:string,recorded:number,after:number,limit:number):AttemptProjectionPage {
    const cursor=this.cursor();
    if(cursor===null)return {version:null,recorded,projected:null,status:"unavailable",entries:[]};
    const projected=Math.min(cursor,recorded);
    const entries=this.db.prepare("SELECT sequence,record_id AS recordId FROM attempt_projection_sources WHERE subject_key=? AND sequence>? AND sequence<=? ORDER BY sequence LIMIT ?")
      .all(subject,after,projected,limit) as {sequence:number;recordId:string}[];
    return {version:1,recorded,projected,status:this.failed()?"failed":projected<recorded?"lagging":"caught_up",entries};
  }
}
