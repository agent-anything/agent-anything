import {datasetDirectory,validateOpaqueId} from "../sources/index.js";
import {acquireInspectionReadLease} from "./InspectionDatasetAccess.js";
import {InspectionDatabase} from "./InspectionDatabase.js";

/** Explicit read-side maintenance. Opening an investigation never schedules this work. */
export function advanceRetainedAttemptProjection(root:string,selection:{sourceId:string;datasetId:string;watermark:number}){
  validateOpaqueId(selection.sourceId);validateOpaqueId(selection.datasetId);
  const directory=datasetDirectory(root,selection.sourceId,selection.datasetId),release=acquireInspectionReadLease(directory);
  let db:InspectionDatabase|undefined;
  try{
    db=new InspectionDatabase(directory,undefined,{writable:true});
    const m=db.manifest();
    if(m.sourceId!==selection.sourceId||m.datasetId!==selection.datasetId)throw Error("inspection_dataset_corrupt");
    if(db.snapshot().status!=="closed")throw Error("inspection_attempt_projection_original_writer_unresolved");
    const source=db.snapshotAt(selection.watermark);
    const target=source.recording?.native.target;
    if(target===undefined||target>selection.watermark)throw Error("inspection_attempt_projection_boundary_unavailable");
    if(db.attempts.cursor()===null)return {status:"unavailable" as const,target,cursor:null};
    const cursor=db.attempts.advance(target);
    return {status:cursor>=target?"caught_up" as const:"lagging" as const,target,cursor};
  }finally{try{db?.close();}finally{release();}}
}
