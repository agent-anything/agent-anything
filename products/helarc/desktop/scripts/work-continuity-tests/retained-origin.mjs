import {readFile} from "node:fs/promises";
import {join} from "node:path";
import {InspectionQueryService} from "@agent-anything/inspection/query";
import {Blocked,MissingEvidence,hash,view} from "./case-kit.mjs";
import {openBundle} from "./evidence.mjs";
import {byId} from "./catalog.mjs";
import {openCounterReader} from "./investigation-counters.mjs";

export async function retainedOrigin(context,id,cut,scope,fact){
  if(scope!=="original-reader-scope")throw new Blocked("A retained site is not a grant to another reader");
  const old=context?.earlier?.get(id),spec=byId.get(id);
  if(!old?.site||!spec)throw new Blocked("Missing original site for "+id);
  const hits=spec.steps.map((s,i)=>({s,i})).filter(({s})=>s.cut===cut&&s.checks.some(c=>c.sourceFact===fact));
  if(hits.length!==1)throw new MissingEvidence("No unique declared source cut for "+fact);
  const bundle=await openBundle(old.site),{s,i}=hits[0];
  await bundle.open(spec);const snap=await bundle.checkpointAt(i+1,cut),v=view(snap);
  await s.checks.find(c=>c.sourceFact===fact)(v);
  const raw=await readFile(join(old.site,"manifest.json")),manifest=JSON.parse(raw),dir=join(old.site,"product");
  const root=snap.bindings.sourceRoot??snap.bindings.root??snap.bindings.P;
  const selections=snap.bindings.sourceRecordings??snap.bindings.recordings??(snap.bindings.recording?[snap.bindings.recording]:[]);
  if(!root||!selections.length||selections.some(p=>!p.sourceId||!p.datasetId||!Number.isSafeInteger(p.watermark))||
    new Set(selections.map(p=>JSON.stringify([p.sourceId,p.datasetId]))).size!==selections.length)
    throw new MissingEvidence("Original recording scope or per-process watermarks are absent");
  const counters=openCounterReader(dir,root);
  let reader;
  try{
    reader=new InspectionQueryService(join(dir,"inspection"));
    const witness={case:id,cut,readerScope:scope,readOnly:true,originalBuild:manifest.build,binding:manifest.protocol,sourceDigest:hash(raw)};
    return {root,dir,v,snap,selections,witness,sourceDigest:witness.sourceDigest,reads:[],rows:{},reader,counters,
      before:await counters.read(),close:async()=>{try{await reader.close();}finally{counters.close();}}};
  }catch(e){try{await reader?.close();}finally{counters.close();}throw e;}
}

export async function queryOriginal(s,selection,kind,subject){
  if(!s.selections.some(x=>x.sourceId===selection.sourceId&&x.datasetId===selection.datasetId&&x.watermark===selection.watermark))
    throw new MissingEvidence("Requested watermark is not an original observation boundary");
  const pages=[],seen=new Set();let after=null;
  do{
    if(pages.length>=16||seen.has(after))throw new MissingEvidence("Original Inspector query exceeded its page or cursor budget");
    seen.add(after);
    const page=await s.reader.query({...selection,kind,subject,...(after?{after:String(after)}:{}),limit:100});
    if(page.selection?.watermark!==selection.watermark||page.selection.sourceId!==selection.sourceId||page.selection.datasetId!==selection.datasetId)
      throw new MissingEvidence("Inspector returned another original selection");
    if(page.limitations.some(l=>l!=="not_observed"))throw new MissingEvidence("Original Inspector read was limited: "+page.limitations.join(", "));
    pages.push(page);after=page.next;
  }while(after);
  s.reads.push({selection,kind,subject,pages:pages.map(p=>({limitations:p.limitations,work:p.readWork,records:p.records,links:p.graph?.links??[]}))});
  return {records:pages.flatMap(p=>p.records),links:pages.flatMap(p=>p.graph?.links??[])};
}

// Details are read only from records reached in this original investigation.
export async function originalJsonDetail(s,selection,record,stage){
  if(!s.reads.some(q=>q.selection===selection&&q.pages.some(p=>p.records.some(r=>r.id===record.id))))
    throw new MissingEvidence("Detail was not reached from the original selection");
  const matches=record.contents.filter(c=>c.stage===stage&&c.mediaType==="application/json");
  if(matches.length!==1)throw new MissingEvidence("No unique "+stage+" detail on "+record.id);
  const d=matches[0];
  if(d.availability!=="present"||d.truncated||d.redacted||d.retainedBytes>65536)
    throw new MissingEvidence("Original evidence is absent, incomplete or outside the investigation budget");
  const result=await s.reader.query({...selection,kind:"get_content",contentId:d.id,offset:0,length:Math.max(1,d.retainedBytes)});
  const c=result.content;
  if(result.limitations.length||result.selection?.watermark!==selection.watermark||
     result.selection?.sourceId!==selection.sourceId||result.selection?.datasetId!==selection.datasetId||
     !c||c.descriptor.id!==d.id||c.offset!==0||c.nextOffset!==null||Buffer.byteLength(c.text)!==d.retainedBytes)
    throw new MissingEvidence("Incomplete original detail: "+d.id);
  return {record:record.id,content:d.id,value:JSON.parse(c.text)};
}
