import { parentPort, workerData } from "node:worker_threads";
import { executeInspectionQuery } from "./InspectionDatasetQuery.js";
import type { InspectionQuery } from "./InspectionQuery.js";
import {bindInspectionReader,type InspectionReaderRequest,type InspectionReaderGrant,type InspectionReaderFootprint} from "./InspectionReader.js";

type Packet={id:number}&({query:InspectionQuery}|{reader:{request:InspectionReaderRequest;grant:InspectionReaderGrant}});
parentPort!.on("message", (message: Packet) => {
  try {
    const result = "reader" in message?(()=>{
      const {request,grant}=message.reader;let work:InspectionReaderFootprint|undefined;
      const reader=bindInspectionReader(workerData.root,{authorize:()=>grant,current:basis=>basis===grant.basis},w=>{work=w;});
      const page=reader.read(request);
      if(!work)throw new Error("inspection_reader_footprint_unavailable");
      return {page,work};
    })():executeInspectionQuery(workerData.root, message.query);
    if (Buffer.byteLength(JSON.stringify(result)) > 2 * 1024 * 1024) throw new Error("inspection_query_too_large");
    parentPort!.postMessage({ id: message.id, result });
  } catch (error) {
    const code = error instanceof Error && /^inspection_[a-z_]+$/.test(error.message) ? error.message : "inspection_dataset_corrupt";
    parentPort!.postMessage({ id: message.id, code });
  }
});
