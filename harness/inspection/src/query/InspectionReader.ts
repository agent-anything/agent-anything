import {InspectionDatabase} from "../storage/InspectionDatabase.js";
import {acquireInspectionReadLease} from "../storage/InspectionDatasetAccess.js";
import {containedInspectionPath,datasetDirectory,validateOpaqueId} from "../sources/index.js";
import {captureClassEnabled,validateInspectionCapturePolicy} from "../content/index.js";
import type {InspectionContentDescriptor} from "../records/index.js";
import {readInspectionJson} from "./InspectionDatasetQuery.js";
import {randomUUID} from "node:crypto";

export type InspectionReaderRequest =
  | {kind:"summary";anchor:string}
  | {kind:"relations";anchor:string;limit:number;cursor:string|null}
  | {kind:"detail";anchor:string;offset:number;length:number};

/** Supplied by the reader's authority, never accepted as part of a client query.
 * Relation occurrence and BOTH disclosed endpoints have to be authorized. */
export type InspectionReaderGrant = {
  sourceId:string;datasetId:string;watermark:number;basis:string;anchor:string
} & (
  | {kind:"summary";subjectKey:string;recordId:string}
  | {kind:"relations";subjectKey:string;entries:readonly {id:string;from:string;to:string}[];
      next:string|null}
  | {kind:"detail";recordId:string;contentId:string;digest:string}
);

export interface InspectionReaderAuthority {
  // Reauthorize each page; a cursor must be bound to the reader, anchor and original watermark.
  authorize(request:Readonly<InspectionReaderRequest>):InspectionReaderGrant|null;
  /** No new page enumeration. Used before handing worker results to the original reader. */
  current(basis:string):boolean;
}
type Scope = Pick<InspectionReaderGrant,"sourceId"|"datasetId"|"watermark"|"basis">;
export interface InspectionReaderAnchor {
  readonly anchor:string;readonly subjectKey:string;readonly recordId:string;
  /** Only released occurrences, in original order. Never populate this by opening an unrestricted graph. */
  readonly relations:readonly {id:string;from:string;to:string}[];
  readonly detail?:{contentId:string;digest:string};
}
/** Build once when accepting the scope from the disclosure owner. A page visits at most
 * limit entries; cursors are local to this reader, grant revision, anchor and watermark. */
export function createInspectionReaderAuthority(original:Scope,authorized:readonly InspectionReaderAnchor[],
  stillAuthorized:(basis:string)=>boolean,observeIndex:(access:{anchor:string;keys:readonly string[]})=>void):InspectionReaderAuthority{
  const scope=Object.freeze({...original});
  const anchors=new Map<string,InspectionReaderAnchor>();
  for(const supplied of authorized){
    const a=structuredClone(supplied);
    if(!a.anchor||!a.subjectKey||!a.recordId||anchors.has(a.anchor)||new Set(a.relations.map(r=>r.id)).size!==a.relations.length||
      a.relations.some(r=>r.from!==a.subjectKey&&r.to!==a.subjectKey))throw new Error("inspection_reader_scope_invalid");
    anchors.set(a.anchor,a);
  }
  const cursors=new Map<string,{anchor:string;start:number}>();
  const positions=new Map<string,string>();
  return Object.freeze({current:(basis:string)=>basis===scope.basis&&stillAuthorized(basis),
    authorize(request:Readonly<InspectionReaderRequest>):InspectionReaderGrant|null{
    if(!stillAuthorized(scope.basis))return null;
    const a=anchors.get(request.anchor);if(!a)return null;
    const common={...scope,anchor:a.anchor};
    if(request.kind==="summary")return {...common,kind:request.kind,recordId:a.recordId,subjectKey:a.subjectKey};
    if(request.kind==="detail")return a.detail?{...common,kind:request.kind,recordId:a.recordId,...a.detail}:null;
    let start=0;
    if(request.cursor!==null){
      const position=cursors.get(request.cursor);
      if(!position||position.anchor!==a.anchor)throw new Error("inspection_cursor_invalid");
      start=position.start;
    }
    if(!Number.isSafeInteger(request.limit)||request.limit<1||request.limit>500)throw new Error("inspection_query_invalid");
    const entries=a.relations.slice(start,start+request.limit);
    observeIndex({anchor:a.anchor,keys:entries.map(r=>r.id)});
    const end=start+entries.length;
    let next=null;
    if(end<a.relations.length){
      const key=JSON.stringify([a.anchor,end]);next=positions.get(key)??randomUUID();
      positions.set(key,next);cursors.set(next,{anchor:a.anchor,start:end});
    }
    return {...common,kind:request.kind,subjectKey:a.subjectKey,entries:structuredClone(entries),next};
  }});
}
export interface InspectionReaderFootprint {
  basis:string;sourceId:string;datasetId:string;watermark:number;
  lookups:{index:"record"|"relation"|"descriptor";key:string;returnedRows:number}[];
  bodyReads:number;loadedBodyBytes:number;returnedBodyBytes:number;
}

/** A restricted reader has no query-all method. Footprints go to the operator, not the reader.
 * They measure logical lookups on this data path, not SQLite page IO or the authority's own work. */
export function bindInspectionReader(root:string,authority:InspectionReaderAuthority,
  observe:(work:InspectionReaderFootprint)=>void) {
  return Object.freeze({read(input:InspectionReaderRequest) {
    const request=Object.freeze({...input});
    if(!request.anchor || request.anchor.length>1024 ||
      (request.kind==="relations"&&(!Number.isSafeInteger(request.limit)||request.limit<1||request.limit>500)) ||
      (request.kind==="detail"&&(!Number.isSafeInteger(request.offset)||request.offset<0||
        !Number.isSafeInteger(request.length)||request.length<4||request.length>262144)))
      throw new Error("inspection_query_invalid");
    const grant=authority.authorize(request);
    // Absence and denial produce the same view, including count and pagination.
    const empty={items:[],next:null,text:null};
    if(!grant)return empty;
    if(grant.kind!==request.kind||grant.anchor!==request.anchor||!grant.basis)throw new Error("inspection_access_denied");
    validateOpaqueId(grant.sourceId);validateOpaqueId(grant.datasetId);
    const dir=datasetDirectory(root,grant.sourceId,grant.datasetId),release=acquireInspectionReadLease(dir);
    try {
      const db=new InspectionDatabase(dir);
      try {
        const end=db.beginReadSnapshot();
        const work:InspectionReaderFootprint={basis:grant.basis,sourceId:grant.sourceId,datasetId:grant.datasetId,watermark:grant.watermark,
          lookups:[],bodyReads:0,loadedBodyBytes:0,returnedBodyBytes:0};
        try {
          const manifest=db.manifest();
          if(manifest.sourceId!==grant.sourceId||manifest.datasetId!==grant.datasetId||
            !Number.isSafeInteger(grant.watermark)||grant.watermark<0||grant.watermark>db.recordedWatermark())
            throw new Error("inspection_cursor_invalid");
          if(grant.kind==="summary"){
            const row=db.scopedRecord(grant.recordId,grant.subjectKey,grant.watermark);
            work.lookups.push({index:"record",key:grant.recordId,returnedRows:row?1:0});
            return {...empty,items:row?[row]:[]};
          }
          if(grant.kind==="relations"&&request.kind==="relations"){
            if(grant.entries.length>request.limit||new Set(grant.entries.map(r=>r.id)).size!==grant.entries.length||
              grant.entries.some(r=>r.from!==grant.subjectKey&&r.to!==grant.subjectKey))throw new Error("inspection_access_denied");
            const items=grant.entries.flatMap(r=>{
              const row=db.scopedRelation(r.id,r.from,r.to,grant.watermark);
              work.lookups.push({index:"relation",key:r.id,returnedRows:row?1:0});
              return row?[{...row,from:r.from,to:r.to}]:[];
            });
            return {...empty,items,next:grant.next};
          }
          if(grant.kind!=="detail"||request.kind!=="detail")throw new Error("inspection_access_denied");
          const row=db.scopedContent(grant.contentId,grant.recordId,grant.watermark);
          work.lookups.push({index:"descriptor",key:grant.contentId,returnedRows:row?1:0});
          if(!row)return empty;
          const d=JSON.parse(row.value) as InspectionContentDescriptor;
          if(d.id!==grant.contentId||d.digest!==grant.digest||d.availability!=="present")return empty;
          const policy=validateInspectionCapturePolicy(readInspectionJson(containedInspectionPath(root,"sources",grant.sourceId,"read-policy.json")));
          if(!captureClassEnabled(policy,d.class))return empty;
          const data=db.readContent(d.id,grant.watermark,request.offset,request.length);
          if(!data||data.descriptor.availability!=="present")return empty;
          return {...empty,text:data.text,nextOffset:data.nextOffset};
        } finally {
          try{Object.assign(work,db.readWork);observe(work);}finally{end();}
        }
      } finally{db.close();}
    } finally{release();}
  }});
}
